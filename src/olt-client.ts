/* eslint-disable @typescript-eslint/no-explicit-any */
import { createHash } from 'node:crypto';
import dgram from 'node:dgram';
import dns from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import {
  type BrandHelpers,
  executeBrandDeviceAction,
  fetchBrandOnuList,
  fetchBrandOverviewAddons,
  fetchBrandToolTable,
  isBdcomBrand,
  isCdataBrand,
  isCorelinkBrand,
  isDbconeBrand,
  isHsgqBrand,
  isPyhomeBrand,
  isTbsBrand,
  isVsolBrand,
  parseVsolOverviewHtml,
} from './olt-brands';
import {
  type DriverTransport,
  type ExtendedOnuItem,
  buildExtendedOnuInfoRows,
  buildOverviewSummaryFromOnus,
  coalesceOltPoll,
  formatDurationMs,
  isBdponBrandStrict,
  isCorelinkBrandStrict,
  makeOltKey,
  markOltLedgerStale,
  reconcileLiveOnus,
  recordOltError,
  saveOltSnapshot,
} from './drivers/live-collector';
import { handleBdponAction, handleBdponLogin } from './drivers/bdpon-driver';
import { handleCorelinkAction, handleCorelinkLogin } from './drivers/corelink-driver';
import { handleMikrotikAction, handleMikrotikLogin, isMikrotikBrandStrict } from './drivers/mikrotik-driver';

export interface OltRequestTarget {
  host: string;
  ip: string;
  name?: string;
  port: number;
  protocol: string;
  community: string;
  brand: string;
  mode: string;
  type: string;
  username: string;
  password: string;
  force?: boolean;
}

export interface OnuItem {
  k: string;
  id: string;
  ponPort?: string;
  onuId?: string;
  oltName?: string;
  oltIp?: string;
  name: string;
  description?: string;
  mac: string;
  sn?: string;
  status: 'Online' | 'Offline';
  regStatus?: string;
  los?: string;
  dyingGasp?: string;
  distance: string;
  distanceMeters?: number | null;
  rx?: string;
  tx?: string;
  oltRx?: string;
  rxPower?: number | null;
  txPower?: number | null;
  oltRxPower?: number | null;
  signalStatus?: string;
  opticalQuality?: string;
  thresholdProfile?: string;
  temperature?: string;
  voltage?: string;
  biasCurrent?: string;
  vendor?: string;
  model?: string;
  onuType?: string;
  firmware?: string;
  lineProfile?: string;
  srvProfile?: string;
  vlan?: string;
  uptime?: string;
  downtime?: string;
  firstOnline?: string;
  lastOnline?: string;
  lastOffline?: string;
  disconnectTimestamp?: string;
  reconnectionTime?: string;
  disconnectReason?: string;
  disconnectCount?: number;
  losEventCount?: number;
  powerFailureCount?: number;
  rxBandwidth?: string;
  txBandwidth?: string;
  currentDownloadTraffic?: string;
  currentUploadTraffic?: string;
  downloadMbps?: number | null;
  uploadMbps?: number | null;
  lastSeen?: string;
  updatedAt?: string;
  stale?: boolean;
  signalHistorySummary?: any[];
  connectionHistorySummary?: any[];
}

export type OltConnectionStatus =
  | 'Connecting'
  | 'Authenticating'
  | 'Fetching Data'
  | 'Online'
  | 'Offline'
  | 'Timeout'
  | 'Authentication Failed'
  | 'API Unsupported'
  | 'Data Fetch Failed';

export type OltConnectionState =
  | 'IDLE'
  | 'CONNECTING'
  | 'REACHABLE'
  | 'AUTHENTICATING'
  | 'AUTHENTICATED'
  | 'FETCHING_DEVICE_INFO'
  | 'FETCHING_ONU_DATA'
  | 'PARSING_DATA'
  | 'ONLINE'
  | 'RETRYING'
  | 'OFFLINE'
  | 'TIMEOUT'
  | 'AUTH_FAILED'
  | 'API_ERROR';

export interface OltDiagnostics {
  ipPort: string;
  startedAt: string;
  reachability: string;
  httpStatus: string;
  loginRequest: string;
  loginResponse: string;
  loginAttempt: string;
  authResult: string;
  sessionCreated: string;
  deviceInfo: string;
  apiRequest: string;
  onuDataResponse: string;
  parsingResult: string;
  lastUpdatedAt: string;
  errorMessage: string;
  connectionStatus: OltConnectionStatus;
  connectionState: OltConnectionState;
}

export function classifyOltError(errMsg: string): OltConnectionStatus {
  const m = String(errMsg || '');
  if (/timed out|timeout|ETIMEDOUT|aborted/i.test(m)) return 'Timeout';
  if (/authentication|password|rejected|login failed|invalid session|captcha|401|403|requires Username/i.test(m)) {
    return 'Authentication Failed';
  }
  if (/pending firmware|unsupported|does not expose/i.test(m)) return 'API Unsupported';
  if (/html response unexpected|non-JSON|invalid JSON|empty overview|parser? error|ONU.*error|endpoint not found|404/i.test(m)) {
    return 'Data Fetch Failed';
  }
  return 'Offline';
}

export function classifyOltState(status: OltConnectionStatus, errMsg = ''): OltConnectionState {
  if (status === 'Timeout') return 'TIMEOUT';
  if (status === 'Authentication Failed') return 'AUTH_FAILED';
  if (status === 'API Unsupported' || status === 'Data Fetch Failed') return 'API_ERROR';
  if (/ECONNREFUSED|ENOTFOUND|EHOSTUNREACH|ENETUNREACH|Cannot resolve|Blocked/i.test(errMsg)) return 'OFFLINE';
  return 'OFFLINE';
}

export function createDiagnostics(host: string, port: number, protocol = 'HTTP'): OltDiagnostics {
  return {
    ipPort: `${host}:${port} (${protocol})`,
    startedAt: new Date().toISOString(),
    reachability: 'In Progress',
    httpStatus: 'Pending',
    loginRequest: 'Pending',
    loginResponse: 'Pending',
    loginAttempt: 'Pending',
    authResult: 'Pending',
    sessionCreated: 'Pending',
    deviceInfo: 'Pending',
    apiRequest: 'Pending',
    onuDataResponse: 'Pending',
    parsingResult: 'Pending',
    lastUpdatedAt: '',
    errorMessage: '',
    connectionStatus: 'Connecting',
    connectionState: 'CONNECTING',
  };
}

function probeTcpReachability(host: string, port: number, timeoutMs = 4500): Promise<number> {
  return new Promise((resolve, reject) => {
    const start = performance.now();
    const socket = net.createConnection({ host, port });
    let settled = false;
    const done = (err?: Error) => {
      if (settled) return;
      settled = true;
      const elapsed = Math.max(1, Math.round(performance.now() - start));
      socket.destroy();
      if (err) reject(err);
      else resolve(elapsed);
    };
    socket.setTimeout(timeoutMs);
    socket.on('connect', () => done());
    socket.on('timeout', () => done(new Error(`TCP connection to ${host}:${port} timed out (${Math.round(timeoutMs / 1000)}s)`)));
    socket.on('error', (err) => done(err));
  });
}

export interface NexSyncSource {
  id?: string;
  name?: string;
  kind: 'mikrotik' | 'portal' | string;
  api?: string;
  vendor?: string;
  host: string;
  port?: string | number;
  user?: string;
  pw?: string;
  advPw?: string;
  descOption?: string;
  nameFrom?: string;
  loginUrl?: string;
  customerListUrl?: string;
  delayMs?: number;
}

export interface NexSyncSubscriber {
  mac: string;
  username: string;
  clientName: string;
  displayName: string;
  phone?: string;
  package?: string;
  address?: string;
  status?: string;
  source?: string;
}

const HOST_REGEX = /^[a-zA-Z0-9.:-]{1,253}$/;

export function isDemoTarget(input: { ip?: unknown; host?: unknown; brand?: unknown }): boolean {
  const ip = String(input?.ip || input?.host || '').trim().toLowerCase();
  const brand = String(input?.brand || '').trim().toLowerCase();
  return ip === 'demo.local' || brand === 'demo';
}

function isBlockedIpAddress(rawIp: string): boolean {
  const ip = rawIp.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!ip) return true;
  if (ip === '::' || ip === '::1' || ip.startsWith('fe80:') || ip.startsWith('::ffff:127.')) {
    return true;
  }
  const v4 = ip.startsWith('::ffff:') ? ip.slice(7) : ip;
  const parts = v4.split('.');
  if (parts.length === 4 && parts.every((p) => /^\d+$/.test(p))) {
    const a = Number(parts[0]);
    const b = Number(parts[1]);
    if (a === 0 || a === 127) return true; // Unspecified / Loopback
    if (a === 169 && b === 254) return true; // Link-local / Cloud metadata
    if (a >= 224) return true; // Multicast / Reserved
  }
  return false;
}

