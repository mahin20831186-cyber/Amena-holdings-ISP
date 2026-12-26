/* eslint-disable @typescript-eslint/no-explicit-any */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export type SignalLevel =
  | 'Excellent'
  | 'Good'
  | 'Normal'
  | 'Weak'
  | 'Critical'
  | 'LOS'
  | 'Unknown';

export interface OnuConnectionEvent {
  ts: string;
  tsMs: number;
  from: 'Online' | 'Offline' | 'New';
  to: 'Online' | 'Offline';
  reason: string;
  durationMs?: number;
}

export interface OnuTrafficPoint {
  ts: string;
  tsMs: number;
  rxMbps: number | null;
  txMbps: number | null;
  rxBytes: number | null;
  txBytes: number | null;
}

export interface OnuSignalPoint {
  ts: string;
  tsMs: number;
  rxPower: number | null;
  txPower: number | null;
  oltRxPower: number | null;
  signalStatus: SignalLevel;
}

export interface ExtendedOnuItem {
  k: string;
  id: string;
  ponPort?: string;
  ponId?: string;
  onuId?: string;
  oltName?: string;
  oltIp?: string;
  name: string;
  onuName?: string;
  customerName?: string;
  mac: string;
  macAddress?: string;
  sn?: string;
  serialNumber?: string;
  model?: string;
  vendor?: string;
  firmware?: string;
  status: 'Online' | 'Offline';
  regStatus?: string;
  distance: string;
  distanceMeters?: number | null;
  rx?: string;
  tx?: string;
  oltRx?: string;
  rxPower?: number | null;
  txPower?: number | null;
  oltRxPower?: number | null;
  signalStatus?: SignalLevel;
  opticalQuality?: string;
  thresholdProfile?: string;
  los?: 'Yes' | 'No' | 'Unknown';
  dyingGasp?: 'Yes' | 'No' | 'Unknown';
  uptime?: string;
  downtime?: string;
  firstOnline?: string;
  lastOnline?: string;
  lastOffline?: string;
  disconnectTimestamp?: string;
  reconnectionTime?: string;
  totalOfflineMs?: number;
  disconnectCount?: number;
  losEventCount?: number;
  powerFailureCount?: number;
  disconnectReason?: string;
  rxBandwidth?: string;
  txBandwidth?: string;
  currentDownloadTraffic?: string;
  currentUploadTraffic?: string;
  rxBytes?: number | null;
  txBytes?: number | null;
  downloadMbps?: number | null;
  uploadMbps?: number | null;
  dailyRxBytes?: number | null;
  dailyTxBytes?: number | null;
  monthlyRxBytes?: number | null;
  monthlyTxBytes?: number | null;
  temperature?: string;
  voltage?: string;
  biasCurrent?: string;
  onuType?: string;
  lineProfile?: string;
  srvProfile?: string;
  vlan?: string;
  lastSeen?: string;
  updatedAt?: string;
  stale?: boolean;
  oltId?: string;
  signalHistorySummary?: OnuSignalPoint[];
  connectionHistorySummary?: OnuConnectionEvent[];
}

export interface OltErrorLogEntry {
  ts: string;
  tsMs: number;
  oltKey: string;
  host: string;
  port: number;
  brand: string;
  protocol: string;
  stage: 'login' | 'poll' | 'discovery' | 'snmp' | 'http' | 'cli';
  message: string;
}

export interface LiveOltOverview {
  cpu: number | null;
  mem: number | null;
  uptime: string | number | null;
  ponPortCount?: number;
  temperature?: string;
  voltage?: string;
  model?: string;
  firmware?: string;
  hardwareVersion?: string;
  serialNumber?: string;
  macAddress?: string;
  sysName?: string;
  onuOnline: number | null;
  onuOffline: number | null;
  onuTotal: number | null;
  losOnuCount?: number;
  weakSignalOnuCount?: number;
  totalDownloadMbps?: number | null;
  totalUploadMbps?: number | null;
  ponBreakdown?: {
    pon: string;
    total: number;
    online: number;
    offline: number;
    los: number;
    weak: number;
    rxMbps: number | null;
    txMbps: number | null;
  }[];
  stale?: boolean;
  staleSince?: string;
  lastError?: string;
  details: [string, string][];
}

export interface SnmpVarBindLite {
  oid: string;
  tag: number;
  value: Buffer | number | string | null;
}

export interface HttpResponseLite {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
  finalPath?: string;
}

export interface DriverTransport {
  httpRequest: (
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
  ) => Promise<HttpResponseLite>;
  snmpGet: (
    host: string,
    port: number,
    community: string,
    oids: string[],
    timeoutMs?: number,
  ) => Promise<SnmpVarBindLite[]>;
  snmpWalk: (
    host: string,
    port: number,
    community: string,
    baseOid: string,
    maxRows?: number,
    timeoutMs?: number,
  ) => Promise<SnmpVarBindLite[]>;
  snmpSet: (
    host: string,
    port: number,
    community: string,
    oid: string,
    val: { type: 'int' | 'str'; val: number | string },
    timeoutMs?: number,
  ) => Promise<boolean>;
  runTelnetSession: (
    host: string,
    port: number,
    username: string,
    password: string,
    commands: string[],
  ) => Promise<string>;
  probeSshBanner: (host: string, port: number) => Promise<string>;
  vbAsString: (v: SnmpVarBindLite | undefined) => string;
  vbAsNumber: (v: SnmpVarBindLite | undefined) => number | null;
  normalizeMac: (raw: unknown) => string;
  stripTags: (html: string) => string;
  extractHtmlTables: (html: string) => { headers: string[]; rows: string[][] }[];
  extractMacFromText: (text: string) => string;
  parsePonPortCountFromHtml: (html: string) => number | undefined;
  isLoginPageHtml: (body: string) => boolean;
  formatBaseUrl: (scheme: 'http' | 'https', host: string, port: number) => string;
  extractOnusFromHtmlOrJson: (body: string) => ExtendedOnuItem[];
  snmpPollOverviewAndIfaces?: (target: LiveTarget) => Promise<any>;
  snmpFetchOnus?: (target: LiveTarget, includeRx: boolean) => Promise<{ mib: any; onus: ExtendedOnuItem[] }>;
  parseCliOnus?: (raw: string) => ExtendedOnuItem[];
}

