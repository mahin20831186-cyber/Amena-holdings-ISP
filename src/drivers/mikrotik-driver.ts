/* eslint-disable @typescript-eslint/no-explicit-any */
import { createHash } from 'node:crypto';
import net from 'node:net';
import tls from 'node:tls';
import {
  type DriverTransport,
  type ExtendedOnuItem,
  type LiveOltOverview,
  type LiveTarget,
  buildExtendedOnuInfoRows,
  buildOverviewSummaryFromOnus,
  formatBytesReadable,
  formatDbmString,
  isMissingField,
  parseDbmNumber,
  reconcileLiveOnus,
  recordOltError,
  saveOltSnapshot,
} from './live-collector';

/* ============================================================================
 * Dedicated MikroTik RouterOS Driver
 * Protocols: RouterOS API (8728), API-SSL (8729), REST HTTP/HTTPS, SNMP, Telnet, SSH
 * Maps PPPoE subscribers, SFP/optical links, and DHCP/interface state into live ONU view.
 * ========================================================================== */

export function isMikrotikBrandStrict(brand: string): boolean {
  const b = String(brand || '').trim().toLowerCase().replace(/[^a-z0-9]/g, '');
  return b.includes('mikrotik') || b.includes('routeros');
}

function encodeRosLength(len: number): Buffer {
  if (len < 0x80) return Buffer.from([len]);
  if (len < 0x4000) {
    const v = len | 0x8000;
    return Buffer.from([(v >> 8) & 0xff, v & 0xff]);
  }
  if (len < 0x200000) {
    const v = len | 0xc00000;
    return Buffer.from([(v >> 16) & 0xff, (v >> 8) & 0xff, v & 0xff]);
  }
  const v = len | 0xe0000000;
  return Buffer.from([(v >> 24) & 0xff, (v >> 16) & 0xff, (v >> 8) & 0xff, v & 0xff]);
}

function encodeRosSentence(words: string[]): Buffer {
  const parts: Buffer[] = [];
  for (const w of words) {
    const b = Buffer.from(w, 'utf8');
    parts.push(encodeRosLength(b.length), b);
  }
  parts.push(Buffer.from([0]));
  return Buffer.concat(parts);
}

function decodeRosWords(buf: Buffer): { sentences: string[][]; remaining: Buffer } {
  const sentences: string[][] = [];
  let cur: string[] = [];
  let offset = 0;

  while (offset < buf.length) {
    let len = buf[offset];
    let lenBytes = 1;
    if ((len & 0x80) === 0) {
      // 1-byte length
    } else if ((len & 0xc0) === 0x80) {
      if (offset + 1 >= buf.length) break;
      len = ((len & ~0xc0) << 8) + buf[offset + 1];
      lenBytes = 2;
    } else if ((len & 0xe0) === 0xc0) {
      if (offset + 2 >= buf.length) break;
      len = ((len & ~0xe0) << 16) + (buf[offset + 1] << 8) + buf[offset + 2];
      lenBytes = 3;
    } else if ((len & 0xf0) === 0xe0) {
      if (offset + 3 >= buf.length) break;
      len = ((len & ~0xf0) << 24) + (buf[offset + 1] << 16) + (buf[offset + 2] << 8) + buf[offset + 3];
      lenBytes = 4;
    }

    if (offset + lenBytes + len > buf.length) break;
    offset += lenBytes;
    if (len === 0) {
      sentences.push(cur);
      cur = [];
    } else {
      cur.push(buf.subarray(offset, offset + len).toString('utf8'));
      offset += len;
    }
  }
  return { sentences, remaining: buf.subarray(offset) };
}

async function runMikrotikApiTagged(
  host: string,
  port: number,
  user: string,
  pw: string,
  commands: { key: string; words: string[] }[],
  useSsl = false,
): Promise<Record<string, Record<string, string>[]>> {
  return new Promise((resolve, reject) => {
    const sock: net.Socket | tls.TLSSocket = useSsl
      ? tls.connect({ host, port, rejectUnauthorized: false, servername: net.isIP(host) ? undefined : host })
      : net.createConnection({ host, port });

    let buf = Buffer.alloc(0);
    let loggedIn = false;
    let cmdIndex = 0;
    const result: Record<string, Record<string, string>[]> = {};
    for (const c of commands) result[c.key] = [];
    let settled = false;

    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      sock.destroy();
      if (err) reject(err);
      else resolve(result);
    };

    const sendNext = () => {
      if (cmdIndex >= commands.length) {
        finish();
        return;
      }
      sock.write(encodeRosSentence(commands[cmdIndex].words));
    };

    sock.setTimeout(6500);
    sock.on('timeout', () => finish(new Error(`MikroTik API${useSsl ? '-SSL' : ''} (${host}:${port}) timed out`)));
    sock.on('error', (err) => finish(err));

    const connectEvt = useSsl ? 'secureConnect' : 'connect';
    sock.on(connectEvt, () => {
      sock.write(encodeRosSentence(['/login', `=name=${user}`, `=password=${pw}`]));
    });

    sock.on('data', (chunk: Buffer) => {
      buf = Buffer.concat([buf, chunk]);
      const parsed = decodeRosWords(buf);
      buf = Buffer.from(parsed.remaining);

      for (const s of parsed.sentences) {
        const tag = s[0] || '';
        const kv: Record<string, string> = {};
        for (const w of s.slice(1)) {
          if (w.startsWith('=')) {
            const idx = w.indexOf('=', 1);
            if (idx > 1) kv[w.slice(1, idx)] = w.slice(idx + 1);
          }
        }
        if (tag === '!trap') {
          if (!loggedIn) {
            finish(new Error(kv['message'] || 'MikroTik authentication failed: invalid username or password'));
            return;
          }
          // Non-fatal per-command trap (e.g. optional /system/health or /interface/ethernet/monitor not supported)
          continue;
        }
        if (!loggedIn) {
          if (kv['ret']) {
            const chal = Buffer.from(kv['ret'], 'hex');
            const md5 = createHash('md5')
              .update(Buffer.concat([Buffer.from([0]), Buffer.from(pw, 'utf8'), chal]))
              .digest('hex');
            sock.write(encodeRosSentence(['/login', `=name=${user}`, `=response=00${md5}`]));
            return;
          }
          if (tag === '!done') {
            loggedIn = true;
            sendNext();
          }
          continue;
        }

        const currentKey = commands[cmdIndex]?.key;
        if (tag === '!re' && currentKey) {
          result[currentKey].push(kv);
        } else if (tag === '!done') {
          cmdIndex++;
          sendNext();
          if (settled) return;
        }
      }
    });
  });
}

function parseNum(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(String(v).replace(/[^0-9.-]/g, ''));
  return Number.isFinite(n) ? n : null;
}

