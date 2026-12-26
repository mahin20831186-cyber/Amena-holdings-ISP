import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

export type PortalLoginMethod = 'api' | 'web_portal' | 'session_cookie' | 'csv_export';

export interface CustomBillingConnectorConfig {
  loginUrl?: string;
  customerListUrl?: string;
  method?: 'GET' | 'POST';
  usernameField?: string;
  passwordField?: string;
  customerIdField?: string;
  pppoeUsernameField?: string;
  customerNameField?: string;
  mobileField?: string;
  macAddressField?: string;
  packageField?: string;
  expiryDateField?: string;
  accountStatusField?: string;
  lastPaymentField?: string;
  billAmountField?: string;
  ipAddressField?: string;
  dataPath?: string;
  extraHeadersJson?: string;
}

export interface BillingPortalRecord {
  id: string;
  companyName: string;
  providerId: string;
  providerName: string;
  portalUrl: string;
  loginUrl: string;
  protocol: 'http' | 'https';
  port: number;
  username: string;
  passwordEnc: string;
  apiKeyEnc?: string;
  cookieEnc?: string;
  loginMethod: PortalLoginMethod;
  enabled: boolean;
  autoSyncIntervalMin: number;
  connectionStatus: 'Connected' | 'Disconnected' | 'Error' | 'Unsupported' | 'Untested';
  lastSyncAt?: string;
  lastError?: string;
  customerCount: number;
  customConfig?: CustomBillingConnectorConfig;
  createdAt: string;
  updatedAt: string;
}

export interface BillingCustomerRecord {
  id: string;
  portalId: string;
  portalName: string;
  customerId: string;
  billId: string;
  pppoeUsername: string;
  name: string;
  mobile: string;
  address: string;
  macAddress: string;
  package: string;
  expiryDate: string;
  accountStatus: 'Active' | 'Expired' | 'Suspended' | 'Unknown';
  lastPayment: string;
  billAmount: string;
  ipAddress: string;
  syncedAt: string;
}

export interface ImportedCustomerRecord {
  id: string;
  batchId: string;
  sourceFile: string;
  customerId: string;
  billId: string;
  name: string;
  mobile: string;
  address: string;
  pppoeUsername: string;
  macAddress: string;
  oltMac: string;
  onuMac: string;
  serialNumber: string;
  ponPort: string;
  onuId: string;
  ipAddress: string;
  package: string;
  status: string;
  expiryDate: string;
  importedAt: string;
}

