/* eslint-disable @typescript-eslint/no-explicit-any */
import { createHash } from 'node:crypto';
import {
  type DriverTransport,
  type ExtendedOnuItem,
  type LiveOltOverview,
  type LiveTarget,
  buildExtendedOnuInfoRows,
  buildOverviewSummaryFromOnus,
  formatDbmString,
  isMissingField,
  parseDbmNumber,
  parseRateStringToMbps,
  reconcileLiveOnus,
  recordOltError,
  saveOltSnapshot,
} from './live-collector';

/* ============================================================================
 * Dedicated Corelink Live Data Driver (/sw.cgi XML RPC, EPON OLD .asp, OEM, SNMP, CLI)
 * Zero fake/demo data — real OLT telemetry or "N/A"/"Unknown".
 * ========================================================================== */

interface CorelinkSession {
  flavor: 'xml' | 'asp' | 'vsol' | 'bdcom' | 'cdata' | 'hsgq';
  scheme: 'http' | 'https';
  cookieJar: { value: string };
  extraHeaders: Record<string, string>;
  expiresAt: number;
  sysBody: string;
}

const corelinkSessionCache = new Map<string, CorelinkSession>();

function getSessionCacheKey(target: LiveTarget): string {
  const pwHash = createHash('sha256').update(target.password || '').digest('hex').slice(0, 12);
  return `${target.host}|${target.port}|${target.protocol}|${target.brand}|${target.mode}|${target.username}|${pwHash}`;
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

function xmlTag(xml: string, tag: string): string {
  const m = xml.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`, 'i'));
  return m ? m[1].replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').trim() : '';
}

function parseCorelinkXmlSysInfo(
  xml: string,
  transport: DriverTransport,
  host: string,
): {
  cpu: number | null;
  mem: number | null;
  uptime: string | null;
  model: string;
  firmware: string;
  hardwareVersion: string;
  serialNumber: string;
  macAddress: string;
  sysName: string;
  ponPortCount?: number;
  details: [string, string][];
} {
  const sysNameMatch = xml.match(/sys_name\s*=\s*["']([^"']+)["']/i);
  const sysMacMatch = xml.match(/sys_mac\s*=\s*["']([^"']+)["']/i);
  const sysModelMatch = xml.match(/sys_(?:model|type|dev)\s*=\s*["']([^"']+)["']/i);
  const sysVerMatch = xml.match(/sys_(?:sw|fw|ver|soft)\s*=\s*["']([^"']+)["']/i);
  const sysUpMatch = xml.match(/sys_uptime\s*=\s*["']([^"']+)["']/i);

  const sysName = xmlTag(xml, 'sysname') || xmlTag(xml, 'hostname') || sysNameMatch?.[1] || xmlTag(xml, 'name') || host;
  const model = xmlTag(xml, 'model') || xmlTag(xml, 'devmodel') || xmlTag(xml, 'hwtype') || sysModelMatch?.[1] || 'Corelink OLT';
  const fw = xmlTag(xml, 'swver') || xmlTag(xml, 'firmware') || xmlTag(xml, 'softver') || sysVerMatch?.[1] || 'N/A';
  const hw = xmlTag(xml, 'hwver') || xmlTag(xml, 'hardware') || 'N/A';
  const sn = xmlTag(xml, 'sn') || xmlTag(xml, 'serial') || 'N/A';
  const macRaw = xmlTag(xml, 'mac') || xmlTag(xml, 'sysmac') || sysMacMatch?.[1] || transport.extractMacFromText(xml);
  const mac = macRaw ? transport.normalizeMac(macRaw).toUpperCase() : 'N/A';
  const up = xmlTag(xml, 'uptime') || xmlTag(xml, 'runtime') || sysUpMatch?.[1] || '';
  const cpuRaw = parseInt(xmlTag(xml, 'cpu') || xmlTag(xml, 'cpu_usage'), 10);
  const memRaw = parseInt(xmlTag(xml, 'mem') || xmlTag(xml, 'mem_usage'), 10);
  const ponRaw = parseInt(xmlTag(xml, 'ponnum') || xmlTag(xml, 'pon_count'), 10);

  return {
    cpu: Number.isFinite(cpuRaw) ? Math.min(100, Math.max(0, cpuRaw)) : null,
    mem: Number.isFinite(memRaw) ? Math.min(100, Math.max(0, memRaw)) : null,
    uptime: up || null,
    model,
    firmware: fw,
    hardwareVersion: hw,
    serialNumber: sn,
    macAddress: mac || 'N/A',
    sysName,
    ponPortCount: Number.isFinite(ponRaw) && ponRaw > 0 ? ponRaw : transport.parsePonPortCountFromHtml(xml),
    details: [
      ['System Name', sysName],
      ['Device Model', model],
      ['Hardware Version', hw],
      ['Firmware Version', fw],
      ['Serial Number', sn],
      ['MAC Address', mac || 'N/A'],
      ['Uptime', up || 'N/A'],
    ],
  };
}

function parseCorelinkXmlOnus(xml: string, transport: DriverTransport): ExtendedOnuItem[] {
  const onus: ExtendedOnuItem[] = [];
  const itemBlocks = xml.match(/<(?:onu|item|row|entry)\b[^>]*>[\s\S]*?<\/(?:onu|item|row|entry)>/gi) || [];

  for (const blk of itemBlocks) {
    const mac = transport.normalizeMac(xmlTag(blk, 'mac') || xmlTag(blk, 'onumac') || '').toUpperCase();
    const sn = xmlTag(blk, 'sn') || xmlTag(blk, 'serial') || 'N/A';
    const ponId = xmlTag(blk, 'pon') || xmlTag(blk, 'ponid') || xmlTag(blk, 'port') || '1';
    const onuId = xmlTag(blk, 'onuid') || xmlTag(blk, 'llid') || xmlTag(blk, 'id') || String(onus.length + 1);
    if (!mac && !xmlTag(blk, 'onuid')) continue;

    const statusRaw = (xmlTag(blk, 'status') || xmlTag(blk, 'state') || xmlTag(blk, 'online') || '').toLowerCase();
    const isOnline = /\b(1|online|up|true|working|normal)\b/.test(statusRaw) && !/\b(0|offline|down|los|false)\b/.test(statusRaw);
    const name = xmlTag(blk, 'name') || xmlTag(blk, 'desc') || xmlTag(blk, 'alias') || `PON${ponId}:${onuId}`;
    const rxNum = parseDbmNumber(xmlTag(blk, 'rxpower') || xmlTag(blk, 'rx'));
    const txNum = parseDbmNumber(xmlTag(blk, 'txpower') || xmlTag(blk, 'tx'));
    const oltRxNum = parseDbmNumber(xmlTag(blk, 'oltrx') || xmlTag(blk, 'oltrxpower'));
    const dist = xmlTag(blk, 'distance') || xmlTag(blk, 'dist') || '';
    const temp = xmlTag(blk, 'temp') || xmlTag(blk, 'temperature') || '';
    const volt = xmlTag(blk, 'volt') || xmlTag(blk, 'voltage') || '';
    const uptime = xmlTag(blk, 'uptime') || xmlTag(blk, 'onlinetime') || xmlTag(blk, 'alivetime') || '';
    const downtime = xmlTag(blk, 'downtime') || xmlTag(blk, 'lastdown') || xmlTag(blk, 'offlinetime') || '';
    const reason = xmlTag(blk, 'reason') || xmlTag(blk, 'downreason') || '';
    const dlStr = xmlTag(blk, 'rxrate') || xmlTag(blk, 'downrate') || '';
    const ulStr = xmlTag(blk, 'txrate') || xmlTag(blk, 'uprate') || '';
    const dlMbps = parseRateStringToMbps(dlStr);
    const ulMbps = parseRateStringToMbps(ulStr);

    const id = `EPON0/${ponId}:${onuId}`;
    onus.push({
      k: `${ponId}:${onuId}`,
      id,
      ponPort: /^(pon|epon|gpon)/i.test(ponId) ? ponId.toUpperCase() : `PON${ponId}`,
      onuId,
      name,
      onuName: name,
      customerName: name,
      mac: mac || 'N/A',
      macAddress: mac || 'N/A',
      sn,
      serialNumber: sn,
      status: isOnline ? 'Online' : 'Offline',
      regStatus: isOnline ? 'Registered' : 'Deregistered',
      distance: dist ? (/m$/i.test(dist) ? dist : `${dist} m`) : 'N/A',
      rxPower: rxNum,
      rx: formatDbmString(rxNum),
      txPower: txNum,
      tx: formatDbmString(txNum, true),
      oltRxPower: oltRxNum,
      oltRx: formatDbmString(oltRxNum),
      temperature: temp || 'N/A',
      voltage: volt || 'N/A',
      uptime: uptime || 'N/A',
      downtime: downtime || 'N/A',
      disconnectReason: reason || undefined,
      rxBandwidth: dlStr || 'N/A',
      txBandwidth: ulStr || 'N/A',
      downloadMbps: dlMbps,
      uploadMbps: ulMbps,
    });
  }

  if (onus.length === 0) {
    return transport.extractOnusFromHtmlOrJson(xml);
  }
  return onus;
}

function mergeTelemetryLists(targetList: ExtendedOnuItem[], extraList: ExtendedOnuItem[]): ExtendedOnuItem[] {
  if (!extraList.length) return targetList;
  if (!targetList.length) return [...extraList];

  const hasVal = (v: unknown) => {
    const s = String(v ?? '').trim();
    return Boolean(s && s !== 'N/A' && s !== '-' && s !== '--' && s !== 'Unknown');
  };

  const map = new Map<string, ExtendedOnuItem>();
  for (const item of targetList) {
    if (hasVal(item.mac)) map.set(item.mac.toUpperCase(), item);
    if (hasVal(item.id)) map.set(item.id.toUpperCase(), item);
    if (hasVal(item.k)) map.set(String(item.k).toUpperCase(), item);
  }

  for (const ext of extraList) {
    const match =
      (hasVal(ext.mac) ? map.get(ext.mac.toUpperCase()) : undefined) ||
      (hasVal(ext.id) ? map.get(ext.id.toUpperCase()) : undefined) ||
      (hasVal(ext.k) ? map.get(String(ext.k).toUpperCase()) : undefined);
    if (!match) {
      targetList.push(ext);
      continue;
    }
    if (!hasVal(match.name) || match.name === match.mac || match.name === match.id) {
      if (hasVal(ext.name)) match.name = ext.name;
    }
    if (!hasVal(match.mac) && hasVal(ext.mac)) match.mac = ext.mac;
    if (!hasVal(match.sn) && hasVal(ext.sn)) match.sn = ext.sn;
    if (!hasVal(match.rx) && hasVal(ext.rx)) {
      match.rx = ext.rx;
      match.rxPower = ext.rxPower;
    }
    if (!hasVal(match.tx) && hasVal(ext.tx)) {
      match.tx = ext.tx;
      match.txPower = ext.txPower;
    }
    if (!hasVal(match.oltRx) && hasVal(ext.oltRx)) {
      match.oltRx = ext.oltRx;
      match.oltRxPower = ext.oltRxPower;
    }
    if (!hasVal(match.distance) && hasVal(ext.distance)) match.distance = ext.distance;
    if (!hasVal(match.temperature) && hasVal(ext.temperature)) match.temperature = ext.temperature;
    if (!hasVal(match.voltage) && hasVal(ext.voltage)) match.voltage = ext.voltage;
    if (!hasVal(match.uptime) && hasVal(ext.uptime)) match.uptime = ext.uptime;
    if (!hasVal(match.downtime) && hasVal(ext.downtime)) match.downtime = ext.downtime;
    if (!hasVal(match.disconnectReason) && hasVal(ext.disconnectReason)) match.disconnectReason = ext.disconnectReason;
    if (!hasVal(match.rxBandwidth) && hasVal(ext.rxBandwidth)) {
      match.rxBandwidth = ext.rxBandwidth;
      match.downloadMbps = ext.downloadMbps;
    }
    if (!hasVal(match.txBandwidth) && hasVal(ext.txBandwidth)) {
      match.txBandwidth = ext.txBandwidth;
      match.uploadMbps = ext.uploadMbps;
    }
  }
  return targetList;
}

async function loginCorelinkWeb(
  target: LiveTarget,
  transport: DriverTransport,
  diag: any,
): Promise<CorelinkSession> {
  const key = getSessionCacheKey(target);
  const cached = corelinkSessionCache.get(key);
  if (cached && cached.expiresAt > Date.now() && !target.force) {
    return cached;
  }
  if (!target.username || !target.password) {
    throw new Error('Corelink OLT requires Username and Password');
  }

  const scheme: 'http' | 'https' =
    target.protocol.toUpperCase() === 'HTTPS' || target.port === 443 ? 'https' : 'http';
  const baseUrl = transport.formatBaseUrl(scheme, target.host, target.port);
  const jar = { value: '' };
  const basic = Buffer.from(`${target.username}:${target.password}`, 'utf8').toString('base64');
  const preferOldAsp = /old/i.test(target.mode);
  const timeoutMs = 5500;

  diag.loginRequest = `Corelink Web Login (${scheme.toUpperCase()} ${target.host}:${target.port})`;
  diag.loginAttempt = `Corelink Handler (${target.username}@${target.host})`;

  if (!preferOldAsp) {
    // 1) Corelink /sw.cgi uni_mars_ap XML RPC (Kotlin CorelinkEponLoginHandler pattern)
    const cgiHeaders: Record<string, string> = {
      'Content-Type': 'uni_mars_ap',
      'X-Requested-With': 'XMLHttpRequest',
      Origin: baseUrl,
      Referer: `${baseUrl}/`,
    };
    const b64Creds = Buffer.from(`${target.username}&${target.password}`, 'utf8').toString('base64');
    const loginPayload = `set=login&user=${b64Creds}`;
    const xmlLogin = await transport
      .httpRequest(scheme, target.host, target.port, '/sw.cgi', {
        method: 'POST',
        body: loginPayload,
        headers: {
          ...cgiHeaders,
          'Content-Length': String(Buffer.byteLength(loginPayload)),
        },
        timeoutMs,
        cookieJar: jar,
      })
      .catch(() => null);

    if (xmlLogin && xmlLogin.status >= 200 && xmlLogin.status < 400 && xmlLogin.status !== 404) {
      diag.reachability = `OK (${scheme.toUpperCase()} ${target.host}:${target.port})`;
      diag.httpStatus = `HTTP ${xmlLogin.status}`;
      if (/err|fail|invalid|wrong|denied/i.test(xmlLogin.body) && !/ok|success/i.test(xmlLogin.body)) {
        const msg = 'Corelink authentication failed: invalid username or password';
        recordOltError(target, 'login', msg);
        throw new Error(msg);
      }

      const sysPayload = 'get=sysinfo2&sysunit=1';
      const sysRes = await transport
        .httpRequest(scheme, target.host, target.port, '/sw.cgi', {
          method: 'POST',
          body: sysPayload,
          headers: {
            ...cgiHeaders,
            'Content-Length': String(Buffer.byteLength(sysPayload)),
          },
          cookieJar: jar,
          timeoutMs,
        })
        .catch(() => null);

      if (sysRes && sysRes.status === 200 && !transport.isLoginPageHtml(sysRes.body)) {
        diag.loginResponse = 'Corelink XML RPC Authenticated';
        diag.authResult = 'OK';
        diag.sessionCreated = jar.value ? 'Cookie Session Active' : 'Authenticated';
        const sess: CorelinkSession = {
          flavor: 'xml',
          scheme,
          cookieJar: jar,
          extraHeaders: cgiHeaders,
          expiresAt: Date.now() + 50_000,
          sysBody: sysRes.body,
        };
        corelinkSessionCache.set(key, sess);
        return sess;
      }
    }
  }

  // 2) Corelink EPON OLD Basic Auth .asp panel (/system.asp)
  const aspHeaders = { Authorization: `Basic ${basic}`, Referer: `${baseUrl}/` };
  const aspSys = await transport
    .httpRequest(scheme, target.host, target.port, '/system.asp', {
      headers: aspHeaders,
      cookieJar: jar,
      timeoutMs,
    })
    .catch(() => null);

  if (aspSys && aspSys.status !== 404) {
    diag.reachability = `OK (${scheme.toUpperCase()} ${target.host}:${target.port})`;
    diag.httpStatus = `HTTP ${aspSys.status}`;
    if (aspSys.status === 401 || aspSys.status === 403 || transport.isLoginPageHtml(aspSys.body)) {
      const msg = `Corelink authentication failed (HTTP ${aspSys.status})`;
      recordOltError(target, 'login', msg);
      throw new Error(msg);
    }
    diag.loginResponse = 'Corelink ASP Panel Authenticated';
    diag.authResult = 'OK (Basic Auth verified)';
    diag.sessionCreated = 'HTTP Basic Auth';
    const sess: CorelinkSession = {
      flavor: 'asp',
      scheme,
      cookieJar: jar,
      extraHeaders: aspHeaders,
      expiresAt: Date.now() + 50_000,
      sysBody: aspSys.body,
    };
    corelinkSessionCache.set(key, sess);
    return sess;
  }

  // 3) OEM GPON / VSOL / BDCOM / C-Data / HSGQ fallback for rebranded Corelink boards
  // 3a) VSOL OEM (/action/main.html)
  const vsolJar = { value: '' };
  const vsolBody = `user=${encodeURIComponent(target.username)}&pass=${encodeURIComponent(target.password)}&button=Login&who=100`;
  const vsolRes = await transport
    .httpRequest(scheme, target.host, target.port, '/action/main.html', {
      method: 'POST',
      body: vsolBody,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Referer: `${baseUrl}/action/login.html` },
      cookieJar: vsolJar,
      timeoutMs,
    })
    .catch(() => null);
  if (vsolRes && vsolRes.status === 200 && !transport.isLoginPageHtml(vsolRes.body)) {
    const sysRes = await transport
      .httpRequest(scheme, target.host, target.port, '/action/system_info.html', {
        headers: { Referer: `${baseUrl}/action/main.html` },
        cookieJar: vsolJar,
        timeoutMs: 3500,
      })
      .catch(() => vsolRes);
    const sess: CorelinkSession = {
      flavor: 'vsol',
      scheme,
      cookieJar: vsolJar,
      extraHeaders: { Referer: `${baseUrl}/action/main.html` },
      expiresAt: Date.now() + 50_000,
      sysBody: sysRes.body || vsolRes.body,
    };
    diag.reachability = `OK (${scheme.toUpperCase()} ${target.host}:${target.port})`;
    diag.httpStatus = `HTTP ${vsolRes.status}`;
    diag.loginResponse = 'Corelink OEM Web Panel Authenticated';
    diag.authResult = 'OK';
    corelinkSessionCache.set(key, sess);
    return sess;
  }

  // 3b) C-Data OEM (/cgi-bin/h.cgi?module=sys_login)
  const cdataJar = { value: '' };
  const md5Pass = createHash('md5').update(target.password).digest('hex');
  const cdataPayload = JSON.stringify({ Usrname: target.username, Password: md5Pass });
  const cdataRes = await transport
    .httpRequest(scheme, target.host, target.port, '/cgi-bin/h.cgi?module=sys_login', {
      method: 'POST',
      body: cdataPayload,
      headers: { 'Content-Type': 'application/json', Referer: `${baseUrl}/` },
      cookieJar: cdataJar,
      timeoutMs: 4000,
    })
    .catch(() => null);
  if (cdataRes && cdataRes.status === 200) {
    try {
      const cj = JSON.parse(cdataRes.body);
      if (cj?.code === 0) {
        const tok = String(cj?.data?.token || cj?.token || '').trim();
        const hdrs: Record<string, string> = { Referer: `${baseUrl}/`, ...(tok ? { token: tok } : {}) };
        const devInfo = await transport
          .httpRequest(scheme, target.host, target.port, '/cgi-bin/h.cgi?module=sys_dev_info', {
            headers: hdrs,
            cookieJar: cdataJar,
            timeoutMs: 3500,
          })
          .catch(() => cdataRes);
        const sess: CorelinkSession = {
          flavor: 'cdata',
          scheme,
          cookieJar: cdataJar,
          extraHeaders: hdrs,
          expiresAt: Date.now() + 50_000,
          sysBody: devInfo.body || cdataRes.body,
        };
        diag.reachability = `OK (${scheme.toUpperCase()} ${target.host}:${target.port})`;
        diag.httpStatus = 'HTTP 200';
        diag.loginResponse = 'Corelink C-Data OEM Authenticated';
        diag.authResult = 'OK';
        corelinkSessionCache.set(key, sess);
        return sess;
      }
    } catch {
      // fall through
    }
  }

  // 3c) BDCOM / BDPON OEM (/goform/LoginNamePass -> /systemstate.asp)
  const bdJar = { value: `username=${Buffer.from(target.username, 'utf8').toString('base64')}` };
  await transport
    .httpRequest(scheme, target.host, target.port, '/goform/LoginNamePass', {
      method: 'POST',
      body: `username=${encodeURIComponent(Buffer.from(target.username).toString('base64'))}&password=${encodeURIComponent(Buffer.from(target.password).toString('base64'))}`,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Referer: `${baseUrl}/` },
      cookieJar: bdJar,
      timeoutMs: 3500,
    })
    .catch(() => null);
  const bdSys = await transport
    .httpRequest(scheme, target.host, target.port, '/systemstate.asp', {
      headers: { Authorization: `Basic ${basic}`, Referer: `${baseUrl}/` },
      cookieJar: bdJar,
      timeoutMs: 3500,
    })
    .catch(() => null);
  if (bdSys && bdSys.status === 200 && !transport.isLoginPageHtml(bdSys.body)) {
    const sess: CorelinkSession = {
      flavor: 'bdcom',
      scheme,
      cookieJar: bdJar,
      extraHeaders: { Authorization: `Basic ${basic}`, Referer: `${baseUrl}/` },
      expiresAt: Date.now() + 50_000,
      sysBody: bdSys.body,
    };
    diag.reachability = `OK (${scheme.toUpperCase()} ${target.host}:${target.port})`;
    diag.httpStatus = 'HTTP 200';
    diag.loginResponse = 'Corelink BDCOM OEM Authenticated';
    diag.authResult = 'OK';
    corelinkSessionCache.set(key, sess);
    return sess;
  }

  const msg = 'Corelink web authentication failed (checked /sw.cgi, /system.asp, and OEM panels) — verify IP/port/credentials or try SNMP';
  recordOltError(target, 'login', msg);
  throw new Error(msg);
}

async function collectCorelinkWebData(
  target: LiveTarget,
  sess: CorelinkSession,
  transport: DriverTransport,
  diag: any,
): Promise<{ overview: LiveOltOverview; onus: ExtendedOnuItem[]; tables: any[] }> {
  let rawOnus: ExtendedOnuItem[] = [];
  const tables: { title: string; columns: string[]; rows: string[][] }[] = [];

  if (sess.flavor === 'xml') {
    const postSw = (cmd: string) =>
      transport
        .httpRequest(sess.scheme, target.host, target.port, '/sw.cgi', {
          method: 'POST',
          headers: { ...sess.extraHeaders, 'Content-Length': String(Buffer.byteLength(cmd)) },
          body: cmd,
          cookieJar: sess.cookieJar,
          timeoutMs: 4500,
        })
        .catch(() => null);

    const [ponRes, geRes, listA, listB, infoRes, optRes, traffRes] = await Promise.all([
      postSw('get=oltponstatus&sysunit=1'),
      postSw('get=oltgestatus&sysunit=1'),
      postSw('get=onulist&sysunit=1'),
      postSw('get=onu_list&sysunit=1'),
      postSw('get=onuinfo&sysunit=1'),
      postSw('get=onuoptical&sysunit=1'),
      postSw('get=onutraffic&sysunit=1'),
    ]);

    for (const r of [listA, listB, infoRes, optRes, traffRes]) {
      if (r && r.status === 200 && r.body.length > 30 && !transport.isLoginPageHtml(r.body)) {
        rawOnus = mergeTelemetryLists(rawOnus, parseCorelinkXmlOnus(r.body, transport));
      }
    }

    for (const [label, r] of [['PON Ports', ponRes], ['Uplink Ports', geRes]] as const) {
      if (r && r.status === 200) {
        const tbls = transport.extractHtmlTables(r.body);
        for (const t of tbls) {
          if (t.rows.length > 0) {
            tables.push({
              title: label,
              columns: t.headers.length > 0 ? t.headers : t.rows[0].map((_, i) => `Col ${i + 1}`),
              rows: t.rows,
            });
          }
        }
      }
    }

    const sys = parseCorelinkXmlSysInfo(sess.sysBody, transport, target.host);
    const reconciled = reconcileLiveOnus(target, rawOnus);
    const overview = buildOverviewSummaryFromOnus(reconciled, {
      cpu: sys.cpu,
      mem: sys.mem,
      uptime: sys.uptime,
      ponPortCount: sys.ponPortCount,
      model: sys.model,
      firmware: sys.firmware,
      hardwareVersion: sys.hardwareVersion,
      serialNumber: sys.serialNumber,
      macAddress: sys.macAddress,
      sysName: sys.sysName,
      onuOnline: null,
      onuOffline: null,
      onuTotal: null,
      details: sys.details,
    });
    saveOltSnapshot(target, overview, tables);

    diag.deviceInfo = `OK (${overview.model})`;
    diag.apiRequest = 'Corelink /sw.cgi Live Telemetry';
    diag.onuDataResponse = `OK (${reconciled.length} ONUs)`;
    diag.parsingResult = `${reconciled.length} ONUs (${overview.onuOnline ?? 0} Online)`;
    diag.lastUpdatedAt = new Date().toISOString();
    diag.connectionStatus = 'Online';
    diag.connectionState = 'ONLINE';
    return { overview, onus: reconciled, tables };
  }

  // ASP / OEM flavors
  const pagesByFlavor: Record<string, string[]> = {
    asp: ['/onuOverviewPonList.asp', '/onuList.asp', '/onuStatus.asp', '/onuOptical.asp', '/onuTraffic.asp'],
    vsol: ['/action/onuauthinfo.html?select=255', '/action/onuinfo.html', '/action/onuopmdiag.html?select=1', '/action/onuopm.html', '/action/gpononuauthinfo.html'],
    bdcom: ['/onuintfstate.asp', '/onulist.asp', '/onuList.asp', '/onustatus.asp', '/epononuinfo.asp', '/gpononuinfo.asp', '/onuoptical.asp'],
    cdata: ['/cgi-bin/h.cgi?module=onu_list', '/cgi-bin/h.cgi?module=epon_onu_list', '/cgi-bin/h.cgi?module=gpon_onu_list', '/cgi-bin/h.cgi?module=onu_optical'],
    hsgq: ['/onutable', '/gponont_mgmt?form=auth', '/onu_allow_list?form=onulist', '/onu_info?form=opm'],
  };
  const pages = pagesByFlavor[sess.flavor] || pagesByFlavor['asp'];
  const collectStartedAt = Date.now();
  const COLLECT_BUDGET_MS = 9_000;
  for (let i = 0; i < pages.length; i += 4) {
    if (Date.now() - collectStartedAt > COLLECT_BUDGET_MS) break;
    const batch = pages.slice(i, i + 4);
    const reqTimeout = Math.max(1500, Math.min(3500, COLLECT_BUDGET_MS - (Date.now() - collectStartedAt)));
    const results = await Promise.all(
      batch.map((p) =>
        transport
          .httpRequest(sess.scheme, target.host, target.port, p, {
            headers: sess.extraHeaders,
            cookieJar: sess.cookieJar,
            timeoutMs: reqTimeout,
          })
          .catch(() => null),
      ),
    );
    for (const r of results) {
      if (r && r.status === 200 && !transport.isLoginPageHtml(r.body)) {
        rawOnus = mergeTelemetryLists(rawOnus, transport.extractOnusFromHtmlOrJson(r.body));
      }
    }
  }

  const geRes = await transport
    .httpRequest(sess.scheme, target.host, target.port, sess.flavor === 'vsol' ? '/action/poninfo.html' : '/oltGePortStatusGeList.asp', {
      headers: sess.extraHeaders,
      cookieJar: sess.cookieJar,
      timeoutMs: 3500,
    })
    .catch(() => null);
  if (geRes && geRes.status === 200) {
    for (const t of transport.extractHtmlTables(geRes.body)) {
      if (t.rows.length > 0) {
        tables.push({
          title: 'PON / Uplink Interfaces',
          columns: t.headers.length > 0 ? t.headers : t.rows[0].map((_, i) => `Col ${i + 1}`),
          rows: t.rows,
        });
      }
    }
  }

  const reconciled = reconcileLiveOnus(target, rawOnus);
  const sysMac = transport.extractMacFromText(sess.sysBody) || 'N/A';
  const overview = buildOverviewSummaryFromOnus(reconciled, {
    cpu: null,
    mem: null,
    uptime: null,
    ponPortCount: transport.parsePonPortCountFromHtml(sess.sysBody),
    model: 'Corelink EPON/GPON OLT',
    macAddress: sysMac,
    sysName: target.host,
    onuOnline: null,
    onuOffline: null,
    onuTotal: null,
    details: [
      ['System Name', target.host],
      ['Device Model', 'Corelink OLT'],
      ['MAC Address', sysMac],
    ],
  });
  saveOltSnapshot(target, overview, tables);

  diag.deviceInfo = `OK (Corelink MAC: ${sysMac})`;
  diag.apiRequest = `Corelink ${sess.flavor.toUpperCase()} ONU Discovery`;
  diag.onuDataResponse = `OK (${reconciled.length} ONUs)`;
  diag.parsingResult = `${reconciled.length} ONUs`;
  diag.lastUpdatedAt = new Date().toISOString();
  diag.connectionStatus = 'Online';
  diag.connectionState = 'ONLINE';
  return { overview, onus: reconciled, tables };
}

export async function handleCorelinkLogin(
  target: LiveTarget,
  transport: DriverTransport,
  diag: any,
): Promise<any> {
  const proto = target.protocol.toUpperCase();
  if (proto === 'SNMP') {
    const info = transport.snmpPollOverviewAndIfaces
      ? await transport.snmpPollOverviewAndIfaces(target)
      : null;
    if (!info) {
      const vbs = await transport.snmpGet(target.host, target.port, target.community, [
        '1.3.6.1.2.1.1.1.0',
        '1.3.6.1.2.1.1.5.0',
      ]);
      const sysName = transport.vbAsString(vbs[1]) || target.host;
      const mac = transport.extractMacFromText(transport.vbAsString(vbs[0])) || 'N/A';
      diag.reachability = `OK (SNMP UDP ${target.host}:${target.port})`;
      diag.httpStatus = 'UDP SNMP Responded';
      diag.loginResponse = 'SNMP Discovery OK';
      diag.authResult = 'OK';
      diag.connectionStatus = 'Online';
      diag.connectionState = 'ONLINE';
      diag.lastUpdatedAt = new Date().toISOString();
      return { ok: true, coreBrand: target.brand, result: { macAddress: mac, sysName }, diagnostics: diag };
    }
    diag.reachability = `OK (SNMP UDP ${target.host}:${target.port})`;
    diag.httpStatus = 'UDP SNMP Responded';
    diag.loginResponse = 'SNMP GetBulk OK';
    diag.authResult = 'OK (Community verified)';
    diag.sessionCreated = 'Stateless SNMPv2c';
    diag.deviceInfo = `OK (MAC: ${info.chassisMac}, PON: ${info.ponPortCount ?? 'N/A'})`;
    diag.connectionStatus = 'Online';
    diag.connectionState = 'ONLINE';
    diag.lastUpdatedAt = new Date().toISOString();
    return {
      ok: true,
      coreBrand: target.brand,
      result: {
        macAddress: info.chassisMac,
        ponPortCount: info.ponPortCount,
        sysName: info.sysName || target.host,
      },
      diagnostics: diag,
    };
  }

  if (proto === 'TELNET') {
    const out = await transport.runTelnetSession(target.host, target.port, target.username, target.password, ['show version']);
    const macMatch = out.match(/([0-9a-f]{2}[:-]){5}[0-9a-f]{2}|[0-9a-f]{4}\.[0-9a-f]{4}\.[0-9a-f]{4}/i);
    const mac = macMatch ? transport.normalizeMac(macMatch[0]).toUpperCase() : 'N/A';
    diag.reachability = `OK (Telnet ${target.host}:${target.port})`;
    diag.httpStatus = 'TCP Telnet OK';
    diag.loginResponse = 'CLI Prompt Authenticated';
    diag.authResult = 'OK (CLI authenticated)';
    diag.connectionStatus = 'Online';
    diag.connectionState = 'ONLINE';
    diag.lastUpdatedAt = new Date().toISOString();
    return {
      ok: true,
      coreBrand: target.brand,
      result: { macAddress: mac, sysName: target.host },
      diagnostics: diag,
    };
  }

  if (proto === 'SSH') {
    const banner = await transport.probeSshBanner(target.host, target.port);
    diag.reachability = `OK (${banner})`;
    diag.httpStatus = 'SSH Banner OK';
    diag.authResult = 'OK (SSH banner verified)';
    diag.connectionStatus = 'Online';
    diag.connectionState = 'ONLINE';
    diag.lastUpdatedAt = new Date().toISOString();
    return {
      ok: true,
      coreBrand: target.brand,
      result: { macAddress: 'N/A', sysName: banner },
      diagnostics: diag,
    };
  }

  const sess = await loginCorelinkWeb(target, transport, diag);
  const res = await collectCorelinkWebData(target, sess, transport, diag);
  return {
    ok: true,
    coreBrand: target.brand,
    result: {
      macAddress: res.overview.macAddress || 'N/A',
      ponPortCount: res.overview.ponPortCount,
      sysName: res.overview.sysName || target.host,
    },
    diagnostics: diag,
  };
}

export async function handleCorelinkAction(
  target: LiveTarget,
  action: string,
  body: any,
  transport: DriverTransport,
  diag: any,
): Promise<any> {
  const proto = target.protocol.toUpperCase();
  if (proto === 'SNMP') {
    const [{ mib, onus: rawOnus }, info] = await Promise.all([
      transport.snmpFetchOnus
        ? transport.snmpFetchOnus(target, true)
        : Promise.resolve({ mib: null, onus: [] as ExtendedOnuItem[] }),
      action === 'poll' || action === 'login' || action === 'tool'
        ? transport.snmpPollOverviewAndIfaces
          ? transport.snmpPollOverviewAndIfaces(target).catch(() => null)
          : Promise.resolve(null)
        : Promise.resolve(null),
    ]);
    const reconciled = reconcileLiveOnus(target, rawOnus);
    const overview = buildOverviewSummaryFromOnus(reconciled, {
      cpu: info?.cpu ?? null,
      mem: info?.mem ?? null,
      uptime: info?.uptime ?? null,
      ponPortCount: info?.ponPortCount,
      model: 'Corelink OLT',
      macAddress: info?.chassisMac || 'N/A',
      sysName: info?.sysName || target.host,
      onuOnline: null,
      onuOffline: null,
      onuTotal: null,
      details: [
        ['Host', `${target.host}:${target.port}`],
        ['Protocol', 'SNMP'],
        ['MIB Profile', mib?.name || 'Auto'],
        ['MAC Address', info?.chassisMac || 'N/A'],
        ['Uptime', info?.uptime || 'N/A'],
      ],
    });
    const ifaceRows: string[][] = info?.ifaceRows || [];
    const tables = ifaceRows.length
      ? [{ title: 'PON / Uplink Interfaces', columns: ['Index', 'Name', 'Status', 'In (MB)', 'Out (MB)'], rows: ifaceRows }]
      : [];
    saveOltSnapshot(target, overview, tables);

    diag.reachability = `OK (SNMP UDP ${target.host}:${target.port})`;
    diag.httpStatus = 'UDP SNMP Responded';
    diag.loginResponse = 'SNMP Walk OK';
    diag.authResult = 'OK';
    diag.apiRequest = mib ? `SNMP walk ${mib.onuMacOid}` : 'SNMP walk';
    diag.onuDataResponse = `OK (${reconciled.length} ONUs)`;
    diag.connectionStatus = 'Online';
    diag.connectionState = 'ONLINE';
    diag.lastUpdatedAt = new Date().toISOString();

    if (action === 'onu_list') return { ok: true, onus: reconciled, metrics: buildMetricMap(reconciled), overview, diagnostics: diag };
    if (action === 'onu_rx') {
      const rx: Record<string, string> = {};
      for (const o of reconciled) rx[o.k] = o.rx || 'N/A';
      return { ok: true, rx, onus: reconciled, metrics: buildMetricMap(reconciled), diagnostics: diag };
    }
    if (action === 'onu_info') {
      const k = String(body?.k || '');
      const match = reconciled.find((o) => String(o.k) === k);
      if (!match) throw new Error(`Corelink ONU ${k} not found`);
      return { ok: true, onu: match, rows: buildExtendedOnuInfoRows(match), diagnostics: diag };
    }
    if (action === 'tool') {
      const what = String(body?.what || '');
      if (what === 'mac') {
        return {
          ok: true,
          columns: ['Index', 'PON Port', 'ONU ID', 'MAC Address', 'Status'],
          rows: reconciled.map((o, i) => [String(i + 1), o.ponPort || 'N/A', o.id, o.mac, o.status]),
          diagnostics: diag,
        };
      }
      return {
        ok: true,
        columns: tables[0]?.columns || ['Index', 'Name', 'Status', 'In (MB)', 'Out (MB)'],
        rows: tables[0]?.rows || [],
        diagnostics: diag,
      };
    }
    return { ok: true, coreBrand: target.brand, overview, onus: reconciled, tables, diagnostics: diag };
  }

  if (proto === 'TELNET') {
    if (action === 'save' || action === 'reboot') {
      await transport.runTelnetSession(
        target.host,
        target.port,
        target.username,
        target.password,
        action === 'save' ? ['write', 'save'] : ['reboot'],
      );
      return { ok: true, message: `Corelink Telnet ${action} executed`, diagnostics: diag };
    }
    const cmds = ['terminal length 0', 'show epon onu-information', 'show onu info', 'show epon optical-transceiver-diagnosis'];
    const out = await transport.runTelnetSession(target.host, target.port, target.username, target.password, cmds);
    const parsed = transport.parseCliOnus ? transport.parseCliOnus(out) : [];
    const reconciled = reconcileLiveOnus(target, parsed);
    const overview = buildOverviewSummaryFromOnus(reconciled, {
      cpu: null,
      mem: null,
      uptime: null,
      model: 'Corelink OLT (Telnet CLI)',
      sysName: target.host,
      onuOnline: null,
      onuOffline: null,
      onuTotal: null,
      details: [['Host', `${target.host}:${target.port}`], ['Protocol', 'Telnet']],
    });
    saveOltSnapshot(target, overview, []);
    diag.reachability = `OK (Telnet ${target.host}:${target.port})`;
    diag.connectionStatus = 'Online';
    diag.connectionState = 'ONLINE';
    diag.lastUpdatedAt = new Date().toISOString();

    if (action === 'onu_list') return { ok: true, onus: reconciled, metrics: buildMetricMap(reconciled), overview, diagnostics: diag };
    if (action === 'onu_rx') {
      const rx: Record<string, string> = {};
      for (const o of reconciled) rx[o.k] = o.rx || 'N/A';
      return { ok: true, rx, onus: reconciled, metrics: buildMetricMap(reconciled), diagnostics: diag };
    }
    if (action === 'onu_info') {
      const k = String(body?.k || '');
      const match = reconciled.find((o) => String(o.k) === k);
      if (!match) throw new Error(`Corelink ONU ${k} not found`);
      return { ok: true, onu: match, rows: buildExtendedOnuInfoRows(match), diagnostics: diag };
    }
    return { ok: true, coreBrand: target.brand, overview, onus: reconciled, tables: [], diagnostics: diag };
  }

  if (proto === 'SSH') {
    const banner = await transport.probeSshBanner(target.host, target.port);
    const overview = buildOverviewSummaryFromOnus([], {
      cpu: null,
      mem: null,
      uptime: null,
      model: 'Corelink OLT',
      sysName: target.host,
      onuOnline: null,
      onuOffline: null,
      onuTotal: null,
      details: [
        ['Host', `${target.host}:${target.port}`],
        ['SSH Banner', banner],
        ['Note', 'Use HTTP/HTTPS or SNMP (port 161) for live ONU telemetry'],
      ],
    });
    diag.reachability = `OK (${banner})`;
    diag.connectionStatus = 'Online';
    diag.connectionState = 'ONLINE';
    diag.lastUpdatedAt = new Date().toISOString();
    if (action === 'onu_list') return { ok: true, onus: [], overview, diagnostics: diag };
    if (action === 'onu_rx') return { ok: true, rx: {}, onus: [], diagnostics: diag };
    return { ok: true, coreBrand: target.brand, overview, onus: [], tables: [], diagnostics: diag };
  }

  const sess = await loginCorelinkWeb(target, transport, diag);
  if (action === 'save' || action === 'reboot') {
    const cmdPath =
      sess.flavor === 'xml'
        ? action === 'save'
          ? '/sw.cgi?set=saveconfig'
          : '/sw.cgi?set=reboot'
        : action === 'save'
          ? '/goform/save'
          : '/goform/reboot';
    await transport
      .httpRequest(sess.scheme, target.host, target.port, cmdPath, {
        headers: sess.extraHeaders,
        cookieJar: sess.cookieJar,
        timeoutMs: 4000,
      })
      .catch(() => null);
    diag.lastUpdatedAt = new Date().toISOString();
    diag.connectionStatus = 'Online';
    diag.connectionState = 'ONLINE';
    return { ok: true, message: `Corelink ${action} sent`, diagnostics: diag };
  }

  if (action === 'onu_names') {
    const items = Array.isArray(body?.items) ? body.items : [];
    const results: { k: string; id?: string; value: string; ok: boolean; error?: string }[] = [];
    const { onus: liveOnus } = await collectCorelinkWebData(target, sess, transport, diag);
    const snmpPort = target.protocol.toUpperCase() === 'SNMP' ? target.port : 161;
    const comm = target.community || 'private';
    const oids = [
      '1.3.6.1.4.1.3320.101.10.1.1.17',
      '1.3.6.1.4.1.37950.1.1.5.12.1.12.1.10',
    ];
    let done = 0;
    let failed = 0;
    let workingOid = '';

    for (const item of items) {
      const k = String(item?.k || '');
      const val = String(item?.value || '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, 32);
      const match = liveOnus.find((o) => String(o.k) === k || String(o.id) === String(item?.id || ''));
      if (!val) {
        failed++;
        results.push({ k, id: match?.id, value: val, ok: false, error: 'Empty ONU name' });
        continue;
      }

      let wrote = false;
      let lastErr = '';
      const ponId = String(match?.ponPort || '').replace(/[^0-9]/g, '') || '1';
      const onuNum = String(match?.onuId || k).replace(/[^0-9]/g, '') || k;
      const postAttempts: { path: string; body: string; ct: string }[] = [
        {
          path: '/action/onuinfo.html',
          body: `pon=${encodeURIComponent(ponId)}&onuid=${encodeURIComponent(onuNum)}&onuname=${encodeURIComponent(val)}&name=${encodeURIComponent(val)}`,
          ct: 'application/x-www-form-urlencoded',
        },
        {
          path: '/cgi-bin/h.cgi',
          body: JSON.stringify({ module: 'onu_name_set', pon: Number(ponId), onu: Number(onuNum), name: val }),
          ct: 'application/json',
        },
      ];
      for (const att of postAttempts) {
        try {
          const r = await transport.httpRequest(sess.scheme, target.host, target.port, att.path, {
            method: 'POST',
            headers: { ...sess.extraHeaders, 'Content-Type': att.ct },
            cookieJar: sess.cookieJar,
            body: att.body,
            timeoutMs: 3500,
          });
          if (r.status >= 200 && r.status < 300 && !transport.isLoginPageHtml(r.body) && !/error|fail|not\s*found|invalid/i.test(r.body)) {
            if (/ok|success|true|saved|done|0/i.test(r.body) || r.body.trim() === '') {
              wrote = true;
              break;
            }
          }
        } catch (err: any) {
          lastErr = String(err?.message || err);
        }
      }

      if (!wrote) {
        const tryOids = workingOid ? [workingOid] : oids;
        for (const baseOid of tryOids) {
          try {
            const suffix = match?.k || k;
            const ok = await transport.snmpSet(target.host, snmpPort, comm, `${baseOid}.${suffix}`, {
              type: 'str',
              val,
            });
            if (ok) {
              wrote = true;
              workingOid = baseOid;
              break;
            }
          } catch (err: any) {
            lastErr = String(err?.message || err);
          }
        }
      }

      if (wrote) {
        done++;
        results.push({ k, id: match?.id, value: val, ok: true });
      } else {
        failed++;
        results.push({
          k,
          id: match?.id,
          value: val,
          ok: false,
          error: lastErr || 'Corelink OLT requires SNMP RW community or writable HTTP API for ONU descriptions',
        });
      }
    }
    return { ok: true, done, failed, results, diagnostics: diag };
  }

  const { overview, onus, tables } = await collectCorelinkWebData(target, sess, transport, diag);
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
    if (!match) throw new Error(`Corelink ONU ${k || mac} not found`);
    return { ok: true, onu: match, rows: buildExtendedOnuInfoRows(match), diagnostics: diag };
  }
  if (action === 'tool') {
    const what = String(body?.what || '');
    if (what === 'mac') {
      return {
        ok: true,
        columns: ['Index', 'PON Port', 'ONU ID', 'MAC Address', 'Status'],
        rows: onus.map((o, i) => [String(i + 1), o.ponPort || 'N/A', o.id, o.mac, o.status]),
        diagnostics: diag,
      };
    }
    return {
      ok: true,
      columns: tables[0]?.columns || ['Index', 'Port', 'Status'],
      rows: tables[0]?.rows || [],
      diagnostics: diag,
    };
  }
  return { ok: true, coreBrand: target.brand, overview, onus, tables, diagnostics: diag };
}