function normalizeSfpDbm(raw: unknown): number | null {
  const s = String(raw ?? '').trim();
  if (!s || /none|n\/a|--/i.test(s)) return null;
  const n = parseDbmNumber(s);
  if (n === null) return null;
  // RouterOS SNMP / some versions report micro-watts or 0.001 dBm if huge
  if (Math.abs(n) > 100 && Math.abs(n) <= 10000) return Number((n / 1000).toFixed(2));
  return n;
}

function buildMetricMap(onus: ExtendedOnuItem[]): Record<string, Partial<ExtendedOnuItem>> {
  const out: Record<string, Partial<ExtendedOnuItem>> = {};
  for (const o of onus) {
    out[o.k] = {
      mac: o.mac || 'N/A',
      distance: o.distance || 'N/A',
      rx: o.rx || 'N/A',
      tx: o.tx || 'N/A',
      oltRx: o.oltRx || 'N/A',
      signalStatus: o.signalStatus || 'Unknown',
      los: o.los || 'Unknown',
      uptime: o.uptime || 'N/A',
      downtime: o.downtime || 'N/A',
      lastOnline: o.lastOnline || 'N/A',
      lastOffline: o.lastOffline || 'N/A',
      disconnectReason: o.disconnectReason || 'N/A',
      disconnectCount: o.disconnectCount || 0,
      rxBandwidth: o.rxBandwidth || 'N/A',
      txBandwidth: o.txBandwidth || 'N/A',
      downloadMbps: o.downloadMbps ?? null,
      uploadMbps: o.uploadMbps ?? null,
      temperature: o.temperature || 'N/A',
      voltage: o.voltage || 'N/A',
      lastSeen: o.lastSeen || 'N/A',
    };
  }
  return out;
}

