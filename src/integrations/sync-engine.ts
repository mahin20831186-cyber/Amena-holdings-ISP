import { randomBytes } from 'node:crypto';
import { getAllCachedLedgerOnus } from '../drivers/live-collector';
import { syncBillingPortalCustomers } from './billing-connectors';
import { runMacMatchingEngine } from './matcher';
import { syncSingleMikrotikRouter } from './mikrotik-manager';
import {
  type OltDeviceSummaryRecord,
  type OnuSyncRecord,
  type SyncHistoryEntry,
  appendConnectionLog,
  appendSyncHistory,
  loadIntegrationDb,
  saveIntegrationDb,
} from './store';

let activeSyncPromise: Promise<SyncHistoryEntry> | null = null;
let autoSyncTimer: ReturnType<typeof setInterval> | null = null;

export function syncOltLedgerIntoIntegrationDb(): { oltCount: number; onuCount: number } {
  const db = loadIntegrationDb();
  const ledger = getAllCachedLedgerOnus();

  const olts: OltDeviceSummaryRecord[] = ledger.olts.map((o) => ({
    oltKey: o.oltKey,
    host: o.host,
    port: o.port,
    brand: o.brand,
    name: o.sysName || o.host,
    status: o.status,
    onuCount: o.onuCount,
    updatedAt: o.updatedAt,
  }));

  const oltNameByKey = new Map<string, string>(olts.map((o) => [o.oltKey, o.name]));
  const onus: OnuSyncRecord[] = ledger.onus.map((o) => ({
    oltKey: o.oltId || 'olt',
    oltName: (o.oltId && oltNameByKey.get(o.oltId)) || o.oltId || 'OLT',
    ponPort: o.ponPort || o.ponId || 'N/A',
    onuId: o.onuId || o.id || 'N/A',
    id: o.id || o.onuId || 'N/A',
    name: o.name || o.onuName || o.id || 'ONU',
    macAddress: o.macAddress || o.mac || 'N/A',
    serialNumber: o.serialNumber || o.sn || 'N/A',
    status: o.status === 'Online' ? 'Online' : 'Offline',
    rxPower: o.rx || 'N/A',
    txPower: o.tx || 'N/A',
    distance: o.distance || 'N/A',
    uptime: o.uptime || 'N/A',
    downtime: o.downtime || 'N/A',
    disconnectReason: o.disconnectReason || 'N/A',
    downloadMbps: o.downloadMbps ?? null,
    uploadMbps: o.uploadMbps ?? null,
    lastSeen: o.lastSeen || 'N/A',
  }));

  // Preserve previous OLT/ONU records if live ledger is empty in memory right after fresh boot
  if (olts.length > 0) db.olt_devices = olts;
  if (onus.length > 0) db.onu_records = onus;
  saveIntegrationDb(db);

  return { oltCount: db.olt_devices.length, onuCount: db.onu_records.length };
}

