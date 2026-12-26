/* eslint-disable @typescript-eslint/no-explicit-any */
import { createHash } from 'node:crypto';
import net from 'node:net';
import tls from 'node:tls';
import { httpRequest, normalizeMac, validateSafeTargetHost } from '../olt-client';
import {
  type MikrotikActiveSessionRecord,
  type MikrotikRouterRecord,
  type MikrotikTrafficPoint,
  appendConnectionLog,
  decryptSecret,
  loadIntegrationDb,
  redactSensitiveText,
  saveIntegrationDb,
} from './store';

interface CounterSample {
  rxBytes: number;
  txBytes: number;
  tsMs: number;
}

const interfaceCounterCache = new Map<string, CounterSample>();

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
      // 1-byte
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

async function runRouterOsCommandBatch(params: {
  host: string;
  port: number;
  useTls: boolean;
  username: string;
  password: string;
  timeoutMs: number;
  commands: string[][];
}): Promise<Record<string, string>[][]> {
  return new Promise((resolve, reject) => {
    const sock = params.useTls
      ? tls.connect({
          host: params.host,
          port: params.port,
          rejectUnauthorized: false,
          servername: net.isIP(params.host) ? undefined : params.host,
        })
      : net.createConnection({ host: params.host, port: params.port });

    let buf = Buffer.alloc(0);
    let loggedIn = false;
    let cmdIndex = 0;
    const batches: Record<string, string>[][] = params.commands.map(() => []);
    let settled = false;

    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      try {
        sock.destroy();
      } catch {
        // ignore
      }
      if (err) reject(err);
      else resolve(batches);
    };

    sock.setTimeout(Math.max(2000, Math.min(20000, params.timeoutMs || 6000)));
    sock.on('timeout', () =>
      finish(new Error(`MikroTik ${params.useTls ? 'API-SSL' : 'API'} (${params.host}:${params.port}) timed out`)),
    );
    sock.on('error', (err) => finish(err));

    const startLogin = () => {
      sock.write(
        encodeRosSentence(['/login', `=name=${params.username}`, `=password=${params.password}`]),
      );
    };
    sock.on(params.useTls ? 'secureConnect' : 'connect', startLogin);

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
          finish(new Error(kv['message'] || 'MikroTik authentication or command error'));
          return;
        }
        if (!loggedIn) {
          if (kv['ret']) {
            const chal = Buffer.from(kv['ret'], 'hex');
            const md5 = createHash('md5')
              .update(Buffer.concat([Buffer.from([0]), Buffer.from(params.password, 'utf8'), chal]))
              .digest('hex');
            sock.write(encodeRosSentence(['/login', `=name=${params.username}`, `=response=00${md5}`]));
            return;
          }
          if (tag === '!done') {
            loggedIn = true;
            if (params.commands.length === 0) {
              finish();
              return;
            }
            sock.write(encodeRosSentence(params.commands[cmdIndex]));
          }
          continue;
        }

        if (tag === '!re') {
          batches[cmdIndex]?.push(kv);
        } else if (tag === '!done') {
          cmdIndex++;
          if (cmdIndex < params.commands.length) {
            sock.write(encodeRosSentence(params.commands[cmdIndex]));
          } else {
            finish();
            return;
          }
        }
      }
    });
  });
}

function parseRouterOsJsonOrApiRows(raw: any): Record<string, string>[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((item) => {
    const out: Record<string, string> = {};
    if (item && typeof item === 'object') {
      for (const [k, v] of Object.entries(item)) {
        out[k] = String(v ?? '');
      }
    }
    return out;
  });
}