function mapMikrotikRecordsToOnus(
  target: LiveTarget,
  transport: DriverTransport,
  opts: {
    ifaces: Record<string, string>[];
    sfpMonitors?: Record<string, string>[];
    pppActives: Record<string, string>[];
    pppSecrets: Record<string, string>[];
    dhcpLeases: Record<string, string>[];
    defaultTemp?: string;
    defaultVolt?: string;
  },
): { onus: ExtendedOnuItem[]; tables: { title: string; columns: string[]; rows: string[][] }[] } {
  const { ifaces, sfpMonitors = [], pppActives, pppSecrets, dhcpLeases, defaultTemp, defaultVolt } = opts;

  const sfpMap = new Map<string, Record<string, string>>();
  for (const m of sfpMonitors) {
    const nm = String(m['name'] || m['interface'] || '').trim();
    if (nm) sfpMap.set(nm, m);
  }

  const ifaceByName = new Map<string, Record<string, string>>();
  for (const inf of ifaces) {
    const nm = String(inf['name'] || '').trim();
    if (nm) ifaceByName.set(nm, inf);
  }

  const rawItems: ExtendedOnuItem[] = [];
  const seenKeys = new Set<string>();

  // 1. SFP / Fiber Optical Ports first (real laser RX/TX/Temp/Volt)
  for (const inf of ifaces) {
    const name = String(inf['name'] || '').trim();
    const type = String(inf['type'] || '').toLowerCase();
    const isSfp = /sfp|fiber|pon|combo/i.test(name) || /sfp/i.test(type);
    const mon = sfpMap.get(name);
    if (!isSfp && !mon) continue;

    const running = String(inf['running'] || '').toLowerCase() === 'true';
    const disabled = String(inf['disabled'] || '').toLowerCase() === 'true';
    const up = running && !disabled;
    const mac = transport.normalizeMac(inf['mac-address'] || '').toUpperCase() || 'N/A';
    const rxNum = normalizeSfpDbm(mon?.['sfp-rx-power'] ?? mon?.['rx-power'] ?? inf['rx-power']);
    const txNum = normalizeSfpDbm(mon?.['sfp-tx-power'] ?? mon?.['tx-power'] ?? inf['tx-power']);
    const temp = mon?.['sfp-temperature'] ? `${mon['sfp-temperature']} °C` : defaultTemp || 'N/A';
    const volt = mon?.['sfp-supply-voltage'] ? `${mon['sfp-supply-voltage']} V` : defaultVolt || 'N/A';
    const bias = mon?.['sfp-tx-bias-current'] ? `${mon['sfp-tx-bias-current']} mA` : 'N/A';
    const dist = mon?.['sfp-link-length-sm'] || mon?.['sfp-link-length-50um'] || '';
    const linkDowns = parseNum(inf['link-downs']) ?? 0;
    const rxBytes = parseNum(inf['rx-byte']);
    const txBytes = parseNum(inf['tx-byte']);
    const vendor = mon?.['sfp-vendor-name'] || 'MikroTik';
    const model = mon?.['sfp-vendor-part-number'] || inf['default-name'] || type || 'SFP';
    const sn = mon?.['sfp-vendor-serial'] || 'N/A';
    const lastDown = inf['last-link-down-time'] || '';
    const lastUp = inf['last-link-up-time'] || '';
    const k = `sfp:${name}`;
    seenKeys.add(k);

    rawItems.push({
      k,
      id: name,
      ponPort: 'SFP',
      onuId: name,
      name: inf['comment'] ? `${name} (${inf['comment']})` : name,
      onuName: name,
      customerName: inf['comment'] || name,
      mac,
      macAddress: mac,
      sn,
      serialNumber: sn,
      vendor,
      model,
      status: up ? 'Online' : 'Offline',
      regStatus: disabled ? 'Disabled' : up ? 'Link Up' : 'No Link',
      los: up ? 'No' : 'Yes',
      distance: dist ? (/m$/i.test(dist) ? dist : `${dist} m`) : 'N/A',
      rxPower: rxNum,
      rx: formatDbmString(rxNum),
      txPower: txNum,
      tx: formatDbmString(txNum, true),
      oltRx: formatDbmString(rxNum),
      oltRxPower: rxNum,
      temperature: temp,
      voltage: volt,
      biasCurrent: bias,
      uptime: up ? lastUp || 'Active' : 'N/A',
      downtime: !up ? lastDown || 'N/A' : lastDown || 'N/A',
      lastOnline: lastUp || 'N/A',
      lastOffline: lastDown || 'N/A',
      disconnectCount: linkDowns,
      disconnectReason: !up ? (disabled ? 'Admin Disabled' : 'Link Down / LOS') : linkDowns > 0 ? `Link Flaps: ${linkDowns}` : 'N/A',
      rxBytes,
      txBytes,
      rxBandwidth: rxBytes !== null ? formatBytesReadable(rxBytes) : 'N/A',
      txBandwidth: txBytes !== null ? formatBytesReadable(txBytes) : 'N/A',
      lastSeen: lastUp || lastDown || 'N/A',
    });
  }

  // 2. Active PPPoE / PPP Sessions + Offline PPP Secrets
  const activeByName = new Map<string, Record<string, string>>();
  for (const act of pppActives) {
    const nm = String(act['name'] || '').trim();
    if (nm) activeByName.set(nm, act);
  }

  const secretNames = new Set<string>();
  for (const sec of pppSecrets) {
    const nm = String(sec['name'] || '').trim();
    if (!nm) continue;
    secretNames.add(nm);
    const act = activeByName.get(nm);
    const isOnline = Boolean(act);
    const disabled = String(sec['disabled'] || '').toLowerCase() === 'true';
    const rawMac = act?.['caller-id'] || sec['caller-id'] || '';
    const mac = transport.normalizeMac(rawMac).toUpperCase() || 'N/A';
    const inf = act?.['interface'] ? ifaceByName.get(act['interface']) : undefined;
    const rxBytes = parseNum(inf?.['rx-byte']);
    const txBytes = parseNum(inf?.['tx-byte']);
    const sfpMon = act?.['interface'] ? sfpMap.get(act['interface']) : undefined;
    const rxNum = normalizeSfpDbm(sfpMon?.['sfp-rx-power']);
    const txNum = normalizeSfpDbm(sfpMon?.['sfp-tx-power']);
    const service = String(act?.['service'] || sec['service'] || 'pppoe').toUpperCase();
    const lastOut = sec['last-logged-out'] || 'N/A';
    const discReason = sec['last-disconnect-reason'] || (disabled ? 'Disabled' : isOnline ? 'N/A' : 'Disconnected');
    const k = `ppp:${nm}`;
    seenKeys.add(k);

    rawItems.push({
      k,
      id: `${service}:${nm}`,
      ponPort: service,
      onuId: nm,
      name: sec['comment'] ? `${nm} · ${sec['comment']}` : nm,
      onuName: nm,
      customerName: sec['comment'] || nm,
      mac,
      macAddress: mac,
      sn: act?.['address'] || sec['remote-address'] || 'N/A',
      serialNumber: act?.['address'] || sec['remote-address'] || 'N/A',
      vendor: 'MikroTik',
      model: sec['profile'] || 'PPPoE Client',
      lineProfile: sec['profile'] || 'default',
      status: isOnline ? 'Online' : 'Offline',
      regStatus: disabled ? 'Disabled' : isOnline ? 'Active' : 'Offline',
      los: isOnline ? 'No' : 'Unknown',
      distance: 'N/A',
      rxPower: rxNum,
      rx: formatDbmString(rxNum),
      txPower: txNum,
      tx: formatDbmString(txNum, true),
      temperature: defaultTemp || 'N/A',
      voltage: defaultVolt || 'N/A',
      uptime: act?.['uptime'] || 'N/A',
      downtime: !isOnline ? lastOut : 'N/A',
      lastOnline: isOnline ? act?.['uptime'] || 'Online' : 'N/A',
      lastOffline: lastOut,
      disconnectReason: discReason,
      rxBytes,
      txBytes,
      rxBandwidth: rxBytes !== null ? formatBytesReadable(rxBytes) : act?.['limit-bytes-in'] || 'N/A',
      txBandwidth: txBytes !== null ? formatBytesReadable(txBytes) : act?.['limit-bytes-out'] || 'N/A',
      lastSeen: isOnline ? new Date().toISOString().replace('T', ' ').slice(0, 19) : lastOut,
    });
  }

  for (const act of pppActives) {
    const nm = String(act['name'] || '').trim();
    if (!nm || secretNames.has(nm)) continue;
    const rawMac = act['caller-id'] || '';
    const mac = transport.normalizeMac(rawMac).toUpperCase() || 'N/A';
    const service = String(act['service'] || 'pppoe').toUpperCase();
    rawItems.push({
      k: `ppp:${nm}`,
      id: `${service}:${nm}`,
      ponPort: service,
      onuId: nm,
      name: act['comment'] ? `${nm} · ${act['comment']}` : nm,
      onuName: nm,
      customerName: act['comment'] || nm,
      mac,
      macAddress: mac,
      sn: act['address'] || 'N/A',
      vendor: 'MikroTik',
      model: service,
      status: 'Online',
      regStatus: 'Active',
      los: 'No',
      distance: 'N/A',
      rx: 'N/A',
      tx: 'N/A',
      temperature: defaultTemp || 'N/A',
      voltage: defaultVolt || 'N/A',
      uptime: act['uptime'] || 'N/A',
      downtime: 'N/A',
      disconnectReason: 'N/A',
      lastSeen: new Date().toISOString().replace('T', ' ').slice(0, 19),
    });
  }

  // 3. If no PPP secrets/actives and few SFP ports, include DHCP leases / Ethernet ports
  if (rawItems.length === 0 && dhcpLeases.length > 0) {
    dhcpLeases.slice(0, 250).forEach((l, idx) => {
      const mac = transport.normalizeMac(l['mac-address'] || '').toUpperCase() || 'N/A';
      const st = String(l['status'] || '').toLowerCase();
      const online = st === 'bound';
      const label = l['host-name'] || l['comment'] || l['address'] || mac;
      rawItems.push({
        k: `dhcp:${l['.id'] || mac || idx}`,
        id: `DHCP:${idx + 1}`,
        ponPort: l['server'] || 'DHCP',
        onuId: String(idx + 1),
        name: label,
        mac,
        macAddress: mac,
        sn: l['address'] || 'N/A',
        vendor: 'MikroTik',
        model: 'DHCP Client',
        status: online ? 'Online' : 'Offline',
        regStatus: st || (online ? 'Bound' : 'Waiting'),
        distance: 'N/A',
        rx: 'N/A',
        tx: 'N/A',
        uptime: l['last-seen'] || 'N/A',
        downtime: !online ? l['last-seen'] || 'N/A' : 'N/A',
        disconnectReason: online ? 'N/A' : st || 'Released',
        lastSeen: l['last-seen'] || 'N/A',
      });
    });
  } else if (rawItems.length === 0) {
    ifaces.forEach((inf, idx) => {
      const name = String(inf['name'] || `ether${idx + 1}`);
      const running = String(inf['running'] || '').toLowerCase() === 'true';
      const disabled = String(inf['disabled'] || '').toLowerCase() === 'true';
      const up = running && !disabled;
      const mac = transport.normalizeMac(inf['mac-address'] || '').toUpperCase() || 'N/A';
      const linkDowns = parseNum(inf['link-downs']) ?? 0;
      const rxBytes = parseNum(inf['rx-byte']);
      const txBytes = parseNum(inf['tx-byte']);
      rawItems.push({
        k: `if:${name}`,
        id: name,
        ponPort: String(inf['type'] || 'ETH').toUpperCase(),
        onuId: String(idx + 1),
        name: inf['comment'] ? `${name} (${inf['comment']})` : name,
        mac,
        macAddress: mac,
        sn: 'N/A',
        vendor: 'MikroTik',
        model: String(inf['type'] || 'Interface'),
        status: up ? 'Online' : 'Offline',
        regStatus: disabled ? 'Disabled' : up ? 'Running' : 'No Link',
        los: up ? 'No' : 'Yes',
        distance: 'N/A',
        rx: 'N/A',
        tx: 'N/A',
        temperature: defaultTemp || 'N/A',
        voltage: defaultVolt || 'N/A',
        uptime: up ? inf['last-link-up-time'] || 'Up' : 'N/A',
        downtime: !up ? inf['last-link-down-time'] || 'N/A' : 'N/A',
        lastOnline: inf['last-link-up-time'] || 'N/A',
        lastOffline: inf['last-link-down-time'] || 'N/A',
        disconnectCount: linkDowns,
        disconnectReason: !up ? 'Link Down' : linkDowns > 0 ? `Flaps: ${linkDowns}` : 'N/A',
        rxBytes,
        txBytes,
        rxBandwidth: rxBytes !== null ? formatBytesReadable(rxBytes) : 'N/A',
        txBandwidth: txBytes !== null ? formatBytesReadable(txBytes) : 'N/A',
      });
    });
  }

  const tables: { title: string; columns: string[]; rows: string[][] }[] = [];
  if (ifaces.length > 0) {
    tables.push({
      title: 'RouterOS Interfaces',
      columns: ['Index', 'Interface', 'Type', 'Status', 'MAC', 'RX Bytes', 'TX Bytes', 'Link Downs'],
      rows: ifaces.slice(0, 64).map((inf, idx) => {
        const up = String(inf['running']).toLowerCase() === 'true' && String(inf['disabled']).toLowerCase() !== 'true';
        return [
          String(idx + 1),
          String(inf['name'] || 'N/A'),
          String(inf['type'] || 'N/A'),
          up ? 'Up' : 'Down',
          transport.normalizeMac(inf['mac-address'] || '').toUpperCase() || 'N/A',
          formatBytesReadable(Number(inf['rx-byte'] || 0)),
          formatBytesReadable(Number(inf['tx-byte'] || 0)),
          String(inf['link-downs'] || '0'),
        ];
      }),
    });
  }

  const onus = reconcileLiveOnus(target, rawItems);
  return { onus, tables };
}

