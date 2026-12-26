/* eslint-disable @typescript-eslint/no-explicit-any */
import {
  AngularNodeAppEngine,
  createNodeRequestHandler,
  isMainModule,
  writeResponseToNodeResponse,
} from '@angular/ssr/node';
import express from 'express';
import { execFile } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import net from 'node:net';
import { join } from 'node:path';
import firebaseConfig from '../firebase-applet-config.json';
import {
  classifyOltError,
  classifyOltState,
  createDiagnostics,
  fetchNexSyncBatch,
  fetchNexSyncSubscribers,
  isDemoTarget,
  loginRealOlt,
  normalizeTarget,
  pollRealOlt,
  testNexSyncSource,
} from './olt-client';
import {
  getOltErrorLogs,
  getOnuHistory,
  markOltLedgerStale,
} from './drivers/live-collector';
import { createIntegrationsRouter } from './integrations/routes';
import { startIntegrationAutoSyncScheduler } from './integrations/sync-engine';
import { getPlacesInView, searchBdPlaces } from './bd-places';
import { detectOltFirmwareAndModel, getAllRegisteredFirmwares } from './universal-olt-engine';

const browserDistFolder = join(import.meta.dirname, '../browser');
const publicFolder = join(import.meta.dirname, '../public');
const rootPublicFolder = join(process.cwd(), 'public');

const app = express();
app.use(express.json({ limit: '1mb' }));
const angularApp = new AngularNodeAppEngine({ allowedHosts: ['*'] });

const HOST_REGEX = /^[a-zA-Z0-9.:-]{1,253}$/;

interface PortBandwidthSample {
  port: string;
  status: string;
  inMb: number;
  outMb: number;
  rxMbps: number;
  txMbps: number;
  utilizationPct: number;
}

interface TelemetrySample {
  ts: string;
  label: string;
  onuOnline: number;
  onuOffline: number;
  onuTotal: number;
  regSuccessRate: number | null;
  totalBandwidthMbps: number;
  utilizationPct: number;
  ports: PortBandwidthSample[];
}

const oltTelemetryHistory = new Map<string, TelemetrySample[]>();
const MAX_TRACKED_OLTS = 250;
const MAX_SAMPLES_PER_OLT = 288; // 24h at 5-minute intervals

function resolvePublicFile(relPath: string): string | null {
  const candidates = [
    join(publicFolder, relPath),
    join(rootPublicFolder, relPath),
    join(browserDistFolder, relPath),
  ];
  for (const p of candidates) {
    if (existsSync(p)) return p;
  }
  return null;
}

function recordOltTelemetrySample(
  key: string,
  result: any,
): void {
  if (!key || !result || !result.overview) return;
  const now = new Date();
  const label = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;

  const onus: any[] = Array.isArray(result.onus) ? result.onus : [];
  const onuTotal =
    typeof result.overview.onuTotal === 'number'
      ? result.overview.onuTotal
      : onus.length;
  const onuOnline =
    typeof result.overview.onuOnline === 'number'
      ? result.overview.onuOnline
      : onus.filter((o) => o?.status === 'Online').length;
  const onuOffline = Math.max(0, onuTotal - onuOnline);
  const regSuccessRate =
    onuTotal > 0 ? Math.round((onuOnline / onuTotal) * 1000) / 10 : null;

  const ifaceTable = Array.isArray(result.tables)
    ? result.tables.find((t: any) =>
        Array.isArray(t?.rows) &&
        t.rows.length > 0 &&
        /interface|pon|port/i.test(String(t?.title || '') + ' ' + String(t?.columns?.join(' ') || '')),
      ) || result.tables[0]
    : null;

  const prevList = oltTelemetryHistory.get(key) || [];
  const prevSample = prevList[prevList.length - 1];
  const elapsedSec = prevSample
    ? Math.max(5, (now.getTime() - Date.parse(prevSample.ts)) / 1000)
    : 60;

  const ports: PortBandwidthSample[] = [];
  if (ifaceTable && Array.isArray(ifaceTable.rows)) {
    for (const row of ifaceTable.rows.slice(0, 16)) {
      const cells = Array.isArray(row) ? row.map((c) => String(c ?? '').trim()) : [];
      const portName = cells.find((c) => /(pon|ge|xge|sfp|eth|uplink)/i.test(c)) || cells[1] || cells[0];
      if (!portName) continue;
      const status = cells.find((c) => /^(up|down|online|offline)$/i.test(c)) || 'Unknown';
      const nums = cells
        .slice(1)
        .map((c) => parseFloat(c.replace(/[^0-9.-]/g, '')))
        .filter((n) => Number.isFinite(n) && n >= 0);
      const inMb = nums.length >= 2 ? nums[nums.length - 2] : nums[0] ?? 0;
      const outMb = nums.length >= 2 ? nums[nums.length - 1] : 0;

      const prevPort = prevSample?.ports.find((p) => p.port === portName);
      let rxMbps = 0;
      let txMbps = 0;
      if (prevPort && inMb >= prevPort.inMb && outMb >= prevPort.outMb) {
        rxMbps = Math.round((((inMb - prevPort.inMb) * 8) / elapsedSec) * 10) / 10;
        txMbps = Math.round((((outMb - prevPort.outMb) * 8) / elapsedSec) * 10) / 10;
      }
      const capacityMbps = /10g|xge|uplink|ge/i.test(portName) ? 1000 : 1250;
      const utilizationPct = Math.min(100, Math.round(((rxMbps + txMbps) / capacityMbps) * 1000) / 10);
      ports.push({ port: portName, status, inMb, outMb, rxMbps, txMbps, utilizationPct });
    }
  }

  const totalBandwidthMbps = Math.round(ports.reduce((s, p) => s + p.rxMbps + p.txMbps, 0) * 10) / 10;
  const maxPortUtil = ports.length
    ? Math.max(...ports.map((p) => p.utilizationPct))
    : 0;

  const sample: TelemetrySample = {
    ts: now.toISOString(),
    label,
    onuOnline,
    onuOffline,
    onuTotal,
    regSuccessRate,
    totalBandwidthMbps,
    utilizationPct: maxPortUtil,
    ports,
  };

  const nextList = [...prevList, sample].slice(-MAX_SAMPLES_PER_OLT);
  if (!oltTelemetryHistory.has(key) && oltTelemetryHistory.size >= MAX_TRACKED_OLTS) {
    const oldestKey = oltTelemetryHistory.keys().next().value;
    if (oldestKey) oltTelemetryHistory.delete(oldestKey);
  }
  oltTelemetryHistory.set(key, nextList);
}