async function fetchMikrotikData(router: MikrotikRouterRecord): Promise<{
  identity: string;
  version: string;
  cpuLoad: number | null;
  memoryUsedPct: number | null;
  totalMemoryMb: number | null;
  uptime: string;
  active: Record<string, string>[];
  secrets: Record<string, string>[];
  interfaces: Record<string, string>[];
}> {
  const safeHost = await validateSafeTargetHost(router.ipAddress);
  const password = decryptSecret(router.passwordEnc);
  const timeoutMs = Math.max(2000, Math.min(20000, Number(router.timeoutMs) || 6000));

  let identityRows: Record<string, string>[] = [];
  let resourceRows: Record<string, string>[] = [];
  let activeRows: Record<string, string>[] = [];
  let secretRows: Record<string, string>[] = [];
  let ifaceRows: Record<string, string>[] = [];

  if (router.protocol === 'REST') {
    const scheme: 'http' | 'https' = router.port === 80 ? 'http' : 'https';
    const auth = Buffer.from(`${router.username}:${password}`).toString('base64');
    const headers = { Authorization: `Basic ${auth}` };
    const getRest = async (path: string) => {
      const r = await httpRequest(scheme, safeHost, router.port, path, { headers, timeoutMs });
      if (r.status === 401 || r.status === 403) {
        throw new Error(`MikroTik REST authentication failed (HTTP ${r.status})`);
      }
      if (r.status < 200 || r.status >= 300) {
        throw new Error(`MikroTik REST error HTTP ${r.status} on ${path}`);
      }
      const parsed = JSON.parse(r.body || '[]');
      return Array.isArray(parsed) ? parsed : [parsed];
    };
    const [idJson, resJson, actJson, secJson, ifJson] = await Promise.all([
      getRest('/rest/system/identity'),
      getRest('/rest/system/resource'),
      getRest('/rest/ppp/active').catch(() => []),
      getRest('/rest/ppp/secret').catch(() => []),
      getRest('/rest/interface').catch(() => []),
    ]);
    identityRows = parseRouterOsJsonOrApiRows(idJson);
    resourceRows = parseRouterOsJsonOrApiRows(resJson);
    activeRows = parseRouterOsJsonOrApiRows(actJson);
    secretRows = parseRouterOsJsonOrApiRows(secJson);
    ifaceRows = parseRouterOsJsonOrApiRows(ifJson);
  } else {
    const useTls = router.protocol === 'API-SSL';
    const batches = await runRouterOsCommandBatch({
      host: safeHost,
      port: Number(router.port) || (useTls ? 8729 : 8728),
      useTls,
      username: router.username,
      password,
      timeoutMs,
      commands: [
        ['/system/identity/print'],
        ['/system/resource/print'],
        ['/ppp/active/print'],
        ['/ppp/secret/print'],
        ['/interface/print'],
      ],
    });
    identityRows = batches[0] || [];
    resourceRows = batches[1] || [];
    activeRows = batches[2] || [];
    secretRows = batches[3] || [];
    ifaceRows = batches[4] || [];
  }

  const res0 = resourceRows[0] || {};
  const cpuRaw = Number(res0['cpu-load']);
  const totalMem = Number(res0['total-memory']);
  const freeMem = Number(res0['free-memory']);
  const memoryUsedPct =
    Number.isFinite(totalMem) && totalMem > 0 && Number.isFinite(freeMem)
      ? Math.round(((totalMem - freeMem) / totalMem) * 100)
      : null;

  return {
    identity: identityRows[0]?.['name'] || router.name || safeHost,
    version: res0['version'] || router.routerOsVersion || 'RouterOS',
    cpuLoad: Number.isFinite(cpuRaw) ? Math.min(100, Math.max(0, Math.round(cpuRaw))) : null,
    memoryUsedPct,
    totalMemoryMb: Number.isFinite(totalMem) && totalMem > 0 ? Math.round(totalMem / (1024 * 1024)) : null,
    uptime: res0['uptime'] || 'N/A',
    active: activeRows,
    secrets: secretRows,
    interfaces: ifaceRows,
  };
}

export async function testMikrotikRouterConnection(router: MikrotikRouterRecord): Promise<{
  ok: boolean;
  status: MikrotikRouterRecord['connectionStatus'];
  identity?: string;
  version?: string;
  cpuLoad?: number | null;
  memoryUsedPct?: number | null;
  uptime?: string;
  activeCount?: number;
  message: string;
}> {
  try {
    const data = await fetchMikrotikData(router);
    appendConnectionLog(
      'mikrotik',
      'info',
      router.name,
      `Verified ${router.protocol} (${data.identity}, RouterOS ${data.version}, ${data.active.length} active PPPoE)`,
    );
    return {
      ok: true,
      status: 'Connected',
      identity: data.identity,
      version: data.version,
      cpuLoad: data.cpuLoad,
      memoryUsedPct: data.memoryUsedPct,
      uptime: data.uptime,
      activeCount: data.active.length,
      message: `Connected to ${data.identity} (${data.version}) · ${data.active.length} active PPPoE`,
    };
  } catch (err: any) {
    const msg = redactSensitiveText(String(err?.message || 'MikroTik connection failed'));
    const status: MikrotikRouterRecord['connectionStatus'] = /timed out|ECONNREFUSED|ENOTFOUND|EHOSTUNREACH/i.test(msg)
      ? 'Offline'
      : 'Error';
    appendConnectionLog('mikrotik', 'error', router.name, msg);
    return { ok: false, status, message: msg };
  }
}