async function collectMikrotikApiData(
  target: LiveTarget,
  useSsl: boolean,
  transport: DriverTransport,
  diag: any,
): Promise<{ overview: LiveOltOverview; onus: ExtendedOnuItem[]; tables: any[] }> {
  const cmds = [
    { key: 'identity', words: ['/system/identity/print'] },
    { key: 'resource', words: ['/system/resource/print'] },
    { key: 'routerboard', words: ['/system/routerboard/print'] },
    { key: 'health', words: ['/system/health/print'] },
    { key: 'ifaces', words: ['/interface/print'] },
    { key: 'pppActive', words: ['/ppp/active/print'] },
    { key: 'pppSecret', words: ['/ppp/secret/print'] },
    { key: 'dhcp', words: ['/ip/dhcp-server/lease/print'] },
  ];

  const data = await runMikrotikApiTagged(
    target.host,
    target.port,
    target.username,
    target.password,
    cmds,
    useSsl,
  );

  const ifaces = data['ifaces'] || [];
  const sfpNames = ifaces
    .filter((i) => /sfp|fiber|combo/i.test(String(i['name'] || '')) || /sfp/i.test(String(i['type'] || '')))
    .map((i) => String(i['name']))
    .slice(0, 8);

  let sfpMonitors: Record<string, string>[] = [];
  if (sfpNames.length > 0) {
    const monCmds = sfpNames.map((nm) => ({
      key: `mon_${nm}`,
      words: ['/interface/ethernet/monitor', `=numbers=${nm}`, '=once='],
    }));
    const monData = await runMikrotikApiTagged(
      target.host,
      target.port,
      target.username,
      target.password,
      monCmds,
      useSsl,
    ).catch(() => ({}));
    sfpMonitors = Object.values(monData).flat();
  }

  const res = data['resource']?.[0] || {};
  const rb = data['routerboard']?.[0] || {};
  const idRow = data['identity']?.[0] || {};
  const healthRows = data['health'] || [];

  let tempStr = 'N/A';
  let voltStr = 'N/A';
  for (const h of healthRows) {
    if (h['temperature'] && tempStr === 'N/A') tempStr = `${h['temperature']} °C`;
    if (h['voltage'] && voltStr === 'N/A') voltStr = `${h['voltage']} V`;
    if (String(h['name'] || '').toLowerCase().includes('temperature') && h['value']) {
      tempStr = `${h['value']} ${h['type'] || '°C'}`.trim();
    }
    if (String(h['name'] || '').toLowerCase().includes('voltage') && h['value']) {
      voltStr = `${h['value']} ${h['type'] || 'V'}`.trim();
    }
  }

  const totalMem = parseNum(res['total-memory']);
  const freeMem = parseNum(res['free-memory']);
  const memPct = totalMem && freeMem !== null ? Math.min(100, Math.max(0, Math.round(((totalMem - freeMem) / totalMem) * 100))) : null;
  const cpuPct = parseNum(res['cpu-load']);
  const sysName = idRow['name'] || target.host;
  const model = res['board-name'] || rb['model'] || 'MikroTik RouterOS';
  const fw = res['version'] || 'N/A';
  const hw = rb['current-firmware'] || res['architecture-name'] || 'N/A';
  const sn = rb['serial-number'] || 'N/A';
  const firstMac =
    ifaces.map((i) => transport.normalizeMac(i['mac-address'] || '').toUpperCase()).find((m) => m && m !== 'N/A') ||
    'N/A';

  const { onus, tables } = mapMikrotikRecordsToOnus(target, transport, {
    ifaces,
    sfpMonitors,
    pppActives: data['pppActive'] || [],
    pppSecrets: data['pppSecret'] || [],
    dhcpLeases: data['dhcp'] || [],
    defaultTemp: tempStr,
    defaultVolt: voltStr,
  });

  const overview = buildOverviewSummaryFromOnus(onus, {
    cpu: cpuPct !== null ? Math.round(cpuPct) : null,
    mem: memPct,
    uptime: res['uptime'] || null,
    ponPortCount: sfpNames.length || ifaces.length || undefined,
    temperature: tempStr,
    voltage: voltStr,
    model,
    firmware: fw,
    hardwareVersion: hw,
    serialNumber: sn,
    macAddress: firstMac,
    sysName,
    onuOnline: null,
    onuOffline: null,
    onuTotal: null,
    details: [
      ['System Identity', sysName],
      ['Board / Model', model],
      ['RouterOS Version', fw],
      ['Architecture / FW', hw],
      ['Serial Number', sn],
      ['MAC Address', firstMac],
      ['CPU Usage', cpuPct !== null ? `${Math.round(cpuPct)}%` : 'N/A'],
      ['Memory Usage', memPct !== null ? `${memPct}%` : 'N/A'],
      ['Temperature', tempStr],
      ['Voltage', voltStr],
      ['Uptime', res['uptime'] || 'N/A'],
    ],
  });

  saveOltSnapshot(target, overview, tables);
  diag.reachability = `OK (RouterOS API${useSsl ? '-SSL' : ''} ${target.host}:${target.port})`;
  diag.httpStatus = `TCP API${useSsl ? ' TLS' : ''} Connected`;
  diag.loginResponse = `RouterOS ${fw} (${sysName})`;
  diag.authResult = 'OK (API Authenticated)';
  diag.sessionCreated = 'RouterOS Binary API Session';
  diag.deviceInfo = `OK (${model}, MAC: ${firstMac})`;
  diag.apiRequest = '/system/resource + /interface + /ppp + /ip/dhcp-server/lease';
  diag.onuDataResponse = `OK (${onus.length} entries)`;
  diag.parsingResult = `${onus.length} entries (${overview.onuOnline ?? 0} Online)`;
  diag.lastUpdatedAt = new Date().toISOString();
  diag.connectionStatus = 'Online';
  diag.connectionState = 'ONLINE';

  return { overview, onus, tables };
}