export interface MikrotikRouterRecord {
  id: string;
  name: string;
  location: string;
  ipAddress: string;
  port: number;
  protocol: 'API' | 'API-SSL' | 'REST';
  username: string;
  passwordEnc: string;
  timeoutMs: number;
  routerOsVersion: string;
  detectedVersion?: string;
  identity?: string;
  cpuLoad?: number | null;
  memoryUsedPct?: number | null;
  totalMemoryMb?: number | null;
  uptime?: string;
  connectionStatus: 'Connected' | 'Offline' | 'Error' | 'Untested';
  lastSyncAt?: string;
  lastError?: string;
  activePppoeCount: number;
  totalPppoeSecrets: number;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface MikrotikActiveSessionRecord {
  id: string;
  routerId: string;
  routerName: string;
  pppoeUsername: string;
  service: string;
  callerIdMac: string;
  ipAddress: string;
  uptime: string;
  status: 'Online' | 'Offline';
  profile: string;
  rxBytes: number | null;
  txBytes: number | null;
  downloadMbps: number | null;
  uploadMbps: number | null;
  lastSeenAt: string;
  lastDisconnectAt?: string;
  disconnectCount: number;
  sessionId?: string;
}

export interface MikrotikTrafficPoint {
  ts: string;
  tsMs: number;
  routerId: string;
  pppoeUsername: string;
  downloadMbps: number | null;
  uploadMbps: number | null;
  rxBytes: number | null;
  txBytes: number | null;
}

export interface OltDeviceSummaryRecord {
  oltKey: string;
  host: string;
  port: number;
  brand: string;
  name: string;
  status: string;
  onuCount: number;
  updatedAt: string;
}

export interface OnuSyncRecord {
  oltKey: string;
  oltName: string;
  ponPort: string;
  onuId: string;
  id: string;
  name: string;
  macAddress: string;
  serialNumber: string;
  status: 'Online' | 'Offline';
  rxPower: string;
  txPower: string;
  distance: string;
  uptime: string;
  downtime: string;
  disconnectReason: string;
  downloadMbps: number | null;
  uploadMbps: number | null;
  lastSeen: string;
}

export type MatchConfidence =
  | 'Exact Match'
  | 'Multiple Match'
  | 'Partial Match'
  | 'Unmatched'
  | 'Conflict';

export interface CustomerMacMatchRecord {
  id: string;
  priorityUsed: number;
  confidence: MatchConfidence;
  matchReason: string;
  approvalState: 'Auto' | 'Approved' | 'Rejected' | 'Manual';
  manualOverride?: {
    action: 'approved' | 'rejected' | 'rematched';
    targetCustomerId?: string;
    targetPppoeUsername?: string;
    targetMac?: string;
    targetOnuId?: string;
    updatedBy: string;
    updatedAt: string;
  };
  oltName: string;
  ponPort: string;
  onuId: string;
  onuName: string;
  onuMac: string;
  onuSn: string;
  onuStatus: string;
  onuRx: string;
  pppoeUsername: string;
  pppoeStatus: string;
  pppoeIp: string;
  callerMac: string;
  routerId: string;
  routerName: string;
  customerId: string;
  billId: string;
  customerName: string;
  mobile: string;
  package: string;
  billingStatus: string;
  expiryDate: string;
  chainLabel: string;
  candidatesCount: number;
  updatedAt: string;
}

export interface CustomerUnifiedRecord {
  id: string;
  customerName: string;
  customerId: string;
  billId: string;
  mobile: string;
  address: string;
  package: string;
  billingStatus: 'Active' | 'Expired' | 'Suspended' | 'Unknown';
  expiryDate: string;
  lastPayment: string;
  billAmount: string;
  portalName: string;
  pppoeUsername: string;
  pppoeStatus: 'Online' | 'Offline' | 'Unknown';
  pppoeIp: string;
  pppoeUptime: string;
  downloadMbps: number | null;
  uploadMbps: number | null;
  rxBytes: number | null;
  txBytes: number | null;
  callerMac: string;
  routerId: string;
  routerName: string;
  oltName: string;
  ponPort: string;
  onuId: string;
  onuName: string;
  onuMac: string;
  onuSn: string;
  onuStatus: 'Online' | 'Offline' | 'Unknown';
  onuRx: string;
  onuDistance: string;
  onuUptime: string;
  onuDowntime: string;
  disconnectReason: string;
  matchConfidence: MatchConfidence;
  matchApproval: 'Auto' | 'Approved' | 'Rejected' | 'Manual';
  overallStatus: 'Online' | 'Offline';
  updatedAt: string;
}

export interface SyncHistoryEntry {
  id: string;
  startedAt: string;
  finishedAt?: string;
  trigger: 'manual' | 'auto' | 'portal' | 'mikrotik' | 'import' | 'matcher';
  status: 'Running' | 'Completed' | 'Partial' | 'Failed';
  steps: {
    name: string;
    status: 'Pending' | 'Running' | 'Done' | 'Failed';
    count: number;
    detail?: string;
  }[];
  summary: {
    billingCustomers: number;
    importedCustomers: number;
    mikrotikSessions: number;
    oltOnus: number;
    matchedRecords: number;
    unifiedRecords: number;
  };
  errorMessage?: string;
}

export interface ConnectionLogEntry {
  id: string;
  ts: string;
  category: 'billing' | 'mikrotik' | 'import' | 'matcher' | 'sync' | 'security';
  level: 'info' | 'warn' | 'error';
  sourceName: string;
  message: string;
}

export interface IntegrationDatabase {
  billing_portals: BillingPortalRecord[];
  billing_customers: BillingCustomerRecord[];
  imported_customers: ImportedCustomerRecord[];
  mikrotik_routers: MikrotikRouterRecord[];
  mikrotik_active_sessions: MikrotikActiveSessionRecord[];
  mikrotik_traffic_history: MikrotikTrafficPoint[];
  olt_devices: OltDeviceSummaryRecord[];
  onu_records: OnuSyncRecord[];
  customer_mac_matches: CustomerMacMatchRecord[];
  customer_unified_records: CustomerUnifiedRecord[];
  sync_history: SyncHistoryEntry[];
  connection_logs: ConnectionLogEntry[];
  autoSyncIntervalMin: number;
  lastFullSyncAt?: string;
}

const DEFAULT_DB: IntegrationDatabase = {
  billing_portals: [],
  billing_customers: [],
  imported_customers: [],
  mikrotik_routers: [],
  mikrotik_active_sessions: [],
  mikrotik_traffic_history: [],
  olt_devices: [],
  onu_records: [],
  customer_mac_matches: [],
  customer_unified_records: [],
  sync_history: [],
  connection_logs: [],
  autoSyncIntervalMin: 5,
};

let dbCache: IntegrationDatabase | null = null;
let cachedKey: Buffer | null = null;

function resolveDataDir(): string {
  const localDir = join(process.cwd(), '.data');
  try {
    if (!existsSync(localDir)) mkdirSync(localDir, { recursive: true });
    return localDir;
  } catch {
    const tmp = join(tmpdir(), 'ah-olt-integrations');
    if (!existsSync(tmp)) mkdirSync(tmp, { recursive: true });
    return tmp;
  }
}

function getDbFilePath(): string {
  return join(resolveDataDir(), 'ah-olt-integrations-v1.json');
}

function getEncryptionKey(): Buffer {
  if (cachedKey) return cachedKey;
  const envKey = String(process.env['INTEGRATION_ENCRYPTION_KEY'] || '').trim();
  if (envKey) {
    cachedKey = createHash('sha256').update(envKey, 'utf8').digest();
    return cachedKey;
  }
  const keyFile = join(resolveDataDir(), '.master.key');
  try {
    if (existsSync(keyFile)) {
      const hex = readFileSync(keyFile, 'utf8').trim();
      if (/^[0-9a-f]{64}$/i.test(hex)) {
        cachedKey = Buffer.from(hex, 'hex');
        return cachedKey;
      }
    }
    const generated = randomBytes(32);
    writeFileSync(keyFile, generated.toString('hex'), { mode: 0o600 });
    try {
      chmodSync(keyFile, 0o600);
    } catch {
      // ignore chmod failures on restricted filesystems
    }
    cachedKey = generated;
    return cachedKey;
  } catch {
    cachedKey = createHash('sha256').update(`${process.cwd()}|ah-olt-fallback`, 'utf8').digest();
    return cachedKey;
  }
}

export function encryptSecret(plaintext: string): string {
  const raw = String(plaintext || '');
  if (!raw) return '';
  if (raw.startsWith('enc:v1:')) return raw;
  const key = getEncryptionKey();
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([cipher.update(raw, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `enc:v1:${iv.toString('hex')}:${tag.toString('hex')}:${enc.toString('hex')}`;
}

export function decryptSecret(cipherText: string | undefined): string {
  const val = String(cipherText || '');
  if (!val) return '';
  if (!val.startsWith('enc:v1:')) return val;
  const parts = val.split(':');
  if (parts.length !== 5) return '';
  try {
    const iv = Buffer.from(parts[2], 'hex');
    const tag = Buffer.from(parts[3], 'hex');
    const enc = Buffer.from(parts[4], 'hex');
    const decipher = createDecipheriv('aes-256-gcm', getEncryptionKey(), iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(enc), decipher.final()]).toString('utf8');
  } catch {
    return '';
  }
}

export function redactSensitiveText(msg: string): string {
  return String(msg || '')
    .replace(/(password|passwd|pass|pwd|secret|token|cookie|api[_-]?key|authorization)\s*[:=]\s*[^\s;,&"']+/gi, '$1=[REDACTED]')
    .replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, 'Bearer [REDACTED]')
    .replace(/Basic\s+[A-Za-z0-9+/=]+/gi, 'Basic [REDACTED]');
}

export function loadIntegrationDb(): IntegrationDatabase {
  if (dbCache) return dbCache;
  const fp = getDbFilePath();
  if (existsSync(fp)) {
    try {
      const parsed = JSON.parse(readFileSync(fp, 'utf8'));
      const loaded: IntegrationDatabase = {
        ...DEFAULT_DB,
        ...parsed,
        billing_portals: Array.isArray(parsed?.billing_portals) ? parsed.billing_portals : [],
        billing_customers: Array.isArray(parsed?.billing_customers) ? parsed.billing_customers : [],
        imported_customers: Array.isArray(parsed?.imported_customers) ? parsed.imported_customers : [],
        mikrotik_routers: Array.isArray(parsed?.mikrotik_routers) ? parsed.mikrotik_routers : [],
        mikrotik_active_sessions: Array.isArray(parsed?.mikrotik_active_sessions) ? parsed.mikrotik_active_sessions : [],
        mikrotik_traffic_history: Array.isArray(parsed?.mikrotik_traffic_history) ? parsed.mikrotik_traffic_history : [],
        olt_devices: Array.isArray(parsed?.olt_devices) ? parsed.olt_devices : [],
        onu_records: Array.isArray(parsed?.onu_records) ? parsed.onu_records : [],
        customer_mac_matches: Array.isArray(parsed?.customer_mac_matches) ? parsed.customer_mac_matches : [],
        customer_unified_records: Array.isArray(parsed?.customer_unified_records) ? parsed.customer_unified_records : [],
        sync_history: Array.isArray(parsed?.sync_history) ? parsed.sync_history : [],
        connection_logs: Array.isArray(parsed?.connection_logs) ? parsed.connection_logs : [],
        autoSyncIntervalMin: Number(parsed?.autoSyncIntervalMin) || 5,
      };
      dbCache = loaded;
      return loaded;
    } catch {
      // fall through to fresh db
    }
  }
  const fallback: IntegrationDatabase = { ...DEFAULT_DB };
  dbCache = fallback;
  return fallback;
}

export function saveIntegrationDb(db?: IntegrationDatabase): void {
  const target = db || loadIntegrationDb();
  dbCache = target;
  const fp = getDbFilePath();
  const dir = dirname(fp);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  const tmpFile = `${fp}.tmp-${process.pid}`;
  writeFileSync(tmpFile, JSON.stringify(target, null, 2), { mode: 0o600 });
  renameSync(tmpFile, fp);
}

export function appendConnectionLog(
  category: ConnectionLogEntry['category'],
  level: ConnectionLogEntry['level'],
  sourceName: string,
  message: string,
): ConnectionLogEntry {
  const db = loadIntegrationDb();
  const entry: ConnectionLogEntry = {
    id: `log_${Date.now()}_${randomBytes(3).toString('hex')}`,
    ts: new Date().toISOString(),
    category,
    level,
    sourceName: String(sourceName || 'System').slice(0, 80),
    message: redactSensitiveText(message).slice(0, 500),
  };
  db.connection_logs = [entry, ...db.connection_logs].slice(0, 500);
  saveIntegrationDb(db);
  return entry;
}

export function appendSyncHistory(entry: SyncHistoryEntry): void {
  const db = loadIntegrationDb();
  const idx = db.sync_history.findIndex((s) => s.id === entry.id);
  if (idx >= 0) {
    db.sync_history[idx] = entry;
  } else {
    db.sync_history = [entry, ...db.sync_history].slice(0, 100);
  }
  saveIntegrationDb(db);
}

export function sanitizePortalForApi(p: BillingPortalRecord) {
  return {
    id: p.id,
    companyName: p.companyName,
    providerId: p.providerId,
    providerName: p.providerName,
    portalUrl: p.portalUrl,
    loginUrl: p.loginUrl,
    protocol: p.protocol,
    port: p.port,
    username: p.username,
    hasPassword: Boolean(p.passwordEnc),
    hasApiKey: Boolean(p.apiKeyEnc),
    hasCookie: Boolean(p.cookieEnc),
    loginMethod: p.loginMethod,
    enabled: p.enabled,
    autoSyncIntervalMin: p.autoSyncIntervalMin,
    connectionStatus: p.connectionStatus,
    lastSyncAt: p.lastSyncAt || null,
    lastError: p.lastError ? redactSensitiveText(p.lastError) : '',
    customerCount: p.customerCount || 0,
    customConfig: p.customConfig || undefined,
    createdAt: p.createdAt,
    updatedAt: p.updatedAt,
  };
}

export function sanitizeRouterForApi(r: MikrotikRouterRecord) {
  return {
    id: r.id,
    name: r.name,
    location: r.location,
    ipAddress: r.ipAddress,
    port: r.port,
    protocol: r.protocol,
    username: r.username,
    hasPassword: Boolean(r.passwordEnc),
    timeoutMs: r.timeoutMs,
    routerOsVersion: r.routerOsVersion,
    detectedVersion: r.detectedVersion || '',
    identity: r.identity || '',
    cpuLoad: r.cpuLoad ?? null,
    memoryUsedPct: r.memoryUsedPct ?? null,
    totalMemoryMb: r.totalMemoryMb ?? null,
    uptime: r.uptime || '',
    connectionStatus: r.connectionStatus,
    lastSyncAt: r.lastSyncAt || null,
    lastError: r.lastError ? redactSensitiveText(r.lastError) : '',
    activePppoeCount: r.activePppoeCount || 0,
    totalPppoeSecrets: r.totalPppoeSecrets || 0,
    enabled: r.enabled,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  };
}
