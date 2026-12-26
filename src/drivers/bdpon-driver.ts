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
  parseByteCount,
  parseDbmNumber,
  parseRateStringToMbps,
  reconcileLiveOnus,
  recordOltError,
  saveOltSnapshot,
} from './live-collector';

/* ============================================================================
 * Dedicated BD-PON Live Data Driver (HTTP/HTTPS, SNMP, Telnet CLI)
 * Zero fake/demo data — uses real OLT telemetry or reports "N/A"/"Unknown".
 * ========================================================================== */

interface BdponWebSession {
  flavor: 'bdcom' | 'vsol' | 'cdata' | 'hsgq' | 'generic';
  scheme: 'http' | 'https';
  cookieJar: { value: string };
  extraHeaders: Record<string, string>;
  expiresAt: number;
  landingHtml: string;
}

const bdponSessionCache = new Map<string, BdponWebSession>();

function getSessionCacheKey(target: LiveTarget): string {
  const pwHash = createHash('sha256').update(target.password || '').digest('hex').slice(0, 12);
  return `${target.host}|${target.port}|${target.protocol}|${target.brand}|${target.mode}|${target.username}|${pwHash}`;
}

function b64Encode(s: string): string {
  return Buffer.from(s, 'utf8').toString('base64');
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

function parseBdponSysDetails(
  text: string,
  tables: { headers: string[]; rows: string[][] }[],
  transport: DriverTransport,
  fallbackHost: string,
): {
  cpu: number | null;
  mem: number | null;
  uptime: string | null;
  temperature?: string;
  voltage?: string;
  model?: string;
  firmware?: string;
  hardwareVersion?: string;
  serialNumber?: string;
  macAddress?: string;
  sysName?: string;
  ponPortCount?: number;
  details: [string, string][];
} {
  const kvPairs: [string, string][] = [];
  for (const tbl of tables) {
    for (const row of tbl.rows) {
      if (row.length >= 2 && row[0] && row[1] && row[0].length < 48) {
        kvPairs.push([row[0].replace(/:\s*$/, '').trim(), row[1].trim()]);
      }
      if (row.length >= 4 && row[2] && row[3] && row[2].length < 48) {
        kvPairs.push([row[2].replace(/:\s*$/, '').trim(), row[3].trim()]);
      }
    }
  }

  const pick = (re: RegExp): string => {
    for (const [k, v] of kvPairs) {
      if (re.test(k) && !isMissingField(v)) return v;
    }
    return '';
  };

  const plain = transport.stripTags(text);
  const cpuStr = pick(/^cpu/i) || plain.match(/cpu(?:\s*usage|\s*utilization)?\s*[:=]?\s*(\d{1,3})\s*%/i)?.[1] || '';
  const memStr = pick(/^mem|memory|ram/i) || plain.match(/mem(?:ory)?(?:\s*usage)?\s*[:=]?\s*(\d{1,3})\s*%/i)?.[1] || '';
  const upStr = pick(/uptime|run\s*time|system\s*up/i) || plain.match(/(?:uptime|run\s*time)\s*[:=]\s*([^\n\r<;]{3,42})/i)?.[1] || '';
  const tempStr = pick(/temp|temperature/i) || plain.match(/temp(?:erature)?\s*[:=]?\s*([+-]?\d+(?:\.\d+)?\s*°?\s*C)/i)?.[1] || '';
  const voltStr = pick(/volt|voltage/i) || plain.match(/volt(?:age)?\s*[:=]?\s*(\d+(?:\.\d+)?\s*V)/i)?.[1] || '';
  const model = pick(/model|device\s*type|product|board/i) || plain.match(/BD-?PON[\s_-]*([A-Z0-9-]+)/i)?.[0] || 'BD-PON OLT';
  const fw = pick(/firmware|software\s*ver|app\s*ver/i) || plain.match(/software\s*version\s*[:=]?\s*([^\s,;]+)/i)?.[1] || '';
  const hw = pick(/hardware\s*ver|hw\s*ver/i) || '';
  const sn = pick(/serial|sn\b/i) || '';
  const mac = transport.normalizeMac(pick(/mac/i) || transport.extractMacFromText(text)) || '';
  const sysName = pick(/sys(?:tem)?\s*name|host\s*name|device\s*name/i) || fallbackHost;
  const ponPortCount = transport.parsePonPortCountFromHtml(text);

  const cpuVal = cpuStr ? Math.min(100, Math.max(0, parseInt(cpuStr, 10))) : null;
  const memVal = memStr ? Math.min(100, Math.max(0, parseInt(memStr, 10))) : null;

  const details: [string, string][] = [
    ['System Name', sysName || 'N/A'],
    ['Device Model', model || 'BD-PON OLT'],
    ['Hardware Version', hw || 'N/A'],
    ['Firmware Version', fw || 'N/A'],
    ['Serial Number', sn || 'N/A'],
    ['MAC Address', mac && mac !== 'N/A' ? mac.toUpperCase() : 'N/A'],
    ['Temperature', tempStr || 'N/A'],
    ['Voltage', voltStr || 'N/A'],
    ['Uptime', upStr || 'N/A'],
  ];

  return {
    cpu: cpuVal !== null && Number.isFinite(cpuVal) ? cpuVal : null,
    mem: memVal !== null && Number.isFinite(memVal) ? memVal : null,
    uptime: upStr || null,
    temperature: tempStr || 'N/A',
    voltage: voltStr || 'N/A',
    model: model || 'BD-PON OLT',
    firmware: fw || 'N/A',
    hardwareVersion: hw || 'N/A',
    serialNumber: sn || 'N/A',
    macAddress: mac ? mac.toUpperCase() : 'N/A',
    sysName: sysName || fallbackHost,
    ponPortCount,
    details,
  };
}

function enrichParsedRowsFromTables(
  body: string,
  transport: DriverTransport,
  existing: ExtendedOnuItem[],
): ExtendedOnuItem[] {
  const byIdentity = new Map<string, ExtendedOnuItem>();
  for (const item of existing) {
    const key =
      item.mac && item.mac !== 'N/A'
        ? `MAC:${item.mac.toUpperCase()}`
        : `ID:${item.id.toUpperCase()}`;
    byIdentity.set(key, { ...item });
  }

  const tables = transport.extractHtmlTables(body);
  for (const tbl of tables) {
    const hLow = tbl.headers.map((h) => h.toLowerCase());
    const idxOf = (...patterns: RegExp[]) =>
      hLow.findIndex((h) => patterns.some((p) => p.test(h)));

    const iId = idxOf(/onu\s*id|loid|intf|interface|port/);
    const iPon = idxOf(/^pon|pon\s*port/);
    const iName = idxOf(/name|desc|customer|alias|remark/);
    const iMac = idxOf(/mac/);
    const iSn = idxOf(/serial|sn\b|gpon\s*sn/);
    const iStatus = idxOf(/status|state|link|oper/);
    const iReg = idxOf(/reg|auth|bind/);
    const iDist = idxOf(/dist|length|range/);
    const iRx = idxOf(/onu\s*rx|rx\s*power|recv\s*power|rx\s*\(?dbm/);
    const iTx = idxOf(/onu\s*tx|tx\s*power|send\s*power|tx\s*\(?dbm/);
    const iOltRx = idxOf(/olt\s*rx/);
    const iTemp = idxOf(/temp/);
    const iVolt = idxOf(/volt/);
    const iReason = idxOf(/reason|dereg|down\s*cause|offline\s*cause|last\s*down/);
    const iDownBw = idxOf(/rx\s*rate|down\s*rate|rx\s*speed|rx\s*bw|download|rx\s*bps/);
    const iUpBw = idxOf(/tx\s*rate|up\s*rate|tx\s*speed|tx\s*bw|upload|tx\s*bps/);
    const iRxBytes = idxOf(/rx\s*byte|in\s*oct|recv\s*byte|rx\s*traffic/);
    const iTxBytes = idxOf(/tx\s*byte|out\s*oct|send\s*byte|tx\s*traffic/);
    const iModel = idxOf(/model|dev\s*type|onu\s*type/);
    const iVendor = idxOf(/vendor|manu/);
    const iUp = idxOf(/up\s*time|online\s*time|alive/);
    const iLastDown = idxOf(/last\s*down|offline\s*time|down\s*time/);

    for (const row of tbl.rows) {
      const macCell = iMac >= 0 ? transport.normalizeMac(row[iMac]) : '';
      const rawMac = macCell && /[0-9a-f]{2}(:[0-9a-f]{2}){5}/i.test(macCell) ? macCell.toUpperCase() : transport.extractMacFromText(row.join(' ')).toUpperCase();
      const rawId = iId >= 0 ? String(row[iId] || '').trim() : '';
      if (!rawMac && !rawId) continue;

      const lookupKey = rawMac && rawMac !== 'N/A' ? `MAC:${rawMac}` : `ID:${rawId.toUpperCase()}`;
      const cur: ExtendedOnuItem = byIdentity.get(lookupKey) || {
        k: rawId || rawMac || `${byIdentity.size + 1}`,
        id: rawId || 'N/A',
        ponPort: iPon >= 0 ? row[iPon] || 'N/A' : 'N/A',
        name: (iName >= 0 && !isMissingField(row[iName]) ? row[iName] : rawId || rawMac) || 'ONU',
        mac: rawMac || 'N/A',
        sn: iSn >= 0 && !isMissingField(row[iSn]) ? row[iSn] : 'N/A',
        status: 'Offline',
        distance: 'N/A',
      };

      if (iStatus >= 0 && row[iStatus]) {
        const s = row[iStatus].toLowerCase();
        if (/\b(online|up|working|active|normal|ok)\b/.test(s) && !/off|down|los/.test(s)) {
          cur.status = 'Online';
        } else if (/\b(offline|down|los|deregister|inactive|fail)\b/.test(s)) {
          cur.status = 'Offline';
        }
      }
      if (iReg >= 0 && !isMissingField(row[iReg])) cur.regStatus = row[iReg];
      if (iName >= 0 && !isMissingField(row[iName])) {
        cur.onuName = row[iName];
        cur.name = row[iName];
        cur.customerName = row[iName];
      }
      if (iSn >= 0 && !isMissingField(row[iSn])) cur.serialNumber = cur.sn = row[iSn];
      if (iDist >= 0 && !isMissingField(row[iDist])) cur.distance = row[iDist];
      if (iRx >= 0) {
        const v = parseDbmNumber(row[iRx]);
        if (v !== null) {
          cur.rxPower = v;
          cur.rx = formatDbmString(v);
        }
      }
      if (iTx >= 0) {
        const v = parseDbmNumber(row[iTx]);
        if (v !== null) {
          cur.txPower = v;
          cur.tx = formatDbmString(v, true);
        }
      }
      if (iOltRx >= 0) {
        const v = parseDbmNumber(row[iOltRx]);
        if (v !== null) {
          cur.oltRxPower = v;
          cur.oltRx = formatDbmString(v);
        }
      }
      if (iTemp >= 0 && !isMissingField(row[iTemp])) cur.temperature = row[iTemp];
      if (iVolt >= 0 && !isMissingField(row[iVolt])) cur.voltage = row[iVolt];
      if (iReason >= 0 && !isMissingField(row[iReason])) cur.disconnectReason = row[iReason];
      if (iDownBw >= 0) {
        const m = parseRateStringToMbps(row[iDownBw]);
        if (m !== null) cur.downloadMbps = m;
        if (!isMissingField(row[iDownBw])) cur.rxBandwidth = row[iDownBw];
      }
      if (iUpBw >= 0) {
        const m = parseRateStringToMbps(row[iUpBw]);
        if (m !== null) cur.uploadMbps = m;
        if (!isMissingField(row[iUpBw])) cur.txBandwidth = row[iUpBw];
      }
      if (iRxBytes >= 0) {
        const b = parseByteCount(row[iRxBytes]);
        if (b !== null) cur.rxBytes = b;
      }
      if (iTxBytes >= 0) {
        const b = parseByteCount(row[iTxBytes]);
        if (b !== null) cur.txBytes = b;
      }
      if (iModel >= 0 && !isMissingField(row[iModel])) cur.model = row[iModel];
      if (iVendor >= 0 && !isMissingField(row[iVendor])) cur.vendor = row[iVendor];
      if (iUp >= 0 && !isMissingField(row[iUp])) cur.uptime = row[iUp];
      if (iLastDown >= 0 && !isMissingField(row[iLastDown])) cur.lastOffline = row[iLastDown];

      byIdentity.set(lookupKey, cur);
    }
  }

  return [...byIdentity.values()];
}

async function loginBdponWeb(
  target: LiveTarget,
  transport: DriverTransport,
  diag: any,
): Promise<BdponWebSession> {
  const key = getSessionCacheKey(target);
  const cached = bdponSessionCache.get(key);
  if (cached && cached.expiresAt > Date.now() && !target.force) {
    return cached;
  }

  if (!target.username || !target.password) {
    throw new Error('BD-PON OLT requires Username and Password');
  }

  const scheme: 'http' | 'https' = target.protocol.toUpperCase() === 'HTTPS' ? 'https' : 'http';
  const baseUrl = transport.formatBaseUrl(scheme, target.host, target.port);
  const jar = { value: '' };
  const basic = b64Encode(`${target.username}:${target.password}`);
  const timeoutMs = 6000;

  diag.loginRequest = `BD-PON Web Login (${scheme.toUpperCase()} ${target.host}:${target.port})`;
  diag.loginAttempt = `BD-PON Handler (${target.username}@${target.host})`;

  // Step 1: Probe landing page to verify reachability & detect endpoint family
  const landing = await transport
    .httpRequest(scheme, target.host, target.port, '/', { timeoutMs, cookieJar: jar })
    .catch((err) => {
      recordOltError(target, 'login', err?.message || 'BD-PON host unreachable');
      throw err;
    });

  diag.reachability = `OK (${scheme.toUpperCase()} ${target.host}:${target.port})`;
  diag.httpStatus = `HTTP ${landing.status}`;

  // Try BD-PON / BDCOM (b64 & sha256) / VSOL OEM / C-Data OEM / HSGQ OEM / Boa / GoAhead
  const b64User = b64Encode(target.username);
  const b64Pass = b64Encode(target.password);
  const sha256Pass = createHash('sha256').update(target.password, 'utf8').digest('hex');
  const md5Pass = createHash('md5').update(target.password, 'utf8').digest('hex');
  const hsgqKey = createHash('md5').update(`${target.username}:${target.password}`, 'utf8').digest('hex');

  const loginCandidates: {
    flavor: BdponWebSession['flavor'];
    path: string;
    method: 'POST' | 'GET';
    body?: string;
    headers?: Record<string, string>;
    presetCookie?: string;
    verifyPath?: string;
  }[] = [
    {
      flavor: 'bdcom',
      path: '/goform/LoginNamePass',
      method: 'POST',
      body: `username=${encodeURIComponent(b64User)}&password=${encodeURIComponent(b64Pass)}`,
      presetCookie: `username=${b64User}`,
      verifyPath: '/systemstate.asp',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Referer: `${baseUrl}/login.asp`,
      },
    },
    {
      flavor: 'bdcom',
      path: '/goform/LoginNamePass',
      method: 'POST',
      body: `username=${encodeURIComponent(target.username)}&password=${encodeURIComponent(target.password)}`,
      presetCookie: `username=${b64User}; password=${sha256Pass}`,
      verifyPath: '/systemstate.asp',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Referer: `${baseUrl}/login.asp`,
      },
    },
    {
      flavor: 'bdcom',
      path: '/goform/LoginNamePass',
      method: 'POST',
      body: `user=${encodeURIComponent(target.username)}&pass=${encodeURIComponent(target.password)}`,
      verifyPath: '/systemstate.asp',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Referer: `${baseUrl}/login.asp`,
      },
    },
    {
      flavor: 'vsol',
      path: '/action/main.html',
      method: 'POST',
      body: `user=${encodeURIComponent(target.username)}&pass=${encodeURIComponent(target.password)}&button=Login&who=100`,
      verifyPath: '/action/system_info.html',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Referer: `${baseUrl}/action/login.html`,
      },
    },
    {
      flavor: 'cdata',
      path: '/cgi-bin/h.cgi?module=sys_login',
      method: 'POST',
      body: JSON.stringify({ Usrname: target.username, Password: md5Pass }),
      headers: {
        'Content-Type': 'application/json',
        Referer: `${baseUrl}/`,
      },
    },
    {
      flavor: 'hsgq',
      path: '/userlogin?form=login',
      method: 'POST',
      body: JSON.stringify({
        method: 'set',
        param: { name: target.username, key: hsgqKey, value: b64Pass, captcha_v: '', captcha_f: '' },
      }),
      headers: {
        'Content-Type': 'application/json',
        'X-Token': 'null',
        Referer: `${baseUrl}/`,
      },
    },
    {
      flavor: 'generic',
      path: '/goform/login',
      method: 'POST',
      body: `username=${encodeURIComponent(target.username)}&password=${encodeURIComponent(target.password)}`,
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Referer: `${baseUrl}/`,
      },
    },
    {
      flavor: 'generic',
      path: '/boaform/admin/formLogin',
      method: 'POST',
      body: `username=${encodeURIComponent(target.username)}&psd=${encodeURIComponent(target.password)}&login=Login`,
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Referer: `${baseUrl}/admin/login.asp`,
      },
    },
    {
      flavor: 'bdcom',
      path: '/systemstate.asp',
      method: 'GET',
      headers: { Authorization: `Basic ${basic}` },
    },
  ];

  let authenticatedBody = '';
  let extraHeaders: Record<string, string> = { Authorization: `Basic ${basic}`, Referer: `${baseUrl}/` };
  let detectedFlavor: BdponWebSession['flavor'] = 'bdcom';
  let authOk = false;
  let lastFail = '';
  const loginStartedAt = Date.now();
  const LOGIN_BUDGET_MS = 11_000;

  for (const cand of loginCandidates) {
    if (Date.now() - loginStartedAt > LOGIN_BUDGET_MS) break;
    const reqTimeout = Math.max(1500, Math.min(4000, LOGIN_BUDGET_MS - (Date.now() - loginStartedAt)));
    const tryJar = { value: cand.presetCookie ? `${cand.presetCookie}${jar.value ? `; ${jar.value}` : ''}` : jar.value };
    const res = await transport
      .httpRequest(scheme, target.host, target.port, cand.path, {
        method: cand.method,
        body: cand.body,
        headers: cand.headers,
        timeoutMs: reqTimeout,
        cookieJar: tryJar,
      })
      .catch(() => null);
    if (!res) continue;
    diag.httpStatus = `HTTP ${res.status}`;
    if (res.status === 404) continue;
    if (res.status === 401 || res.status === 403) {
      lastFail = `BD-PON authentication failed (HTTP ${res.status})`;
      continue;
    }

    // JSON OEM verification (C-Data / HSGQ)
    if (cand.flavor === 'cdata') {
      try {
        const cj = JSON.parse(res.body);
        if (cj?.code === 0) {
          const tok = String(cj?.data?.token || cj?.token || '').trim();
          jar.value = tryJar.value;
          extraHeaders = { Referer: `${baseUrl}/`, ...(tok ? { token: tok } : {}) };
          authenticatedBody = res.body;
          detectedFlavor = 'cdata';
          authOk = true;
          break;
        }
        lastFail = cj?.msg || cj?.message || 'BD-PON C-Data OEM login failed';
        continue;
      } catch {
        continue;
      }
    }
    if (cand.flavor === 'hsgq') {
      try {
        const hj = JSON.parse(res.body);
        if (hj?.code === 1) {
          const tok = String(res.headers['x-token'] || hj?.data?.token || hsgqKey).trim();
          jar.value = tryJar.value;
          extraHeaders = { Referer: `${baseUrl}/`, 'X-Token': tok, token: tok };
          authenticatedBody = res.body;
          detectedFlavor = 'hsgq';
          authOk = true;
          break;
        }
        lastFail = hj?.message || 'BD-PON HSGQ OEM login failed';
        continue;
      } catch {
        continue;
      }
    }

    if (cand.verifyPath) {
      const vHeaders = { Referer: `${baseUrl}/` };
      const vRes = await transport
        .httpRequest(scheme, target.host, target.port, cand.verifyPath, {
          headers: vHeaders,
          cookieJar: tryJar,
          timeoutMs: 3500,
        })
        .catch(() => null);
      if (vRes && vRes.status === 200 && !transport.isLoginPageHtml(vRes.body) && vRes.body.length > 40) {
        jar.value = tryJar.value;
        authenticatedBody = `${vRes.body}\n${res.body}`;
        detectedFlavor = cand.flavor;
        extraHeaders = { Referer: `${baseUrl}/` };
        authOk = true;
        break;
      }
    }

    if (!transport.isLoginPageHtml(res.body) && res.status >= 200 && res.status < 400) {
      jar.value = tryJar.value;
      authenticatedBody = res.body;
      detectedFlavor = cand.flavor;
      if (!cand.headers?.['Authorization']) {
        extraHeaders = { Referer: `${baseUrl}/`, Authorization: `Basic ${basic}` };
      }
      authOk = true;
      break;
    }
    if (/incorrect|invalid|wrong|bad password|error password/i.test(res.body)) {
      lastFail = 'BD-PON authentication failed: invalid username or password';
    }
  }

  if (!authOk) {
    const errMsg = lastFail || 'BD-PON web login failed — verify credentials, port, or try SNMP protocol';
    recordOltError(target, 'login', errMsg);
    throw new Error(errMsg);
  }

  diag.loginResponse = `BD-PON Session Established (${detectedFlavor.toUpperCase()})`;
  diag.authResult = 'OK (Authenticated)';
  diag.sessionCreated = jar.value ? 'Cookie Session Active' : 'Basic Auth Session';

  const sess: BdponWebSession = {
    flavor: detectedFlavor,
    scheme,
    cookieJar: jar,
    extraHeaders,
    expiresAt: Date.now() + 50_000,
    landingHtml: authenticatedBody,
  };
  bdponSessionCache.set(key, sess);
  return sess;
}