export async function runFullIntegrationSync(
  trigger: SyncHistoryEntry['trigger'] = 'manual',
): Promise<SyncHistoryEntry> {
  if (activeSyncPromise) return activeSyncPromise;

  activeSyncPromise = (async () => {
    const db = loadIntegrationDb();
    const syncId = `sync_${Date.now()}_${randomBytes(3).toString('hex')}`;
    const entry: SyncHistoryEntry = {
      id: syncId,
      startedAt: new Date().toISOString(),
      trigger,
      status: 'Running',
      steps: [
        { name: 'Billing Portals -> DB', status: 'Running', count: 0 },
        { name: 'Imported Customers -> DB', status: 'Pending', count: db.imported_customers.length },
        { name: 'MikroTik Routers -> DB', status: 'Pending', count: 0 },
        { name: 'OLT Devices & ONUs -> DB', status: 'Pending', count: 0 },
        { name: 'MAC Matcher -> Unified DB', status: 'Pending', count: 0 },
      ],
      summary: {
        billingCustomers: db.billing_customers.length,
        importedCustomers: db.imported_customers.length,
        mikrotikSessions: db.mikrotik_active_sessions.length,
        oltOnus: db.onu_records.length,
        matchedRecords: db.customer_mac_matches.length,
        unifiedRecords: db.customer_unified_records.length,
      },
    };
    appendSyncHistory(entry);

    let hadFailures = false;

    // Step 1: Sync enabled Billing Portals sequentially (preserve prior portal records if a portal fails)
    let billingSyncedCount = 0;
    for (let i = 0; i < db.billing_portals.length; i++) {
      const portal = db.billing_portals[i];
      if (!portal.enabled || portal.connectionStatus === 'Disconnected') continue;
      const res = await syncBillingPortalCustomers(portal);
      const nowIso = new Date().toISOString();
      if (res.ok && res.customers.length > 0) {
        db.billing_customers = [
          ...db.billing_customers.filter((c) => c.portalId !== portal.id),
          ...res.customers,
        ];
        billingSyncedCount += res.customers.length;
        db.billing_portals[i] = {
          ...portal,
          connectionStatus: res.status,
          lastSyncAt: nowIso,
          lastError: '',
          customerCount: res.customers.length,
          updatedAt: nowIso,
        };
      } else {
        if (!res.ok) hadFailures = true;
        db.billing_portals[i] = {
          ...portal,
          connectionStatus: res.status,
          lastError: res.ok ? '' : res.message,
          ...(res.ok ? { lastSyncAt: nowIso } : {}),
          updatedAt: nowIso,
        };
      }
      saveIntegrationDb(db);
    }
    entry.steps[0] = {
      name: 'Billing Portals -> DB',
      status: hadFailures ? 'Failed' : 'Done',
      count: db.billing_customers.length,
      detail: `${billingSyncedCount} updated / ${db.billing_customers.length} stored`,
    };
    entry.steps[1].status = 'Done';
    entry.steps[1].count = db.imported_customers.length;
    entry.steps[2].status = 'Running';
    appendSyncHistory(entry);

    // Step 3: Sync enabled MikroTik Routers independently (zero OLT dependency)
    let routerErrs = 0;
    for (const router of db.mikrotik_routers) {
      if (!router.enabled) continue;
      const rRes = await syncSingleMikrotikRouter(router);
      if (!rRes.ok) routerErrs++;
    }
    const freshDb = loadIntegrationDb();
    if (routerErrs > 0) hadFailures = true;
    entry.steps[2] = {
      name: 'MikroTik Routers -> DB',
      status: routerErrs > 0 && routerErrs === freshDb.mikrotik_routers.length ? 'Failed' : 'Done',
      count: freshDb.mikrotik_active_sessions.length,
      detail: `${freshDb.mikrotik_routers.filter((r) => r.connectionStatus === 'Connected').length}/${freshDb.mikrotik_routers.length} routers connected`,
    };
    entry.steps[3].status = 'Running';
    appendSyncHistory(entry);

    // Step 4: Pull cached live OLT/ONU telemetry into integration DB
    const oltStats = syncOltLedgerIntoIntegrationDb();
    entry.steps[3] = {
      name: 'OLT Devices & ONUs -> DB',
      status: 'Done',
      count: oltStats.onuCount,
      detail: `${oltStats.oltCount} OLTs, ${oltStats.onuCount} ONUs`,
    };
    entry.steps[4].status = 'Running';
    appendSyncHistory(entry);

    // Step 5: Run Exact MAC + PPPoE + SN Matching Engine -> Unified Records
    const matchOut = runMacMatchingEngine();
    entry.steps[4] = {
      name: 'MAC Matcher -> Unified DB',
      status: 'Done',
      count: matchOut.unified.length,
      detail: `${matchOut.stats.exactMatch} exact, ${matchOut.stats.partialMatch} partial, ${matchOut.stats.unmatched} unmatched`,
    };

    const doneDb = loadIntegrationDb();
    doneDb.lastFullSyncAt = new Date().toISOString();
    saveIntegrationDb(doneDb);

    entry.finishedAt = doneDb.lastFullSyncAt;
    entry.status = hadFailures ? 'Partial' : 'Completed';
    entry.summary = {
      billingCustomers: doneDb.billing_customers.length,
      importedCustomers: doneDb.imported_customers.length,
      mikrotikSessions: doneDb.mikrotik_active_sessions.length,
      oltOnus: doneDb.onu_records.length,
      matchedRecords: matchOut.matches.length,
      unifiedRecords: matchOut.unified.length,
    };
    appendSyncHistory(entry);
    appendConnectionLog(
      'sync',
      hadFailures ? 'warn' : 'info',
      'Sync Engine',
      `${trigger} sync ${entry.status}: ${entry.summary.unifiedRecords} unified record(s), ${entry.summary.mikrotikSessions} PPPoE session(s)`,
    );

    return entry;
  })().finally(() => {
    activeSyncPromise = null;
  });

  return activeSyncPromise;
}

export function startIntegrationAutoSyncScheduler(): void {
  if (autoSyncTimer) return;
  autoSyncTimer = setInterval(() => {
    const db = loadIntegrationDb();
    const intervalMs = Math.max(1, Number(db.autoSyncIntervalMin) || 5) * 60_000;
    const hasSources = db.billing_portals.some((p) => p.enabled) || db.mikrotik_routers.some((r) => r.enabled);
    if (!hasSources) return;
    const lastMs = db.lastFullSyncAt ? Date.parse(db.lastFullSyncAt) : 0;
    if (!lastMs || Date.now() - lastMs >= intervalMs) {
      void runFullIntegrationSync('auto').catch(() => {
        // errors recorded in sync_history & connection_logs
      });
    }
  }, 30_000);
  if (typeof autoSyncTimer.unref === 'function') autoSyncTimer.unref();
}