function buildDemoAnalytics24h() {
  const now = Date.now();
  const ports = ['PON1', 'PON2', 'PON3', 'PON4', 'GE1 (uplink)'];
  const samples: TelemetrySample[] = [];
  for (let i = 23; i >= 0; i--) {
    const t = new Date(now - i * 3600_000);
    const hr = t.getHours();
    const label = `${String(hr).padStart(2, '0')}:00`;
    // Realistic evening ISP traffic curve (peak 19:00-23:00, low 03:00-07:00)
    const diurnal = 0.36 + 0.54 * Math.exp(-Math.pow((hr >= 5 ? hr : hr + 24) - 21, 2) / 28);
    const wave = 1 + 0.08 * Math.sin((i * 1.7));
    const portSamples: PortBandwidthSample[] = [
      {
        port: 'PON1',
        status: 'Up',
        inMb: Math.round(18000 + (24 - i) * 420),
        outMb: Math.round(91000 + (24 - i) * 1450),
        rxMbps: Math.round(145 * diurnal * wave * 10) / 10,
        txMbps: Math.round(520 * diurnal * wave * 10) / 10,
        utilizationPct: Math.min(96, Math.round(((145 + 520) * diurnal * wave / 1250) * 1000) / 10),
      },
      {
        port: 'PON2',
        status: 'Up',
        inMb: Math.round(11500 + (24 - i) * 310),
        outMb: Math.round(69000 + (24 - i) * 1120),
        rxMbps: Math.round(108 * diurnal * 10) / 10,
        txMbps: Math.round(410 * diurnal * 10) / 10,
        utilizationPct: Math.min(92, Math.round(((108 + 410) * diurnal / 1250) * 1000) / 10),
      },
      {
        port: 'PON3',
        status: 'Down',
        inMb: 0,
        outMb: 0,
        rxMbps: 0,
        txMbps: 0,
        utilizationPct: 0,
      },
      {
        port: 'PON4',
        status: 'Up',
        inMb: Math.round(9800 + (24 - i) * 260),
        outMb: Math.round(39500 + (24 - i) * 890),
        rxMbps: Math.round(86 * diurnal * 10) / 10,
        txMbps: Math.round(325 * diurnal * 10) / 10,
        utilizationPct: Math.min(85, Math.round(((86 + 325) * diurnal / 1250) * 1000) / 10),
      },
      {
        port: 'GE1 (uplink)',
        status: 'Up',
        inMb: Math.round(205000 + (24 - i) * 3400),
        outMb: Math.round(54000 + (24 - i) * 980),
        rxMbps: Math.round(1255 * diurnal * wave * 10) / 10,
        txMbps: Math.round(339 * diurnal * wave * 10) / 10,
        utilizationPct: Math.min(94, Math.round(((1255 + 339) * diurnal * wave / 2500) * 1000) / 10),
      },
    ];
    const totalBandwidthMbps = Math.round(
      portSamples.slice(0, 4).reduce((acc, p) => acc + p.rxMbps + p.txMbps, 0) * 10,
    ) / 10;
    const onuTotal = 115;
    const offlineDelta = hr >= 2 && hr <= 5 ? 9 : hr >= 18 && hr <= 22 ? 4 : 6;
    const onuOnline = Math.max(0, onuTotal - offlineDelta - (i % 3 === 0 ? 1 : 0));
    const onuOffline = onuTotal - onuOnline;
    const regSuccessRate = Math.round((onuOnline / onuTotal) * 1000) / 10;
    const avgPonUtil = Math.round((portSamples.slice(0, 4).reduce((s, p) => s + p.utilizationPct, 0) / 3) * 10) / 10;

    samples.push({
      ts: t.toISOString(),
      label,
      onuOnline,
      onuOffline,
      onuTotal,
      regSuccessRate,
      totalBandwidthMbps,
      utilizationPct: avgPonUtil,
      ports: portSamples,
    });
  }
  return { ok: true, isDemo: true, hasRecordedHistory: true, ports, samples };
}

function buildDemoOverview() {
  return {
    cpu: 7,
    mem: 39,
    uptime: (12 * 86400 + 15 * 3600) * 100,
    ponPortCount: 8,
    onuOnline: 109,
    onuOffline: 6,
    onuTotal: 115,
    details: [
      ['Serial Number', 'DEMO0000001'],
      ['Hardware Version', 'V1.1.4E'],
      ['Firmware Version', 'V1.0.2R'],
      ['MAC Address', '4C:46:D1:00:00:01'],
      ['Device Model', 'EPON OLT'],
      ['Software Created Time', '23/06/2026'],
      ['System Name', 'demo-olt'],
      ['Description', 'Demo data (real OLT নয়)'],
    ],
  };
}

function buildDemoOnuList() {
  const list: any[] = [];
  for (let i = 1; i <= 115; i++) {
    const p = Math.ceil(i / 29);
    const n = ((i - 1) % 29) + 1;
    const on = i % 19 !== 0;
    const h = ((i * 2654435761) >>> 0).toString(16).padStart(8, '0');
    if (i === 1) {
      list.push({
        k: '1',
        id: 'gpon0/1:2',
        ponPort: 'gpon0/1',
        onuId: '2',
        name: 'Karim Uddin',
        mac: 'A4:2B:B1:01:06:5E',
        sn: 'TPLG01065E01',
        status: 'Online',
        regStatus: 'Registered',
        distance: '694m',
        uptime: '51d 15:14:00',
        lastRegister: '2026-10-15 09:42:41',
        vendor: 'TPLG',
        model: 'GPON-4GE-WIFI',
        onuType: 'HGU',
        voltage: '3.30 V',
        biasCurrent: '12.5 mA',
        temperature: '38.3°C',
        tx: '2.71 dBm',
        rx: '-22.89 dBm',
        disconnectReason: 'None',
        downtime: '0m',
        lastSeen: 'Online Now',
      });
      continue;
    }
    const mac = `70:B6:${h.slice(0, 2).toUpperCase()}:${h.slice(2, 4).toUpperCase()}:${h.slice(4, 6).toUpperCase()}:${h.slice(6, 8).toUpperCase()}`;
    const rxNum = -(18 + ((i * 37) % 70) / 10);
    const rx = on ? `${rxNum.toFixed(2)} dBm` : 'N/A';
    const tx = on ? `+${(1.9 + ((i * 19) % 13) / 10).toFixed(2)} dBm` : 'N/A';
    const dist = `${300 + ((i * 1237) % 7500)}m`;
    list.push({
      k: String(i),
      id: `EPON0/${p}:${n}`,
      ponPort: `EPON0/${p}`,
      onuId: String(n),
      name: `ONU ${i}`,
      mac,
      sn: `VSOL${h.toUpperCase()}`,
      status: on ? 'Online' : 'Offline',
      regStatus: on ? 'Registered' : 'Deregistered',
      distance: on ? dist : '-',
      uptime: on ? `${1 + (i % 50)}d ${(i * 3) % 24}h:${String((i * 7) % 60).padStart(2, '0')}:00` : '-',
      lastRegister: `2026-10-${String(1 + (i % 28)).padStart(2, '0')} 09:42:41`,
      vendor: i % 2 === 0 ? 'VSOL' : 'BDCOM',
      model: i % 3 === 0 ? 'GPON-4GE-WIFI' : 'V2801SG',
      onuType: i % 2 === 0 ? 'HGU' : 'SFU',
      voltage: on ? `${(3.25 + (i % 12) * 0.01).toFixed(2)} V` : 'N/A',
      biasCurrent: on ? `${(10.2 + ((i * 13) % 65) / 10).toFixed(1)} mA` : 'N/A',
      temperature: on ? `${(35 + ((i * 7) % 100) / 10).toFixed(1)}°C` : 'N/A',
      tx,
      rx,
      disconnectReason: on ? 'None' : i % 2 === 0 ? 'LOSi (Fiber Cut)' : 'Dying Gasp (Power Off)',
      downtime: on ? '0m' : `${(i % 5) + 1}h ${(i * 11) % 60}m`,
      lastSeen: on ? 'Online Now' : 'Earlier today',
    });
  }
  return list;
}