export async function syncSingleMikrotikRouter(router: MikrotikRouterRecord): Promise<{
  ok: boolean;
  router: MikrotikRouterRecord;
  sessionsCount: number;
  message: string;
}> {
  const db = loadIntegrationDb();
  const nowIso = new Date().toISOString();
  const nowMs = Date.now();

  try {
    const data = await fetchMikrotikData(router);

    // Map PPPoE virtual interface byte counters (<pppoe-user> or pppoe-in-<user>)
    const ifaceByUser = new Map<string, { rxBytes: number | null; txBytes: number | null }>();
    for (const inf of data.interfaces) {
      const iName = String(inf['name'] || '').trim();
      const iType = String(inf['type'] || '').toLowerCase();
      if (!iName) continue;
      let userKey = '';
      const bracketM = iName.match(/^<pppoe-(.+)>$/i);
      if (bracketM) userKey = bracketM[1].trim().toLowerCase();
      else if (iType.includes('pppoe')) userKey = iName.replace(/^pppoe-(?:in|out)-?/i, '').trim().toLowerCase();
      if (!userKey) continue;
      const rxB = Number(inf['rx-byte']);
      const txB = Number(inf['tx-byte']);
      ifaceByUser.set(userKey, {
        rxBytes: Number.isFinite(rxB) && rxB >= 0 ? rxB : null,
        txBytes: Number.isFinite(txB) && txB >= 0 ? txB : null,
      });
    }

    const prevRouterSessions = new Map<string, MikrotikActiveSessionRecord>();
    for (const s of db.mikrotik_active_sessions) {
      if (s.routerId === router.id) {
        prevRouterSessions.set(s.pppoeUsername.toLowerCase(), s);
      }
    }

    const activeByUser = new Map<string, Record<string, string>>();
    for (const row of data.active) {
      const u = String(row['name'] || '').trim();
      if (u) activeByUser.set(u.toLowerCase(), row);
    }

    const secretByUser = new Map<string, Record<string, string>>();
    for (const row of data.secrets) {
      const u = String(row['name'] || '').trim();
      if (u) secretByUser.set(u.toLowerCase(), row);
    }

    const allUserKeys = new Set<string>([...activeByUser.keys(), ...secretByUser.keys()]);
    const nextRouterSessions: MikrotikActiveSessionRecord[] = [];
    const newTrafficPoints: MikrotikTrafficPoint[] = [];

    for (const uKey of allUserKeys) {
      const activeRow = activeByUser.get(uKey);
      const secretRow = secretByUser.get(uKey);
      const prev = prevRouterSessions.get(uKey);
      const isOnline = Boolean(activeRow);
      const pppoeUsername = String(activeRow?.['name'] || secretRow?.['name'] || uKey).trim();
      const callerRaw = activeRow?.['caller-id'] || secretRow?.['caller-id'] || '';
      const callerMac = callerRaw ? normalizeMac(callerRaw).toUpperCase() : prev?.callerIdMac || '';
      const ipAddress = activeRow?.['address'] || secretRow?.['remote-address'] || prev?.ipAddress || '';

      const ifStats = ifaceByUser.get(uKey);
      // Remember: on MikroTik RouterOS interface <pppoe-user>, tx-byte = bytes transmitted TO the subscriber (Download), rx-byte = Upload
      const dlBytes = isOnline ? (ifStats?.txBytes ?? null) : null;
      const ulBytes = isOnline ? (ifStats?.rxBytes ?? null) : null;

      let downloadMbps: number | null = null;
      let uploadMbps: number | null = null;
      const cacheKey = `${router.id}|${uKey}`;
      if (isOnline && dlBytes !== null && ulBytes !== null) {
        const prevCounter = interfaceCounterCache.get(cacheKey);
        if (prevCounter) {
          const dtSec = (nowMs - prevCounter.tsMs) / 1000;
          if (dtSec >= 1 && dlBytes >= prevCounter.rxBytes && ulBytes >= prevCounter.txBytes) {
            downloadMbps = Math.round((((dlBytes - prevCounter.rxBytes) * 8) / (dtSec * 1_000_000)) * 100) / 100;
            uploadMbps = Math.round((((ulBytes - prevCounter.txBytes) * 8) / (dtSec * 1_000_000)) * 100) / 100;
          }
        }
        interfaceCounterCache.set(cacheKey, { rxBytes: dlBytes, txBytes: ulBytes, tsMs: nowMs });
        newTrafficPoints.push({
          ts: nowIso,
          tsMs: nowMs,
          routerId: router.id,
          pppoeUsername,
          downloadMbps,
          uploadMbps,
          rxBytes: dlBytes,
          txBytes: ulBytes,
        });
      } else {
        interfaceCounterCache.delete(cacheKey);
      }

      const wasOnline = prev?.status === 'Online';
      const justWentOffline = wasOnline && !isOnline;

      nextRouterSessions.push({
        id: `${router.id}_${uKey}`,
        routerId: router.id,
        routerName: router.name,
        pppoeUsername,
        service: activeRow?.['service'] || secretRow?.['service'] || 'pppoe',
        callerIdMac: callerMac,
        ipAddress,
        uptime: isOnline ? (activeRow?.['uptime'] || '0s') : 'Offline',
        status: isOnline ? 'Online' : 'Offline',
        profile: secretRow?.['profile'] || prev?.profile || 'default',
        rxBytes: dlBytes,
        txBytes: ulBytes,
        downloadMbps,
        uploadMbps,
        lastSeenAt: isOnline ? nowIso : prev?.lastSeenAt || nowIso,
        lastDisconnectAt: justWentOffline ? nowIso : prev?.lastDisconnectAt,
        disconnectCount: (prev?.disconnectCount || 0) + (justWentOffline ? 1 : 0),
        sessionId: activeRow?.['.id'] || undefined,
      });
    }

    // Replace only this router's sessions while preserving other routers' sessions intact
    db.mikrotik_active_sessions = [
      ...db.mikrotik_active_sessions.filter((s) => s.routerId !== router.id),
      ...nextRouterSessions,
    ];

    if (newTrafficPoints.length > 0) {
      const cutoff = nowMs - 24 * 3600_000;
      db.mikrotik_traffic_history = [
        ...db.mikrotik_traffic_history.filter((p) => p.tsMs >= cutoff),
        ...newTrafficPoints,
      ].slice(-6000);
    }

    const updatedRouter: MikrotikRouterRecord = {
      ...router,
      identity: data.identity,
      detectedVersion: data.version,
      cpuLoad: data.cpuLoad,
      memoryUsedPct: data.memoryUsedPct,
      totalMemoryMb: data.totalMemoryMb,
      uptime: data.uptime,
      connectionStatus: 'Connected',
      lastSyncAt: nowIso,
      lastError: '',
      activePppoeCount: data.active.length,
      totalPppoeSecrets: data.secrets.length || nextRouterSessions.length,
      updatedAt: nowIso,
    };

    const idx = db.mikrotik_routers.findIndex((r) => r.id === router.id);
    if (idx >= 0) db.mikrotik_routers[idx] = updatedRouter;
    saveIntegrationDb(db);

    appendConnectionLog(
      'mikrotik',
      'info',
      router.name,
      `Synced ${data.active.length} active / ${nextRouterSessions.length} total PPPoE users`,
    );

    return {
      ok: true,
      router: updatedRouter,
      sessionsCount: nextRouterSessions.length,
      message: `Synced ${data.active.length} active PPPoE session(s) from ${router.name}`,
    };
  } catch (err: any) {
    const msg = redactSensitiveText(String(err?.message || 'MikroTik sync failed'));
    const updatedRouter: MikrotikRouterRecord = {
      ...router,
      connectionStatus: /timed out|ECONNREFUSED|ENOTFOUND|EHOSTUNREACH/i.test(msg) ? 'Offline' : 'Error',
      lastError: msg,
      updatedAt: nowIso,
    };
    const idx = db.mikrotik_routers.findIndex((r) => r.id === router.id);
    if (idx >= 0) db.mikrotik_routers[idx] = updatedRouter;
    saveIntegrationDb(db);
    appendConnectionLog('mikrotik', 'error', router.name, msg);
    return { ok: false, router: updatedRouter, sessionsCount: 0, message: msg };
  }
}