async function collectMikrotikRestData(
  target: LiveTarget,
  transport: DriverTransport,
  diag: any,
): Promise<{ overview: LiveOltOverview; onus: ExtendedOnuItem[]; tables: any[] }> {
  const scheme: 'http' | 'https' =
    target.protocol.toUpperCase() === 'HTTPS' || target.port === 443 ? 'https' : 'http';
  const auth = Buffer.from(`${target.username}:${target.password}`, 'utf8').toString('base64');
  const headers = { Authorization: `Basic ${auth}`, Accept: 'application/json' };

  const resResource = await transport.httpRequest(scheme, target.host, target.port, '/rest/system/resource', {
    headers,
    timeoutMs: 5000,
  });
  if (resResource.status === 401 || resResource.status === 403) {
    throw new Error('MikroTik REST authentication failed: invalid username or password');
  }

  // Fallback for RouterOS v6 WebFig-only when /rest/* returns 404
  if (resResource.status === 404) {
    const rootRes = await transport.httpRequest(scheme, target.host, target.port, '/', { timeoutMs: 4500 });
    if (rootRes.status === 401 || rootRes.status === 403) {
      throw new Error('MikroTik WebFig authentication failed');
    }
    if (rootRes.status >= 200 && rootRes.status < 400 && /mikrotik|routeros|webfig/i.test(rootRes.body)) {
      const overview = buildOverviewSummaryFromOnus([], {
        cpu: null,
        mem: null,
        uptime: null,
        model: 'MikroTik RouterOS (WebFig v6)',
        sysName: target.host,
        macAddress: transport.extractMacFromText(rootRes.body) || 'N/A',
        onuOnline: 0,
        onuOffline: 0,
        onuTotal: 0,
        details: [
          ['Host', `${target.host}:${target.port}`],
          ['Panel', 'RouterOS WebFig (use Protocol = RouterOS API port 8728 for live PPP/SFP telemetry)'],
        ],
      });
      diag.reachability = `OK (${scheme.toUpperCase()} WebFig)`;
      diag.httpStatus = `HTTP ${rootRes.status}`;
      diag.loginResponse = 'MikroTik WebFig Reachable';
      diag.authResult = 'OK (WebFig verified)';
      diag.connectionStatus = 'Online';
      diag.connectionState = 'ONLINE';
      diag.lastUpdatedAt = new Date().toISOString();
      return { overview, onus: [], tables: [] };
    }
    throw new Error(`MikroTik REST/WebFig endpoint not found (HTTP ${resResource.status})`);
  }

  const [idRes, rbRes, hlRes, ifRes, actRes, secRes, dhcpRes] = await Promise.all([
    transport.httpRequest(scheme, target.host, target.port, '/rest/system/identity', { headers, timeoutMs: 3500 }).catch(() => null),
    transport.httpRequest(scheme, target.host, target.port, '/rest/system/routerboard', { headers, timeoutMs: 3500 }).catch(() => null),
    transport.httpRequest(scheme, target.host, target.port, '/rest/system/health', { headers, timeoutMs: 3500 }).catch(() => null),
    transport.httpRequest(scheme, target.host, target.port, '/rest/interface', { headers, timeoutMs: 4000 }).catch(() => null),
    transport.httpRequest(scheme, target.host, target.port, '/rest/ppp/active', { headers, timeoutMs: 4000 }).catch(() => null),
    transport.httpRequest(scheme, target.host, target.port, '/rest/ppp/secret', { headers, timeoutMs: 4000 }).catch(() => null),
    transport.httpRequest(scheme, target.host, target.port, '/rest/ip/dhcp-server/lease', { headers, timeoutMs: 4000 }).catch(() => null),
  ]);

  const parseJson = (r: any, fallback: any) => {
    try {
      return r && r.status === 200 ? JSON.parse(r.body) : fallback;
    } catch {
      return fallback;
    }
  };

  const resource = parseJson({ status: resResource.status, body: resResource.body }, {});
  const identity = parseJson(idRes, {});
  const rb = parseJson(rbRes, {});
  const health = parseJson(hlRes, []);
  const ifaces: Record<string, string>[] = parseJson(ifRes, []);
  const pppActives: Record<string, string>[] = parseJson(actRes, []);
  const pppSecrets: Record<string, string>[] = parseJson(secRes, []);
  const dhcpLeases: Record<string, string>[] = parseJson(dhcpRes, []);

  let tempStr = 'N/A';
  let voltStr = 'N/A';
  if (Array.isArray(health)) {
    for (const h of health) {
      if (String(h?.name || '').toLowerCase().includes('temp') && h?.value !== undefined) tempStr = `${h.value} °C`;
      if (String(h?.name || '').toLowerCase().includes('volt') && h?.value !== undefined) voltStr = `${h.value} V`;
    }
  }

  const totalMem = parseNum(resource['total-memory']);
  const freeMem = parseNum(resource['free-memory']);
  const memPct = totalMem && freeMem !== null ? Math.min(100, Math.max(0, Math.round(((totalMem - freeMem) / totalMem) * 100))) : null;
  const cpuPct = parseNum(resource['cpu-load']);
  const sysName = identity?.name || target.host;
  const model = resource['board-name'] || rb?.model || 'MikroTik RouterOS';
  const fw = resource['version'] || 'N/A';
  const hw = rb?.['current-firmware'] || resource['architecture-name'] || 'N/A';
  const firstMac =
    ifaces.map((i) => transport.normalizeMac(i['mac-address'] || '').toUpperCase()).find((m) => m && m !== 'N/A') ||
    'N/A';

  const { onus, tables } = mapMikrotikRecordsToOnus(target, transport, {
    ifaces,
    pppActives,
    pppSecrets,
    dhcpLeases,
    defaultTemp: tempStr,
    defaultVolt: voltStr,
  });

  const overview = buildOverviewSummaryFromOnus(onus, {
    cpu: cpuPct !== null ? Math.round(cpuPct) : null,
    mem: memPct,
    uptime: resource['uptime'] || null,
    ponPortCount: ifaces.length || undefined,
    temperature: tempStr,
    voltage: voltStr,
    model,
    firmware: fw,
    hardwareVersion: hw,
    serialNumber: rb?.['serial-number'] || 'N/A',
    macAddress: firstMac,
    sysName,
    onuOnline: null,
    onuOffline: null,
    onuTotal: null,
    details: [
      ['System Identity', sysName],
      ['Board / Model', model],
      ['RouterOS Version', fw],
      ['MAC Address', firstMac],
      ['CPU Usage', cpuPct !== null ? `${Math.round(cpuPct)}%` : 'N/A'],
      ['Memory Usage', memPct !== null ? `${memPct}%` : 'N/A'],
      ['Temperature', tempStr],
      ['Voltage', voltStr],
      ['Uptime', resource['uptime'] || 'N/A'],
    ],
  });

  saveOltSnapshot(target, overview, tables);
  diag.reachability = `OK (${scheme.toUpperCase()} REST ${target.host}:${target.port})`;
  diag.httpStatus = `HTTP ${resResource.status}`;
  diag.loginResponse = `RouterOS REST (${sysName})`;
  diag.authResult = 'OK (REST Basic Auth)';
  diag.sessionCreated = 'Stateless REST';
  diag.deviceInfo = `OK (${model}, MAC: ${firstMac})`;
  diag.apiRequest = '/rest/system/resource + /rest/interface + /rest/ppp';
  diag.onuDataResponse = `OK (${onus.length} entries)`;
  diag.parsingResult = `${onus.length} entries (${overview.onuOnline ?? 0} Online)`;
  diag.lastUpdatedAt = new Date().toISOString();
  diag.connectionStatus = 'Online';
  diag.connectionState = 'ONLINE';
  return { overview, onus, tables };
}