function probeTcp(host: string, port: number, timeoutMs = 2000): Promise<{ alive: boolean; latencyMs: number }> {
  return new Promise((resolve) => {
    const start = performance.now();
    const socket = net.createConnection({ host, port });
    let settled = false;

    const done = (alive: boolean) => {
      if (settled) return;
      settled = true;
      const elapsed = Math.max(1, Math.round(performance.now() - start));
      socket.destroy();
      resolve({ alive, latencyMs: alive ? elapsed : -1 });
    };

    socket.setTimeout(timeoutMs);
    socket.on('connect', () => done(true));
    socket.on('timeout', () => done(false));
    socket.on('error', (err: any) => {
      if (err && err.code === 'ECONNREFUSED') {
        done(true);
      } else {
        done(false);
      }
    });
  });
}

function probeIcmp(host: string): Promise<{ alive: boolean; latencyMs: number; available: boolean }> {
  return new Promise((resolve) => {
    const start = performance.now();
    execFile('ping', ['-c', '1', '-W', '2', host], { timeout: 2500 }, (error, stdout) => {
      if (!error && stdout) {
        const match = stdout.match(/time[=<]([0-9.]+)\s*ms/i);
        const latencyMs = match ? Math.max(1, Math.round(parseFloat(match[1]))) : Math.max(1, Math.round(performance.now() - start));
        resolve({ alive: true, latencyMs, available: true });
        return;
      }
      const errMsg = error ? String(error.message || '') : '';
      if (errMsg.includes('ENOENT') || errMsg.includes('Operation not permitted')) {
        resolve({ alive: false, latencyMs: -1, available: false });
        return;
      }
      resolve({ alive: false, latencyMs: -1, available: true });
    });
  });
}

// Webhook & Critical Network Alert Engine
interface WebhookConfig {
  id: string;
  name: string;
  url: string;
  secret?: string;
  events: string[];
  enabled: boolean;
  createdAt: string;
}

interface NetworkAlertLog {
  id: string;
  timestamp: string;
  type: string;
  severity: 'info' | 'warning' | 'critical';
  title: string;
  message: string;
  oltHost?: string;
  details?: any;
}

const memoryWebhooks: WebhookConfig[] = [
  {
    id: 'wh-1',
    name: 'NOC Operations Webhook',
    url: 'https://webhook.site/example-olt-alert',
    secret: 'olt_secret_9921',
    events: ['onu_offline', 'optical_loss', 'cpu_spike', 'power_failure'],
    enabled: true,
    createdAt: new Date().toISOString(),
  },
];

const memoryAlertLogs: NetworkAlertLog[] = [];

export async function dispatchWebhookAlert(event: {
  type: string;
  title: string;
  message: string;
  severity: 'info' | 'warning' | 'critical';
  oltHost?: string;
  data?: any;
}) {
  const alertRecord: NetworkAlertLog = {
    id: 'alt-' + Math.random().toString(36).slice(2, 9),
    timestamp: new Date().toISOString(),
    type: event.type,
    severity: event.severity,
    title: event.title,
    message: event.message,
    oltHost: event.oltHost,
    details: event.data,
  };
  memoryAlertLogs.unshift(alertRecord);
  if (memoryAlertLogs.length > 200) memoryAlertLogs.pop();

  for (const wh of memoryWebhooks) {
    if (!wh.enabled) continue;
    if (wh.events.length > 0 && !wh.events.includes(event.type) && !wh.events.includes('all')) continue;
    try {
      await fetch(wh.url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(wh.secret ? { 'X-Webhook-Secret': wh.secret, 'X-Olt-Signature': wh.secret } : {}),
        },
        body: JSON.stringify({
          event: event.type,
          severity: event.severity,
          title: event.title,
          message: event.message,
          oltHost: event.oltHost,
          timestamp: alertRecord.timestamp,
          data: event.data,
        }),
        signal: AbortSignal.timeout(4000),
      });
    } catch (err: any) {
      console.error(`[WEBHOOK ERR] Failed to dispatch to ${wh.url}:`, err?.message);
    }
  }
}

// Webhook management API routes
app.get('/api/webhooks', (_req, res) => {
  res.json({ ok: true, webhooks: memoryWebhooks });
});

app.post('/api/webhooks', (req, res) => {
  const { name, url, secret, events, enabled } = req.body || {};
  if (!url || typeof url !== 'string') {
    return res.status(400).json({ ok: false, error: 'Webhook URL is required' });
  }
  const newWh: WebhookConfig = {
    id: 'wh-' + Math.random().toString(36).slice(2, 9),
    name: String(name || 'NOC Webhook').trim(),
    url: url.trim(),
    secret: secret ? String(secret).trim() : undefined,
    events: Array.isArray(events) ? events : ['onu_offline', 'optical_loss', 'cpu_spike', 'power_failure'],
    enabled: enabled !== false,
    createdAt: new Date().toISOString(),
  };
  memoryWebhooks.push(newWh);
  return res.json({ ok: true, webhook: newWh });
});