export interface LiveTarget {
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

/* ============================================================================
 * Strict Brand Identifiers (ZERO overlap with VSOL / BDCOM / CData / Huawei / ZTE)
 * ========================================================================== */

export function isBdponBrandStrict(brand: string): boolean {
  const b = String(brand || '').trim().toLowerCase().replace(/[^a-z0-9]/g, '');
  return b === 'bdpon' || b.startsWith('bdpon');
}

export function isCorelinkBrandStrict(brand: string): boolean {
  const b = String(brand || '').trim().toLowerCase().replace(/[^a-z0-9]/g, '');
  return b === 'corelink' || b === 'corelinke' || b.includes('corelink');
}

export function isDedicatedLiveBrand(brand: string): boolean {
  return isBdponBrandStrict(brand) || isCorelinkBrandStrict(brand);
}

export function makeOltKey(target: Pick<LiveTarget, 'host' | 'port' | 'brand'>): string {
  return `${String(target.host || '').trim().toLowerCase()}:${Number(target.port) || 80}:${String(target.brand || '').trim().toLowerCase()}`;
}

/* ============================================================================
 * Single Collector Mutex / Polling Queue Per OLT
 * ========================================================================== */

const inFlightPolls = new Map<string, Promise<any>>();

export async function coalesceOltPoll<T>(
  pollKey: string,
  fn: () => Promise<T>,
): Promise<T> {
  const existing = inFlightPolls.get(pollKey);
  if (existing) {
    return existing as Promise<T>;
  }
  const p = (async () => {
    try {
      return await fn();
    } finally {
      inFlightPolls.delete(pollKey);
    }
  })();
  inFlightPolls.set(pollKey, p);
  return p;
}

/* ============================================================================
 * Persistent Ledger State (MAC-Unique Merge, Delta Bandwidth, History, Errors)
 * ========================================================================== */

interface OnuLedgerState {
  uniqueId: string;
  oltKey: string;
  onu: ExtendedOnuItem;
  status: 'Online' | 'Offline';
  firstDetectedMs?: number;
  stateSinceMs: number;
  lastOnlineMs?: number;
  lastOfflineMs?: number;
  lastDisconnectTsMs?: number;
  reconnectedAtMs?: number;
  totalOfflineMs: number;
  disconnectCount: number;
  losEventCount?: number;
  powerFailureCount?: number;
  lastDisconnectReason: string;
  // Previous raw counter anchor for delta Mbps
  prevRxBytes?: number;
  prevTxBytes?: number;
  prevCounterTsMs?: number;
  // Daily/Monthly accumulators based on positive counter deltas
  dailyKey?: string;
  dailyRxBytes: number;
  dailyTxBytes: number;
  monthlyKey?: string;
  monthlyRxBytes: number;
  monthlyTxBytes: number;
  // Bounded histories
  trafficHistory: OnuTrafficPoint[];
  signalHistory: OnuSignalPoint[];
  connectionHistory: OnuConnectionEvent[];
}

interface OltCachedSnapshot {
  oltKey: string;
  host: string;
  port: number;
  brand: string;
  overview: LiveOltOverview;
  tables: { title: string; columns: string[]; rows: string[][] }[];
  updatedAtMs: number;
  lastSuccessMs?: number;
  lastError?: string;
  lastErrorAtMs?: number;
}

interface PersistedLedgerFile {
  version: number;
  olts: Record<string, OltCachedSnapshot>;
  onus: Record<string, OnuLedgerState>;
  errors: OltErrorLogEntry[];
}

const LEDGER_FILE_PATH = join(tmpdir(), 'ah-olt-live-ledger-v1.json');
const MAX_TRAFFIC_POINTS = 360;
const MAX_SIGNAL_POINTS = 360;
const MAX_CONN_EVENTS = 60;
const MAX_ERROR_LOGS = 150;

const oltSnapshotStore = new Map<string, OltCachedSnapshot>();
const onuLedgerStore = new Map<string, OnuLedgerState>();
const oltErrorLogs: OltErrorLogEntry[] = [];
let ledgerLoaded = false;
let saveTimer: ReturnType<typeof setTimeout> | null = null;

function ensureLedgerLoaded(): void {
  if (ledgerLoaded) return;
  ledgerLoaded = true;
  try {
    if (!existsSync(LEDGER_FILE_PATH)) return;
    const raw = readFileSync(LEDGER_FILE_PATH, 'utf8');
    if (!raw.trim()) return;
    const parsed = JSON.parse(raw) as Partial<PersistedLedgerFile>;
    if (parsed.olts && typeof parsed.olts === 'object') {
      for (const [k, v] of Object.entries(parsed.olts)) {
        if (v && typeof v === 'object') oltSnapshotStore.set(k, v);
      }
    }
    if (parsed.onus && typeof parsed.onus === 'object') {
      for (const [k, v] of Object.entries(parsed.onus)) {
        if (v && typeof v === 'object' && v.onu) onuLedgerStore.set(k, v);
      }
    }
    if (Array.isArray(parsed.errors)) {
      oltErrorLogs.push(...parsed.errors.slice(-MAX_ERROR_LOGS));
    }
  } catch {
    // Ignore unreadable or corrupt cache
  }
}

function scheduleLedgerSave(): void {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    try {
      const payload: PersistedLedgerFile = {
        version: 1,
        olts: Object.fromEntries([...oltSnapshotStore.entries()].slice(-50)),
        onus: Object.fromEntries([...onuLedgerStore.entries()].slice(-4000)),
        errors: oltErrorLogs.slice(-MAX_ERROR_LOGS),
      };
      writeFileSync(LEDGER_FILE_PATH, JSON.stringify(payload), 'utf8');
    } catch {
      // Non-fatal in read-only runtimes
    }
  }, 1500);
}

/* ============================================================================
 * Formatting & Measurement Utilities (Zero Guessing)
 * ========================================================================== */

export function isMissingField(v: unknown): boolean {
  if (v === undefined || v === null) return true;
  const s = String(v).trim();
  const low = s.toLowerCase();
  return (
    !s ||
    s === 'N/A' ||
    s === '-' ||
    s === '--' ||
    low === 'unknown' ||
    low === 'null' ||
    low === 'undefined' ||
    low === 'not supported' ||
    low === 'data unavailable' ||
    low === 'unsupported'
  );
}

export function isValidDurationField(v: unknown): boolean {
  if (isMissingField(v)) return false;
  const s = String(v).trim();
  if (/^(?:[0-9a-f]{2}[:.-]){5}[0-9a-f]{2}$/i.test(s) || /^[0-9a-f]{4}\.[0-9a-f]{4}\.[0-9a-f]{4}$/i.test(s)) {
    return false;
  }
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(s)) return false;
  if (/^(?:epon|gpon|pon)\s*\d+\/\d+/i.test(s)) return false;
  return true;
}

export function formatDistanceWithUnits(raw: unknown): {
  label: string;
  meters: number | null;
} {
  if (isMissingField(raw)) {
    return { label: 'Unsupported', meters: null };
  }
  const s = String(raw).trim();
  const m = s.match(/([+-]?\d+(?:\.\d+)?)\s*(km|k|m)?/i);
  if (!m) {
    return { label: 'Unsupported', meters: null };
  }
  const val = parseFloat(m[1]);
  if (!Number.isFinite(val) || val < 0 || val > 200_000) {
    return { label: 'Unsupported', meters: null };
  }
  const unit = (m[2] || 'm').toLowerCase();
  const meters = Math.round(unit.startsWith('k') ? val * 1000 : val);
  if (meters >= 1000) {
    return {
      label: `${(meters / 1000).toFixed(2)} km (${meters} m)`,
      meters,
    };
  }
  return { label: `${meters} m`, meters };
}

export function formatDurationMs(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return 'N/A';
  const sec = Math.floor(ms / 1000);
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  if (d > 0) return `${d}d ${String(h).padStart(2, '0')}h ${String(m).padStart(2, '0')}m`;
  if (h > 0) return `${h}h ${String(m).padStart(2, '0')}m ${String(s).padStart(2, '0')}s`;
  if (m > 0) return `${m}m ${String(s).padStart(2, '0')}s`;
  return `${s}s`;
}

