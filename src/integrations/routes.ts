/* eslint-disable @typescript-eslint/no-explicit-any */
import { randomBytes } from 'node:crypto';
import express from 'express';
import { requireMainAdmin } from './auth';
import {
  BILLING_PROVIDERS,
  syncBillingPortalCustomers,
  testBillingPortalConnection,
} from './billing-connectors';
import {
  IMPORT_TARGET_FIELDS,
  commitImportedCustomers,
  parseUploadedCustomerFile,
} from './importer';
import { runMacMatchingEngine } from './matcher';
import {
  disconnectMikrotikPppoeUser,
  syncSingleMikrotikRouter,
  testMikrotikRouterConnection,
} from './mikrotik-manager';
import {
  type BillingPortalRecord,
  type MikrotikRouterRecord,
  appendConnectionLog,
  encryptSecret,
  loadIntegrationDb,
  sanitizePortalForApi,
  sanitizeRouterForApi,
  saveIntegrationDb,
} from './store';
import { runFullIntegrationSync, syncOltLedgerIntoIntegrationDb } from './sync-engine';

export function createIntegrationsRouter(): express.Router {
  const router = express.Router();

  // Provider registry (non-sensitive catalog)
  router.get('/providers', (_req, res) => {
    return res.json({
      ok: true,
      providers: BILLING_PROVIDERS,
      importFields: IMPORT_TARGET_FIELDS,
    });
  });

  // Complete sanitized dashboard bootstrap state (never includes passwords, API keys, or cookies)
  router.get('/bootstrap', (_req, res) => {
    syncOltLedgerIntoIntegrationDb();
    const db = loadIntegrationDb();
    const pppoeActive = db.mikrotik_active_sessions.filter((s) => s.status === 'Online').length;
    const pppoeOffline = db.mikrotik_active_sessions.filter((s) => s.status === 'Offline').length;
    const onuOnline = db.onu_records.filter((o) => o.status === 'Online').length;
    const onuOffline = db.onu_records.filter((o) => o.status === 'Offline').length;
    const exactOrManualMatched = db.customer_mac_matches.filter(
      (m) => m.confidence === 'Exact Match' || m.approvalState === 'Approved' || m.approvalState === 'Manual',
    ).length;

    return res.json({
      ok: true,
      kpis: {
        totalBillingCustomers: db.billing_customers.length,
        totalImportedCustomers: db.imported_customers.length,
        totalPppoeUsers: db.mikrotik_active_sessions.length,
        pppoeActive,
        pppoeOffline,
        totalOnus: db.onu_records.length,
        onuOnline,
        onuOffline,
        matchedCustomers: exactOrManualMatched,
        unmatchedCustomers: Math.max(0, db.customer_mac_matches.length - exactOrManualMatched),
        billingConnectedCount: db.billing_portals.filter((p) => p.connectionStatus === 'Connected').length,
        billingTotalCount: db.billing_portals.length,
        mikrotikConnectedCount: db.mikrotik_routers.filter((r) => r.connectionStatus === 'Connected').length,
        mikrotikTotalCount: db.mikrotik_routers.length,
        oltOnlineCount: db.olt_devices.filter((o) => o.status === 'Online').length,
        oltTotalCount: db.olt_devices.length,
      },
      autoSyncIntervalMin: db.autoSyncIntervalMin,
      lastFullSyncAt: db.lastFullSyncAt || null,
      portals: db.billing_portals.map(sanitizePortalForApi),
      routers: db.mikrotik_routers.map(sanitizeRouterForApi),
      billingCustomers: db.billing_customers.slice(0, 2000),
      importedCustomers: db.imported_customers.slice(0, 2000),
      pppoeSessions: db.mikrotik_active_sessions.slice(0, 4000),
      oltDevices: db.olt_devices,
      matches: db.customer_mac_matches.slice(0, 4000),
      unifiedRecords: db.customer_unified_records.slice(0, 4000),
      syncHistory: db.sync_history.slice(0, 40),
      connectionLogs: db.connection_logs.slice(0, 150),
    });
  });

  // -------- External Billing Portals --------
  router.post('/portals', requireMainAdmin, (req, res) => {
    const b = req.body || {};
    const companyName = String(b.companyName || '').trim();
    const portalUrl = String(b.portalUrl || '').trim();
    if (!companyName || !portalUrl) {
      return res.status(400).json({ ok: false, error: 'Company name and Portal URL are required' });
    }
    const db = loadIntegrationDb();
    const nowIso = new Date().toISOString();
    const id = String(b.id || '').trim() || `bp_${Date.now()}_${randomBytes(3).toString('hex')}`;
    const existingIdx = db.billing_portals.findIndex((p) => p.id === id);
    const existing = existingIdx >= 0 ? db.billing_portals[existingIdx] : null;
    const provider = BILLING_PROVIDERS.find((p) => p.id === b.providerId) || BILLING_PROVIDERS[BILLING_PROVIDERS.length - 1];

    const proto: 'http' | 'https' =
      String(b.protocol || (portalUrl.startsWith('http://') ? 'http' : 'https')).toLowerCase() === 'http'
        ? 'http'
        : 'https';
    const defaultPort = proto === 'https' ? 443 : 80;
    const port = Math.min(65535, Math.max(1, Number(b.port) || defaultPort));

    const record: BillingPortalRecord = {
      id,
      companyName: companyName.slice(0, 128),
      providerId: provider.id,
      providerName: provider.name,
      portalUrl,
      loginUrl: String(b.loginUrl || provider.defaultLoginPath).trim(),
      protocol: proto,
      port,
      username: String(b.username || '').trim(),
      passwordEnc: b.password ? encryptSecret(String(b.password)) : existing?.passwordEnc || '',
      apiKeyEnc: b.apiKey ? encryptSecret(String(b.apiKey)) : existing?.apiKeyEnc || '',
      cookieEnc: b.cookie ? encryptSecret(String(b.cookie)) : existing?.cookieEnc || '',
      loginMethod: ['api', 'web_portal', 'session_cookie', 'csv_export'].includes(String(b.loginMethod))
        ? b.loginMethod
        : 'api',
      enabled: b.enabled !== false,
      autoSyncIntervalMin: Math.max(1, Math.min(1440, Number(b.autoSyncIntervalMin) || 15)),
      connectionStatus: existing?.connectionStatus || 'Untested',
      lastSyncAt: existing?.lastSyncAt,
      lastError: existing?.lastError || '',
      customerCount: existing?.customerCount || 0,
      customConfig: b.customConfig && typeof b.customConfig === 'object' ? b.customConfig : existing?.customConfig,
      createdAt: existing?.createdAt || nowIso,
      updatedAt: nowIso,
    };

    if (existingIdx >= 0) db.billing_portals[existingIdx] = record;
    else db.billing_portals.push(record);
    saveIntegrationDb(db);
    appendConnectionLog('billing', 'info', record.companyName, `${existing ? 'Updated' : 'Added'} portal (${record.providerName})`);
    return res.json({ ok: true, portal: sanitizePortalForApi(record) });
  });

  router.post('/portals/:id/test', requireMainAdmin, async (req, res) => {
    const db = loadIntegrationDb();
    const idx = db.billing_portals.findIndex((p) => p.id === req.params['id']);
    if (idx < 0) return res.status(404).json({ ok: false, error: 'Billing portal not found' });
    const portal = db.billing_portals[idx];
    const result = await testBillingPortalConnection(portal);
    db.billing_portals[idx] = {
      ...portal,
      connectionStatus: result.status,
      lastError: result.ok ? '' : result.message,
      updatedAt: new Date().toISOString(),
    };
    saveIntegrationDb(db);
    return res.json({
      ok: result.ok,
      status: result.status,
      message: result.message,
      portal: sanitizePortalForApi(db.billing_portals[idx]),
    });
  });

  router.post('/portals/:id/disconnect', requireMainAdmin, (req, res) => {
    const db = loadIntegrationDb();
    const idx = db.billing_portals.findIndex((p) => p.id === req.params['id']);
    if (idx < 0) return res.status(404).json({ ok: false, error: 'Billing portal not found' });
    db.billing_portals[idx] = {
      ...db.billing_portals[idx],
      enabled: false,
      connectionStatus: 'Disconnected',
      updatedAt: new Date().toISOString(),
    };
    saveIntegrationDb(db);
    appendConnectionLog('billing', 'info', db.billing_portals[idx].companyName, 'Portal disconnected by Admin');
    return res.json({ ok: true, portal: sanitizePortalForApi(db.billing_portals[idx]) });
  });

  router.post('/portals/:id/sync', requireMainAdmin, async (req, res) => {
    const db = loadIntegrationDb();
    const idx = db.billing_portals.findIndex((p) => p.id === req.params['id']);
    if (idx < 0) return res.status(404).json({ ok: false, error: 'Billing portal not found' });
    const portal = { ...db.billing_portals[idx], enabled: true };
    const result = await syncBillingPortalCustomers(portal);
    const nowIso = new Date().toISOString();
    if (result.ok && result.customers.length > 0) {
      db.billing_customers = [
        ...db.billing_customers.filter((c) => c.portalId !== portal.id),
        ...result.customers,
      ];
    }
    db.billing_portals[idx] = {
      ...portal,
      connectionStatus: result.status,
      lastError: result.ok ? '' : result.message,
      ...(result.ok ? { lastSyncAt: nowIso } : {}),
      customerCount: result.customers.length || portal.customerCount,
      updatedAt: nowIso,
    };
    saveIntegrationDb(db);
    const matched = runMacMatchingEngine();
    return res.json({
      ok: result.ok,
      message: result.message,
      syncedCount: result.customers.length,
      portal: sanitizePortalForApi(db.billing_portals[idx]),
      matchStats: matched.stats,
    });
  });

  router.delete('/portals/:id', requireMainAdmin, (req, res) => {
    const db = loadIntegrationDb();
    const target = db.billing_portals.find((p) => p.id === req.params['id']);
    if (!target) return res.status(404).json({ ok: false, error: 'Billing portal not found' });
    db.billing_portals = db.billing_portals.filter((p) => p.id !== req.params['id']);
    db.billing_customers = db.billing_customers.filter((c) => c.portalId !== req.params['id']);
    saveIntegrationDb(db);
    runMacMatchingEngine();
    appendConnectionLog('billing', 'warn', target.companyName, 'Portal deleted');
    return res.json({ ok: true });
  });

  // -------- Customer Import (CSV / XLS / XLSX) --------
  router.post('/import/preview', requireMainAdmin, (req, res) => {
    try {
      const b = req.body || {};
      const preview = parseUploadedCustomerFile({
        fileName: String(b.fileName || 'customers.csv'),
        contentBase64: typeof b.contentBase64 === 'string' ? b.contentBase64 : undefined,
        textContent: typeof b.textContent === 'string' ? b.textContent : undefined,
        preParsedRows: Array.isArray(b.preParsedRows) ? b.preParsedRows : undefined,
      });
      return res.json({
        ok: true,
        fileName: preview.fileName,
        headers: preview.headers,
        totalRows: preview.rows.length,
        sampleRows: preview.rows.slice(0, 15),
        suggestedMapping: preview.suggestedMapping,
      });
    } catch (err: any) {
      return res.status(400).json({ ok: false, error: String(err?.message || 'File parse error') });
    }
  });

  router.post('/import/commit', requireMainAdmin, (req, res) => {
    try {
      const b = req.body || {};
      let rows: Record<string, any>[] = Array.isArray(b.rows) ? b.rows : [];
      if (rows.length === 0 && (b.contentBase64 || b.textContent)) {
        const parsed = parseUploadedCustomerFile({
          fileName: String(b.fileName || 'customers.csv'),
          contentBase64: b.contentBase64,
          textContent: b.textContent,
        });
        rows = parsed.rows;
      }
      if (rows.length === 0) {
        return res.status(400).json({ ok: false, error: 'No customer rows available to import' });
      }
      const commitRes = commitImportedCustomers({
        fileName: String(b.fileName || 'customers.csv'),
        rows,
        mapping: b.mapping || {},
        replaceExisting: Boolean(b.replaceExisting),
      });
      const matchRes = runMacMatchingEngine();
      return res.json({
        ok: true,
        ...commitRes,
        matchStats: matchRes.stats,
      });
    } catch (err: any) {
      return res.status(400).json({ ok: false, error: String(err?.message || 'Import commit failed') });
    }
  });

  router.delete('/import/clear', requireMainAdmin, (_req, res) => {
    const db = loadIntegrationDb();
    db.imported_customers = [];
    saveIntegrationDb(db);
    runMacMatchingEngine();
    appendConnectionLog('import', 'warn', 'Importer', 'Cleared imported customer records');
    return res.json({ ok: true });
  });

  // -------- MikroTik Router Manager --------
  router.post('/mikrotik', requireMainAdmin, (req, res) => {
    const b = req.body || {};
    const name = String(b.name || '').trim();
    const ipAddress = String(b.ipAddress || '').trim();
    if (!name || !ipAddress) {
      return res.status(400).json({ ok: false, error: 'Router Name and IP Address are required' });
    }
    const db = loadIntegrationDb();
    const nowIso = new Date().toISOString();
    const id = String(b.id || '').trim() || `mk_${Date.now()}_${randomBytes(3).toString('hex')}`;
    const existingIdx = db.mikrotik_routers.findIndex((r) => r.id === id);
    const existing = existingIdx >= 0 ? db.mikrotik_routers[existingIdx] : null;
    const protocol: MikrotikRouterRecord['protocol'] =
      b.protocol === 'API-SSL' || b.protocol === 'REST' ? b.protocol : 'API';
    const defaultPort = protocol === 'API-SSL' ? 8729 : protocol === 'REST' ? 443 : 8728;

    const record: MikrotikRouterRecord = {
      id,
      name: name.slice(0, 128),
      location: String(b.location || '').trim(),
      ipAddress,
      port: Math.min(65535, Math.max(1, Number(b.port) || defaultPort)),
      protocol,
      username: String(b.username || 'admin').trim(),
      passwordEnc: b.password ? encryptSecret(String(b.password)) : existing?.passwordEnc || '',
      timeoutMs: Math.max(2000, Math.min(20000, Number(b.timeoutMs) || 6000)),
      routerOsVersion: String(b.routerOsVersion || 'RouterOS v7').trim(),
      detectedVersion: existing?.detectedVersion,
      identity: existing?.identity,
      cpuLoad: existing?.cpuLoad ?? null,
      memoryUsedPct: existing?.memoryUsedPct ?? null,
      totalMemoryMb: existing?.totalMemoryMb ?? null,
      uptime: existing?.uptime,
      connectionStatus: existing?.connectionStatus || 'Untested',
      lastSyncAt: existing?.lastSyncAt,
      lastError: existing?.lastError || '',
      activePppoeCount: existing?.activePppoeCount || 0,
      totalPppoeSecrets: existing?.totalPppoeSecrets || 0,
      enabled: b.enabled !== false,
      createdAt: existing?.createdAt || nowIso,
      updatedAt: nowIso,
    };

    if (existingIdx >= 0) db.mikrotik_routers[existingIdx] = record;
    else db.mikrotik_routers.push(record);
    saveIntegrationDb(db);
    appendConnectionLog('mikrotik', 'info', record.name, `${existing ? 'Updated' : 'Added'} router (${record.protocol} ${record.ipAddress}:${record.port})`);
    return res.json({ ok: true, router: sanitizeRouterForApi(record) });
  });

  router.post('/mikrotik/:id/test', requireMainAdmin, async (req, res) => {
    const db = loadIntegrationDb();
    const idx = db.mikrotik_routers.findIndex((r) => r.id === req.params['id']);
    if (idx < 0) return res.status(404).json({ ok: false, error: 'MikroTik router not found' });
    const routerRec = db.mikrotik_routers[idx];
    const result = await testMikrotikRouterConnection(routerRec);
    db.mikrotik_routers[idx] = {
      ...routerRec,
      connectionStatus: result.status,
      identity: result.identity || routerRec.identity,
      detectedVersion: result.version || routerRec.detectedVersion,
      cpuLoad: result.cpuLoad ?? routerRec.cpuLoad,
      memoryUsedPct: result.memoryUsedPct ?? routerRec.memoryUsedPct,
      uptime: result.uptime || routerRec.uptime,
      lastError: result.ok ? '' : result.message,
      updatedAt: new Date().toISOString(),
    };
    saveIntegrationDb(db);
    return res.json({
      ...result,
      router: sanitizeRouterForApi(db.mikrotik_routers[idx]),
    });
  });

  router.post('/mikrotik/:id/sync', requireMainAdmin, async (req, res) => {
    const db = loadIntegrationDb();
    const routerRec = db.mikrotik_routers.find((r) => r.id === req.params['id']);
    if (!routerRec) return res.status(404).json({ ok: false, error: 'MikroTik router not found' });
    const result = await syncSingleMikrotikRouter(routerRec);
    const matched = runMacMatchingEngine();
    return res.json({
      ok: result.ok,
      message: result.message,
      sessionsCount: result.sessionsCount,
      router: sanitizeRouterForApi(result.router),
      matchStats: matched.stats,
    });
  });

  router.delete('/mikrotik/:id', requireMainAdmin, (req, res) => {
    const db = loadIntegrationDb();
    const target = db.mikrotik_routers.find((r) => r.id === req.params['id']);
    if (!target) return res.status(404).json({ ok: false, error: 'MikroTik router not found' });
    db.mikrotik_routers = db.mikrotik_routers.filter((r) => r.id !== req.params['id']);
    db.mikrotik_active_sessions = db.mikrotik_active_sessions.filter((s) => s.routerId !== req.params['id']);
    saveIntegrationDb(db);
    runMacMatchingEngine();
    appendConnectionLog('mikrotik', 'warn', target.name, 'MikroTik router removed');
    return res.json({ ok: true });
  });

  // -------- PPPoE Traffic & Session Control --------
  router.get('/pppoe/:routerId/:username/history', (req, res) => {
    const db = loadIntegrationDb();
    const rId = String(req.params['routerId'] || '').trim();
    const uName = String(req.params['username'] || '').trim().toLowerCase();
    const points = db.mikrotik_traffic_history
      .filter((p) => (!rId || p.routerId === rId) && p.pppoeUsername.toLowerCase() === uName)
      .slice(-60);
    const session = db.mikrotik_active_sessions.find(
      (s) => (!rId || s.routerId === rId) && s.pppoeUsername.toLowerCase() === uName,
    );
    return res.json({ ok: true, session: session || null, history: points });
  });

  router.post('/pppoe/disconnect', requireMainAdmin, async (req, res) => {
    try {
      const b = req.body || {};
      const out = await disconnectMikrotikPppoeUser({
        routerId: String(b.routerId || ''),
        pppoeUsername: b.pppoeUsername ? String(b.pppoeUsername) : undefined,
        sessionId: b.sessionId ? String(b.sessionId) : undefined,
      });
      runMacMatchingEngine();
      return res.json(out);
    } catch (err: any) {
      return res.status(502).json({ ok: false, error: String(err?.message || 'PPPoE disconnect failed') });
    }
  });

  // -------- MAC Matching & Manual Admin Overrides --------
  router.post('/matcher/run', requireMainAdmin, (_req, res) => {
    syncOltLedgerIntoIntegrationDb();
    const result = runMacMatchingEngine();
    return res.json({ ok: true, stats: result.stats, total: result.matches.length });
  });

  router.post('/matcher/:id/override', requireMainAdmin, (req, res) => {
    const db = loadIntegrationDb();
    const b = req.body || {};
    const action = String(b.action || '').toLowerCase();
    if (!['approved', 'rejected', 'rematched'].includes(action)) {
      return res.status(400).json({ ok: false, error: 'Action must be approved, rejected, or rematched' });
    }
    const idx = db.customer_mac_matches.findIndex((m) => m.id === req.params['id']);
    if (idx < 0) return res.status(404).json({ ok: false, error: 'Match record not found' });

    const verifiedUser = (req as any).verifiedUser;
    db.customer_mac_matches[idx].manualOverride = {
      action: action as 'approved' | 'rejected' | 'rematched',
      targetCustomerId: b.targetCustomerId ? String(b.targetCustomerId) : undefined,
      targetPppoeUsername: b.targetPppoeUsername ? String(b.targetPppoeUsername) : undefined,
      targetMac: b.targetMac ? String(b.targetMac) : undefined,
      targetOnuId: b.targetOnuId ? String(b.targetOnuId) : undefined,
      updatedBy: verifiedUser?.email || 'Admin',
      updatedAt: new Date().toISOString(),
    };
    saveIntegrationDb(db);
    const out = runMacMatchingEngine();
    appendConnectionLog(
      'matcher',
      'info',
      'MAC Matcher',
      `Admin ${action} match record ${req.params['id']}`,
    );
    return res.json({ ok: true, stats: out.stats });
  });

  // -------- Sync Orchestrator --------
  router.post('/sync/now', requireMainAdmin, async (_req, res) => {
    try {
      const entry = await runFullIntegrationSync('manual');
      return res.json({ ok: true, sync: entry });
    } catch (err: any) {
      return res.status(500).json({ ok: false, error: String(err?.message || 'Full sync failed') });
    }
  });

  router.post('/sync/config', requireMainAdmin, (req, res) => {
    const interval = Math.max(1, Math.min(1440, Number(req.body?.autoSyncIntervalMin) || 5));
    const db = loadIntegrationDb();
    db.autoSyncIntervalMin = interval;
    saveIntegrationDb(db);
    return res.json({ ok: true, autoSyncIntervalMin: interval });
  });

  return router;
}