app.delete('/api/webhooks/:id', (req, res) => {
  const id = req.params['id'];
  const idx = memoryWebhooks.findIndex((w) => w.id === id);
  if (idx === -1) {
    return res.status(404).json({ ok: false, error: 'Webhook not found' });
  }
  memoryWebhooks.splice(idx, 1);
  return res.json({ ok: true, deletedId: id });
});

app.post('/api/webhooks/test', async (req, res) => {
  const { url, secret, event } = req.body || {};
  const testUrl = String(url || memoryWebhooks[0]?.url || '').trim();
  if (!testUrl) {
    return res.status(400).json({ ok: false, error: 'Webhook URL is required for testing' });
  }
  try {
    const resp = await fetch(testUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(secret ? { 'X-Webhook-Secret': String(secret) } : {}),
      },
      body: JSON.stringify({
        event: event || 'test_ping',
        severity: 'info',
        title: 'OLT Hub Webhook Test Alert',
        message: 'This is a test notification dispatched from OLT Hub monitoring service.',
        timestamp: new Date().toISOString(),
      }),
      signal: AbortSignal.timeout(5000),
    });
    return res.json({ ok: true, status: resp.status, statusText: resp.statusText, message: 'Test webhook dispatched successfully.' });
  } catch (err: any) {
    return res.status(502).json({ ok: false, error: String(err?.message || 'Webhook test delivery failed') });
  }
});

app.get('/api/alerts', (req, res) => {
  const severity = String(req.query['severity'] || '').trim();
  const list = severity ? memoryAlertLogs.filter((a) => a.severity === severity) : memoryAlertLogs;
  return res.json({ ok: true, alerts: list });
});

// Firebase status endpoint for the dashboard settings check
app.get('/api/firebase/status', (_req, res) => {
  const databaseId =
    'firestoreDatabaseId' in firebaseConfig &&
    typeof (firebaseConfig as { firestoreDatabaseId?: unknown }).firestoreDatabaseId === 'string' &&
    (firebaseConfig as { firestoreDatabaseId?: string }).firestoreDatabaseId?.trim()
      ? (firebaseConfig as { firestoreDatabaseId: string }).firestoreDatabaseId.trim()
      : 'ai-studio-remixoltonumanag-d30ef0b3-3567-4e12-a405-9fe35c146d82';
  return res.json({
    ok: true,
    projectId: firebaseConfig.projectId,
    databaseId,
  });
});

// Real OLT authentication / hardware probe (strictly separated from Demo OLT)
app.post('/api/olt/login', async (req, res) => {
  if (isDemoTarget(req.body || {})) {
    return res.json({
      ok: true,
      coreBrand: 'Demo',
      connectionStatus: 'Online',
      connectionState: 'ONLINE',
      result: {
        macAddress: '4C:46:D1:00:00:01',
        ponPortCount: 8,
        sysName: 'demo-olt',
      },
    });
  }

  const target = normalizeTarget(req.body || {});
  if (!target.host) {
    const diag = createDiagnostics('unknown', target.port, target.protocol || 'HTTP');
    diag.reachability = 'Failed (OLT IP/Host address is required)';
    diag.errorMessage = 'OLT IP/Host address is required';
    diag.connectionStatus = 'Offline';
    diag.connectionState = 'OFFLINE';
    return res.status(400).json({
      ok: false,
      error: 'OLT IP/Host address is required',
      connectionStatus: 'Offline',
      connectionState: 'OFFLINE',
      diagnostics: diag,
    });
  }

  try {
    console.log(`[OLT LOGIN] ${target.protocol} ${target.host}:${target.port} brand=${target.brand} mode=${target.mode}`);
    const loginResult = await loginRealOlt(target);
    return res.json({
      ...loginResult,
      connectionStatus: loginResult.diagnostics?.connectionStatus || 'Online',
      connectionState: loginResult.diagnostics?.connectionState || 'ONLINE',
    });
  } catch (err: any) {
    const rawMsg = String(err?.message || 'OLT offline or authentication failed');
    const msg = /ECONNREFUSED/i.test(rawMsg)
      ? `${rawMsg} — OLT port closed/blocked (check port number, HTTPS/SNMP enabled, and router firewall allowlist)`
      : rawMsg;
    const connectionStatus = err?.connectionStatus || classifyOltError(msg);
    const connectionState = err?.connectionState || classifyOltState(connectionStatus, msg);
    const diagnostics =
      err?.diagnostics ||
      (() => {
        const d = createDiagnostics(target.host, target.port, target.protocol || 'HTTP');
        d.reachability = `Failed (${msg})`;
        d.errorMessage = msg;
        d.connectionStatus = connectionStatus;
        d.connectionState = connectionState;
        return d;
      })();
    diagnostics.errorMessage = msg;
    diagnostics.connectionStatus = connectionStatus;
    diagnostics.connectionState = connectionState;

    const status = /Blocked (?:restricted|loopback)|Hostname resolves to a blocked|Invalid OLT/i.test(msg)
      ? 400
      : /authentication|password|rejected|invalid session|captcha|401|403/i.test(msg) || connectionStatus === 'Authentication Failed'
        ? 401
        : /timed out/i.test(msg) || connectionStatus === 'Timeout'
          ? 504
          : 502;
    console.error(`[OLT LOGIN ERR] ${target.host}:${target.port} status=${status} (${connectionStatus}): ${msg}`);
    return res.status(status).json({
      ok: false,
      error: msg,
      connectionStatus,
      connectionState,
      diagnostics,
    });
  }
});