export function formatTimestampReadable(tsMs: number | undefined): string {
  if (!tsMs || !Number.isFinite(tsMs)) return 'N/A';
  const dt = new Date(tsMs);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())} ${pad(dt.getHours())}:${pad(dt.getMinutes())}:${pad(dt.getSeconds())}`;
}

export function parseDbmNumber(raw: unknown): number | null {
  if (isMissingField(raw)) return null;
  if (typeof raw === 'number') {
    return Number.isFinite(raw) && raw > -65 && raw < 25 ? Math.round(raw * 100) / 100 : null;
  }
  const m = String(raw).match(/([+-]?\d+(?:\.\d+)?)/);
  if (!m) return null;
  const n = parseFloat(m[1]);
  if (!Number.isFinite(n) || n <= -65 || n >= 25) return null;
  return Math.round(n * 100) / 100;
}

export function formatDbmString(n: number | null, showPlus = false): string {
  if (n === null || !Number.isFinite(n)) return 'N/A';
  const prefix = showPlus && n > 0 ? '+' : '';
  return `${prefix}${n.toFixed(2)} dBm`;
}

export function parseRateStringToMbps(raw: unknown): number | null {
  if (isMissingField(raw)) return null;
  const s = String(raw).trim();
  const m = s.match(/(\d+(?:\.\d+)?)\s*(gbps|g|mbps|m|kbps|k|bps|b)?/i);
  if (!m) return null;
  const val = parseFloat(m[1]);
  if (!Number.isFinite(val) || val < 0) return null;
  const unit = (m[2] || 'mbps').toLowerCase();
  if (unit.startsWith('g')) return Math.round(val * 1000 * 1000) / 1000;
  if (unit.startsWith('k')) return Math.round((val / 1000) * 1000) / 1000;
  if (unit.startsWith('b')) return Math.round((val / 1_000_000) * 1000) / 1000;
  return Math.round(val * 1000) / 1000;
}

export function formatMbpsLabel(mbps: number | null | undefined): string {
  if (mbps === null || mbps === undefined || !Number.isFinite(mbps) || mbps < 0) return 'N/A';
  if (mbps >= 1) return `${mbps.toFixed(2)} Mbps`;
  const kbps = mbps * 1000;
  if (kbps >= 1) return `${kbps.toFixed(1)} Kbps`;
  return `${Math.round(mbps * 1_000_000)} bps`;
}

export function parseByteCount(raw: unknown): number | null {
  if (isMissingField(raw)) return null;
  if (typeof raw === 'number') {
    return Number.isFinite(raw) && raw >= 0 ? Math.floor(raw) : null;
  }
  const s = String(raw).trim();
  const m = s.match(/(\d+(?:\.\d+)?)\s*(tb|gb|mb|kb|b|bytes?)?/i);
  if (!m) return null;
  const num = parseFloat(m[1]);
  if (!Number.isFinite(num) || num < 0) return null;
  const unit = (m[2] || '').toLowerCase();
  if (unit === 'tb') return Math.floor(num * 1024 ** 4);
  if (unit === 'gb') return Math.floor(num * 1024 ** 3);
  if (unit === 'mb') return Math.floor(num * 1024 ** 2);
  if (unit === 'kb') return Math.floor(num * 1024);
  return Math.floor(num);
}

export interface VendorOpticalThreshold {
  profile: string;
  excellentMin: number;
  goodMin: number;
  normalMin: number;
  weakMin: number;
  losMax: number;
}

export function getVendorOpticalThreshold(brand?: string, mode?: string): VendorOpticalThreshold {
  const b = String(brand || '').trim().toLowerCase().replace(/[^a-z0-9]/g, '');
  const m = String(mode || '').trim().toUpperCase();
  if (m.includes('GPON')) {
    return {
      profile: `${brand || 'OLT'} GPON (Class B+/C+)`,
      excellentMin: -18,
      goodMin: -24,
      normalMin: -26.5,
      weakMin: -28.5,
      losMax: -34,
    };
  }
  if (b.includes('bdcom') || b.includes('bdpon') || b.includes('dbcone') || b.startsWith('dbc')) {
    return {
      profile: `${brand || 'BDCOM'} EPON (PX20+)`,
      excellentMin: -17,
      goodMin: -22,
      normalMin: -25.5,
      weakMin: -27.5,
      losMax: -33,
    };
  }
  if (b.includes('vsol') || b.includes('cdata') || b.includes('corelink')) {
    return {
      profile: `${brand || 'OLT'} EPON`,
      excellentMin: -17.5,
      goodMin: -22.5,
      normalMin: -25.5,
      weakMin: -27.5,
      losMax: -33.5,
    };
  }
  return {
    profile: `${brand || 'Generic'} PON`,
    excellentMin: -18,
    goodMin: -23,
    normalMin: -25.5,
    weakMin: -27.5,
    losMax: -34,
  };
}

export function classifyOpticalSignal(
  rxDbm: number | null,
  status: 'Online' | 'Offline',
  regStatus?: string,
  disconnectReason?: string,
  brand?: string,
  mode?: string,
): {
  signalStatus: SignalLevel;
  opticalQuality: string;
  thresholdProfile: string;
  los: 'Yes' | 'No' | 'Unknown';
  dyingGasp: 'Yes' | 'No' | 'Unknown';
} {
  const th = getVendorOpticalThreshold(brand, mode);
  const combinedText = `${regStatus || ''} ${disconnectReason || ''}`.toLowerCase();
  const hasExplicitLos = /\blos\b|loss\s*of\s*signal|optical\s*los|fiber\s*cut/i.test(combinedText);
  const hasDyingGasp = /dying[_\s-]*gasp|power[_\s-]*(off|fail|down|loss)|pwr[_\s-]*down/i.test(combinedText);
  const dyingGasp: 'Yes' | 'No' | 'Unknown' = hasDyingGasp ? 'Yes' : status === 'Online' ? 'No' : 'Unknown';

  if (status === 'Offline' && hasExplicitLos) {
    return {
      signalStatus: 'LOS',
      opticalQuality: 'LOS (Fiber / Optical Signal Loss)',
      thresholdProfile: th.profile,
      los: 'Yes',
      dyingGasp,
    };
  }
  if (rxDbm === null) {
    const los: 'Yes' | 'No' | 'Unknown' = status === 'Online' ? 'No' : hasExplicitLos ? 'Yes' : 'Unknown';
    return {
      signalStatus: status === 'Offline' && hasExplicitLos ? 'LOS' : 'Unknown',
      opticalQuality: status === 'Offline' && hasExplicitLos ? 'LOS' : 'Data Unavailable',
      thresholdProfile: th.profile,
      los,
      dyingGasp,
    };
  }
  if (rxDbm <= th.losMax) {
    return {
      signalStatus: 'LOS',
      opticalQuality: `LOS (<= ${th.losMax} dBm)`,
      thresholdProfile: th.profile,
      los: 'Yes',
      dyingGasp,
    };
  }
  if (rxDbm >= th.excellentMin) {
    return {
      signalStatus: 'Excellent',
      opticalQuality: `Excellent (>= ${th.excellentMin} dBm)`,
      thresholdProfile: th.profile,
      los: 'No',
      dyingGasp,
    };
  }
  if (rxDbm >= th.goodMin) {
    return {
      signalStatus: 'Good',
      opticalQuality: `Good (>= ${th.goodMin} dBm)`,
      thresholdProfile: th.profile,
      los: 'No',
      dyingGasp,
    };
  }
  if (rxDbm >= th.normalMin) {
    return {
      signalStatus: 'Normal',
      opticalQuality: `Normal (>= ${th.normalMin} dBm)`,
      thresholdProfile: th.profile,
      los: 'No',
      dyingGasp,
    };
  }
  if (rxDbm >= th.weakMin) {
    return {
      signalStatus: 'Weak',
      opticalQuality: `Weak (< ${th.normalMin} dBm)`,
      thresholdProfile: th.profile,
      los: 'No',
      dyingGasp,
    };
  }
  return {
    signalStatus: 'Critical',
    opticalQuality: `Critical (< ${th.weakMin} dBm)`,
    thresholdProfile: th.profile,
    los: status === 'Offline' ? 'Yes' : 'No',
    dyingGasp,
  };
}

function stableOnuIdentity(oltKey: string, onu: ExtendedOnuItem): string {
  const mac = String(onu.macAddress || onu.mac || '').trim().toUpperCase();
  if (mac && mac !== 'N/A' && mac !== '-' && /[0-9A-F]{2}(:[0-9A-F]{2}){5}/.test(mac)) {
    return `${oltKey}|MAC:${mac}`;
  }
  const sn = String(onu.serialNumber || onu.sn || '').trim().toUpperCase();
  if (sn && sn !== 'N/A' && sn !== '-') {
    return `${oltKey}|SN:${sn}`;
  }
  return `${oltKey}|ID:${String(onu.id || onu.k).trim().toUpperCase()}`;
}

/* ============================================================================
 * Error Logging
 * ========================================================================== */

export function recordOltError(
  target: Pick<LiveTarget, 'host' | 'port' | 'brand' | 'protocol'>,
  stage: OltErrorLogEntry['stage'],
  message: string,
): void {
  ensureLedgerLoaded();
  const oltKey = makeOltKey(target);
  const now = Date.now();
  const entry: OltErrorLogEntry = {
    ts: new Date(now).toISOString(),
    tsMs: now,
    oltKey,
    host: target.host,
    port: Number(target.port) || 80,
    brand: target.brand,
    protocol: target.protocol || 'HTTP',
    stage,
    message: String(message || 'Unknown error').slice(0, 400),
  };
  oltErrorLogs.push(entry);
  if (oltErrorLogs.length > MAX_ERROR_LOGS) {
    oltErrorLogs.splice(0, oltErrorLogs.length - MAX_ERROR_LOGS);
  }
  const snap = oltSnapshotStore.get(oltKey);
  if (snap) {
    snap.lastError = entry.message;
    snap.lastErrorAtMs = now;
  }
  scheduleLedgerSave();
}

export function getOltErrorLogs(host?: string, port?: number): OltErrorLogEntry[] {
  ensureLedgerLoaded();
  if (!host) return [...oltErrorLogs].reverse();
  const hLower = host.trim().toLowerCase();
  return oltErrorLogs
    .filter((e) => e.host.toLowerCase() === hLower && (!port || e.port === port))
    .reverse();
}

/* ============================================================================
 * Core Ledger Reconciliation (Dedupe by MAC, Delta Mbps, Transitions, History)
 * ========================================================================== */

export function reconcileLiveOnus(
  target: Pick<LiveTarget, 'host' | 'port' | 'brand'> & { name?: string; mode?: string },
  incomingOnus: ExtendedOnuItem[],
): ExtendedOnuItem[] {
  ensureLedgerLoaded();
  const now = Date.now();
  const nowIso = new Date(now).toISOString();
  const oltKey = makeOltKey(target);
  const todayKey = nowIso.slice(0, 10);
  const monthKey = nowIso.slice(0, 7);

  // Step 1: Merge duplicate rows in incoming poll by MAC (or SN/ID fallback)
  const mergedIncoming = new Map<string, ExtendedOnuItem>();
  for (const raw of incomingOnus) {
    const uid = stableOnuIdentity(oltKey, raw);
    const prev = mergedIncoming.get(uid);
    if (!prev) {
      mergedIncoming.set(uid, { ...raw });
    } else {
      // Combine non-N/A fields from secondary page (e.g., optical page + auth page)
      for (const [field, val] of Object.entries(raw) as [keyof ExtendedOnuItem, any][]) {
        if (field === 'uptime' || field === 'downtime') {
          if (isValidDurationField(val) && !isValidDurationField(prev[field])) {
            (prev as any)[field] = val;
          }
          continue;
        }
        if (!isMissingField(val) && isMissingField(prev[field])) {
          (prev as any)[field] = val;
        }
      }
      if (raw.rxPower != null && prev.rxPower == null) prev.rxPower = raw.rxPower;
      if (raw.txPower != null && prev.txPower == null) prev.txPower = raw.txPower;
      if (raw.oltRxPower != null && prev.oltRxPower == null) prev.oltRxPower = raw.oltRxPower;
      if (raw.rxBytes != null && prev.rxBytes == null) prev.rxBytes = raw.rxBytes;
      if (raw.txBytes != null && prev.txBytes == null) prev.txBytes = raw.txBytes;
      if (raw.status === 'Online') prev.status = 'Online';
    }
  }

  // Step 2: Reconcile each unique ONU with persisted ledger entry
  const resultList: ExtendedOnuItem[] = [];
  for (const [uid, raw] of mergedIncoming.entries()) {
    const status: 'Online' | 'Offline' = raw.status === 'Online' ? 'Online' : 'Offline';
    const mac = !isMissingField(raw.macAddress)
      ? String(raw.macAddress).toUpperCase()
      : !isMissingField(raw.mac)
        ? String(raw.mac).toUpperCase()
        : 'Data Unavailable';
    const sn = !isMissingField(raw.serialNumber)
      ? String(raw.serialNumber)
      : !isMissingField(raw.sn)
        ? String(raw.sn)
        : 'Not Supported';

    const rxNum = raw.rxPower !== undefined && raw.rxPower !== null ? raw.rxPower : parseDbmNumber(raw.rx);
    const txNum = raw.txPower !== undefined && raw.txPower !== null ? raw.txPower : parseDbmNumber(raw.tx);
    const oltRxNum = raw.oltRxPower !== undefined && raw.oltRxPower !== null ? raw.oltRxPower : parseDbmNumber(raw.oltRx);

    const sigInfo = classifyOpticalSignal(
      rxNum,
      status,
      raw.regStatus,
      raw.disconnectReason,
      target.brand,
      target.mode,
    );

    let state = onuLedgerStore.get(uid);
    if (!state) {
      const initReason =
        status === 'Online'
          ? 'Monitoring Activated (Online)'
          : !isMissingField(raw.disconnectReason)
            ? String(raw.disconnectReason)
            : sigInfo.dyingGasp === 'Yes'
              ? 'Dying Gasp / Power Failure'
              : sigInfo.los === 'Yes'
                ? 'LOS'
                : 'Monitoring Activated (Offline)';
      state = {
        uniqueId: uid,
        oltKey,
        onu: raw,
        status,
        firstDetectedMs: status === 'Online' ? now : undefined,
        stateSinceMs: now,
        lastOnlineMs: status === 'Online' ? now : undefined,
        lastOfflineMs: status === 'Offline' ? now : undefined,
        lastDisconnectTsMs: status === 'Offline' ? now : undefined,
        reconnectedAtMs: undefined,
        totalOfflineMs: 0,
        disconnectCount: status === 'Offline' ? 1 : 0,
        losEventCount: status === 'Offline' && sigInfo.los === 'Yes' ? 1 : 0,
        powerFailureCount: status === 'Offline' && sigInfo.dyingGasp === 'Yes' ? 1 : 0,
        lastDisconnectReason:
          status === 'Offline'
            ? initReason
            : 'None',
        dailyKey: todayKey,
        dailyRxBytes: 0,
        dailyTxBytes: 0,
        monthlyKey: monthKey,
        monthlyRxBytes: 0,
        monthlyTxBytes: 0,
        trafficHistory: [],
        signalHistory: [],
        connectionHistory: [
          {
            ts: nowIso,
            tsMs: now,
            from: 'New',
            to: status,
            reason: initReason,
          },
        ],
      };
      onuLedgerStore.set(uid, state);
    } else {
      if (!state.firstDetectedMs && status === 'Online') {
        state.firstDetectedMs = now;
      }
      // Preserve daily/monthly rollovers
      if (state.dailyKey !== todayKey) {
        state.dailyKey = todayKey;
        state.dailyRxBytes = 0;
        state.dailyTxBytes = 0;
      }
      if (state.monthlyKey !== monthKey) {
        state.monthlyKey = monthKey;
        state.monthlyRxBytes = 0;
        state.monthlyTxBytes = 0;
      }

      if (state.status !== status) {
        const segmentDuration = Math.max(0, now - state.stateSinceMs);
        if (state.status === 'Offline' && status === 'Online') {
          state.totalOfflineMs += segmentDuration;
          state.lastOnlineMs = now;
          state.reconnectedAtMs = now;
          if (!state.firstDetectedMs) state.firstDetectedMs = now;
        } else if (state.status === 'Online' && status === 'Offline') {
          state.lastOfflineMs = now;
          state.lastDisconnectTsMs = now;
          state.disconnectCount += 1;
          if (sigInfo.los === 'Yes') state.losEventCount = (state.losEventCount || 0) + 1;
          if (sigInfo.dyingGasp === 'Yes') state.powerFailureCount = (state.powerFailureCount || 0) + 1;
          state.lastDisconnectReason = !isMissingField(raw.disconnectReason)
            ? String(raw.disconnectReason)
            : sigInfo.dyingGasp === 'Yes'
              ? 'Dying Gasp (Power Failure)'
              : sigInfo.los === 'Yes'
                ? 'LOS'
                : 'Disconnected';
        }
        state.connectionHistory.push({
          ts: nowIso,
          tsMs: now,
          from: state.status,
          to: status,
          reason:
            status === 'Online'
              ? 'Reconnected'
              : !isMissingField(raw.disconnectReason)
                ? String(raw.disconnectReason)
                : sigInfo.dyingGasp === 'Yes'
                  ? 'Dying Gasp (Power Failure)'
                  : sigInfo.los === 'Yes'
                    ? 'LOS'
                    : 'Offline',
          durationMs: segmentDuration,
        });
        if (state.connectionHistory.length > MAX_CONN_EVENTS) {
          state.connectionHistory = state.connectionHistory.slice(-MAX_CONN_EVENTS);
        }
        state.status = status;
        state.stateSinceMs = now;
      } else {
        if (status === 'Online') {
          state.lastOnlineMs = now;
          if (!state.firstDetectedMs) state.firstDetectedMs = now;
        } else if (!isMissingField(raw.disconnectReason)) {
          state.lastDisconnectReason = String(raw.disconnectReason);
        }
      }
    }

    // Real Counter-Delta Bandwidth Calculation (NEVER emits random/negative Mbps)
    const rxBytes = raw.rxBytes ?? null;
    const txBytes = raw.txBytes ?? null;
    let downloadMbps: number | null = raw.downloadMbps ?? null;
    let uploadMbps: number | null = raw.uploadMbps ?? null;

    if (status === 'Offline') {
      downloadMbps = 0;
      uploadMbps = 0;
      // Reset byte baseline if counter cleared on offline
      if (rxBytes !== null) state.prevRxBytes = rxBytes;
      if (txBytes !== null) state.prevTxBytes = txBytes;
      if (rxBytes !== null || txBytes !== null) state.prevCounterTsMs = now;
    } else if (rxBytes !== null || txBytes !== null) {
      if (state.prevCounterTsMs && now > state.prevCounterTsMs) {
        const dtSec = (now - state.prevCounterTsMs) / 1000;
        if (dtSec >= 1) {
          if (rxBytes !== null && state.prevRxBytes !== undefined && rxBytes >= state.prevRxBytes) {
            const deltaRx = rxBytes - state.prevRxBytes;
            downloadMbps = Math.round(((deltaRx * 8) / (dtSec * 1_000_000)) * 1000) / 1000;
            state.dailyRxBytes += deltaRx;
            state.monthlyRxBytes += deltaRx;
          } else {
            // First baseline or counter wrapped/reset — do not compute bogus rate
            downloadMbps = parseRateStringToMbps(raw.rxBandwidth);
          }
          if (txBytes !== null && state.prevTxBytes !== undefined && txBytes >= state.prevTxBytes) {
            const deltaTx = txBytes - state.prevTxBytes;
            uploadMbps = Math.round(((deltaTx * 8) / (dtSec * 1_000_000)) * 1000) / 1000;
            state.dailyTxBytes += deltaTx;
            state.monthlyTxBytes += deltaTx;
          } else {
            uploadMbps = parseRateStringToMbps(raw.txBandwidth);
          }
        }
      } else {
        downloadMbps = parseRateStringToMbps(raw.rxBandwidth);
        uploadMbps = parseRateStringToMbps(raw.txBandwidth);
      }
      if (rxBytes !== null) state.prevRxBytes = rxBytes;
      if (txBytes !== null) state.prevTxBytes = txBytes;
      state.prevCounterTsMs = now;
    } else {
      // No byte counter on this poll — use direct rate ONLY if OLT explicitly reported one
      if (downloadMbps === null) downloadMbps = parseRateStringToMbps(raw.rxBandwidth);
      if (uploadMbps === null) uploadMbps = parseRateStringToMbps(raw.txBandwidth);
    }

    const elapsedStr = formatDurationMs(now - state.stateSinceMs);
    const liveUptime =
      status === 'Online'
        ? isValidDurationField(raw.uptime)
          ? String(raw.uptime)
          : isValidDurationField(state.onu.uptime) && state.onu.status === 'Online' && now - state.stateSinceMs < 30000
            ? String(state.onu.uptime)
            : elapsedStr
        : isValidDurationField(raw.uptime)
          ? String(raw.uptime)
          : 'N/A';

    const currentDownMs = status === 'Offline' ? now - state.stateSinceMs : 0;
    const totalDownMs = state.totalOfflineMs + currentDownMs;
    const liveDowntime = isValidDurationField(raw.downtime)
      ? String(raw.downtime)
      : status === 'Offline'
        ? formatDurationMs(now - state.stateSinceMs)
        : totalDownMs > 0
          ? formatDurationMs(totalDownMs)
          : state.lastOfflineMs
            ? formatTimestampReadable(state.lastOfflineMs)
            : 'N/A';

    const rxBwLabel =
      downloadMbps !== null
        ? formatMbpsLabel(downloadMbps)
        : !isMissingField(raw.rxBandwidth)
          ? String(raw.rxBandwidth)
          : 'Not Supported';
    const txBwLabel =
      uploadMbps !== null
        ? formatMbpsLabel(uploadMbps)
        : !isMissingField(raw.txBandwidth)
          ? String(raw.txBandwidth)
          : 'Not Supported';

    const distInfo = !isMissingField(raw.distance)
      ? formatDistanceWithUnits(raw.distance)
      : !isMissingField(state.onu.distance)
        ? formatDistanceWithUnits(state.onu.distance)
        : { label: 'Unsupported', meters: null };

    const onuName =
      !isMissingField(raw.onuName)
        ? String(raw.onuName)
        : !isMissingField(raw.name)
          ? String(raw.name)
          : state.onu.onuName || state.onu.name || raw.id;

    // Append real optical signal & traffic samples before assigning summaries
    const lastTraffic = state.trafficHistory[state.trafficHistory.length - 1];
    if (!lastTraffic || now - lastTraffic.tsMs >= 4000) {
      state.trafficHistory.push({
        ts: nowIso,
        tsMs: now,
        rxMbps: downloadMbps,
        txMbps: uploadMbps,
        rxBytes,
        txBytes,
      });
      if (state.trafficHistory.length > MAX_TRAFFIC_POINTS) {
        state.trafficHistory = state.trafficHistory.slice(-MAX_TRAFFIC_POINTS);
      }
    }

    const lastSig = state.signalHistory[state.signalHistory.length - 1];
    if (!lastSig || now - lastSig.tsMs >= 4000) {
      state.signalHistory.push({
        ts: nowIso,
        tsMs: now,
        rxPower: rxNum,
        txPower: txNum,
        oltRxPower: oltRxNum,
        signalStatus: sigInfo.signalStatus,
      });
      if (state.signalHistory.length > MAX_SIGNAL_POINTS) {
        state.signalHistory = state.signalHistory.slice(-MAX_SIGNAL_POINTS);
      }
    }

    const enriched: ExtendedOnuItem = {
      ...state.onu,
      ...raw,
      k: raw.k || state.onu.k || raw.id,
      id: raw.id || state.onu.id || 'Data Unavailable',
      oltId: oltKey,
      oltName: target.name || target.host,
      oltIp: target.host,
      ponPort: !isMissingField(raw.ponPort) ? raw.ponPort : state.onu.ponPort || 'Data Unavailable',
      ponId: !isMissingField(raw.ponId) ? raw.ponId : raw.ponPort || state.onu.ponPort || 'Data Unavailable',
      onuId: !isMissingField(raw.onuId) ? raw.onuId : state.onu.onuId || raw.id || 'Data Unavailable',
      name: onuName,
      onuName,
      customerName: !isMissingField(raw.customerName)
        ? raw.customerName
        : state.onu.customerName || (!isMissingField(onuName) && onuName !== mac && onuName !== raw.id ? onuName : 'Data Unavailable'),
      mac,
      macAddress: mac,
      sn,
      serialNumber: sn,
      model: !isMissingField(raw.model) ? raw.model : state.onu.model || 'Not Supported',
      vendor: !isMissingField(raw.vendor)
        ? raw.vendor
        : !isMissingField(state.onu.vendor)
          ? state.onu.vendor
          : target.brand && target.brand !== 'Generic'
            ? target.brand
            : 'Not Supported',
      onuType: !isMissingField(raw.onuType)
        ? raw.onuType
        : !isMissingField(state.onu.onuType)
          ? state.onu.onuType
          : target.mode || 'Not Supported',
      firmware: !isMissingField(raw.firmware) ? raw.firmware : state.onu.firmware || 'Not Supported',
      status,
      regStatus: !isMissingField(raw.regStatus)
        ? raw.regStatus
        : status === 'Online'
          ? 'Registered'
          : 'Deregistered',
      distance: distInfo.label,
      distanceMeters: distInfo.meters,
      rx: rxNum !== null ? formatDbmString(rxNum, false) : !isMissingField(raw.rx) ? raw.rx : status === 'Online' && !isMissingField(state.onu.rx) ? state.onu.rx : 'Not Supported',
      tx: txNum !== null ? formatDbmString(txNum, true) : !isMissingField(raw.tx) ? raw.tx : status === 'Online' && !isMissingField(state.onu.tx) ? state.onu.tx : 'Not Supported',
      oltRx: oltRxNum !== null ? formatDbmString(oltRxNum, false) : !isMissingField(raw.oltRx) ? raw.oltRx : status === 'Online' && !isMissingField(state.onu.oltRx) ? state.onu.oltRx : 'Not Supported',
      rxPower: rxNum ?? (status === 'Online' ? (state.onu.rxPower ?? null) : null),
      txPower: txNum ?? (status === 'Online' ? (state.onu.txPower ?? null) : null),
      oltRxPower: oltRxNum ?? (status === 'Online' ? (state.onu.oltRxPower ?? null) : null),
      signalStatus: sigInfo.signalStatus,
      opticalQuality: sigInfo.opticalQuality,
      thresholdProfile: sigInfo.thresholdProfile,
      los: sigInfo.los,
      dyingGasp: sigInfo.dyingGasp,
      uptime: isValidDurationField(liveUptime) ? liveUptime : 'Data Unavailable',
      downtime: isValidDurationField(liveDowntime) ? liveDowntime : 'Data Unavailable',
      firstOnline: formatTimestampReadable(state.firstDetectedMs),
      lastOnline: !isMissingField(raw.lastOnline)
        ? raw.lastOnline
        : formatTimestampReadable(state.lastOnlineMs),
      lastOffline: !isMissingField(raw.lastOffline)
        ? raw.lastOffline
        : formatTimestampReadable(state.lastOfflineMs),
      disconnectTimestamp: formatTimestampReadable(state.lastDisconnectTsMs),
      reconnectionTime: formatTimestampReadable(state.reconnectedAtMs),
      totalOfflineMs: totalDownMs,
      disconnectCount: state.disconnectCount,
      losEventCount: state.losEventCount || 0,
      powerFailureCount: state.powerFailureCount || 0,
      disconnectReason:
        status === 'Online'
          ? !isMissingField(raw.disconnectReason) && raw.disconnectReason !== 'None'
            ? raw.disconnectReason
            : state.lastDisconnectReason !== 'None'
              ? state.lastDisconnectReason
              : 'None'
          : !isMissingField(raw.disconnectReason)
            ? raw.disconnectReason
            : state.lastDisconnectReason || (sigInfo.los === 'Yes' ? 'LOS' : 'Offline'),
      rxBandwidth: rxBwLabel,
      txBandwidth: txBwLabel,
      currentDownloadTraffic: downloadMbps !== null ? formatMbpsLabel(downloadMbps) : rxBwLabel,
      currentUploadTraffic: uploadMbps !== null ? formatMbpsLabel(uploadMbps) : txBwLabel,
      rxBytes,
      txBytes,
      downloadMbps,
      uploadMbps,
      dailyRxBytes: state.dailyRxBytes > 0 ? state.dailyRxBytes : null,
      dailyTxBytes: state.dailyTxBytes > 0 ? state.dailyTxBytes : null,
      monthlyRxBytes: state.monthlyRxBytes > 0 ? state.monthlyRxBytes : null,
      monthlyTxBytes: state.monthlyTxBytes > 0 ? state.monthlyTxBytes : null,
      temperature: !isMissingField(raw.temperature) ? raw.temperature : state.onu.temperature || 'Not Supported',
      voltage: !isMissingField(raw.voltage) ? raw.voltage : state.onu.voltage || 'Not Supported',
      biasCurrent: !isMissingField(raw.biasCurrent) ? raw.biasCurrent : state.onu.biasCurrent || 'Not Supported',
      lastSeen:
        status === 'Online'
          ? formatTimestampReadable(now)
          : !isMissingField(raw.lastSeen)
            ? raw.lastSeen
            : state.lastOnlineMs
              ? formatTimestampReadable(state.lastOnlineMs)
              : 'Data Unavailable',
      updatedAt: nowIso,
      stale: false,
      signalHistorySummary: state.signalHistory.slice(-24),
      connectionHistorySummary: [...state.connectionHistory].reverse().slice(0, 12),
    };

    state.onu = enriched;
    resultList.push(enriched);
  }

  scheduleLedgerSave();
  return resultList;
}

export function buildOverviewSummaryFromOnus(
  onus: ExtendedOnuItem[],
  baseOverview: LiveOltOverview,
): LiveOltOverview {
  const total = onus.length > 0 ? onus.length : baseOverview.onuTotal;
  const online = onus.length > 0 ? onus.filter((o) => o.status === 'Online').length : baseOverview.onuOnline;
  const offline = total !== null && online !== null ? Math.max(0, total - online) : baseOverview.onuOffline;
  const losOnuCount = onus.filter((o) => o.los === 'Yes' || o.signalStatus === 'LOS').length;
  const weakSignalOnuCount = onus.filter(
    (o) => o.signalStatus === 'Weak' || o.signalStatus === 'Critical',
  ).length;

  let hasDl = false;
  let hasUl = false;
  let sumDl = 0;
  let sumUl = 0;
  const ponMap = new Map<
    string,
    { pon: string; total: number; online: number; offline: number; los: number; weak: number; rxMbps: number; txMbps: number; hasBw: boolean }
  >();

  for (const o of onus) {
    if (typeof o.downloadMbps === 'number' && Number.isFinite(o.downloadMbps)) {
      sumDl += o.downloadMbps;
      hasDl = true;
    }
    if (typeof o.uploadMbps === 'number' && Number.isFinite(o.uploadMbps)) {
      sumUl += o.uploadMbps;
      hasUl = true;
    }
    const pon = o.ponPort && o.ponPort !== 'N/A' ? o.ponPort : 'PON1';
    const cur = ponMap.get(pon) || {
      pon,
      total: 0,
      online: 0,
      offline: 0,
      los: 0,
      weak: 0,
      rxMbps: 0,
      txMbps: 0,
      hasBw: false,
    };
    cur.total += 1;
    if (o.status === 'Online') cur.online += 1;
    else cur.offline += 1;
    if (o.los === 'Yes' || o.signalStatus === 'LOS') cur.los += 1;
    if (o.signalStatus === 'Weak' || o.signalStatus === 'Critical') cur.weak += 1;
    if (typeof o.downloadMbps === 'number') {
      cur.rxMbps += o.downloadMbps;
      cur.hasBw = true;
    }
    if (typeof o.uploadMbps === 'number') {
      cur.txMbps += o.uploadMbps;
      cur.hasBw = true;
    }
    ponMap.set(pon, cur);
  }

  return {
    ...baseOverview,
    onuOnline: online,
    onuOffline: offline,
    onuTotal: total,
    losOnuCount,
    weakSignalOnuCount,
    totalDownloadMbps: hasDl ? Math.round(sumDl * 1000) / 1000 : null,
    totalUploadMbps: hasUl ? Math.round(sumUl * 1000) / 1000 : null,
    ponBreakdown: [...ponMap.values()].map((p) => ({
      pon: p.pon,
      total: p.total,
      online: p.online,
      offline: p.offline,
      los: p.los,
      weak: p.weak,
      rxMbps: p.hasBw ? Math.round(p.rxMbps * 1000) / 1000 : null,
      txMbps: p.hasBw ? Math.round(p.txMbps * 1000) / 1000 : null,
    })),
  };
}

export function saveOltSnapshot(
  target: Pick<LiveTarget, 'host' | 'port' | 'brand'>,
  overview: LiveOltOverview,
  tables: { title: string; columns: string[]; rows: string[][] }[],
): void {
  ensureLedgerLoaded();
  const oltKey = makeOltKey(target);
  const now = Date.now();
  oltSnapshotStore.set(oltKey, {
    oltKey,
    host: target.host,
    port: Number(target.port) || 80,
    brand: target.brand,
    overview: { ...overview, stale: false },
    tables,
    updatedAtMs: now,
    lastSuccessMs: now,
  });
  scheduleLedgerSave();
}

export function markOltLedgerStale(
  target: Pick<LiveTarget, 'host' | 'port' | 'brand'>,
  errorMessage: string,
): { overview: LiveOltOverview; onus: ExtendedOnuItem[]; tables: any[] } | null {
  ensureLedgerLoaded();
  const oltKey = makeOltKey(target);
  const snap = oltSnapshotStore.get(oltKey);
  const cachedOnus: ExtendedOnuItem[] = [];
  for (const st of onuLedgerStore.values()) {
    if (st.oltKey === oltKey) {
      cachedOnus.push({ ...st.onu, stale: true });
    }
  }
  if (!snap && cachedOnus.length === 0) return null;
  const staleSince = new Date(snap?.lastSuccessMs || snap?.updatedAtMs || Date.now()).toISOString();
  const overview: LiveOltOverview = snap
    ? {
        ...snap.overview,
        stale: true,
        staleSince,
        lastError: errorMessage,
      }
    : buildOverviewSummaryFromOnus(cachedOnus, {
        cpu: null,
        mem: null,
        uptime: null,
        onuOnline: null,
        onuOffline: null,
        onuTotal: cachedOnus.length,
        stale: true,
        staleSince,
        lastError: errorMessage,
        details: [['Host', `${target.host}:${target.port}`]],
      });
  return {
    overview,
    onus: cachedOnus,
    tables: snap?.tables || [],
  };
}

export function getOnuHistory(params: {
  host: string;
  port?: number;
  brand?: string;
  mac?: string;
  id?: string;
  range?: string;
}): {
  found: boolean;
  onu?: ExtendedOnuItem;
  trafficHistory: OnuTrafficPoint[];
  signalHistory: OnuSignalPoint[];
  connectionHistory: OnuConnectionEvent[];
} {
  ensureLedgerLoaded();
  const hostLow = String(params.host || '').trim().toLowerCase();
  const portNum = Number(params.port) || 0;
  const macNorm = String(params.mac || '').trim().toUpperCase();
  const idNorm = String(params.id || '').trim().toUpperCase();

  const brandLow = String(params.brand || '').trim().toLowerCase();
  let matched: OnuLedgerState | undefined;
  for (const st of onuLedgerStore.values()) {
    const [kHost = '', kPort = '', kBrand = ''] = st.oltKey.split(':');
    if (kHost.toLowerCase() !== hostLow) continue;
    if (portNum && Number(kPort) !== portNum) continue;
    if (brandLow && kBrand.toLowerCase() !== brandLow) continue;
    const stMac = String(st.onu.macAddress || st.onu.mac || '').toUpperCase();
    const stId = String(st.onu.id || '').toUpperCase();
    const stSn = String(st.onu.serialNumber || st.onu.sn || '').toUpperCase();
    if (
      (macNorm && macNorm !== 'N/A' && stMac === macNorm) ||
      (idNorm && (stId === idNorm || st.onu.k === params.id || stSn === idNorm))
    ) {
      matched = st;
      break;
    }
  }

  if (!matched) {
    return {
      found: false,
      trafficHistory: [],
      signalHistory: [],
      connectionHistory: [],
    };
  }

  const now = Date.now();
  const rangeMap: Record<string, number> = {
    '1m': 60_000,
    '5m': 5 * 60_000,
    '15m': 15 * 60_000,
    '1h': 3600_000,
    '24h': 24 * 3600_000,
  };
  const windowMs = rangeMap[String(params.range || '15m').toLowerCase()] || 15 * 60_000;
  const cutoff = now - windowMs;

  const tFilt = matched.trafficHistory.filter((p) => p.tsMs >= cutoff);
  const sFilt = matched.signalHistory.filter((p) => p.tsMs >= cutoff);

  return {
    found: true,
    onu: matched.onu,
    trafficHistory: tFilt.length > 0 ? tFilt : matched.trafficHistory.slice(-30),
    signalHistory: sFilt.length > 0 ? sFilt : matched.signalHistory.slice(-30),
    connectionHistory: [...matched.connectionHistory].reverse(),
  };
}

export function buildExtendedOnuInfoRows(onu: ExtendedOnuItem): [string, string][] {
  const val = (v: unknown, fallback = 'Not Supported'): string =>
    isMissingField(v) ? fallback : String(v);
  const connSummary = Array.isArray(onu.connectionHistorySummary) && onu.connectionHistorySummary.length > 0
    ? onu.connectionHistorySummary
        .slice(0, 3)
        .map((ev) => `${ev.to} (${ev.reason}) @ ${ev.ts.slice(0, 19).replace('T', ' ')}`)
        .join(' | ')
    : 'Monitoring Active (No transitions recorded yet)';
  return [
    ['ONU ID', val(onu.id || onu.onuId, 'Data Unavailable')],
    ['ONU Serial Number', val(onu.serialNumber || onu.sn)],
    ['ONU MAC Address', val(onu.macAddress || onu.mac, 'Data Unavailable')],
    ['ONU Brand / Manufacturer', val(onu.vendor)],
    ['ONU Model', val(onu.model)],
    ['ONU Type', val(onu.onuType)],
    ['OLT Name', val(onu.oltName, 'Data Unavailable')],
    ['OLT IP Address', val(onu.oltIp, 'Data Unavailable')],
    ['PON Port', val(onu.ponPort || onu.ponId, 'Data Unavailable')],
    ['ONU Distance', onu.distance && !isMissingField(onu.distance) ? onu.distance : 'Unsupported'],
    ['RX Optical Power', val(onu.rx)],
    ['TX Optical Power', val(onu.tx)],
    ['OLT RX Power', val(onu.oltRx)],
    ['Laser Signal Status', val(onu.signalStatus, 'Data Unavailable')],
    ['Optical Signal Quality', val(onu.opticalQuality, 'Data Unavailable')],
    ['Threshold Profile', val(onu.thresholdProfile, 'Standard PON')],
    ['RX Bandwidth', val(onu.rxBandwidth)],
    ['TX Bandwidth', val(onu.txBandwidth)],
    ['Current Download Traffic', val(onu.currentDownloadTraffic || onu.rxBandwidth)],
    ['Current Upload Traffic', val(onu.currentUploadTraffic || onu.txBandwidth)],
    ['ONU Online / Offline Status', val(onu.status, 'Data Unavailable')],
    ['Registration Status', val(onu.regStatus, 'Data Unavailable')],
    ['First Online Time', val(onu.firstOnline, 'Data Unavailable')],
    ['Last Online Time', val(onu.lastOnline, 'Data Unavailable')],
    ['Last Offline Time', val(onu.lastOffline, 'Data Unavailable')],
    ['Uptime', val(onu.uptime, 'Data Unavailable')],
    ['Downtime', val(onu.downtime, 'Data Unavailable')],
    ['Disconnect Timestamp', val(onu.disconnectTimestamp, 'Data Unavailable')],
    ['Reconnection Time', val(onu.reconnectionTime, 'Data Unavailable')],
    ['Disconnection Reason', val(onu.disconnectReason, 'None')],
    ['Disconnect Count', onu.disconnectCount !== undefined ? String(onu.disconnectCount) : '0'],
    ['LOS Alarm', val(onu.los, 'Unknown') + (onu.losEventCount ? ` (${onu.losEventCount} events)` : '')],
    ['Dying Gasp Alarm', val(onu.dyingGasp, 'Unknown') + (onu.powerFailureCount ? ` (${onu.powerFailureCount} events)` : '')],
    ['Last Status Update', val(onu.updatedAt || onu.lastSeen, 'Data Unavailable')],
    ['Connection History', connSummary],
    ['Customer Name', val(onu.customerName, 'Data Unavailable')],
    ['Firmware', val(onu.firmware)],
    ['Total RX Bytes', onu.rxBytes != null ? formatBytesReadable(onu.rxBytes) : 'Not Supported'],
    ['Total TX Bytes', onu.txBytes != null ? formatBytesReadable(onu.txBytes) : 'Not Supported'],
    ['ONU Temperature', val(onu.temperature)],
    ['Voltage', val(onu.voltage)],
    ['Bias Current', val(onu.biasCurrent)],
    ['Line Profile', val(onu.lineProfile)],
    ['Service Profile', val(onu.srvProfile)],
    ['VLAN', val(onu.vlan)],
  ];
}

export function formatBytesReadable(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return 'N/A';
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(2)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${Math.floor(bytes)} B`;
}