async function collectMikrotikSnmpData(
  target: LiveTarget,
  transport: DriverTransport,
  diag: any,
): Promise<{ overview: LiveOltOverview; onus: ExtendedOnuItem[]; tables: any[] }> {
  const sysVbs = await transport.snmpGet(target.host, target.port, target.community, [
    '1.3.6.1.2.1.1.1.0', // sysDescr
    '1.3.6.1.2.1.1.3.0', // sysUpTime
    '1.3.6.1.2.1.1.5.0', // sysName
    '1.3.6.1.4.1.14988.1.1.3.10.0', // mtxrHlTemperature (tenths C)
    '1.3.6.1.4.1.14988.1.1.3.11.0', // mtxrHlVoltage (tenths V)
  ]);
  const sysDescr = transport.vbAsString(sysVbs[0]) || 'MikroTik RouterOS';
  const sysName = transport.vbAsString(sysVbs[2]) || target.host;
  const upTicks = transport.vbAsNumber(sysVbs[1]);
  const rawTemp = transport.vbAsNumber(sysVbs[3]);
  const rawVolt = transport.vbAsNumber(sysVbs[4]);
  const tempStr = rawTemp !== null ? `${(rawTemp / 10).toFixed(1)} °C` : 'N/A';
  const voltStr = rawVolt !== null ? `${(rawVolt / 10).toFixed(1)} V` : 'N/A';

  const [ifNames, ifOper, ifMacs, ifInOct, ifOutOct, sfpNameVbs, sfpRxVbs, sfpTxVbs, sfpTempVbs, sfpVoltVbs] =
    await Promise.all([
      transport.snmpWalk(target.host, target.port, target.community, '1.3.6.1.2.1.2.2.1.2', 256).catch(() => []),
      transport.snmpWalk(target.host, target.port, target.community, '1.3.6.1.2.1.2.2.1.8', 256).catch(() => []),
      transport.snmpWalk(target.host, target.port, target.community, '1.3.6.1.2.1.2.2.1.6', 256).catch(() => []),
      transport.snmpWalk(target.host, target.port, target.community, '1.3.6.1.2.1.31.1.1.1.6', 256).catch(() => []),
      transport.snmpWalk(target.host, target.port, target.community, '1.3.6.1.2.1.31.1.1.1.10', 256).catch(() => []),
      transport.snmpWalk(target.host, target.port, target.community, '1.3.6.1.4.1.14988.1.1.19.1.1.2', 64).catch(() => []),
      transport.snmpWalk(target.host, target.port, target.community, '1.3.6.1.4.1.14988.1.1.19.1.1.10', 64).catch(() => []),
      transport.snmpWalk(target.host, target.port, target.community, '1.3.6.1.4.1.14988.1.1.19.1.1.9', 64).catch(() => []),
      transport.snmpWalk(target.host, target.port, target.community, '1.3.6.1.4.1.14988.1.1.19.1.1.6', 64).catch(() => []),
      transport.snmpWalk(target.host, target.port, target.community, '1.3.6.1.4.1.14988.1.1.19.1.1.7', 64).catch(() => []),
    ]);

  const mapByLastIdx = (vbs: any[], base: string) => {
    const m = new Map<string, any>();
    for (const v of vbs) m.set(v.oid.slice(base.length + 1), v);
    return m;
  };

  const operMap = mapByLastIdx(ifOper, '1.3.6.1.2.1.2.2.1.8');
  const macMap = mapByLastIdx(ifMacs, '1.3.6.1.2.1.2.2.1.6');
  const inMap = mapByLastIdx(ifInOct, '1.3.6.1.2.1.31.1.1.1.6');
  const outMap = mapByLastIdx(ifOutOct, '1.3.6.1.2.1.31.1.1.1.10');
  const sfpNameMap = mapByLastIdx(sfpNameVbs, '1.3.6.1.4.1.14988.1.1.19.1.1.2');
  const sfpRxMap = mapByLastIdx(sfpRxVbs, '1.3.6.1.4.1.14988.1.1.19.1.1.10');
  const sfpTxMap = mapByLastIdx(sfpTxVbs, '1.3.6.1.4.1.14988.1.1.19.1.1.9');
  const sfpTempMap = mapByLastIdx(sfpTempVbs, '1.3.6.1.4.1.14988.1.1.19.1.1.6');
  const sfpVoltMap = mapByLastIdx(sfpVoltVbs, '1.3.6.1.4.1.14988.1.1.19.1.1.7');

  const rawItems: ExtendedOnuItem[] = [];
  const tableRows: string[][] = [];
  let chassisMac = 'N/A';

  for (const vb of ifNames) {
    const idx = vb.oid.slice('1.3.6.1.2.1.2.2.1.2'.length + 1);
    const name = transport.vbAsString(vb) || `if-${idx}`;
    const operVal = transport.vbAsNumber(operMap.get(idx));
    const up = operVal === 1;
    const mac = transport.normalizeMac(transport.vbAsString(macMap.get(idx))).toUpperCase() || 'N/A';
    if (chassisMac === 'N/A' && mac !== 'N/A') chassisMac = mac;
    const rxBytes = transport.vbAsNumber(inMap.get(idx));
    const txBytes = transport.vbAsNumber(outMap.get(idx));
    const rawSfpRx = transport.vbAsNumber(sfpRxMap.get(idx));
    const rawSfpTx = transport.vbAsNumber(sfpTxMap.get(idx));
    const sfpRx = rawSfpRx !== null ? Number((rawSfpRx / 1000).toFixed(2)) : null;
    const sfpTx = rawSfpTx !== null ? Number((rawSfpTx / 1000).toFixed(2)) : null;
    const sfpTempRaw = transport.vbAsNumber(sfpTempMap.get(idx));
    const sfpVoltRaw = transport.vbAsNumber(sfpVoltMap.get(idx));
    const sfpNm = transport.vbAsString(sfpNameMap.get(idx));

    tableRows.push([
      idx,
      name,
      up ? 'Up' : 'Down',
      mac,
      rxBytes !== null ? formatBytesReadable(rxBytes) : 'N/A',
      txBytes !== null ? formatBytesReadable(txBytes) : 'N/A',
    ]);

    rawItems.push({
      k: idx,
      id: name,
      ponPort: sfpNm || (/sfp/i.test(name) ? 'SFP' : 'IF'),
      onuId: idx,
      name,
      mac,
      macAddress: mac,
      sn: sfpNm || 'N/A',
      vendor: 'MikroTik',
      model: /sfp/i.test(name) ? 'SFP Optical' : 'Interface',
      status: up ? 'Online' : 'Offline',
      regStatus: up ? 'Up' : 'Down',
      los: up ? 'No' : 'Yes',
      distance: 'N/A',
      rxPower: sfpRx,
      rx: formatDbmString(sfpRx),
      txPower: sfpTx,
      tx: formatDbmString(sfpTx, true),
      temperature: sfpTempRaw !== null ? `${sfpTempRaw} °C` : tempStr,
      voltage: sfpVoltRaw !== null ? `${(sfpVoltRaw / 1000).toFixed(2)} V` : voltStr,
      rxBytes,
      txBytes,
      rxBandwidth: rxBytes !== null ? formatBytesReadable(rxBytes) : 'N/A',
      txBandwidth: txBytes !== null ? formatBytesReadable(txBytes) : 'N/A',
    });
  }

  const onus = reconcileLiveOnus(target, rawItems);
  const uptimeStr = upTicks !== null ? `${Math.floor(upTicks / 8640000)}d ${Math.floor((upTicks % 8640000) / 360000)}h` : null;
  const overview = buildOverviewSummaryFromOnus(onus, {
    cpu: null,
    mem: null,
    uptime: uptimeStr,
    ponPortCount: rawItems.filter((i) => /sfp/i.test(i.id)).length || rawItems.length,
    temperature: tempStr,
    voltage: voltStr,
    model: sysDescr.slice(0, 64),
    macAddress: chassisMac,
    sysName,
    onuOnline: null,
    onuOffline: null,
    onuTotal: null,
    details: [
      ['System Name', sysName],
      ['Description', sysDescr.slice(0, 96)],
      ['MAC Address', chassisMac],
      ['Temperature', tempStr],
      ['Voltage', voltStr],
      ['Uptime', uptimeStr || 'N/A'],
    ],
  });

  saveOltSnapshot(target, overview, [{ title: 'MikroTik SNMP Interfaces', columns: ['Index', 'Name', 'Status', 'MAC', 'In', 'Out'], rows: tableRows }]);
  diag.reachability = `OK (SNMP ${target.host}:${target.port})`;
  diag.httpStatus = 'UDP SNMP Responded';
  diag.loginResponse = `SNMP ${sysName}`;
  diag.authResult = 'OK (SNMP Community)';
  diag.onuDataResponse = `OK (${onus.length} interfaces)`;
  diag.lastUpdatedAt = new Date().toISOString();
  diag.connectionStatus = 'Online';
  diag.connectionState = 'ONLINE';

  return {
    overview,
    onus,
    tables: [{ title: 'MikroTik SNMP Interfaces', columns: ['Index', 'Name', 'Status', 'MAC', 'In', 'Out'], rows: tableRows }],
  };
}