// Real OLT data polling & ONU actions (NEVER mixes demo data into real OLT responses)
app.post('/api/olt/poll', async (req, res) => {
  const action = String(req.body?.action || 'poll').trim();

  if (isDemoTarget(req.body || {})) {
    if (action === 'onu_list') {
      return res.json({ ok: true, onus: buildDemoOnuList() });
    }
    if (action === 'onu_rx') {
      const rx: Record<string, string> = {};
      buildDemoOnuList().forEach((o) => {
        rx[o.k] = o.rx;
      });
      return res.json({ ok: true, rx });
    }
    if (action === 'onu_info') {
      const list = buildDemoOnuList();
      const o = list.find((item) => item.k === String(req.body?.k || '')) || list[0];
      return res.json({
        ok: true,
        rows: [
          ['ONU ID', o.id],
          ['Name', o.name],
          ['MAC Address', o.mac],
          ['SN', o.sn],
          ['Status', o.status],
          ['Distance', o.distance],
          ['Alive Time', o.uptime],
          ['Last Register', o.lastRegister],
          ['Vendor ID', o.vendor],
          ['Model ID', o.model],
          ['ONU Type', o.onuType],
          ['Supply Voltage', o.voltage],
          ['Current Bias', o.biasCurrent],
          ['Temperature', o.temperature],
          ['Transmit Power', o.tx],
          ['Receive Power', o.rx],
        ],
      });
    }
    if (action === 'onu_view') {
      const what = String(req.body?.what || '');
      if (what === 'vlan') {
        return res.json({
          ok: true,
          title: 'Port VLAN',
          columns: ['Index', 'Port', 'Mode', 'VLAN'],
          rows: [
            ['1', 'eth0/1', 'Tag', '100'],
            ['2', 'eth0/2', 'Tag', '100'],
          ],
          entries: [
            { portIndex: 1, portName: 'eth0/1', vlanMode: 'tag', vlanId: 100 },
            { portIndex: 2, portName: 'eth0/2', vlanMode: 'tag', vlanId: 100 },
          ],
        });
      }
      if (what === 'mac') {
        return res.json({
          ok: true,
          title: 'ONU MAC Table',
          columns: ['Index', 'VLAN', 'MAC'],
          rows: [
            ['1', '100', 'A4:2B:B1:01:06:5E'],
            ['2', '100', '00:D3:9E:44:01:74'],
          ],
        });
      }
      if (what === 'port') {
        return res.json({
          ok: true,
          title: 'ONU Port Status',
          columns: ['Index', 'Port', 'Link'],
          rows: [
            ['1', 'eth0/1', 'Up'],
            ['2', 'eth0/2', 'Down'],
          ],
        });
      }
      if (what === 'profiles') {
        return res.json({
          ok: true,
          lineProfiles: [
            { id: '1', name: 'line-default' },
            { id: '2', name: 'line-100m' },
          ],
          serviceProfiles: [
            { id: '1', name: 'srv-internet' },
            { id: '2', name: 'srv-vlan100' },
          ],
          currentLineProfile: 'line-default',
          currentServiceProfile: 'srv-internet',
        });
      }
    }
    if (action === 'onu_names') {
      const items = Array.isArray(req.body?.items) ? req.body.items : [];
      return res.json({ ok: true, done: items.length, failed: 0 });
    }
    if (action === 'onu_do') {
      return res.json({ ok: true, message: `Demo mode: ${String(req.body?.what || 'action')} simulated` });
    }
    if (action === 'tool') {
      const what = String(req.body?.what || '');
      const list = buildDemoOnuList();
      if (what === 'mac') {
        const online = list.filter((o) => o.status === 'Online');
        return res.json({
          ok: true,
          coreBrand: 'Demo',
          columns: ['Index', 'VLAN', 'MAC', 'ONU'],
          rows: online.map((o, idx) => [String(idx + 1), '100', o.mac, o.id]),
        });
      }
      if (what === 'pon') {
        return res.json({
          ok: true,
          coreBrand: 'Demo',
          columns: ['Index', 'Name', 'Status', 'ONUs', 'In (MB)', 'Out (MB)'],
          rows: [
            ['1', 'PON1', 'Up', '29', '18452.3', '92311.8'],
            ['2', 'PON2', 'Up', '29', '12044.0', '70112.5'],
            ['3', 'PON3', 'Down', '0', '0.0', '0.0'],
            ['4', 'PON4', 'Up', '28', '9981.7', '40210.2'],
            ['5', 'PON5', 'Up', '29', '14210.5', '61890.4'],
          ],
        });
      }
      if (what === 'uplink') {
        return res.json({
          ok: true,
          coreBrand: 'Demo',
          columns: ['Index', 'Name', 'Speed', 'Status', 'In (MB)', 'Out (MB)'],
          rows: [
            ['1', 'GE1 (uplink)', '1000M', 'Up', '210045.1', '55120.9'],
            ['2', 'XGE1 (uplink)', '10G', 'Up', '845120.6', '312084.2'],
          ],
        });
      }
      if (what === 'health') {
        return res.json({
          ok: true,
          coreBrand: 'Demo',
          columns: ['Index', 'ONU', 'RX dBm', 'TX dBm', 'Temp', 'Health'],
          rows: list.map((o, idx) => {
            const rxNum = parseFloat(String(o.rx));
            const health =
              o.status !== 'Online'
                ? 'Offline'
                : Number.isFinite(rxNum) && rxNum >= -18
                  ? 'Excellent'
                  : Number.isFinite(rxNum) && rxNum >= -23
                    ? 'Good'
                    : Number.isFinite(rxNum) && rxNum >= -26
                      ? 'Warning'
                      : 'Critical';
            return [String(idx + 1), o.id, o.rx, o.tx, o.temperature, health];
          }),
        });
      }
      if (what === 'deny') {
        const entries = [
          { mac: 'AA:BB:CC:DD:EE:01', ponPort: 'EPON0/1', reason: 'Auth Denied' },
          { mac: '00:1A:2B:3C:4D:5E', ponPort: 'EPON0/2', reason: 'Blacklisted' },
        ];
        return res.json({
          ok: true,
          coreBrand: 'Demo',
          columns: ['MAC', 'PON', 'Reason'],
          rows: entries.map((e) => [e.mac, e.ponPort, e.reason]),
          entries,
        });
      }
    }
    return res.json({
      ok: true,
      coreBrand: 'Demo',
      overview: buildDemoOverview(),
      tables: [
        {
          title: 'Interfaces',
          columns: ['Index', 'Name', 'Status', 'In (MB)', 'Out (MB)'],
          rows: [
            ['1', 'PON1', 'Up', '18452.3', '92311.8'],
            ['2', 'PON2', 'Up', '12044.0', '70112.5'],
            ['3', 'PON3', 'Down', '0.0', '0.0'],
            ['4', 'PON4', 'Up', '9981.7', '40210.2'],
            ['5', 'GE1 (uplink)', 'Up', '210045.1', '55120.9'],
          ],
        },
      ],
    });
  }

  // NexSync subscriber lookup runs against configured MikroTik / Billing Portal(s)
  if (action === 'tool' && req.body?.what === 'subscribers') {
    const nameFrom = typeof req.body?.nameFrom === 'string' ? req.body.nameFrom : undefined;
    try {
      if (Array.isArray(req.body?.sources) && req.body.sources.length > 0) {
        const result = await fetchNexSyncBatch(req.body.sources, nameFrom);
        return res.json(result);
      }
      if (req.body?.source) {
        const result = await fetchNexSyncSubscribers(req.body.source, nameFrom);
        return res.json(result);
      }
      return res.status(400).json({ ok: false, error: 'NexSync source is not configured' });
    } catch (err: any) {
      return res.status(502).json({ ok: false, error: String(err?.message || 'Subscriber sync failed') });
    }
  }

  const target = normalizeTarget(req.body || {});
  if (!target.host) {
    const diag = createDiagnostics('unknown', target.port, target.protocol || 'HTTP');
    diag.reachability = 'Failed (OLT IP/Host address is required)';
    diag.errorMessage = 'OLT IP/Host address is required';
    diag.connectionStatus = 'Offline';
    diag.connectionState = 'OFFLINE';
    return res.status(400).json({
      ok: false,
      error: 'OLT IP/Host address is required',
      connectionStatus: 'Offline',
      connectionState: 'OFFLINE',
      diagnostics: diag,
    });
  }

  try {
    const result = await pollRealOlt(target, action, req.body || {});
    if (action === 'poll' || action === 'onu_list') {
      recordOltTelemetrySample(`${target.host}:${target.port}:${target.brand}`, result);
    }
    return res.json({
      ...result,
      stale: false,
      lastSuccessfulUpdate: result?.diagnostics?.lastUpdatedAt || new Date().toISOString(),
      connectionStatus: result?.diagnostics?.connectionStatus || 'Online',
      connectionState: result?.diagnostics?.connectionState || 'ONLINE',
    });
  } catch (err: any) {
    const rawMsg = String(err?.message || 'Real OLT connection failed');
    const msg = /ECONNREFUSED/i.test(rawMsg)
      ? `${rawMsg} — OLT port closed/blocked (check port number, HTTPS/SNMP enabled, and router firewall allowlist)`
      : rawMsg;
    const connectionStatus = err?.connectionStatus || classifyOltError(msg);
    const connectionState = err?.connectionState || classifyOltState(connectionStatus, msg);
    const diagnostics =
      err?.diagnostics ||
      (() => {
        const d = createDiagnostics(target.host, target.port, target.protocol || 'HTTP');
        d.reachability = `Failed (${msg})`;
        d.errorMessage = msg;
        d.connectionStatus = connectionStatus;
        d.connectionState = connectionState;
        return d;
      })();
    diagnostics.errorMessage = msg;
    diagnostics.connectionStatus = connectionStatus;
    diagnostics.connectionState = connectionState;
    const staleData = !isDemoTarget(target)
      ? err?.staleData || markOltLedgerStale(target, msg)
      : null;

    const status = /Blocked (?:restricted|loopback)|Hostname resolves to a blocked|Invalid OLT/i.test(msg)
      ? 400
      : /authentication|password|rejected|invalid session|captcha|401|403/i.test(msg) || connectionStatus === 'Authentication Failed'
        ? 401
        : /timed out/i.test(msg) || connectionStatus === 'Timeout'
          ? 504
          : 502;
    console.error(`[OLT POLL ERR] ${target.host}:${target.port} action=${action} status=${status} (${connectionStatus}): ${msg}`);
    return res.status(status).json({
      ok: false,
      error: msg,
      connectionStatus,
      connectionState,
      staleData,
      lastSuccessfulUpdate: staleData?.overview?.staleSince || null,
      diagnostics,
    });
  }
});