export function getCachedOltLedgerSummary(host: string, port?: number, brand?: string): {
  overview: LiveOltOverview | null;
  onus: ExtendedOnuItem[];
  tables: any[];
  stale: boolean;
} {
  ensureLedgerLoaded();
  const hLow = String(host || '').trim().toLowerCase();
  const bLow = String(brand || '').trim().toLowerCase();
  let matchedSnap: OltCachedSnapshot | undefined;
  for (const snap of oltSnapshotStore.values()) {
    if (
      snap.host.toLowerCase() === hLow &&
      (!port || snap.port === port) &&
      (!bLow || snap.brand.toLowerCase() === bLow)
    ) {
      matchedSnap = snap;
      break;
    }
  }
  const onus: ExtendedOnuItem[] = [];
  for (const st of onuLedgerStore.values()) {
    const [kHost = '', kPort = '', kBrand = ''] = st.oltKey.split(':');
    if (
      kHost.toLowerCase() === hLow &&
      (!port || Number(kPort) === port) &&
      (!bLow || kBrand.toLowerCase() === bLow)
    ) {
      onus.push(st.onu);
    }
  }
  return {
    overview: matchedSnap?.overview || null,
    onus,
    tables: matchedSnap?.tables || [],
    stale: Boolean(matchedSnap?.overview?.stale),
  };
}

export function getAllCachedLedgerOnus(): {
  olts: { oltKey: string; host: string; port: number; brand: string; sysName?: string; status: string; onuCount: number; updatedAt: string }[];
  onus: ExtendedOnuItem[];
} {
  ensureLedgerLoaded();
  const olts: { oltKey: string; host: string; port: number; brand: string; sysName?: string; status: string; onuCount: number; updatedAt: string }[] = [];
  for (const [oltKey, snap] of oltSnapshotStore.entries()) {
    olts.push({
      oltKey,
      host: snap.host,
      port: snap.port,
      brand: snap.brand,
      sysName: snap.overview?.sysName || snap.host,
      status: snap.overview?.stale ? 'Offline' : 'Online',
      onuCount: snap.overview?.onuTotal ?? 0,
      updatedAt: snap.updatedAtMs ? new Date(snap.updatedAtMs).toISOString() : new Date().toISOString(),
    });
  }
  const onus: ExtendedOnuItem[] = [];
  for (const st of onuLedgerStore.values()) {
    onus.push(st.onu);
  }
  return { olts, onus };
}