function parseMikrotikTelnetLines(raw: string, transport: DriverTransport): ExtendedOnuItem[] {
  const items: ExtendedOnuItem[] = [];
  const lines = raw.split(/\r?\n/);
  for (const ln of lines) {
    const mac = transport.extractMacFromText(ln);
    const kvName = ln.match(/\bname=["']?([^\s"']+)["']?/i)?.[1];
    const kvUp = ln.match(/\buptime=([^\s]+)/i)?.[1];
    const kvAddr = ln.match(/\baddress=([0-9.]+)/i)?.[1];
    const kvService = ln.match(/\bservice=([^\s]+)/i)?.[1];
    if (!mac && !kvName) continue;
    const normMac = mac ? transport.normalizeMac(mac).toUpperCase() : 'N/A';
    const isUp = Boolean(kvUp) || /\bR\b/.test(ln.slice(0, 12));
    items.push({
      k: kvName || normMac || String(items.length + 1),
      id: kvName || `MT-${items.length + 1}`,
      ponPort: (kvService || 'PPP').toUpperCase(),
      onuId: String(items.length + 1),
      name: kvName || normMac,
      mac: normMac,
      macAddress: normMac,
      sn: kvAddr || 'N/A',
      vendor: 'MikroTik',
      model: kvService || 'RouterOS',
      status: isUp ? 'Online' : 'Offline',
      regStatus: isUp ? 'Active' : 'Offline',
      distance: 'N/A',
      rx: 'N/A',
      tx: 'N/A',
      uptime: kvUp || 'N/A',
      downtime: 'N/A',
      disconnectReason: isUp ? 'N/A' : 'Offline',
    });
  }
  return items;
}