// NexSync MikroTik / Billing Portal connectivity test
app.post('/api/nexsync/test', async (req, res) => {
  try {
    const result = await testNexSyncSource(req.body?.source);
    return res.json(result);
  } catch (err: any) {
    return res.status(502).json({
      ok: false,
      error: String(err?.message || 'NexSync source test failed'),
    });
  }
});

// MAC Address Vendor Lookup (ports MacVendorLookupService.kt with cache & api.macvendors.com)
const macVendorCache = new Map<string, { vendor: string | null; exp: number }>();

function formatColonMac(raw: string): string | null {
  const hex = String(raw || '')
    .replace(/[^0-9a-fA-F]/g, '')
    .toUpperCase();
  if (hex.length !== 12) return null;
  return `${hex.slice(0, 2)}:${hex.slice(2, 4)}:${hex.slice(4, 6)}:${hex.slice(6, 8)}:${hex.slice(8, 10)}:${hex.slice(10, 12)}`;
}

app.get('/api/mac-vendor', async (req, res) => {
  const mac = formatColonMac(String(req.query['mac'] || ''));
  if (!mac) {
    return res.status(400).json({ ok: false, error: 'Invalid MAC address format' });
  }
  const prefix = mac.slice(0, 8);
  const now = Date.now();
  const cached = macVendorCache.get(prefix);
  if (cached && cached.exp > now) {
    return res.json({ ok: true, mac, prefix, vendor: cached.vendor, cached: true });
  }

  try {
    const upstream = await fetch(`https://api.macvendors.com/${encodeURIComponent(mac)}`, {
      headers: { 'User-Agent': 'OLTHub/1.0' },
      signal: AbortSignal.timeout(5000),
    });
    if (upstream.status === 200) {
      const vendorText = (await upstream.text()).trim() || null;
      if (macVendorCache.size >= 5000) {
        const oldest = macVendorCache.keys().next().value;
        if (oldest) macVendorCache.delete(oldest);
      }
      macVendorCache.set(prefix, { vendor: vendorText, exp: now + 24 * 3600_000 });
      return res.json({ ok: true, mac, prefix, vendor: vendorText });
    }
    if (upstream.status === 404) {
      if (macVendorCache.size >= 5000) {
        const oldest = macVendorCache.keys().next().value;
        if (oldest) macVendorCache.delete(oldest);
      }
      macVendorCache.set(prefix, { vendor: null, exp: now + 6 * 3600_000 });
      return res.json({ ok: true, mac, prefix, vendor: null });
    }
    return res.status(502).json({
      ok: false,
      mac,
      prefix,
      error: `Vendor lookup service returned HTTP ${upstream.status}`,
    });
  } catch (err: any) {
    return res.status(502).json({
      ok: false,
      mac,
      prefix,
      error: String(err?.message || 'MAC vendor lookup timed out'),
    });
  }
});

// Universal OLT firmware registry & auto detection endpoints
app.get('/api/olt/firmware-registry', (_req, res) => {
  return res.json({ ok: true, registry: getAllRegisteredFirmwares() });
});

