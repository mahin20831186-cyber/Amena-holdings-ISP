/* eslint-disable @typescript-eslint/no-explicit-any */
import type http from 'node:http';
import type { OltDiagnostics, OltRequestTarget, OnuItem } from './olt-client';

export interface HttpResponseData {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: string;
  finalPath?: string;
}

export type HttpRequestFn = (
  protocol: 'http' | 'https',
  host: string,
  port: number,
  path: string,
  options?: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    timeoutMs?: number;
    followRedirects?: boolean;
    cookieJar?: { value: string };
  },
) => Promise<HttpResponseData & { finalPath: string }>;

export interface BrandHttpSession {
  scheme: 'http' | 'https';
  cookieJar: { value: string };
  extraHeaders: Record<string, string>;
  landingHtml: string;
  discoveredPaths: string[];
  sessionKey?: string;
  xToken?: string;
  macAddress?: string;
  ponPortCount?: number;
  sysInfoDetails?: [string, string][];
  brandCpu?: number | null;
  brandMem?: number | null;
  brandUptime?: string | null;
  onuSummary?: { online: number; offline: number; total: number };
  detectedMode?: string;
}

export interface BrandHelpers {
  httpRequest: HttpRequestFn;
  normalizeMac: (raw: unknown) => string;
  stripTags: (html: string) => string;
  extractHtmlTables: (html: string) => { headers: string[]; rows: string[][] }[];
  extractOnusFromHtmlOrJson: (body: string) => OnuItem[];
  extractMacFromText: (text: string) => string;
  formatBaseUrl: (scheme: 'http' | 'https', host: string, port: number) => string;
  parsePonPortCountFromHtml: (html: string) => number | undefined;
}

function isInvalidDurationStr(raw: unknown): boolean {
  const s = String(raw ?? '').trim();
  if (!s || s === '-' || s === '--' || /^n\/?a$/i.test(s) || /^(null|undefined|unknown|data unavailable|not supported)$/i.test(s)) {
    return true;
  }
  if (/^(?:[0-9a-f]{2}[:.-]){5}[0-9a-f]{2}$/i.test(s) || /^[0-9a-f]{4}\.[0-9a-f]{4}\.[0-9a-f]{4}$/i.test(s)) {
    return true;
  }
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(s)) return true;
  if (/^(?:epon|gpon|pon)\s*\d+\/\d+/i.test(s)) return true;
  return false;
}

function cleanVal(val: unknown, suffix = ''): string {
  if (val === undefined || val === null) return 'N/A';
  const s = String(val).trim();
  if (!s || s === '-' || s === '--' || /^n\/?a$/i.test(s) || /^(null|undefined)$/i.test(s)) {
    return 'N/A';
  }
  if (suffix.trim() === '°C') {
    if (/(?:°\s*c|℃)$/i.test(s)) return s.replace(/\s*(?:°\s*c|℃)$/i, ' °C');
    if (/^\s*[+-]?\d+(?:\.\d+)?\s*c$/i.test(s)) return s.replace(/\s*c$/i, ' °C');
  }
  if (suffix && !s.toLowerCase().includes(suffix.trim().toLowerCase())) {
    return `${s}${suffix}`;
  }
  return s;
}

function extractOpticalDbm(raw: unknown): string {
  if (raw === undefined || raw === null) return 'N/A';
  const s = String(raw).trim();
  if (!s || s === '-' || s === '--' || /^n\/?a$/i.test(s) || /^(null|undefined)$/i.test(s)) return 'N/A';
  const parenDbm = s.match(/\(\s*([+-]?\d+(?:\.\d+)?)\s*dBm\s*\)/i);
  if (parenDbm) {
    const n = parseFloat(parenDbm[1]);
    if (Number.isFinite(n) && n >= -60 && n <= 20) return `${n.toFixed(2)} dBm`;
  }
  const explicitDbm = s.match(/([+-]?\d+(?:\.\d+)?)\s*\(?\s*dBm\)?/i);
  if (explicitDbm) {
    const n = parseFloat(explicitDbm[1]);
    if (Number.isFinite(n) && n >= -60 && n <= 20) return `${n.toFixed(2)} dBm`;
  }
  const mw = s.match(/([0-9.]+)\s*mW\b/i);
  if (mw) {
    const w = parseFloat(mw[1]);
    if (w > 0) {
      const dbm = 10 * Math.log10(w);
      if (Number.isFinite(dbm) && dbm >= -60 && dbm <= 20) return `${dbm.toFixed(2)} dBm`;
    }
  }
  const plain = s.match(/^([+-]?\d+(?:\.\d+)?)$/);
  if (plain) {
    const n = parseFloat(plain[1]);
    if (Number.isFinite(n) && n >= -60 && n <= 20 && n !== 0) return `${n.toFixed(2)} dBm`;
  }
  return 'N/A';
}

function extractDistVal(raw: unknown, hdrHint = ''): string {
  if (raw === undefined || raw === null) return 'N/A';
  const s = String(raw).trim();
  if (!s || s === '-' || s === '--' || /^n\/?a$/i.test(s) || /^(null|undefined)$/i.test(s)) return 'N/A';
  const m = s.match(/^([+-]?\d+(?:\.\d+)?)\s*(km|m|km\/h)?$/i) || s.match(/(\d+(?:\.\d+)?)\s*(km|m)\b/i) || s.match(/^([+-]?\d{1,6})$/);
  if (!m) return 'N/A';
  const n = parseFloat(m[1]);
  if (!Number.isFinite(n) || n < 0 || n > 200000) return 'N/A';
  const unit = (m[2] || (/\bkm\b/i.test(hdrHint) ? 'km' : (n > 500 && !/\bm\b/i.test(hdrHint) ? 'm' : 'm'))).toLowerCase();
  const meters = Math.round(unit === 'km' ? n * 1000 : n);
  return `${meters} m`;
}

function splitPonId(raw: string, portHint?: unknown, onuHint?: unknown): { id: string; ponPort: string; onuId: string } {
  const clean = String(raw || '').trim();
  const portS = portHint !== undefined && portHint !== null && String(portHint).trim() !== '' ? String(portHint).trim() : '';
  const onuS = onuHint !== undefined && onuHint !== null && String(onuHint).trim() !== '' ? String(onuHint).trim() : '';
  if (portS && onuS && !onuS.includes('/')) {
    const ponLabel = /^(?:epon|gpon|pon)/i.test(portS) ? portS : `PON0/${portS}`;
    return { id: `${ponLabel}:${onuS}`, ponPort: ponLabel, onuId: onuS };
  }
  const m = clean.match(/^((?:EPON|GPON|PON)?\s*\d+\/\d+(?:\/\d+)?)\s*[:/-]\s*(\d+)$/i);
  if (m) {
    const ponLabel = m[1].replace(/\s+/g, '');
    return { id: `${ponLabel}:${m[2]}`, ponPort: ponLabel, onuId: m[2] };
  }
  const m2 = clean.match(/((?:EPON|GPON|PON)?\s*\d+\/\d+)/i);
  return {
    id: clean || 'N/A',
    ponPort: m2 ? m2[1].replace(/\s+/g, '') : 'N/A',
    onuId: onuS || 'N/A',
  };
}

function formatSecondsDuration(secRaw: number | string | null | undefined): string | null {
  if (secRaw === null || secRaw === undefined || secRaw === '') return null;
  const s = Number(secRaw);
  if (!Number.isFinite(s) || s < 0) return String(secRaw);
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  return d > 0 ? `${d}d ${h}h ${m}m` : `${h}h ${m}m`;
}