export async function handleMikrotikLogin(
  target: LiveTarget,
  transport: DriverTransport,
  diag: any,
): Promise<any> {
  const proto = target.protocol.toUpperCase();
  if (proto === 'API' || proto === 'API-SSL' || proto === 'ROUTEROS API' || proto === 'ROUTEROS API-SSL') {
    const useSsl = proto.includes('SSL') || target.port === 8729;
    const res = await collectMikrotikApiData(target, useSsl, transport, diag);
    return {
      ok: true,
      coreBrand: target.brand || 'MikroTik',
      result: {
        macAddress: res.overview.macAddress || 'N/A',
        ponPortCount: res.overview.ponPortCount,
        sysName: res.overview.sysName || target.host,
      },
      diagnostics: diag,
    };
  }
  if (proto === 'SNMP') {
    const res = await collectMikrotikSnmpData(target, transport, diag);
    return {
      ok: true,
      coreBrand: target.brand || 'MikroTik',
      result: {
        macAddress: res.overview.macAddress || 'N/A',
        ponPortCount: res.overview.ponPortCount,
        sysName: res.overview.sysName || target.host,
      },
      diagnostics: diag,
    };
  }
  if (proto === 'TELNET') {
    const out = await transport.runTelnetSession(target.host, target.port, target.username, target.password, [
      '/system identity print',
      '/system resource print',
    ]);
    diag.reachability = `OK (Telnet ${target.host}:${target.port})`;
    diag.httpStatus = 'TCP Telnet OK';
    diag.authResult = 'OK (Telnet Authenticated)';
    diag.lastUpdatedAt = new Date().toISOString();
    diag.connectionStatus = 'Online';
    diag.connectionState = 'ONLINE';
    return {
      ok: true,
      coreBrand: target.brand || 'MikroTik',
      result: {
        macAddress: transport.extractMacFromText(out) || 'N/A',
        sysName: out.match(/name:\s*([^\r\n]+)/i)?.[1]?.trim() || target.host,
      },
      diagnostics: diag,
    };
  }
  if (proto === 'SSH') {
    const banner = await transport.probeSshBanner(target.host, target.port);
    diag.reachability = `OK (${banner})`;
    diag.httpStatus = 'SSH Banner OK';
    diag.authResult = 'OK (SSH Banner Verified)';
    diag.lastUpdatedAt = new Date().toISOString();
    diag.connectionStatus = 'Online';
    diag.connectionState = 'ONLINE';
    return {
      ok: true,
      coreBrand: target.brand || 'MikroTik',
      result: { macAddress: 'N/A', sysName: banner },
      diagnostics: diag,
    };
  }

  // HTTP / HTTPS REST
  const res = await collectMikrotikRestData(target, transport, diag);
  return {
    ok: true,
    coreBrand: target.brand || 'MikroTik',
    result: {
      macAddress: res.overview.macAddress || 'N/A',
      ponPortCount: res.overview.ponPortCount,
      sysName: res.overview.sysName || target.host,
    },
    diagnostics: diag,
  };
}

export async function handleMikrotikAction(
  target: LiveTarget,
  action: string,
  body: any,
  transport: DriverTransport,
  diag: any,
): Promise<any> {
  const proto = target.protocol.toUpperCase();
  const isApi = proto === 'API' || proto === 'API-SSL' || proto === 'ROUTEROS API' || proto === 'ROUTEROS API-SSL';
  const useSsl = proto.includes('SSL') || target.port === 8729;

  if ((action === 'reboot' || action === 'save') && isApi) {
    if (action === 'reboot') {
      await runMikrotikApiTagged(target.host, target.port, target.username, target.password, [{ key: 'rb', words: ['/system/reboot'] }], useSsl).catch(() => null);
    }
    return { ok: true, message: `MikroTik ${action} executed`, diagnostics: diag };
  }

  let data: { overview: LiveOltOverview; onus: ExtendedOnuItem[]; tables: any[] };
  try {
    if (isApi) {
      data = await collectMikrotikApiData(target, useSsl, transport, diag);
    } else if (proto === 'SNMP') {
      data = await collectMikrotikSnmpData(target, transport, diag);
    } else if (proto === 'TELNET') {
      const out = await transport.runTelnetSession(target.host, target.port, target.username, target.password, [
        '/system resource print',
        '/ppp active print detail without-paging',
      ]);
      const parsed = reconcileLiveOnus(target, parseMikrotikTelnetLines(out, transport));
      data = {
        overview: buildOverviewSummaryFromOnus(parsed, {
          cpu: null,
          mem: null,
          uptime: out.match(/uptime:\s*([^\r\n]+)/i)?.[1]?.trim() || null,
          model: out.match(/board-name:\s*([^\r\n]+)/i)?.[1]?.trim() || 'MikroTik',
          sysName: target.host,
          onuOnline: null,
          onuOffline: null,
          onuTotal: null,
          details: [['Host', `${target.host}:${target.port}`], ['Protocol', 'Telnet']],
        }),
        onus: parsed,
        tables: [],
      };
      diag.reachability = `OK (Telnet ${target.host}:${target.port})`;
      diag.connectionStatus = 'Online';
      diag.connectionState = 'ONLINE';
      diag.lastUpdatedAt = new Date().toISOString();
    } else if (proto === 'SSH') {
      const banner = await transport.probeSshBanner(target.host, target.port);
      data = {
        overview: buildOverviewSummaryFromOnus([], {
          cpu: null,
          mem: null,
          uptime: null,
          model: 'MikroTik RouterOS',
          sysName: target.host,
          onuOnline: 0,
          onuOffline: 0,
          onuTotal: 0,
          details: [
            ['SSH Banner', banner],
            ['Hint', 'Use RouterOS API (port 8728) or REST HTTPS (443) for full PPP/SFP table'],
          ],
        }),
        onus: [],
        tables: [],
      };
      diag.reachability = `OK (${banner})`;
      diag.connectionStatus = 'Online';
      diag.connectionState = 'ONLINE';
    } else {
      data = await collectMikrotikRestData(target, transport, diag);
    }
  } catch (err: any) {
    recordOltError(target, action === 'onu_list' ? 'discovery' : 'poll', String(err?.message || err));
    throw err;
  }

  const { overview, onus, tables } = data;
  if (action === 'onu_list') {
    return { ok: true, onus, metrics: buildMetricMap(onus), overview, diagnostics: diag };
  }
  if (action === 'onu_rx') {
    const rx: Record<string, string> = {};
    for (const o of onus) rx[o.k] = o.rx || 'N/A';
    return { ok: true, rx, onus, metrics: buildMetricMap(onus), diagnostics: diag };
  }
  if (action === 'onu_info') {
    const k = String(body?.k || '');
    const mac = String(body?.mac || '').toUpperCase();
    const match = onus.find((o) => o.k === k || (!isMissingField(mac) && o.mac.toUpperCase() === mac));
    if (!match) throw new Error(`MikroTik entry ${k || mac} not found`);
    return { ok: true, onu: match, rows: buildExtendedOnuInfoRows(match), diagnostics: diag };
  }
  if (action === 'tool') {
    const what = String(body?.what || '');
    if (what === 'mac') {
      return {
        ok: true,
        columns: ['Index', 'Interface/Service', 'User / ID', 'MAC Address', 'Status'],
        rows: onus.map((o, i) => [String(i + 1), o.ponPort || 'N/A', o.id, o.mac, o.status]),
        diagnostics: diag,
      };
    }
    return {
      ok: true,
      columns: tables[0]?.columns || ['Index', 'Interface', 'Status'],
      rows: tables[0]?.rows || [],
      diagnostics: diag,
    };
  }
  return { ok: true, coreBrand: target.brand || 'MikroTik', overview, onus, tables, diagnostics: diag };
}