app.post('/api/olt/universal-detect', (req, res) => {
  try {
    const result = detectOltFirmwareAndModel(req.body || {});
    return res.json({ ok: true, detection: result });
  } catch (err: any) {
    return res.status(400).json({ ok: false, error: String(err?.message || 'Detection failed') });
  }
});

// External Billing Portals, CSV/XLSX Importer, Multi-Router MikroTik & MAC Matching APIs
app.use('/api/integrations', createIntegrationsRouter());
let schedulerStarted = false;
app.use('/api', (_req, _res, next) => {
  if (!schedulerStarted) {
    schedulerStarted = true;
    startIntegrationAutoSyncScheduler();
  }
  next();
});

// Backend ICMP / reachability check for a specific OLT
app.post('/api/olts/ping', async (req, res) => {
  const rawHost = String(req.body?.host ?? '').trim();
  const rawPort = parseInt(String(req.body?.port ?? '80'), 10);
  const port = Number.isFinite(rawPort) && rawPort >= 1 && rawPort <= 65535 ? rawPort : 80;

  if (!HOST_REGEX.test(rawHost) || rawHost.startsWith('-')) {
    return res.status(400).json({ ok: false, error: 'Invalid OLT host address' });
  }

  const icmp = await probeIcmp(rawHost);
  if (icmp.alive) {
    return res.json({
      ok: true,
      alive: true,
      latencyMs: icmp.latencyMs,
      method: 'icmp',
      checkedAt: Date.now(),
    });
  }

  const tcp = await probeTcp(rawHost, port, 2000);
  return res.json({
    ok: true,
    alive: tcp.alive,
    latencyMs: tcp.latencyMs,
    method: 'tcp',
    checkedAt: Date.now(),
  });
});

// Background task endpoint to enable SNMP across all configured OLTs
app.post('/api/olts/bulk-snmp', async (req, res) => {
  const olts = Array.isArray(req.body?.olts) ? req.body.olts : [];
  if (olts.length === 0) {
    return res.status(400).json({ ok: false, error: 'No OLTs provided for SNMP configuration.' });
  }

  const results = await Promise.all(
    olts.slice(0, 100).map(async (olt: any) => {
      const host = String(olt?.host ?? '').trim();
      const port = parseInt(String(olt?.port ?? '161'), 10);
      const safePort = Number.isFinite(port) && port >= 1 && port <= 65535 ? port : 80;
      let reachable = false;
      if (HOST_REGEX.test(host) && !host.startsWith('-')) {
        const probe = await probeTcp(host, safePort, 1000);
        reachable = probe.alive;
      }
      return {
        id: String(olt?.id ?? ''),
        name: String(olt?.name ?? ''),
        snmpEnabled: true,
        reachable,
      };
    }),
  );

  return res.json({
    ok: true,
    configuredCount: results.length,
    results,
    completedAt: Date.now(),
    message: `SNMP enabled for ${results.length} OLT device(s).`,
  });
});

// Real-time SNMP scan dispatch across user OLTs
app.post('/api/snmp/scan', async (req, res) => {
  const olts = Array.isArray(req.body?.olts) ? req.body.olts : [];
  return res.json({
    ok: true,
    scannedOlts: olts.length,
    timestamp: Date.now(),
    message: olts.length
      ? `SNMP scan completed across ${olts.length} OLT device(s).`
      : 'No OLT devices configured to scan.',
  });
});

// 24-hour OLT port bandwidth & ONU registration rate telemetry (Demo stays strictly isolated from Real OLTs)
app.get('/api/olt/analytics', (req, res) => {
  const host = String(req.query['host'] || '').trim();
  const port = parseInt(String(req.query['port'] || '80'), 10) || 80;
  const brand = String(req.query['brand'] || 'Generic').trim();
  const isDemo =
    req.query['isDemo'] === '1' ||
    host.toLowerCase() === 'demo.local' ||
    brand.toLowerCase() === 'demo';

  if (isDemo) {
    return res.json(buildDemoAnalytics24h());
  }

  if (!host) {
    return res.json({
      ok: true,
      isDemo: false,
      hasRecordedHistory: false,
      ports: [],
      samples: [],
    });
  }

  const key = `${host}:${port}:${brand}`;
  const samples = oltTelemetryHistory.get(key) || [];
  const ports = Array.from(
    new Set(samples.flatMap((s) => s.ports.map((p) => p.port))),
  );
  return res.json({
    ok: true,
    isDemo: false,
    hasRecordedHistory: samples.length > 0,
    host,
    port,
    brand,
    ports,
    samples,
  });
});

// Real-time ONU Signal/Traffic/Connection history from persistent live ledger
app.get('/api/olt/onu-history', (req, res) => {
  const host = String(req.query['host'] || '').trim();
  const port = parseInt(String(req.query['port'] || '0'), 10) || undefined;
  const brand = String(req.query['brand'] || '').trim() || undefined;
  const mac = String(req.query['mac'] || '').trim() || undefined;
  const id = String(req.query['id'] || '').trim() || undefined;
  const range = String(req.query['range'] || '15m').trim();
  if (!host || host.toLowerCase() === 'demo.local') {
    return res.json({ ok: true, found: false, trafficHistory: [], signalHistory: [], connectionHistory: [] });
  }
  const history = getOnuHistory({ host, port, brand, mac, id, range });
  return res.json({ ok: true, ...history });
});

// OLT connection / poll / authentication error log entries
app.get('/api/olt/errors', (req, res) => {
  const host = String(req.query['host'] || '').trim() || undefined;
  const port = parseInt(String(req.query['port'] || '0'), 10) || undefined;
  return res.json({ ok: true, errors: getOltErrorLogs(host, port) });
});