function normBrand(brand: string): string {
  return String(brand || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
}

export function isVsolBrand(brand: string): boolean {
  const b = normBrand(brand);
  return b.includes('vsol') || b.includes('syrotech');
}

export function isHsgqBrand(brand: string): boolean {
  const b = normBrand(brand);
  return b.includes('hsgq') || b.includes('aveis');
}

export function isCdataBrand(brand: string): boolean {
  const b = normBrand(brand);
  return b.includes('cdata') || b.includes('ecom') || b.includes('lightx') || b.includes('optilink');
}

export function isBdcomBrand(brand: string): boolean {
  const b = normBrand(brand);
  return b.includes('bdcom') || b.includes('bdpon');
}

export function isDbconeBrand(brand: string): boolean {
  const b = normBrand(brand);
  return b.includes('dbcone') || b === 'dbc' || b.startsWith('dbc');
}

export function isCorelinkBrand(brand: string): boolean {
  const b = normBrand(brand);
  return b.includes('corelink') || b.includes('richerlink') || b.includes('airmedia');
}

export function isPyhomeBrand(brand: string): boolean {
  const b = normBrand(brand);
  return b.includes('pyhome') || b.includes('phyhome');
}

export function isTbsBrand(brand: string): boolean {
  const b = normBrand(brand);
  return b === 'tbs' || b.startsWith('tbs');
}

/* ============================================================================
 * 1. VSOL Parsers (EPON / GPON / GPON R)
 * ========================================================================== */

export function parseVsolOverviewHtml(
  html: string,
  mode: string,
  h: Pick<BrandHelpers, 'stripTags' | 'extractHtmlTables' | 'normalizeMac'>,
): {
  details: [string, string][];
  cpu: number | null;
  mem: number | null;
  uptime: string | null;
  macAddress?: string;
  sysName?: string;
  ponPortCount?: number;
  sessionKey?: string;
} {
  const details: [string, string][] = [];
  const seen = new Set<string>();
  const addDetail = (label: string, val: string) => {
    const clean = val.trim();
    if (!clean) return;
    const key = label.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    details.push([label, clean]);
  };

  let cpu: number | null = null;
  let mem: number | null = null;
  let uptime: string | null = null;
  let macAddress = '';
  let sysName = '';

  const sessionKeyM =
    html.match(/SessionKey\.value\s*=\s*['"]([^'"]+)['"]/i) ||
    html.match(/name=["']?SessionKey["']?[^>]*value=["']([^"']+)["']/i);
  const hostInputM = html.match(/<input[^>]+(?:id|name)=["']?hostname["']?[^>]*value=["']([^"']*)["']/i) ||
    html.match(/<input[^>]+value=["']([^"']*)["'][^>]*(?:id|name)=["']?hostname["']?/i);
  if (hostInputM?.[1]?.trim()) {
    sysName = hostInputM[1].trim();
    addDetail('System Name', sysName);
  }

  // GPON / GPON R data-i18N-text cell mapping (VsolOverviewFetcher.kt)
  const i18nMap: [string, string][] = [
    ['deviceModel', 'Device Model'],
    ['serialNumber', 'Serial Number'],
    ['hardwareVersion', 'Hardware Version'],
    ['softwareVersion', 'Software Version'],
    ['firmwareVersion', 'Firmware Version'],
    ['softwareCreatedTime', 'Software Created Time'],
    ['macAddress', 'MAC Address'],
    ['systemTime', 'System Time'],
    ['runningTime', 'Uptime'],
    ['cpuUsage', 'CPU Usage'],
    ['memoryUsage', 'Memory Usage'],
    ['voltage', 'Voltage'],
    ['powerVoltage', 'Voltage'],
    ['supplyVoltage', 'Voltage'],
    ['licenseOnusLimit', 'License ONUs Limit'],
    ['licenseTime', 'License Time'],
  ];
  for (const [i18nKey, label] of i18nMap) {
    const re = new RegExp(
      `data-i18N-text=["']?${i18nKey}["']?[\\s\\S]{0,180}?<\\/td>\\s*<td[^>]*>([\\s\\S]*?)<\\/td>`,
      'i',
    );
    const m = html.match(re);
    if (m?.[1]) {
      const val = h.stripTags(m[1]);
      if (val) {
        addDetail(label, val);
        if (i18nKey === 'softwareVersion' && !seen.has('firmware version')) {
          addDetail('Firmware Version', val);
        }
        if (i18nKey === 'macAddress') macAddress = h.normalizeMac(val).toUpperCase();
        if (i18nKey === 'runningTime') uptime = val;
        if (i18nKey === 'cpuUsage') {
          const cm = val.match(/(\d{1,3}(?:\.\d+)?)/);
          if (cm) cpu = Math.min(100, Math.round(Number(cm[1])));
        }
        if (i18nKey === 'memoryUsage') {
          const mm = val.match(/(\d{1,3}(?:\.\d+)?)/);
          if (mm) mem = Math.min(100, Math.round(Number(mm[1])));
        }
      }
    }
  }

  // Fallback table / EPON text rows
  for (const tbl of h.extractHtmlTables(html)) {
    for (const r of tbl.rows) {
      if (r.length < 2) continue;
      const k = r[0].replace(/[:：]\s*$/, '').trim();
      const v = r[1].trim();
      if (!k || !v || k.length > 48) continue;
      const kl = k.toLowerCase();
      if (kl.includes('mac') && !macAddress) {
        const m = v.match(/([0-9a-f]{2}(?::|-)[0-9a-f]{2}(?::|-)[0-9a-f]{2}(?::|-)[0-9a-f]{2}(?::|-)[0-9a-f]{2}(?::|-)[0-9a-f]{2})/i);
        if (m) macAddress = h.normalizeMac(m[1]).toUpperCase();
      }
      if (cpu === null && /cpu/i.test(kl)) {
        const cm = v.match(/(\d{1,3}(?:\.\d+)?)/);
        if (cm) cpu = Math.min(100, Math.round(Number(cm[1])));
      }
      if (mem === null && /mem|ram/i.test(kl)) {
        const mm = v.match(/(\d{1,3}(?:\.\d+)?)/);
        if (mm) mem = Math.min(100, Math.round(Number(mm[1])));
      }
      if (!uptime && /running\s*time|uptime/i.test(kl)) uptime = v;
      addDetail(k, v);
    }
  }

  if (mode.toUpperCase().includes('GPON') && !seen.has('device model')) {
    addDetail('Device Model', `VSOL ${mode}`);
  }

  const ponOpts = [...html.matchAll(/<option[^>]*>\s*(?:EPON|GPON|PON)\s*0?\/?(\d+)\s*<\/option>/gi)]
    .map((m) => Number(m[1]))
    .filter((n) => n >= 1 && n <= 32);
  const ponSpans = html.match(/>PON\d+<\/span>/gi)?.length || html.match(/pon-port\.png/gi)?.length || 0;
  const ponPortCount = ponOpts.length > 0 ? Math.max(...ponOpts) : ponSpans > 0 ? ponSpans : undefined;

  return {
    details,
    cpu,
    mem,
    uptime,
    macAddress: macAddress || undefined,
    sysName: sysName || undefined,
    ponPortCount,
    sessionKey: sessionKeyM?.[1],
  };
}

export function parseVsolOnuCountSummary(html: string): { online: number; total: number } | null {
  // VsolOnuCountFetcher: "Online 12 ONUs / Total 16 ONUs" or similar
  const m = html.match(/Online\s+(\d+)\s+ONUs?\s*\/\s*Total\s+(\d+)\s+ONUs?/i) ||
    html.match(/Online\s*[:=]\s*(\d+)[\s,/|]+Total\s*[:=]\s*(\d+)/i);
  if (m) {
    return { online: Number(m[1]), total: Number(m[2]) };
  }
  return null;
}

export function parseVsolAuthTableHtml(
  html: string,
  ponPortNum: number,
  isGponR: boolean,
  h: Pick<BrandHelpers, 'stripTags' | 'normalizeMac'>,
): OnuItem[] {
  const onus: OnuItem[] = [];
  const prefix = isGponR ? `GPON0/${ponPortNum}` : `PON0/${ponPortNum}`;
  const tables = html.match(/<table[\s\S]*?<\/table>/gi) || [];

  for (const tbl of tables) {
    const trs = tbl.match(/<tr[\s\S]*?<\/tr>/gi) || [];
    const firstTr = trs[0];
    if (trs.length < 2 || !firstTr) continue;
    const hdrCells = (firstTr.match(/<t[hd][^>]*>([\s\S]*?)<\/t[hd]>/gi) || []).map((c) =>
      h.stripTags(c).toLowerCase(),
    );
    const hdrText = hdrCells.join(' ');
    if (!/onu|ont|mac|sn|serial|status|state/.test(hdrText) && !/(?:epon|gpon|pon)\s*\d+\/\d+/i.test(tbl)) {
      continue;
    }

    const colOf = (re: RegExp) => hdrCells.findIndex((c) => re.test(c));
    const idxId = colOf(/onu\s*id|ont\s*id|^port$|^id$/);
    const idxName = colOf(/onu\s*name|ont\s*name|\bname\b|desc|alias/);
    const idxMac = colOf(/mac/);
    const idxSn = colOf(/^sn$|serial|loid|ont\s*sn/);
    const idxStatus = colOf(/status|state|auth|link/);
    const idxDist = colOf(/dist|length|range|meter|ranging/);
    const idxOltRx = colOf(/olt\s*rx|oltrx|olt\s*recv/);
    const idxRx = hdrCells.findIndex(
      (c) => !/olt\s*rx|oltrx|\btx\b|transmit|send/.test(c) && /\brx\b|receive|recv|optical\s*(?:rx|power)|power\s*\(\s*dbm\s*\)/.test(c),
    );
    const idxTx = hdrCells.findIndex(
      (c) => !/\brx\b|receive|recv/.test(c) && /\btx\b|transmit|send/.test(c),
    );
    const idxTemp = colOf(/temp|temperature/);
    const idxVolt = colOf(/volt|voltage|vcc/);
    const idxBias = colOf(/bias|ibias|current/);
    const idxUp = colOf(/up\s*time|online\s*time|alive\s*time|run\s*time/);
    const idxDown = colOf(/down\s*time|last\s*down|offline\s*time/);
    const idxReason = colOf(/reason|cause|dereg|disconnect|down\s*type|last\s*err/);
    const idxRxBw = colOf(/rx.*(bw|band|rate|speed|traffic|kbps|mbps)|down.*(rate|bw|speed)/);
    const idxTxBw = colOf(/tx.*(bw|band|rate|speed|traffic|kbps|mbps)|up.*(rate|bw|speed)/);
    const distHdr = idxDist >= 0 ? hdrCells[idxDist] : '';

    for (let r = 1; r < trs.length; r++) {
      const tr = trs[r];
      if (!tr) continue;
      const rawTds = tr.match(/<td[^>]*>([\s\S]*?)<\/td>/gi) || [];
      if (rawTds.length < 2) continue;
      const cells = rawTds.map((c) => h.stripTags(c));
      const rowJoin = cells.join(' ');
      if (!rowJoin.trim()) continue;

      const macMatch = rowJoin.match(/\b([0-9a-f]{2}(?::|-)[0-9a-f]{2}(?::|-)[0-9a-f]{2}(?::|-)[0-9a-f]{2}(?::|-)[0-9a-f]{2}(?::|-)[0-9a-f]{2})\b/i);
      const snMatch = rowJoin.match(/\b([A-Z]{4}[0-9A-Fa-f]{8}|[0-9A-Fa-f]{16})\b/);
      const idRaw = (idxId >= 0 ? cells[idxId] : '') || cells.find((c) => /(?:epon|gpon|pon)?\s*\d+\/\d+:\d+/i.test(c)) || `${prefix}:${r}`;
      const idParts = splitPonId(idRaw, ponPortNum, idRaw.match(/:(\d+)$/)?.[1] || (/^\d+$/.test(idRaw) ? idRaw : undefined));

      if (!macMatch && !snMatch && !/:\d+$/.test(idParts.id)) continue;

      // VsolGponROnuCountFetcher detects green color font (#008040 / green / 008000) in the row
      const hasGreenHtml = /#008040|#008000|color\s*[:=]\s*["']?green/i.test(tr);
      const statusCell = (idxStatus >= 0 ? cells[idxStatus] : rowJoin).toLowerCase();
      const isOnline =
        (hasGreenHtml ||
          /\b(online|up|working|auth|registered|normal|active)\b/.test(statusCell)) &&
        !/\b(offline|down|dereg|los|poweroff|inactive)\b/.test(statusCell);

      const mac = idxMac >= 0 && /[0-9a-f]{2}[:-]/i.test(cells[idxMac])
        ? h.normalizeMac(cells[idxMac]).toUpperCase()
        : macMatch
          ? h.normalizeMac(macMatch[1]).toUpperCase()
          : 'N/A';
      const sn = idxSn >= 0 && cells[idxSn] && cells[idxSn] !== '-'
        ? cells[idxSn]
        : snMatch
          ? snMatch[1]
          : 'N/A';
      const rawDistVal = idxDist >= 0 ? cells[idxDist] : cells.find((c) => /^\d+(?:\.\d+)?\s*(?:m|km)$/i.test(c));
      const dist = extractDistVal(rawDistVal, distHdr);
      const rxRawCell = idxRx >= 0 ? cells[idxRx] : cells.find((c) => /-\d{1,2}\.\d+\s*d?bm/i.test(c) || /^-\d{1,2}\.\d+$/.test(c));
      const rx = extractOpticalDbm(rxRawCell);
      const txRawCell = idxTx >= 0 ? cells[idxTx] : cells.find((c) => c !== rxRawCell && /^[+-]?\d{1,2}\.\d+\s*dBm\b/i.test(c) && parseFloat(c) > -5 && parseFloat(c) < 12);
      const tx = extractOpticalDbm(txRawCell);
      const oltRx = idxOltRx >= 0 ? extractOpticalDbm(cells[idxOltRx]) : 'N/A';
      const temperature = idxTemp >= 0 ? cleanVal(cells[idxTemp], ' °C') : 'N/A';
      const voltage = idxVolt >= 0 ? cleanVal(cells[idxVolt], ' V') : 'N/A';
      const biasCurrent = idxBias >= 0 ? cleanVal(cells[idxBias], ' mA') : 'N/A';
      const name = (idxName >= 0 ? cells[idxName] : '') || (mac !== 'N/A' ? mac : sn !== 'N/A' ? sn : idParts.id);
      const upCandidate =
        idxUp >= 0
          ? cells[idxUp]
          : cells.find(
              (c) =>
                !isInvalidDurationStr(c) &&
                /^(?:\d+\s*d(?:ay)?s?\s+\d{1,2}\s*h|\d{1,3}:\d{2}:\d{2})$/i.test(c.trim()) &&
                !/^20\d{2}/.test(c.trim()),
            );
      const uptime = !isInvalidDurationStr(upCandidate) ? cleanVal(upCandidate) : 'N/A';
      const downCandidate = idxDown >= 0 ? cells[idxDown] : undefined;
      const downtime = !isInvalidDurationStr(downCandidate) ? cleanVal(downCandidate) : 'N/A';
      const rawReason = idxReason >= 0 ? cleanVal(cells[idxReason]) : 'N/A';
      const reasonFallback = !isOnline && /\b(los|poweroff|dereg|dying[-_ ]?gasp|wire[-_ ]?down)\b/i.test(statusCell)
        ? statusCell.match(/\b(los|poweroff|dereg\w*|dying[-_ ]?gasp|wire[-_ ]?down)\b/i)?.[1] || 'N/A'
        : 'N/A';
      const disconnectReason = rawReason !== 'N/A' ? rawReason : reasonFallback;
      const rxBandwidth = idxRxBw >= 0 ? cleanVal(cells[idxRxBw]) : 'N/A';
      const txBandwidth = idxTxBw >= 0 ? cleanVal(cells[idxTxBw]) : 'N/A';

      onus.push({
        k: `${ponPortNum}.${idParts.onuId !== 'N/A' ? idParts.onuId : onus.length + 1}`,
        id: idParts.id,
        ponPort: idParts.ponPort !== 'N/A' ? idParts.ponPort : `PON${ponPortNum}`,
        onuId: idParts.onuId,
        name: name === '-' ? idParts.id : name,
        mac,
        sn,
        status: isOnline ? 'Online' : 'Offline',
        regStatus: isOnline ? 'Registered' : 'Offline',
        distance: dist,
        rx,
        tx,
        oltRx,
        temperature,
        voltage,
        biasCurrent,
        uptime,
        downtime,
        disconnectReason,
        rxBandwidth,
        txBandwidth,
        lastSeen: downtime !== 'N/A' ? downtime : 'N/A',
      });
    }
    if (onus.length > 0) break;
  }
  return onus;
}

export function parseVsolBulkOpticalTelemetry(
  html: string,
  ponPortNum: number,
  h: Pick<BrandHelpers, 'extractHtmlTables' | 'normalizeMac'>,
): Map<string, Partial<OnuItem>> {
  const telMap = new Map<string, Partial<OnuItem>>();
  for (const tbl of h.extractHtmlTables(html)) {
    const hdrs = (tbl.headers.length > 0 ? tbl.headers : tbl.rows[0] || []).map((x) => x.toLowerCase());
    const dataRows = tbl.headers.length > 0 ? tbl.rows : tbl.rows.slice(1);
    if (!hdrs.length || !dataRows.length) continue;

    const oltRxCol = hdrs.findIndex((x) => /olt\s*rx|oltrx|olt\s*recv/.test(x));
    const rxCol = hdrs.findIndex(
      (x) =>
        !/olt\s*rx|oltrx|\btx\b|transmit|send/.test(x) &&
        (/\brx\b.*(?:power|optical|dbm|mw)?/.test(x) || /receive|recv|optical\s*power|laser|signal/.test(x)),
    );
    const txCol = hdrs.findIndex(
      (x) => !/\brx\b|receive|recv|optical\s*rx/.test(x) && /\btx\b|transmit|send|laser\s*tx/.test(x),
    );
    const distCol = hdrs.findIndex((x) => /dist|range|length|ranging|meter/.test(x));
    const tempCol = hdrs.findIndex((x) => /temp|temperature/.test(x));
    const voltCol = hdrs.findIndex((x) => /volt|voltage|vcc/.test(x));
    const biasCol = hdrs.findIndex((x) => /bias|ibias|current/.test(x));
    const upCol = hdrs.findIndex((x) => /up\s*time|online\s*time|alive\s*time|run\s*time/.test(x));
    const idCol = hdrs.findIndex((x) => /onu\s*id|ont\s*id|\bonu\b|^id$|^port$/.test(x));
    const macCol = hdrs.findIndex((x) => /mac|\bsn\b|serial/.test(x));
    const distHdr = distCol >= 0 ? hdrs[distCol] : '';

    for (const row of dataRows) {
      const rxRaw = rxCol >= 0 ? row[rxCol] : row.find((c) => /-\d{1,2}\.\d+\s*d?bm/i.test(c) || /^-\d{1,2}\.\d+$/.test(c));
      const rx = extractOpticalDbm(rxRaw);
      const txRaw = txCol >= 0 ? row[txCol] : row.find((c) => c !== rxRaw && /^[+-]?\d{1,2}(?:\.\d+)?\s*dBm\b/i.test(c));
      const tx = extractOpticalDbm(txRaw);
      const oltRx = oltRxCol >= 0 ? extractOpticalDbm(row[oltRxCol]) : 'N/A';
      const distRaw = distCol >= 0 ? row[distCol] : row.find((c) => /^\d+(?:\.\d+)?\s*(?:m|km)$/i.test(c));
      const distance = extractDistVal(distRaw, distHdr);
      const temperature = tempCol >= 0 ? cleanVal(row[tempCol], ' °C') : 'N/A';
      const voltage = voltCol >= 0 ? cleanVal(row[voltCol], ' V') : 'N/A';
      const biasCurrent = biasCol >= 0 ? cleanVal(row[biasCol], ' mA') : 'N/A';
      const upRaw = upCol >= 0 ? row[upCol] : undefined;
      const uptime = !isInvalidDurationStr(upRaw) ? cleanVal(upRaw) : 'N/A';

      if (rx === 'N/A' && tx === 'N/A' && oltRx === 'N/A' && distance === 'N/A' && temperature === 'N/A') continue;

      const patch: Partial<OnuItem> = {};
      if (rx !== 'N/A') patch.rx = rx;
      if (tx !== 'N/A') patch.tx = tx;
      if (oltRx !== 'N/A') patch.oltRx = oltRx;
      if (distance !== 'N/A') patch.distance = distance;
      if (temperature !== 'N/A') patch.temperature = temperature;
      if (voltage !== 'N/A') patch.voltage = voltage;
      if (biasCurrent !== 'N/A') patch.biasCurrent = biasCurrent;
      if (uptime !== 'N/A') patch.uptime = uptime;

      const rowStr = row.join(' ');
      const macM = rowStr.match(/\b([0-9a-f]{2}(?::|-)[0-9a-f]{2}(?::|-)[0-9a-f]{2}(?::|-)[0-9a-f]{2}(?::|-)[0-9a-f]{2}(?::|-)[0-9a-f]{2})\b/i);
      const addKey = (k: string) => {
        const cleanK = k.trim().toLowerCase();
        if (!cleanK) return;
        const prev = telMap.get(cleanK) || {};
        telMap.set(cleanK, { ...prev, ...patch });
      };
      if (macM) {
        const nm = h.normalizeMac(macM[1]).toLowerCase();
        addKey(nm);
        addKey(nm.replace(/[^a-f0-9]/g, ''));
      }
      if (macCol >= 0 && row[macCol] && row[macCol] !== '-') {
        const rawMacOrSn = row[macCol].trim().toLowerCase();
        addKey(rawMacOrSn);
        if (/[0-9a-f]{2}[:-]/i.test(rawMacOrSn)) {
          addKey(rawMacOrSn.replace(/[^a-f0-9]/g, ''));
        }
      }
      const idRaw = idCol >= 0 ? row[idCol] : row[0];
      if (idRaw) {
        const normId = idRaw.trim().toLowerCase();
        addKey(normId);
        addKey(normId.replace(/^(?:epon|gpon|pon)\s*/i, ''));
        const mPortOnu = normId.match(/(\d+)\s*[:/.]\s*(\d+)$/);
        if (mPortOnu) {
          const pNo = mPortOnu[1];
          const oNo = mPortOnu[2];
          addKey(`0/${pNo}:${oNo}`);
          addKey(`pon0/${pNo}:${oNo}`);
          addKey(`epon0/${pNo}:${oNo}`);
          addKey(`gpon0/${pNo}:${oNo}`);
          addKey(`${pNo}.${oNo}`);
        } else {
          const numOnu = normId.match(/(\d+)$/)?.[1];
          if (numOnu) {
            addKey(`0/${ponPortNum}:${numOnu}`);
            addKey(`pon0/${ponPortNum}:${numOnu}`);
            addKey(`epon0/${ponPortNum}:${numOnu}`);
            addKey(`gpon0/${ponPortNum}:${numOnu}`);
            addKey(`${ponPortNum}.${numOnu}`);
          }
        }
      }
    }
  }
  return telMap;
}

export function parseVsolBulkOpticalHtml(
  html: string,
  ponPortNum: number,
  h: Pick<BrandHelpers, 'extractHtmlTables' | 'normalizeMac'>,
): Map<string, string> {
  const rxMap = new Map<string, string>();
  const telMap = parseVsolBulkOpticalTelemetry(html, ponPortNum, h);
  for (const [k, v] of telMap.entries()) {
    if (v.rx && v.rx !== 'N/A') rxMap.set(k, v.rx);
  }
  return rxMap;
}

/* ============================================================================
 * 2. HSGQ / AVEIS Parsers & Helpers
 * ========================================================================== */

export function parseHsgqOverviewData(
  sysJson: any,
  cpuJson: any,
  timeJson: any,
  hostJson: any,
  ponJson: any,
  h: Pick<BrandHelpers, 'normalizeMac'>,
): {
  details: [string, string][];
  cpu: number | null;
  mem: number | null;
  uptime: string | null;
  macAddress?: string;
  ponPortCount?: number;
  onuSummary?: { online: number; offline: number; total: number };
} {
  const details: [string, string][] = [];
  const d = sysJson?.data || sysJson || {};
  const c = cpuJson?.data || cpuJson || {};
  const t = timeJson?.data || timeJson || {};
  const hn = hostJson?.data || hostJson || {};

  const macAddress = d.macaddr ? h.normalizeMac(d.macaddr).toUpperCase() : '';
  const ponPortCount = Number(d.ponports) > 0 ? Number(d.ponports) : undefined;
  const cpuRaw = c.cpu_usage ?? d.cpu_usage;
  const memRaw = c.memory_usage ?? c.mem_usage ?? d.memory_usage ?? d.mem_usage;
  const cpu = cpuRaw !== undefined ? Math.min(100, Math.round(Number(cpuRaw))) : null;
  const mem = memRaw !== undefined ? Math.min(100, Math.round(Number(memRaw))) : null;
  const uptime = t.uptime !== undefined ? String(t.uptime) : d.uptime !== undefined ? String(d.uptime) : null;
  const temp = c.right_temp !== undefined ? `${(Number(c.right_temp) / 1000).toFixed(1)} °C` : null;

  const sysName = hn.hostname || hn.system_name || d.sys_name || '';
  const volt = d.voltage ?? c.voltage ?? d.power_voltage ?? c.power_voltage;
  if (sysName) details.push(['System Name', String(sysName)]);
  if (d.product_name) details.push(['Device Model', String(d.product_name)]);
  if (Number.isFinite(cpu as number)) details.push(['CPU Usage', `${cpu}%`]);
  if (volt !== undefined && volt !== '') details.push(['Voltage', /v$/i.test(String(volt)) ? String(volt) : `${volt} V`]);
  if (d.hw_version) details.push(['Hardware Version', String(d.hw_version)]);
  if (d.sw_version) details.push(['Software Version', String(d.sw_version)]);
  if (d.fw_version || d.sw_version) details.push(['Firmware Version', String(d.fw_version || d.sw_version)]);
  if (macAddress) details.push(['MAC Address', macAddress]);
  if (d.ponports !== undefined) details.push(['PON Ports', String(d.ponports)]);
  if (d.geports !== undefined) details.push(['GE Ports', String(d.geports)]);
  if (d.xgeports !== undefined) details.push(['XGE Ports', String(d.xgeports)]);
  if (temp) details.push(['Temperature', temp]);
  if (t.time_now) details.push(['System Time', String(t.time_now)]);

  let onuSummary: { online: number; offline: number; total: number } | undefined;
  const ponArr = Array.isArray(ponJson?.data) ? ponJson.data : [];
  if (ponArr.length > 0) {
    let online = 0;
    let offline = 0;
    for (const p of ponArr) {
      online += Number(p.online || 0);
      offline += Number(p.offline || 0);
    }
    onuSummary = { online, offline, total: online + offline };
  }

  return {
    details,
    cpu: Number.isFinite(cpu as number) ? cpu : null,
    mem: Number.isFinite(mem as number) ? mem : null,
    uptime,
    macAddress: macAddress || undefined,
    ponPortCount,
    onuSummary,
  };
}

/* ============================================================================
 * 3. C-Data / ECOM / LightX Parsers (FD13 / GPON, FD12, FD11)
 * ========================================================================== */

export function parseCdataSysDevInfo(
  devJson: any,
  briefJson: any,
  h: Pick<BrandHelpers, 'normalizeMac'>,
): {
  details: [string, string][];
  cpu: number | null;
  mem: number | null;
  uptime: string | null;
  macAddress?: string;
  onuSummary?: { online: number; offline: number; total: number };
} {
  const d = devJson?.data || devJson || {};
  const b = briefJson?.data || briefJson || {};
  const details: [string, string][] = [];
  const macAddress = d.MacAddr || d.mac ? h.normalizeMac(d.MacAddr || d.mac).toUpperCase() : '';
  const uptimeSec = d.Uptime !== undefined ? Math.floor(Number(d.Uptime) / 1000) : null;
  const cpuRaw = d.CPU ?? d.CpuUsage ?? d.cpu;
  const memRaw = d.Memory ?? d.MemUsage ?? d.memory;

  const volt = d.Voltage ?? d.voltage ?? d.PowerVoltage;
  if (d.SysName || d.DeviceName) details.push(['System Name', String(d.SysName || d.DeviceName)]);
  if (d.DeviceModel || d.ProductName) details.push(['Device Model', String(d.DeviceModel || d.ProductName)]);
  if (d.SerialNum || d.SN) details.push(['Serial Number', String(d.SerialNum || d.SN)]);
  if (cpuRaw !== undefined) details.push(['CPU Usage', `${Math.min(100, Math.round(Number(cpuRaw)))}%`]);
  if (volt !== undefined && volt !== '') details.push(['Voltage', /v$/i.test(String(volt)) ? String(volt) : `${volt} V`]);
  if (d.HardwareVer || d.HwVersion) details.push(['Hardware Version', String(d.HardwareVer || d.HwVersion)]);
  if (d.SoftwareVer || d.SwVersion) details.push(['Software Version', String(d.SoftwareVer || d.SwVersion)]);
  if (d.FirmwareVer || d.FwVersion || d.SoftwareVer || d.SwVersion) details.push(['Firmware Version', String(d.FirmwareVer || d.FwVersion || d.SoftwareVer || d.SwVersion)]);
  if (macAddress) details.push(['MAC Address', macAddress]);
  if (d.Temperature !== undefined) details.push(['Temperature', `${d.Temperature} °C`]);

  let onuSummary: { online: number; offline: number; total: number } | undefined;
  if (b.Total !== undefined || b.Online !== undefined) {
    const total = Number(b.Total || 0);
    const online = Number(b.Online || 0);
    onuSummary = { online, offline: Math.max(0, total - online), total };
  }

  return {
    details,
    cpu: cpuRaw !== undefined ? Math.min(100, Math.round(Number(cpuRaw))) : null,
    mem: memRaw !== undefined ? Math.min(100, Math.round(Number(memRaw))) : null,
    uptime: formatSecondsDuration(uptimeSec),
    macAddress: macAddress || undefined,
    onuSummary,
  };
}

export function parseCdataFd12GponCards(html: string): number[] {
  const cards = [...html.matchAll(/<a[^>]+id=["']1\.0\.(\d+)["'][^>]*>/gi)]
    .map((m) => Number(m[1]))
    .filter((n) => n >= 1 && n <= 32);
  if (cards.length > 0) return [...new Set(cards)];
  const ponOpt = [...html.matchAll(/1\.0\.(\d+)/g)].map((m) => Number(m[1])).filter((n) => n >= 1 && n <= 16);
  return ponOpt.length > 0 ? [...new Set(ponOpt)] : [1, 2, 3, 4, 5, 6, 7, 8];
}

export function parseCdataFd11Onus(
  html: string,
  h: Pick<BrandHelpers, 'stripTags' | 'normalizeMac'>,
): OnuItem[] {
  const onus: OnuItem[] = [];
  const rows = html.match(/<tr[\s\S]*?<\/tr>/gi) || [];
  for (const tr of rows) {
    const macM = tr.match(/\b([0-9a-f]{2}(?::|-)[0-9a-f]{2}(?::|-)[0-9a-f]{2}(?::|-)[0-9a-f]{2}(?::|-)[0-9a-f]{2}(?::|-)[0-9a-f]{2})\b/i);
    if (!macM) continue;
    const tds = (tr.match(/<td[^>]*>([\s\S]*?)<\/td>/gi) || []).map((c) => h.stripTags(c));
    // CDataFD11 uses li2-img2.png for online and li2-img1.png for offline
    const isOnline = tr.includes('li2-img2.png') || (/\b(online|up|working|auth)\b/i.test(tds.join(' ')) && !tr.includes('li2-img1.png'));
    const idRaw = tds.find((c) => /(?:epon|pon)?\s*\d+\/\d+:\d+/i.test(c)) || `EPON0/1:${onus.length + 1}`;
    const idParts = splitPonId(idRaw);
    const mac = h.normalizeMac(macM[1]).toUpperCase();
    const rxCell = tds.find((c) => /^-\d{1,2}\.\d+(?:\s*dBm)?$/i.test(c));
    const distCell = tds.find((c) => /^\d+\s*m$/i.test(c));
    const nameCell = tds.find((c) => c && c !== idRaw && c !== rxCell && c !== distCell && !c.includes(':') && !/^(online|offline|\d+)$/i.test(c));
    onus.push({
      k: `${onus.length + 1}`,
      id: idParts.id,
      ponPort: idParts.ponPort,
      onuId: idParts.onuId,
      name: nameCell || mac,
      mac,
      sn: 'N/A',
      status: isOnline ? 'Online' : 'Offline',
      regStatus: isOnline ? 'Registered' : 'Offline',
      distance: cleanVal(distCell, ' m'),
      rx: cleanVal(rxCell, ' dBm'),
      uptime: 'N/A',
      downtime: 'N/A',
      disconnectReason: isOnline ? 'N/A' : 'Offline',
      rxBandwidth: 'N/A',
      txBandwidth: 'N/A',
      lastSeen: 'N/A',
    });
  }
  return onus;
}

/* ============================================================================
 * 4. BDCOM & Corelink Parsers
 * ========================================================================== */

export function parseBdcomOnuIntfState(
  html: string,
  h: Pick<BrandHelpers, 'normalizeMac' | 'extractOnusFromHtmlOrJson'>,
): { onus: OnuItem[]; summary?: { online: number; offline: number; total: number } } {
  // BdcomOnuCountFetcher: allONUAct / allONUInact JS arrays
  const actMatch = html.match(/allONUAct\s*=\s*(?:new\s+Array\s*\(|\[)([\s\S]*?)(?:\)|\])/i);
  const inactMatch = html.match(/allONUInact\s*=\s*(?:new\s+Array\s*\(|\[)([\s\S]*?)(?:\)|\])/i);
  let actCount = 0;
  let inactCount = 0;
  const countItems = (raw: string) =>
    raw
      .split(',')
      .map((s) => s.replace(/['"\s]/g, ''))
      .filter(Boolean).length;
  if (actMatch?.[1]) actCount = countItems(actMatch[1]);
  if (inactMatch?.[1]) inactCount = countItems(inactMatch[1]);

  const onus = h.extractOnusFromHtmlOrJson(html);
  // Also parse Bdcom intfproto / intfname arrays if extractOnusFromHtmlOrJson didn't catch them
  if (onus.length === 0) {
    const namesM = html.match(/var\s+(?:E?intfname|onuname)\s*=\s*(?:new\s+Array\s*\(|\[)([\s\S]*?)(?:\)|\])/i);
    const statesM = html.match(/var\s+(?:E?intfproto|onustate|intfstate)\s*=\s*(?:new\s+Array\s*\(|\[)([\s\S]*?)(?:\)|\])/i);
    if (namesM?.[1]) {
      const names = namesM[1].split(',').map((s) => s.replace(/['"\s]/g, '')).filter(Boolean);
      const states = statesM?.[1] ? statesM[1].split(',').map((s) => s.replace(/['"\s]/g, '')) : [];
      names.forEach((rawName, idx) => {
        if (!/:\d+/.test(rawName)) return;
        const stStr = (states[idx] || '').toLowerCase();
        const isOnline = /up|online|1|active/.test(stStr) && !/down|offline|0/.test(stStr);
        const idParts = splitPonId(rawName);
        onus.push({
          k: String(idx + 1),
          id: idParts.id,
          ponPort: idParts.ponPort,
          onuId: idParts.onuId,
          name: idParts.id,
          mac: 'N/A',
          sn: 'N/A',
          status: isOnline ? 'Online' : 'Offline',
          regStatus: isOnline ? 'Registered' : 'Offline',
          distance: 'N/A',
          rx: 'N/A',
          uptime: 'N/A',
          downtime: 'N/A',
          disconnectReason: isOnline ? 'N/A' : 'Offline',
          rxBandwidth: 'N/A',
          txBandwidth: 'N/A',
          lastSeen: 'N/A',
        });
      });
    }
  }

  const summary =
    actMatch || inactMatch
      ? { online: actCount, offline: inactCount, total: actCount + inactCount }
      : undefined;
  return { onus, summary };
}

export function parseCorelinkSysInfoXml(
  xml: string,
  h: Pick<BrandHelpers, 'normalizeMac'>,
): {
  details: [string, string][];
  cpu: number | null;
  mem: number | null;
  uptime: string | null;
  macAddress?: string;
} {
  const details: [string, string][] = [];
  const getTag = (tag: string) => xml.match(new RegExp(`<${tag}[^>]*>([^<]*)<\\/${tag}>`, 'i'))?.[1]?.trim() ||
    xml.match(new RegExp(`${tag}\\s*=\\s*["']([^"']*)["']`, 'i'))?.[1]?.trim() || '';

  const macRaw = getTag('sys_mac') || getTag('mac');
  const macAddress = macRaw ? h.normalizeMac(macRaw).toUpperCase() : '';
  const name = getTag('sys_name') || getTag('hostname');
  const model = getTag('sys_model') || getTag('model') || getTag('dev_type');
  const sw = getTag('sys_sw_ver') || getTag('sw_ver') || getTag('soft_ver');
  const fw = getTag('sys_fw_ver') || getTag('fw_ver') || sw;
  const hw = getTag('sys_hw_ver') || getTag('hw_ver');
  const cpuStr = getTag('sys_cpu') || getTag('cpu');
  const memStr = getTag('sys_mem') || getTag('mem');
  const volt = getTag('sys_volt') || getTag('voltage');
  const uptime = getTag('sys_uptime') || getTag('uptime') || null;

  const cpu = cpuStr ? Math.min(100, Math.round(Number(cpuStr.replace(/[^\d.]/g, '')))) : null;
  const mem = memStr ? Math.min(100, Math.round(Number(memStr.replace(/[^\d.]/g, '')))) : null;

  if (name) details.push(['System Name', name]);
  if (model) details.push(['Device Model', model]);
  if (cpu !== null && Number.isFinite(cpu)) details.push(['CPU Usage', `${cpu}%`]);
  if (volt) details.push(['Voltage', /v$/i.test(volt) ? volt : `${volt} V`]);
  if (hw) details.push(['Hardware Version', hw]);
  if (sw) details.push(['Software Version', sw]);
  if (fw) details.push(['Firmware Version', fw]);
  if (macAddress) details.push(['MAC Address', macAddress]);

  return {
    details,
    cpu: cpu !== null && Number.isFinite(cpu) ? cpu : null,
    mem: mem !== null && Number.isFinite(mem) ? mem : null,
    uptime,
    macAddress: macAddress || undefined,
  };
}

export function parseCorelinkOldSysInfoAsp(
  html: string,
  ponOverviewHtml: string,
  h: Pick<BrandHelpers, 'normalizeMac' | 'extractMacFromText'>,
): {
  details: [string, string][];
  macAddress?: string;
  onuSummary?: { online: number; offline: number; total: number };
} {
  const details: [string, string][] = [];
  const sysInfoM = html.match(/sysInfo\s*=\s*(?:new\s+Array\s*\(|\[)([\s\S]*?)(?:\)|\])/i);
  let macAddress = '';
  if (sysInfoM?.[1]) {
    const parts = sysInfoM[1].split(',').map((s) => s.replace(/^['"\s]+|['"\s]+$/g, ''));
    if (parts[0]) details.push(['System Name', parts[0]]);
    if (parts[1]) details.push(['Device Model', parts[1]]);
    if (parts[2]) details.push(['Hardware Version', parts[2]]);
    if (parts[3]) details.push(['Firmware Version', parts[3]]);
    const macCandidate = parts.find((p) => /([0-9a-f]{2}[:-]){5}[0-9a-f]{2}/i.test(p));
    if (macCandidate) {
      macAddress = h.normalizeMac(macCandidate).toUpperCase();
      details.push(['MAC Address', macAddress]);
    }
  }
  if (!macAddress) macAddress = h.extractMacFromText(html);

  let onuSummary: { online: number; offline: number; total: number } | undefined;
  const ponM = ponOverviewHtml.match(/onuOverview\s*=\s*(?:new\s+Array\s*\(|\[)([\s\S]*?)(?:\)|\])/i);
  if (ponM?.[1]) {
    const nums = ponM[1].match(/\d+/g)?.map(Number) || [];
    if (nums.length >= 2) {
      const total = nums.reduce((a, b, idx) => (idx % 3 === 0 ? a + b : a), 0);
      const online = nums.reduce((a, b, idx) => (idx % 3 === 1 ? a + b : a), 0);
      if (total > 0) onuSummary = { online, offline: Math.max(0, total - online), total };
    }
  }

  return { details, macAddress: macAddress || undefined, onuSummary };
}

/* ============================================================================
 * 5. Brand-Specific Live Fetchers (ONU List, Bulk RX, PON, Uplink, MAC, Actions)
 * ========================================================================== */

function looksLikeExpiredLoginBody(status: number, body: string): boolean {
  if (status === 401 || status === 403) return true;
  const lower = (body || '').toLowerCase();
  if (lower.includes('type="password"') || lower.includes("type='password'") || lower.includes('type=password')) return true;
  if (lower.includes('login') && lower.includes('password') && lower.includes('<form')) return true;
  if (lower.includes('/action/login.html') && lower.length < 15000) return true;
  return false;
}

function assertAuthenticatedResponse(res: (HttpResponseData & { finalPath?: string }) | null, endpoint: string, expectJson = false, diag?: OltDiagnostics): void {
  if (!res) return;
  if (looksLikeExpiredLoginBody(res.status, res.body)) {
    if (diag) diag.onuDataResponse = `Invalid Session / HTTP ${res.status} (${endpoint})`;
    throw new Error(`Invalid Session: OLT returned login challenge on ${endpoint} (HTTP ${res.status})`);
  }
  if (expectJson && res.status >= 200 && res.status < 300) {
    const t = res.body.trim();
    if (t.startsWith('<')) {
      if (diag) diag.onuDataResponse = `HTML Response Unexpected (${endpoint})`;
      throw new Error(`HTML Response Unexpected: ${endpoint} returned HTML instead of JSON`);
    }
  }
}

function hasMeaningfulVal(v: unknown): boolean {
  if (v === undefined || v === null) return false;
  const s = String(v).trim();
  return Boolean(s && s !== 'N/A' && s !== '-' && s !== '--');
}

function candidateKeysForOnu(o: Partial<OnuItem>): string[] {
  const keys: string[] = [];
  if (hasMeaningfulVal(o.mac)) {
    const m = String(o.mac).trim().toLowerCase();
    keys.push(m);
    const hex = m.replace(/[^a-f0-9]/g, '');
    if (hex.length === 12) keys.push(hex);
  }
  if (hasMeaningfulVal(o.sn)) keys.push(String(o.sn).trim().toLowerCase());
  if (hasMeaningfulVal(o.id)) {
    const idLow = String(o.id).trim().toLowerCase();
    keys.push(idLow);
    keys.push(idLow.replace(/^(?:epon|gpon|pon)\s*/i, ''));
    const pm = idLow.match(/(\d+)\s*[:/.]\s*(\d+)$/);
    if (pm) {
      keys.push(`0/${pm[1]}:${pm[2]}`);
      keys.push(`${pm[1]}.${pm[2]}`);
    }
  }
  if (hasMeaningfulVal(o.ponPort) && hasMeaningfulVal(o.onuId)) {
    const pNo = String(o.ponPort).match(/(\d+)$/)?.[1];
    const oNo = String(o.onuId).match(/(\d+)$/)?.[1];
    if (pNo && oNo) {
      keys.push(`0/${pNo}:${oNo}`);
      keys.push(`${pNo}.${oNo}`);
    }
  }
  if (hasMeaningfulVal(o.k)) keys.push(String(o.k).trim().toLowerCase());
  return keys;
}

function applyBulkTelemetryPatch(onus: OnuItem[], telMap: Map<string, Partial<OnuItem>>): void {
  if (!onus.length || !telMap.size) return;
  for (const o of onus) {
    let patch: Partial<OnuItem> | undefined;
    for (const key of candidateKeysForOnu(o)) {
      const hit = telMap.get(key);
      if (hit) {
        patch = hit;
        break;
      }
    }
    if (!patch) continue;
    if (!hasMeaningfulVal(o.rx) && hasMeaningfulVal(patch.rx)) o.rx = patch.rx;
    if (!hasMeaningfulVal(o.tx) && hasMeaningfulVal(patch.tx)) o.tx = patch.tx;
    if (!hasMeaningfulVal(o.oltRx) && hasMeaningfulVal(patch.oltRx)) o.oltRx = patch.oltRx;
    if (!hasMeaningfulVal(o.distance) && hasMeaningfulVal(patch.distance)) o.distance = patch.distance!;
    if (!hasMeaningfulVal(o.temperature) && hasMeaningfulVal(patch.temperature)) o.temperature = patch.temperature;
    if (!hasMeaningfulVal(o.voltage) && hasMeaningfulVal(patch.voltage)) o.voltage = patch.voltage;
    if (!hasMeaningfulVal(o.biasCurrent) && hasMeaningfulVal(patch.biasCurrent)) o.biasCurrent = patch.biasCurrent;
    if ((!hasMeaningfulVal(o.uptime) || isInvalidDurationStr(o.uptime)) && hasMeaningfulVal(patch.uptime) && !isInvalidDurationStr(patch.uptime)) {
      o.uptime = patch.uptime;
    }
  }
}

function mergeOnuTelemetry(primary: OnuItem[], secondary: OnuItem[]): void {
  if (!primary.length || !secondary.length) return;
  const index = new Map<string, OnuItem>();
  for (const s of secondary) {
    for (const key of candidateKeysForOnu(s)) {
      if (!index.has(key)) index.set(key, s);
    }
  }
  for (const p of primary) {
    let match: OnuItem | undefined;
    for (const key of candidateKeysForOnu(p)) {
      const hit = index.get(key);
      if (hit) {
        match = hit;
        break;
      }
    }
    if (!match) continue;
    if (!hasMeaningfulVal(p.name) || p.name === p.mac || p.name === p.id) {
      if (hasMeaningfulVal(match.name) && match.name !== match.mac && match.name !== match.id) {
        p.name = match.name;
      }
    }
    if (!hasMeaningfulVal(p.mac) && hasMeaningfulVal(match.mac)) p.mac = match.mac;
    if (!hasMeaningfulVal(p.sn) && hasMeaningfulVal(match.sn)) p.sn = match.sn;
    if (!hasMeaningfulVal(p.rx) && hasMeaningfulVal(match.rx)) p.rx = match.rx;
    if (!hasMeaningfulVal(p.tx) && hasMeaningfulVal(match.tx)) p.tx = match.tx;
    if (!hasMeaningfulVal(p.oltRx) && hasMeaningfulVal(match.oltRx)) p.oltRx = match.oltRx;
    if (!hasMeaningfulVal(p.distance) && hasMeaningfulVal(match.distance)) p.distance = match.distance;
    if (!hasMeaningfulVal(p.temperature) && hasMeaningfulVal(match.temperature)) p.temperature = match.temperature;
    if (!hasMeaningfulVal(p.voltage) && hasMeaningfulVal(match.voltage)) p.voltage = match.voltage;
    if (!hasMeaningfulVal(p.biasCurrent) && hasMeaningfulVal(match.biasCurrent)) p.biasCurrent = match.biasCurrent;
    if (!hasMeaningfulVal(p.vendor) && hasMeaningfulVal(match.vendor)) p.vendor = match.vendor;
    if (!hasMeaningfulVal(p.model) && hasMeaningfulVal(match.model)) p.model = match.model;
    if (!hasMeaningfulVal(p.onuType) && hasMeaningfulVal(match.onuType)) p.onuType = match.onuType;
    if (!hasMeaningfulVal(p.firmware) && hasMeaningfulVal(match.firmware)) p.firmware = match.firmware;
    if (!hasMeaningfulVal(p.lineProfile) && hasMeaningfulVal(match.lineProfile)) p.lineProfile = match.lineProfile;
    if (!hasMeaningfulVal(p.srvProfile) && hasMeaningfulVal(match.srvProfile)) p.srvProfile = match.srvProfile;
    if (!hasMeaningfulVal(p.vlan) && hasMeaningfulVal(match.vlan)) p.vlan = match.vlan;
    if ((!hasMeaningfulVal(p.uptime) || isInvalidDurationStr(p.uptime)) && hasMeaningfulVal(match.uptime) && !isInvalidDurationStr(match.uptime)) {
      p.uptime = match.uptime;
    }
    if ((!hasMeaningfulVal(p.downtime) || isInvalidDurationStr(p.downtime)) && hasMeaningfulVal(match.downtime) && !isInvalidDurationStr(match.downtime)) {
      p.downtime = match.downtime;
    }
    if (!hasMeaningfulVal(p.lastOnline) && hasMeaningfulVal(match.lastOnline)) p.lastOnline = match.lastOnline;
    if (!hasMeaningfulVal(p.lastOffline) && hasMeaningfulVal(match.lastOffline)) p.lastOffline = match.lastOffline;
    if ((!hasMeaningfulVal(p.disconnectReason) || p.disconnectReason === 'Offline') && hasMeaningfulVal(match.disconnectReason)) {
      p.disconnectReason = match.disconnectReason;
    }
    if (!hasMeaningfulVal(p.rxBandwidth) && hasMeaningfulVal(match.rxBandwidth)) p.rxBandwidth = match.rxBandwidth;
    if (!hasMeaningfulVal(p.txBandwidth) && hasMeaningfulVal(match.txBandwidth)) p.txBandwidth = match.txBandwidth;
    if (!hasMeaningfulVal(p.lastSeen) && hasMeaningfulVal(match.lastSeen)) p.lastSeen = match.lastSeen;
  }
}

function needsExtraTelemetry(list: OnuItem[]): boolean {
  return list.some(
    (o) =>
      !hasMeaningfulVal(o.rx) ||
      !hasMeaningfulVal(o.tx) ||
      !hasMeaningfulVal(o.distance) ||
      !hasMeaningfulVal(o.uptime) ||
      !hasMeaningfulVal(o.rxBandwidth),
  );
}

export async function fetchBrandOnuList(
  session: BrandHttpSession,
  target: OltRequestTarget,
  includeRx: boolean,
  h: BrandHelpers,
  diag?: OltDiagnostics,
  deadlineAt = Date.now() + (session.scheme === 'https' ? 25000 : 15000),
): Promise<OnuItem[] | null> {
  const brand = target.brand.toLowerCase();
  const mode = (session.detectedMode || target.mode || '').toUpperCase();
  const ponCount = Math.min(16, Math.max(1, session.ponPortCount || 4));
  const isHttps = session.scheme === 'https';
  const budgetLeft = (cap = 3200) => {
    const scaledCap = isHttps ? Math.max(cap, 10000) : Math.max(cap, 4000);
    const rem = deadlineAt - Date.now();
    return rem <= 500 ? 0 : Math.min(scaledCap, rem);
  };

  // --- VSOL (EPON, GPON, GPON R) ---
  if (isVsolBrand(brand)) {
    const isGponR = mode === 'GPON R' || mode.includes('GPON R');
    const isGpon = mode.includes('GPON');
    const baseHeaders = { ...session.extraHeaders };
    const collected: OnuItem[] = [];

    if (isGponR) {
      if (diag) diag.apiRequest = `POST /action/gpononuauthinfo.html (PON 1..${ponCount})`;
      for (let startPon = 1; startPon <= ponCount; startPon += 4) {
        const tMs = budgetLeft(3200);
        if (!tMs) break;
        const pons = Array.from({ length: Math.min(4, ponCount - startPon + 1) }, (_, idx) => startPon + idx);
        const batch = await Promise.all(
          pons.map(async (pon) => {
            const body = `slot_select=0&slotid=0&pon_select=${pon}&portid=${pon}&authmode=0&searchONU=&onuCount=&who=100&onuid=0`;
            const res = await h.httpRequest(session.scheme, target.host, target.port, '/action/gpononuauthinfo.html', {
              method: 'POST',
              headers: { ...baseHeaders, 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': String(Buffer.byteLength(body)) },
              body,
              timeoutMs: tMs,
              cookieJar: session.cookieJar,
            }).catch(() => null);
            return { pon, res };
          }),
        );
        for (const { pon, res } of batch) {
          assertAuthenticatedResponse(res, '/action/gpononuauthinfo.html', false, diag);
          if (res && res.status === 200) {
            const parsed = parseVsolAuthTableHtml(res.body, pon, true, h);
            if (parsed.length > 0) collected.push(...parsed);
            else collected.push(...h.extractOnusFromHtmlOrJson(res.body));
          }
        }
      }
      if (includeRx && collected.length > 0) {
        for (let pon = 1; pon <= ponCount; pon++) {
          const tMs = budgetLeft(2400);
          if (!tMs) break;
          const grpResults = await Promise.all(
            [0, 1].map((grp) => {
              const body = `slot_select=0&slotid=0&pon_select=${pon}&portid=${pon}&onu_group=${grp}&who=100&onuid=0`;
              return h.httpRequest(session.scheme, target.host, target.port, '/action/gpononuopticalinfo.html', {
                method: 'POST',
                headers: { ...baseHeaders, 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': String(Buffer.byteLength(body)) },
                body,
                timeoutMs: tMs,
                cookieJar: session.cookieJar,
              }).catch(() => null);
            }),
          );
          for (const optRes of grpResults) {
            if (optRes?.status === 200 && !looksLikeExpiredLoginBody(optRes.status, optRes.body)) {
              const rxMap = parseVsolBulkOpticalHtml(optRes.body, pon, h);
              for (const o of collected) {
                const m = rxMap.get(o.mac.toLowerCase()) || rxMap.get(o.sn?.toLowerCase() || '') || rxMap.get(o.id.toLowerCase()) || rxMap.get(o.k.toLowerCase());
                if (m) o.rx = m;
              }
              mergeOnuTelemetry(collected, h.extractOnusFromHtmlOrJson(optRes.body));
            }
          }
        }
      }
      if (collected.length > 0 && needsExtraTelemetry(collected)) {
        const tInfo = budgetLeft(2200);
        if (tInfo) {
          const infoRes = await h.httpRequest(session.scheme, target.host, target.port, '/action/gpononuinfo.html', {
            headers: baseHeaders,
            timeoutMs: tInfo,
            cookieJar: session.cookieJar,
          }).catch(() => null);
          if (infoRes?.status === 200 && !looksLikeExpiredLoginBody(infoRes.status, infoRes.body)) {
            mergeOnuTelemetry(collected, h.extractOnusFromHtmlOrJson(infoRes.body));
          }
        }
      }
      if (collected.length > 0) return collected;
    } else if (isGpon) {
      if (diag) diag.apiRequest = `POST /action/onuauthinfo.html (GPON PON 1..${ponCount})`;
      for (let startPon = 1; startPon <= ponCount; startPon += 4) {
        const tMs = budgetLeft(3200);
        if (!tMs) break;
        const pons = Array.from({ length: Math.min(4, ponCount - startPon + 1) }, (_, idx) => startPon + idx);
        const batch = await Promise.all(
          pons.map(async (pon) => {
            const body = `select=${pon}&authmode=0&searchONU=&onuCount=&who=100&onuid=0`;
            const res = await h.httpRequest(session.scheme, target.host, target.port, '/action/onuauthinfo.html', {
              method: 'POST',
              headers: { ...baseHeaders, 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': String(Buffer.byteLength(body)) },
              body,
              timeoutMs: tMs,
              cookieJar: session.cookieJar,
            }).catch(() => null);
            return { pon, res };
          }),
        );
        for (const { pon, res } of batch) {
          assertAuthenticatedResponse(res, '/action/onuauthinfo.html', false, diag);
          if (res && res.status === 200) {
            const parsed = parseVsolAuthTableHtml(res.body, pon, false, h);
            if (parsed.length > 0) collected.push(...parsed);
            else collected.push(...h.extractOnusFromHtmlOrJson(res.body));
          }
        }
      }
      if (includeRx && collected.length > 0) {
        for (let pon = 1; pon <= ponCount; pon++) {
          const tMs = budgetLeft(2400);
          if (!tMs) break;
          const grpResults = await Promise.all(
            [0, 1].map((grp) => {
              const body = `pon=${pon}&onu_group=${grp}&port_refresh=Refresh&who=100&onuid=0`;
              return h.httpRequest(session.scheme, target.host, target.port, '/action/pononuopticalinfo.html', {
                method: 'POST',
                headers: { ...baseHeaders, 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': String(Buffer.byteLength(body)) },
                body,
                timeoutMs: tMs,
                cookieJar: session.cookieJar,
              }).catch(() => null);
            }),
          );
          for (const optRes of grpResults) {
            if (optRes?.status === 200 && !looksLikeExpiredLoginBody(optRes.status, optRes.body)) {
              const rxMap = parseVsolBulkOpticalHtml(optRes.body, pon, h);
              for (const o of collected) {
                const m = rxMap.get(o.mac.toLowerCase()) || rxMap.get(o.sn?.toLowerCase() || '') || rxMap.get(o.id.toLowerCase()) || rxMap.get(o.k.toLowerCase());
                if (m) o.rx = m;
              }
              mergeOnuTelemetry(collected, h.extractOnusFromHtmlOrJson(optRes.body));
            }
          }
        }
      }
      if (collected.length > 0 && needsExtraTelemetry(collected)) {
        const tInfo = budgetLeft(2200);
        if (tInfo) {
          const infoRes = await h.httpRequest(session.scheme, target.host, target.port, '/action/onuinfo.html', {
            headers: baseHeaders,
            timeoutMs: tInfo,
            cookieJar: session.cookieJar,
          }).catch(() => null);
          if (infoRes?.status === 200 && !looksLikeExpiredLoginBody(infoRes.status, infoRes.body)) {
            mergeOnuTelemetry(collected, h.extractOnusFromHtmlOrJson(infoRes.body));
          }
        }
      }
      if (collected.length > 0) return collected;
    } else {
      // VSOL EPON: GET /action/onuauthinfo.html?select=255 (+ optical /action/onuopmdiag.html, /action/onuopm.html, /action/onuinfo.html per active PON)
      if (diag) diag.apiRequest = 'GET /action/onuauthinfo.html?select=255';
      const tAuth = budgetLeft(3800);
      const authAll = tAuth
        ? await h.httpRequest(session.scheme, target.host, target.port, '/action/onuauthinfo.html?select=255', {
            headers: baseHeaders,
            timeoutMs: tAuth,
            cookieJar: session.cookieJar,
          }).catch(() => null)
        : null;
      assertAuthenticatedResponse(authAll, '/action/onuauthinfo.html?select=255', false, diag);
      if (authAll?.status === 200) {
        const sum = parseVsolOnuCountSummary(authAll.body);
        if (sum) session.onuSummary = { online: sum.online, offline: Math.max(0, sum.total - sum.online), total: sum.total };
        const parsed = parseVsolAuthTableHtml(authAll.body, 1, false, h);
        const rows = parsed.length > 0 ? parsed : h.extractOnusFromHtmlOrJson(authAll.body);
        if (rows.length > 0) collected.push(...rows);
      }

      // Query comprehensive /action/onuinfo.html?select=255 which provides optical RX/TX, distance and status
      const tInfoAll = budgetLeft(3500);
      if (tInfoAll) {
        const infoAll = await h.httpRequest(session.scheme, target.host, target.port, '/action/onuinfo.html?select=255', {
          headers: baseHeaders,
          timeoutMs: tInfoAll,
          cookieJar: session.cookieJar,
        }).catch(() => null);
        if (infoAll?.status === 200 && !looksLikeExpiredLoginBody(infoAll.status, infoAll.body)) {
          const parsedInfo = parseVsolAuthTableHtml(infoAll.body, 1, false, h);
          const rowsInfo = parsedInfo.length > 0 ? parsedInfo : h.extractOnusFromHtmlOrJson(infoAll.body);
          if (rowsInfo.length > 0) {
            if (collected.length === 0) collected.push(...rowsInfo);
            else mergeOnuTelemetry(collected, rowsInfo);
          }
        }
      }

      if (includeRx && collected.length > 0) {
        const activePons = [
          ...new Set(
            collected
              .map((o) => Number(o.id.match(/\/(\d+):/)?.[1] || o.ponPort?.match(/(\d+)/)?.[1]))
              .filter((n) => Number.isFinite(n) && n >= 1 && n <= 32),
          ),
        ];
        const targetPons = activePons.length > 0 ? activePons : Array.from({ length: ponCount }, (_, i) => i + 1);
        const skField = session.sessionKey ? `&SessionKey=${encodeURIComponent(session.sessionKey)}` : '';

        for (let i = 0; i < targetPons.length; i += 2) {
          const tOpm = budgetLeft(2600);
          if (!tOpm) break;
          const chunk = targetPons.slice(i, i + 2);
          await Promise.all(
            chunk.map(async (pon) => {
              let optRes = await h.httpRequest(session.scheme, target.host, target.port, `/action/onuopmdiag.html?select=${pon}`, {
                headers: baseHeaders,
                timeoutMs: tOpm,
                cookieJar: session.cookieJar,
              }).catch(() => null);
              let telMap =
                optRes?.status === 200 && !looksLikeExpiredLoginBody(optRes.status, optRes.body)
                  ? parseVsolBulkOpticalTelemetry(optRes.body, pon, h)
                  : new Map<string, Partial<OnuItem>>();
              if (telMap.size === 0 && budgetLeft(1800)) {
                const postBody = `select=${pon}&pon=${pon}&who=100&onuid=0${skField}`;
                const postRes = await h.httpRequest(session.scheme, target.host, target.port, '/action/onuopmdiag.html', {
                  method: 'POST',
                  headers: { ...baseHeaders, 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': String(Buffer.byteLength(postBody)) },
                  body: postBody,
                  timeoutMs: budgetLeft(1800),
                  cookieJar: session.cookieJar,
                }).catch(() => null);
                if (postRes?.status === 200 && !looksLikeExpiredLoginBody(postRes.status, postRes.body)) {
                  optRes = postRes;
                  telMap = parseVsolBulkOpticalTelemetry(postRes.body, pon, h);
                }
              }
              if (optRes?.status === 200 && !looksLikeExpiredLoginBody(optRes.status, optRes.body)) {
                applyBulkTelemetryPatch(collected, telMap);
                mergeOnuTelemetry(collected, h.extractOnusFromHtmlOrJson(optRes.body));
              }
            }),
          );
        }

        if (collected.some((o) => !hasMeaningfulVal(o.rx) || !hasMeaningfulVal(o.tx))) {
          for (const ep of [
            '/action/onuopm.html',
            '/action/onuopticalinfo.html',
            '/action/pononuopticalinfo.html',
            ...targetPons.slice(0, 2).map((p) => `/action/onuopm.html?select=${p}`),
          ]) {
            const tAlt = budgetLeft(2000);
            if (!tAlt) break;
            const altRes = await h.httpRequest(session.scheme, target.host, target.port, ep, {
              headers: baseHeaders,
              timeoutMs: tAlt,
              cookieJar: session.cookieJar,
            }).catch(() => null);
            if (altRes?.status === 200 && !looksLikeExpiredLoginBody(altRes.status, altRes.body)) {
              applyBulkTelemetryPatch(collected, parseVsolBulkOpticalTelemetry(altRes.body, targetPons[0] || 1, h));
              mergeOnuTelemetry(collected, h.extractOnusFromHtmlOrJson(altRes.body));
              if (collected.every((o) => hasMeaningfulVal(o.rx) && hasMeaningfulVal(o.tx))) break;
            }
          }
        }
      }

      if (collected.length > 0 && needsExtraTelemetry(collected)) {
        const activePons = [
          ...new Set(
            collected
              .map((o) => Number(o.id.match(/\/(\d+):/)?.[1] || o.ponPort?.match(/(\d+)/)?.[1]))
              .filter((n) => Number.isFinite(n) && n >= 1 && n <= 32),
          ),
        ];
        const infoUrls = [
          '/action/onuinfo.html?select=255',
          ...activePons.slice(0, 2).map((p) => `/action/onuinfo.html?select=${p}`),
        ];
        for (const infoUrl of infoUrls) {
          const tInfo = budgetLeft(2000);
          if (!tInfo) break;
          const infoRes = await h.httpRequest(session.scheme, target.host, target.port, infoUrl, {
            headers: baseHeaders,
            timeoutMs: tInfo,
            cookieJar: session.cookieJar,
          }).catch(() => null);
          if (infoRes?.status === 200 && !looksLikeExpiredLoginBody(infoRes.status, infoRes.body)) {
            const ponMatch = infoUrl.match(/select=(\d+)/);
            const ponForPatch = ponMatch && Number(ponMatch[1]) <= 32 ? Number(ponMatch[1]) : 1;
            applyBulkTelemetryPatch(collected, parseVsolBulkOpticalTelemetry(infoRes.body, ponForPatch, h));
            mergeOnuTelemetry(collected, h.extractOnusFromHtmlOrJson(infoRes.body));
            if (!needsExtraTelemetry(collected)) break;
          }
        }
      }
      if (collected.length > 0) return collected;
    }
    return null;
  }

  // --- C-Data / ECOM / LightX ---
  if (isCdataBrand(brand)) {
    if (mode.includes('FD11')) {
      if (diag) diag.apiRequest = 'GET /cgi/index.php?page=onu&isajax=1';
      let primary: OnuItem[] = [];
      for (const path of ['/cgi/index.php?page=onu&isajax=1', '/cgi/index.php?page=pononuInfoTable&isajax=1', '/cgi/index.php?page=pononuOpticalParameterTable&isajax=1']) {
        const tMs = budgetLeft(3500);
        if (!tMs) break;
        const res = await h.httpRequest(session.scheme, target.host, target.port, path, {
          headers: session.extraHeaders,
          timeoutMs: tMs,
          cookieJar: session.cookieJar,
        }).catch(() => null);
        assertAuthenticatedResponse(res, path, false, diag);
        if (res?.status === 200) {
          const parsed = parseCdataFd11Onus(res.body, h);
          const rows = parsed.length > 0 ? parsed : h.extractOnusFromHtmlOrJson(res.body);
          if (rows.length > 0) {
            if (!primary.length) primary = rows;
            else mergeOnuTelemetry(primary, rows);
            if (!needsExtraTelemetry(primary)) return primary;
          }
        }
      }
      return primary.length > 0 ? primary : null;
    }

    if (mode.includes('FD12')) {
      if (mode.includes('GPON')) {
        if (diag) diag.apiRequest = 'GET /cgi/home.php?fun=pon&page=gponOnuInfoTable';
        const tNav = budgetLeft(2800);
        const navRes = tNav
          ? await h.httpRequest(session.scheme, target.host, target.port, '/cgi/home.php?fun=pon&isajax=1&runtab=1', {
              headers: session.extraHeaders,
              timeoutMs: tNav,
              cookieJar: session.cookieJar,
            }).catch(() => null)
          : null;
        assertAuthenticatedResponse(navRes, '/cgi/home.php?fun=pon', false, diag);
        const cards = parseCdataFd12GponCards(navRes?.body || session.landingHtml);
        const all: OnuItem[] = [];
        for (const card of cards.slice(0, 8)) {
          const tMs = budgetLeft(3000);
          if (!tMs) break;
          const res = await h.httpRequest(
            session.scheme,
            target.host,
            target.port,
            `/cgi/home.php?fun=pon&page=gponOnuInfoTable&isajax=1&runtab=1&portIndex=1.0.${card}`,
            { headers: session.extraHeaders, timeoutMs: tMs, cookieJar: session.cookieJar },
          ).catch(() => null);
          assertAuthenticatedResponse(res, '/cgi/home.php?fun=pon&page=gponOnuInfoTable', false, diag);
          if (res?.status === 200) {
            const rows = h.extractOnusFromHtmlOrJson(res.body);
            rows.forEach((o) => {
              if (o.ponPort === 'N/A') o.ponPort = `PON${card}`;
            });
            all.push(...rows);
            if (includeRx && rows.length > 0) {
              const tOpt = budgetLeft(2400);
              if (!tOpt) break;
              const optRes = await h.httpRequest(
                session.scheme,
                target.host,
                target.port,
                `/cgi/home.php?fun=pon&page=pononuOpticalParameterTable&isajax=1&runtab=1&pageSize=128&portIndex=1.0.${card}`,
                { headers: session.extraHeaders, timeoutMs: tOpt, cookieJar: session.cookieJar },
              ).catch(() => null);
              if (optRes?.status === 200) {
                const rxMap = parseVsolBulkOpticalHtml(optRes.body, card, h);
                for (const o of all) {
                  const m = rxMap.get(o.sn?.toLowerCase() || '') || rxMap.get(o.mac.toLowerCase()) || rxMap.get(o.id.toLowerCase());
                  if (m) o.rx = m;
                }
                mergeOnuTelemetry(all, h.extractOnusFromHtmlOrJson(optRes.body));
              }
            }
          }
        }
        if (all.length > 0) return all;
      } else {
        // EPON FD12: ajax getonuinfo / getonureginfo / pononuInfoTable / optical parameter table
        if (diag) diag.apiRequest = 'GET /cgi/home.php?fun=ajax&function=getonuinfo';
        let collected: OnuItem[] = [];
        for (const path of [
          '/cgi/home.php?fun=ajax&function=getonuinfo',
          '/cgi/home.php?fun=ajax&function=getonureginfo',
          '/cgi/home.php?isajax=1&runtab=1&fun=pon&page=pononuInfoTable',
          '/cgi/home.php?isajax=1&runtab=1&fun=pon&page=pononuOpticalParameterTable&pageSize=128',
        ]) {
          const tMs = budgetLeft(3000);
          if (!tMs) break;
          const res = await h.httpRequest(session.scheme, target.host, target.port, path, {
            headers: session.extraHeaders,
            timeoutMs: tMs,
            cookieJar: session.cookieJar,
          }).catch(() => null);
          assertAuthenticatedResponse(res, path, false, diag);
          if (res?.status === 200) {
            const rows = h.extractOnusFromHtmlOrJson(res.body);
            if (rows.length > 0) {
              if (!collected.length) collected = rows;
              else mergeOnuTelemetry(collected, rows);
              if (!needsExtraTelemetry(collected)) return collected;
            }
          }
        }
        if (collected.length > 0) return collected;
      }
      return null;
    }

    // Standard C-Data FD13 / GPON (/cgi-bin/h.cgi)
    if (diag) diag.apiRequest = 'GET /cgi-bin/h.cgi?module=onu_list';
    let collected: OnuItem[] = [];
    for (const mod of ['onu_list', 'epon_onu_list', 'gpon_onu_list', 'onu_info', 'onu_optical']) {
      const tMs = budgetLeft(3000);
      if (!tMs) break;
      const path = `/cgi-bin/h.cgi?module=${mod}`;
      const res = await h.httpRequest(session.scheme, target.host, target.port, path, {
        headers: session.extraHeaders,
        timeoutMs: tMs,
        cookieJar: session.cookieJar,
      }).catch(() => null);
      assertAuthenticatedResponse(res, path, true, diag);
      if (res?.headers?.['token']) {
        const nt = String(res.headers['token']).trim();
        if (nt) {
          session.xToken = nt;
          session.extraHeaders['token'] = nt;
        }
      }
      if (res?.status === 200) {
        const rows = h.extractOnusFromHtmlOrJson(res.body);
        if (rows.length > 0) {
          if (!collected.length) collected = rows;
          else mergeOnuTelemetry(collected, rows);
          if (!needsExtraTelemetry(collected)) return collected;
        }
      }
    }
    return collected.length > 0 ? collected : null;
  }

  // --- BDCOM / BDPON / DBcone ---
  if (isBdcomBrand(brand) || isDbconeBrand(brand)) {
    if (diag) diag.apiRequest = isDbconeBrand(brand) ? 'DBcone HTTP ONU poll' : 'GET /onuintfstate.asp';
    let collected: OnuItem[] = [];
    const dbconePaths = isDbconeBrand(brand)
      ? [
          '/onuintfstate.asp',
          '/onulist.asp',
          '/epononuinfo.asp',
          '/onuopm.asp',
          '/onuopmdiag.asp',
          '/onudiag.asp',
          '/action/onuinfo.html',
          '/action/onuauthinfo.html',
          '/action/onuopmdiag.html?select=1',
          '/cgi-bin/h.cgi?module=onu_list',
          '/cgi-bin/h.cgi?module=onu_optical',
        ]
      : [
          '/onuintfstate.asp',
          '/onuintfstate.asp?selectedponname=(null)',
          '/onulist.asp',
          '/onustatus.asp',
          '/epononuinfo.asp',
          '/gpononuinfo.asp',
          '/onuopm.asp',
          '/onuopmdiag.asp',
          '/onudiag.asp',
          '/onuselectintfstate.asp',
        ];
    for (const path of dbconePaths) {
      const tMs = budgetLeft(3000);
      if (!tMs) break;
      const res = await h.httpRequest(session.scheme, target.host, target.port, path, {
        headers: session.extraHeaders,
        timeoutMs: tMs,
        cookieJar: session.cookieJar,
      }).catch(() => null);
      assertAuthenticatedResponse(res, path, false, diag);
      if (res?.status === 200) {
        const parsed = parseBdcomOnuIntfState(res.body, h);
        if (parsed.summary && !session.onuSummary) session.onuSummary = parsed.summary;
        const rows = parsed.onus.length > 0 ? parsed.onus : h.extractOnusFromHtmlOrJson(res.body);
        if (rows.length > 0) {
          if (!collected.length) collected = rows;
          else mergeOnuTelemetry(collected, rows);
          if (!needsExtraTelemetry(collected)) return collected;
        }
      }
    }
    return collected.length > 0 ? collected : null;
  }

  // --- HSGQ / AVEIS ---
  if (isHsgqBrand(brand)) {
    const isGpon = mode.includes('GPON');
    if (diag) diag.apiRequest = isGpon ? 'GET /gponont_mgmt?form=auth' : 'GET /onutable';
    let collected: OnuItem[] = [];
    const paths = isGpon
      ? ['/gponont_mgmt?form=auth', '/gponont_mgmt?form=info', '/gponont_mgmt?form=optical']
      : ['/onutable', '/onu_allow_list?form=onulist', '/onu_info?form=base-info', '/onu_info?form=opm'];
    for (const path of paths) {
      const tMs = budgetLeft(2800);
      if (!tMs) break;
      const res = await h.httpRequest(session.scheme, target.host, target.port, path, {
        headers: session.extraHeaders,
        timeoutMs: tMs,
        cookieJar: session.cookieJar,
      }).catch(() => null);
      if (res?.status === 200 && !looksLikeExpiredLoginBody(res.status, res.body)) {
        const rows = h.extractOnusFromHtmlOrJson(res.body);
        if (rows.length > 0) {
          if (!collected.length) collected = rows;
          else mergeOnuTelemetry(collected, rows);
          if (!needsExtraTelemetry(collected)) return collected;
        }
      }
    }
    return collected.length > 0 ? collected : null;
  }

  // --- Corelink / Core linke ---
  if (isCorelinkBrand(brand)) {
    let collected: OnuItem[] = [];
    if (mode === 'EPON OLD') {
      if (diag) diag.apiRequest = 'GET /onuList.asp';
      for (const path of ['/onuList.asp', '/onuStatus.asp', '/onuOptical.asp', '/onuOverviewPonList.asp']) {
        const tMs = budgetLeft(2800);
        if (!tMs) break;
        const res = await h.httpRequest(session.scheme, target.host, target.port, path, {
          headers: session.extraHeaders,
          timeoutMs: tMs,
          cookieJar: session.cookieJar,
        }).catch(() => null);
        if (res?.status === 200 && !looksLikeExpiredLoginBody(res.status, res.body)) {
          const rows = h.extractOnusFromHtmlOrJson(res.body);
          if (rows.length > 0) {
            if (!collected.length) collected = rows;
            else mergeOnuTelemetry(collected, rows);
            if (!needsExtraTelemetry(collected)) return collected;
          }
        }
      }
    } else {
      if (diag) diag.apiRequest = 'POST /sw.cgi (get=onulist&sysunit=1)';
      for (const cmd of [
        'get=onulist&sysunit=1',
        'get=onu_list&sysunit=1',
        'get=onuinfo&sysunit=1',
        'get=onuoptical&sysunit=1',
        'get=onutraffic&sysunit=1',
      ]) {
        const tMs = budgetLeft(2800);
        if (!tMs) break;
        const res = await h.httpRequest(session.scheme, target.host, target.port, '/sw.cgi', {
          method: 'POST',
          headers: {
            'Content-Type': 'uni_mars_ap',
            ...session.extraHeaders,
            'Content-Length': String(Buffer.byteLength(cmd)),
          },
          body: cmd,
          timeoutMs: tMs,
          cookieJar: session.cookieJar,
        }).catch(() => null);
        if (res?.status === 200 && !looksLikeExpiredLoginBody(res.status, res.body)) {
          const rows = h.extractOnusFromHtmlOrJson(res.body);
          if (rows.length > 0) {
            if (!collected.length) collected = rows;
            else mergeOnuTelemetry(collected, rows);
            if (!needsExtraTelemetry(collected)) return collected;
          }
        }
      }
    }
    return collected.length > 0 ? collected : null;
  }

  // --- Pyhome / Phyhome ---
  if (isPyhomeBrand(brand)) {
    if (diag) diag.apiRequest = 'GET /onuinfo.asp';
    let collected: OnuItem[] = [];
    for (const path of [
      '/onuinfo.asp?ponId=83886081&errNo=0&onuId=0',
      '/onuinfo.asp',
      '/onu/onu_list.asp',
      '/onuStatus.asp',
      '/onuOptical.asp',
    ]) {
      const tMs = budgetLeft(2800);
      if (!tMs) break;
      const res = await h.httpRequest(session.scheme, target.host, target.port, path, {
        headers: session.extraHeaders,
        timeoutMs: tMs,
        cookieJar: session.cookieJar,
      }).catch(() => null);
      if (res?.status === 200 && !looksLikeExpiredLoginBody(res.status, res.body)) {
        const rows = h.extractOnusFromHtmlOrJson(res.body);
        if (rows.length > 0) {
          if (!collected.length) collected = rows;
          else mergeOnuTelemetry(collected, rows);
          if (!needsExtraTelemetry(collected)) return collected;
        }
      }
    }
    return collected.length > 0 ? collected : null;
  }

  // --- TBS ---
  if (isTbsBrand(brand)) {
    if (diag) diag.apiRequest = 'GET /goform/getOnuList';
    let collected: OnuItem[] = [];
    for (const path of [`/goform/getOnuList?${Math.random()}`, `/goform/getOnuOpticalList?${Math.random()}`]) {
      const tMs = budgetLeft(2800);
      if (!tMs) break;
      const res = await h.httpRequest(session.scheme, target.host, target.port, path, {
        headers: session.extraHeaders,
        timeoutMs: tMs,
        cookieJar: session.cookieJar,
      }).catch(() => null);
      if (res?.status === 200 && !looksLikeExpiredLoginBody(res.status, res.body)) {
        const rows = h.extractOnusFromHtmlOrJson(res.body);
        if (rows.length > 0) {
          if (!collected.length) collected = rows;
          else mergeOnuTelemetry(collected, rows);
          if (!needsExtraTelemetry(collected)) return collected;
        }
      }
    }
    return collected.length > 0 ? collected : null;
  }

  return null;
}

export async function fetchBrandOverviewAddons(
  session: BrandHttpSession,
  target: OltRequestTarget,
  h: BrandHelpers,
): Promise<Partial<BrandHttpSession>> {
  const brand = target.brand.toLowerCase();
  const mode = (session.detectedMode || target.mode || '').toUpperCase();
  const addonMs = session.scheme === 'https' ? 10000 : 3500;

  if (isVsolBrand(brand)) {
    const parsed = parseVsolOverviewHtml(session.landingHtml, mode, h);
    return {
      sysInfoDetails: parsed.details.length ? parsed.details : undefined,
      brandCpu: parsed.cpu,
      brandMem: parsed.mem,
      brandUptime: parsed.uptime,
      macAddress: parsed.macAddress || session.macAddress,
      ponPortCount: parsed.ponPortCount ?? session.ponPortCount,
      sessionKey: parsed.sessionKey || session.sessionKey,
    };
  }

  if (isHsgqBrand(brand)) {
    const [cpuRes, timeRes, hostRes, ponRes] = await Promise.all([
      h.httpRequest(session.scheme, target.host, target.port, '/board?info=cpu', { headers: session.extraHeaders, timeoutMs: addonMs, cookieJar: session.cookieJar }).catch(() => null),
      h.httpRequest(session.scheme, target.host, target.port, '/time?form=info', { headers: session.extraHeaders, timeoutMs: addonMs, cookieJar: session.cookieJar }).catch(() => null),
      h.httpRequest(session.scheme, target.host, target.port, '/system?form=hostname', { headers: session.extraHeaders, timeoutMs: addonMs, cookieJar: session.cookieJar }).catch(() => null),
      h.httpRequest(session.scheme, target.host, target.port, '/board?info=pon', { headers: session.extraHeaders, timeoutMs: addonMs, cookieJar: session.cookieJar }).catch(() => null),
    ]);
    const safeJson = (r: HttpResponseData | null) => {
      try {
        return r?.body ? JSON.parse(r.body) : {};
      } catch {
        return {};
      }
    };
    const parsed = parseHsgqOverviewData(
      safeJson({ body: session.landingHtml } as any),
      safeJson(cpuRes),
      safeJson(timeRes),
      safeJson(hostRes),
      safeJson(ponRes),
      h,
    );
    return {
      sysInfoDetails: parsed.details.length ? parsed.details : session.sysInfoDetails,
      brandCpu: parsed.cpu ?? session.brandCpu,
      brandMem: parsed.mem ?? session.brandMem,
      brandUptime: parsed.uptime ?? session.brandUptime,
      macAddress: parsed.macAddress || session.macAddress,
      ponPortCount: parsed.ponPortCount ?? session.ponPortCount,
      onuSummary: parsed.onuSummary,
    };
  }

  if (isCdataBrand(brand) && !mode.includes('FD11') && !mode.includes('FD12')) {
    const briefRes = await h.httpRequest(session.scheme, target.host, target.port, '/cgi-bin/h.cgi?module=sys_onu_brief', {
      headers: session.extraHeaders,
      timeoutMs: addonMs,
      cookieJar: session.cookieJar,
    }).catch(() => null);
    let devJson: any = {};
    let briefJson: any = {};
    try { devJson = JSON.parse(session.landingHtml); } catch { devJson = {}; }
    try { briefJson = briefRes?.body ? JSON.parse(briefRes.body) : {}; } catch { briefJson = {}; }
    const parsed = parseCdataSysDevInfo(devJson, briefJson, h);
    return {
      sysInfoDetails: parsed.details.length ? parsed.details : undefined,
      brandCpu: parsed.cpu,
      brandMem: parsed.mem,
      brandUptime: parsed.uptime,
      macAddress: parsed.macAddress || session.macAddress,
      onuSummary: parsed.onuSummary,
    };
  }

  if (isCorelinkBrand(brand)) {
    if (mode === 'EPON OLD') {
      const parsed = parseCorelinkOldSysInfoAsp(session.landingHtml, session.landingHtml, h);
      return {
        sysInfoDetails: parsed.details.length ? parsed.details : undefined,
        macAddress: parsed.macAddress || session.macAddress,
        onuSummary: parsed.onuSummary,
      };
    }
    const parsed = parseCorelinkSysInfoXml(session.landingHtml, h);
    return {
      sysInfoDetails: parsed.details.length ? parsed.details : undefined,
      brandCpu: parsed.cpu,
      brandMem: parsed.mem,
      brandUptime: parsed.uptime,
      macAddress: parsed.macAddress || session.macAddress,
    };
  }

  return {};
}

export async function fetchBrandToolTable(
  session: BrandHttpSession,
  target: OltRequestTarget,
  what: 'pon' | 'uplink' | 'mac',
  h: BrandHelpers,
): Promise<{ columns: string[]; rows: string[][] } | null> {
  const brand = target.brand.toLowerCase();
  const mode = (session.detectedMode || target.mode || '').toUpperCase();

  // --- VSOL PON / Uplink / MAC Table ---
  const toolTimeoutMs = session.scheme === 'https' ? 10000 : 4000;
  if (isVsolBrand(brand)) {
    const isGponR = mode === 'GPON R' || mode.includes('GPON R');
    const isGpon = mode.includes('GPON');
    const paths =
      what === 'pon'
        ? isGponR
          ? ['/action/gponinfo.html', '/action/gponcfg.html']
          : isGpon
            ? ['/action/pontrafficestaticstic.html', '/action/poninfo.html']
            : ['/action/poninfo.html']
        : what === 'uplink'
          ? isGpon || isGponR
            ? ['/action/geinfo.html', '/action/geoptical.html']
            : ['/action/geinfo.html']
          : ['/action/macinfo.html', '/action/macinfoPon.html'];

    for (const p of paths) {
      const res = await h.httpRequest(session.scheme, target.host, target.port, p, {
        headers: session.extraHeaders,
        timeoutMs: toolTimeoutMs,
        cookieJar: session.cookieJar,
      }).catch(() => null);
      if (res?.status === 200) {
        const tables = h.extractHtmlTables(res.body).filter((t) => t.rows.length > 0 && t.rows[0].length >= 2);
        if (tables.length > 0) {
          const best = tables.sort((a, b) => b.rows.length - a.rows.length)[0];
          const cols = best.headers.length ? best.headers : best.rows[0].map((_, idx) => `Col ${idx + 1}`);
          return { columns: cols, rows: best.rows };
        }
      }
    }
  }

  // --- HSGQ / AVEIS PON / Uplink / MAC Table ---
  if (isHsgqBrand(brand)) {
    const isGpon = mode.includes('GPON');
    if (what === 'pon') {
      const [ponRes, optRes] = await Promise.all([
        h.httpRequest(session.scheme, target.host, target.port, isGpon ? '/switch_port?form=statistictab' : '/board?info=pon', { headers: session.extraHeaders, timeoutMs: toolTimeoutMs, cookieJar: session.cookieJar }).catch(() => null),
        h.httpRequest(session.scheme, target.host, target.port, isGpon ? '/gponmgmt?form=optical_poninfo' : `/ponmgmt?form=optical_poninfo&t=${Date.now()}`, { headers: session.extraHeaders, timeoutMs: toolTimeoutMs, cookieJar: session.cookieJar }).catch(() => null),
      ]);
      try {
        const ponArr = JSON.parse(ponRes?.body || '{}')?.data || [];
        const optArr = JSON.parse(optRes?.body || '{}')?.data || [];
        if (Array.isArray(ponArr) && ponArr.length > 0) {
          return {
            columns: ['Port', 'Status', 'Online', 'Offline', 'TX Power'],
            rows: ponArr.map((p: any, i: number) => [
              String(p.port_id ?? p.port ?? `PON${i + 1}`),
              String(p.status ?? p.link_status ?? 'N/A'),
              String(p.online ?? 'N/A'),
              String(p.offline ?? 'N/A'),
              cleanVal(optArr[i]?.tx_power ?? p.tx_power, ' dBm'),
            ]),
          };
        }
      } catch {
        // ignore
      }
    }
    if (what === 'uplink') {
      const res = await h.httpRequest(session.scheme, target.host, target.port, `/switch_port?form=portlist_info&t=${Date.now()}`, {
        headers: session.extraHeaders,
        timeoutMs: toolTimeoutMs,
        cookieJar: session.cookieJar,
      }).catch(() => null);
      try {
        const arr = JSON.parse(res?.body || '{}')?.data || [];
        if (Array.isArray(arr) && arr.length > 0) {
          return {
            columns: ['Port', 'Status', 'Speed', 'Duplex'],
            rows: arr.map((p: any, i: number) => [
              String(p.port_id ?? p.port_name ?? `GE${i + 1}`),
              String(p.link_status ?? p.status ?? 'N/A'),
              String(p.speed ?? 'N/A'),
              String(p.duplex ?? 'N/A'),
            ]),
          };
        }
      } catch {
        // ignore
      }
    }
    if (what === 'mac') {
      const res = await h.httpRequest(session.scheme, target.host, target.port, '/pon_mac?form=pon_mac', {
        headers: session.extraHeaders,
        timeoutMs: toolTimeoutMs,
        cookieJar: session.cookieJar,
      }).catch(() => null);
      try {
        const arr = JSON.parse(res?.body || '{}')?.data || [];
        if (Array.isArray(arr) && arr.length > 0) {
          return {
            columns: ['Index', 'VLAN', 'MAC', 'Port'],
            rows: arr.map((m: any, i: number) => [
              String(i + 1),
              String(m.vlan_id ?? m.vlan ?? 'N/A'),
              h.normalizeMac(m.macaddr ?? m.mac ?? '').toUpperCase() || 'N/A',
              String(m.port_id ?? m.onu_id ?? 'N/A'),
            ]),
          };
        }
      } catch {
        // ignore
      }
    }
  }

  // --- C-Data / ECOM / LightX PON / Uplink / MAC ---
  if (isCdataBrand(brand)) {
    if (mode.includes('FD12')) {
      const path =
        what === 'pon'
          ? '/cgi/home.php?isajax=1&runtab=1&fun=pon&page=ponPortInfoTable'
          : what === 'uplink'
            ? '/cgi/home.php?isajax=1&runtab=1&fun=swap&page=index'
            : mode.includes('GPON')
              ? '/cgi/home.php?fun=swap&page=sniMacAddressTable&pageSize=1000'
              : '/cgi/home.php?isajax=1&runtab=1&fun=swap&page=onuMacAddressTable';
      const res = await h.httpRequest(session.scheme, target.host, target.port, path, {
        headers: session.extraHeaders,
        timeoutMs: toolTimeoutMs,
        cookieJar: session.cookieJar,
      }).catch(() => null);
      if (res?.status === 200) {
        const tables = h.extractHtmlTables(res.body).filter((t) => t.rows.length > 0);
        if (tables[0]) {
          return {
            columns: tables[0].headers.length ? tables[0].headers : tables[0].rows[0].map((_, idx) => `Col ${idx + 1}`),
            rows: tables[0].rows,
          };
        }
      }
    } else if (mode.includes('FD11')) {
      const fd11Paths =
        what === 'pon'
          ? ['/cgi/index.php?page=ponPortInfoTable&isajax=1']
          : what === 'mac'
            ? ['/cgi/index.php?page=macTable&isajax=1', '/cgi/index.php?page=fdb&isajax=1', '/cgi/index.php?page=onuMacAddressTable&isajax=1']
            : ['/cgi/index.php?page=uplink&isajax=1', '/cgi/index.php?page=swap&isajax=1'];
      for (const path of fd11Paths) {
        const res = await h.httpRequest(session.scheme, target.host, target.port, path, {
          headers: session.extraHeaders,
          timeoutMs: toolTimeoutMs,
          cookieJar: session.cookieJar,
        }).catch(() => null);
        if (res?.status === 200) {
          const tables = h.extractHtmlTables(res.body).filter((t) => t.rows.length > 0);
          if (tables[0]) {
            return {
              columns: tables[0].headers.length ? tables[0].headers : tables[0].rows[0].map((_, idx) => `Col ${idx + 1}`),
              rows: tables[0].rows,
            };
          }
        }
      }
    } else {
      // Modern FD13 / GPON
      if (what === 'pon' || what === 'uplink') {
        const res = await h.httpRequest(session.scheme, target.host, target.port, '/cgi-bin/h.cgi?module=sys_port_info', {
          headers: session.extraHeaders,
          timeoutMs: toolTimeoutMs,
          cookieJar: session.cookieJar,
        }).catch(() => null);
        try {
          const j = JSON.parse(res?.body || '{}');
          const d = j?.data || j || {};
          const list = what === 'pon'
            ? (d.gpon || d.epon || d.pon || [])
            : [...(d.geFiber || []), ...(d.geCopper || []), ...(d.xge || [])];
          if (Array.isArray(list) && list.length > 0) {
            return {
              columns: ['Port', 'Type', 'State'],
              rows: list.map((p: any, idx: number) => [
                String(p.PortName || p.PortNum || idx + 1),
                String(p.PortType || (what === 'pon' ? 'PON' : 'Uplink')),
                String(p.LinkState || p.AdminState || p.State || 'N/A'),
              ]),
            };
          }
        } catch {
          // ignore
        }
      }
      if (what === 'mac') {
        const res = await h.httpRequest(
          session.scheme,
          target.host,
          target.port,
          '/cgi-bin/h.cgi?module=fdb_list&PortIndex=0&Lag=1&CPU=1&PageNumber=1&PageSize=64',
          { headers: session.extraHeaders, timeoutMs: toolTimeoutMs, cookieJar: session.cookieJar },
        ).catch(() => null);
        try {
          const j = JSON.parse(res?.body || '{}');
          const list = j?.data?.FdbList || j?.data?.list || j?.data || [];
          if (Array.isArray(list) && list.length > 0) {
            return {
              columns: ['Index', 'VLAN', 'MAC', 'Port'],
              rows: list.map((m: any, i: number) => [
                String(i + 1),
                String(m.VlanId ?? m.vlan ?? 'N/A'),
                h.normalizeMac(m.MacAddr ?? m.mac ?? '').toUpperCase() || 'N/A',
                String(m.PortNum ?? m.PortName ?? 'N/A'),
              ]),
            };
          }
        } catch {
          // ignore
        }
      }
    }
  }

  // --- Corelink PON / Uplink / FDB ---
  if (isCorelinkBrand(brand)) {
    if (mode === 'EPON OLD') {
      const paths =
        what === 'pon'
          ? ['/onuOverviewPonList.asp']
          : what === 'uplink'
            ? ['/oltGePortStatusGeList.asp']
            : ['/onuMacList.asp', '/macTable.asp', '/fdb.asp', '/macAddrTable.asp'];
      for (const path of paths) {
        const res = await h.httpRequest(session.scheme, target.host, target.port, path, {
          headers: session.extraHeaders,
          timeoutMs: toolTimeoutMs,
          cookieJar: session.cookieJar,
        }).catch(() => null);
        if (res?.status === 200) {
          const tbls = h.extractHtmlTables(res.body).filter((t) => t.rows.length > 0);
          if (tbls[0]) return { columns: tbls[0].headers.length ? tbls[0].headers : ['Index', 'Port', 'Status'], rows: tbls[0].rows };
        }
      }
    } else {
      const cmd = what === 'pon' ? 'get=oltponstatus' : what === 'uplink' ? 'get=oltgestatus' : 'get=oltfdb';
      const res = await h.httpRequest(session.scheme, target.host, target.port, '/sw.cgi', {
        method: 'POST',
        headers: { ...session.extraHeaders, 'Content-Length': String(Buffer.byteLength(cmd)) },
        body: cmd,
        timeoutMs: toolTimeoutMs,
        cookieJar: session.cookieJar,
      }).catch(() => null);
      if (res?.status === 200) {
        const items = [...res.body.matchAll(/<item\b[^>]*\/?>/gi)];
        if (items.length > 0) {
          const rows = items.map((m, i) => {
            const attrs: Record<string, string> = {};
            for (const a of m[0].matchAll(/([a-zA-Z0-9_:-]+)\s*=\s*["']([^"']*)["']/g)) attrs[a[1].toLowerCase()] = a[2];
            if (what === 'mac') {
              return [String(i + 1), attrs['vlan'] || 'N/A', h.normalizeMac(attrs['mac'] || '').toUpperCase() || 'N/A', attrs['port'] || 'N/A'];
            }
            return [String(i + 1), attrs['port'] || attrs['id'] || String(i + 1), attrs['status'] || attrs['link'] || 'N/A'];
          });
          return {
            columns: what === 'mac' ? ['Index', 'VLAN', 'MAC', 'Port'] : ['Index', 'Port', 'Status'],
            rows,
          };
        }
      }
    }
  }

  // --- BDCOM / BDPON / DBcone PON / Uplink / MAC ---
  if (isBdcomBrand(brand) || isDbconeBrand(brand)) {
    if (what === 'pon' || what === 'uplink') {
      const res = await h.httpRequest(session.scheme, target.host, target.port, '/intfstate.asp', {
        headers: session.extraHeaders,
        timeoutMs: toolTimeoutMs,
        cookieJar: session.cookieJar,
      }).catch(() => null);
      if (res?.status === 200) {
        const namesM = res.body.match(/var\s+(?:E?intfname)\s*=\s*(?:new\s+Array\s*\(|\[)([\s\S]*?)(?:\)|\])/i);
        const statesM = res.body.match(/var\s+(?:E?intfproto|intfstate)\s*=\s*(?:new\s+Array\s*\(|\[)([\s\S]*?)(?:\)|\])/i);
        if (namesM?.[1]) {
          const names = namesM[1].split(',').map((s) => s.replace(/['"\s]/g, '')).filter(Boolean);
          const states = statesM?.[1] ? statesM[1].split(',').map((s) => s.replace(/['"\s]/g, '')) : [];
          const rows = names
            .map((n, idx) => [String(idx + 1), n, states[idx] || 'N/A'])
            .filter((r) => (what === 'pon' ? /pon/i.test(r[1]) && !/:\d+$/.test(r[1]) : !/pon/i.test(r[1])));
          if (rows.length > 0) return { columns: ['Index', 'Port', 'Status'], rows };
        }
      }
    } else if (what === 'mac') {
      for (const path of ['/macinfo.asp', '/macaddresstable.asp', '/fdb.asp', '/mac.asp']) {
        const res = await h.httpRequest(session.scheme, target.host, target.port, path, {
          headers: session.extraHeaders,
          timeoutMs: toolTimeoutMs,
          cookieJar: session.cookieJar,
        }).catch(() => null);
        if (res?.status === 200) {
          const tbls = h.extractHtmlTables(res.body).filter((t) => t.rows.length > 0);
          if (tbls[0]) {
            return {
              columns: tbls[0].headers.length ? tbls[0].headers : ['Index', 'VLAN', 'MAC', 'Port'],
              rows: tbls[0].rows,
            };
          }
        }
      }
    }
  }

  // --- TBS PON / Uplink ---
  if (isTbsBrand(brand) && (what === 'pon' || what === 'uplink')) {
    const res = await h.httpRequest(session.scheme, target.host, target.port, `/goform/getPortBasicList?${Math.random()}`, {
      headers: session.extraHeaders,
      timeoutMs: toolTimeoutMs,
      cookieJar: session.cookieJar,
    }).catch(() => null);
    try {
      const j = JSON.parse(res?.body || '{}');
      const list = Array.isArray(j?.data) ? j.data : Array.isArray(j) ? j : [];
      const rows = list
        .filter((p: any) => {
          const name = String(p.portName || p.name || '').toLowerCase();
          return what === 'pon' ? name.includes('pon') : !name.includes('pon');
        })
        .map((p: any, idx: number) => [
          String(idx + 1),
          String(p.portName || p.name || idx + 1),
          String(p.linkStatus || p.status || 'N/A'),
          String(p.speed || 'N/A'),
        ]);
      if (rows.length > 0) return { columns: ['Index', 'Port', 'Status', 'Speed'], rows };
    } catch {
      // ignore
    }
  }

  return null;
}

export async function executeBrandDeviceAction(
  session: BrandHttpSession,
  target: OltRequestTarget,
  action: 'save' | 'reboot',
  h: BrandHelpers,
): Promise<{ ok: true; message: string }> {
  const brand = target.brand.toLowerCase();
  const mode = target.mode.toUpperCase();
  const actMs = session.scheme === 'https' ? 12000 : 5000;

  if (isVsolBrand(brand)) {
    if (action === 'save') {
      const res = await h.httpRequest(session.scheme, target.host, target.port, '/action/configsave.html?who=1', {
        headers: session.extraHeaders,
        timeoutMs: actMs,
        cookieJar: session.cookieJar,
      });
      if (res.status >= 400) throw new Error(`VSOL config save failed (HTTP ${res.status})`);
      return { ok: true, message: 'VSOL configuration saved to flash' };
    }
    const body = session.sessionKey ? `SessionKey=${encodeURIComponent(session.sessionKey)}&who=1` : 'who=1';
    const res = await h.httpRequest(session.scheme, target.host, target.port, '/action/reboot.html', {
      method: 'POST',
      headers: { ...session.extraHeaders, 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': String(Buffer.byteLength(body)) },
      body,
      timeoutMs: actMs,
      cookieJar: session.cookieJar,
    });
    if (res.status >= 400) throw new Error(`VSOL reboot failed (HTTP ${res.status})`);
    return { ok: true, message: 'VSOL OLT reboot command sent' };
  }

  if (isHsgqBrand(brand)) {
    const path = action === 'save' ? '/system_save' : '/system_reboot';
    const payload = JSON.stringify({ method: 'set', param: {} });
    const res = await h.httpRequest(session.scheme, target.host, target.port, path, {
      method: 'POST',
      headers: { ...session.extraHeaders, 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(payload)) },
      body: payload,
      timeoutMs: actMs,
      cookieJar: session.cookieJar,
    });
    if (res.status >= 400) throw new Error(`HSGQ ${action} failed (HTTP ${res.status})`);
    return { ok: true, message: `HSGQ ${action} command completed` };
  }

  if (isCdataBrand(brand) && !mode.includes('FD11') && !mode.includes('FD12')) {
    const mod = action === 'save' ? 'sys_config_save' : 'sys_reboot_system';
    const res = await h.httpRequest(session.scheme, target.host, target.port, `/cgi-bin/h.cgi?module=${mod}`, {
      method: 'POST',
      headers: session.extraHeaders,
      timeoutMs: actMs,
      cookieJar: session.cookieJar,
    });
    if (res.status >= 400) throw new Error(`C-Data ${action} failed (HTTP ${res.status})`);
    return { ok: true, message: `C-Data ${action} command sent` };
  }

  if (isBdcomBrand(brand)) {
    const path = action === 'save' ? '/goform/saveall' : '/goform/RebootDevice';
    const res = await h.httpRequest(session.scheme, target.host, target.port, path, {
      method: 'POST',
      headers: session.extraHeaders,
      timeoutMs: actMs,
      cookieJar: session.cookieJar,
    });
    if (res.status >= 400) throw new Error(`BDCOM ${action} failed (HTTP ${res.status})`);
    return { ok: true, message: `BDCOM ${action} command sent` };
  }

  if (isCorelinkBrand(brand) && mode !== 'EPON OLD') {
    const body = action === 'save' ? 'set=save&sysunit=1' : 'set=reboot&sysunit=1';
    const res = await h.httpRequest(session.scheme, target.host, target.port, '/sw.cgi', {
      method: 'POST',
      headers: { ...session.extraHeaders, 'Content-Length': String(Buffer.byteLength(body)) },
      body,
      timeoutMs: actMs,
      cookieJar: session.cookieJar,
    });
    if (res.status >= 400) throw new Error(`Corelink ${action} failed (HTTP ${res.status})`);
    return { ok: true, message: `Corelink ${action} command sent` };
  }

  if (isTbsBrand(brand)) {
    const payload = JSON.stringify(action === 'save' ? { action: 'save' } : { action: 'reboot' });
    const res = await h.httpRequest(session.scheme, target.host, target.port, '/goform/setGlobalConfig', {
      method: 'POST',
      headers: { ...session.extraHeaders, 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(payload)) },
      body: payload,
      timeoutMs: actMs,
      cookieJar: session.cookieJar,
    });
    if (res.status >= 400) throw new Error(`TBS ${action} failed (HTTP ${res.status})`);
    return { ok: true, message: `TBS ${action} command sent` };
  }

  throw new Error(`${target.brand} web panel does not expose a remote ${action} endpoint for ${target.mode}`);
}