export async function disconnectMikrotikPppoeUser(params: {
  routerId: string;
  pppoeUsername?: string;
  sessionId?: string;
}): Promise<{ ok: boolean; message: string }> {
  const db = loadIntegrationDb();
  const router = db.mikrotik_routers.find((r) => r.id === params.routerId);
  if (!router) throw new Error('MikroTik router not found');

  const safeHost = await validateSafeTargetHost(router.ipAddress);
  const password = decryptSecret(router.passwordEnc);
  const timeoutMs = Math.max(2000, Math.min(15000, Number(router.timeoutMs) || 6000));

  let targetSessionId = String(params.sessionId || '').trim();
  const targetUser = String(params.pppoeUsername || '').trim();

  if (router.protocol === 'REST') {
    const scheme: 'http' | 'https' = router.port === 80 ? 'http' : 'https';
    const auth = Buffer.from(`${router.username}:${password}`).toString('base64');
    const headers = { Authorization: `Basic ${auth}` };
    if (!targetSessionId && targetUser) {
      const res = await httpRequest(scheme, safeHost, router.port, '/rest/ppp/active', { headers, timeoutMs });
      if (res.status >= 200 && res.status < 300) {
        const list = JSON.parse(res.body || '[]');
        if (Array.isArray(list)) {
          const hit = list.find((item: any) => String(item?.name || '').toLowerCase() === targetUser.toLowerCase());
          targetSessionId = hit?.['.id'] || '';
        }
      }
    }
    if (!targetSessionId) {
      throw new Error(`No active PPPoE session ID found for ${targetUser || 'user'}`);
    }
    const delRes = await httpRequest(
      scheme,
      safeHost,
      router.port,
      `/rest/ppp/active/${encodeURIComponent(targetSessionId)}`,
      { method: 'DELETE', headers, timeoutMs },
    );
    if (delRes.status < 200 || delRes.status >= 300) {
      throw new Error(`MikroTik REST disconnect failed (HTTP ${delRes.status})`);
    }
  } else {
    const useTls = router.protocol === 'API-SSL';
    if (!targetSessionId && targetUser) {
      const batches = await runRouterOsCommandBatch({
        host: safeHost,
        port: Number(router.port) || (useTls ? 8729 : 8728),
        useTls,
        username: router.username,
        password,
        timeoutMs,
        commands: [['/ppp/active/print', `?name=${targetUser}`]],
      });
      targetSessionId = batches[0]?.[0]?.['.id'] || '';
    }
    if (!targetSessionId) {
      throw new Error(`No active PPPoE session found on ${router.name} for ${targetUser || 'user'}`);
    }
    await runRouterOsCommandBatch({
      host: safeHost,
      port: Number(router.port) || (useTls ? 8729 : 8728),
      useTls,
      username: router.username,
      password,
      timeoutMs,
      commands: [['/ppp/active/remove', `=.id=${targetSessionId}`]],
    });
  }

  // Mark session offline locally and re-sync cleanly
  const nowIso = new Date().toISOString();
  db.mikrotik_active_sessions = db.mikrotik_active_sessions.map((s) =>
    s.routerId === router.id &&
    ((targetSessionId && s.sessionId === targetSessionId) ||
      (targetUser && s.pppoeUsername.toLowerCase() === targetUser.toLowerCase()))
      ? {
          ...s,
          status: 'Offline',
          uptime: 'Offline',
          downloadMbps: null,
          uploadMbps: null,
          lastDisconnectAt: nowIso,
          disconnectCount: (s.disconnectCount || 0) + 1,
        }
      : s,
  );
  saveIntegrationDb(db);
  appendConnectionLog(
    'mikrotik',
    'warn',
    router.name,
    `Admin disconnected PPPoE session "${targetUser || targetSessionId}"`,
  );

  return {
    ok: true,
    message: `Disconnected PPPoE session "${targetUser || targetSessionId}" on ${router.name}`,
  };
}
