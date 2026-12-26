import { createHash } from 'node:crypto';
import {
  type BillingCustomerRecord,
  type CustomerMacMatchRecord,
  type CustomerUnifiedRecord,
  type ImportedCustomerRecord,
  type MatchConfidence,
  type MikrotikActiveSessionRecord,
  type OnuSyncRecord,
  appendConnectionLog,
  loadIntegrationDb,
  saveIntegrationDb,
} from './store';

export function canonicalMacHex(raw: unknown): string {
  const hex = String(raw || '')
    .toLowerCase()
    .replace(/[^0-9a-f]/g, '');
  if (hex.length !== 12) return '';
  if (hex === '000000000000' || hex === 'ffffffffffff') return '';
  return hex;
}

export function formatCanonicalMac(raw: unknown): string {
  const hex = canonicalMacHex(raw);
  if (!hex) return '';
  return hex.match(/../g)!.join(':').toUpperCase();
}

function normStr(v: unknown): string {
  const s = String(v || '').trim().toLowerCase();
  if (!s || s === 'n/a' || s === 'unknown' || s === '-' || s === '--') return '';
  return s;
}

function stableId(seed: string): string {
  return `m_${createHash('sha1').update(seed).digest('hex').slice(0, 14)}`;
}

/**
 * Exact Priority Matching Engine:
 * Priority 1: Normalized Exact ONU MAC / Customer MAC / Caller-ID MAC
 * Priority 2: Exact PPPoE Username
 * Priority 3: Exact ONU Serial Number
 * Priority 4: Exact Customer ID / Bill ID
 * Priority 5: IP Address (secondary verification only — NEVER auto-links or auto-approves!)
 */