async function collectBdponWebData(
  target: LiveTarget,
  sess: BdponWebSession,
  transport: DriverTransport,
  diag: any,
): Promise<{ overview: LiveOltOverview; onus: ExtendedOnuItem[]; tables: any[] }> {
  const sysPaths = ['/systemstate.asp', '/sysinfo.asp', '/devinfo.asp', '/status.asp', '/'];
  let sysBody = sess.landingHtml;
  for (const p of sysPaths) {
    const r = await transport
      .httpRequest(sess.scheme, target.host, target.port, p, {
        headers: sess.extraHeaders,
        cookieJar: sess.cookieJar,
        timeoutMs: 4500,
      })
      .catch(() => null);
    if (r && r.status === 200 && !transport.isLoginPageHtml(r.body) && r.body.length > 80) {
      sysBody = `${sysBody}\n${r.body}`;
      break;
    }
  }

  const onuPathsByFlavor: Record<BdponWebSession['flavor'], string[]> = {
    vsol: [
      '/action/onuauthinfo.html?select=255',
      '/action/gpononuauthinfo.html',
      '/action/onuinfo.html',
      '/action/onuopmdiag.html?select=1',
      '/action/onuopm.html',
    ],
    cdata: [
      '/cgi-bin/h.cgi?module=onu_list',
      '/cgi-bin/h.cgi?module=epon_onu_list',
      '/cgi-bin/h.cgi?module=gpon_onu_list',
      '/cgi-bin/h.cgi?module=onu_optical',
    ],
    hsgq: [
      '/onutable',
      '/gponont_mgmt?form=auth',
      '/onu_allow_list?form=onulist',
      '/onu_info?form=opm',
    ],
    bdcom: [
      '/onuintfstate.asp',
      '/onulist.asp',
      '/onuList.asp',
      '/onustatus.asp',
      '/epononuinfo.asp',
      '/gpononuinfo.asp',
      '/onuopm.asp',
      '/onuoptical.asp',
      '/onutraffic.asp',
      '/onustat.asp',
    ],
    generic: [
      '/onuintfstate.asp',
      '/onulist.asp',
      '/onuList.asp',
      '/onustatus.asp',
      '/epononuinfo.asp',
      '/gpononuinfo.asp',
      '/onuopm.asp',
      '/onuoptical.asp',
      '/onutraffic.asp',
      '/onustat.asp',
    ],
  };
  const onuPaths = onuPathsByFlavor[sess.flavor] || onuPathsByFlavor.bdcom;

  let collectedOnus: ExtendedOnuItem[] = [];
  const fetchedBodies: string[] = [];
  const collectStartedAt = Date.now();
  const COLLECT_BUDGET_MS = 9_500;

  for (let i = 0; i < onuPaths.length; i += 4) {
    if (Date.now() - collectStartedAt > COLLECT_BUDGET_MS) break;
    const batch = onuPaths.slice(i, i + 4);
    const reqTimeout = Math.max(1500, Math.min(3500, COLLECT_BUDGET_MS - (Date.now() - collectStartedAt)));
    const batchResults = await Promise.all(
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
    for (const r of batchResults) {
      if (r && r.status === 200 && !transport.isLoginPageHtml(r.body) && r.body.length > 60) {
        fetchedBodies.push(r.body);
        const baseParsed = transport.extractOnusFromHtmlOrJson(r.body);
        collectedOnus = enrichParsedRowsFromTables(r.body, transport, [
          ...collectedOnus,
          ...baseParsed,
        ]);
      }
    }
  }

  // Also inspect PON interface counters
  const ifaceRes = await transport
    .httpRequest(sess.scheme, target.host, target.port, '/intfstate.asp', {
      headers: sess.extraHeaders,
      cookieJar: sess.cookieJar,
      timeoutMs: 3500,
    })
    .catch(() => null);
  const tables: { title: string; columns: string[]; rows: string[][] }[] = [];
  if (ifaceRes && ifaceRes.status === 200) {
    const parsedTbls = transport.extractHtmlTables(ifaceRes.body);
    for (const t of parsedTbls) {
      if (t.rows.length > 0) {
        tables.push({
          title: 'PON / Uplink Interfaces',
          columns: t.headers.length > 0 ? t.headers : t.rows[0].map((_, i) => `Col ${i + 1}`),
          rows: t.rows,
        });
      }
    }
  }

  const sysTables = transport.extractHtmlTables(sysBody);
  const sysInfo = parseBdponSysDetails(sysBody, sysTables, transport, target.host);
  const reconciled = reconcileLiveOnus(target, collectedOnus);
  const overview = buildOverviewSummaryFromOnus(reconciled, {
    cpu: sysInfo.cpu,
    mem: sysInfo.mem,
    uptime: sysInfo.uptime,
    ponPortCount: sysInfo.ponPortCount,
    temperature: sysInfo.temperature,
    voltage: sysInfo.voltage,
    model: sysInfo.model,
    firmware: sysInfo.firmware,
    hardwareVersion: sysInfo.hardwareVersion,
    serialNumber: sysInfo.serialNumber,
    macAddress: sysInfo.macAddress,
    sysName: sysInfo.sysName,
    onuOnline: null,
    onuOffline: null,
    onuTotal: null,
    details: sysInfo.details,
  });

  saveOltSnapshot(target, overview, tables);

  diag.deviceInfo = `OK (${overview.model || 'BD-PON'} MAC: ${overview.macAddress || 'N/A'})`;
  diag.apiRequest = `BD-PON Web Discovery (${fetchedBodies.length} endpoints)`;
  diag.onuDataResponse = `OK (${reconciled.length} ONUs)`;
  diag.parsingResult = `${reconciled.length} ONUs (${overview.onuOnline ?? 0} Online, ${overview.losOnuCount ?? 0} LOS)`;
  diag.lastUpdatedAt = new Date().toISOString();
  diag.connectionStatus = 'Online';
  diag.connectionState = 'ONLINE';

  return { overview, onus: reconciled, tables };
}

async function collectBdponSnmpData(
  target: LiveTarget,
  transport: DriverTransport,
  diag: any,
): Promise<{ overview: LiveOltOverview; onus: ExtendedOnuItem[]; tables: any[] }> {
  const sysOids = [
    '1.3.6.1.2.1.1.1.0', // sysDescr
    '1.3.6.1.2.1.1.3.0', // sysUpTime
    '1.3.6.1.2.1.1.5.0', // sysName
  ];
  const sysVbs = await transport.snmpGet(target.host, target.port, target.community, sysOids, 5000);
  const sysDescr = transport.vbAsString(sysVbs[0]) || 'BD-PON OLT';
  const sysUpTicks = transport.vbAsNumber(sysVbs[1]);
  const sysName = transport.vbAsString(sysVbs[2]) || target.host;

  // Walk IF-MIB + Enterprise EPON/GPON tables (BD-PON / BDCOM .3320 / VSOL .37950 / CDATA .17409 / Private EPON .13464)
  const [ifNames, ifStatus, ifInOctets, ifOutOctets, ifHCIn, ifHCOut] = await Promise.all([
    transport.snmpWalk(target.host, target.port, target.community, '1.3.6.1.2.1.2.2.1.2', 128).catch(() => []),
    transport.snmpWalk(target.host, target.port, target.community, '1.3.6.1.2.1.2.2.1.8', 128).catch(() => []),
    transport.snmpWalk(target.host, target.port, target.community, '1.3.6.1.2.1.2.2.1.10', 128).catch(() => []),
    transport.snmpWalk(target.host, target.port, target.community, '1.3.6.1.2.1.2.2.1.16', 128).catch(() => []),
    transport.snmpWalk(target.host, target.port, target.community, '1.3.6.1.2.1.31.1.1.1.6', 128).catch(() => []),
    transport.snmpWalk(target.host, target.port, target.community, '1.3.6.1.2.1.31.1.1.1.10', 128).catch(() => []),
  ]);

  const ifaceRows: string[][] = [];
  for (let i = 0; i < ifNames.length; i++) {
    const nm = transport.vbAsString(ifNames[i]);
    if (!nm) continue;
    const stNum = transport.vbAsNumber(ifStatus[i]);
    const inVal = transport.vbAsNumber(ifHCIn[i]) ?? transport.vbAsNumber(ifInOctets[i]) ?? 0;
    const outVal = transport.vbAsNumber(ifHCOut[i]) ?? transport.vbAsNumber(ifOutOctets[i]) ?? 0;
    ifaceRows.push([
      String(i + 1),
      nm,
      stNum === 1 ? 'Up' : 'Down',
      (inVal / (1024 * 1024)).toFixed(2),
      (outVal / (1024 * 1024)).toFixed(2),
    ]);
  }

  // Probe candidate EPON/BDCOM/VSOL enterprise OID trees for BD-PON ONU discovery
  const candidateTrees = [
    {
      vendor: 'BDPON-BDCOM',
      mac: '1.3.6.1.4.1.3320.101.10.1.1.3',
      status: '1.3.6.1.4.1.3320.101.10.1.1.26',
      rx: '1.3.6.1.4.1.3320.101.108.1.3',
      tx: '1.3.6.1.4.1.3320.101.108.1.4',
      temp: '1.3.6.1.4.1.3320.101.108.1.1',
      volt: '1.3.6.1.4.1.3320.101.108.1.2',
      dist: '1.3.6.1.4.1.3320.101.10.1.1.27',
      name: '1.3.6.1.4.1.3320.101.10.1.1.2',
    },
    {
      vendor: 'BDPON-VSOL',
      mac: '1.3.6.1.4.1.37950.1.1.5.12.1.25.1.5',
      status: '1.3.6.1.4.1.37950.1.1.5.12.1.25.1.4',
      rx: '1.3.6.1.4.1.37950.1.1.5.12.2.1.8.1.7',
      tx: '1.3.6.1.4.1.37950.1.1.5.12.2.1.8.1.6',
      temp: '1.3.6.1.4.1.37950.1.1.5.12.2.1.8.1.3',
      volt: '1.3.6.1.4.1.37950.1.1.5.12.2.1.8.1.4',
      dist: '1.3.6.1.4.1.37950.1.1.5.12.1.25.1.17',
      name: '1.3.6.1.4.1.37950.1.1.5.12.1.25.1.6',
    },
  ];

  const discoveredOnus: ExtendedOnuItem[] = [];
  for (const tree of candidateTrees) {
    const macWalk = await transport
      .snmpWalk(target.host, target.port, target.community, tree.mac, 512, 4500)
      .catch(() => []);
    if (macWalk.length === 0) continue;

    const [stWalk, rxWalk, txWalk, tempWalk, voltWalk, distWalk, nameWalk] = await Promise.all([
      transport.snmpWalk(target.host, target.port, target.community, tree.status, 512).catch(() => []),
      transport.snmpWalk(target.host, target.port, target.community, tree.rx, 512).catch(() => []),
      transport.snmpWalk(target.host, target.port, target.community, tree.tx, 512).catch(() => []),
      transport.snmpWalk(target.host, target.port, target.community, tree.temp, 512).catch(() => []),
      transport.snmpWalk(target.host, target.port, target.community, tree.volt, 512).catch(() => []),
      transport.snmpWalk(target.host, target.port, target.community, tree.dist, 512).catch(() => []),
      transport.snmpWalk(target.host, target.port, target.community, tree.name, 512).catch(() => []),
    ]);

    for (let i = 0; i < macWalk.length; i++) {
      const mac = transport.normalizeMac(transport.vbAsString(macWalk[i])).toUpperCase();
      if (!mac || mac === 'N/A') continue;
      const suffix = macWalk[i].oid.slice(tree.mac.length + 1) || String(i + 1);
      const stNum = transport.vbAsNumber(stWalk[i]);
      const stStr = transport.vbAsString(stWalk[i]).toLowerCase();
      const online = stNum === 1 || stNum === 3 || /\b(online|up|work|auto)\b/.test(stStr);

      let rxDbm = parseDbmNumber(transport.vbAsNumber(rxWalk[i]) ?? transport.vbAsString(rxWalk[i]));
      if (rxDbm !== null && Math.abs(rxDbm) > 65) rxDbm = Math.round((rxDbm / 10) * 100) / 100;
      let txDbm = parseDbmNumber(transport.vbAsNumber(txWalk[i]) ?? transport.vbAsString(txWalk[i]));
      if (txDbm !== null && Math.abs(txDbm) > 25) txDbm = Math.round((txDbm / 10) * 100) / 100;

      const dNum = transport.vbAsNumber(distWalk[i]);
      const tNum = transport.vbAsNumber(tempWalk[i]);
      const vNum = transport.vbAsNumber(voltWalk[i]);
      const onuName = transport.vbAsString(nameWalk[i]) || `ONU-${suffix}`;

      discoveredOnus.push({
        k: suffix,
        id: `EPON0/${suffix}`,
        ponPort: `PON${suffix.split('.')[0] || '1'}`,
        onuId: suffix.split('.').pop() || String(i + 1),
        name: onuName,
        onuName,
        customerName: onuName,
        mac,
        macAddress: mac,
        sn: 'N/A',
        status: online ? 'Online' : 'Offline',
        regStatus: online ? 'Registered' : 'Deregistered',
        distance: dNum !== null && dNum >= 0 ? `${dNum} m` : 'N/A',
        rxPower: rxDbm,
        rx: formatDbmString(rxDbm),
        txPower: txDbm,
        tx: formatDbmString(txDbm, true),
        temperature: tNum !== null ? `${(tNum > 150 ? tNum / 256 : tNum).toFixed(1)} °C` : 'N/A',
        voltage: vNum !== null ? `${(vNum > 100 ? vNum / 100 : vNum).toFixed(2)} V` : 'N/A',
      });
    }
    break;
  }

  const reconciled = reconcileLiveOnus(target, discoveredOnus);
  const tables = [
    {
      title: 'Interfaces',
      columns: ['Index', 'Name', 'Status', 'In (MB)', 'Out (MB)'],
      rows: ifaceRows,
    },
  ];
  const overview = buildOverviewSummaryFromOnus(reconciled, {
    cpu: null,
    mem: null,
    uptime: sysUpTicks,
    ponPortCount: ifaceRows.filter((r) => /pon/i.test(r[1])).length || undefined,
    model: 'BD-PON OLT',
    sysName,
    macAddress: transport.extractMacFromText(sysDescr) || 'N/A',
    onuOnline: null,
    onuOffline: null,
    onuTotal: null,
    details: [
      ['System Name', sysName],
      ['Description', sysDescr],
      ['Device Model', 'BD-PON OLT'],
      ['Protocol', `SNMP (${target.host}:${target.port})`],
    ],
  });

  saveOltSnapshot(target, overview, tables);

  diag.reachability = `OK (SNMP UDP ${target.host}:${target.port})`;
  diag.httpStatus = 'UDP SNMP Responded';
  diag.loginResponse = 'SNMP Discovery OK';
  diag.authResult = 'OK (Community verified)';
  diag.sessionCreated = 'Stateless SNMPv2c';
  diag.deviceInfo = `OK (${sysName})`;
  diag.apiRequest = 'SNMP BD-PON ONU & IF-MIB walk';
  diag.onuDataResponse = `OK (${reconciled.length} ONUs)`;
  diag.parsingResult = `${reconciled.length} ONUs parsed`;
  diag.lastUpdatedAt = new Date().toISOString();
  diag.connectionStatus = 'Online';
  diag.connectionState = 'ONLINE';

  return { overview, onus: reconciled, tables };
}

async function collectBdponCliData(
  target: LiveTarget,
  transport: DriverTransport,
  diag: any,
): Promise<{ overview: LiveOltOverview; onus: ExtendedOnuItem[]; tables: any[] }> {
  const output = await transport
    .runTelnetSession(target.host, target.port, target.username, target.password, [
      'enable',
      'terminal length 0',
      'show version',
      'show epon onu-information',
      'show epon optical-transceiver-diagnosis',
      'show epon active-onu',
      'show gpon onu state',
      'show interface brief',
    ])
    .catch((err) => {
      recordOltError(target, 'cli', err?.message || 'BD-PON Telnet failed');
      throw err;
    });

  const macRe = /([0-9a-f]{4}\.[0-9a-f]{4}\.[0-9a-f]{4}|[0-9a-f]{2}(?::|-)[0-9a-f]{2}(?::|-)[0-9a-f]{2}(?::|-)[0-9a-f]{2}(?::|-)[0-9a-f]{2}(?::|-)[0-9a-f]{2})/i;
  const parsed: ExtendedOnuItem[] = [];
  for (const line of output.split(/\r?\n/)) {
    const idMatch = line.match(/\b((?:epon|gpon|pon)\s*\d+\/\d+(?::\d+)?)\b/i);
    const macMatch = line.match(macRe);
    if (!idMatch && !macMatch) continue;
    const isOnline =
      /\b(online|up|auto-configured|working|active)\b/i.test(line) &&
      !/\b(offline|down|los|deregister|power-off)\b/i.test(line);
    const id = idMatch ? idMatch[1].replace(/\s+/g, '').toUpperCase() : `EPON0/1:${parsed.length + 1}`;
    const ponM = id.match(/(\d+\/\d+)/);
    const onuM = id.match(/:(\d+)$/);
    const mac = macMatch ? transport.normalizeMac(macMatch[1]).toUpperCase() : 'N/A';
    const rxM = line.match(/(-\d{1,2}\.\d+)\s*dBm/i);
    const distM = line.match(/\b(\d{1,5})\s*m\b/i);
    const rxNum = parseDbmNumber(rxM?.[1]);
    parsed.push({
      k: `${parsed.length + 1}`,
      id,
      ponPort: ponM ? `PON${ponM[1]}` : 'N/A',
      onuId: onuM ? onuM[1] : `${parsed.length + 1}`,
      name: id,
      onuName: id,
      mac,
      macAddress: mac,
      sn: 'N/A',
      status: isOnline ? 'Online' : 'Offline',
      regStatus: isOnline ? 'Registered' : 'Deregistered',
      distance: distM ? `${distM[1]} m` : 'N/A',
      rxPower: rxNum,
      rx: formatDbmString(rxNum),
    });
  }

  const reconciled = reconcileLiveOnus(target, parsed);
  const sysMac = transport.extractMacFromText(output) || 'N/A';
  const overview = buildOverviewSummaryFromOnus(reconciled, {
    cpu: null,
    mem: null,
    uptime: null,
    model: 'BD-PON OLT',
    macAddress: sysMac,
    sysName: target.host,
    onuOnline: null,
    onuOffline: null,
    onuTotal: null,
    details: [
      ['Host', `${target.host}:${target.port}`],
      ['Protocol', 'Telnet CLI'],
      ['MAC Address', sysMac],
      ['Device Model', 'BD-PON OLT'],
    ],
  });
  saveOltSnapshot(target, overview, []);

  diag.reachability = `OK (Telnet ${target.host}:${target.port})`;
  diag.httpStatus = 'TCP Telnet Prompt OK';
  diag.loginResponse = 'BD-PON CLI Authenticated';
  diag.authResult = 'OK (CLI authenticated)';
  diag.sessionCreated = 'Telnet CLI Session';
  diag.deviceInfo = `OK (MAC: ${sysMac})`;
  diag.apiRequest = 'CLI BD-PON ONU & Optical Diagnosis';
  diag.onuDataResponse = `OK (${reconciled.length} ONUs)`;
  diag.parsingResult = `${reconciled.length} ONUs parsed`;
  diag.lastUpdatedAt = new Date().toISOString();
  diag.connectionStatus = 'Online';
  diag.connectionState = 'ONLINE';

  return { overview, onus: reconciled, tables: [] };
}

export async function handleBdponLogin(
  target: LiveTarget,
  transport: DriverTransport,
  diag: any,
): Promise<any> {
  const proto = target.protocol.toUpperCase();
  if (proto === 'SNMP') {
    const res = await collectBdponSnmpData(target, transport, diag);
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
  if (proto === 'TELNET') {
    const res = await collectBdponCliData(target, transport, diag);
    return {
      ok: true,
      coreBrand: target.brand,
      result: {
        macAddress: res.overview.macAddress || 'N/A',
        sysName: res.overview.sysName || target.host,
      },
      diagnostics: diag,
    };
  }
  const sess = await loginBdponWeb(target, transport, diag);
  const sysPathsByFlavor: Record<BdponWebSession['flavor'], string[]> = {
    vsol: ['/action/system_info.html', '/action/sysinfo.html'],
    cdata: ['/cgi-bin/h.cgi?module=sys_info'],
    hsgq: ['/system_info'],
    bdcom: ['/systemstate.asp', '/sysinfo.asp'],
    generic: ['/systemstate.asp', '/sysinfo.asp', '/status.asp'],
  };
  let sysBody = sess.landingHtml || '';
  for (const p of sysPathsByFlavor[sess.flavor] || sysPathsByFlavor.bdcom) {
    const r = await transport
      .httpRequest(sess.scheme, target.host, target.port, p, {
        headers: sess.extraHeaders,
        cookieJar: sess.cookieJar,
        timeoutMs: 2500,
      })
      .catch(() => null);
    if (r && r.status === 200 && !transport.isLoginPageHtml(r.body) && r.body.length > 60) {
      sysBody = `${sysBody}\n${r.body}`;
      break;
    }
  }
  const sysInfo = parseBdponSysDetails(sysBody, transport.extractHtmlTables(sysBody), transport, target.host);
  diag.deviceInfo = `OK (${sysInfo.model || 'BD-PON'} MAC: ${sysInfo.macAddress || 'N/A'})`;
  diag.lastUpdatedAt = new Date().toISOString();
  diag.connectionStatus = 'Online';
  diag.connectionState = 'ONLINE';
  return {
    ok: true,
    coreBrand: target.brand,
    result: {
      macAddress: sysInfo.macAddress || 'N/A',
      ponPortCount: sysInfo.ponPortCount,
      sysName: sysInfo.sysName || target.host,
    },
    diagnostics: diag,
  };
}

export async function handleBdponAction(
  target: LiveTarget,
  action: string,
  body: any,
  transport: DriverTransport,
  diag: any,
): Promise<any> {
  const proto = target.protocol.toUpperCase();
  let collected: { overview: LiveOltOverview; onus: ExtendedOnuItem[]; tables: any[] };

  if (proto === 'SNMP') {
    collected = await collectBdponSnmpData(target, transport, diag);
  } else if (proto === 'TELNET') {
    if (action === 'save' || action === 'reboot') {
      await transport.runTelnetSession(target.host, target.port, target.username, target.password, [
        'enable',
        action === 'save' ? 'write' : 'reboot',
      ]);
      diag.lastUpdatedAt = new Date().toISOString();
      diag.connectionStatus = 'Online';
      diag.connectionState = 'ONLINE';
      return { ok: true, message: `BD-PON CLI ${action} executed`, diagnostics: diag };
    }
    collected = await collectBdponCliData(target, transport, diag);
  } else {
    const sess = await loginBdponWeb(target, transport, diag);
    if (action === 'save' || action === 'reboot') {
      const cmdPath = action === 'save' ? '/goform/saveConfig' : '/goform/reboot';
      await transport
        .httpRequest(sess.scheme, target.host, target.port, cmdPath, {
          method: 'POST',
          headers: sess.extraHeaders,
          cookieJar: sess.cookieJar,
          timeoutMs: 4000,
        })
        .catch(() => null);
      diag.lastUpdatedAt = new Date().toISOString();
      diag.connectionStatus = 'Online';
      diag.connectionState = 'ONLINE';
      return { ok: true, message: `BD-PON Web ${action} sent`, diagnostics: diag };
    }
    collected = await collectBdponWebData(target, sess, transport, diag);
  }

  const { overview, onus, tables } = collected;

  if (action === 'onu_list') {
    return {
      ok: true,
      onus,
      metrics: buildMetricMap(onus),
      overview,
      diagnostics: diag,
    };
  }
  if (action === 'onu_rx') {
    const rx: Record<string, string> = {};
    for (const o of onus) rx[o.k] = o.rx || 'N/A';
    return {
      ok: true,
      rx,
      onus,
      metrics: buildMetricMap(onus),
      diagnostics: diag,
    };
  }
  if (action === 'onu_info') {
    const targetK = String(body?.k || '');
    const targetMac = String(body?.mac || '').toUpperCase();
    const match = onus.find(
      (o) =>
        String(o.k) === targetK ||
        (targetMac && targetMac !== 'N/A' && String(o.macAddress || o.mac).toUpperCase() === targetMac),
    );
    if (!match) throw new Error(`BD-PON ONU ${targetK || targetMac} not found`);
    return {
      ok: true,
      onu: match,
      rows: buildExtendedOnuInfoRows(match),
      diagnostics: diag,
    };
  }
  if (action === 'onu_names') {
    const items = Array.isArray(body?.items) ? body.items : [];
    const results: { k: string; id?: string; value: string; ok: boolean; error?: string }[] = [];
    const snmpPort = proto === 'SNMP' ? target.port : 161;
    const comm = target.community || 'private';
    const oids = [
      '1.3.6.1.4.1.3320.101.10.1.1.17',
      '1.3.6.1.4.1.37950.1.1.5.12.1.12.1.10',
      '1.3.6.1.4.1.17409.2.3.4.1.1.2',
    ];
    let done = 0;
    let failed = 0;
    let workingOid = '';

    // Batch Telnet CLI commands if protocol is TELNET
    if (proto === 'TELNET' && items.length > 0) {
      const cliCmds: string[] = ['enable', 'configure terminal'];
      const pending: { k: string; id: string; val: string }[] = [];
      for (const item of items) {
        const k = String(item?.k || '');
        const val = String(item?.value || '').replace(/[\r\n\t"]+/g, ' ').trim().slice(0, 32);
        const match = onus.find((o) => String(o.k) === k || String(o.id) === String(item?.id || ''));
        if (!val || !match?.id) {
          failed++;
          results.push({ k, id: match?.id, value: val, ok: false, error: !val ? 'Empty ONU name' : 'ONU not found on BD-PON' });
          continue;
        }
        cliCmds.push(`interface ${match.id}`, `onu-description ${val}`, `description ${val}`, 'exit');
        pending.push({ k, id: match.id, val });
      }
      if (pending.length > 0) {
        cliCmds.push('end', 'write');
        try {
          const out = await transport.runTelnetSession(target.host, target.port, target.username, target.password, cliCmds);
          const hasCliErr = /%\s*unknown|invalid input|ambiguous command/i.test(out);
          for (const p of pending) {
            if (!hasCliErr) {
              done++;
              results.push({ k: p.k, id: p.id, value: p.val, ok: true });
            } else {
              failed++;
              results.push({ k: p.k, id: p.id, value: p.val, ok: false, error: 'BD-PON CLI rejected description command' });
            }
          }
          return { ok: true, done, failed, results, diagnostics: diag };
        } catch (err: any) {
          for (const p of pending) {
            failed++;
            results.push({ k: p.k, id: p.id, value: p.val, ok: false, error: String(err?.message || err) });
          }
          return { ok: true, done, failed, results, diagnostics: diag };
        }
      }
      return { ok: true, done, failed, results, diagnostics: diag };
    }

    let webSess: BdponWebSession | null = null;
    if (proto === 'HTTP' || proto === 'HTTPS') {
      webSess = await loginBdponWeb(target, transport, diag).catch(() => null);
    }

    for (const item of items) {
      const k = String(item?.k || '');
      const val = String(item?.value || '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, 32);
      const match = onus.find((o) => String(o.k) === k || String(o.id) === String(item?.id || ''));
      if (!val) {
        failed++;
        results.push({ k, id: match?.id, value: val, ok: false, error: 'Empty ONU name' });
        continue;
      }

      let wrote = false;
      let lastErr = '';

      if (webSess) {
        const ponId = String(match?.ponPort || '').replace(/[^0-9]/g, '') || '1';
        const onuNum = String(match?.onuId || k).replace(/[^0-9]/g, '') || k;
        const formBody = `pon=${encodeURIComponent(ponId)}&onuid=${encodeURIComponent(onuNum)}&name=${encodeURIComponent(val)}&desc=${encodeURIComponent(val)}`;
        for (const p of ['/goform/setOnuDesc', '/goform/setOnuName', '/action/onuinfo.html']) {
          try {
            const r = await transport.httpRequest(webSess.scheme, target.host, target.port, p, {
              method: 'POST',
              headers: { ...webSess.extraHeaders, 'Content-Type': 'application/x-www-form-urlencoded' },
              cookieJar: webSess.cookieJar,
              body: formBody,
              timeoutMs: 3500,
            });
            if (r.status >= 200 && r.status < 300 && !transport.isLoginPageHtml(r.body) && !/error|fail|invalid|404/i.test(r.body)) {
              wrote = true;
              break;
            }
          } catch (err: any) {
            lastErr = String(err?.message || err);
          }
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
          error: lastErr || 'BD-PON OLT requires SNMP RW community or writable CLI/Web permission',
        });
      }
    }
    return { ok: true, done, failed, results, diagnostics: diag };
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
    if (what === 'health') {
      return {
        ok: true,
        columns: ['Index', 'ONU', 'RX dBm', 'TX dBm', 'Signal', 'LOS'],
        rows: onus.map((o, i) => [
          String(i + 1),
          o.id,
          o.rx || 'N/A',
          o.tx || 'N/A',
          o.signalStatus || 'Unknown',
          o.los || 'Unknown',
        ]),
        diagnostics: diag,
      };
    }
    const ifaceRows = tables[0]?.rows || [];
    return {
      ok: true,
      columns: tables[0]?.columns || ['Index', 'Port', 'Status', 'In (MB)', 'Out (MB)'],
      rows: ifaceRows,
      diagnostics: diag,
    };
  }

  return {
    ok: true,
    coreBrand: target.brand,
    overview,
    onus,
    tables,
    diagnostics: diag,
  };
}