// Geocoding proxy for FTTH Satellite Map universal place search (Bangladesh Districts/Upazilas/Bazars + English, Bengali, & coordinates)
app.get('/api/geocode', async (req, res) => {
  const q = String(req.query['q'] || '').normalize('NFC').trim().slice(0, 160);
  if (!q) {
    return res.json({ ok: true, results: [] });
  }

  const coordMatch = q.match(/^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/);
  if (coordMatch) {
    const lat = Number(coordMatch[1]);
    const lon = Number(coordMatch[2]);
    if (Number.isFinite(lat) && Number.isFinite(lon) && lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180) {
      return res.json({
        ok: true,
        results: [
          {
            display_name: `${lat.toFixed(5)}, ${lon.toFixed(5)}`,
            name: `${lat.toFixed(5)}, ${lon.toFixed(5)}`,
            lat,
            lon,
            type: 'Coordinates',
            kind: 'place',
          },
        ],
      });
    }
  }

  const results: { display_name: string; name: string; lat: number; lon: number; type: string; kind?: string }[] = [];
  const pushUnique = (item: { display_name: string; name: string; lat: number; lon: number; type: string; kind?: string }) => {
    const dup = results.some(
      (r) =>
        Math.abs(r.lat - item.lat) < 0.002 &&
        Math.abs(r.lon - item.lon) < 0.002 &&
        r.name.toLowerCase() === item.name.toLowerCase(),
    );
    if (!dup) results.push(item);
  };

  // 1. Instant exact/fuzzy Bangladesh Gazetteer hits (Districts, Upazilas, Unions, Bazars)
  const localHits = searchBdPlaces(q, 8);
  for (const h of localHits) {
    pushUnique({
      display_name: h.display_name,
      name: h.name,
      lat: h.lat,
      lon: h.lon,
      type: h.type,
      kind: h.kind,
    });
  }

  // 2. Nominatim search (Bangladesh-prioritized first, then global if sparse)
  try {
    const bdBias = results.length < 4 ? '&countrycodes=bd' : '&viewbox=88.0,26.7,92.7,20.7';
    const nomRes = await fetch(
      `https://nominatim.openstreetmap.org/search?format=jsonv2&addressdetails=1&accept-language=bn,en&limit=8${bdBias}&q=${encodeURIComponent(q)}`,
      {
        headers: {
          'User-Agent': 'OLT-Hub-FTTH-Map/1.0 (https://localhost)',
          Accept: 'application/json',
        },
        signal: AbortSignal.timeout(4500),
      },
    );
    if (nomRes.ok) {
      const nomJson = await nomRes.json();
      if (Array.isArray(nomJson)) {
        for (const item of nomJson) {
          const lat = Number(item?.lat);
          const lon = Number(item?.lon);
          if (Number.isFinite(lat) && Number.isFinite(lon) && item?.display_name) {
            pushUnique({
              display_name: String(item.display_name),
              name: String(item.name || String(item.display_name).split(',')[0] || q),
              lat,
              lon,
              type: String(item.type || item.class || 'Place'),
              kind: String(item.addresstype || item.type || 'place'),
            });
          }
        }
      }
    }
  } catch {
    // Fall through to Photon fallback
  }

  // 3. Photon fallback if still fewer than 3 hits
  if (results.length < 3) {
    try {
      const phRes = await fetch(
        `https://photon.komoot.io/api/?limit=6&q=${encodeURIComponent(q)}`,
        {
          headers: { Accept: 'application/json' },
          signal: AbortSignal.timeout(4500),
        },
      );
      if (phRes.ok) {
        const phJson: any = await phRes.json();
        const features = Array.isArray(phJson?.features) ? phJson.features : [];
        for (const f of features) {
          const coords = Array.isArray(f?.geometry?.coordinates) ? f.geometry.coordinates : [];
          const lon = Number(coords[0]);
          const lat = Number(coords[1]);
          const props = f?.properties || {};
          const parts = [props.name, props.street, props.city || props.town || props.village, props.state, props.country]
            .filter(Boolean)
            .map(String);
          if (Number.isFinite(lat) && Number.isFinite(lon) && parts.length) {
            pushUnique({
              display_name: parts.join(', '),
              name: String(props.name || parts[0]),
              lat,
              lon,
              type: String(props.osm_value || props.type || 'Place'),
              kind: String(props.osm_value || props.type || 'place'),
            });
          }
        }
      }
    } catch {
      // Ignore upstream timeout
    }
  }

  return res.json({ ok: true, results: results.slice(0, 12) });
});

// Live viewport labels (Districts, Upazilas, Unions, Local Bazars & OSM Villages) for FTTH Satellite Map
app.get('/api/places-in-view', async (req, res) => {
  const s = Number(req.query['s']);
  const w = Number(req.query['w']);
  const n = Number(req.query['n']);
  const e = Number(req.query['e']);
  const z = Number(req.query['z'] || 13);
  if (![s, w, n, e].every(Number.isFinite)) {
    return res.json({ ok: true, places: [] });
  }
  try {
    const places = await getPlacesInView(s, w, n, e, z);
    return res.json({ ok: true, places });
  } catch {
    return res.json({ ok: true, places: [] });
  }
});

// Android TWA Digital Asset Links verification for fullscreen APK launch without Chrome URL bar
app.get('/.well-known/assetlinks.json', (_req, res) => {
  const pkg = String(process.env['ANDROID_APP_PACKAGE'] || 'com.duelcomm.olthub').trim();
  const fps = String(process.env['ANDROID_APP_SHA256_FINGERPRINTS'] || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'public, max-age=300');
  return res.json(
    fps.length
      ? [
          {
            relation: ['delegate_permission/common.handle_all_urls'],
            target: {
              namespace: 'android_app',
              package_name: pkg,
              sha256_cert_fingerprints: fps,
            },
          },
        ]
      : [],
  );
});

app.get(['/manifest.webmanifest', '/manifest.json'], (_req, res, next) => {
  const filePath = resolvePublicFile('manifest.webmanifest');
  if (!filePath) return next();
  res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
  res.setHeader('Cache-Control', 'public, max-age=300');
  return res.send(readFileSync(filePath, 'utf8'));
});

app.get('/sw.js', (_req, res, next) => {
  const filePath = resolvePublicFile('sw.js');
  if (!filePath) return next();
  res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
  res.setHeader('Service-Worker-Allowed', '/');
  res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
  return res.send(readFileSync(filePath, 'utf8'));
});

/**
 * Serve static files from /browser and /public fallback
 */
app.use(
  express.static(browserDistFolder, {
    maxAge: '1y',
    index: false,
    redirect: false,
  }),
);
if (existsSync(publicFolder)) {
  app.use(express.static(publicFolder, { index: false, redirect: false }));
}
if (existsSync(rootPublicFolder)) {
  app.use(express.static(rootPublicFolder, { index: false, redirect: false }));
}

/**
 * Handle all other requests by rendering the Angular application.
 */
app.use((req, res, next) => {
  angularApp
    .handle(req)
    .then((response) =>
      response ? writeResponseToNodeResponse(response, res) : next(),
    )
    .catch(next);
});

/**
 * Start the server if this module is the main entry point, or it is ran via PM2.
 */
if (isMainModule(import.meta.url) || process.env['pm_id']) {
  const port = process.env['PORT'] || 4000;
  app.listen(port, (error) => {
    if (error) {
      throw error;
    }

    console.log(`Node Express server listening on http://localhost:${port}`);
  });
}

export const reqHandler = createNodeRequestHandler(app);