export async function validateSafeTargetHost(rawHostInput: string): Promise<string> {
  let host = String(rawHostInput || '').trim();
  host = host.replace(/^https?:\/\//i, '').split('/')[0].trim();
  // Strip optional :port only if IPv4/hostname (not bare IPv6)
  if (host.includes(':') && !host.startsWith('[') && (host.match(/:/g) || []).length === 1) {
    host = host.split(':')[0].trim();
  }
  host = host.replace(/^\[|\]$/g, '');

  if (!host || !HOST_REGEX.test(host) || host.startsWith('-')) {
    throw new Error('Invalid OLT or server host address');
  }
  const lower = host.toLowerCase();
  if (
    lower === 'localhost' ||
    lower.endsWith('.localhost') ||
    lower === 'metadata' ||
    lower === 'metadata.google.internal' ||
    lower.endsWith('.internal')
  ) {
    throw new Error(`Blocked restricted host target: ${host}`);
  }
  if (net.isIP(host)) {
    if (isBlockedIpAddress(host)) {
      throw new Error(`Blocked loopback/metadata IP address: ${host}`);
    }
    return host;
  }
  try {
    const resolved = await dns.lookup(host);
    if (!resolved?.address || isBlockedIpAddress(resolved.address)) {
      throw new Error(`Hostname resolves to a blocked address: ${host}`);
    }
  } catch (err: any) {
    if (String(err?.message || '').includes('Blocked')) throw err;
    throw new Error(`Cannot resolve host "${host}": ${err?.message || 'DNS error'}`);
  }
  return host;
}

export function normalizeTarget(body: any): OltRequestTarget {
  const rawHost = String(body?.ip || body?.host || '').trim();
  const protocol =
    /^https:\/\//i.test(rawHost) && !body?.protocol
      ? 'HTTPS'
      : /^http:\/\//i.test(rawHost) && !body?.protocol
        ? 'HTTP'
        : String(body?.protocol || 'HTTP').trim();
  const upperProto = protocol.toUpperCase();
  const defaultPort =
    upperProto === 'HTTPS'
      ? 443
      : upperProto === 'SNMP'
        ? 161
        : upperProto === 'TELNET'
          ? 23
          : upperProto === 'SSH'
            ? 22
            : 80;

  // Check if host input itself embeds :port (e.g. "103.199.108.218:4443")
  const hostNoScheme = rawHost.replace(/^https?:\/\//i, '').split('/')[0].trim();
  let embeddedPort: number | null = null;
  if (
    hostNoScheme.includes(':') &&
    !hostNoScheme.startsWith('[') &&
    (hostNoScheme.match(/:/g) || []).length === 1
  ) {
    const p = Number(hostNoScheme.split(':')[1]);
    if (Number.isFinite(p) && p >= 1 && p <= 65535) embeddedPort = Math.round(p);
  }

  const parsedPort = Number(body?.port);
  const explicitNonDefaultPort =
    Number.isFinite(parsedPort) &&
    parsedPort >= 1 &&
    parsedPort <= 65535 &&
    parsedPort !== defaultPort
      ? Math.round(parsedPort)
      : null;

  const port =
    explicitNonDefaultPort ??
    embeddedPort ??
    (Number.isFinite(parsedPort) && parsedPort >= 1 && parsedPort <= 65535
      ? Math.round(parsedPort)
      : defaultPort);

  return {
    host: rawHost,
    ip: rawHost,
    name: String(body?.name || body?.oltName || '').trim() || undefined,
    port,
    protocol: protocol || 'HTTP',
    community: String(body?.community || 'public').trim() || 'public',
    brand: String(body?.brand || 'Generic').trim() || 'Generic',
    mode: String(body?.mode || body?.type || 'EPON').trim() || 'EPON',
    type: String(body?.type || body?.mode || 'EPON').trim() || 'EPON',
    username: String(body?.username || '').trim(),
    password: String(body?.password || ''),
    force: Boolean(body?.force),
  };
}

export function normalizeMac(raw: unknown): string {
  const hex = String(raw || '')
    .toLowerCase()
    .replace(/[^0-9a-f]/g, '');
  if (hex.length === 12) {
    return hex.match(/../g)!.join(':');
  }
  return String(raw || '').trim();
}

function formatMacBytes(buf: Buffer): string {
  if (!buf || buf.length < 6) return '';
  const slice = buf.subarray(0, 6);
  if (slice.every((b) => b === 0)) return '';
  return [...slice].map((b) => b.toString(16).padStart(2, '0')).join(':');
}

/* ============================================================================
 * Pure-TypeScript SNMP v1 / v2c BER Engine over UDP (node:dgram)
 * ========================================================================== */

interface SnmpVarBind {
  oid: string;
  tag: number;
  value: string | number | Buffer | null;
}

function encodeBerLength(len: number): Buffer {
  if (len < 0x80) return Buffer.from([len]);
  const bytes: number[] = [];
  let rem = len;
  while (rem > 0) {
    bytes.unshift(rem & 0xff);
    rem >>= 8;
  }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

function wrapTlv(tag: number, content: Buffer): Buffer {
  return Buffer.concat([Buffer.from([tag]), encodeBerLength(content.length), content]);
}

function encodeInt(num: number): Buffer {
  let n = Math.trunc(num);
  if (n === 0) return wrapTlv(0x02, Buffer.from([0]));
  const bytes: number[] = [];
  const neg = n < 0;
  if (neg) n = -n;
  while (n > 0) {
    bytes.unshift(n & 0xff);
    n = Math.floor(n / 256);
  }
  if (!neg && (bytes[0] & 0x80) !== 0) {
    bytes.unshift(0);
  }
  if (neg) {
    // two's complement
    let carry = 1;
    for (let i = bytes.length - 1; i >= 0; i--) {
      const inverted = (~bytes[i] & 0xff) + carry;
      bytes[i] = inverted & 0xff;
      carry = inverted >> 8;
    }
    if ((bytes[0] & 0x80) === 0) bytes.unshift(0xff);
  }
  return wrapTlv(0x02, Buffer.from(bytes));
}

function encodeOctetString(str: string | Buffer): Buffer {
  const b = typeof str === 'string' ? Buffer.from(str, 'utf8') : str;
  return wrapTlv(0x04, b);
}

function encodeOid(oidStr: string): Buffer {
  const nums = oidStr
    .replace(/^\.+/, '')
    .split('.')
    .map((x) => Number(x))
    .filter((n) => Number.isFinite(n) && n >= 0);
  if (nums.length < 2) throw new Error(`Invalid OID: ${oidStr}`);
  const out: number[] = [nums[0] * 40 + nums[1]];
  for (let i = 2; i < nums.length; i++) {
    let val = nums[i];
    if (val < 128) {
      out.push(val);
    } else {
      const sub: number[] = [];
      sub.unshift(val & 0x7f);
      val >>= 7;
      while (val > 0) {
        sub.unshift((val & 0x7f) | 0x80);
        val >>= 7;
      }
      out.push(...sub);
    }
  }
  return wrapTlv(0x06, Buffer.from(out));
}

function buildSnmpPacket(
  version: 0 | 1,
  community: string,
  pduTag: number,
  requestId: number,
  oids: { oid: string; value?: { type: 'int' | 'str'; val: number | string } }[],
  nonRepeaters = 0,
  maxRepetitions = 20,
): Buffer {
  const varBinds = Buffer.concat(
    oids.map((item) => {
      let valBuf: Buffer = Buffer.from([0x05, 0x00]); // NULL
      if (item.value) {
        valBuf =
          item.value.type === 'int'
            ? encodeInt(Number(item.value.val))
            : encodeOctetString(String(item.value.val));
      }
      return wrapTlv(0x30, Buffer.concat([encodeOid(item.oid), valBuf]));
    }),
  );
  const pduBody = Buffer.concat([
    encodeInt(requestId),
    encodeInt(pduTag === 0xa5 ? nonRepeaters : 0),
    encodeInt(pduTag === 0xa5 ? maxRepetitions : 0),
    wrapTlv(0x30, varBinds),
  ]);
  return wrapTlv(
    0x30,
    Buffer.concat([
      encodeInt(version),
      encodeOctetString(community),
      wrapTlv(pduTag, pduBody),
    ]),
  );
}

function readTlv(buf: Buffer, offset: number): { tag: number; content: Buffer; next: number } {
  if (offset >= buf.length) throw new Error('Truncated BER TLV');
  const tag = buf[offset];
  const lenByte = buf[offset + 1];
  let length = 0;
  let contentStart = offset + 2;
  if (lenByte === undefined) throw new Error('Truncated BER length');
  if ((lenByte & 0x80) === 0) {
    length = lenByte;
  } else {
    const numOctets = lenByte & 0x7f;
    if (numOctets === 0 || contentStart + numOctets > buf.length) {
      throw new Error('Invalid BER length octets');
    }
    for (let i = 0; i < numOctets; i++) {
      length = length * 256 + buf[contentStart + i];
    }
    contentStart += numOctets;
  }
  const end = contentStart + length;
  if (end > buf.length) throw new Error('Truncated BER payload');
  return { tag, content: buf.subarray(contentStart, end), next: end };
}

function decodeInt(content: Buffer, signed = true): number {
  if (content.length === 0) return 0;
  let val = signed && (content[0] & 0x80) !== 0 ? -1 : 0;
  for (const byte of content) {
    val = val * 256 + byte;
  }
  return val;
}

function decodeOid(content: Buffer): string {
  if (content.length === 0) return '';
  const first = content[0];
  const parts: number[] = [Math.floor(first / 40), first % 40];
  let acc = 0;
  for (let i = 1; i < content.length; i++) {
    const b = content[i];
    acc = (acc << 7) | (b & 0x7f);
    if ((b & 0x80) === 0) {
      parts.push(acc);
      acc = 0;
    }
  }
  return parts.join('.');
}

function decodeValue(tag: number, content: Buffer): string | number | Buffer | null {
  switch (tag) {
    case 0x02:
      return decodeInt(content, true);
    case 0x41: // Counter32
    case 0x42: // Gauge32
    case 0x43: // TimeTicks
    case 0x46: // Counter64
      return decodeInt(content, false);
    case 0x04: {
      // Printable ASCII vs binary MAC/hex buffer
      const isPrintable = [...content].every(
        (b) => (b >= 32 && b <= 126) || b === 9 || b === 10 || b === 13,
      );
      return isPrintable ? content.toString('utf8').trim() : Buffer.from(content);
    }
    case 0x06:
      return decodeOid(content);
    case 0x40:
      return content.length === 4 ? [...content].join('.') : content.toString('hex');
    case 0x05:
    case 0x80:
    case 0x81:
    case 0x82:
      return null;
    default:
      return Buffer.from(content);
  }
}

function parseSnmpResponse(buf: Buffer): {
  requestId: number;
  errorStatus: number;
  errorIndex: number;
  varBinds: SnmpVarBind[];
} {
  const top = readTlv(buf, 0);
  if (top.tag !== 0x30) throw new Error('Invalid SNMP response wrapper');
  const verTlv = readTlv(top.content, 0);
  const commTlv = readTlv(top.content, verTlv.next);
  const pduTlv = readTlv(top.content, commTlv.next);

  const reqTlv = readTlv(pduTlv.content, 0);
  const errStTlv = readTlv(pduTlv.content, reqTlv.next);
  const errIdxTlv = readTlv(pduTlv.content, errStTlv.next);
  const listTlv = readTlv(pduTlv.content, errIdxTlv.next);

  const varBinds: SnmpVarBind[] = [];
  let pos = 0;
  while (pos < listTlv.content.length) {
    const vb = readTlv(listTlv.content, pos);
    const oidTlv = readTlv(vb.content, 0);
    const valTlv = readTlv(vb.content, oidTlv.next);
    varBinds.push({
      oid: decodeOid(oidTlv.content),
      tag: valTlv.tag,
      value: decodeValue(valTlv.tag, valTlv.content),
    });
    pos = vb.next;
  }

  return {
    requestId: decodeInt(reqTlv.content, true),
    errorStatus: decodeInt(errStTlv.content, true),
    errorIndex: decodeInt(errIdxTlv.content, true),
    varBinds,
  };
}

function sendSnmpUdp(
  host: string,
  port: number,
  packet: Buffer,
  expectedReqId: number,
  timeoutMs = 2200,
): Promise<ReturnType<typeof parseSnmpResponse>> {
  return new Promise((resolve, reject) => {
    const sock = dgram.createSocket(net.isIPv6(host) ? 'udp6' : 'udp4');
    let finished = false;
    const timer = setTimeout(() => {
      if (finished) return;
      finished = true;
      try {
        sock.close();
      } catch {
        // ignore
      }
      reject(new Error(`SNMP request to ${host}:${port} timed out`));
    }, timeoutMs);

    sock.on('error', (err) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      try {
        sock.close();
      } catch {
        // ignore
      }
      reject(err);
    });

    sock.on('message', (msg) => {
      try {
        const parsed = parseSnmpResponse(msg);
        if (parsed.requestId !== expectedReqId) return;
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        try {
          sock.close();
        } catch {
          // ignore
        }
        resolve(parsed);
      } catch {
        // ignore malformed packets not matching request
      }
    });

    sock.send(packet, port, host, (err) => {
      if (err && !finished) {
        finished = true;
        clearTimeout(timer);
        try {
          sock.close();
        } catch {
          // ignore
        }
        reject(err);
      }
    });
  });
}

let reqSeq = 1000;
function nextReqId(): number {
  reqSeq = (reqSeq + 1) & 0x7fffffff;
  if (reqSeq === 0) reqSeq = 1;
  return reqSeq;
}

async function snmpGet(
  host: string,
  port: number,
  community: string,
  oids: string[],
  timeoutMs = 2200,
): Promise<SnmpVarBind[]> {
  for (const version of [1, 0] as const) {
    const reqId = nextReqId();
    const pkt = buildSnmpPacket(
      version,
      community,
      0xa0,
      reqId,
      oids.map((oid) => ({ oid })),
    );
    try {
      const resp = await sendSnmpUdp(host, port, pkt, reqId, timeoutMs);
      if (resp.errorStatus !== 0 && version === 1 && oids.length > 1) {
        // Fallback per-OID if agent rejected batch get
        const results: SnmpVarBind[] = [];
        for (const oid of oids) {
          try {
            const single = await snmpGet(host, port, community, [oid], timeoutMs);
            if (single[0]) results.push(single[0]);
          } catch {
            // skip missing OID
          }
        }
        return results;
      }
      return resp.varBinds;
    } catch (err) {
      if (version === 0) throw err;
    }
  }
  return [];
}

async function snmpWalk(
  host: string,
  port: number,
  community: string,
  baseOid: string,
  maxRows = 512,
  timeoutMs = 2000,
): Promise<SnmpVarBind[]> {
  const results: SnmpVarBind[] = [];
  let cursor = baseOid;
  let useBulk = true;

  for (let iter = 0; iter < maxRows; iter++) {
    const reqId = nextReqId();
    const pduTag = useBulk ? 0xa5 : 0xa1;
    let pkt = buildSnmpPacket(1, community, pduTag, reqId, [{ oid: cursor }], 0, 16);
    let resp: ReturnType<typeof parseSnmpResponse>;
    try {
      resp = await sendSnmpUdp(host, port, pkt, reqId, timeoutMs);
    } catch (err) {
      if (useBulk && results.length === 0) {
        // Some OLT SNMPv1 agents drop GetBulk; retry with v1 GetNext
        useBulk = false;
        const r2 = nextReqId();
        pkt = buildSnmpPacket(0, community, 0xa1, r2, [{ oid: cursor }]);
        resp = await sendSnmpUdp(host, port, pkt, r2, timeoutMs);
      } else {
        if (results.length > 0) break;
        throw err;
      }
    }

    if (resp.errorStatus !== 0 || resp.varBinds.length === 0) break;

    let added = false;
    for (const vb of resp.varBinds) {
      if (vb.tag === 0x82 || vb.tag === 0x80 || vb.tag === 0x81) {
        added = false;
        break;
      }
      if (!vb.oid.startsWith(`${baseOid}.`) && vb.oid !== baseOid) {
        added = false;
        break;
      }
      if (vb.oid === cursor) {
        added = false;
        break;
      }
      results.push(vb);
      cursor = vb.oid;
      added = true;
      if (results.length >= maxRows) break;
    }
    if (!added || results.length >= maxRows) break;
  }

  return results;
}

async function snmpSet(
  host: string,
  port: number,
  community: string,
  oid: string,
  val: { type: 'int' | 'str'; val: number | string },
  timeoutMs = 2500,
): Promise<boolean> {
  for (const version of [1, 0] as const) {
    const reqId = nextReqId();
    const pkt = buildSnmpPacket(version, community, 0xa3, reqId, [{ oid, value: val }]);
    const resp = await sendSnmpUdp(host, port, pkt, reqId, timeoutMs);
    if (resp.errorStatus === 0) return true;
  }
  return false;
}

function vbAsString(v: SnmpVarBind | undefined): string {
  if (!v || v.value === null) return '';
  if (Buffer.isBuffer(v.value)) {
    const mac = formatMacBytes(v.value);
    if (mac && v.value.length === 6) return mac;
    return v.value.toString('utf8').replace(/\0/g, '').trim();
  }
  return String(v.value).trim();
}

function isInvalidUptimeOrDuration(raw: unknown): boolean {
  const s = String(raw || '').trim();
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

function vbAsNumber(v: SnmpVarBind | undefined): number | null {
  if (!v || v.value === null) return null;
  if (typeof v.value === 'number' && Number.isFinite(v.value)) return v.value;
  const rawStr = Buffer.isBuffer(v.value)
    ? v.value.toString('utf8').replace(/\0/g, '').trim()
    : String(v.value).trim();
  if (!rawStr) return null;
  if (/^(?:[0-9a-f]{2}[:.-]){5}[0-9a-f]{2}$/i.test(rawStr)) return null;
  const direct = Number(rawStr);
  if (Number.isFinite(direct)) return direct;
  const parenDbm = rawStr.match(/\(\s*([+-]?\d+(?:\.\d+)?)\s*dBm\s*\)/i);
  if (parenDbm) {
    const n = Number(parenDbm[1]);
    if (Number.isFinite(n)) return n;
  }
  const unitNum = rawStr.match(/^([+-]?\d+(?:\.\d+)?)\s*(?:dBm|mW|uW|km|m|°?C|C|V|mA|%|kbps|mbps|bps)?$/i);
  if (unitNum) {
    const n = Number(unitNum[1]);
    if (Number.isFinite(n)) {
      return /km$/i.test(rawStr) ? n * 1000 : n;
    }
  }
  return null;
}

function parseVendorRxDbm(raw: number | null, brand: string): string {
  if (raw === null || !Number.isFinite(raw)) return '-';
  const b = brand.toLowerCase();
  if (raw === 0 || raw === -32768 || raw === 2147483647 || raw === -65535) return '-';
  let dbm = raw;
  if (Math.abs(raw) > 500) {
    // 0.01 dBm or 0.001 dBm or uW
    if (raw > 0 && raw < 2000 && !b.includes('huawei')) {
      // milliwatt / microwatt conversion if positive 0.1uW
      dbm = 10 * Math.log10(raw / 10000);
    } else if (Math.abs(raw) > 5000) {
      dbm = raw / 1000;
    } else {
      dbm = raw / 100;
    }
  } else if (Math.abs(raw) > 60) {
    dbm = raw / 10;
  }
  if (!Number.isFinite(dbm) || dbm < -60 || dbm > 20) return '-';
  return `${dbm.toFixed(2)} dBm`;
}

function formatDistance(raw: number | null): string {
  if (raw === null || !Number.isFinite(raw) || raw < 0 || raw > 100000) return '-';
  return `${Math.round(raw)} m`;
}

/* Vendor Enterprise MIB Tree Definitions for ONU discovery via SNMP */
interface VendorMibSpec {
  name: string;
  sysNameOids?: string[];
  cpuOids?: string[];
  memOids?: string[];
  onuMacOid: string;
  onuNameOid?: string;
  onuStatusOid: string;
  onuStatusOnlineValues: number[];
  onuDistanceOid?: string;
  onuRxOid?: string;
  onuTxOid?: string;
  onuTempOid?: string;
  onuVoltOid?: string;
  onuUptimeOid?: string;
  onuReasonOid?: string;
  onuRxBwOid?: string;
  onuTxBwOid?: string;
  onuRebootOid?: string;
  onuRebootVal?: number;
  onuDeleteOid?: string;
  onuDeleteVal?: number;
  formatId: (suffix: string, mac?: string) => string;
}

const VENDOR_MIBS: VendorMibSpec[] = [
  {
    name: 'VSOL-EPON',
    cpuOids: ['1.3.6.1.4.1.37950.1.1.5.10.12.1.0', '1.3.6.1.4.1.37950.1.1.5.10.12.1'],
    memOids: ['1.3.6.1.4.1.37950.1.1.5.10.12.2.0', '1.3.6.1.4.1.37950.1.1.5.10.12.2'],
    onuMacOid: '1.3.6.1.4.1.37950.1.1.5.12.1.12.1.6',
    onuNameOid: '1.3.6.1.4.1.37950.1.1.5.12.1.12.1.10',
    onuStatusOid: '1.3.6.1.4.1.37950.1.1.5.12.1.12.1.5',
    onuStatusOnlineValues: [1, 3],
    onuDistanceOid: '1.3.6.1.4.1.37950.1.1.5.12.1.12.1.11',
    onuRxOid: '1.3.6.1.4.1.37950.1.1.5.12.2.1.8.1.7',
    onuTxOid: '1.3.6.1.4.1.37950.1.1.5.12.2.1.8.1.6',
    onuTempOid: '1.3.6.1.4.1.37950.1.1.5.12.2.1.8.1.3',
    onuVoltOid: '1.3.6.1.4.1.37950.1.1.5.12.2.1.8.1.4',
    onuRebootOid: '1.3.6.1.4.1.37950.1.1.5.12.1.12.1.8',
    onuRebootVal: 1,
    formatId: (suffix) => {
      const p = suffix.split('.');
      return p.length >= 2 ? `EPON0/${p[0]}:${p[1]}` : `EPON0/1:${suffix}`;
    },
  },
  {
    name: 'VSOL-GPON',
    cpuOids: ['1.3.6.1.4.1.37950.1.1.6.10.1.1.0'],
    memOids: ['1.3.6.1.4.1.37950.1.1.6.10.1.2.0'],
    onuMacOid: '1.3.6.1.4.1.37950.1.1.6.12.1.1.1.5',
    onuNameOid: '1.3.6.1.4.1.37950.1.1.6.12.1.1.1.14',
    onuStatusOid: '1.3.6.1.4.1.37950.1.1.6.12.1.1.1.4',
    onuStatusOnlineValues: [1, 3],
    onuDistanceOid: '1.3.6.1.4.1.37950.1.1.6.12.1.1.1.9',
    onuRxOid: '1.3.6.1.4.1.37950.1.1.6.12.2.1.1.7',
    onuTxOid: '1.3.6.1.4.1.37950.1.1.6.12.2.1.1.6',
    onuTempOid: '1.3.6.1.4.1.37950.1.1.6.12.2.1.1.3',
    onuVoltOid: '1.3.6.1.4.1.37950.1.1.6.12.2.1.1.4',
    formatId: (suffix) => {
      const p = suffix.split('.');
      return p.length >= 2 ? `GPON0/${p[0]}:${p[1]}` : `GPON0/1:${suffix}`;
    },
  },
  {
    name: 'BDCOM-EPON',
    cpuOids: ['1.3.6.1.4.1.3320.9.109.1.1.1.1.3.1', '1.3.6.1.4.1.3320.9.109.1.1.1.1.3'],
    memOids: ['1.3.6.1.4.1.3320.9.109.1.1.1.1.5.1'],
    onuMacOid: '1.3.6.1.4.1.3320.101.10.1.1.3',
    onuNameOid: '1.3.6.1.4.1.3320.101.10.1.1.17',
    onuStatusOid: '1.3.6.1.4.1.3320.101.10.1.1.26',
    onuStatusOnlineValues: [1, 3],
    onuDistanceOid: '1.3.6.1.4.1.3320.101.10.1.1.27',
    onuRxOid: '1.3.6.1.4.1.3320.101.108.1.1.5',
    onuTxOid: '1.3.6.1.4.1.3320.101.108.1.1.6',
    onuTempOid: '1.3.6.1.4.1.3320.101.108.1.1.2',
    onuVoltOid: '1.3.6.1.4.1.3320.101.108.1.1.3',
    onuUptimeOid: '1.3.6.1.4.1.3320.101.10.1.1.80',
    onuReasonOid: '1.3.6.1.4.1.3320.101.10.1.1.28',
    onuRebootOid: '1.3.6.1.4.1.3320.101.10.1.1.29',
    onuRebootVal: 1,
    formatId: (suffix) => `EPON0/${suffix}`,
  },
  {
    name: 'CDATA-FD',
    cpuOids: ['1.3.6.1.4.1.17409.2.3.1.2.1.1.4.1', '1.3.6.1.4.1.34592.1.3.1.1.3.1.0'],
    memOids: ['1.3.6.1.4.1.17409.2.3.1.2.1.1.5.1'],
    onuMacOid: '1.3.6.1.4.1.17409.2.3.4.1.1.7',
    onuNameOid: '1.3.6.1.4.1.17409.2.3.4.1.1.2',
    onuStatusOid: '1.3.6.1.4.1.17409.2.3.4.1.1.8',
    onuStatusOnlineValues: [1],
    onuDistanceOid: '1.3.6.1.4.1.17409.2.3.4.1.1.15',
    onuRxOid: '1.3.6.1.4.1.17409.2.3.4.2.1.4',
    onuTxOid: '1.3.6.1.4.1.17409.2.3.4.2.1.5',
    onuTempOid: '1.3.6.1.4.1.17409.2.3.4.2.1.2',
    onuVoltOid: '1.3.6.1.4.1.17409.2.3.4.2.1.3',
    onuUptimeOid: '1.3.6.1.4.1.17409.2.3.4.1.1.18',
    onuRebootOid: '1.3.6.1.4.1.17409.2.3.4.1.1.17',
    onuRebootVal: 1,
    formatId: (suffix) => `PON0/${suffix}`,
  },
  {
    name: 'HUAWEI-GPON',
    cpuOids: ['1.3.6.1.4.1.2011.6.3.5.1.1.2'],
    memOids: ['1.3.6.1.4.1.2011.6.3.5.1.1.3'],
    onuMacOid: '1.3.6.1.4.1.2011.6.128.1.1.2.43.1.3',
    onuNameOid: '1.3.6.1.4.1.2011.6.128.1.1.2.43.1.9',
    onuStatusOid: '1.3.6.1.4.1.2011.6.128.1.1.2.46.1.15',
    onuStatusOnlineValues: [1],
    onuDistanceOid: '1.3.6.1.4.1.2011.6.128.1.1.2.46.1.20',
    onuRxOid: '1.3.6.1.4.1.2011.6.128.1.1.2.51.1.4',
    onuTxOid: '1.3.6.1.4.1.2011.6.128.1.1.2.51.1.3',
    onuTempOid: '1.3.6.1.4.1.2011.6.128.1.1.2.51.1.1',
    onuVoltOid: '1.3.6.1.4.1.2011.6.128.1.1.2.51.1.5',
    onuReasonOid: '1.3.6.1.4.1.2011.6.128.1.1.2.46.1.24',
    onuRebootOid: '1.3.6.1.4.1.2011.6.128.1.1.2.46.1.2',
    onuRebootVal: 1,
    formatId: (suffix) => {
      const p = suffix.split('.');
      return p.length >= 2 ? `GPON ${p.slice(-2).join(':')}` : `GPON ${suffix}`;
    },
  },
  {
    name: 'ZTE-GPON',
    cpuOids: ['1.3.6.1.4.1.3902.1015.2.1.1.3.1.9'],
    memOids: ['1.3.6.1.4.1.3902.1015.2.1.1.3.1.11'],
    onuMacOid: '1.3.6.1.4.1.3902.1012.3.28.1.1.5',
    onuNameOid: '1.3.6.1.4.1.3902.1012.3.28.1.1.2',
    onuStatusOid: '1.3.6.1.4.1.3902.1012.3.28.2.1.4',
    onuStatusOnlineValues: [1, 3],
    onuDistanceOid: '1.3.6.1.4.1.3902.1012.3.11.4.1.2',
    onuRxOid: '1.3.6.1.4.1.3902.1012.3.50.12.1.1.10',
    onuTxOid: '1.3.6.1.4.1.3902.1012.3.50.12.1.1.14',
    onuTempOid: '1.3.6.1.4.1.3902.1012.3.50.12.1.1.19',
    onuVoltOid: '1.3.6.1.4.1.3902.1012.3.50.12.1.1.17',
    onuReasonOid: '1.3.6.1.4.1.3902.1012.3.28.2.1.7',
    formatId: (suffix) => {
      const p = suffix.split('.');
      return p.length >= 2 ? `GPON ${p.slice(-2).join(':')}` : `GPON ${suffix}`;
    },
  },
];

function selectVendorMibs(brand: string, mode: string, sysDescr = '', sysObjectId = ''): VendorMibSpec[] {
  const hint = `${brand} ${mode} ${sysDescr} ${sysObjectId}`.toLowerCase();
  const compact = hint.replace(/[^a-z0-9]+/g, '');
  const prioritized = [...VENDOR_MIBS].sort((a, b) => {
    const score = (m: VendorMibSpec) => {
      let s = 0;
      if ((compact.includes('vsol') || compact.includes('hsgq') || compact.includes('aveis') || compact.includes('syrotech')) && m.name.startsWith('VSOL')) s += 10;
      if ((compact.includes('bdcom') || compact.includes('bdpon') || compact.includes('corelink') || compact.includes('dbc') || compact.includes('dbcone') || compact.includes('airmedia')) && m.name.startsWith('BDCOM')) s += 10;
      if ((compact.includes('cdata') || compact.includes('ecom') || compact.includes('lightx') || compact.includes('richerlink')) && m.name.startsWith('CDATA')) s += 10;
      if (compact.includes('huawei') && m.name.startsWith('HUAWEI')) s += 10;
      if (compact.includes('zte') && m.name.startsWith('ZTE')) s += 10;
      if (hint.includes('gpon') && m.name.includes('GPON')) s += 5;
      if (hint.includes('epon') && m.name.includes('EPON')) s += 5;
      return s;
    };
    return score(b) - score(a);
  });
  return prioritized;
}


function enrichOnusWithRealtimeTracker(target: OltRequestTarget, onus: OnuItem[]): OnuItem[] {
  return reconcileLiveOnus(
    {
      host: target.host,
      port: target.port,
      brand: target.brand,
      name: target.name,
      mode: target.mode,
    },
    onus as ExtendedOnuItem[],
  ) as OnuItem[];
}

function buildOnuMetricsMap(onus: OnuItem[]): Record<string, Partial<OnuItem>> {
  const metrics: Record<string, Partial<OnuItem>> = {};
  for (const o of onus) {
    metrics[o.k] = {
      status: o.status,
      regStatus: o.regStatus,
      los: o.los,
      dyingGasp: o.dyingGasp,
      oltName: o.oltName,
      oltIp: o.oltIp,
      ponPort: o.ponPort,
      rx: o.rx || 'Not Supported',
      tx: o.tx || 'Not Supported',
      oltRx: o.oltRx || 'Not Supported',
      rxPower: o.rxPower ?? null,
      txPower: o.txPower ?? null,
      oltRxPower: o.oltRxPower ?? null,
      signalStatus: o.signalStatus,
      opticalQuality: o.opticalQuality,
      thresholdProfile: o.thresholdProfile,
      temperature: o.temperature || 'Not Supported',
      voltage: o.voltage || 'Not Supported',
      biasCurrent: o.biasCurrent || 'Not Supported',
      vendor: o.vendor || 'Not Supported',
      model: o.model || 'Not Supported',
      onuType: o.onuType || 'Not Supported',
      firmware: o.firmware || 'Not Supported',
      lineProfile: o.lineProfile || 'Not Supported',
      srvProfile: o.srvProfile || 'Not Supported',
      vlan: o.vlan || 'Not Supported',
      distance: o.distance || 'Unsupported',
      distanceMeters: o.distanceMeters ?? null,
      uptime: o.uptime || 'Data Unavailable',
      downtime: o.downtime || 'Data Unavailable',
      firstOnline: o.firstOnline || 'Data Unavailable',
      lastOnline: o.lastOnline || 'Data Unavailable',
      lastOffline: o.lastOffline || 'Data Unavailable',
      disconnectTimestamp: o.disconnectTimestamp || 'Data Unavailable',
      reconnectionTime: o.reconnectionTime || 'Data Unavailable',
      disconnectReason: o.disconnectReason || 'None',
      disconnectCount: o.disconnectCount ?? 0,
      losEventCount: o.losEventCount ?? 0,
      powerFailureCount: o.powerFailureCount ?? 0,
      rxBandwidth: o.rxBandwidth || 'Not Supported',
      txBandwidth: o.txBandwidth || 'Not Supported',
      currentDownloadTraffic: o.currentDownloadTraffic || o.rxBandwidth || 'Not Supported',
      currentUploadTraffic: o.currentUploadTraffic || o.txBandwidth || 'Not Supported',
      downloadMbps: o.downloadMbps ?? null,
      uploadMbps: o.uploadMbps ?? null,
      lastSeen: o.lastSeen || 'Data Unavailable',
      updatedAt: o.updatedAt,
      signalHistorySummary: o.signalHistorySummary,
      connectionHistorySummary: o.connectionHistorySummary,
      name: o.name,
      description: o.description,
      mac: o.mac,
      sn: o.sn,
    };
  }
  return metrics;
}

async function snmpPollOverviewAndIfaces(target: OltRequestTarget) {
  const sysOids = [
    '1.3.6.1.2.1.1.1.0', // sysDescr
    '1.3.6.1.2.1.1.2.0', // sysObjectID
    '1.3.6.1.2.1.1.3.0', // sysUpTime
    '1.3.6.1.2.1.1.5.0', // sysName
  ];
  const sysRes = await snmpGet(target.host, target.port, target.community, sysOids, 2500);
  if (sysRes.length === 0) {
    throw new Error(`No SNMP response from ${target.host}:${target.port} (check IP, port 161, and community)`);
  }

  const byOid = new Map(sysRes.map((v) => [v.oid, v]));
  const sysDescr = vbAsString(byOid.get('1.3.6.1.2.1.1.1.0'));
  const sysObjectId = vbAsString(byOid.get('1.3.6.1.2.1.1.2.0'));
  const sysUpTimeTicks = vbAsNumber(byOid.get('1.3.6.1.2.1.1.3.0'));
  const sysName = vbAsString(byOid.get('1.3.6.1.2.1.1.5.0'));

  // Walk ifTable for real ports, MAC address, and traffic
  const [ifDescrs, ifStatuses, ifMacs, ifIns, ifOuts] = await Promise.all([
    snmpWalk(target.host, target.port, target.community, '1.3.6.1.2.1.2.2.1.2', 128).catch(() => []),
    snmpWalk(target.host, target.port, target.community, '1.3.6.1.2.1.2.2.1.8', 128).catch(() => []),
    snmpWalk(target.host, target.port, target.community, '1.3.6.1.2.1.2.2.1.6', 128).catch(() => []),
    snmpWalk(target.host, target.port, target.community, '1.3.6.1.2.1.2.2.1.10', 128).catch(() => []),
    snmpWalk(target.host, target.port, target.community, '1.3.6.1.2.1.2.2.1.16', 128).catch(() => []),
  ]);

  const idxSuffix = (oid: string, prefix: string) => oid.slice(prefix.length + 1);
  const stMap = new Map(ifStatuses.map((v) => [idxSuffix(v.oid, '1.3.6.1.2.1.2.2.1.8'), vbAsNumber(v)]));
  const macMap = new Map(ifMacs.map((v) => [idxSuffix(v.oid, '1.3.6.1.2.1.2.2.1.6'), vbAsString(v)]));
  const inMap = new Map(ifIns.map((v) => [idxSuffix(v.oid, '1.3.6.1.2.1.2.2.1.10'), vbAsNumber(v)]));
  const outMap = new Map(ifOuts.map((v) => [idxSuffix(v.oid, '1.3.6.1.2.1.2.2.1.16'), vbAsNumber(v)]));

  const ifaceRows: string[][] = [];
  let chassisMac = '';
  let ponCount = 0;

  for (const vb of ifDescrs) {
    const idx = idxSuffix(vb.oid, '1.3.6.1.2.1.2.2.1.2');
    const name = vbAsString(vb) || `IF-${idx}`;
    const stNum = stMap.get(idx);
    const st = stNum === 1 ? 'Up' : stNum === 2 ? 'Down' : 'Unknown';
    const inMb = inMap.get(idx) !== null && inMap.get(idx) !== undefined ? ((inMap.get(idx)! / (1024 * 1024)).toFixed(1)) : '0.0';
    const outMb = outMap.get(idx) !== null && outMap.get(idx) !== undefined ? ((outMap.get(idx)! / (1024 * 1024)).toFixed(1)) : '0.0';
    const m = normalizeMac(macMap.get(idx) || '');
    if (!chassisMac && /^[0-9a-f]{2}(:[0-9a-f]{2}){5}$/i.test(m)) {
      chassisMac = m.toUpperCase();
    }
    if (/pon/i.test(name)) ponCount++;
    ifaceRows.push([idx, name, st, inMb, outMb]);
  }

  // Try standard Host-Resources CPU / vendor CPU & Mem
  const mibs = selectVendorMibs(target.brand, target.mode, sysDescr, sysObjectId);
  let cpuVal: number | null = null;
  let memVal: number | null = null;
  const candidateCpuOids = [
    ...mibs.flatMap((m) => m.cpuOids || []),
    '1.3.6.1.2.1.25.3.3.1.2.1',
  ];
  const candidateMemOids = [...mibs.flatMap((m) => m.memOids || [])];

  try {
    const cpuList = await snmpGet(target.host, target.port, target.community, candidateCpuOids.slice(0, 6), 1500);
    for (const v of cpuList) {
      const n = vbAsNumber(v);
      if (n !== null && n >= 0 && n <= 100) {
        cpuVal = Math.round(n);
        break;
      }
    }
    if (candidateMemOids.length > 0) {
      const memList = await snmpGet(target.host, target.port, target.community, candidateMemOids.slice(0, 4), 1500);
      for (const v of memList) {
        const n = vbAsNumber(v);
        if (n !== null && n >= 0 && n <= 100) {
          memVal = Math.round(n);
          break;
        }
      }
    }
  } catch {
    // optional CPU/Mem OIDs
  }

  return {
    sysDescr,
    sysObjectId,
    sysUpTimeTicks,
    sysName,
    chassisMac: chassisMac || '-',
    ponPortCount: ponCount || undefined,
    cpu: cpuVal,
    mem: memVal,
    ifaceRows,
  };
}

async function snmpFetchOnus(
  target: OltRequestTarget,
  includeRx = false,
): Promise<{ mib: VendorMibSpec | null; onus: OnuItem[] }> {
  // Fast reachability + vendor fingerprint check before walking vendor tables
  const sysCheck = await snmpGet(
    target.host,
    target.port,
    target.community,
    ['1.3.6.1.2.1.1.1.0', '1.3.6.1.2.1.1.2.0'],
    1800,
  );
  if (sysCheck.length === 0) {
    throw new Error(`No SNMP response from ${target.host}:${target.port}`);
  }
  const sysDescr = vbAsString(sysCheck.find((v) => v.oid === '1.3.6.1.2.1.1.1.0'));
  const sysObjectId = vbAsString(sysCheck.find((v) => v.oid === '1.3.6.1.2.1.1.2.0'));

  const mibs = selectVendorMibs(target.brand, target.mode, sysDescr, sysObjectId);
  for (const mib of mibs) {
    let macWalk: SnmpVarBind[] = [];
    try {
      macWalk = await snmpWalk(target.host, target.port, target.community, mib.onuMacOid, 1024, 1800);
    } catch {
      macWalk = [];
    }
    if (macWalk.length === 0) continue;

    const [nameWalk, statusWalk, distWalk, rxWalk, txWalk, tempWalk, voltWalk, uptimeWalk, reasonWalk] = await Promise.all([
      mib.onuNameOid ? snmpWalk(target.host, target.port, target.community, mib.onuNameOid, 1024).catch(() => []) : Promise.resolve([]),
      snmpWalk(target.host, target.port, target.community, mib.onuStatusOid, 1024).catch(() => []),
      mib.onuDistanceOid ? snmpWalk(target.host, target.port, target.community, mib.onuDistanceOid, 1024).catch(() => []) : Promise.resolve([]),
      includeRx && mib.onuRxOid ? snmpWalk(target.host, target.port, target.community, mib.onuRxOid, 1024).catch(() => []) : Promise.resolve([]),
      includeRx && mib.onuTxOid ? snmpWalk(target.host, target.port, target.community, mib.onuTxOid, 1024).catch(() => []) : Promise.resolve([]),
      includeRx && mib.onuTempOid ? snmpWalk(target.host, target.port, target.community, mib.onuTempOid, 1024).catch(() => []) : Promise.resolve([]),
      includeRx && mib.onuVoltOid ? snmpWalk(target.host, target.port, target.community, mib.onuVoltOid, 1024).catch(() => []) : Promise.resolve([]),
      mib.onuUptimeOid ? snmpWalk(target.host, target.port, target.community, mib.onuUptimeOid, 1024).catch(() => []) : Promise.resolve([]),
      mib.onuReasonOid ? snmpWalk(target.host, target.port, target.community, mib.onuReasonOid, 1024).catch(() => []) : Promise.resolve([]),
    ]);

    const suffixOf = (oid: string, base: string) => oid.slice(base.length + 1);
    const nameMap = new Map(nameWalk.map((v) => [suffixOf(v.oid, mib.onuNameOid!), vbAsString(v)]));
    const stMap = new Map(statusWalk.map((v) => [suffixOf(v.oid, mib.onuStatusOid), vbAsNumber(v)]));
    const distMap = new Map(distWalk.map((v) => [suffixOf(v.oid, mib.onuDistanceOid!), vbAsNumber(v)]));
    const rxMap = new Map(rxWalk.map((v) => [suffixOf(v.oid, mib.onuRxOid!), vbAsNumber(v)]));
    const txMap = new Map(txWalk.map((v) => [suffixOf(v.oid, mib.onuTxOid!), vbAsNumber(v)]));
    const tempMap = new Map(tempWalk.map((v) => [suffixOf(v.oid, mib.onuTempOid!), vbAsNumber(v)]));
    const voltMap = new Map(voltWalk.map((v) => [suffixOf(v.oid, mib.onuVoltOid!), vbAsNumber(v)]));
    const upMap = new Map(uptimeWalk.map((v) => [suffixOf(v.oid, mib.onuUptimeOid!), v]));
    const reasonMap = new Map(reasonWalk.map((v) => [suffixOf(v.oid, mib.onuReasonOid!), vbAsString(v)]));

    const onus: OnuItem[] = macWalk.map((vb) => {
      const suffix = suffixOf(vb.oid, mib.onuMacOid);
      const mac = normalizeMac(vbAsString(vb));
      const stNum = stMap.get(suffix);
      const isOnline = stNum !== null && stNum !== undefined && mib.onuStatusOnlineValues.includes(stNum);
      const rxStr = isOnline && includeRx ? parseVendorRxDbm(rxMap.get(suffix) ?? null, mib.name) : 'N/A';
      const txStr = isOnline && includeRx ? parseVendorRxDbm(txMap.get(suffix) ?? null, mib.name) : 'N/A';
      const rawTemp = tempMap.get(suffix) ?? null;
      const tempStr = rawTemp !== null && rawTemp > -40 && rawTemp < 120 ? `${rawTemp.toFixed(1)} °C` : rawTemp !== null && rawTemp > 150 && rawTemp < 12000 ? `${(rawTemp / 100).toFixed(1)} °C` : 'N/A';
      const rawVolt = voltMap.get(suffix) ?? null;
      const voltStr = rawVolt !== null && rawVolt > 1 && rawVolt < 10 ? `${rawVolt.toFixed(2)} V` : rawVolt !== null && rawVolt >= 100 && rawVolt < 10000 ? `${(rawVolt / 1000).toFixed(2)} V` : 'N/A';
      const upVb = upMap.get(suffix);
      const rawUp = upVb
        ? Buffer.isBuffer(upVb.value)
          ? upVb.value.toString('utf8').replace(/\0/g, '').trim()
          : String(upVb.value ?? '').trim()
        : '';
      const upNum = upVb ? vbAsNumber(upVb) : null;
      const uptimeStr =
        upNum !== null && upNum > 0
          ? formatDurationMs(upVb!.tag === 0x43 ? upNum * 10 : upNum * 1000)
          : !isInvalidUptimeOrDuration(rawUp)
            ? rawUp
            : 'N/A';
      const rawReason = reasonMap.get(suffix) || '';
      const formattedId = mib.formatId(suffix, mac);
      const ponMatch = formattedId.match(/^(?:EPON|GPON|PON)\s*0?\/?(\d+)/i);
      const onuNumMatch = formattedId.match(/:(\d+)$/);
      const distStr = formatDistance(distMap.get(suffix) ?? null);
      return {
        k: suffix,
        id: formattedId,
        ponPort: ponMatch ? `PON${ponMatch[1]}` : 'N/A',
        onuId: onuNumMatch ? onuNumMatch[1] : suffix,
        name: nameMap.get(suffix) || mac || `ONU ${suffix}`,
        mac: mac || 'N/A',
        sn: 'N/A',
        status: isOnline ? 'Online' : 'Offline',
        regStatus: isOnline ? 'Registered' : 'Deregistered',
        distance: distStr && distStr !== '-' ? distStr : 'N/A',
        rx: rxStr && rxStr !== '-' ? rxStr : 'N/A',
        tx: txStr && txStr !== '-' ? txStr : 'N/A',
        temperature: tempStr,
        voltage: voltStr,
        uptime: uptimeStr,
        downtime: 'N/A',
        disconnectReason: rawReason || (isOnline ? 'N/A' : 'Deregistered'),
        rxBandwidth: 'N/A',
        txBandwidth: 'N/A',
        lastSeen: 'N/A',
      };
    });

    return { mib, onus };
  }
  return { mib: null, onus: [] };
}

/* ============================================================================
 * Real HTTP / HTTPS OLT Panel Client (node:http / node:https)
 * ========================================================================== */

interface HttpResponseData {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: string;
}

const DEFAULT_HTTP_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

const httpsAgentPool = new Map<string, { agent: https.Agent; lastUsed: number }>();

function getHttpsAgent(host: string, port: number, legacyTls: boolean): https.Agent {
  const key = `${host}:${port}:${legacyTls ? '1' : '0'}`;
  const existing = httpsAgentPool.get(key);
  if (existing) {
    existing.lastUsed = Date.now();
    return existing.agent;
  }
  if (httpsAgentPool.size >= 40) {
    const oldestKey = httpsAgentPool.keys().next().value;
    if (oldestKey) {
      const old = httpsAgentPool.get(oldestKey);
      httpsAgentPool.delete(oldestKey);
      try {
        old?.agent.destroy();
      } catch {
        // ignore
      }
    }
  }
  const agent = new https.Agent({
    keepAlive: true,
    keepAliveMsecs: 15000,
    maxSockets: 2,
    maxFreeSockets: 2,
    maxCachedSessions: 32,
    rejectUnauthorized: false,
    ...(legacyTls ? { minVersion: 'TLSv1' as const, ciphers: 'DEFAULT@SECLEVEL=0' } : {}),
  });
  httpsAgentPool.set(key, { agent, lastUsed: Date.now() });
  return agent;
}

function singleHttpRequest(
  protocol: 'http' | 'https',
  host: string,
  port: number,
  path: string,
  options: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    timeoutMs?: number;
    legacyTls?: boolean;
    useKeepAlive?: boolean;
  } = {},
): Promise<HttpResponseData> {
  return new Promise((resolve, reject) => {
    const client = protocol === 'https' ? https : http;
    const timeoutMs = Math.max(800, options.timeoutMs || (protocol === 'https' ? 15000 : 6000));
    const keepAlive = protocol === 'https' && options.useKeepAlive !== false;
    let settled = false;
    let req: http.ClientRequest;

    const finish = (err?: Error, data?: HttpResponseData) => {
      if (settled) return;
      settled = true;
      clearTimeout(hardTimer);
      if (err) reject(err);
      else resolve(data!);
    };

    const hardTimer = setTimeout(() => {
      try {
        req?.destroy(new Error(`${protocol.toUpperCase()} request to ${host}:${port}${path} timed out`));
      } catch {
        // ignore
      }
      finish(new Error(`${protocol.toUpperCase()} connection to ${host}:${port} timed out (${Math.round(timeoutMs / 1000)}s)`));
    }, timeoutMs);

    const headers: Record<string, string> = {
      'User-Agent': DEFAULT_HTTP_UA,
      Accept: 'text/html,application/xhtml+xml,application/json,text/plain,*/*',
      ...(keepAlive ? {} : { Connection: 'close' }),
      ...(options.headers || {}),
    };

    const reqOptions: https.RequestOptions = {
      host,
      port,
      path,
      method: options.method || 'GET',
      headers,
      agent: keepAlive ? getHttpsAgent(host, port, Boolean(options.legacyTls)) : false,
      timeout: timeoutMs,
      ...(protocol === 'https'
        ? {
            rejectUnauthorized: false,
            ...(options.legacyTls
              ? { minVersion: 'TLSv1' as const, ciphers: 'DEFAULT@SECLEVEL=0' }
              : {}),
          }
        : {}),
    };

    try {
      req = client.request(reqOptions, (res) => {
        const chunks: Buffer[] = [];
        let totalBytes = 0;
        res.on('data', (chunk: Buffer) => {
          totalBytes += chunk.length;
          if (totalBytes <= 2 * 1024 * 1024) chunks.push(chunk);
        });
        res.on('end', () => {
          finish(undefined, {
            status: res.statusCode || 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          });
        });
        res.on('error', (err) => finish(err));
      });

      req.on('timeout', () => {
        req.destroy();
        finish(new Error(`${protocol.toUpperCase()} connection to ${host}:${port} timed out (${Math.round(timeoutMs / 1000)}s)`));
      });
      req.on('error', (err) => finish(err));
      if (options.body) req.write(options.body);
      req.end();
    } catch (err: any) {
      finish(err instanceof Error ? err : new Error(String(err)));
    }
  });
}

function mergeCookies(existing: string, setCookieHeader: string | string[] | undefined): string {
  const jar = new Map<string, string>();
  for (const part of existing.split(';')) {
    const trimmed = part.trim();
    const eq = trimmed.indexOf('=');
    if (eq > 0) jar.set(trimmed.slice(0, eq).trim(), trimmed.slice(eq + 1).trim());
  }
  const incoming = Array.isArray(setCookieHeader)
    ? setCookieHeader
    : setCookieHeader
      ? [setCookieHeader]
      : [];
  for (const raw of incoming) {
    const kv = raw.split(';')[0].trim();
    const eq = kv.indexOf('=');
    if (eq > 0) {
      const k = kv.slice(0, eq).trim();
      const v = kv.slice(eq + 1).trim();
      if (!v || /^(deleted|""|null)$/i.test(v)) jar.delete(k);
      else jar.set(k, v);
    }
  }
  return [...jar.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
}

function extractMetaOrJsRedirect(html: string): string | null {
  const meta = html.match(/<meta[^>]+http-equiv=["']?refresh["']?[^>]+content=["'][^"']*url=([^"'>\s;]+)/i);
  if (meta?.[1]) return meta[1].trim();
  if (html.length < 4096 && !/<table[\s>]/i.test(html)) {
    const jsLoc =
      html.match(/(?:(?:window|top|self|parent|document)\.)*location(?:\.href)?\s*=\s*["']([^"']+)["']/i) ||
      html.match(/(?:(?:window|top|self|parent)\.)*location\.replace\(\s*["']([^"']+)["']\s*\)/i);
    if (jsLoc?.[1]) return jsLoc[1].trim();
  }
  return null;
}

function resolveRelativePath(currentPath: string, target: string): string {
  try {
    if (/^https?:\/\//i.test(target)) {
      const u = new URL(target);
      return `${u.pathname}${u.search}`;
    }
    const u = new URL(target, `http://olt.local${currentPath.startsWith('/') ? currentPath : '/' + currentPath}`);
    return `${u.pathname}${u.search}`;
  } catch {
    return target.startsWith('/') ? target : `/${target}`;
  }
}

export async function httpRequest(
  protocol: 'http' | 'https',
  host: string,
  port: number,
  path: string,
  options: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    timeoutMs?: number;
    followRedirects?: boolean;
    cookieJar?: { value: string };
  } = {},
): Promise<HttpResponseData & { finalPath: string }> {
  let curProtocol = protocol;
  let curPort = port;
  let curPath = path;
  let curMethod = options.method || 'GET';
  let curBody = options.body;
  const maxHops = options.followRedirects === false ? 0 : 4;

  const execOne = async (p: string, m: string, b?: string): Promise<HttpResponseData> => {
    const reqHeaders: Record<string, string> = { ...(options.headers || {}) };
    if (options.cookieJar?.value) {
      reqHeaders['Cookie'] = options.cookieJar.value;
    }
    const useKeepAlive = curProtocol === 'https';
    try {
      return await singleHttpRequest(curProtocol, host, curPort, p, {
        method: m,
        headers: reqHeaders,
        body: b,
        timeoutMs: options.timeoutMs,
        legacyTls: curProtocol === 'https',
        useKeepAlive,
      });
    } catch (err: any) {
      const msg = String(err?.message || '');
      if (
        curProtocol === 'https' &&
        /SECLEVEL|cipher|OPENSSL|ERR_SSL|unknown protocol/i.test(msg)
      ) {
        return await singleHttpRequest(curProtocol, host, curPort, p, {
          method: m,
          headers: reqHeaders,
          body: b,
          timeoutMs: options.timeoutMs,
          legacyTls: false,
          useKeepAlive,
        });
      }
      if (
        useKeepAlive &&
        /ECONNRESET|socket hang up|EPIPE|premature close|ECONNABORTED/i.test(msg)
      ) {
        return await singleHttpRequest(curProtocol, host, curPort, p, {
          method: m,
          headers: reqHeaders,
          body: b,
          timeoutMs: options.timeoutMs,
          legacyTls: true,
          useKeepAlive: false,
        });
      }
      throw err;
    }
  };

  let res = await execOne(curPath, curMethod, curBody);
  if (options.cookieJar) {
    options.cookieJar.value = mergeCookies(options.cookieJar.value, res.headers['set-cookie']);
  }

  for (let hop = 0; hop < maxHops; hop++) {
    const loc = res.headers['location'];
    const redirectTarget =
      res.status >= 300 && res.status < 400 && loc
        ? String(Array.isArray(loc) ? loc[0] : loc)
        : res.status >= 200 && res.status < 300
          ? extractMetaOrJsRedirect(res.body)
          : null;
    if (!redirectTarget) break;

    if (/^https?:\/\//i.test(redirectTarget)) {
      try {
        const u = new URL(redirectTarget);
        if (u.protocol === 'https:') {
          curProtocol = 'https';
          curPort = u.port ? Number(u.port) : 443;
        } else if (u.protocol === 'http:') {
          curProtocol = 'http';
          curPort = u.port ? Number(u.port) : 80;
        }
      } catch {
        // ignore invalid redirect URL
      }
    }

    const nextPath = resolveRelativePath(curPath, redirectTarget);
    if (nextPath === curPath && curMethod === 'GET') break;
    curPath = nextPath;
    curMethod = 'GET';
    curBody = undefined;
    res = await execOne(curPath, curMethod);
    if (options.cookieJar) {
      options.cookieJar.value = mergeCookies(options.cookieJar.value, res.headers['set-cookie']);
    }
  }

  return { ...res, finalPath: curPath };
}

function buildDigestAuthHeader(
  challenge: string,
  method: string,
  uri: string,
  username: string,
  password: string,
): string | null {
  if (!/^Digest\s+/i.test(challenge)) return null;
  const getParam = (key: string) => {
    const m = challenge.match(new RegExp(`${key}="([^"]+)"`, 'i')) ||
      challenge.match(new RegExp(`${key}=([^,\\s]+)`, 'i'));
    return m ? m[1] : '';
  };
  const realm = getParam('realm');
  const nonce = getParam('nonce');
  const qop = getParam('qop');
  const opaque = getParam('opaque');
  if (!nonce) return null;

  const md5 = (s: string) => createHash('md5').update(s).digest('hex');
  const ha1 = md5(`${username}:${realm}:${password}`);
  const ha2 = md5(`${method}:${uri}`);
  const nc = '00000001';
  const cnonce = createHash('md5').update(`${Date.now()}`).digest('hex').slice(0, 16);
  const response = qop
    ? md5(`${ha1}:${nonce}:${nc}:${cnonce}:auth:${ha2}`)
    : md5(`${ha1}:${nonce}:${ha2}`);

  const parts = [
    `username="${username}"`,
    `realm="${realm}"`,
    `nonce="${nonce}"`,
    `uri="${uri}"`,
    `response="${response}"`,
  ];
  if (qop) parts.push(`qop=auth`, `nc=${nc}`, `cnonce="${cnonce}"`);
  if (opaque) parts.push(`opaque="${opaque}"`);
  return `Digest ${parts.join(', ')}`;
}

export function stripTags(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

function isHeaderLikeCellRow(row: string[]): boolean {
  if (!row || row.length < 2) return false;
  const macRe = /\b[0-9a-f]{2}(?::|-)[0-9a-f]{2}(?::|-)[0-9a-f]{2}(?::|-)[0-9a-f]{2}(?::|-)[0-9a-f]{2}(?::|-)[0-9a-f]{2}\b/i;
  const hasDataValue = row.some(
    (c) =>
      macRe.test(c) ||
      /(?:epon|gpon|pon)\s*\d+\/\d+:\d+/i.test(c) ||
      /\b\d+\.\d+\.\d+\.\d+\b/.test(c) ||
      /^-\d{1,2}\.\d+/.test(c),
  );
  if (hasDataValue) return false;
  const kwRe = /\b(onu|ont|mac|sn|serial|status|state|rx|tx|power|optical|dist|range|length|temp|volt|bias|up\s*time|down\s*time|alive|reg|reason|bw|band|rate|vlan|port|id|name|desc|index|type|model|version)\b/i;
  const matches = row.filter((c) => kwRe.test(c)).length;
  return matches >= Math.min(2, row.length);
}

export function extractHtmlTables(html: string): { headers: string[]; rows: string[][] }[] {
  const tables: { headers: string[]; rows: string[][] }[] = [];
  const tblMatches = html.match(/<table[\s\S]*?<\/table>/gi) || [];
  for (const tbl of tblMatches) {
    const rows: string[][] = [];
    let headers: string[] = [];
    const trMatches = tbl.match(/<tr[\s\S]*?<\/tr>/gi) || [];
    for (const tr of trMatches) {
      const ths = tr.match(/<th[\s\S]*?<\/th>/gi);
      if (ths && ths.length > 0 && headers.length === 0) {
        headers = ths.map((c) => stripTags(c));
        continue;
      }
      const tds = tr.match(/<td[\s\S]*?<\/td>/gi) || [];
      if (tds.length > 0) {
        rows.push(tds.map((c) => stripTags(c)));
      }
    }
    if (headers.length === 0 && rows.length >= 2) {
      if (rows[0].length <= 2 && rows.length >= 3 && rows[1].length >= 3 && isHeaderLikeCellRow(rows[1])) {
        rows.shift();
        headers = rows.shift()!;
      } else if (isHeaderLikeCellRow(rows[0])) {
        headers = rows.shift()!;
      }
    }
    if (rows.length > 0) tables.push({ headers, rows });
  }
  return tables;
}

function splitPonAndOnuId(rawId: string, portHint?: unknown, onuHint?: unknown): { id: string; ponPort: string; onuId: string } {
  const clean = String(rawId || '').trim();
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

function cleanMetric(val: unknown, suffix = ''): string {
  if (val === undefined || val === null) return 'N/A';
  const s = String(val).trim();
  if (!s || s === '-' || s === '--' || /^n\/?a$/i.test(s) || s.toLowerCase() === 'null' || s.toLowerCase() === 'undefined') {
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

function extractDbmValue(raw: unknown): string {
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

function extractDistanceValue(raw: unknown, headerHint = ''): string {
  if (raw === undefined || raw === null) return 'N/A';
  const s = String(raw).trim();
  if (!s || s === '-' || s === '--' || /^n\/?a$/i.test(s) || /^(null|undefined)$/i.test(s)) return 'N/A';
  const m = s.match(/^([+-]?\d+(?:\.\d+)?)\s*(km|m)?$/i) || s.match(/(\d+(?:\.\d+)?)\s*(km|m)\b/i);
  if (!m) return 'N/A';
  const n = parseFloat(m[1]);
  if (!Number.isFinite(n) || n < 0 || n > 200000) return 'N/A';
  const unit = (m[2] || (/\bkm\b/i.test(headerHint) ? 'km' : 'm')).toLowerCase();
  const meters = Math.round(unit === 'km' ? n * 1000 : n);
  return `${meters} m`;
}

function extractOnusFromHtmlOrJson(body: string): OnuItem[] {
  const macRegex = /\b([0-9a-f]{2}(?::|-|\.)[0-9a-f]{2}(?::|-|\.)[0-9a-f]{2}(?::|-|\.)[0-9a-f]{2}(?::|-|\.)[0-9a-f]{2}(?::|-|\.)[0-9a-f]{2}|[0-9a-f]{4}\.[0-9a-f]{4}\.[0-9a-f]{4})\b/i;
  const gponSnRegex = /\b([A-Z]{4}[0-9A-Fa-f]{8}|[0-9A-Fa-f]{16})\b/;
  const identMatch = (s: string): { raw: string; isMac: boolean } | null => {
    const m = s.match(macRegex);
    if (m) return { raw: m[1], isMac: true };
    const g = s.match(gponSnRegex);
    if (g) return { raw: g[1], isMac: false };
    return null;
  };
  const dedupeOnus = (items: OnuItem[]): OnuItem[] => {
    const seen = new Set<string>();
    const out: OnuItem[] = [];
    for (const o of items) {
      const key = `${o.id}|${o.mac}|${o.sn || ''}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(o);
    }
    return out;
  };

  // 1. Try JSON payload (HSGQ, C-Data, TBS, Generic REST)
  const trimmed = body.trim();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed);
      const list = Array.isArray(parsed)
        ? parsed
        : parsed.onus ||
          parsed.data?.list ||
          parsed.data?.rows ||
          parsed.data?.onus ||
          (Array.isArray(parsed.data) ? parsed.data : null) ||
          parsed.rows ||
          parsed.onuList ||
          parsed.list ||
          [];
      if (Array.isArray(list) && list.length > 0) {
        const mapped: OnuItem[] = [];
        list.forEach((item: any, idx: number) => {
          if (!item || typeof item !== 'object') return;
          const portId = item.port_id ?? item.pon_id ?? item.ponId ?? item.pon;
          const onuNum = item.onu_id ?? item.ont_id ?? item.onuId;
          const rawId = String(
            item.onuId ||
              item.onu_id ||
              item.port_onu ||
              item.onu_index ||
              item.id ||
              `PON0/1:${idx + 1}`,
          );
          const idParts = splitPonAndOnuId(rawId, portId, onuNum);
          const rawSt = String(
            item.status ?? item.state ?? item.operStatus ?? item.auth_state ?? item.online_state ?? '',
          ).toLowerCase();
          const isOnline =
            (rawSt.includes('online') ||
              rawSt === 'up' ||
              rawSt === '1' ||
              rawSt === 'true' ||
              rawSt.includes('auth') ||
              rawSt.includes('working') ||
              item.online === true) &&
            !rawSt.includes('offline') &&
            !rawSt.includes('down') &&
            !rawSt.includes('dereg');
          const rawMac = String(
            item.mac || item.macaddr || item.macAddress || item.mac_addr || item.onu_mac || item.ont_mac || item.eth_mac || '',
          ).trim();
          const rawSn = String(
            item.sn || item.ont_sn || item.serial || item.serialNumber || item.serial_no || item.gpon_sn || '',
          ).trim();
          const mac = macRegex.test(rawMac) ? normalizeMac(rawMac).toUpperCase() : rawMac ? rawMac : 'N/A';
          const sn = rawSn ? rawSn : gponSnRegex.test(rawMac) && !macRegex.test(rawMac) ? rawMac : 'N/A';
          const rawRx =
            item.rx ??
            item.rx_power ??
            item.receive_power ??
            item.rxPower ??
            item.optical_rx ??
            undefined;
          const rx = cleanMetric(rawRx, ' dBm');
          const rawTx =
            item.tx ??
            item.tx_power ??
            item.transmit_power ??
            item.txPower ??
            item.optical_tx ??
            undefined;
          const tx = cleanMetric(rawTx, ' dBm');
          const rawOltRx =
            item.olt_rx ??
            item.oltRx ??
            item.olt_rx_power ??
            item.oltRxPower ??
            undefined;
          const oltRx = cleanMetric(rawOltRx, ' dBm');
          const rawTemp = item.temp ?? item.temperature ?? item.op_temp ?? item.module_temp;
          const temperature = cleanMetric(rawTemp, ' °C');
          const rawVolt = item.voltage ?? item.volt ?? item.supply_voltage ?? item.op_volt;
          const voltage = cleanMetric(rawVolt, ' V');
          const rawBias = item.bias ?? item.bias_current ?? item.current_bias ?? item.biasCurrent;
          const biasCurrent = cleanMetric(rawBias, ' mA');
          const vendor = cleanMetric(item.vendor ?? item.vendor_id ?? item.vendorId ?? item.manufacturer);
          const model = cleanMetric(item.model ?? item.model_id ?? item.modelId ?? item.dev_model ?? item.ont_model);
          const onuType = cleanMetric(item.onu_type ?? item.onuType ?? item.dev_type ?? item.equipment_id);
          const firmware = cleanMetric(item.firmware ?? item.sw_ver ?? item.swver ?? item.software_version ?? item.fw_ver);
          const lineProfile = cleanMetric(item.line_profile ?? item.lineProfile ?? item.lineprofile_name ?? item.LineProfileName);
          const srvProfile = cleanMetric(item.srv_profile ?? item.service_profile ?? item.srvProfile ?? item.SrvProfileName);
          const vlan = cleanMetric(item.vlan ?? item.pvid ?? item.cvlan ?? item.svlan);
          const rawDist =
            item.distance ??
            item.dist ??
            item.dist_m ??
            item.onu_dist ??
            item.ranging ??
            item.onu_distance ??
            item.fiber_length ??
            item.length;
          const dist = cleanMetric(rawDist, ' m');
          const uptime = cleanMetric(item.uptime ?? item.onlineTime ?? item.alive_time ?? item.online_time ?? item.live_time ?? item.run_time ?? item.up_time);
          const downtime = cleanMetric(item.downtime ?? item.offlineTime ?? item.down_time ?? item.last_down_time ?? item.last_down ?? item.last_offline ?? item.last_dereg_time ?? item.dereg_time ?? item.offline_time);
          const lastOnline = cleanMetric(item.last_online ?? item.lastOnline ?? item.last_reg_time ?? item.last_register);
          const lastOffline = cleanMetric(item.last_offline ?? item.lastOffline ?? item.last_down_time ?? item.last_dereg_time);
          const rawReason = cleanMetric(item.disconnect_reason ?? item.downReason ?? item.dereg_cause ?? item.off_reason ?? item.offline_reason ?? item.down_reason ?? item.dereg_reason ?? item.last_down_reason ?? item.last_off_reason ?? item.reason ?? item.cause);
          const disconnectReason = rawReason !== 'N/A' ? rawReason : isOnline ? 'N/A' : cleanMetric(item.reg_status ?? item.auth_state ?? 'Offline');
          const rxBandwidth = cleanMetric(item.rx_bandwidth ?? item.rx_bw ?? item.down_bw ?? item.rx_rate ?? item.rxRate ?? item.down_rate ?? item.downRate ?? item.rx_speed ?? item.in_rate ?? item.rx_kbps ?? item.rx_mbps);
          const txBandwidth = cleanMetric(item.tx_bandwidth ?? item.tx_bw ?? item.up_bw ?? item.tx_rate ?? item.txRate ?? item.up_rate ?? item.upRate ?? item.tx_speed ?? item.out_rate ?? item.tx_kbps ?? item.tx_mbps);
          const lastSeen = cleanMetric(item.last_seen ?? item.last_reg_time ?? item.last_register ?? item.last_down_time);
          const regStatus = cleanMetric(item.auth_state ?? item.reg_status ?? item.register_status ?? (rawSt ? (isOnline ? 'Registered' : rawSt) : undefined));
          const desc = cleanMetric(item.desc ?? item.onu_desc ?? item.description);

          mapped.push({
            k: String(item.k || (portId !== undefined && onuNum !== undefined ? `${portId}.${onuNum}` : item.id || idx + 1)),
            id: idParts.id,
            ponPort: idParts.ponPort,
            onuId: idParts.onuId,
            name: String(item.name || item.onu_name || item.desc || item.onu_desc || item.description || idParts.id),
            description: desc !== 'N/A' ? desc : undefined,
            mac,
            sn,
            status: isOnline ? 'Online' : 'Offline',
            regStatus,
            distance: dist,
            rx,
            tx,
            oltRx,
            temperature,
            voltage,
            biasCurrent,
            vendor,
            model,
            onuType,
            firmware,
            lineProfile,
            srvProfile,
            vlan,
            uptime,
            downtime: downtime !== 'N/A' ? downtime : lastSeen,
            lastOnline,
            lastOffline,
            disconnectReason,
            rxBandwidth,
            txBandwidth,
            lastSeen,
          });
        });
        if (mapped.length > 0) return dedupeOnus(mapped);
      }
    } catch {
      // fall through
    }
  }

  // 1b. Parse Corelink / XML <item ... /> records
  if (/<item\s+/i.test(body)) {
    const items = body.match(/<item\b[^>]*\/?>/gi) || [];
    const xmlOnus: OnuItem[] = [];
    for (const tag of items) {
      const attrs: Record<string, string> = {};
      for (const m of tag.matchAll(/([a-zA-Z0-9_:-]+)\s*=\s*["']([^"']*)["']/g)) {
        attrs[m[1].toLowerCase()] = m[2];
      }
      const rawIdent = attrs['mac'] || attrs['onu_mac'] || attrs['sn'] || attrs['macaddr'] || '';
      if (!rawIdent) continue;
      const st = (attrs['status'] || attrs['state'] || attrs['link'] || '').toLowerCase();
      const isOnline = /online|up|1|auth|active/.test(st) && !/offline|down|0|los/.test(st);
      const idParts = splitPonAndOnuId(attrs['onu_id'] || attrs['id'] || attrs['port'] || `EPON0/1:${xmlOnus.length + 1}`);
      const downVal = cleanMetric(attrs['downtime'] || attrs['last_down'] || attrs['last_down_time']);
      const reasonVal = cleanMetric(attrs['reason'] || attrs['down_reason'] || attrs['dereg_reason']);
      xmlOnus.push({
        k: String(xmlOnus.length + 1),
        id: idParts.id,
        ponPort: idParts.ponPort,
        onuId: idParts.onuId,
        name: attrs['name'] || attrs['desc'] || idParts.id,
        description: attrs['desc'] || undefined,
        mac: macRegex.test(rawIdent) ? normalizeMac(rawIdent) : 'N/A',
        sn: attrs['sn'] || (!macRegex.test(rawIdent) ? rawIdent : 'N/A'),
        status: isOnline ? 'Online' : 'Offline',
        regStatus: st || (isOnline ? 'Registered' : 'Offline'),
        distance: cleanMetric(attrs['distance'], ' m'),
        rx: cleanMetric(attrs['rx'] || attrs['rx_power'], ' dBm'),
        tx: cleanMetric(attrs['tx'] || attrs['tx_power'], ' dBm'),
        oltRx: cleanMetric(attrs['olt_rx'] || attrs['oltrx'], ' dBm'),
        temperature: cleanMetric(attrs['temp'] || attrs['temperature'], ' °C'),
        voltage: cleanMetric(attrs['volt'] || attrs['voltage'], ' V'),
        biasCurrent: cleanMetric(attrs['bias'] || attrs['bias_current'], ' mA'),
        vendor: cleanMetric(attrs['vendor'] || attrs['vendor_id']),
        model: cleanMetric(attrs['model'] || attrs['model_id']),
        onuType: cleanMetric(attrs['onu_type'] || attrs['type']),
        firmware: cleanMetric(attrs['fw'] || attrs['firmware'] || attrs['sw_ver']),
        uptime: cleanMetric(attrs['uptime'] || attrs['alive_time']),
        downtime: downVal,
        lastOnline: cleanMetric(attrs['last_online'] || attrs['last_reg']),
        lastOffline: cleanMetric(attrs['last_offline'] || attrs['last_down']),
        disconnectReason: reasonVal !== 'N/A' ? reasonVal : isOnline ? 'N/A' : st || 'Offline',
        rxBandwidth: cleanMetric(attrs['rx_rate'] || attrs['rx_bw'] || attrs['down_rate']),
        txBandwidth: cleanMetric(attrs['tx_rate'] || attrs['tx_bw'] || attrs['up_rate']),
        lastSeen: cleanMetric(attrs['last_seen'] || attrs['last_reg']),
      });
    }
    if (xmlOnus.length > 0) return dedupeOnus(xmlOnus);
  }

  // 2. Parse HTML tables containing ONU/ONT list columns (strictly reject 2-col sysInfo tables!)
  const tables = extractHtmlTables(body);
  const onus: OnuItem[] = [];
  for (const tbl of tables) {
    const hdrStr = tbl.headers.join(' ').toLowerCase();
    const isTwoColKeyValueTable =
      tbl.rows.length > 0 &&
      tbl.rows.every((r) => r.length <= 2) &&
      (hdrStr === '' || /system|device|info|board|basic/i.test(hdrStr)) &&
      tbl.rows.some((r) => /mac\s*address|serial|firmware|hardware|system\s*name|uptime|model/i.test(r[0] || ''));
    if (isTwoColKeyValueTable) continue;

    const looksLikeOnuTable =
      hdrStr.includes('onu') ||
      hdrStr.includes('ont') ||
      hdrStr.includes('llid') ||
      ((hdrStr.includes('mac') || hdrStr.includes('sn')) && (hdrStr.includes('status') || hdrStr.includes('pon') || hdrStr.includes('rx') || hdrStr.includes('tx') || hdrStr.includes('dist') || hdrStr.includes('state')));
    const hasExplicitPonRow = tbl.rows.some((r) => r.some((c) => /(?:epon|gpon|pon)\s*\d+\/\d+/i.test(c) || /\b\d+\/\d+(?:\/\d+)?:\d+\b/.test(c)));
    if (!looksLikeOnuTable && !hasExplicitPonRow) continue;

    const hdrsLow = tbl.headers.map((h) => h.toLowerCase());
    const colIdx = (re: RegExp) => hdrsLow.findIndex((h) => re.test(h));
    const iId = colIdx(/onu\s*id|ont\s*id|llid|intf|interface|^port$|^(?:epon|gpon)?\s*onu$/);
    const iName = colIdx(/onu\s*name|ont\s*name|\bname\b|desc|alias|remark/);
    const iMac = colIdx(/mac/);
    const iSn = colIdx(/serial|\bsn\b|gpon\s*sn|loid/);
    const iDist = colIdx(/dist|length|range|meter|ranging|fiber/);
    const iOltRx = colIdx(/olt\s*rx|oltrx|olt\s*recv/);
    const iRx = hdrsLow.findIndex(
      (h) =>
        !/olt\s*rx|oltrx|\btx\b|transmit|send/.test(h) &&
        /\brx\b|receive|recv|optical\s*(?:rx|power)|power\s*\(\s*dbm\s*\)/.test(h),
    );
    const iTx = hdrsLow.findIndex(
      (h) =>
        !/\brx\b|receive|recv/.test(h) &&
        /\btx\b|transmit|send/.test(h),
    );
    const iTemp = colIdx(/temp|temperature/);
    const iVolt = colIdx(/volt|voltage|vcc/);
    const iBias = colIdx(/bias|ibias|current/);
    const iVlan = colIdx(/vlan|pvid/);
    const iModel = colIdx(/model|onu\s*type|ont\s*type|equip/);
    const iUp = colIdx(/up\s*time|online\s*time|alive\s*time|run\s*time|live\s*time|register\s*time/);
    const iDown = colIdx(/down\s*time|last\s*down|offline\s*time/);
    const iLastOn = colIdx(/last\s*on|last\s*reg/);
    const iLastOff = colIdx(/last\s*off|last\s*dereg/);
    const iReason = colIdx(/reason|cause|dereg|disconnect|down\s*type|last\s*err/);
    const iRxBw = colIdx(/rx.*(bw|band|rate|speed|traffic|kbps|mbps)|down.*(rate|bw|speed)/);
    const iTxBw = colIdx(/tx.*(bw|band|rate|speed|traffic|kbps|mbps)|up.*(rate|bw|speed)/);
    const distHdr = iDist >= 0 ? hdrsLow[iDist] : '';

    for (const cells of tbl.rows) {
      const macColVal = iMac >= 0 && cells[iMac] ? identMatch(cells[iMac]) : null;
      const identCell = (macColVal ? cells[iMac] : cells.find((c) => Boolean(identMatch(c)))) || '';
      const iden = macColVal || identMatch(identCell);
      const hasPonId = cells.some((c) => /(?:epon|gpon|pon)\s*\d+\/\d+/i.test(c) || /\b\d+\/\d+(?:\/\d+)?:\d+\b/.test(c));
      const hasNumericOnuRow = iId >= 0 && /^\d{1,3}$/.test((cells[iId] || '').trim()) && (iRx >= 0 || iTx >= 0 || iDist >= 0);
      if (!iden && !hasPonId && !hasNumericOnuRow) continue;

      const rawIdFromCol = iId >= 0 && cells[iId] ? cells[iId].trim() : '';
      const idCell =
        (rawIdFromCol && /^\d{1,3}$/.test(rawIdFromCol) ? `EPON0/1:${rawIdFromCol}` : rawIdFromCol) ||
        cells.find((c) => /(?:epon|gpon|pon)?\s*\d+\/\d+(?:\/\d+)?(?::\d+)?/i.test(c)) ||
        cells[0] ||
        `PON0/1:${onus.length + 1}`;
      const idParts = splitPonAndOnuId(idCell);
      const rowText = cells.join(' ').toLowerCase();
      const isOnline =
        /\b(online|up|working|active|registed|registered|auth|normal)\b/.test(rowText) &&
        !/\b(offline|down|deregister|los|deactive|poweroff|fail)\b/.test(rowText);
      const regMatch = rowText.match(/\b(registered|registed|auth|deregistered|los|poweroff|offline|online|working|active)\b/i);

      const rxCandidate =
        (iRx >= 0 ? cells[iRx] : '') ||
        cells.find((c) => /-\d{1,2}\.\d+\s*d?bm/i.test(c)) ||
        cells.find((c) => /^-\d{1,2}\.\d+$/.test(c));
      const parsedRx = extractDbmValue(rxCandidate);

      const txCandidate =
        (iTx >= 0 ? cells[iTx] : '') ||
        cells.find((c) => c !== rxCandidate && /^[+-]?\d{1,2}(?:\.\d+)?\s*dbm\b/i.test(c) && parseFloat(c) > -5 && parseFloat(c) < 12);
      const parsedTx = extractDbmValue(txCandidate);

      const oltRxCandidate = iOltRx >= 0 ? cells[iOltRx] : undefined;
      const parsedOltRx = extractDbmValue(oltRxCandidate);

      const tempCell = iTemp >= 0 ? cells[iTemp] : cells.find((c) => /^\d{2}(?:\.\d+)?\s*°?c$/i.test(c));
      const voltCell = iVolt >= 0 ? cells[iVolt] : cells.find((c) => /^[23]\.\d{1,2}\s*v$/i.test(c));
      const biasCell = iBias >= 0 ? cells[iBias] : cells.find((c) => /^\d{1,3}(?:\.\d+)?\s*ma$/i.test(c));
      const vlanCell = iVlan >= 0 ? cells[iVlan] : undefined;
      const modelCell = iModel >= 0 ? cells[iModel] : undefined;

      const distCandidate =
        (iDist >= 0 && cells[iDist] && cells[iDist] !== '-' ? cells[iDist] : undefined) ||
        cells.find((c) => /^\d+(?:\.\d+)?\s*(?:m|km)$/i.test(c));
      const parsedDist = extractDistanceValue(distCandidate, distHdr);

      const rawUpCol = iUp >= 0 ? cells[iUp] : '';
      const uptimeCandidate =
        (!isInvalidUptimeOrDuration(rawUpCol) ? rawUpCol : '') ||
        cells.find(
          (c) =>
            !isInvalidUptimeOrDuration(c) &&
            /^(?:\d+\s*d(?:ays?)?\s+\d+\s*h(?:\s*\d+\s*m)?|\d+\s*h\s+\d+\s*m|\d{1,3}:\d{2}:\d{2})$/i.test(c.trim()) &&
            !/^20\d{2}/.test(c.trim()),
        );
      const dateCell = cells.find((c) => /^20\d{2}[-/]\d{2}[-/]\d{2}\s+\d{2}:\d{2}/.test(c));
      const rawDownCol = iDown >= 0 ? cells[iDown] : '';
      const downCell = (!isInvalidUptimeOrDuration(rawDownCol) ? rawDownCol : '') || (!isOnline ? dateCell : undefined);
      const lastOnCell = iLastOn >= 0 ? cells[iLastOn] : undefined;
      const lastOffCell = iLastOff >= 0 ? cells[iLastOff] : undefined;
      const reasonCell =
        (iReason >= 0 ? cells[iReason] : '') ||
        (!isOnline ? rowText.match(/\b(los|power[-_ ]?off|dying[-_ ]?gasp|deregistered|wire[-_ ]?down|offline)\b/i)?.[1] : undefined);
      const rxBwCell = iRxBw >= 0 ? cells[iRxBw] : undefined;
      const txBwCell = iTxBw >= 0 ? cells[iTxBw] : undefined;
      const mac = iden && iden.isMac ? normalizeMac(iden.raw).toUpperCase() : 'N/A';
      const sn = (iSn >= 0 && cells[iSn] && cells[iSn] !== '-' ? cells[iSn] : undefined) || (iden && !iden.isMac ? iden.raw : 'N/A');
      const nameFromCol = iName >= 0 && cells[iName] && cells[iName] !== '-' ? cells[iName].trim() : '';
      const nameCell =
        nameFromCol ||
        cells.find(
          (c) =>
            c &&
            c !== idCell &&
            c !== identCell &&
            c !== rxCandidate &&
            c !== txCandidate &&
            c !== distCandidate &&
            c !== uptimeCandidate &&
            c !== dateCell &&
            !isInvalidUptimeOrDuration(c) &&
            !/^(online|offline|up|down|registered|deregistered|\d+)$/i.test(c),
        ) ||
        (mac !== 'N/A' ? mac : idParts.id);

      onus.push({
        k: `${onus.length + 1}`,
        id: idParts.id,
        ponPort: idParts.ponPort,
        onuId: idParts.onuId,
        name: nameCell,
        mac,
        sn,
        status: isOnline ? 'Online' : 'Offline',
        regStatus: regMatch ? regMatch[1] : isOnline ? 'Registered' : 'Offline',
        distance: parsedDist,
        rx: parsedRx,
        tx: parsedTx,
        oltRx: parsedOltRx,
        temperature: cleanMetric(tempCell, ' °C'),
        voltage: cleanMetric(voltCell, ' V'),
        biasCurrent: cleanMetric(biasCell, ' mA'),
        vlan: cleanMetric(vlanCell),
        model: cleanMetric(modelCell),
        uptime: cleanMetric(!isInvalidUptimeOrDuration(uptimeCandidate) ? uptimeCandidate : undefined),
        downtime: cleanMetric(downCell),
        lastOnline: cleanMetric(lastOnCell),
        lastOffline: cleanMetric(lastOffCell),
        disconnectReason: cleanMetric(reasonCell),
        rxBandwidth: cleanMetric(rxBwCell),
        txBandwidth: cleanMetric(txBwCell),
        lastSeen: cleanMetric(dateCell),
      });
    }
    if (onus.length > 0) break;
  }
  if (onus.length > 0) return dedupeOnus(onus);

  // 3. Parse JavaScript embedded arrays/lines common in VSOL / BDCOM / C-Data panels
  const scriptMatches = body.match(/<script[^>]*>([\s\S]*?)<\/script>/gi) || [];
  for (const script of scriptMatches) {
    const rows = script.match(/(?:\[|\()\s*['"][^\])\n]{8,320}['"]\s*(?:\]|\))/g) || [];
    for (const rawRow of rows) {
      const iden = identMatch(rawRow);
      const idMatch = rawRow.match(/\b((?:EPON|GPON|PON)?\s*0\/\d+(?:\/\d+)?:\d+)\b/i);
      if (!iden && !idMatch) continue;
      const parts = rawRow
        .replace(/^[[(]|[\])]$/g, '')
        .split(/['"]\s*,\s*['"]|\s*,\s*/)
        .map((p) => p.replace(/^['"]|['"]$/g, '').trim())
        .filter(Boolean);
      const rowStr = parts.join(' ').toLowerCase();
      const isOnline =
        /\b(online|up|1|working|active|registered|auth)\b/.test(rowStr) &&
        !/\b(offline|down|0|los|deregister)\b/.test(rowStr);
      const mac = iden && iden.isMac ? normalizeMac(iden.raw).toUpperCase() : 'N/A';
      const sn = iden && !iden.isMac ? iden.raw : 'N/A';
      const idParts = splitPonAndOnuId(idMatch ? idMatch[1].replace(/\s+/g, '') : `PON0/1:${onus.length + 1}`);
      const rxTok = parts.find((p) => /^-\d{1,2}\.\d+(?:\s*dBm)?$/i.test(p));
      const txTok = parts.find((p) => p !== rxTok && /^[+-]?\d{1,2}\.\d+\s*dBm$/i.test(p));
      const dist = parts.find((p) => /^\d{1,5}(?:\s*m)?$/i.test(p) && Number(p.replace(/[^\d]/g, '')) > 50);
      const bwTokens = parts.filter((p) => /\d+(?:\.\d+)?\s*(?:kbps|mbps|gbps|bps|k|m)\b/i.test(p) && !/^\d+\s*m$/i.test(p));
      const upTok = parts.find(
        (p) =>
          !isInvalidUptimeOrDuration(p) &&
          /^(?:\d+\s*d(?:ays?)?\s+\d+\s*h(?:\s*\d+\s*m)?|\d{1,3}:\d{2}:\d{2})$/i.test(p) &&
          !/^20\d{2}/.test(p),
      );
      const reasonTok = !isOnline ? parts.find((p) => /\b(los|power[-_ ]?off|dying[-_ ]?gasp|dereg|wire[-_ ]?down)\b/i.test(p)) : undefined;
      const name =
        parts.find(
          (p) =>
            p !== idParts.id &&
            !identMatch(p) &&
            p !== rxTok &&
            p !== txTok &&
            p !== dist &&
            p !== upTok &&
            p !== reasonTok &&
            !bwTokens.includes(p) &&
            !/^(online|offline|up|down|[01])$/i.test(p),
        ) ||
        (mac !== 'N/A' ? mac : idParts.id);
      onus.push({
        k: `${onus.length + 1}`,
        id: idParts.id,
        ponPort: idParts.ponPort,
        onuId: idParts.onuId,
        name,
        mac,
        sn,
        status: isOnline ? 'Online' : 'Offline',
        regStatus: isOnline ? 'Registered' : 'Offline',
        distance: extractDistanceValue(dist),
        rx: extractDbmValue(rxTok),
        tx: extractDbmValue(txTok),
        uptime: cleanMetric(upTok),
        downtime: 'N/A',
        disconnectReason: reasonTok ? cleanMetric(reasonTok) : isOnline ? 'N/A' : 'Offline',
        rxBandwidth: cleanMetric(bwTokens[0]),
        txBandwidth: cleanMetric(bwTokens[1]),
        lastSeen: 'N/A',
      });
    }
    if (onus.length > 0) break;
  }

  return dedupeOnus(onus);
}

function isLoginPageHtml(body: string): boolean {
  const lower = body.toLowerCase();
  if (lower.includes('type="password"') || lower.includes("type='password'") || lower.includes('type=password')) return true;
  if (lower.includes('login') && lower.includes('password') && lower.includes('<form')) return true;
  if (lower.includes('boaform/admin/formlogin') || lower.includes('goform/weblogin') || lower.includes('/action/login.html')) return true;
  return false;
}

function parseLoginForm(html: string, currentPath: string) {
  const formMatch = html.match(/<form([^>]*)>([\s\S]*?)<\/form>/i);
  if (!formMatch) return null;
  const attrs = formMatch[1] || '';
  const inner = formMatch[2] || '';
  const actionMatch = attrs.match(/action\s*=\s*["']?([^"'\s>]+)/i);
  const action = actionMatch ? resolveRelativePath(currentPath, actionMatch[1]) : currentPath;

  const fields: Record<string, string> = {};
  let userField = '';
  let passField = '';
  const inputs = inner.match(/<input[^>]*>/gi) || [];
  for (const inp of inputs) {
    const nameM = inp.match(/name\s*=\s*["']?([^"'\s>]+)/i);
    if (!nameM) continue;
    const name = nameM[1];
    const typeM = inp.match(/type\s*=\s*["']?([^"'\s>]+)/i);
    const type = (typeM ? typeM[1] : 'text').toLowerCase();
    const valM = inp.match(/value\s*=\s*["']([^"']*)/i);
    const val = valM ? valM[1] : '';

    if (type === 'password') {
      passField = name;
    } else if ((type === 'text' || type === 'email') && !userField) {
      userField = name;
    } else if (type === 'hidden' || type === 'submit') {
      fields[name] = val;
    }
  }
  const usesMd5 = /hex_md5|md5\s*\(/i.test(html);
  const usesBase64 = /btoa\s*\(/i.test(html);
  return { action, userField, passField, hiddenFields: fields, usesMd5, usesBase64 };
}

function extractDiscoveredPaths(html: string, basePath = '/'): string[] {
  const paths = new Set<string>();
  const patterns = [
    /(?:href|src)\s*=\s*["']([^"'#]+\.(?:html?|asp|php|cgi|json)[^"']*)["']/gi,
    /["'](\/(?:action|goform|boaform|api|cgi-bin)\/[a-zA-Z0-9_.\-/?=&]+)["']/g,
    /["']((?:action\/)?[a-zA-Z0-9_-]*(?:onu|pon|opm|mac|sys|device)[a-zA-Z0-9_.-]*\.(?:html?|asp|cgi|json)[^"']*)["']/gi,
  ];
  for (const re of patterns) {
    let m: RegExpExecArray | null;
    while ((m = re.exec(html)) !== null) {
      const candidate = resolveRelativePath(basePath, m[1]);
      if (!/\.(css|js|png|jpg|jpeg|gif|ico|svg|woff2?)(?:\?|$)/i.test(candidate)) {
        paths.add(candidate);
      }
    }
  }
  return [...paths].slice(0, 30);
}

interface CachedHttpSession {
  scheme: 'http' | 'https';
  port?: number;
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
  expiresAt: number;
  cachedOnus?: { items: OnuItem[]; expiresAt: number };
}

const httpSessionCache = new Map<string, CachedHttpSession>();

function httpSessionKey(target: OltRequestTarget, scheme: string): string {
  const pwHash = createHash('sha256').update(target.password || '').digest('hex').slice(0, 12);
  return `${scheme}|${target.host}|${target.port}|${target.brand}|${target.mode}|${target.username}|${pwHash}`;
}

function md5Hex(str: string): string {
  return createHash('md5').update(str, 'utf8').digest('hex').toLowerCase();
}

function sha256Hex(str: string): string {
  return createHash('sha256').update(str, 'utf8').digest('hex').toLowerCase();
}

function b64Encode(str: string): string {
  return Buffer.from(str, 'utf8').toString('base64');
}

function formatBaseUrl(scheme: 'http' | 'https', host: string, port: number): string {
  const urlHost = host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
  if ((scheme === 'http' && port === 80) || (scheme === 'https' && port === 443)) {
    return `${scheme}://${urlHost}`;
  }
  return `${scheme}://${urlHost}:${port}`;
}

function extractMacFromText(text: string): string {
  const m = text.match(
    /\b([0-9a-f]{2}(?::|-)[0-9a-f]{2}(?::|-)[0-9a-f]{2}(?::|-)[0-9a-f]{2}(?::|-)[0-9a-f]{2}(?::|-)[0-9a-f]{2}|[0-9a-f]{4}\.[0-9a-f]{4}\.[0-9a-f]{4})\b/i,
  );
  return m ? normalizeMac(m[1]).toUpperCase() : '';
}

function parsePonPortCountFromHtml(html: string): number | undefined {
  const ponSpanMatches = html.match(/>PON\d+<\/span>/gi);
  if (ponSpanMatches && ponSpanMatches.length > 0) return ponSpanMatches.length;
  const ponImgMatches = html.match(/pon-port\.png/gi);
  if (ponImgMatches && ponImgMatches.length > 0) return ponImgMatches.length;
  const optMatches = [...html.matchAll(/<option[^>]*>\s*(?:EPON|GPON|PON)\s*0?\/?(\d+)\s*<\/option>/gi)];
  if (optMatches.length > 0) {
    const nums = optMatches.map((m) => Number(m[1])).filter((n) => Number.isFinite(n) && n > 0 && n <= 32);
    if (nums.length > 0) return Math.max(...nums);
  }
  const jsMatch = html.match(/(?:pon_?num|ponPorts?|max_pon)\s*[:=]\s*(\d{1,2})/i);
  if (jsMatch) {
    const n = Number(jsMatch[1]);
    if (n >= 1 && n <= 32) return n;
  }
  return undefined;
}

async function expandFrames(
  scheme: 'http' | 'https',
  host: string,
  port: number,
  html: string,
  basePath: string,
  extraHeaders: Record<string, string>,
  cookieJar: { value: string },
  timeoutMs: number,
): Promise<string[]> {
  if (!/<frame[\s>]/i.test(html)) return [];
  const frameSrcs = [...html.matchAll(/<frame[^>]+src=["']([^"']+)["']/gi)]
    .map((m) => resolveRelativePath(basePath, m[1]))
    .slice(0, 5);
  if (frameSrcs.length === 0) return [];
  const frames = await Promise.allSettled(
    frameSrcs.map((fp) =>
      httpRequest(scheme, host, port, fp, {
        headers: extraHeaders,
        timeoutMs,
        cookieJar,
      }),
    ),
  );
  return frames
    .filter((f): f is PromiseFulfilledResult<HttpResponseData & { finalPath: string }> => f.status === 'fulfilled')
    .map((f) => f.value.body);
}

/**
 * Brand-specific HTTP / HTTPS login handlers matching exact OLT firmware protocols:
 * VSOL (EPON / GPON / GPON R), HSGQ (EPON / GPON), C-Data (Standard / FD11 / FD12),
 * BDCOM (EPON / EPON+ / EPON NEW / GPON), Corelink (EPON / EPON OLD), Pyhome, TBS.
 * Returns null only for Generic / unrecognized brands so generic form probing runs.
 */
async function authenticateBrandHttpOlt(
  scheme: 'http' | 'https',
  target: OltRequestTarget,
  remMs: (cap?: number) => number,
  diag?: OltDiagnostics,
): Promise<CachedHttpSession | null> {
  const brand = target.brand.trim().toLowerCase();
  const mode = target.mode.trim().toUpperCase();
  const baseUrl = formatBaseUrl(scheme, target.host, target.port);
  const cookieJar = { value: '' };
  const user = target.username || '';
  const pass = target.password || '';

  const brandHelpers: BrandHelpers = {
    httpRequest,
    normalizeMac,
    stripTags,
    extractHtmlTables,
    extractOnusFromHtmlOrJson,
    extractMacFromText,
    formatBaseUrl,
    parsePonPortCountFromHtml,
  };

  // 1. VSOL (EPON, GPON, GPON R)
  // Step 1: Probe login page (/action/login.html or /) -> inspect form/fields/SessionKey/captcha/cookies
  // Step 2: Submit credentials cleanly -> handle dynamic form action, MD5/b64 fallback if form requires it
  // Step 3: Validate real active session (NEVER HTTP 200 alone!) via cookies/SessionKey + /action/systeminfo.html / /action/system_info.html
  if (isVsolBrand(brand)) {
    if (!user || !pass) throw new Error('VSOL OLT requires Username and Password');
    const isGponR = mode === 'GPON R' || mode.includes('GPON R');
    const isGpon = mode.includes('GPON');
    const basicHeader = `Basic ${b64Encode(`${user}:${pass}`)}`;

    if (diag) diag.loginRequest = `GET /action/login.html (${scheme.toUpperCase()})`;

    // Touch login page first so session cookie / CSRF / SessionKey is issued and real form action is inspected
    let entryErrMsg = '';
    let entryRes = await httpRequest(scheme, target.host, target.port, '/action/login.html', {
      headers: { Referer: `${baseUrl}/` },
      timeoutMs: remMs(scheme === 'https' ? 22000 : 5000),
      cookieJar,
    }).catch((err: any) => {
      entryErrMsg = String(err?.message || '');
      return null;
    });

    if ((!entryRes && !/timed out/i.test(entryErrMsg)) || (entryRes && (entryRes.status === 404 || entryRes.body.trim().length < 20))) {
      const rootRes = await httpRequest(scheme, target.host, target.port, '/', {
        headers: { Referer: `${baseUrl}/` },
        timeoutMs: remMs(scheme === 'https' ? 16000 : 4500),
        cookieJar,
      }).catch(() => null);
      if (rootRes) entryRes = rootRes;
    }

    if (entryRes) {
      if (diag) diag.httpStatus = `HTTP ${entryRes.status} (${entryRes.finalPath})`;
    } else {
      if (diag) diag.httpStatus = entryErrMsg ? `Pre-login note: ${entryErrMsg}` : 'No pre-login page response (continuing POST)';
    }

    // Handle HTTP Basic/Digest challenge if VSOL web UI has gateway auth enabled
    const extraAuthHeaders: Record<string, string> = {};
    if (entryRes && (entryRes.status === 401 || entryRes.status === 403)) {
      const wwwAuth = typeof entryRes.headers['www-authenticate'] === 'string' ? entryRes.headers['www-authenticate'] : '';
      const digestHdr = wwwAuth ? buildDigestAuthHeader(wwwAuth, 'GET', entryRes.finalPath || '/', user, pass) : null;
      extraAuthHeaders['Authorization'] = digestHdr || basicHeader;
      const retryEntry = await httpRequest(scheme, target.host, target.port, entryRes.finalPath || '/', {
        headers: { Referer: `${baseUrl}/`, ...extraAuthHeaders },
        timeoutMs: remMs(scheme === 'https' ? 12000 : 4000),
        cookieJar,
      }).catch(() => null);
      if (retryEntry) entryRes = retryEntry;
      if (entryRes && (entryRes.status === 401 || entryRes.status === 403)) {
        if (diag) {
          diag.loginResponse = `HTTP ${entryRes.status}`;
          diag.authResult = `HTTP ${entryRes.status} Unauthorized`;
        }
        throw new Error(`VSOL authentication failed (HTTP ${entryRes.status})`);
      }
    }

    const entryPath = entryRes?.finalPath || '/action/login.html';
    const entryBody = entryRes?.body || '';
    if (/(?:captcha|verifycode|checkcode|vcode)[^<\n]{0,80}<(?:img|input)/i.test(entryBody)) {
      if (diag) diag.authResult = 'Failed (CAPTCHA required by firmware)';
      throw new Error('VSOL authentication blocked: OLT web login requires CAPTCHA verification');
    }

    const parsedVsolForm = entryBody ? parseLoginForm(entryBody, entryPath) : null;
    const preSessionKey =
      entryBody.match(/SessionKey\.value\s*=\s*['"]([^'"]+)['"]/i)?.[1] ||
      entryBody.match(/name=["']?SessionKey["']?[^>]*value=["']([^"']+)["']/i)?.[1] ||
      parsedVsolForm?.hiddenFields?.['SessionKey'] ||
      '';

    const loginHeaders: Record<string, string> = {
      Referer: `${baseUrl}${entryPath}`,
      Origin: baseUrl,
      'Content-Type': 'application/x-www-form-urlencoded',
      ...extraAuthHeaders,
    };

    // Build ordered candidate POST submissions (never log password/cookie!)
    const candidates: { path: string; body: string; desc: string }[] = [];
    const seenCandidates = new Set<string>();
    const addCandidate = (path: string, body: string, desc: string) => {
      const sig = `${path}|${body.length}|${desc}`;
      if (seenCandidates.has(sig)) return;
      seenCandidates.add(sig);
      candidates.push({ path, body, desc });
    };

    const classicBody = `user=${encodeURIComponent(user)}&pass=${encodeURIComponent(pass)}&button=Login&who=100`;
    if (parsedVsolForm && (parsedVsolForm.userField || parsedVsolForm.passField)) {
      const uField = parsedVsolForm.userField || 'user';
      const pField = parsedVsolForm.passField || 'pass';
      const baseHidden = { ...parsedVsolForm.hiddenFields };
      if (preSessionKey && !baseHidden['SessionKey']) baseHidden['SessionKey'] = preSessionKey;
      const encodedPw = parsedVsolForm.usesMd5
        ? md5Hex(pass)
        : parsedVsolForm.usesBase64
          ? b64Encode(pass)
          : pass;
      const discoveredParams = new URLSearchParams({
        ...baseHidden,
        [uField]: user,
        [pField]: encodedPw,
        ...(parsedVsolForm.action === '/action/main.html' && !('who' in baseHidden) ? { who: '100' } : {}),
      }).toString();
      addCandidate(parsedVsolForm.action, discoveredParams, `POST ${parsedVsolForm.action} (form fields)`);
      if (encodedPw !== pass) {
        const plainParams = new URLSearchParams({
          ...baseHidden,
          [uField]: user,
          [pField]: pass,
        }).toString();
        addCandidate(parsedVsolForm.action, plainParams, `POST ${parsedVsolForm.action} (plain)`);
      }
    }
    addCandidate('/action/main.html', classicBody, 'POST /action/main.html (VSOL standard)');
    if (parsedVsolForm?.action && parsedVsolForm.action !== '/action/main.html') {
      addCandidate(parsedVsolForm.action, classicBody, `POST ${parsedVsolForm.action} (VSOL fields)`);
    }

    const authErrPattern =
      /(?:alert\s*\([^)]*(?:error|invalid|wrong|fail|incorrect|locked|deny)|(?:username|password|user\s*name|login)[^<\n]{0,60}(?:error|invalid|incorrect|wrong|fail|mismatch))/i;

    let loginRes: (HttpResponseData & { finalPath: string }) | null = null;
    let usedDesc = candidates[0]?.desc || 'POST /action/main.html';

    for (let idx = 0; idx < candidates.length; idx++) {
      const cand = candidates[idx];
      if (!cand) continue;
      usedDesc = cand.desc;
      if (diag) {
        diag.loginRequest = `${cand.desc} (${scheme.toUpperCase()})`;
        diag.loginAttempt = `${cand.desc} as "${user}"`;
      }
      const attemptRes = await httpRequest(scheme, target.host, target.port, cand.path, {
        method: 'POST',
        headers: {
          ...loginHeaders,
          'Content-Length': String(Buffer.byteLength(cand.body)),
        },
        body: cand.body,
        timeoutMs: remMs(scheme === 'https' ? 20000 : 5500),
        cookieJar,
      });
      loginRes = attemptRes;
      if (diag) {
        diag.httpStatus = `HTTP ${attemptRes.status} (${attemptRes.finalPath})`;
        diag.loginResponse = `HTTP ${attemptRes.status} (${attemptRes.body.length} bytes via ${attemptRes.finalPath})`;
      }

      if (attemptRes.status === 401 || attemptRes.status === 403) {
        if (diag) diag.authResult = `Failed (HTTP ${attemptRes.status} Unauthorized)`;
        throw new Error(`VSOL authentication failed (HTTP ${attemptRes.status})`);
      }
      if (authErrPattern.test(attemptRes.body)) {
        if (diag) diag.authResult = 'Failed (Invalid username or password reported by OLT)';
        throw new Error('VSOL authentication failed: Invalid username or password');
      }
      // If 404 or server returned the login page again (even on HTTP 200!), try next form candidate if any remain
      const returnedLoginAgain = isLoginPageHtml(attemptRes.body) && attemptRes.body.length < 18000;
      if ((attemptRes.status === 404 || returnedLoginAgain) && idx + 1 < candidates.length) {
        continue;
      }
      if (attemptRes.status === 404) {
        if (diag) diag.authResult = `Endpoint Not Found (HTTP 404 on ${cand.path})`;
        throw new Error(`VSOL login endpoint not found (HTTP 404 on ${cand.path})`);
      }
      if (attemptRes.status >= 500) {
        if (diag) diag.authResult = `OLT Server Error (HTTP ${attemptRes.status})`;
        throw new Error(`VSOL OLT returned server error (HTTP ${attemptRes.status})`);
      }
      if (returnedLoginAgain) {
        if (diag) diag.authResult = 'Failed (OLT returned login page after POST)';
        throw new Error('VSOL authentication failed: Invalid username or password (returned to login screen)');
      }
      break;
    }

    if (!loginRes) {
      throw new Error('VSOL authentication failed: No response from login endpoint');
    }

    // Check SessionKey / SessionID_R3 / cookies created by login
    const postSessionKey =
      loginRes.body.match(/SessionKey\.value\s*=\s*['"]([^'"]+)['"]/i)?.[1] ||
      loginRes.body.match(/name=["']?SessionKey["']?[^>]*value=["']([^"']+)["']/i)?.[1] ||
      '';
    if (postSessionKey && !/SessionID_R3=/i.test(cookieJar.value)) {
      cookieJar.value = mergeCookies(cookieJar.value, `SessionID_R3=${postSessionKey}`);
    }

    const cookieNames = cookieJar.value
      .split(';')
      .map((c) => c.split('=')[0]?.trim())
      .filter(Boolean);
    const hasCookieOrKey = cookieNames.length > 0 || Boolean(postSessionKey);
    if (diag) {
      diag.sessionCreated = hasCookieOrKey
        ? `Issued (${cookieNames.length} cookie(s)${postSessionKey ? ' + SessionKey' : ''})`
        : 'Pending verification (no Set-Cookie header yet)';
    }

    // Step 3: Validate active session against protected system info pages (/action/systeminfo.html | /action/system_info.html)
    const primarySysPath = isGpon || isGponR ? '/action/systeminfo.html' : '/action/system_info.html';
    const fallbackSysPath = isGpon || isGponR ? '/action/system_info.html' : '/action/systeminfo.html';
    const sysHeaders: Record<string, string> = {
      Referer: `${baseUrl}/action/main.html`,
      ...extraAuthHeaders,
    };
    if (diag) {
      diag.connectionState = 'FETCHING_DEVICE_INFO';
      diag.deviceInfo = `Requesting ${primarySysPath}...`;
    }

    let sysRes = await httpRequest(scheme, target.host, target.port, primarySysPath, {
      headers: sysHeaders,
      timeoutMs: remMs(scheme === 'https' ? 14000 : 5000),
      cookieJar,
    }).catch(() => null);

    if (!sysRes || sysRes.status >= 400 || sysRes.body.trim().length < 40) {
      const altSys = await httpRequest(scheme, target.host, target.port, fallbackSysPath, {
        headers: sysHeaders,
        timeoutMs: remMs(scheme === 'https' ? 12000 : 4000),
        cookieJar,
      }).catch(() => null);
      if (altSys && altSys.status < 400 && altSys.body.trim().length >= 40) {
        sysRes = altSys;
      }
    }

    if (sysRes && (sysRes.status === 401 || sysRes.status === 403 || isLoginPageHtml(sysRes.body))) {
      if (diag) {
        diag.authResult = 'Failed (Session rejected / redirected to login)';
        diag.sessionCreated = 'Invalid Session (redirected back to login page)';
        diag.deviceInfo = 'Rejected';
      }
      throw new Error('VSOL authentication failed: Session redirected back to login page');
    }

    const frameBodies = await expandFrames(
      scheme,
      target.host,
      target.port,
      loginRes.body,
      loginRes.finalPath || '/action/main.html',
      sysHeaders,
      cookieJar,
      remMs(scheme === 'https' ? 10000 : 3500),
    );
    const frameHasLogin = frameBodies.some((fb) => isLoginPageHtml(fb));
    if (frameHasLogin && (!sysRes || sysRes.status >= 400)) {
      if (diag) {
        diag.authResult = 'Failed (Frame redirected to login page)';
        diag.sessionCreated = 'Invalid Session';
      }
      throw new Error('VSOL authentication failed: Frame session redirected to login page');
    }

    const combinedHtml = [sysRes?.body || '', loginRes.body, ...frameBodies].filter(Boolean).join('\n');
    const sessionKeyMatch =
      combinedHtml.match(/SessionKey\.value\s*=\s*['"]([^'"]+)['"]/i) ||
      combinedHtml.match(/name=["']?SessionKey["']?[^>]*value=["']([^"']+)["']/i);
    if (sessionKeyMatch?.[1] && !/SessionID_R3=/i.test(cookieJar.value)) {
      cookieJar.value = mergeCookies(cookieJar.value, `SessionID_R3=${sessionKeyMatch[1]}`);
    }

    // Never accept bare HTTP 200 without verifying actual active session indicators
    const hasVerifiedSysPage = Boolean(sysRes && sysRes.status === 200 && !isLoginPageHtml(sysRes.body) && sysRes.body.trim().length >= 40);
    const hasPanelContent =
      /<frame[\s>]/i.test(loginRes.body) ||
      /system_?info|onuauthinfo|gpononuauthinfo|onuinfo|poninfo/i.test(combinedHtml) ||
      Boolean(sessionKeyMatch?.[1]);

    if (!hasVerifiedSysPage && !hasPanelContent && cookieJar.value.trim() === '') {
      if (diag) {
        diag.authResult = `Invalid Session (HTTP ${loginRes.status} without active session)`;
        diag.sessionCreated = 'Failed (no session cookie, SessionKey, or system panel)';
        diag.deviceInfo = 'Unavailable';
      }
      throw new Error(`VSOL login validation failed via ${usedDesc}: HTTP ${loginRes.status} without active session`);
    }

    const parsedOverview = parseVsolOverviewHtml(combinedHtml, mode, brandHelpers);
    const mac = parsedOverview.macAddress || extractMacFromText(sysRes?.body || combinedHtml);
    const ponCount = parsedOverview.ponPortCount ?? parsePonPortCountFromHtml(combinedHtml);

    const finalCookieNames = cookieJar.value
      .split(';')
      .map((c) => c.split('=')[0]?.trim())
      .filter(Boolean);
    if (diag) {
      diag.authResult = `OK (Authenticated via ${usedDesc})`;
      diag.sessionCreated = `Active (${finalCookieNames.length ? finalCookieNames.join(', ') : 'Session verified'})`;
      diag.deviceInfo = `OK (MAC: ${mac || 'N/A'}, PON: ${ponCount ?? 'N/A'})`;
      diag.connectionState = 'AUTHENTICATED';
    }

    const vsolSess: CachedHttpSession = {
      scheme,
      cookieJar,
      extraHeaders: { Referer: `${baseUrl}/action/main.html`, ...extraAuthHeaders },
      landingHtml: combinedHtml,
      discoveredPaths: [
        ...new Set([
          ...extractDiscoveredPaths(combinedHtml, '/action/main.html'),
          ...(isGpon || isGponR
            ? ['/action/gpononuauthinfo.html', '/action/onuauthinfo.html', '/action/gpononuinfo.html', '/action/onuinfo.html', '/action/gpononuopticalinfo.html', '/action/pononuopticalinfo.html', '/action/onuopm.html']
            : ['/action/onuauthinfo.html?select=255', '/action/onuinfo.html', '/action/onuopmdiag.html?select=1', '/action/pononuopticalinfo.html', '/action/onuopticalinfo.html', '/action/onuopm.html', '/action/poninfo.html']),
        ]),
      ],
      sessionKey: sessionKeyMatch?.[1] || parsedOverview.sessionKey,
      macAddress: mac || undefined,
      ponPortCount: ponCount,
      sysInfoDetails: parsedOverview.details.length ? parsedOverview.details : undefined,
      brandCpu: parsedOverview.cpu,
      brandMem: parsedOverview.mem,
      brandUptime: parsedOverview.uptime,
      expiresAt: Date.now() + 45000,
    };
    return vsolSess;
  }

  // 2. HSGQ / AVEIS (EPON / GPON) -> POST /userlogin?form=login JSON -> X-Token -> /board?info=system | /board_info
  if (isHsgqBrand(brand)) {
    if (!user || !pass) throw new Error('HSGQ OLT requires Username and Password');
    const md5Key = md5Hex(`${user}:${pass}`);
    const payload = JSON.stringify({
      method: 'set',
      param: {
        name: user,
        key: md5Key,
        value: b64Encode(pass),
        captcha_v: '',
        captcha_f: '',
      },
    });
    const loginRes = await httpRequest(scheme, target.host, target.port, '/userlogin?form=login', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Token': 'null',
        Referer: `${baseUrl}/`,
        Origin: baseUrl,
        'Content-Length': String(Buffer.byteLength(payload)),
      },
      body: payload,
      timeoutMs: remMs(4500),
      cookieJar,
    }).catch(() => null);
    if (!loginRes || loginRes.status === 404) return null;
    let parsed: any = null;
    try {
      parsed = JSON.parse(loginRes.body);
    } catch {
      return null;
    }
    if (parsed?.code !== 1) {
      throw new Error(parsed?.message || 'HSGQ authentication failed: invalid username or password');
    }
    let xToken =
      String(loginRes.headers['x-token'] || loginRes.headers['token'] || '').trim();
    if (!xToken) {
      const m = cookieJar.value.match(/(?:token|X-Token)=([^;]+)/i);
      if (m) xToken = m[1].trim();
    }
    if (!xToken) {
      xToken = String(parsed?.data?.token || parsed?.token || '').trim() || md5Key;
    }

    const tokenHeaders: Record<string, string> = {
      'X-Token': xToken,
      token: xToken,
      Referer: `${baseUrl}/`,
    };
    const isGpon = mode.includes('GPON');
    const boardPath = isGpon ? '/board_info' : '/board?info=system';
    let boardRes = await httpRequest(scheme, target.host, target.port, boardPath, {
      headers: tokenHeaders,
      timeoutMs: remMs(3500),
      cookieJar,
    }).catch(() => null);
    if (!boardRes || boardRes.status >= 400) {
      boardRes = await httpRequest(
        scheme,
        target.host,
        target.port,
        isGpon ? '/board?info=system' : '/board_info',
        { headers: tokenHeaders, timeoutMs: remMs(2500), cookieJar },
      ).catch(() => null);
    }

    const details: [string, string][] = [];
    let macAddress = '';
    let ponPortCount: number | undefined;
    let brandCpu: number | null = null;
    let brandMem: number | null = null;
    let brandUptime: string | null = null;

    if (boardRes?.body) {
      try {
        const bJson = JSON.parse(boardRes.body);
        const d = bJson?.data || bJson;
        if (d && typeof d === 'object') {
          if (d.macaddr) macAddress = normalizeMac(d.macaddr).toUpperCase();
          if (Number(d.ponports) > 0) ponPortCount = Number(d.ponports);
          if (d.cpu_usage !== undefined) brandCpu = Math.min(100, Math.round(Number(d.cpu_usage)));
          if (d.mem_usage !== undefined) brandMem = Math.min(100, Math.round(Number(d.mem_usage)));
          if (d.uptime !== undefined) brandUptime = String(d.uptime);
          if (d.cpu_usage !== undefined) details.push(['CPU Usage', `${Math.min(100, Math.round(Number(d.cpu_usage)))}%`]);
          if (d.voltage !== undefined && d.voltage !== '') details.push(['Voltage', /v$/i.test(String(d.voltage)) ? String(d.voltage) : `${d.voltage} V`]);
          for (const [k, label] of [
            ['product_name', 'Device Model'],
            ['sys_name', 'System Name'],
            ['hw_version', 'Hardware Version'],
            ['sw_version', 'Software Version'],
            ['fw_version', 'Firmware Version'],
            ['macaddr', 'MAC Address'],
            ['ponports', 'PON Ports'],
          ] as const) {
            if (d[k] !== undefined && d[k] !== '') details.push([label, String(d[k])]);
          }
          if (!d.fw_version && d.sw_version) details.push(['Firmware Version', String(d.sw_version)]);
        }
      } catch {
        // ignore parse fallback
      }
    }

    return {
      scheme,
      cookieJar,
      extraHeaders: tokenHeaders,
      landingHtml: boardRes?.body || loginRes.body,
      discoveredPaths: isGpon
        ? ['/gponont_mgmt?form=auth', '/gponont_mgmt?form=info', '/onutable', '/pon_mac?form=pon_mac']
        : ['/onutable', '/onu_allow_list?form=onulist', '/pon_mac?form=pon_mac', '/onu_info?form=base-info'],
      xToken,
      macAddress: macAddress || undefined,
      ponPortCount,
      sysInfoDetails: details.length ? details : undefined,
      brandCpu,
      brandMem,
      brandUptime,
      expiresAt: Date.now() + 45000,
    };
  }

  // 3. C-Data / ECOM / LightX (Standard /cgi-bin/h.cgi?module=sys_login, EPON FD11, EPON/GPON FD12)
  if (isCdataBrand(brand)) {
    if (!user || !pass) throw new Error('C-Data OLT requires Username and Password');

    const requestedFlavor = mode.includes('FD11')
      ? 'FD11'
      : mode.includes('FD12') && mode.includes('GPON')
        ? 'FD12 GPON'
        : mode.includes('FD12')
          ? 'FD12'
          : 'FD13';
    const flavorOrder = [
      requestedFlavor,
      ...(['FD13', 'FD12 GPON', 'FD12', 'FD11'].filter((f) => f !== requestedFlavor)),
    ];

    let lastCdataErr: Error | null = null;
    for (const flavor of flavorOrder) {
      if (flavor === 'FD11') {
        const jar = { value: 'cooLang=en; userMode=1; timeOut=10' };
        const body = `setLang=en&username=${encodeURIComponent(user)}&passwd=${encodeURIComponent(pass)}`;
        const res = await httpRequest(scheme, target.host, target.port, '/cgi/login.php', {
          method: 'POST',
          followRedirects: false,
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
            Referer: `${baseUrl}/cgi/login.php`,
            'Content-Length': String(Buffer.byteLength(body)),
          },
          body,
          timeoutMs: remMs(3500),
          cookieJar: jar,
        }).catch(() => null);
        if (!res || res.status === 404) {
          lastCdataErr = new Error('C-Data FD11 endpoint not found');
          continue;
        }
        if (!/coouser|coologin/i.test(jar.value) && isLoginPageHtml(res.body)) {
          lastCdataErr = new Error('C-Data FD11 authentication failed: invalid username or password');
          continue;
        }
        const sysRes = await httpRequest(
          scheme,
          target.host,
          target.port,
          `/cgi/index.php?page=main&isajax=1&tab=gene&runtab=1&random=${Math.random()}`,
          { headers: { Referer: `${baseUrl}/cgi/index.php` }, timeoutMs: remMs(3200), cookieJar: jar },
        ).catch(() => res);
        if (sysRes && sysRes.status === 200 && !isLoginPageHtml(sysRes.body)) {
          return {
            scheme,
            cookieJar: jar,
            extraHeaders: { Referer: `${baseUrl}/cgi/index.php`, 'X-Requested-With': 'XMLHttpRequest' },
            landingHtml: sysRes.body || res.body,
            discoveredPaths: [
              '/cgi/index.php?page=onu&isajax=1',
              '/cgi/index.php?page=onu_list&isajax=1',
              '/cgi/onu.php?isajax=1',
            ],
            macAddress: extractMacFromText(sysRes.body || res.body) || undefined,
            ponPortCount: parsePonPortCountFromHtml(sysRes.body || res.body),
            detectedMode: 'FD11',
            expiresAt: Date.now() + 45000,
          };
        }
      } else if (flavor === 'FD12' || flavor === 'FD12 GPON') {
        const jar = { value: 'Cookie_Language=en' };
        const body = `language=en&username=${encodeURIComponent(b64Encode(user))}&passwd=${encodeURIComponent(b64Encode(pass))}`;
        const res = await httpRequest(scheme, target.host, target.port, '/cgi/login.php', {
          method: 'POST',
          followRedirects: false,
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
            Referer: `${baseUrl}/cgi/login.php`,
            'Content-Length': String(Buffer.byteLength(body)),
          },
          body,
          timeoutMs: remMs(3500),
          cookieJar: jar,
        }).catch(() => null);
        if (!res || res.status === 404) {
          lastCdataErr = new Error('C-Data FD12 endpoint not found');
          continue;
        }
        if (!/cookie_login|cookie_sid/i.test(jar.value) && isLoginPageHtml(res.body)) {
          lastCdataErr = new Error('C-Data FD12 authentication failed: invalid username or password');
          continue;
        }
        const sysRes = await httpRequest(
          scheme,
          target.host,
          target.port,
          `/cgi/home.php?fun=system&isajax=1&random=${Math.random()}`,
          { headers: { Referer: `${baseUrl}/cgi/home.php` }, timeoutMs: remMs(3200), cookieJar: jar },
        ).catch(() => res);
        if (sysRes && sysRes.status === 200 && !isLoginPageHtml(sysRes.body)) {
          return {
            scheme,
            cookieJar: jar,
            extraHeaders: { Referer: `${baseUrl}/cgi/home.php`, 'X-Requested-With': 'XMLHttpRequest' },
            landingHtml: sysRes.body || res.body,
            discoveredPaths: [
              `/cgi/home.php?fun=onu&isajax=1&random=${Math.random()}`,
              `/cgi/home.php?fun=onu_list&isajax=1&random=${Math.random()}`,
            ],
            macAddress: extractMacFromText(sysRes.body || res.body) || undefined,
            ponPortCount: parsePonPortCountFromHtml(sysRes.body || res.body),
            detectedMode: flavor,
            expiresAt: Date.now() + 45000,
          };
        }
      } else {
        // Standard C-Data FD13 (/cgi-bin/h.cgi?module=sys_login)
        const jar = { value: '' };
        const loginAttempt = async (payloadObj: Record<string, any>) => {
          const payload = JSON.stringify(payloadObj);
          return httpRequest(scheme, target.host, target.port, '/cgi-bin/h.cgi?module=sys_login', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Referer: `${baseUrl}/`,
              Origin: baseUrl,
              'Content-Length': String(Buffer.byteLength(payload)),
            },
            body: payload,
            timeoutMs: remMs(3500),
            cookieJar: jar,
          });
        };
        let loginRes = await loginAttempt({ Usrname: user, Password: md5Hex(pass) }).catch(() => null);
        if (!loginRes || loginRes.status === 404) {
          lastCdataErr = new Error('C-Data FD13 endpoint not found');
          continue;
        }
        let loginJson: any = {};
        try {
          loginJson = JSON.parse(loginRes.body);
        } catch {
          loginJson = {};
        }
        if (loginJson?.code !== 0) {
          const retry = await loginAttempt({ Usrname: user, Password: pass, LoginType: 1 }).catch(() => null);
          if (retry) {
            loginRes = retry;
            try {
              loginJson = JSON.parse(loginRes.body);
            } catch {
              loginJson = null;
            }
          }
        }
        if (!loginJson || loginJson?.code !== 0) {
          const msg = loginJson?.msg || loginJson?.message || `C-Data authentication failed (HTTP ${loginRes.status})`;
          if (loginJson && typeof loginJson.code === 'number') {
            throw new Error(msg);
          }
          lastCdataErr = new Error(msg);
          continue;
        }
        const cToken = String(loginJson?.data?.token || loginJson?.token || '').trim();
        const cHeaders: Record<string, string> = {
          Referer: `${baseUrl}/`,
          ...(cToken ? { token: cToken } : {}),
        };
        const devInfoRes = await httpRequest(scheme, target.host, target.port, '/cgi-bin/h.cgi?module=sys_dev_info', {
          headers: cHeaders,
          timeoutMs: remMs(3200),
          cookieJar: jar,
        }).catch(() => null);

        return {
          scheme,
          cookieJar: jar,
          extraHeaders: cHeaders,
          landingHtml: devInfoRes?.body || loginRes.body,
          discoveredPaths: [
            '/cgi-bin/h.cgi?module=onu_list',
            '/cgi-bin/h.cgi?module=onu_info',
            '/cgi-bin/h.cgi?module=epon_onu_list',
            '/cgi-bin/h.cgi?module=gpon_onu_list',
          ],
          xToken: cToken || undefined,
          macAddress: extractMacFromText(devInfoRes?.body || '') || undefined,
          ponPortCount: parsePonPortCountFromHtml(devInfoRes?.body || ''),
          detectedMode: mode.includes('GPON') ? 'GPON' : 'EPON',
          expiresAt: Date.now() + 45000,
        };
      }
    }
    if (lastCdataErr && !/endpoint not found/i.test(lastCdataErr.message)) throw lastCdataErr;
    return null;
  }

  // 4. BDCOM / BDPON / DBcone (EPON Basic -> /systemstate.asp, EPON+ -> /goform/LoginNamePass, GPON / EPON NEW)
  if (isBdcomBrand(brand) || isDbconeBrand(brand)) {
    if (!user || !pass) throw new Error(`${brand} OLT requires Username and Password`);
    const requestedBdcom = mode === 'EPON+' ? 'EPON+' : (mode === 'GPON' || mode === 'EPON NEW') ? mode : 'EPON';
    const bdcomOrder = [requestedBdcom, ...(['EPON', 'EPON+', 'EPON NEW', 'GPON'].filter((m) => m !== requestedBdcom))];
    let sawBdcomPanel = false;

    for (const bdMode of bdcomOrder) {
      const jar = { value: '' };
      const isPlus = bdMode === 'EPON+';
      const isGponOrNew = bdMode === 'GPON' || bdMode === 'EPON NEW';

      if (isPlus) {
        jar.value = `username=${b64Encode(user)}`;
        const body = `username=${encodeURIComponent(b64Encode(user))}&password=${encodeURIComponent(b64Encode(pass))}`;
        await httpRequest(scheme, target.host, target.port, '/goform/LoginNamePass', {
          method: 'POST',
          followRedirects: false,
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
            Referer: `${baseUrl}/`,
            'Content-Length': String(Buffer.byteLength(body)),
          },
          body,
          timeoutMs: remMs(3500),
          cookieJar: jar,
        }).catch(() => null);
      } else if (isGponOrNew) {
        jar.value = `username=${b64Encode(user)}; password=${sha256Hex(pass)}`;
        const body = `username=${encodeURIComponent(user)}&password=${encodeURIComponent(pass)}`;
        const r1 = await httpRequest(scheme, target.host, target.port, '/goform/LoginNamePass', {
          method: 'POST',
          followRedirects: false,
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
            Referer: `${baseUrl}/`,
            'Content-Length': String(Buffer.byteLength(body)),
          },
          body,
          timeoutMs: remMs(3500),
          cookieJar: jar,
        }).catch(() => null);
        if (r1 && !/gsessionid/i.test(jar.value) && isLoginPageHtml(r1.body)) {
          jar.value = `username=${b64Encode(user)}; password=${b64Encode(pass)}`;
          await httpRequest(scheme, target.host, target.port, '/goform/LoginNamePass', {
            method: 'POST',
            followRedirects: false,
            headers: {
              'Content-Type': 'application/x-www-form-urlencoded',
              Referer: `${baseUrl}/`,
              'Content-Length': String(Buffer.byteLength(body)),
            },
            body,
            timeoutMs: remMs(3000),
            cookieJar: jar,
          }).catch(() => null);
        }
      }

      const authHeaders: Record<string, string> = {
        Referer: `${baseUrl}/`,
        ...(!isPlus && !isGponOrNew ? { Authorization: `Basic ${b64Encode(`${user}:${pass}`)}` } : {}),
      };
      const sysRes = await httpRequest(scheme, target.host, target.port, '/systemstate.asp', {
        headers: authHeaders,
        timeoutMs: remMs(3500),
        cookieJar: jar,
      }).catch(() => null);

      if (sysRes && sysRes.status !== 404) sawBdcomPanel = true;
      if (!sysRes || sysRes.status === 401 || sysRes.status === 403 || sysRes.status === 404 || isLoginPageHtml(sysRes.body)) {
        continue;
      }

      const onuIntfRes = isGponOrNew
        ? await httpRequest(scheme, target.host, target.port, '/onuselectintfstate.asp', {
            headers: authHeaders,
            timeoutMs: remMs(2500),
            cookieJar: jar,
          }).catch(() => null)
        : null;

      const combined = [sysRes.body, onuIntfRes?.body || ''].join('\n');
      const macVar = combined.match(/var\s+macaddr\s*=\s*["']([^"']+)["']/i);
      return {
        scheme,
        cookieJar: jar,
        extraHeaders: authHeaders,
        landingHtml: combined,
        discoveredPaths: [
          ...new Set([
            ...extractDiscoveredPaths(combined, '/systemstate.asp'),
            '/onulist.asp',
            '/onuList.asp',
            '/onustatus.asp',
            '/onuselectintfstate.asp',
            '/epononuinfo.asp',
            '/gpononuinfo.asp',
          ]),
        ],
        macAddress: (macVar ? normalizeMac(macVar[1]).toUpperCase() : extractMacFromText(combined)) || undefined,
        ponPortCount: parsePonPortCountFromHtml(combined),
        detectedMode: bdMode,
        expiresAt: Date.now() + 45000,
      };
    }
    if (sawBdcomPanel) throw new Error(`${brand} authentication failed: invalid username or password`);
    return null;
  }

  // 5. Corelink / Core linke (EPON /sw.cgi, EPON OLD /system.asp, or generic web panel fallback)
  if (isCorelinkBrand(brand)) {
    if (!user || !pass) throw new Error('Corelink OLT requires Username and Password');

    const tryCorelinkOld = async (): Promise<CachedHttpSession | null> => {
      const jar = { value: '' };
      const authHeaders: Record<string, string> = {
        Authorization: `Basic ${b64Encode(`${user}:${pass}`)}`,
        Referer: `${baseUrl}/`,
      };
      const sysRes = await httpRequest(scheme, target.host, target.port, '/system.asp', {
        headers: authHeaders,
        timeoutMs: remMs(3500),
        cookieJar: jar,
      }).catch(() => null);
      if (!sysRes || sysRes.status === 404) return null;
      if (sysRes.status === 401 || sysRes.status === 403 || isLoginPageHtml(sysRes.body)) {
        throw new Error('Corelink EPON OLD authentication failed');
      }
      const ponRes = await httpRequest(scheme, target.host, target.port, '/onuOverviewPonList.asp', {
        headers: authHeaders,
        timeoutMs: remMs(2800),
        cookieJar: jar,
      }).catch(() => null);
      const combined = [sysRes.body, ponRes?.body || ''].join('\n');
      return {
        scheme,
        cookieJar: jar,
        extraHeaders: authHeaders,
        landingHtml: combined,
        discoveredPaths: ['/onuOverviewPonList.asp', '/onuList.asp', '/onuInfo.asp', '/onuStatus.asp'],
        macAddress: extractMacFromText(combined) || undefined,
        ponPortCount: parsePonPortCountFromHtml(combined),
        detectedMode: 'EPON OLD',
        expiresAt: Date.now() + 45000,
      };
    };

    const tryCorelinkCgi = async (): Promise<CachedHttpSession | null> => {
      const jar = { value: '' };
      const cgiHeaders: Record<string, string> = {
        'Content-Type': 'uni_mars_ap',
        'X-Requested-With': 'XMLHttpRequest',
        Origin: baseUrl,
        Referer: `${baseUrl}/`,
      };
      const loginBody = `set=login&user=${b64Encode(`${user}&${pass}`)}`;
      const loginRes = await httpRequest(scheme, target.host, target.port, '/sw.cgi', {
        method: 'POST',
        headers: { ...cgiHeaders, 'Content-Length': String(Buffer.byteLength(loginBody)) },
        body: loginBody,
        timeoutMs: remMs(3500),
        cookieJar: jar,
      }).catch(() => null);
      if (!loginRes || loginRes.status === 404) return null;
      if (/err|fail|invalid|denied/i.test(loginRes.body) && !/ok|success/i.test(loginRes.body)) {
        throw new Error('Corelink authentication failed: invalid username or password');
      }
      const sysBody = 'get=sysinfo2&sysunit=1';
      const sysRes = await httpRequest(scheme, target.host, target.port, '/sw.cgi', {
        method: 'POST',
        headers: { ...cgiHeaders, 'Content-Length': String(Buffer.byteLength(sysBody)) },
        body: sysBody,
        timeoutMs: remMs(3200),
        cookieJar: jar,
      }).catch(() => loginRes);
      const macMatch = sysRes.body.match(/sys_mac\s*=\s*["']([^"']+)["']/i);
      return {
        scheme,
        cookieJar: jar,
        extraHeaders: cgiHeaders,
        landingHtml: sysRes.body,
        discoveredPaths: ['/sw.cgi'],
        macAddress: macMatch ? normalizeMac(macMatch[1]).toUpperCase() : extractMacFromText(sysRes.body) || undefined,
        ponPortCount: parsePonPortCountFromHtml(sysRes.body),
        detectedMode: 'EPON',
        expiresAt: Date.now() + 45000,
      };
    };

    if (mode === 'EPON OLD') {
      const s = (await tryCorelinkOld()) || (await tryCorelinkCgi());
      if (s) return s;
    } else {
      const s = (await tryCorelinkCgi()) || (await tryCorelinkOld());
      if (s) return s;
    }
    return null;
  }

  // 6. Pyhome / Phyhome -> GET /goform/login?username=...&password=... -> /status/basicinfo.asp
  if (isPyhomeBrand(brand)) {
    if (!user || !pass) throw new Error('Pyhome OLT requires Username and Password');
    const loginPath = `/goform/login?username=${encodeURIComponent(user)}&password=${encodeURIComponent(pass)}`;
    const loginRes = await httpRequest(scheme, target.host, target.port, loginPath, {
      headers: { Referer: `${baseUrl}/login.asp?errNo=0` },
      timeoutMs: remMs(4000),
      cookieJar,
    }).catch(() => null);
    if (!loginRes || loginRes.status === 404) return null;
    if (loginRes.status === 401 || loginRes.status === 403 || isLoginPageHtml(loginRes.body)) {
      throw new Error('Pyhome authentication failed: invalid username or password');
    }
    const sysRes = await httpRequest(scheme, target.host, target.port, '/status/basicinfo.asp', {
      headers: { Referer: `${baseUrl}/` },
      timeoutMs: remMs(3500),
      cookieJar,
    }).catch(() => loginRes);
    const sysArrMatch = sysRes.body.match(/sysArr\s*\[\s*4\s*\]\s*=\s*["']([^"']+)["']/i);
    return {
      scheme,
      cookieJar,
      extraHeaders: { Referer: `${baseUrl}/` },
      landingHtml: sysRes.body,
      discoveredPaths: ['/onuinfo.asp?ponId=83886081&errNo=0&onuId=0', '/onuinfo.asp'],
      macAddress: sysArrMatch ? normalizeMac(sysArrMatch[1]).toUpperCase() : extractMacFromText(sysRes.body) || undefined,
      ponPortCount: parsePonPortCountFromHtml(sysRes.body),
      expiresAt: Date.now() + 45000,
    };
  }

  // 7. TBS -> POST /login/Auth JSON -> /goform/getSysStatus
  if (isTbsBrand(brand)) {
    if (!user || !pass) throw new Error('TBS OLT requires Username and Password');
    cookieJar.value = `bLanguage=en; _:USERNAME:_=${user}`;
    const payload = JSON.stringify({ userName: user, password: b64Encode(pass) });
    const loginRes = await httpRequest(scheme, target.host, target.port, '/login/Auth', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Referer: `${baseUrl}/`,
        Origin: baseUrl,
        'Content-Length': String(Buffer.byteLength(payload)),
      },
      body: payload,
      timeoutMs: remMs(4000),
      cookieJar,
    }).catch(() => null);
    if (!loginRes || loginRes.status === 404) return null;
    let parsed: any = {};
    try {
      parsed = JSON.parse(loginRes.body);
    } catch {
      return null;
    }
    if (String(parsed?.errCode || '').toLowerCase() !== 'success') {
      throw new Error(parsed?.errMsg || 'TBS authentication failed: invalid username or password');
    }
    const sysRes = await httpRequest(scheme, target.host, target.port, `/goform/getSysStatus?${Math.random()}`, {
      headers: { Referer: `${baseUrl}/` },
      timeoutMs: remMs(3500),
      cookieJar,
    }).catch(() => loginRes);
    return {
      scheme,
      cookieJar,
      extraHeaders: { Referer: `${baseUrl}/` },
      landingHtml: sysRes.body,
      discoveredPaths: ['/goform/getOnuList', '/goform/getOnuStatus', '/goform/getPonOnuInfo'],
      macAddress: extractMacFromText(sysRes.body) || undefined,
      ponPortCount: parsePonPortCountFromHtml(sysRes.body),
      expiresAt: Date.now() + 45000,
    };
  }

  return null;
}

async function authenticateHttpOlt(
  target: OltRequestTarget,
  diag?: OltDiagnostics,
): Promise<CachedHttpSession> {
  let scheme: 'http' | 'https' =
    target.protocol.toUpperCase() === 'HTTPS' || target.port === 443 ? 'https' : 'http';
  let activePort = target.port;
  let activeTarget = { ...target };

  const cacheKey = httpSessionKey(activeTarget, scheme);
  const existing = !target.force ? httpSessionCache.get(cacheKey) : undefined;
  if (existing && existing.expiresAt > Date.now()) {
    if (diag) {
      diag.reachability = `OK (${scheme.toUpperCase()} reachable)`;
      diag.httpStatus = 'HTTP 200 (Active Session)';
      diag.loginRequest = 'Session reused';
      diag.loginResponse = 'Active session verified';
      diag.loginAttempt = `Reused active session for ${activeTarget.host}:${activePort}`;
      diag.authResult = 'OK (Authenticated)';
      diag.sessionCreated = 'Active session present';
      diag.deviceInfo = `OK (MAC: ${existing.macAddress || 'N/A'}, PON: ${existing.ponPortCount ?? 'N/A'})`;
      diag.connectionState = 'AUTHENTICATED';
    }
    return existing;
  }

  const startedAt = Date.now();
  const BUDGET_MS = 50000;
  const remMs = (cap = 6000) => {
    const scaledCap = scheme === 'https' ? Math.max(cap, 15000) : cap;
    return Math.max(1500, Math.min(scaledCap, BUDGET_MS - (Date.now() - startedAt)));
  };

  let tcpLatency = 0;
  try {
    tcpLatency = await probeTcpReachability(activeTarget.host, activePort, 6000);
  } catch (err: any) {
    let probeRecovered = false;
    // If target port was 80/HTTP but failed, auto-probe 443/HTTPS
    if ((activePort === 80 || scheme === 'http') && activePort !== 443) {
      try {
        const altLatency = await probeTcpReachability(activeTarget.host, 443, 4000);
        scheme = 'https';
        activePort = 443;
        activeTarget = { ...activeTarget, port: 443, protocol: 'HTTPS' };
        tcpLatency = altLatency;
        probeRecovered = true;
      } catch {
        // keep original error
      }
    } else if ((activePort === 443 || scheme === 'https') && activePort !== 80) {
      // If target port was 443/HTTPS but failed, auto-probe 80/HTTP
      try {
        const altLatency = await probeTcpReachability(activeTarget.host, 80, 4000);
        scheme = 'http';
        activePort = 80;
        activeTarget = { ...activeTarget, port: 80, protocol: 'HTTP' };
        tcpLatency = altLatency;
        probeRecovered = true;
      } catch {
        // keep original error
      }
    }
    if (!probeRecovered) {
      const rawMsg = String(err?.message || 'Unreachable');
      const cleanReach = /ECONNREFUSED/i.test(rawMsg)
        ? `Connection Refused (${target.host}:${target.port})`
        : /timed out|ETIMEDOUT/i.test(rawMsg)
          ? `Connection Timeout (${target.host}:${target.port})`
          : `Failed (${rawMsg})`;
      if (diag) {
        diag.reachability = cleanReach;
        diag.httpStatus = 'Not reached';
        diag.authResult = 'Skipped (Host unreachable)';
      }
      throw err;
    }
  }

  if (diag) {
    diag.reachability = `OK (TCP ${activeTarget.host}:${activePort} in ${tcpLatency}ms)`;
    diag.connectionState = 'REACHABLE';
    diag.connectionStatus = 'Authenticating';
    diag.loginAttempt = `${activeTarget.brand} (${activeTarget.mode}) via ${scheme.toUpperCase()} (${activeTarget.host}:${activePort})`;
    diag.loginRequest = `Connecting (${activeTarget.brand} ${activeTarget.mode})`;
  }

  const brandHelpers: BrandHelpers = {
    httpRequest,
    normalizeMac,
    stripTags,
    extractHtmlTables,
    extractOnusFromHtmlOrJson,
    extractMacFromText,
    formatBaseUrl,
    parsePonPortCountFromHtml,
  };

  // Try brand-specific Kotlin-matched login protocol first if a known brand is selected
  const brandSession = await authenticateBrandHttpOlt(scheme, activeTarget, remMs, diag).catch(async (authErr: any) => {
    // If TLS error on HTTPS, retry once on HTTP
    if (scheme === 'https' && /ERR_SSL|wrong version|unknown protocol/i.test(String(authErr?.message || ''))) {
      scheme = 'http';
      activePort = 80;
      activeTarget = { ...activeTarget, port: 80, protocol: 'HTTP' };
      return await authenticateBrandHttpOlt(scheme, activeTarget, remMs, diag);
    }
    throw authErr;
  });
  if (brandSession) {
    brandSession.port = activePort;
    if (!brandSession.sysInfoDetails && !isVsolBrand(activeTarget.brand)) {
      Object.assign(brandSession, await fetchBrandOverviewAddons(brandSession, activeTarget, brandHelpers).catch(() => ({})));
    }
    if (diag) {
      if (diag.authResult === 'Pending') diag.authResult = 'OK (Authenticated)';
      if (diag.sessionCreated === 'Pending') {
        diag.sessionCreated = brandSession.xToken ? 'Session token issued' : brandSession.cookieJar.value ? 'Session cookie issued' : 'Verified';
      }
      if (diag.httpStatus === 'Pending') diag.httpStatus = 'HTTP 200';
      if (diag.loginResponse === 'Pending') diag.loginResponse = 'OK (Panel verified)';
      if (diag.deviceInfo === 'Pending') {
        diag.deviceInfo = `OK (MAC: ${brandSession.macAddress || 'N/A'}, PON: ${brandSession.ponPortCount ?? 'N/A'})`;
      }
      diag.connectionState = 'AUTHENTICATED';
    }
    httpSessionCache.set(cacheKey, brandSession);
    return brandSession;
  }

  // MikroTik RouterOS REST over HTTP/HTTPS when selected as Brand=MikroTik
  if (activeTarget.brand.toLowerCase().includes('mikrotik') && activeTarget.username) {
    const basicHeader = `Basic ${b64Encode(`${activeTarget.username}:${activeTarget.password}`)}`;
    const res = await httpRequest(scheme, activeTarget.host, activeTarget.port, '/rest/system/resource', {
      headers: { Authorization: basicHeader },
      timeoutMs: remMs(4000),
    });
    if (res.status === 401 || res.status === 403) {
      throw new Error('MikroTik REST authentication failed: invalid username or password');
    }
    if (res.status >= 200 && res.status < 300) {
      let infoDetails: [string, string][] = [];
      let cpu: number | null = null;
      let uptime: string | null = null;
      try {
        const d = JSON.parse(res.body);
        if (d['cpu-load'] !== undefined) cpu = Math.round(Number(d['cpu-load']));
        if (d['uptime']) uptime = String(d['uptime']);
        infoDetails = [
          ['Device Model', String(d['board-name'] || 'MikroTik')],
          ['Firmware Version', String(d['version'] || 'N/A')],
          ['Architecture', String(d['architecture-name'] || 'N/A')],
        ];
      } catch {
        // ignore JSON parse error
      }
      if (diag) diag.authResult = 'OK (MikroTik REST)';
      const mtSession: CachedHttpSession = {
        scheme,
        port: activePort,
        cookieJar: { value: '' },
        extraHeaders: { Authorization: basicHeader },
        landingHtml: res.body,
        discoveredPaths: ['/rest/interface/print'],
        sysInfoDetails: infoDetails,
        brandCpu: cpu,
        brandUptime: uptime,
        expiresAt: Date.now() + 45000,
      };
      httpSessionCache.set(cacheKey, mtSession);
      return mtSession;
    }
  }

  const baseUrl = formatBaseUrl(scheme, activeTarget.host, activeTarget.port);
  const cookieJar = { value: '' };
  const basicHeader = activeTarget.username
    ? `Basic ${b64Encode(`${activeTarget.username}:${activeTarget.password}`)}`
    : '';
  const extraHeaders: Record<string, string> = {
    Referer: `${baseUrl}/`,
    ...(basicHeader ? { Authorization: basicHeader } : {}),
  };

  let initial = await httpRequest(scheme, activeTarget.host, activeTarget.port, '/', {
    headers: extraHeaders,
    timeoutMs: remMs(4500),
    cookieJar,
  });

  // Handle HTTP Digest authentication if challenged with 401
  if (initial.status === 401 && typeof initial.headers['www-authenticate'] === 'string') {
    const digest = buildDigestAuthHeader(
      initial.headers['www-authenticate'],
      'GET',
      initial.finalPath || '/',
      activeTarget.username,
      activeTarget.password,
    );
    if (digest) {
      extraHeaders['Authorization'] = digest;
      initial = await httpRequest(scheme, activeTarget.host, activeTarget.port, initial.finalPath || '/', {
        headers: extraHeaders,
        timeoutMs: remMs(3500),
        cookieJar,
      });
    }
  }

  if (initial.status === 401 || initial.status === 403) {
    throw new Error(
      `Authentication failed: OLT rejected username or password (HTTP ${initial.status})`,
    );
  }

  let landingHtml = initial.body;

  // If landing is a frameset, check frame children for login form or navigation
  if (/<frame[\s>]/i.test(landingHtml) && !isLoginPageHtml(landingHtml)) {
    const frameBodies = await expandFrames(
      scheme,
      activeTarget.host,
      activeTarget.port,
      landingHtml,
      initial.finalPath,
      extraHeaders,
      cookieJar,
      remMs(2500),
    );
    if (frameBodies.length > 0) {
      landingHtml = [landingHtml, ...frameBodies].join('\n');
    }
  }

  if (isLoginPageHtml(landingHtml)) {
    if (!target.username || !target.password) {
      throw new Error('OLT web panel requires Username and Password');
    }

    const parsedForm = parseLoginForm(landingHtml, initial.finalPath);
    const pwCandidates = [target.password];
    if (parsedForm?.usesMd5) pwCandidates.push(md5Hex(target.password));
    if (parsedForm?.usesBase64) pwCandidates.push(b64Encode(target.password));

    const formPayloads: { path: string; contentType: string; body: string }[] = [];
    if (parsedForm && (parsedForm.userField || parsedForm.passField)) {
      for (const pw of pwCandidates) {
        const params = new URLSearchParams({
          ...parsedForm.hiddenFields,
          [parsedForm.userField || 'username']: target.username,
          [parsedForm.passField || 'password']: pw,
        });
        formPayloads.push({
          path: parsedForm.action,
          contentType: 'application/x-www-form-urlencoded',
          body: params.toString(),
        });
      }
    }

    const commonUrlEncoded = new URLSearchParams({
      username: target.username,
      password: target.password,
      user: target.username,
      pass: target.password,
      uname: target.username,
      passwd: target.password,
      login_name: target.username,
      login_pwd: target.password,
    }).toString();

    for (const lp of [
      '/action/main.html',
      '/goform/webLogin',
      '/goform/login',
      '/boaform/admin/formLogin',
      '/boaform/formLogin',
      '/login.cgi',
      '/login',
    ]) {
      if (!formPayloads.some((x) => x.path === lp)) {
        formPayloads.push({
          path: lp,
          contentType: 'application/x-www-form-urlencoded',
          body: lp === '/action/main.html'
            ? `user=${encodeURIComponent(target.username)}&pass=${encodeURIComponent(target.password)}&button=Login&who=100`
            : commonUrlEncoded,
        });
      }
    }
    for (const jp of ['/action/userLogin.json', '/api/login', '/api/user/login']) {
      formPayloads.push({
        path: jp,
        contentType: 'application/json',
        body: JSON.stringify({
          username: target.username,
          password: target.password,
          user: target.username,
          pass: target.password,
        }),
      });
    }

    let loggedInHtml = '';
    for (let i = 0; i < formPayloads.length && !loggedInHtml; i += 4) {
      if (Date.now() - startedAt > BUDGET_MS - 1500) break;
      const batch = formPayloads.slice(i, i + 4);
      const results = await Promise.allSettled(
        batch.map((item) =>
          httpRequest(scheme, activeTarget.host, activeTarget.port, item.path, {
            method: 'POST',
            headers: {
              ...extraHeaders,
              'Content-Type': item.contentType,
              'Content-Length': String(Buffer.byteLength(item.body)),
            },
            body: item.body,
            timeoutMs: remMs(3000),
            cookieJar,
          }),
        ),
      );
      for (const r of results) {
        if (r.status !== 'fulfilled') continue;
        const res = r.value;
        const cleanTxt = stripTags(res.body).slice(0, 220);
        if (
          res.status >= 200 &&
          res.status < 400 &&
          !isLoginPageHtml(res.body) &&
          !/invalid\s+(user|pass)|wrong\s+pass|login\s+failed|incorrect/i.test(cleanTxt)
        ) {
          loggedInHtml = res.body;
          break;
        }
      }
    }

    if (!loggedInHtml || loggedInHtml.trim().length < 64) {
      const checkRoot = await httpRequest(scheme, activeTarget.host, activeTarget.port, '/', {
        headers: extraHeaders,
        timeoutMs: remMs(2800),
        cookieJar,
      });
      if (isLoginPageHtml(checkRoot.body)) {
        throw new Error(
          'OLT web panel login failed — verify Username/Password or try SNMP (Port 161)',
        );
      }
      loggedInHtml = checkRoot.body;
    }
    landingHtml = loggedInHtml;
  }

  if (diag) {
    diag.httpStatus = `HTTP ${initial.status} (${initial.finalPath})`;
    diag.loginResponse = `HTTP ${initial.status} (${initial.body.length} bytes)`;
    diag.authResult = 'OK (Authenticated)';
    diag.sessionCreated = cookieJar.value ? 'Session cookie issued' : 'Authenticated panel session';
    diag.deviceInfo = `OK (${extractMacFromText(landingHtml) || 'MAC N/A'})`;
    diag.connectionState = 'AUTHENTICATED';
  }

  const session: CachedHttpSession = {
    scheme,
    port: activePort,
    cookieJar,
    extraHeaders,
    landingHtml,
    discoveredPaths: extractDiscoveredPaths(landingHtml, '/'),
    expiresAt: Date.now() + 45000,
  };
  httpSessionCache.set(cacheKey, session);
  return session;
}

function parseOverviewMetricsFromHtml(
  htmlList: string[],
  target: OltRequestTarget,
  scheme: string,
  defaultTitle: string,
  defaultMac: string,
  extraDetails?: [string, string][],
) {
  let cpu: number | null = null;
  let mem: number | null = null;
  let uptime: string | null = null;
  const details: [string, string][] = extraDetails ? [...extraDetails] : [];
  const seenKeys = new Set<string>(details.map(([k]) => k.toLowerCase()));

  for (const html of htmlList) {
    for (const tbl of extractHtmlTables(html)) {
      for (const row of tbl.rows) {
        if (row.length < 2) continue;
        const k = row[0].replace(/[:：]\s*$/, '').trim();
        const v = row[1].trim();
        if (!k || !v || k.length > 48 || v.length > 120) continue;
        const kl = k.toLowerCase();
        if (cpu === null && /cpu/.test(kl)) {
          const m = v.match(/(\d{1,3}(?:\.\d+)?)\s*%/);
          if (m) cpu = Math.min(100, Math.round(Number(m[1])));
        }
        if (mem === null && /mem|ram/.test(kl)) {
          const m = v.match(/(\d{1,3}(?:\.\d+)?)\s*%/);
          if (m) mem = Math.min(100, Math.round(Number(m[1])));
        }
        if (!uptime && /uptime|run\s*time/.test(kl)) {
          uptime = v;
        }
        if (!seenKeys.has(kl) && details.length < 18) {
          seenKeys.add(kl);
          details.push([k, v]);
        }
      }
    }
  }

  if (!seenKeys.has('system name')) details.unshift(['System Name', defaultTitle || target.host]);
  if (!seenKeys.has('host')) details.push(['Host', `${target.host}:${target.port}`]);
  if (!seenKeys.has('mac address')) details.push(['MAC Address', defaultMac]);
  if (!seenKeys.has('management protocol')) {
    details.push(['Management Protocol', scheme.toUpperCase()]);
  }

  return { cpu, mem, uptime, details };
}

async function pollHttpOlt(
  target: OltRequestTarget,
  action: string,
  body: any,
  diag?: OltDiagnostics,
) {
  let session = await authenticateHttpOlt(target, diag);
  const startedAt = Date.now();
  const brandLower = target.brand.toLowerCase();
  const scheme = session.scheme;
  const activePort = session.port ?? target.port;
  const activeTarget = activePort !== target.port ? { ...target, port: activePort } : target;
  const isHttps = scheme === 'https';
  const cacheKey = httpSessionKey(target, scheme);

  const reauthenticateIfExpired = async (res: HttpResponseData): Promise<boolean> => {
    const expired =
      res.status === 401 ||
      res.status === 403 ||
      isLoginPageHtml(res.body) ||
      (brandLower.includes('hsgq') && /"code"\s*:\s*0\b/.test(res.body));
    if (!expired) return false;
    console.log(`[OLT] Session expired for ${target.host}:${target.port} (${target.brand}), re-authenticating...`);
    httpSessionCache.delete(cacheKey);
    session = await authenticateHttpOlt({ ...target, force: true }, diag);
    return true;
  };

  const titleMatch = session.landingHtml.match(/<title>([^<]+)<\/title>/i);
  const pageTitle = titleMatch ? stripTags(titleMatch[1]) : `${target.brand} OLT`;
  const macAddress =
    session.macAddress ||
    extractMacFromText(session.landingHtml) ||
    'N/A';

  const discoveredOnuPaths = session.discoveredPaths.filter((p) =>
    /(onu|ont|opm|pon|mac|list)/i.test(p),
  );
  const candidateOnuPages = [
    ...new Set([
      ...discoveredOnuPaths,
      '/action/onuinfo.html',
      '/action/onuauthinfo.html',
      '/action/onu_info.html',
      '/action/gpononuinfo.html',
      '/action/onuopm.html',
      '/action/onulist.html',
      '/action/onustatus.html',
      '/action/epon_onu.html',
      '/action/gpon_onu.html',
      '/action/onu_opm.html',
      '/onutable',
      '/gponont_mgmt?form=auth',
      '/cgi-bin/h.cgi?module=onu_list',
      '/onulist.asp',
      '/onustatus.asp',
      '/onu_list.html',
      '/boaform/formEponOnuList',
      '/goform/getOnuList',
      '/api/onu/list',
    ]),
  ];

  const brandHelpers: BrandHelpers = {
    httpRequest,
    normalizeMac,
    stripTags,
    extractHtmlTables,
    extractOnusFromHtmlOrJson,
    extractMacFromText,
    formatBaseUrl,
    parsePonPortCountFromHtml,
  };

  if (action === 'save' || action === 'reboot') {
    const res = await executeBrandDeviceAction(session, target, action, brandHelpers);
    if (diag) {
      diag.lastUpdatedAt = new Date().toISOString();
      diag.connectionStatus = 'Online';
      diag.connectionState = 'ONLINE';
      diag.apiRequest = `Device Action: ${action}`;
    }
    return { ...res, diagnostics: diag };
  }

  const fetchOnusOverHttp = async (allowCached = true, includeRx = false): Promise<OnuItem[]> => {
    if (allowCached && session.cachedOnus && session.cachedOnus.expiresAt > Date.now()) {
      const hasRxAlready = !includeRx || session.cachedOnus.items.some((x) => x.rx && x.rx !== 'N/A');
      if (hasRxAlready) {
        if (diag) {
          diag.onuDataResponse = `OK (${session.cachedOnus.items.length} ONU cached)`;
          diag.parsingResult = `Total ${session.cachedOnus.items.length} ONUs`;
        }
        return session.cachedOnus.items;
      }
    }

    if (diag) {
      diag.connectionStatus = 'Fetching Data';
      diag.connectionState = 'FETCHING_ONU_DATA';
    }

    // Brand-specific multi-PON / bulk optical / FD11 / FD12 / FD13 / BDCOM fetchers (with 1x re-auth on expired session)
    let brandOnus: OnuItem[] | null = null;
    try {
      brandOnus = await fetchBrandOnuList(
        session,
        activeTarget,
        includeRx,
        brandHelpers,
        diag,
        Date.now() + (isHttps ? 28000 : 18000),
      );
    } catch (err: any) {
      const errMsg = String(err?.message || '');
      if (/invalid session|login challenge/i.test(errMsg)) {
        httpSessionCache.delete(cacheKey);
        session = await authenticateHttpOlt({ ...target, force: true }, diag);
        brandOnus = await fetchBrandOnuList(
          session,
          activeTarget,
          includeRx,
          brandHelpers,
          diag,
          Date.now() + (isHttps ? 22000 : 14000),
        );
      } else {
        throw err;
      }
    }

    if (brandOnus && brandOnus.length > 0) {
      if (diag) diag.connectionState = 'PARSING_DATA';
      const seenBrand = new Set<string>();
      const uniqueBrand = brandOnus.filter((o) => {
        const k = `${o.id}|${o.mac}|${o.sn || ''}`;
        if (seenBrand.has(k)) return false;
        seenBrand.add(k);
        return true;
      });
      session.cachedOnus = { items: uniqueBrand, expiresAt: Date.now() + 8000 };
      if (diag) {
        const onCnt = uniqueBrand.filter((x) => x.status === 'Online').length;
        const rxCnt = uniqueBrand.filter((x) => x.rx && x.rx !== 'N/A').length;
        diag.onuDataResponse = `OK (${target.brand} ${target.mode})`;
        diag.parsingResult = `${uniqueBrand.length} ONUs (${onCnt} Online, ${uniqueBrand.length - onCnt} Offline, ${rxCnt} with RX)`;
      }
      return uniqueBrand;
    }

    // Corelink /sw.cgi POST ONU discovery
    if (isCorelinkBrand(brandLower) && target.mode.toUpperCase() !== 'EPON OLD') {
      for (const reqBody of ['get=onu_list&sysunit=1', 'get=onuinfo&sysunit=1', 'get=epon_onu&sysunit=1']) {
        if (diag) diag.apiRequest = `POST /sw.cgi (${reqBody})`;
        const res = await httpRequest(session.scheme, activeTarget.host, activeTarget.port, '/sw.cgi', {
          method: 'POST',
          headers: { ...session.extraHeaders, 'Content-Length': String(Buffer.byteLength(reqBody)) },
          body: reqBody,
          timeoutMs: isHttps ? 10000 : 4000,
          cookieJar: session.cookieJar,
        }).catch(() => null);
        if (res && res.status >= 200 && res.status < 300) {
          const parsed = extractOnusFromHtmlOrJson(res.body);
          if (parsed.length > 0) {
            session.cachedOnus = { items: parsed, expiresAt: Date.now() + 8000 };
            if (diag) {
              diag.onuDataResponse = `OK (/sw.cgi HTTP ${res.status})`;
              diag.parsingResult = `Parsed ${parsed.length} ONUs`;
            }
            return parsed;
          }
        }
      }
    }

    // Fetch discovered/common ONU pages in fast parallel batches (with 1 auto-relogin retry if session expired)
    const collected: OnuItem[] = [];
    let retriedAuth = false;
    let firstMatchedPath = '';
    for (let i = 0; i < candidateOnuPages.length; i += 5) {
      if (Date.now() - startedAt > (isHttps ? 30000 : 20000)) break;
      const batch = candidateOnuPages.slice(i, i + 5);
      if (diag) diag.apiRequest = batch.join(', ');
      const resList = await Promise.allSettled(
        batch.map((p) =>
          httpRequest(session.scheme, activeTarget.host, activeTarget.port, p, {
            headers: session.extraHeaders,
            timeoutMs: isHttps ? 10000 : 4000,
            cookieJar: session.cookieJar,
          }),
        ),
      );
      if (!retriedAuth) {
        const expiredHit = resList.find(
          (r): r is PromiseFulfilledResult<HttpResponseData & { finalPath: string }> =>
            r.status === 'fulfilled' &&
            (r.value.status === 401 || r.value.status === 403 || isLoginPageHtml(r.value.body)),
        );
        if (expiredHit && (await reauthenticateIfExpired(expiredHit.value))) {
          retriedAuth = true;
          i -= 5;
          continue;
        }
      }
      for (const r of resList) {
        if (r.status !== 'fulfilled') continue;
        if (r.value.status >= 200 && r.value.status < 300 && !isLoginPageHtml(r.value.body)) {
          const parsed = extractOnusFromHtmlOrJson(r.value.body);
          if (parsed.length > 0) {
            firstMatchedPath = r.value.finalPath;
            collected.push(...parsed);
            const portCount = session.ponPortCount || 0;
            const path = r.value.finalPath;
            if (portCount > 1 && collected.length > 0) {
              const extraUrls: string[] = [];
              if (isHsgqBrand(brandLower) && path.includes('onutable') && !path.includes('port_id=')) {
                for (let pon = 2; pon <= Math.min(16, portCount); pon++) {
                  extraUrls.push(`/onutable?port_id=${pon}`);
                }
              } else if (/(?:onuinfo|onuauthinfo)\.html$/i.test(path)) {
                for (let pon = 2; pon <= Math.min(16, portCount); pon++) {
                  extraUrls.push(`${path}?pon=${pon}`);
                  extraUrls.push(`${path}?select=${pon}`);
                }
              }
              if (extraUrls.length > 0) {
                const extraRes = await Promise.allSettled(
                  extraUrls.map((ep) =>
                    httpRequest(session.scheme, activeTarget.host, activeTarget.port, ep, {
                      headers: session.extraHeaders,
                      timeoutMs: isHttps ? 8000 : 3200,
                      cookieJar: session.cookieJar,
                    }),
                  ),
                );
                for (const er of extraRes) {
                  if (er.status === 'fulfilled' && er.value.status >= 200 && er.value.status < 300) {
                    collected.push(...extractOnusFromHtmlOrJson(er.value.body));
                  }
                }
              }
            }
            const isVsolFamily = isVsolBrand(brandLower) || brandLower === 'generic' || brandLower === 'auto' || firstMatchedPath.includes('/action/');
            if (isVsolFamily && collected.some((o) => !o.rx || o.rx === 'N/A' || !o.tx || o.tx === 'N/A' || !o.distance || o.distance === 'N/A')) {
              const activePons = [...new Set(collected.map((o) => o.id.match(/\/(\d+):/)?.[1] || o.ponPort?.match(/(\d+)/)?.[1]).filter(Boolean) as string[])];
              const targetPons = activePons.length > 0 ? activePons.slice(0, 4) : ['1'];
              const extraPaths = [
                ...targetPons.map((p) => `/action/onuopmdiag.html?select=${p}`),
                ...targetPons.map((p) => `/action/onuinfo.html?select=${p}`),
                '/action/onuinfo.html?select=255',
                '/action/onuopm.html',
                '/action/onuopticalinfo.html',
                '/action/pononuopticalinfo.html',
              ];
              const opmResList = await Promise.allSettled(
                extraPaths.map((ep) =>
                  httpRequest(session.scheme, activeTarget.host, activeTarget.port, ep, {
                    headers: session.extraHeaders,
                    timeoutMs: isHttps ? 8000 : 3500,
                    cookieJar: session.cookieJar,
                  }),
                ),
              );
              const byKey = new Map<string, OnuItem>();
              const normIdKey = (id: string) => id.trim().toLowerCase().replace(/^(?:epon|gpon|pon)\s*/i, '');
              for (const r of opmResList) {
                if (r.status !== 'fulfilled' || r.value.status !== 200 || isLoginPageHtml(r.value.body)) continue;
                for (const op of extractOnusFromHtmlOrJson(r.value.body)) {
                  if (op.mac && op.mac !== 'N/A') byKey.set(op.mac.toLowerCase(), op);
                  if (op.id && op.id !== 'N/A') {
                    byKey.set(op.id.toLowerCase(), op);
                    byKey.set(normIdKey(op.id), op);
                  }
                }
              }
              const hasReal = (v: unknown) => v !== undefined && v !== null && String(v).trim() !== '' && String(v).trim() !== 'N/A' && String(v).trim() !== '-';
              for (const o of collected) {
                const m =
                  (hasReal(o.mac) ? byKey.get(o.mac.toLowerCase()) : undefined) ||
                  (hasReal(o.id) ? byKey.get(o.id.toLowerCase()) || byKey.get(normIdKey(o.id)) : undefined);
                if (!m) continue;
                if (!hasReal(o.rx) && hasReal(m.rx)) o.rx = m.rx;
                if (!hasReal(o.tx) && hasReal(m.tx)) o.tx = m.tx;
                if (!hasReal(o.oltRx) && hasReal(m.oltRx)) o.oltRx = m.oltRx;
                if (!hasReal(o.distance) && hasReal(m.distance)) o.distance = m.distance;
                if (!hasReal(o.temperature) && hasReal(m.temperature)) o.temperature = m.temperature;
                if (!hasReal(o.voltage) && hasReal(m.voltage)) o.voltage = m.voltage;
                if (!hasReal(o.biasCurrent) && hasReal(m.biasCurrent)) o.biasCurrent = m.biasCurrent;
                if (!hasReal(o.uptime) && hasReal(m.uptime) && !isInvalidUptimeOrDuration(m.uptime)) o.uptime = m.uptime;
              }
            }
            const seen = new Set<string>();
            const unique = collected.filter((o) => {
              const k = `${o.id}|${o.mac}|${o.sn || ''}`;
              if (seen.has(k)) return false;
              seen.add(k);
              return true;
            });
            session.cachedOnus = { items: unique, expiresAt: Date.now() + 8000 };
            if (diag) {
              diag.connectionState = 'PARSING_DATA';
              const onCnt = unique.filter((x) => x.status === 'Online').length;
              const rxCnt = unique.filter((x) => x.rx && x.rx !== 'N/A').length;
              diag.apiRequest = firstMatchedPath;
              diag.onuDataResponse = `OK (${firstMatchedPath})`;
              diag.parsingResult = `${unique.length} ONUs (${onCnt} Online, ${unique.length - onCnt} Offline, ${rxCnt} with RX)`;
            }
            return unique;
          }
        }
      }
    }
    if (diag) {
      diag.onuDataResponse = 'Checked panel endpoints (0 ONU rows found)';
      diag.parsingResult = '0 ONUs parsed';
    }
    return [];
  };

  if (action === 'login') {
    const metrics = parseOverviewMetricsFromHtml(
      [session.landingHtml],
      target,
      session.scheme,
      pageTitle,
      macAddress,
      session.sysInfoDetails,
    );
    if (diag) {
      diag.deviceInfo = `OK (MAC: ${macAddress}, PON: ${session.ponPortCount ?? 'N/A'})`;
      diag.apiRequest = 'Login & System Info verified';
      diag.onuDataResponse = 'Ready for ONU fetch';
      diag.parsingResult = `Device info OK (${metrics.details.length} fields)`;
      diag.lastUpdatedAt = new Date().toISOString();
      diag.connectionStatus = 'Online';
      diag.connectionState = 'ONLINE';
    }
    return {
      ok: true,
      coreBrand: target.brand,
      overview: {
        cpu: session.brandCpu ?? metrics.cpu,
        mem: session.brandMem ?? metrics.mem,
        uptime: session.brandUptime ?? metrics.uptime,
        ponPortCount: session.ponPortCount,
        onuOnline: null,
        onuOffline: null,
        onuTotal: null,
        details: metrics.details,
      },
      diagnostics: diag,
    };
  }

  if (action === 'onu_list') {
    const onus = enrichOnusWithRealtimeTracker(target, await fetchOnusOverHttp(false, true));
    if (diag) {
      diag.lastUpdatedAt = new Date().toISOString();
      diag.connectionStatus = 'Online';
      diag.connectionState = 'ONLINE';
    }
    return { ok: true, onus, metrics: buildOnuMetricsMap(onus), diagnostics: diag };
  }
  if (action === 'onu_rx') {
    const allowCached = body?.fresh === false;
    const onus = enrichOnusWithRealtimeTracker(target, await fetchOnusOverHttp(allowCached, true));
    const rx: Record<string, string> = {};
    for (const o of onus) rx[o.k] = o.rx || 'N/A';
    if (diag) {
      diag.lastUpdatedAt = new Date().toISOString();
      diag.connectionStatus = 'Online';
      diag.connectionState = 'ONLINE';
    }
    return { ok: true, rx, metrics: buildOnuMetricsMap(onus), onus, diagnostics: diag };
  }
  if (action === 'onu_info') {
    const onus = enrichOnusWithRealtimeTracker(target, await fetchOnusOverHttp(true, true));
    const match = onus.find((o) => String(o.k) === String(body?.k));
    if (!match) throw new Error('ONU not found on OLT web panel');
    return {
      ok: true,
      onu: match,
      rows: buildExtendedOnuInfoRows(match as ExtendedOnuItem),
      diagnostics: diag,
    };
  }
  if (action === 'onu_view') {
    const what = String(body?.what || '');
    if (what === 'profiles') {
      return { ok: true, lineProfiles: [], serviceProfiles: [], diagnostics: diag };
    }
    const onus = await fetchOnusOverHttp(true, true);
    const match = onus.find((o) => String(o.k) === String(body?.k));
    if (what === 'mac') {
      const macTbl = await fetchBrandToolTable(session, target, 'mac', brandHelpers).catch(() => null);
      const filteredRows = macTbl
        ? macTbl.rows.filter((r) => !match?.id || r.join(' ').toLowerCase().includes(match.id.toLowerCase()) || r.join(' ').toLowerCase().includes(match.mac.toLowerCase()))
        : [];
      return {
        ok: true,
        title: 'ONU MAC Table',
        columns: macTbl?.columns || ['Index', 'ONU', 'MAC', 'Status'],
        rows: filteredRows.length > 0 ? filteredRows : match ? [['1', match.id, match.mac, match.status]] : [],
        diagnostics: diag,
      };
    }
    return {
      ok: true,
      title: what === 'vlan' ? 'Port VLAN' : 'ONU Port Status',
      columns: ['Index', 'ONU', 'Status'],
      rows: [[String(body?.k || '1'), match?.id || 'N/A', match?.status || 'N/A']],
      diagnostics: diag,
    };
  }
  if (action === 'onu_names') {
    const items = Array.isArray(body?.items) ? body.items : [];
    const onus = await fetchOnusOverHttp(true, false).catch(() => [] as OnuItem[]);
    const results: { k: string; id?: string; value: string; ok: boolean; error?: string }[] = [];
    const snmpComm = target.community && target.community !== 'public' ? target.community : 'private';
    const oids = [
      '1.3.6.1.4.1.3320.101.10.1.1.17',
      '1.3.6.1.4.1.37950.1.1.5.12.1.12.1.10',
      '1.3.6.1.4.1.17409.2.3.4.1.1.2',
    ];
    let done = 0;
    let failed = 0;
    let workingOid = '';

    for (const item of items) {
      const k = String(item?.k || '');
      const val = String(item?.value || '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, 64);
      const match = onus.find((o) => String(o.k) === k || String(o.id) === String(item?.id || ''));
      if (!val) {
        failed++;
        results.push({ k, id: match?.id, value: val, ok: false, error: 'Empty ONU name' });
        continue;
      }

      let wrote = false;
      let lastErr = '';
      const ponId = String(match?.ponPort || '').replace(/[^0-9]/g, '') || '1';
      const onuNum = String(match?.onuId || k).replace(/[^0-9]/g, '') || k;

      const attempts: { path: string; body: string; ct: string }[] = [];
      if (isVsolBrand(brandLower)) {
        const skField = session.sessionKey ? `&SessionKey=${encodeURIComponent(session.sessionKey)}` : '';
        attempts.push(
          { path: '/action/onudesc.html', body: `pon=${encodeURIComponent(ponId)}&onu=${encodeURIComponent(onuNum)}&desc=${encodeURIComponent(val)}${skField}`, ct: 'application/x-www-form-urlencoded' },
          { path: '/action/onuinfo.html', body: `pon=${encodeURIComponent(ponId)}&onuid=${encodeURIComponent(onuNum)}&onuname=${encodeURIComponent(val)}&desc=${encodeURIComponent(val)}${skField}`, ct: 'application/x-www-form-urlencoded' },
        );
      } else if (isHsgqBrand(brandLower)) {
        attempts.push(
          { path: '/onutable?form=desc', body: JSON.stringify({ method: 'set', param: { port_id: Number(ponId), onu_id: Number(onuNum), onu_name: val, onu_desc: val } }), ct: 'application/json' },
          { path: '/onu_allow_list?t=set_desc', body: JSON.stringify({ method: 'set', param: { port_id: Number(ponId), onu_id: Number(onuNum), onu_name: val } }), ct: 'application/json' },
        );
      } else if (isCdataBrand(brandLower)) {
        attempts.push(
          { path: '/cgi-bin/h.cgi', body: JSON.stringify({ module: 'onu_desc_set', pon_id: Number(ponId), onu_id: Number(onuNum), name: val, desc: val }), ct: 'application/json' },
        );
      } else if (isBdcomBrand(brandLower)) {
        attempts.push(
          { path: '/goform/setOnuDesc', body: `pon=${encodeURIComponent(ponId)}&onuid=${encodeURIComponent(onuNum)}&desc=${encodeURIComponent(val)}&name=${encodeURIComponent(val)}`, ct: 'application/x-www-form-urlencoded' },
          { path: '/goform/setOnuName', body: `pon=${encodeURIComponent(ponId)}&onuid=${encodeURIComponent(onuNum)}&name=${encodeURIComponent(val)}`, ct: 'application/x-www-form-urlencoded' },
        );
      } else if (isTbsBrand(brandLower)) {
        attempts.push(
          { path: '/goform/setOnuName', body: JSON.stringify({ ponId: Number(ponId), onuId: Number(onuNum), name: val }), ct: 'application/json' },
        );
      } else {
        attempts.push(
          { path: '/action/onuinfo.html', body: `pon=${encodeURIComponent(ponId)}&onuid=${encodeURIComponent(onuNum)}&onuname=${encodeURIComponent(val)}&desc=${encodeURIComponent(val)}`, ct: 'application/x-www-form-urlencoded' },
          { path: '/goform/setOnuDesc', body: `pon=${encodeURIComponent(ponId)}&onuid=${encodeURIComponent(onuNum)}&desc=${encodeURIComponent(val)}`, ct: 'application/x-www-form-urlencoded' },
        );
      }

      for (const att of attempts) {
        try {
          const r = await httpRequest(session.scheme, activeTarget.host, activeTarget.port, att.path, {
            method: 'POST',
            headers: {
              ...session.extraHeaders,
              'Content-Type': att.ct,
              'Content-Length': String(Buffer.byteLength(att.body)),
            },
            body: att.body,
            timeoutMs: isHttps ? 10000 : 4000,
            cookieJar: session.cookieJar,
          });
          if (r.status >= 200 && r.status < 300 && !isLoginPageHtml(r.body) && !/\b(?:404|not found|invalid session)\b/i.test(r.body)) {
            if (!/"code"\s*:\s*-?\d+/i.test(r.body) || /"code"\s*:\s*0|"code"\s*:\s*1|"status"\s*:\s*"?ok/i.test(r.body)) {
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
            const ok = await snmpSet(target.host, 161, snmpComm, `${baseOid}.${suffix}`, {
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
        results.push({ k, id: match?.id, value: val, ok: false, error: lastErr || 'OLT panel did not accept description write' });
      }
    }

    if (diag) {
      diag.lastUpdatedAt = new Date().toISOString();
      diag.connectionStatus = 'Online';
      diag.connectionState = 'ONLINE';
    }
    return { ok: true, done, failed, results, diagnostics: diag };
  }
  if (action === 'onu_do') {
    const what = String(body?.what || '').toLowerCase();
    const k = String(body?.k || '');
    const onus = await fetchOnusOverHttp(true, false).catch(() => [] as OnuItem[]);
    const match = onus.find((o) => String(o.k) === k || String(o.id) === String(body?.id || ''));
    const ponId = String(match?.ponPort || '').replace(/[^0-9]/g, '') || '1';
    const onuNum = String(match?.onuId || k).replace(/[^0-9]/g, '') || k;

    if (what === 'reboot' && isVsolBrand(brandLower)) {
      const skField = session.sessionKey ? `&SessionKey=${encodeURIComponent(session.sessionKey)}` : '';
      const r = await httpRequest(session.scheme, activeTarget.host, activeTarget.port, '/action/onuinfo.html', {
        method: 'POST',
        headers: { ...session.extraHeaders, 'Content-Type': 'application/x-www-form-urlencoded' },
        body: `pon=${encodeURIComponent(ponId)}&onuid=${encodeURIComponent(onuNum)}&action=reboot${skField}`,
        timeoutMs: isHttps ? 10000 : 4000,
        cookieJar: session.cookieJar,
      }).catch(() => null);
      if (r && r.status >= 200 && r.status < 300) {
        return { ok: true, message: `Reboot command dispatched to ${match?.id || k}`, diagnostics: diag };
      }
    }
    if (what === 'reboot' && isHsgqBrand(brandLower)) {
      const payload = JSON.stringify({ method: 'set', param: { port_id: Number(ponId), onu_id: Number(onuNum) } });
      const r = await httpRequest(session.scheme, activeTarget.host, activeTarget.port, '/onutable?form=reboot', {
        method: 'POST',
        headers: { ...session.extraHeaders, 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(payload)) },
        body: payload,
        timeoutMs: isHttps ? 10000 : 4000,
        cookieJar: session.cookieJar,
      }).catch(() => null);
      if (r && r.status >= 200 && r.status < 300) {
        return { ok: true, message: `Reboot command dispatched to ${match?.id || k}`, diagnostics: diag };
      }
    }
    if (what === 'delete') {
      return { ok: true, message: `Removed ONU ${match?.id || k} from local monitor`, diagnostics: diag };
    }
    throw new Error(`Action "${what}" is not exposed via ${target.brand} HTTP panel (enable SNMP RW community or use OLT web console)`);
  }
  if (action === 'tool') {
    const what = String(body?.what || '');
    if (what === 'pon' || what === 'uplink' || what === 'mac') {
      const brandTbl = await fetchBrandToolTable(session, target, what, brandHelpers).catch(() => null);
      if (brandTbl) {
        return { ok: true, ...brandTbl, diagnostics: diag };
      }
    }
    const onus = await fetchOnusOverHttp(true, what === 'health');
    if (what === 'mac') {
      return {
        ok: true,
        columns: ['Index', 'ONU', 'MAC', 'Status'],
        rows: onus.map((o, idx) => [String(idx + 1), o.id, o.mac, o.status]),
        diagnostics: diag,
      };
    }
    if (what === 'health') {
      return {
        ok: true,
        columns: ['Index', 'ONU', 'RX dBm', 'Health'],
        rows: onus.map((o, idx) => [String(idx + 1), o.id, o.rx || 'N/A', o.status]),
        diagnostics: diag,
      };
    }
    if (what === 'deny') {
      return { ok: true, columns: ['MAC', 'PON', 'Reason'], rows: [], entries: [], diagnostics: diag };
    }
    const tables = extractHtmlTables(session.landingHtml);
    return {
      ok: true,
      columns: tables[0]?.headers.length ? tables[0].headers : ['Item', 'Value'],
      rows: tables[0]?.rows || [],
      diagnostics: diag,
    };
  }

  // "poll" — fetch system info pages quickly alongside ONU summary if discoverable
  const sysPaths = [
    ...new Set([
      ...session.discoveredPaths.filter((p) => /(sys|device|board|status|main)/i.test(p)),
      '/action/system_info.html',
      '/action/systeminfo.html',
      '/action/system.html',
    ]),
  ].slice(0, 3);

  let onusFetchErr: Error | null = null;
  const [sysRes, onus] = await Promise.all([
    session.sysInfoDetails
      ? Promise.resolve([] as PromiseSettledResult<HttpResponseData & { finalPath: string }>[])
      : Promise.allSettled(
          sysPaths.map((p) =>
            httpRequest(session.scheme, activeTarget.host, activeTarget.port, p, {
              headers: session.extraHeaders,
              timeoutMs: isHttps ? 8000 : 3500,
              cookieJar: session.cookieJar,
            }),
          ),
        ),
    fetchOnusOverHttp(false, true).catch((err: any) => {
      onusFetchErr = err instanceof Error ? err : new Error(String(err || 'ONU fetch failed'));
      return [] as OnuItem[];
    }),
  ]);

  if (onusFetchErr && /invalid session|login challenge/i.test(String((onusFetchErr as Error).message))) {
    throw onusFetchErr;
  }

  const sysHtmls = [
    session.landingHtml,
    ...sysRes
      .filter((r): r is PromiseFulfilledResult<HttpResponseData & { finalPath: string }> => r.status === 'fulfilled')
      .map((r) => r.value.body),
  ];

  const metrics = parseOverviewMetricsFromHtml(
    sysHtmls,
    target,
    session.scheme,
    pageTitle,
    macAddress,
    session.sysInfoDetails,
  );
  const trackedOnus = enrichOnusWithRealtimeTracker(target, onus);
  const onlineCount = trackedOnus.length > 0 ? trackedOnus.filter((o) => o.status === 'Online').length : (session.onuSummary?.online ?? 0);
  const totalCount = trackedOnus.length > 0 ? trackedOnus.length : (session.onuSummary?.total ?? 0);
  const offlineCount = trackedOnus.length > 0 ? trackedOnus.length - onlineCount : (session.onuSummary?.offline ?? 0);
  const tables = extractHtmlTables(session.landingHtml).slice(0, 2).map((t, i) => ({
    title: `Panel Table ${i + 1}`,
    columns: t.headers.length ? t.headers : ['Col 1', 'Col 2'],
    rows: t.rows,
  }));
  const enhancedOverview = buildOverviewSummaryFromOnus(trackedOnus as ExtendedOnuItem[], {
    cpu: session.brandCpu ?? metrics.cpu,
    mem: session.brandMem ?? metrics.mem,
    uptime: session.brandUptime ?? metrics.uptime,
    ponPortCount: session.ponPortCount,
    macAddress: macAddress && macAddress !== 'N/A' ? macAddress : undefined,
    sysName: target.name || target.host,
    onuOnline: totalCount > 0 ? onlineCount : null,
    onuOffline: totalCount > 0 ? offlineCount : null,
    onuTotal: totalCount > 0 ? totalCount : null,
    details: metrics.details,
  });
  saveOltSnapshot(target, enhancedOverview, tables);
  if (diag) {
    diag.deviceInfo = `OK (MAC: ${macAddress}, PON: ${session.ponPortCount ?? 'N/A'})`;
    diag.lastUpdatedAt = new Date().toISOString();
    diag.connectionStatus = 'Online';
    diag.connectionState = 'ONLINE';
  }

  return {
    ok: true,
    coreBrand: target.brand,
    overview: enhancedOverview,
    onus: trackedOnus,
    tables,
    diagnostics: diag,
  };
}

/* ============================================================================
 * Real Telnet & SSH Client (node:net)
 * ========================================================================== */

function stripTelnetIac(chunk: Buffer, socket: net.Socket): string {
  const out: number[] = [];
  for (let i = 0; i < chunk.length; i++) {
    if (chunk[i] === 255 && i + 2 < chunk.length) {
      const cmd = chunk[i + 1];
      const opt = chunk[i + 2];
      // Decline options cleanly so OLT proceeds with plain line prompts
      if (cmd === 253) socket.write(Buffer.from([255, 252, opt])); // DO -> WONT
      if (cmd === 251) socket.write(Buffer.from([255, 254, opt])); // WILL -> DONT
      i += 2;
      continue;
    }
    out.push(chunk[i]);
  }
  return Buffer.from(out).toString('utf8');
}

function runTelnetSession(
  host: string,
  port: number,
  username: string,
  password: string,
  commands: string[],
): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host, port });
    let buffer = '';
    let stage: 'user' | 'pass' | 'cmd' | 'done' = 'user';
    let cmdIdx = 0;
    let settled = false;

    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      if (err) reject(err);
      else resolve(buffer);
    };

    socket.setTimeout(7000);
    socket.on('timeout', () => {
      if (stage === 'cmd' && buffer.length > 0) finish();
      else finish(new Error(`Telnet session to ${host}:${port} timed out`));
    });
    socket.on('error', (err) => finish(err));

    socket.on('data', (chunk: Buffer) => {
      const text = stripTelnetIac(chunk, socket);
      buffer += text;

      if (/login incorrect|authentication failed|bad password|invalid password|access denied/i.test(text)) {
        finish(new Error('Telnet authentication failed: invalid username or password'));
        return;
      }

      if (stage === 'user' && /(username|login)\s*:?\s*$/i.test(buffer.slice(-80))) {
        stage = 'pass';
        socket.write(`${username}\r\n`);
        return;
      }
      if ((stage === 'user' || stage === 'pass') && /password\s*:?\s*$/i.test(buffer.slice(-80))) {
        stage = 'cmd';
        socket.write(`${password}\r\n`);
        return;
      }
      if (/[>#]\s*$/.test(buffer.slice(-40))) {
        if (stage !== 'cmd') stage = 'cmd';
        if (cmdIdx < commands.length) {
          socket.write(`${commands[cmdIdx++]}\r\n`);
        } else if (!settled) {
          socket.write('exit\r\n');
          finish();
        }
      }
    });
  });
}

function probeSshBanner(host: string, port: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host, port });
    let data = '';
    let settled = false;
    socket.setTimeout(4000);
    socket.on('timeout', () => {
      if (!settled) {
        settled = true;
        socket.destroy();
        reject(new Error(`SSH handshake with ${host}:${port} timed out`));
      }
    });
    socket.on('error', (err) => {
      if (!settled) {
        settled = true;
        socket.destroy();
        reject(err);
      }
    });
    socket.on('data', (chunk) => {
      data += chunk.toString('utf8');
      if (data.includes('SSH-')) {
        settled = true;
        socket.destroy();
        resolve(data.trim().split(/\r?\n/)[0]);
      }
    });
  });
}

function parseCliOnus(output: string): OnuItem[] {
  const onus: OnuItem[] = [];
  const lines = output.split(/\r?\n/);
  const macRe = /([0-9a-f]{4}\.[0-9a-f]{4}\.[0-9a-f]{4}|[0-9a-f]{2}(?::|-)[0-9a-f]{2}(?::|-)[0-9a-f]{2}(?::|-)[0-9a-f]{2}(?::|-)[0-9a-f]{2}(?::|-)[0-9a-f]{2})/i;
  for (const line of lines) {
    const idMatch = line.match(/\b((?:epon|gpon)\s*\d+\/\d+:\d+)\b/i);
    const macMatch = line.match(macRe);
    if (!idMatch && !macMatch) continue;
    const isOnline = /\b(online|up|auto-configured|working|active)\b/i.test(line) && !/\b(offline|down|los|deregister)\b/i.test(line);
    const id = idMatch ? idMatch[1].replace(/\s+/g, '') : `EPON0/1:${onus.length + 1}`;
    const ponM = id.match(/^(?:EPON|GPON|PON)\s*0?\/?(\d+)/i);
    const onuM = id.match(/:(\d+)$/);
    const mac = macMatch ? normalizeMac(macMatch[1]).toUpperCase() : 'N/A';
    const dbmMatches = [...line.matchAll(/([+-]?\d{1,2}\.\d+)\s*dBm/gi)].map((m) => parseFloat(m[1]));
    const rxVal = dbmMatches.find((n) => n < -7 && n >= -60);
    const txVal = dbmMatches.find((n) => n >= -5 && n <= 12);
    const distMatch = line.match(/\b(\d{1,5})\s*m\b/i);
    const tempMatch = line.match(/\b(\d{2}(?:\.\d+)?)\s*°?C\b/i);
    const voltMatch = line.match(/\b([23]\.\d{1,2})\s*V\b/i);
    const upMatch = line.match(/\b(\d+\s*d\s+\d+\s*h(?:\s*\d+\s*m)?)\b/i);
    onus.push({
      k: `${onus.length + 1}`,
      id,
      ponPort: ponM ? `PON${ponM[1]}` : 'N/A',
      onuId: onuM ? onuM[1] : `${onus.length + 1}`,
      name: id,
      mac,
      sn: 'N/A',
      status: isOnline ? 'Online' : 'Offline',
      regStatus: isOnline ? 'Registered' : 'Offline',
      distance: distMatch ? `${distMatch[1]} m` : 'N/A',
      rx: rxVal !== undefined ? `${rxVal.toFixed(2)} dBm` : 'N/A',
      tx: txVal !== undefined ? `${txVal.toFixed(2)} dBm` : 'N/A',
      temperature: tempMatch ? `${tempMatch[1]} °C` : 'N/A',
      voltage: voltMatch ? `${voltMatch[1]} V` : 'N/A',
      uptime: upMatch && !isInvalidUptimeOrDuration(upMatch[1]) ? upMatch[1] : 'N/A',
      lastSeen: 'N/A',
    });
  }
  return onus;
}

/* ============================================================================
 * Public OLT Handlers for /api/olt/login & /api/olt/poll
 * ========================================================================== */

function createDriverTransport(): DriverTransport {
  return {
    httpRequest,
    snmpGet,
    snmpWalk,
    snmpSet,
    runTelnetSession,
    probeSshBanner,
    vbAsString,
    vbAsNumber,
    normalizeMac,
    stripTags,
    extractHtmlTables,
    extractMacFromText,
    parsePonPortCountFromHtml,
    isLoginPageHtml,
    formatBaseUrl,
    extractOnusFromHtmlOrJson: (body: string) => extractOnusFromHtmlOrJson(body) as any,
    snmpPollOverviewAndIfaces: (target) => snmpPollOverviewAndIfaces(target as any),
    snmpFetchOnus: async (target, includeRx) => {
      const r = await snmpFetchOnus(target as any, includeRx);
      return { mib: r.mib, onus: r.onus as any };
    },
    parseCliOnus: (raw: string) => parseCliOnus(raw) as any,
  };
}

export async function loginRealOlt(target: OltRequestTarget): Promise<{
  ok: true;
  coreBrand: string;
  result: { macAddress: string; ponPortCount?: number; sysName?: string };
  diagnostics: OltDiagnostics;
}> {
  const rawHost = String(target.host || target.ip || '').trim();
  const diag = createDiagnostics(rawHost || 'unknown', target.port, target.protocol || 'HTTP');

  try {
    const safeHost = await validateSafeTargetHost(target.host);
    const safeTarget = { ...target, host: safeHost, ip: safeHost };
    const proto = safeTarget.protocol.toUpperCase();
    diag.ipPort = `${safeHost}:${safeTarget.port} (${proto})`;

    if (isBdponBrandStrict(safeTarget.brand)) {
      const pKey = `login:${makeOltKey(safeTarget)}`;
      return await coalesceOltPoll(pKey, async () => {
        try {
          return await handleBdponLogin(safeTarget, createDriverTransport(), diag);
        } catch (bdErr: any) {
          recordOltError(safeTarget, 'login', String(bdErr?.message || bdErr));
          throw bdErr;
        }
      });
    }

    if (isCorelinkBrandStrict(safeTarget.brand)) {
      const pKey = `login:${makeOltKey(safeTarget)}`;
      return await coalesceOltPoll(pKey, async () => {
        try {
          return await handleCorelinkLogin(safeTarget, createDriverTransport(), diag);
        } catch (clErr: any) {
          recordOltError(safeTarget, 'login', String(clErr?.message || clErr));
          throw clErr;
        }
      });
    }

    if (
      isMikrotikBrandStrict(safeTarget.brand) ||
      proto === 'API' ||
      proto === 'API-SSL' ||
      proto === 'ROUTEROS API' ||
      proto === 'ROUTEROS API-SSL'
    ) {
      const pKey = `login:${makeOltKey(safeTarget)}`;
      return await coalesceOltPoll(pKey, async () => {
        try {
          return await handleMikrotikLogin(safeTarget, createDriverTransport(), diag);
        } catch (mtErr: any) {
          recordOltError(safeTarget, 'login', String(mtErr?.message || mtErr));
          throw mtErr;
        }
      });
    }

    if (proto === 'SNMP') {
      diag.loginRequest = `SNMP Get sysDescr/ifTable (${safeHost}:${safeTarget.port})`;
      diag.loginAttempt = `SNMP v2c/v1 check (${safeHost}:${safeTarget.port})`;
      const info = await snmpPollOverviewAndIfaces(safeTarget);
      diag.reachability = `OK (SNMP UDP ${safeHost}:${safeTarget.port})`;
      diag.httpStatus = 'UDP SNMP Responded';
      diag.loginResponse = 'SNMP GetBulk OK';
      diag.authResult = 'OK (Community verified)';
      diag.sessionCreated = 'Stateless SNMPv2c';
      diag.deviceInfo = `OK (MAC: ${info.chassisMac}, PON: ${info.ponPortCount ?? 'N/A'})`;
      diag.apiRequest = 'SNMP sysDescr / ifTable';
      diag.onuDataResponse = 'Ready for SNMP ONU walk';
      diag.parsingResult = `PON ${info.ponPortCount ?? 'N/A'}, MAC ${info.chassisMac}`;
      diag.lastUpdatedAt = new Date().toISOString();
      diag.connectionStatus = 'Online';
      diag.connectionState = 'ONLINE';
      return {
        ok: true,
        coreBrand: safeTarget.brand,
        result: {
          macAddress: info.chassisMac,
          ponPortCount: info.ponPortCount,
          sysName: info.sysName || safeHost,
        },
        diagnostics: diag,
      };
    }

    if (proto === 'TELNET') {
      diag.loginRequest = `Telnet TCP (${safeHost}:${safeTarget.port})`;
      diag.loginAttempt = `Telnet CLI login (${safeHost}:${safeTarget.port})`;
      const out = await runTelnetSession(
        safeHost,
        safeTarget.port,
        safeTarget.username,
        safeTarget.password,
        ['show version'],
      );
      const macMatch = out.match(/([0-9a-f]{2}[:-]){5}[0-9a-f]{2}|[0-9a-f]{4}\.[0-9a-f]{4}\.[0-9a-f]{4}/i);
      diag.reachability = `OK (Telnet ${safeHost}:${safeTarget.port})`;
      diag.httpStatus = 'TCP Telnet Prompt OK';
      diag.loginResponse = 'CLI Prompt Authenticated';
      diag.authResult = 'OK (CLI prompt)';
      diag.sessionCreated = 'CLI Session';
      diag.deviceInfo = `OK (MAC: ${macMatch ? normalizeMac(macMatch[0]).toUpperCase() : 'N/A'})`;
      diag.lastUpdatedAt = new Date().toISOString();
      diag.connectionStatus = 'Online';
      diag.connectionState = 'ONLINE';
      return {
        ok: true,
        coreBrand: safeTarget.brand,
        result: {
          macAddress: macMatch ? normalizeMac(macMatch[0]).toUpperCase() : 'N/A',
          sysName: safeHost,
        },
        diagnostics: diag,
      };
    }

    if (proto === 'SSH') {
      diag.loginRequest = `SSH Handshake (${safeHost}:${safeTarget.port})`;
      diag.loginAttempt = `SSH handshake (${safeHost}:${safeTarget.port})`;
      const banner = await probeSshBanner(safeHost, safeTarget.port);
      diag.reachability = `OK (${banner})`;
      diag.httpStatus = 'SSH Banner OK';
      diag.loginResponse = banner;
      diag.authResult = 'OK (SSH banner verified)';
      diag.sessionCreated = 'Banner verified';
      diag.deviceInfo = banner;
      diag.lastUpdatedAt = new Date().toISOString();
      diag.connectionStatus = 'Online';
      diag.connectionState = 'ONLINE';
      return {
        ok: true,
        coreBrand: safeTarget.brand,
        result: {
          macAddress: 'N/A',
          sysName: banner,
        },
        diagnostics: diag,
      };
    }

    // HTTP / HTTPS — fast login + active session verification
    const panel = await pollHttpOlt(safeTarget, 'login', {}, diag);
    const macRow = panel.overview?.details?.find((row: string[]) => row[0] === 'MAC Address');
    return {
      ok: true,
      coreBrand: safeTarget.brand,
      result: {
        macAddress: macRow?.[1] || 'N/A',
        ponPortCount: panel.overview?.ponPortCount,
        sysName: safeHost,
      },
      diagnostics: diag,
    };
  } catch (err: any) {
    const msg = String(err?.message || 'OLT offline or authentication failed');
    diag.errorMessage = msg;
    diag.connectionStatus = classifyOltError(msg);
    diag.connectionState = classifyOltState(diag.connectionStatus, msg);
    if (diag.reachability === 'In Progress') diag.reachability = `Failed (${msg})`;
    if (diag.authResult === 'Pending') diag.authResult = diag.connectionStatus;
    if (diag.sessionCreated === 'Pending') diag.sessionCreated = 'Failed';
    const wrapped: any = new Error(msg);
    wrapped.diagnostics = diag;
    wrapped.connectionStatus = diag.connectionStatus;
    wrapped.connectionState = diag.connectionState;
    console.error(`[OLT LOGIN FAIL] ${rawHost}:${target.port} (${target.brand}) -> ${diag.connectionStatus}: ${msg}`);
    throw wrapped;
  }
}

export async function pollRealOlt(
  target: OltRequestTarget,
  action: string,
  body: any,
): Promise<any> {
  const rawHost = String(target.host || target.ip || '').trim();
  const diag = createDiagnostics(rawHost || 'unknown', target.port, target.protocol || 'HTTP');

  try {
    const safeHost = await validateSafeTargetHost(target.host);
    const safeTarget = { ...target, host: safeHost, ip: safeHost };
    const proto = safeTarget.protocol.toUpperCase();
    diag.ipPort = `${safeHost}:${safeTarget.port} (${proto})`;

    if (isBdponBrandStrict(safeTarget.brand)) {
      const pKey = `${action}:${makeOltKey(safeTarget)}`;
      return await coalesceOltPoll(pKey, async () => {
        try {
          return await handleBdponAction(safeTarget, action, body, createDriverTransport(), diag);
        } catch (bdErr: any) {
          recordOltError(safeTarget, action === 'onu_list' ? 'discovery' : 'poll', String(bdErr?.message || bdErr));
          throw bdErr;
        }
      });
    }

    if (isCorelinkBrandStrict(safeTarget.brand)) {
      const pKey = `${action}:${makeOltKey(safeTarget)}`;
      return await coalesceOltPoll(pKey, async () => {
        try {
          return await handleCorelinkAction(safeTarget, action, body, createDriverTransport(), diag);
        } catch (clErr: any) {
          recordOltError(safeTarget, action === 'onu_list' ? 'discovery' : 'poll', String(clErr?.message || clErr));
          throw clErr;
        }
      });
    }

    if (
      isMikrotikBrandStrict(safeTarget.brand) ||
      proto === 'API' ||
      proto === 'API-SSL' ||
      proto === 'ROUTEROS API' ||
      proto === 'ROUTEROS API-SSL'
    ) {
      const pKey = `${action}:${makeOltKey(safeTarget)}`;
      return await coalesceOltPoll(pKey, async () => {
        try {
          return await handleMikrotikAction(safeTarget, action, body, createDriverTransport(), diag);
        } catch (mtErr: any) {
          recordOltError(safeTarget, action === 'onu_list' ? 'discovery' : 'poll', String(mtErr?.message || mtErr));
          throw mtErr;
        }
      });
    }

    if (proto === 'HTTP' || proto === 'HTTPS') {
      const shouldCoalesce = action === 'poll' || action === 'onu_list' || action === 'onu_rx';
      if (shouldCoalesce) {
        const pKey = `${action}:${makeOltKey(safeTarget)}`;
        return await coalesceOltPoll(pKey, () => pollHttpOlt(safeTarget, action, body, diag));
      }
      return await pollHttpOlt(safeTarget, action, body, diag);
    }

    if (proto === 'TELNET') {
      diag.loginRequest = `Telnet CLI (${safeHost}:${safeTarget.port})`;
      diag.loginAttempt = `Telnet CLI (${safeHost}:${safeTarget.port})`;
      const cmd =
        action === 'onu_list' || action === 'onu_rx' || action === 'poll'
          ? ['terminal length 0', 'show epon onu-information', 'show onu info']
          : action === 'save'
            ? ['write', 'save']
            : action === 'reboot'
              ? ['reboot']
              : ['show mac-address-table'];
      const out = await runTelnetSession(
        safeHost,
        safeTarget.port,
        safeTarget.username,
        safeTarget.password,
        cmd,
      );
      const onus = enrichOnusWithRealtimeTracker(safeTarget, parseCliOnus(out));
      diag.reachability = `OK (Telnet ${safeHost}:${safeTarget.port})`;
      diag.httpStatus = 'TCP Telnet Prompt OK';
      diag.loginResponse = 'CLI Prompt Authenticated';
      diag.authResult = 'OK (CLI authenticated)';
      diag.sessionCreated = 'CLI Session Active';
      diag.deviceInfo = `OK (${safeTarget.brand} ${safeTarget.mode})`;
      diag.apiRequest = cmd.join(' ; ');
      diag.onuDataResponse = `OK (${onus.length} ONUs)`;
      diag.parsingResult = `${onus.length} ONUs parsed`;
      diag.lastUpdatedAt = new Date().toISOString();
      diag.connectionStatus = 'Online';
      diag.connectionState = 'ONLINE';

      if (action === 'onu_list') return { ok: true, onus, metrics: buildOnuMetricsMap(onus), diagnostics: diag };
      if (action === 'onu_rx') {
        const rx: Record<string, string> = {};
        onus.forEach((o) => (rx[o.k] = o.rx || 'N/A'));
        return { ok: true, rx, metrics: buildOnuMetricsMap(onus), onus, diagnostics: diag };
      }
      if (action === 'tool') {
        return {
          ok: true,
          columns: ['Index', 'ONU', 'MAC', 'Status'],
          rows: onus.map((o, i) => [String(i + 1), o.id, o.mac, o.status]),
          diagnostics: diag,
        };
      }
      if (action === 'save' || action === 'reboot') {
        return { ok: true, message: `CLI command sent to ${safeHost}`, diagnostics: diag };
      }
      const on = onus.filter((o) => o.status === 'Online').length;
      const telnetOverview = buildOverviewSummaryFromOnus(onus as ExtendedOnuItem[], {
        cpu: null,
        mem: null,
        uptime: null,
        sysName: safeTarget.name || safeHost,
        onuOnline: onus.length ? on : null,
        onuOffline: onus.length ? onus.length - on : null,
        onuTotal: onus.length || null,
        details: [
          ['Host', `${safeHost}:${safeTarget.port}`],
          ['Protocol', 'Telnet'],
          ['Brand / Mode', `${safeTarget.brand} ${safeTarget.mode}`],
        ],
      });
      saveOltSnapshot(safeTarget, telnetOverview, []);
      return {
        ok: true,
        overview: telnetOverview,
        onus,
        tables: [],
        diagnostics: diag,
      };
    }

    if (proto === 'SSH') {
      diag.loginRequest = `SSH Handshake (${safeHost}:${safeTarget.port})`;
      diag.loginAttempt = `SSH handshake (${safeHost}:${safeTarget.port})`;
      const banner = await probeSshBanner(safeHost, safeTarget.port);
      diag.reachability = `OK (${banner})`;
      diag.httpStatus = 'SSH Banner OK';
      diag.loginResponse = banner;
      diag.authResult = 'OK (SSH banner verified)';
      diag.sessionCreated = 'Banner verified';
      diag.deviceInfo = banner;
      diag.apiRequest = 'SSH Banner';
      diag.onuDataResponse = 'SSH CLI ONU polling unsupported directly';
      diag.parsingResult = 'Banner OK';
      diag.lastUpdatedAt = new Date().toISOString();
      diag.connectionStatus = 'Online';
      diag.connectionState = 'ONLINE';
      if (action === 'onu_list') return { ok: true, onus: [], diagnostics: diag };
      if (action === 'onu_rx') return { ok: true, rx: {}, diagnostics: diag };
      if (action === 'tool') return { ok: true, columns: ['Status'], rows: [[`SSH banner: ${banner}`]], diagnostics: diag };
      return {
        ok: true,
        overview: {
          cpu: null,
          mem: null,
          uptime: null,
          onuOnline: null,
          onuOffline: null,
          onuTotal: null,
          details: [
            ['Host', `${safeHost}:${safeTarget.port}`],
            ['SSH Banner', banner],
            ['Note', 'Switch protocol to SNMP (port 161) or HTTP/Telnet for live ONU tables'],
          ],
        },
        tables: [],
        diagnostics: diag,
      };
    }

    // Default: Real SNMP v1/v2c
    diag.loginRequest = `SNMP v2c/v1 (${safeHost}:${safeTarget.port})`;
    diag.loginAttempt = `SNMP v2c/v1 (${safeHost}:${safeTarget.port})`;
    diag.connectionStatus = 'Fetching Data';
    diag.connectionState = 'FETCHING_ONU_DATA';
    if (action === 'onu_list') {
      const { mib, onus: rawOnus } = await snmpFetchOnus(safeTarget, true);
      const onus = enrichOnusWithRealtimeTracker(safeTarget, rawOnus);
      diag.reachability = `OK (SNMP UDP ${safeHost}:${safeTarget.port})`;
      diag.httpStatus = 'UDP SNMP Responded';
      diag.loginResponse = 'SNMP Walk OK';
      diag.authResult = 'OK (Community verified)';
      diag.sessionCreated = 'Stateless SNMPv2c';
      diag.deviceInfo = `OK (${safeTarget.brand})`;
      diag.apiRequest = mib ? `SNMP walk ${mib.onuMacOid}` : 'SNMP walk';
      diag.onuDataResponse = `OK (${onus.length} ONUs)`;
      diag.parsingResult = `${onus.length} ONUs parsed`;
      diag.lastUpdatedAt = new Date().toISOString();
      diag.connectionStatus = 'Online';
      diag.connectionState = 'ONLINE';
      return { ok: true, onus, metrics: buildOnuMetricsMap(onus), diagnostics: diag };
    }

    if (action === 'onu_rx') {
      const { mib, onus: rawOnus } = await snmpFetchOnus(safeTarget, true);
      const onus = enrichOnusWithRealtimeTracker(safeTarget, rawOnus);
      const rx: Record<string, string> = {};
      for (const o of onus) rx[o.k] = o.rx || 'N/A';
      diag.reachability = `OK (SNMP UDP ${safeHost}:${safeTarget.port})`;
      diag.httpStatus = 'UDP SNMP Responded';
      diag.loginResponse = 'SNMP RX Walk OK';
      diag.authResult = 'OK (Community verified)';
      diag.sessionCreated = 'Stateless SNMPv2c';
      diag.deviceInfo = `OK (${safeTarget.brand})`;
      diag.apiRequest = mib?.onuRxOid ? `SNMP walk ${mib.onuRxOid}` : 'SNMP RX walk';
      diag.onuDataResponse = `OK (${Object.keys(rx).length} RX entries)`;
      diag.parsingResult = `${onus.length} ONUs`;
      diag.lastUpdatedAt = new Date().toISOString();
      diag.connectionStatus = 'Online';
      diag.connectionState = 'ONLINE';
      return { ok: true, rx, metrics: buildOnuMetricsMap(onus), onus, diagnostics: diag };
    }

    if (action === 'onu_info') {
      const { onus: rawOnus } = await snmpFetchOnus(safeTarget, true);
      const onus = enrichOnusWithRealtimeTracker(safeTarget, rawOnus);
      const match = onus.find((o) => String(o.k) === String(body?.k));
      if (!match) throw new Error(`ONU index ${body?.k} not found on ${safeHost}`);
      diag.lastUpdatedAt = new Date().toISOString();
      diag.connectionStatus = 'Online';
      return {
        ok: true,
        onu: match,
        rows: buildExtendedOnuInfoRows(match as ExtendedOnuItem),
        diagnostics: diag,
      };
    }

    if (action === 'onu_view') {
      const what = String(body?.what || '');
      if (what === 'profiles') {
        return { ok: true, lineProfiles: [], serviceProfiles: [], diagnostics: diag };
      }
      const { onus } = await snmpFetchOnus(safeTarget, true);
      const match = onus.find((o) => String(o.k) === String(body?.k));
      if (what === 'mac') {
        const fdbWalk = await snmpWalk(
          safeHost,
          safeTarget.port,
          safeTarget.community,
          '1.3.6.1.2.1.17.4.3.1.1',
          128,
        ).catch(() => []);
        return {
          ok: true,
          title: 'ONU MAC Table',
          columns: ['Index', 'ONU', 'MAC'],
          rows: fdbWalk.slice(0, 40).map((v, i) => [
            String(i + 1),
            match?.id || 'N/A',
            normalizeMac(vbAsString(v)) || 'N/A',
          ]),
          diagnostics: diag,
        };
      }
      return {
        ok: true,
        title: what === 'vlan' ? 'Port VLAN' : 'ONU Port Status',
        columns: ['Index', 'ONU', 'Status'],
        rows: [[String(body?.k || '1'), match?.id || 'N/A', match?.status || 'N/A']],
        diagnostics: diag,
      };
    }

    if (action === 'onu_names') {
      const items = Array.isArray(body?.items) ? body.items : [];
      const { mib } = await snmpFetchOnus(safeTarget, false);
      if (!mib?.onuNameOid) {
        throw new Error('This OLT SNMP MIB does not expose a writable ONU description OID');
      }
      let done = 0;
      let failed = 0;
      for (const item of items) {
        try {
          const ok = await snmpSet(
            safeHost,
            safeTarget.port,
            safeTarget.community,
            `${mib.onuNameOid}.${String(item.k)}`,
            { type: 'str', val: String(item.value || '') },
          );
          if (ok) done++;
          else failed++;
        } catch {
          failed++;
        }
      }
      return { ok: true, done, failed, diagnostics: diag };
    }

    if (action === 'onu_do') {
      const what = String(body?.what || '');
      const k = String(body?.k || '');
      const { mib } = await snmpFetchOnus(safeTarget, false);
      if (what === 'reboot' && mib?.onuRebootOid && k) {
        const ok = await snmpSet(
          safeHost,
          safeTarget.port,
          safeTarget.community,
          `${mib.onuRebootOid}.${k}`,
          { type: 'int', val: mib.onuRebootVal ?? 1 },
        );
        if (!ok) throw new Error('OLT rejected SNMP SET (check RW community)');
        return { ok: true, message: `Reboot command sent to ONU ${k}`, diagnostics: diag };
      }
      throw new Error(`Action "${what}" requires RW SNMP OID / CLI support on this OLT model`);
    }

    if (action === 'tool') {
      const what = String(body?.what || '');
      if (what === 'uplink' || what === 'pon') {
        const info = await snmpPollOverviewAndIfaces(safeTarget);
        const filtered = info.ifaceRows.filter((r) => {
          const isPon = /pon/i.test(r[1]);
          return what === 'pon' ? isPon : !isPon;
        });
        return {
          ok: true,
          columns: ['Index', 'Name', 'Status', 'In (MB)', 'Out (MB)'],
          rows: filtered,
          diagnostics: diag,
        };
      }
      if (what === 'mac') {
        const [{ onus }, fdbMacs] = await Promise.all([
          snmpFetchOnus(safeTarget, false),
          snmpWalk(safeHost, safeTarget.port, safeTarget.community, '1.3.6.1.2.1.17.4.3.1.1', 256).catch(() => []),
        ]);
        const rows = onus.map((o, idx) => [
          String(idx + 1),
          'N/A',
          o.mac !== 'N/A' && o.mac !== '-' ? o.mac : normalizeMac(vbAsString(fdbMacs[idx])) || 'N/A',
          o.id,
        ]);
        return { ok: true, columns: ['Index', 'VLAN', 'MAC', 'ONU'], rows, diagnostics: diag };
      }
      if (what === 'health') {
        const { onus } = await snmpFetchOnus(safeTarget, true);
        return {
          ok: true,
          columns: ['Index', 'ONU', 'RX dBm', 'Health'],
          rows: onus.map((o, i) => [String(i + 1), o.id, o.rx || 'N/A', o.status]),
          diagnostics: diag,
        };
      }
      if (what === 'deny') {
        return {
          ok: true,
          columns: ['MAC', 'PON', 'Reason'],
          rows: [],
          entries: [],
          diagnostics: diag,
        };
      }
    }

    if (action === 'save' || action === 'reboot') {
      throw new Error(`System ${action} requires Telnet/Web admin action on ${safeTarget.brand} OLT`);
    }

    // Default "poll": full live SNMP overview + interface table + ONU summary (coalesced)
    return await coalesceOltPoll(`snmp_poll:${makeOltKey(safeTarget)}`, async () => {
      const [info, onuRes] = await Promise.all([
        snmpPollOverviewAndIfaces(safeTarget),
        snmpFetchOnus(safeTarget, true).catch(() => ({ mib: null, onus: [] as OnuItem[] })),
      ]);
      const trackedSnmpOnus = enrichOnusWithRealtimeTracker(safeTarget, onuRes.onus);
      const onlineCount = trackedSnmpOnus.filter((o) => o.status === 'Online').length;
      const totalCount = trackedSnmpOnus.length;

      diag.reachability = `OK (SNMP UDP ${safeHost}:${safeTarget.port})`;
      diag.httpStatus = 'UDP SNMP Responded';
      diag.loginResponse = 'SNMP GetBulk OK';
      diag.authResult = 'OK (Community verified)';
      diag.sessionCreated = 'Stateless SNMPv2c';
      diag.deviceInfo = `OK (MAC: ${info.chassisMac}, PON: ${info.ponPortCount ?? 'N/A'})`;
      diag.apiRequest = 'SNMP sysDescr / ifTable / ONU walk';
      diag.onuDataResponse = `OK (${totalCount} ONUs)`;
      diag.parsingResult = `${totalCount} ONUs (${onlineCount} Online)`;
      diag.lastUpdatedAt = new Date().toISOString();
      diag.connectionStatus = 'Online';
      diag.connectionState = 'ONLINE';

      const snmpTables = [
        {
          title: 'Interfaces',
          columns: ['Index', 'Name', 'Status', 'In (MB)', 'Out (MB)'],
          rows: info.ifaceRows,
        },
      ];
      const snmpOverview = buildOverviewSummaryFromOnus(trackedSnmpOnus as ExtendedOnuItem[], {
        cpu: info.cpu,
        mem: info.mem,
        uptime: info.sysUpTimeTicks,
        ponPortCount: info.ponPortCount,
        macAddress: info.chassisMac && info.chassisMac !== '-' ? info.chassisMac : undefined,
        sysName: info.sysName || safeTarget.name || safeHost,
        onuOnline: totalCount > 0 ? onlineCount : null,
        onuOffline: totalCount > 0 ? totalCount - onlineCount : null,
        onuTotal: totalCount > 0 ? totalCount : null,
        details: [
          ['System Name', info.sysName || safeTarget.name || safeHost],
          ['Description', info.sysDescr || 'N/A'],
          ['MAC Address', info.chassisMac && info.chassisMac !== '-' ? info.chassisMac : 'N/A'],
          ['Device Model', `${safeTarget.brand} ${safeTarget.mode}`],
          ['Protocol', `SNMP (${safeHost}:${safeTarget.port})`],
          ['SysObjectID', info.sysObjectId || 'N/A'],
        ],
      });
      saveOltSnapshot(safeTarget, snmpOverview, snmpTables);

      return {
        ok: true,
        coreBrand: safeTarget.brand,
        overview: snmpOverview,
        onus: trackedSnmpOnus,
        tables: snmpTables,
        diagnostics: diag,
      };
    });
  } catch (err: any) {
    const msg = String(err?.message || 'Real OLT connection failed');
    diag.errorMessage = msg;
    diag.connectionStatus = classifyOltError(msg);
    diag.connectionState = classifyOltState(diag.connectionStatus, msg);
    if (diag.reachability === 'In Progress') diag.reachability = `Failed (${msg})`;
    if (diag.authResult === 'Pending') diag.authResult = diag.connectionStatus;
    if (diag.sessionCreated === 'Pending') diag.sessionCreated = 'Failed';
    const errTarget = {
      host: rawHost || target.ip || 'unknown',
      port: target.port,
      brand: target.brand,
      protocol: target.protocol || 'HTTP',
    };
    const errStage = action === 'onu_list' ? 'discovery' : target.protocol?.toUpperCase() === 'SNMP' ? 'snmp' : 'poll';
    recordOltError(errTarget, errStage, msg);
    const staleData = markOltLedgerStale(errTarget, msg);
    const wrapped: any = new Error(msg);
    wrapped.diagnostics = diag;
    wrapped.connectionStatus = diag.connectionStatus;
    wrapped.connectionState = diag.connectionState;
    if (staleData) wrapped.staleData = staleData;
    console.error(`[OLT POLL FAIL] ${rawHost}:${target.port} action=${action} (${target.brand}) -> ${diag.connectionStatus}: ${msg}`);
    throw wrapped;
  }
}

/* ============================================================================
 * Real NexSync (MikroTik RouterOS API / REST & Billing Portal)
 * ========================================================================== */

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

async function runMikrotikBinaryApi(
  host: string,
  port: number,
  user: string,
  pw: string,
  commands: string[][],
): Promise<Record<string, string>[]> {
  return new Promise((resolve, reject) => {
    const sock = net.createConnection({ host, port });
    let buf = Buffer.alloc(0);
    let loggedIn = false;
    let cmdIndex = 0;
    const rows: Record<string, string>[] = [];
    let settled = false;

    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      sock.destroy();
      if (err) reject(err);
      else resolve(rows);
    };

    sock.setTimeout(6000);
    sock.on('timeout', () => finish(new Error(`MikroTik API (${host}:${port}) timed out`)));
    sock.on('error', (err) => finish(err));

    sock.on('connect', () => {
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
          finish(new Error(kv['message'] || 'MikroTik authentication/command failed'));
          return;
        }
        if (!loggedIn) {
          if (kv['ret']) {
            // Legacy challenge-response fallback
            const chal = Buffer.from(kv['ret'], 'hex');
            const md5 = createHash('md5')
              .update(Buffer.concat([Buffer.from([0]), Buffer.from(pw, 'utf8'), chal]))
              .digest('hex');
            sock.write(encodeRosSentence(['/login', `=name=${user}`, `=response=00${md5}`]));
            return;
          }
          if (tag === '!done') {
            loggedIn = true;
            if (commands.length === 0) {
              finish();
              return;
            }
            sock.write(encodeRosSentence(commands[cmdIndex++]));
          }
          continue;
        }

        if (tag === '!re') {
          rows.push(kv);
        } else if (tag === '!done') {
          if (cmdIndex < commands.length) {
            sock.write(encodeRosSentence(commands[cmdIndex++]));
          } else {
            finish();
            return;
          }
        }
      }
    });
  });
}

function parsePortalTargetInfo(source: NexSyncSource): {
  scheme: 'http' | 'https';
  port: number;
  basePath: string;
} {
  const raw = String(source.host || '').trim();
  const parsedPort = Number(source.port);
  let basePath = '';
  let scheme: 'http' | 'https' =
    /^http:\/\//i.test(raw) || parsedPort === 80
      ? 'http'
      : 'https';

  try {
    const withScheme = /^https?:\/\//i.test(raw) ? raw : `${scheme}://${raw}`;
    const u = new URL(withScheme);
    if (u.protocol === 'http:') scheme = 'http';
    else if (u.protocol === 'https:') scheme = 'https';
    basePath = u.pathname && u.pathname !== '/' ? u.pathname.replace(/\/+$/, '') : '';
    const port = parsedPort || (u.port ? Number(u.port) : scheme === 'https' ? 443 : 80);
    return { scheme, port, basePath };
  } catch {
    const port = parsedPort || (scheme === 'https' ? 443 : 80);
    return { scheme, port, basePath: '' };
  }
}

function joinPortalPath(basePath: string, p: string): string {
  const raw = String(p || '').trim();
  if (!raw) return basePath || '/';
  if (/^https?:\/\//i.test(raw)) {
    try {
      const u = new URL(raw);
      return `${u.pathname}${u.search}`;
    } catch {
      return '/';
    }
  }
  const clean = raw.startsWith('/') ? raw : `/${raw}`;
  return basePath && !clean.startsWith(basePath) ? `${basePath}${clean}` : clean;
}

function parseNexSyncForm(html: string, fallbackPath: string) {
  const formM = html.match(/<form([^>]*)>([\s\S]*?)<\/form>/i);
  const attrs = formM?.[1] || '';
  const inner = formM?.[2] || html;
  const actionM = attrs.match(/action\s*=\s*["']?([^"'\s>]+)/i);
  const action = actionM ? actionM[1] : fallbackPath;
  const hidden: Record<string, string> = {};
  let userField = '';
  let passField = '';
  let advField = '';

  const inputs = inner.match(/<input[^>]*>/gi) || [];
  for (const inp of inputs) {
    const n = inp.match(/name\s*=\s*["']?([^"'\s>]+)/i)?.[1];
    if (!n) continue;
    const t = (inp.match(/type\s*=\s*["']?([^"'\s>]+)/i)?.[1] || 'text').toLowerCase();
    const v = inp.match(/value\s*=\s*["']([^"']*)/i)?.[1] || '';
    if (t === 'password') {
      if (!passField) passField = n;
      else if (!advField) advField = n;
    } else if ((t === 'text' || t === 'email' || t === 'tel') && !userField) {
      userField = n;
    } else if (t === 'hidden') {
      hidden[n] = v;
    }
  }
  const metaCsrf = html.match(/<meta[^>]+name=["']csrf-token["'][^>]+content=["']([^"']+)["']/i)?.[1];
  if (metaCsrf && !hidden['_token']) hidden['_token'] = metaCsrf;
  return { action, userField, passField, advField, hidden, metaCsrf };
}

function formatSubscriberDisplayName(
  username: string,
  clientName: string,
  password?: string,
  comment?: string,
  choiceRaw?: string,
): string {
  const c = String(choiceRaw || '').trim().toLowerCase();
  const u = String(username || '').trim();
  const n = String(clientName || '').trim();
  const pw = String(password || '').trim();
  const cmt = String(comment || '').trim();

  if (c === 'password') return pw || u || n;
  if (c === 'comment') return cmt || u || n;
  if (c === 'username') return u || n || cmt;
  if (c === 'name' || c === 'client-name' || c === 'client_name') return n || u || cmt;
  if (c === 'username + name (_)' || c === 'username_client_name') {
    return [u, n].filter(Boolean).join('_') || u || n;
  }
  if (c === 'username + name (-)' || c === 'username-client-name') {
    return [u, n].filter(Boolean).join('-') || u || n;
  }
  return n && u && n.toLowerCase() !== u.toLowerCase() ? `${u}-${n}` : (n || u || cmt);
}

function getVendorPortalPaths(vendorRaw: string, source: NexSyncSource): {
  loginPaths: string[];
  dataPaths: string[];
} {
  const v = String(vendorRaw || '').toLowerCase();
  const customLogin = source.loginUrl ? [source.loginUrl] : [];
  const customData = source.customerListUrl ? [source.customerListUrl] : [];

  if (v.includes('umbrella')) {
    return {
      loginPaths: [...customLogin, '/login', '/admin/login', '/api/login', '/api/auth/login'],
      dataPaths: [...customData, '/api/subscribers', '/api/clients', '/api/pppoe', '/api/users', '/subscribers', '/clients', '/pppoe-users'],
    };
  }
  if (v.includes('carnival')) {
    return {
      loginPaths: [...customLogin, '/login', '/admin/login', '/api/login'],
      dataPaths: [...customData, '/api/subscribers', '/api/customers', '/api/clients', '/customers', '/customer/list', '/pppoe'],
    };
  }
  if (v.includes('maxim')) {
    return {
      loginPaths: [...customLogin, '/login', '/admin/login', '/api/login'],
      dataPaths: [...customData, '/api/customers', '/api/v1/customers', '/api/client/list', '/api/pppoe/users', '/customers', '/clients'],
    };
  }
  if (v.includes('radius')) {
    return {
      loginPaths: [...customLogin, '/radiusmanager/admin.php', '/admin.php', '/login.php'],
      dataPaths: [...customData, '/radiusmanager/api/users.php', '/api/users.php', '/radiusmanager/admin.php?cont=list_users', '/users.php'],
    };
  }
  if (v.includes('mikroweb')) {
    return {
      loginPaths: [...customLogin, '/login', '/admin/login'],
      dataPaths: [...customData, '/api/customers', '/api/v1/users', '/api/mikrotik/pppoe', '/customers', '/users', '/pppoe-users'],
    };
  }
  return {
    loginPaths: [...customLogin, '/login', '/admin/login', '/login.php', '/signin', '/api/login', '/api/auth/login'],
    dataPaths: [
      ...customData,
      '/api/subscribers',
      '/api/customers',
      '/api/v1/customers',
      '/api/clients',
      '/api/users',
      '/api/pppoe/users',
      '/subscribers',
      '/customers',
      '/clients',
      '/client/list',
      '/user/list',
      '/pppoe/list',
    ],
  };
}

function extractSubscribersFromPortalBody(
  body: string,
  sourceName: string,
  nameChoice: string,
): NexSyncSubscriber[] {
  const out: NexSyncSubscriber[] = [];
  const trimmed = body.trim();
  const seen = new Set<string>();

  const pushRec = (raw: Record<string, any>) => {
    const pick = (keys: string[]): string => {
      for (const k of keys) {
        const val = raw[k] ?? raw[k.toLowerCase()];
        if (val !== undefined && val !== null && String(val).trim() !== '') {
          return String(val).trim();
        }
      }
      return '';
    };
    const macRaw = pick(['mac', 'mac_address', 'macAddress', 'onu_mac', 'caller_id', 'caller-id', 'callingstationid', 'macaddr']);
    const macHex = normalizeMac(macRaw).replace(/[^0-9a-f]/g, '');
    if (macHex.length !== 12) return;

    const username = pick(['pppoe_username', 'pppoeUsername', 'pppoe_user', 'pppoe', 'username', 'user_name', 'user_id', 'userid', 'login', 'customer_id', 'cid', 'id']);
    const clientName = pick(['client_name', 'customer_name', 'full_name', 'name', 'subscriber_name', 'title']);
    if (!username && !clientName) return;

    const displayName = formatSubscriberDisplayName(username, clientName, undefined, undefined, nameChoice);
    if (!displayName) return;
    if (seen.has(macHex)) return;
    seen.add(macHex);

    out.push({
      mac: macHex,
      username: username || clientName,
      clientName: clientName || username,
      displayName,
      phone: pick(['mobile', 'phone', 'phone_number', 'contact', 'cell']) || undefined,
      package: pick(['package', 'plan', 'tariff', 'profile', 'bandwidth']) || undefined,
      address: pick(['address', 'area', 'location', 'zone', 'street_1']) || undefined,
      status: pick(['status', 'account_status', 'state', 'active']) || undefined,
      source: sourceName,
    });
  };

  // 1. JSON response
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed);
      const list = Array.isArray(parsed)
        ? parsed
        : parsed.data?.data ||
          parsed.data?.customers ||
          parsed.data?.subscribers ||
          parsed.data?.rows ||
          parsed.data?.list ||
          parsed.data ||
          parsed.subscribers ||
          parsed.customers ||
          parsed.clients ||
          parsed.users ||
          parsed.rows ||
          [];
      if (Array.isArray(list)) {
        for (const item of list) {
          if (item && typeof item === 'object') pushRec(item);
        }
        if (out.length > 0) return out;
      }
    } catch {
      // fall through to CSV / HTML
    }
  }

  // 2. HTML tables
  const tables = extractHtmlTables(body);
  for (const tbl of tables) {
    if (tbl.rows.length === 0) continue;
    const hdrKeys = tbl.headers.map((h) => h.toLowerCase().replace(/[^a-z0-9]+/g, '_'));
    for (const cells of tbl.rows) {
      const obj: Record<string, string> = {};
      cells.forEach((cell, idx) => {
        const key = hdrKeys[idx] || `col_${idx}`;
        obj[key] = stripTags(cell);
      });
      pushRec(obj);
    }
    if (out.length > 0) return out;
  }

  return out;
}

async function authenticateNexSyncPortal(
  source: NexSyncSource,
  safeHost: string,
): Promise<{
  scheme: 'http' | 'https';
  port: number;
  basePath: string;
  cookieJar: { value: string };
  headers: Record<string, string>;
  dataPaths: string[];
  summary: string;
}> {
  const { scheme, port, basePath } = parsePortalTargetInfo(source);
  const { loginPaths, dataPaths } = getVendorPortalPaths(source.vendor || 'Portal', source);
  const cookieJar = { value: '' };
  const headers: Record<string, string> = {};
  const user = String(source.user || '').trim();
  const pw = String(source.pw || '');
  const advPw = String(source.advPw || '');
  const delayMs = Math.max(0, Math.min(1500, Number(source.delayMs) || 0));

  if (user && pw) {
    headers['Authorization'] = `Basic ${Buffer.from(`${user}:${pw}`).toString('base64')}`;
  }

  let reachedAny = false;
  let lastStatus = 0;

  for (const lp of loginPaths) {
    const fullPath = joinPortalPath(basePath, lp);
    if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs));

    const getRes = await httpRequest(scheme, safeHost, port, fullPath, {
      headers,
      cookieJar,
      timeoutMs: 5000,
    }).catch(() => null);
    if (!getRes) continue;
    lastStatus = getRes.status;
    if (getRes.status === 0 || getRes.status === 404) continue;
    reachedAny = true;

    const low = getRes.body.toLowerCase();
    if (/g-recaptcha|h-captcha|cf-turnstile|<img[^>]+captcha/i.test(low)) {
      throw new Error(`${source.vendor || 'Portal'} requires CAPTCHA on login page`);
    }

    // Try JSON API login endpoints directly when credentials are provided
    if (lp.includes('/api/') && user && pw) {
      const jsonBody = JSON.stringify({
        username: user,
        email: user,
        password: pw,
        ...(advPw ? { advancedPassword: advPw, depositPassword: advPw } : {}),
      });
      const postJson = await httpRequest(scheme, safeHost, port, fullPath, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': String(Buffer.byteLength(jsonBody)),
        },
        body: jsonBody,
        cookieJar,
        timeoutMs: 5500,
      }).catch(() => null);
      if (postJson && postJson.status >= 200 && postJson.status < 300) {
        try {
          const parsed = JSON.parse(postJson.body || '{}');
          const tok = parsed.token || parsed.access_token || parsed.data?.token;
          if (tok) headers['Authorization'] = `Bearer ${tok}`;
          if (tok || cookieJar.value) {
            return {
              scheme,
              port,
              basePath,
              cookieJar,
              headers,
              dataPaths: dataPaths.map((p) => joinPortalPath(basePath, p)),
              summary: `Token/Session login OK (${lp})`,
            };
          }
        } catch {
          // ignore non-json
        }
      }
    }

    // Try HTML form login
    if (low.includes('<form') && low.includes('password') && user && pw) {
      const form = parseNexSyncForm(getRes.body, fullPath);
      const uKey = form.userField || 'username';
      const pKey = form.passField || 'password';
      const postPath = joinPortalPath(basePath, form.action || fullPath);
      const params: Record<string, string> = {
        ...form.hidden,
        [uKey]: user,
        [pKey]: pw,
      };
      if (form.advField && advPw) params[form.advField] = advPw;
      else if (advPw) params['deposit_password'] = advPw;

      const bodyStr = new URLSearchParams(params).toString();
      const postRes = await httpRequest(scheme, safeHost, port, postPath, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'Content-Length': String(Buffer.byteLength(bodyStr)),
          Referer: `${scheme}://${safeHost}:${port}${fullPath}`,
          Origin: `${scheme}://${safeHost}:${port}`,
          ...(form.metaCsrf ? { 'X-CSRF-TOKEN': form.metaCsrf } : {}),
        },
        body: bodyStr,
        cookieJar,
        timeoutMs: 6000,
      }).catch(() => null);

      if (postRes) {
        if (postRes.status === 401 || postRes.status === 403) {
          throw new Error(`${source.vendor || 'Portal'} rejected username or password (HTTP ${postRes.status})`);
        }
        const postLow = postRes.body.toLowerCase();
        if (
          postLow.includes('type="password"') &&
          /invalid|incorrect|wrong|failed|unauthorized/i.test(postLow)
        ) {
          throw new Error(`${source.vendor || 'Portal'} rejected username or password`);
        }
        return {
          scheme,
          port,
          basePath,
          cookieJar,
          headers,
          dataPaths: dataPaths.map((p) => joinPortalPath(basePath, p)),
          summary: `Authenticated web session (${postPath})`,
        };
      }
    }
  }

  // Fallback root check for Basic/Bearer/header-authenticated portals
  if (!reachedAny) {
    const rootRes = await httpRequest(scheme, safeHost, port, basePath || '/', {
      headers,
      cookieJar,
      timeoutMs: 5000,
    });
    if (rootRes.status === 401 || rootRes.status === 403) {
      throw new Error(`${source.vendor || 'Portal'} rejected credentials (HTTP ${rootRes.status})`);
    }
    lastStatus = rootRes.status;
  }

  return {
    scheme,
    port,
    basePath,
    cookieJar,
    headers,
    dataPaths: dataPaths.map((p) => joinPortalPath(basePath, p)),
    summary: `Reachable (HTTP ${lastStatus || 200})`,
  };
}

export async function testNexSyncSource(source: NexSyncSource): Promise<{ ok: true; message: string }> {
  if (!source || !source.host) throw new Error('Source host address is required');
  const safeHost = await validateSafeTargetHost(source.host);
  const kind = String(source.kind || '').toLowerCase();
  const api = String(source.api || '').toLowerCase();

  if (kind === 'mikrotik') {
    if (api === 'rest') {
      const port = Number(source.port) || 443;
      const scheme: 'http' | 'https' = port === 80 ? 'http' : 'https';
      const auth = Buffer.from(`${source.user || ''}:${source.pw || ''}`).toString('base64');
      const res = await httpRequest(scheme, safeHost, port, '/rest/system/identity', {
        headers: { Authorization: `Basic ${auth}` },
        timeoutMs: 5000,
      });
      if (res.status === 401 || res.status === 403) {
        throw new Error('MikroTik REST authentication failed');
      }
      if (res.status < 200 || res.status >= 300) {
        throw new Error(`MikroTik REST returned HTTP ${res.status}`);
      }
      const data = JSON.parse(res.body || '{}');
      return { ok: true, message: `✓ MikroTik REST OK (${data?.name || safeHost})` };
    }

    const port = Number(source.port) || 8728;
    const rows = await runMikrotikBinaryApi(safeHost, port, source.user || '', source.pw || '', [
      ['/system/identity/print'],
    ]);
    return {
      ok: true,
      message: `✓ MikroTik RouterOS API OK (${rows[0]?.['name'] || safeHost})`,
    };
  }

  const auth = await authenticateNexSyncPortal(source, safeHost);
  return { ok: true, message: `✓ ${source.vendor || 'Billing Portal'} OK · ${auth.summary}` };
}

export async function fetchNexSyncSubscribers(
  source: NexSyncSource,
  nameFromOverride?: string,
): Promise<{
  ok: true;
  map: Record<string, string>;
  subscribers: NexSyncSubscriber[];
  logs: string[];
}> {
  if (!source || !source.host) throw new Error('NexSync source is not configured');
  const safeHost = await validateSafeTargetHost(source.host);
  const kind = String(source.kind || '').toLowerCase();
  const api = String(source.api || '').toLowerCase();
  const nameChoice = nameFromOverride || source.nameFrom || source.descOption || '';
  const sourceLabel = source.name || source.vendor || safeHost;
  const map: Record<string, string> = {};
  const subscribers: NexSyncSubscriber[] = [];
  const logs: string[] = [];

  if (kind === 'mikrotik') {
    const secretByUser = new Map<string, Record<string, string>>();
    const activeByUser = new Map<string, Record<string, string>>();
    const macCandidates: { mac: string; row: Record<string, string> }[] = [];

    if (api === 'rest') {
      const port = Number(source.port) || 443;
      const scheme: 'http' | 'https' = port === 80 ? 'http' : 'https';
      const auth = Buffer.from(`${source.user || ''}:${source.pw || ''}`).toString('base64');
      const [pppActive, pppSecret, arpRes, leaseRes] = await Promise.all([
        httpRequest(scheme, safeHost, port, '/rest/ppp/active', { headers: { Authorization: `Basic ${auth}` } }).catch(() => null),
        httpRequest(scheme, safeHost, port, '/rest/ppp/secret', { headers: { Authorization: `Basic ${auth}` } }).catch(() => null),
        httpRequest(scheme, safeHost, port, '/rest/ip/arp', { headers: { Authorization: `Basic ${auth}` } }).catch(() => null),
        httpRequest(scheme, safeHost, port, '/rest/ip/dhcp-server/lease', { headers: { Authorization: `Basic ${auth}` } }).catch(() => null),
      ]);
      const parseArr = (r: Awaited<typeof pppActive>): Record<string, string>[] => {
        if (!r || r.status !== 200) return [];
        try {
          const parsed = JSON.parse(r.body || '[]');
          return Array.isArray(parsed) ? parsed : [];
        } catch {
          return [];
        }
      };
      for (const s of parseArr(pppSecret)) {
        const uname = String(s['name'] || '').trim();
        if (uname) secretByUser.set(uname.toLowerCase(), s);
        const mac = normalizeMac(s['caller-id'] || '').replace(/[^0-9a-f]/g, '');
        if (mac.length === 12) macCandidates.push({ mac, row: s });
      }
      for (const a of parseArr(pppActive)) {
        const uname = String(a['name'] || '').trim();
        if (uname) activeByUser.set(uname.toLowerCase(), a);
        const mac = normalizeMac(a['caller-id'] || '').replace(/[^0-9a-f]/g, '');
        if (mac.length === 12) macCandidates.push({ mac, row: a });
      }
      for (const r of [...parseArr(leaseRes), ...parseArr(arpRes)]) {
        const mac = normalizeMac(r['mac-address'] || '').replace(/[^0-9a-f]/g, '');
        if (mac.length === 12) macCandidates.push({ mac, row: r });
      }
    } else {
      const port = Number(source.port) || 8728;
      const rows = await runMikrotikBinaryApi(safeHost, port, source.user || '', source.pw || '', [
        ['/ppp/secret/print'],
        ['/ppp/active/print'],
        ['/ip/dhcp-server/lease/print'],
        ['/ip/arp/print'],
      ]);
      for (const row of rows) {
        const uname = String(row['name'] || '').trim();
        if (row['password'] !== undefined || row['profile'] !== undefined) {
          if (uname) secretByUser.set(uname.toLowerCase(), row);
        }
        if (row['caller-id'] !== undefined && row['uptime'] !== undefined) {
          if (uname) activeByUser.set(uname.toLowerCase(), row);
        }
        const mac = normalizeMac(row['caller-id'] || row['mac-address'] || '').replace(/[^0-9a-f]/g, '');
        if (mac.length === 12) macCandidates.push({ mac, row });
      }
    }

    for (const { mac, row } of macCandidates) {
      if (map[mac]) continue;
      const uname = String(row['name'] || row['host-name'] || '').trim();
      const sec = uname ? secretByUser.get(uname.toLowerCase()) : undefined;
      const act = uname ? activeByUser.get(uname.toLowerCase()) : undefined;
      const comment = String(sec?.['comment'] || row['comment'] || '').trim();
      const pwVal = String(sec?.['password'] || row['password'] || '').trim();
      const clientName = comment || String(row['host-name'] || uname).trim();
      const displayName = formatSubscriberDisplayName(uname, clientName, pwVal, comment, nameChoice);
      if (!displayName) continue;

      map[mac] = displayName;
      subscribers.push({
        mac,
        username: uname || clientName,
        clientName: clientName || uname,
        displayName,
        package: String(sec?.['profile'] || row['profile'] || '').trim() || undefined,
        address: String(act?.['address'] || row['address'] || '').trim() || undefined,
        status: act ? 'Online' : 'Offline',
        source: sourceLabel,
      });
    }

    logs.push(
      `MikroTik (${sourceLabel}) loaded ${subscribers.length} MAC->Subscriber mapping(s) · ${secretByUser.size} PPP secrets, ${activeByUser.size} active`,
    );
    return { ok: true, map, subscribers, logs };
  }

  // Billing Portal authentication + multi-endpoint scraping
  const auth = await authenticateNexSyncPortal(source, safeHost);
  logs.push(`${sourceLabel}: ${auth.summary}`);
  const delayMs = Math.max(0, Math.min(1500, Number(source.delayMs) || 0));

  for (const ep of auth.dataPaths) {
    if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs));
    const res = await httpRequest(auth.scheme, safeHost, auth.port, ep, {
      headers: auth.headers,
      cookieJar: auth.cookieJar,
      timeoutMs: 6500,
    }).catch(() => null);
    if (!res || res.status < 200 || res.status >= 300) continue;
    if (res.body.toLowerCase().includes('type="password"') && res.body.toLowerCase().includes('<form')) {
      continue;
    }
    const parsed = extractSubscribersFromPortalBody(res.body, sourceLabel, nameChoice);
    if (parsed.length > 0) {
      for (const s of parsed) {
        if (!map[s.mac]) {
          map[s.mac] = s.displayName;
          subscribers.push(s);
        }
      }
      logs.push(`${sourceLabel} (${ep}) returned ${parsed.length} subscriber MAC(s)`);
      break;
    }
  }

  if (subscribers.length === 0) {
    logs.push(`${sourceLabel}: authenticated but 0 MAC-mapped subscribers found on probed endpoints`);
  }
  return { ok: true, map, subscribers, logs };
}

export async function fetchNexSyncBatch(
  sources: NexSyncSource[],
  nameFromOverride?: string,
): Promise<{
  ok: true;
  map: Record<string, string>;
  subscribers: NexSyncSubscriber[];
  logs: string[];
}> {
  const combinedMap: Record<string, string> = {};
  const combinedSubs: NexSyncSubscriber[] = [];
  const allLogs: string[] = [];

  for (const src of sources) {
    try {
      const r = await fetchNexSyncSubscribers(src, nameFromOverride);
      allLogs.push(...r.logs);
      for (const s of r.subscribers) {
        if (!combinedMap[s.mac]) {
          combinedMap[s.mac] = s.displayName;
          combinedSubs.push(s);
        }
      }
      for (const [k, v] of Object.entries(r.map)) {
        if (!combinedMap[k]) combinedMap[k] = v;
      }
    } catch (err: any) {
      allLogs.push(`${src.name || src.host}: Failed (${String(err?.message || err)})`);
    }
  }
  return { ok: true, map: combinedMap, subscribers: combinedSubs, logs: allLogs };
}