export function runMacMatchingEngine(): {
  matches: CustomerMacMatchRecord[];
  unified: CustomerUnifiedRecord[];
  stats: {
    total: number;
    exactMatch: number;
    multipleMatch: number;
    partialMatch: number;
    conflict: number;
    unmatched: number;
  };
} {
  const db = loadIntegrationDb();
  const nowIso = new Date().toISOString();

  // Preserve manual admin overrides by match ID or key
  const existingOverrides = new Map<string, CustomerMacMatchRecord['manualOverride']>();
  for (const prev of db.customer_mac_matches) {
    if (prev.manualOverride) {
      existingOverrides.set(prev.id, prev.manualOverride);
      if (prev.onuMac) existingOverrides.set(`mac:${canonicalMacHex(prev.onuMac)}`, prev.manualOverride);
      if (prev.pppoeUsername) existingOverrides.set(`pppoe:${normStr(prev.pppoeUsername)}`, prev.manualOverride);
      if (prev.customerId && prev.customerId !== 'N/A') {
        existingOverrides.set(`cid:${normStr(prev.customerId)}`, prev.manualOverride);
      }
    }
  }

  // Merge Billing & Imported customers by customerId / pppoeUsername / MAC
  interface CustomerProfile {
    key: string;
    customerId: string;
    billId: string;
    name: string;
    mobile: string;
    address: string;
    pppoeUsername: string;
    macHexes: string[];
    serialNumber: string;
    ipAddress: string;
    package: string;
    billingStatus: CustomerUnifiedRecord['billingStatus'];
    expiryDate: string;
    lastPayment: string;
    billAmount: string;
    portalName: string;
    ponPortHint: string;
    onuIdHint: string;
  }

  const profileMap = new Map<string, CustomerProfile>();
  const addOrMergeProfile = (
    b?: BillingCustomerRecord,
    imp?: ImportedCustomerRecord,
  ) => {
    const cid = normStr(b?.customerId || imp?.customerId);
    const pppoe = normStr(b?.pppoeUsername || imp?.pppoeUsername);
    const macList = [
      canonicalMacHex(b?.macAddress),
      canonicalMacHex(imp?.onuMac),
      canonicalMacHex(imp?.macAddress),
      canonicalMacHex(imp?.oltMac),
    ].filter(Boolean);
    const sn = normStr(imp?.serialNumber);
    const primaryKey = pppoe
      ? `pppoe:${pppoe}`
      : cid
        ? `cid:${cid}`
        : macList[0]
          ? `mac:${macList[0]}`
          : sn
            ? `sn:${sn}`
            : `raw:${b?.id || imp?.id}`;

    const existing = profileMap.get(primaryKey);
    const billingStatus: CustomerUnifiedRecord['billingStatus'] =
      b?.accountStatus ||
      (/expir|due|inactive/i.test(imp?.status || '')
        ? 'Expired'
        : /suspend|block/i.test(imp?.status || '')
          ? 'Suspended'
          : /active/i.test(imp?.status || '')
            ? 'Active'
            : 'Unknown');

    if (!existing) {
      profileMap.set(primaryKey, {
        key: primaryKey,
        customerId: b?.customerId || imp?.customerId || 'N/A',
        billId: b?.billId || imp?.billId || 'N/A',
        name: b?.name !== 'Unknown' && b?.name ? b.name : imp?.name || b?.pppoeUsername || imp?.pppoeUsername || 'Unknown',
        mobile: (b?.mobile && b.mobile !== 'N/A' ? b.mobile : imp?.mobile) || 'N/A',
        address: (b?.address && b.address !== 'N/A' ? b.address : imp?.address) || 'N/A',
        pppoeUsername: b?.pppoeUsername || imp?.pppoeUsername || '',
        macHexes: [...new Set(macList)],
        serialNumber: imp?.serialNumber || '',
        ipAddress: b?.ipAddress || imp?.ipAddress || '',
        package: (b?.package && b.package !== 'N/A' ? b.package : imp?.package) || 'N/A',
        billingStatus,
        expiryDate: (b?.expiryDate && b.expiryDate !== 'N/A' ? b.expiryDate : imp?.expiryDate) || 'N/A',
        lastPayment: b?.lastPayment || 'N/A',
        billAmount: b?.billAmount || 'N/A',
        portalName: b?.portalName || (imp ? `Import (${imp.sourceFile})` : 'Direct'),
        ponPortHint: imp?.ponPort || '',
        onuIdHint: imp?.onuId || '',
      });
    } else {
      existing.macHexes = [...new Set([...existing.macHexes, ...macList])];
      if ((!existing.name || existing.name === 'Unknown') && (b?.name || imp?.name)) {
        existing.name = b?.name || imp?.name || existing.name;
      }
      if ((!existing.serialNumber) && imp?.serialNumber) existing.serialNumber = imp.serialNumber;
      if ((!existing.ipAddress) && (b?.ipAddress || imp?.ipAddress)) {
        existing.ipAddress = b?.ipAddress || imp?.ipAddress || '';
      }
      if ((!existing.billId || existing.billId === 'N/A') && (b?.billId || imp?.billId)) {
        existing.billId = b?.billId || imp?.billId || 'N/A';
      }
      if (b) {
        existing.billingStatus = b.accountStatus;
        existing.portalName = b.portalName;
        if (b.lastPayment && b.lastPayment !== 'N/A') existing.lastPayment = b.lastPayment;
        if (b.billAmount && b.billAmount !== 'N/A') existing.billAmount = b.billAmount;
      }
    }
  };

  for (const b of db.billing_customers) addOrMergeProfile(b, undefined);
  for (const imp of db.imported_customers) addOrMergeProfile(undefined, imp);

  const profiles = [...profileMap.values()];
  const sessions = db.mikrotik_active_sessions;
  const onus = db.onu_records;

  // Lookup indexes
  const sessionByMac = new Map<string, MikrotikActiveSessionRecord[]>();
  const sessionByUser = new Map<string, MikrotikActiveSessionRecord[]>();
  const sessionByIp = new Map<string, MikrotikActiveSessionRecord[]>();
  for (const s of sessions) {
    const mHex = canonicalMacHex(s.callerIdMac);
    if (mHex) sessionByMac.set(mHex, [...(sessionByMac.get(mHex) || []), s]);
    const uKey = normStr(s.pppoeUsername);
    if (uKey) sessionByUser.set(uKey, [...(sessionByUser.get(uKey) || []), s]);
    const ipKey = normStr(s.ipAddress);
    if (ipKey) sessionByIp.set(ipKey, [...(sessionByIp.get(ipKey) || []), s]);
  }

  const profileByMac = new Map<string, CustomerProfile[]>();
  const profileByPppoe = new Map<string, CustomerProfile[]>();
  const profileBySn = new Map<string, CustomerProfile[]>();
  const profileByCid = new Map<string, CustomerProfile[]>();
  const profileByIp = new Map<string, CustomerProfile[]>();
  for (const p of profiles) {
    for (const mh of p.macHexes) profileByMac.set(mh, [...(profileByMac.get(mh) || []), p]);
    const uKey = normStr(p.pppoeUsername);
    if (uKey) profileByPppoe.set(uKey, [...(profileByPppoe.get(uKey) || []), p]);
    const snKey = normStr(p.serialNumber);
    if (snKey) profileBySn.set(snKey, [...(profileBySn.get(snKey) || []), p]);
    const cidKey = normStr(p.customerId);
    if (cidKey) profileByCid.set(cidKey, [...(profileByCid.get(cidKey) || []), p]);
    const bidKey = normStr(p.billId);
    if (bidKey && bidKey !== cidKey) profileByCid.set(bidKey, [...(profileByCid.get(bidKey) || []), p]);
    const ipKey = normStr(p.ipAddress);
    if (ipKey) profileByIp.set(ipKey, [...(profileByIp.get(ipKey) || []), p]);
  }

  const onuByMac = new Map<string, OnuSyncRecord[]>();
  const onuBySn = new Map<string, OnuSyncRecord[]>();
  const onuByName = new Map<string, OnuSyncRecord[]>();
  for (const o of onus) {
    const mHex = canonicalMacHex(o.macAddress);
    if (mHex) onuByMac.set(mHex, [...(onuByMac.get(mHex) || []), o]);
    const snKey = normStr(o.serialNumber);
    if (snKey) onuBySn.set(snKey, [...(onuBySn.get(snKey) || []), o]);
    const nKey = normStr(o.name);
    if (nKey) onuByName.set(nKey, [...(onuByName.get(nKey) || []), o]);
  }

  const matches: CustomerMacMatchRecord[] = [];
  const unified: CustomerUnifiedRecord[] = [];
  const coveredOnuKeys = new Set<string>();
  const coveredSessionIds = new Set<string>();
  const coveredProfileKeys = new Set<string>();

  const buildChainLabel = (parts: {
    olt?: string;
    pon?: string;
    onu?: string;
    mac?: string;
    pppoe?: string;
    name?: string;
    billId?: string;
    router?: string;
  }) =>
    [
      parts.olt || 'OLT:N/A',
      parts.pon || 'PON:N/A',
      parts.onu || 'ONU:N/A',
      parts.mac || 'MAC:N/A',
      parts.pppoe || 'PPPoE:N/A',
      parts.name || 'Customer:N/A',
      parts.billId && parts.billId !== 'N/A' ? `Bill#${parts.billId}` : 'Bill:N/A',
      parts.router || 'Router:N/A',
    ].join(' -> ');

  // Pass 1: Anchor on every Customer Profile (Billing + Imported) and correlate MikroTik + OLT ONU
  for (const prof of profiles) {
    coveredProfileKeys.add(prof.key);
    const idSeed = stableId(`prof|${prof.key}`);
    const manual =
      existingOverrides.get(idSeed) ||
      (prof.pppoeUsername ? existingOverrides.get(`pppoe:${normStr(prof.pppoeUsername)}`) : undefined) ||
      (prof.macHexes[0] ? existingOverrides.get(`mac:${prof.macHexes[0]}`) : undefined);

    let matchedSession: MikrotikActiveSessionRecord | undefined;
    let matchedOnu: OnuSyncRecord | undefined;
    let priorityUsed = 0;
    let confidence: MatchConfidence = 'Unmatched';
    let matchReason = 'No matching MikroTik session or OLT ONU found';
    let candidatesCount = 0;

    // If Admin manually rematched/approved/rejected
    if (manual?.action === 'rejected') {
      confidence = 'Conflict';
      matchReason = `Rejected by Admin (${manual.updatedAt.slice(0, 10)})`;
    } else if (manual?.action === 'rematched') {
      if (manual.targetPppoeUsername) {
        matchedSession = sessionByUser.get(normStr(manual.targetPppoeUsername))?.[0];
      }
      if (manual.targetMac) {
        const mh = canonicalMacHex(manual.targetMac);
        matchedOnu = mh ? onuByMac.get(mh)?.[0] : undefined;
      }
      if (!matchedOnu && manual.targetOnuId) {
        matchedOnu = onus.find((o) => o.id === manual.targetOnuId || o.onuId === manual.targetOnuId);
      }
      confidence = 'Exact Match';
      priorityUsed = 1;
      matchReason = 'Manual Admin Rematch';
    } else {
      // Automated Priority 1: Exact MAC (Customer MAC -> OLT ONU MAC -> MikroTik Caller-ID)
      for (const mh of prof.macHexes) {
        const onuHits = onuByMac.get(mh) || [];
        const sesHits = sessionByMac.get(mh) || [];
        if (onuHits.length > 0 || sesHits.length > 0) {
          matchedOnu = matchedOnu || onuHits[0];
          matchedSession = matchedSession || sesHits[0];
          priorityUsed = 1;
          candidatesCount = Math.max(onuHits.length, sesHits.length);
          confidence = onuHits.length > 1 || sesHits.length > 1 ? 'Multiple Match' : 'Exact Match';
          matchReason = `Priority 1: Exact normalized MAC (${formatCanonicalMac(mh)})`;
        }
      }

      // Automated Priority 2: Exact PPPoE Username
      const uKey = normStr(prof.pppoeUsername);
      if (uKey) {
        const sesHits = sessionByUser.get(uKey) || [];
        if (sesHits.length > 0 && !matchedSession) {
          matchedSession = sesHits[0];
          if (!priorityUsed) {
            priorityUsed = 2;
            candidatesCount = Math.max(candidatesCount, sesHits.length);
            confidence = sesHits.length > 1 ? 'Multiple Match' : 'Exact Match';
            matchReason = `Priority 2: Exact PPPoE Username (${prof.pppoeUsername})`;
          }
          // Chain from MikroTik Caller-ID MAC to OLT ONU MAC if not matched yet!
          const sesMacHex = canonicalMacHex(matchedSession.callerIdMac);
          if (!matchedOnu && sesMacHex) {
            const chainOnus = onuByMac.get(sesMacHex) || [];
            if (chainOnus.length > 0) {
              matchedOnu = chainOnus[0];
              matchReason += ` -> ONU MAC (${formatCanonicalMac(sesMacHex)})`;
            }
          }
        }
        // Check ONU name containing PPPoE username
        if (!matchedOnu && (onuByName.get(uKey)?.length || 0) > 0) {
          matchedOnu = onuByName.get(uKey)![0];
          if (!priorityUsed) {
            priorityUsed = 2;
            confidence = 'Partial Match';
            matchReason = `Priority 2: ONU Name matches PPPoE (${prof.pppoeUsername})`;
          }
        }
      }

      // Automated Priority 3: Exact Serial Number
      const snKey = normStr(prof.serialNumber);
      if (!matchedOnu && snKey) {
        const snHits = onuBySn.get(snKey) || [];
        if (snHits.length > 0) {
          matchedOnu = snHits[0];
          if (!priorityUsed) {
            priorityUsed = 3;
            candidatesCount = snHits.length;
            confidence = snHits.length > 1 ? 'Multiple Match' : 'Exact Match';
            matchReason = `Priority 3: Exact ONU Serial Number (${prof.serialNumber})`;
          }
        }
      }

      // Automated Priority 4: Exact Customer / Bill ID already grouped in Profile
      if (!priorityUsed && prof.customerId !== 'N/A' && (profileByCid.get(normStr(prof.customerId))?.length || 0) > 1) {
        priorityUsed = 4;
        confidence = 'Multiple Match';
        matchReason = `Priority 4: Multiple records share Customer ID ${prof.customerId}`;
      }

      // Priority 5: Secondary IP check ONLY (Never auto-assign/approve!)
      const ipKey = normStr(prof.ipAddress);
      if (!matchedSession && ipKey) {
        const ipHits = sessionByIp.get(ipKey) || [];
        if (ipHits.length > 0) {
          priorityUsed = 5;
          candidatesCount = ipHits.length;
          confidence = 'Partial Match';
          matchReason = `Priority 5 (Review Required): Secondary IP match (${prof.ipAddress}) — manual admin verification needed`;
          // Do NOT assign matchedSession automatically on IP alone!
        }
      }

      // Conflict detection: Customer MAC disagrees with MikroTik active Caller-ID MAC
      if (
        matchedSession &&
        prof.macHexes.length > 0 &&
        canonicalMacHex(matchedSession.callerIdMac) &&
        !prof.macHexes.includes(canonicalMacHex(matchedSession.callerIdMac))
      ) {
        confidence = 'Conflict';
        matchReason = `MAC Conflict: Record MAC ${formatCanonicalMac(prof.macHexes[0])} != MikroTik Caller-ID ${matchedSession.callerIdMac}`;
      }
    }

    if (matchedOnu) coveredOnuKeys.add(`${matchedOnu.oltKey}|${matchedOnu.id}|${canonicalMacHex(matchedOnu.macAddress)}`);
    if (matchedSession) coveredSessionIds.add(matchedSession.id);

    const effectiveMac =
      matchedOnu?.macAddress ||
      matchedSession?.callerIdMac ||
      (prof.macHexes[0] ? formatCanonicalMac(prof.macHexes[0]) : 'N/A');
    const approvalState: CustomerMacMatchRecord['approvalState'] =
      manual?.action === 'approved'
        ? 'Approved'
        : manual?.action === 'rejected'
          ? 'Rejected'
          : manual?.action === 'rematched'
            ? 'Manual'
            : 'Auto';

    const oltName = matchedOnu?.oltName || 'N/A';
    const ponPort = matchedOnu?.ponPort || prof.ponPortHint || 'N/A';
    const onuId = matchedOnu?.id || prof.onuIdHint || 'N/A';
    const pppoeUser = matchedSession?.pppoeUsername || prof.pppoeUsername || 'N/A';
    const routerName = matchedSession?.routerName || 'N/A';

    matches.push({
      id: idSeed,
      priorityUsed,
      confidence,
      matchReason,
      approvalState,
      manualOverride: manual,
      oltName,
      ponPort,
      onuId,
      onuName: matchedOnu?.name || 'N/A',
      onuMac: effectiveMac || 'N/A',
      onuSn: matchedOnu?.serialNumber || prof.serialNumber || 'N/A',
      onuStatus: matchedOnu?.status || 'Unknown',
      onuRx: matchedOnu?.rxPower || 'N/A',
      pppoeUsername: pppoeUser,
      pppoeStatus: matchedSession?.status || 'Unknown',
      pppoeIp: matchedSession?.ipAddress || prof.ipAddress || 'N/A',
      callerMac: matchedSession?.callerIdMac || 'N/A',
      routerId: matchedSession?.routerId || '',
      routerName,
      customerId: prof.customerId,
      billId: prof.billId,
      customerName: prof.name,
      mobile: prof.mobile,
      package: prof.package,
      billingStatus: prof.billingStatus,
      expiryDate: prof.expiryDate,
      chainLabel: buildChainLabel({
        olt: oltName,
        pon: ponPort,
        onu: onuId,
        mac: effectiveMac,
        pppoe: pppoeUser,
        name: prof.name,
        billId: prof.billId,
        router: routerName,
      }),
      candidatesCount,
      updatedAt: nowIso,
    });

    const overallStatus: 'Online' | 'Offline' =
      matchedSession?.status === 'Online' || matchedOnu?.status === 'Online' ? 'Online' : 'Offline';

    unified.push({
      id: idSeed,
      customerName: prof.name,
      customerId: prof.customerId,
      billId: prof.billId,
      mobile: prof.mobile,
      address: prof.address,
      package: prof.package,
      billingStatus: prof.billingStatus,
      expiryDate: prof.expiryDate,
      lastPayment: prof.lastPayment,
      billAmount: prof.billAmount,
      portalName: prof.portalName,
      pppoeUsername: pppoeUser,
      pppoeStatus: matchedSession?.status || 'Unknown',
      pppoeIp: matchedSession?.ipAddress || prof.ipAddress || 'N/A',
      pppoeUptime: matchedSession?.uptime || 'N/A',
      downloadMbps: matchedSession?.downloadMbps ?? matchedOnu?.downloadMbps ?? null,
      uploadMbps: matchedSession?.uploadMbps ?? matchedOnu?.uploadMbps ?? null,
      rxBytes: matchedSession?.rxBytes ?? null,
      txBytes: matchedSession?.txBytes ?? null,
      callerMac: matchedSession?.callerIdMac || 'N/A',
      routerId: matchedSession?.routerId || '',
      routerName,
      oltName,
      ponPort,
      onuId,
      onuName: matchedOnu?.name || 'N/A',
      onuMac: effectiveMac || 'N/A',
      onuSn: matchedOnu?.serialNumber || prof.serialNumber || 'N/A',
      onuStatus: matchedOnu?.status || 'Unknown',
      onuRx: matchedOnu?.rxPower || 'N/A',
      onuDistance: matchedOnu?.distance || 'N/A',
      onuUptime: matchedOnu?.uptime || 'N/A',
      onuDowntime: matchedOnu?.downtime || 'N/A',
      disconnectReason: matchedOnu?.disconnectReason || 'N/A',
      matchConfidence: confidence,
      matchApproval: approvalState,
      overallStatus,
      updatedAt: nowIso,
    });
  }

  // Pass 2: Uncovered MikroTik PPPoE sessions (works 100% independently without Billing or OLTs)
  for (const s of sessions) {
    if (coveredSessionIds.has(s.id)) continue;
    const idSeed = stableId(`ses|${s.id}`);
    const manual = existingOverrides.get(idSeed);
    const macHex = canonicalMacHex(s.callerIdMac);
    const onuHit = macHex ? onuByMac.get(macHex)?.[0] : undefined;
    if (onuHit) coveredOnuKeys.add(`${onuHit.oltKey}|${onuHit.id}|${canonicalMacHex(onuHit.macAddress)}`);

    const confidence: MatchConfidence = manual?.action === 'approved'
      ? 'Exact Match'
      : manual?.action === 'rejected'
        ? 'Conflict'
        : onuHit
          ? 'Exact Match'
          : 'Unmatched';
    const matchReason = onuHit
      ? `Priority 1: MikroTik Caller-ID MAC matches OLT ONU (${formatCanonicalMac(macHex)})`
      : 'MikroTik PPPoE session has no matching Billing or Imported customer record';

    matches.push({
      id: idSeed,
      priorityUsed: onuHit ? 1 : 0,
      confidence,
      matchReason,
      approvalState: manual?.action === 'approved' ? 'Approved' : manual?.action === 'rejected' ? 'Rejected' : 'Auto',
      manualOverride: manual,
      oltName: onuHit?.oltName || 'N/A',
      ponPort: onuHit?.ponPort || 'N/A',
      onuId: onuHit?.id || 'N/A',
      onuName: onuHit?.name || 'N/A',
      onuMac: onuHit?.macAddress || s.callerIdMac || 'N/A',
      onuSn: onuHit?.serialNumber || 'N/A',
      onuStatus: onuHit?.status || 'Unknown',
      onuRx: onuHit?.rxPower || 'N/A',
      pppoeUsername: s.pppoeUsername,
      pppoeStatus: s.status,
      pppoeIp: s.ipAddress || 'N/A',
      callerMac: s.callerIdMac || 'N/A',
      routerId: s.routerId,
      routerName: s.routerName,
      customerId: 'N/A',
      billId: 'N/A',
      customerName: s.pppoeUsername,
      mobile: 'N/A',
      package: s.profile || 'N/A',
      billingStatus: 'Unknown',
      expiryDate: 'N/A',
      chainLabel: buildChainLabel({
        olt: onuHit?.oltName,
        pon: onuHit?.ponPort,
        onu: onuHit?.id,
        mac: onuHit?.macAddress || s.callerIdMac,
        pppoe: s.pppoeUsername,
        name: s.pppoeUsername,
        router: s.routerName,
      }),
      candidatesCount: 1,
      updatedAt: nowIso,
    });

    unified.push({
      id: idSeed,
      customerName: s.pppoeUsername,
      customerId: 'N/A',
      billId: 'N/A',
      mobile: 'N/A',
      address: 'N/A',
      package: s.profile || 'N/A',
      billingStatus: 'Unknown',
      expiryDate: 'N/A',
      lastPayment: 'N/A',
      billAmount: 'N/A',
      portalName: 'MikroTik Direct',
      pppoeUsername: s.pppoeUsername,
      pppoeStatus: s.status,
      pppoeIp: s.ipAddress || 'N/A',
      pppoeUptime: s.uptime || 'N/A',
      downloadMbps: s.downloadMbps,
      uploadMbps: s.uploadMbps,
      rxBytes: s.rxBytes,
      txBytes: s.txBytes,
      callerMac: s.callerIdMac || 'N/A',
      routerId: s.routerId,
      routerName: s.routerName,
      oltName: onuHit?.oltName || 'N/A',
      ponPort: onuHit?.ponPort || 'N/A',
      onuId: onuHit?.id || 'N/A',
      onuName: onuHit?.name || 'N/A',
      onuMac: onuHit?.macAddress || s.callerIdMac || 'N/A',
      onuSn: onuHit?.serialNumber || 'N/A',
      onuStatus: onuHit?.status || 'Unknown',
      onuRx: onuHit?.rxPower || 'N/A',
      onuDistance: onuHit?.distance || 'N/A',
      onuUptime: onuHit?.uptime || 'N/A',
      onuDowntime: onuHit?.downtime || 'N/A',
      disconnectReason: onuHit?.disconnectReason || 'N/A',
      matchConfidence: confidence,
      matchApproval: manual?.action === 'approved' ? 'Approved' : 'Auto',
      overallStatus: s.status === 'Online' || onuHit?.status === 'Online' ? 'Online' : 'Offline',
      updatedAt: nowIso,
    });
  }

  // Pass 3: Uncovered OLT ONUs
  for (const o of onus) {
    const key = `${o.oltKey}|${o.id}|${canonicalMacHex(o.macAddress)}`;
    if (coveredOnuKeys.has(key)) continue;
    const idSeed = stableId(`onu|${key}`);
    const manual = existingOverrides.get(idSeed);

    matches.push({
      id: idSeed,
      priorityUsed: 0,
      confidence: manual?.action === 'approved' ? 'Exact Match' : 'Unmatched',
      matchReason: 'OLT ONU has no linked Billing, Imported, or PPPoE record',
      approvalState: manual?.action === 'approved' ? 'Approved' : manual?.action === 'rejected' ? 'Rejected' : 'Auto',
      manualOverride: manual,
      oltName: o.oltName,
      ponPort: o.ponPort,
      onuId: o.id,
      onuName: o.name,
      onuMac: o.macAddress || 'N/A',
      onuSn: o.serialNumber || 'N/A',
      onuStatus: o.status,
      onuRx: o.rxPower || 'N/A',
      pppoeUsername: 'N/A',
      pppoeStatus: 'Unknown',
      pppoeIp: 'N/A',
      callerMac: 'N/A',
      routerId: '',
      routerName: 'N/A',
      customerId: 'N/A',
      billId: 'N/A',
      customerName: o.name || o.macAddress || o.id,
      mobile: 'N/A',
      package: 'N/A',
      billingStatus: 'Unknown',
      expiryDate: 'N/A',
      chainLabel: buildChainLabel({
        olt: o.oltName,
        pon: o.ponPort,
        onu: o.id,
        mac: o.macAddress,
        name: o.name,
      }),
      candidatesCount: 0,
      updatedAt: nowIso,
    });

    unified.push({
      id: idSeed,
      customerName: o.name || o.macAddress || o.id,
      customerId: 'N/A',
      billId: 'N/A',
      mobile: 'N/A',
      address: 'N/A',
      package: 'N/A',
      billingStatus: 'Unknown',
      expiryDate: 'N/A',
      lastPayment: 'N/A',
      billAmount: 'N/A',
      portalName: 'OLT Direct',
      pppoeUsername: 'N/A',
      pppoeStatus: 'Unknown',
      pppoeIp: 'N/A',
      pppoeUptime: 'N/A',
      downloadMbps: o.downloadMbps,
      uploadMbps: o.uploadMbps,
      rxBytes: null,
      txBytes: null,
      callerMac: 'N/A',
      routerId: '',
      routerName: 'N/A',
      oltName: o.oltName,
      ponPort: o.ponPort,
      onuId: o.id,
      onuName: o.name,
      onuMac: o.macAddress || 'N/A',
      onuSn: o.serialNumber || 'N/A',
      onuStatus: o.status,
      onuRx: o.rxPower || 'N/A',
      onuDistance: o.distance || 'N/A',
      onuUptime: o.uptime || 'N/A',
      onuDowntime: o.downtime || 'N/A',
      disconnectReason: o.disconnectReason || 'N/A',
      matchConfidence: manual?.action === 'approved' ? 'Exact Match' : 'Unmatched',
      matchApproval: manual?.action === 'approved' ? 'Approved' : 'Auto',
      overallStatus: o.status === 'Online' ? 'Online' : 'Offline',
      updatedAt: nowIso,
    });
  }

  db.customer_mac_matches = matches;
  db.customer_unified_records = unified;
  saveIntegrationDb(db);

  const stats = {
    total: matches.length,
    exactMatch: matches.filter((m) => m.confidence === 'Exact Match').length,
    multipleMatch: matches.filter((m) => m.confidence === 'Multiple Match').length,
    partialMatch: matches.filter((m) => m.confidence === 'Partial Match').length,
    conflict: matches.filter((m) => m.confidence === 'Conflict').length,
    unmatched: matches.filter((m) => m.confidence === 'Unmatched').length,
  };

  appendConnectionLog(
    'matcher',
    'info',
    'MAC Matcher',
    `Matched ${stats.exactMatch} exact, ${stats.partialMatch} partial, ${stats.multipleMatch} multi, ${stats.conflict} conflict, ${stats.unmatched} unmatched`,
  );

  return { matches, unified, stats };
}
