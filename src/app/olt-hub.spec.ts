import '@angular/compiler';
import { describe, it, expect } from 'vitest';
import {
  FIBRE_DB_PER_KM,
  SPLICE_DB,
  CONNECTOR_DB,
  DEFAULT_OLT_TX_DBM,
  ONU_SENSITIVITY_DBM,
  DEVICE_KIT_BRANDS,
  getFibreColour,
  splitterPortLossDb,
  cableLossDb,
  joinProblem,
  straightThroughPlan,
  repairPlantIntegrity,
  exportNexplantJson,
  importNexplantJson,
  auditPlantOpticalNetwork,
  type PlantDocument,
} from './ftth-plant-auditor';
import { evaluateLicenseStatus, isDeveloperAdminEmail } from './authentication.service';
import { isDbconeBrand } from '../olt-brands';
import {
  getVendorOpticalThreshold,
  classifyOpticalSignal,
  formatDistanceWithUnits,
  reconcileLiveOnus,
  buildOverviewSummaryFromOnus,
  saveOltSnapshot,
  markOltLedgerStale,
  coalesceOltPoll,
  type ExtendedOnuItem,
} from '../drivers/live-collector';

describe('OLT HUB - FTTH Plant Model, Optical Loss & Auditor Engine', () => {
  it('includes all 17 supported OLT Device Kit brands', () => {
    expect(DEVICE_KIT_BRANDS.length).toBe(17);
    const keys = new Set(DEVICE_KIT_BRANDS.map((b) => b.key));
    expect(keys.has('vsol')).toBe(true);
    expect(keys.has('bdpon')).toBe(true);
    expect(keys.has('cdata')).toBe(true);
    expect(keys.has('dbc')).toBe(true);
    expect(keys.has('mikrotik')).toBe(true);
    expect(keys.has('huawei')).toBe(true);
    expect(keys.has('optilink')).toBe(true);
    expect(keys.has('tbs')).toBe(true);
    expect(keys.has('airmedia')).toBe(true);
  });

  it('computes TIA-598 fibre colours across 12F and 24F buffer tubes', () => {
    const c1 = getFibreColour(1, 12);
    expect(c1.tube.code).toBe('BL');
    expect(c1.fibre.code).toBe('BL');
    expect(c1.label).toBe('#1 BL');

    const c13 = getFibreColour(13, 12);
    expect(c13.tube.code).toBe('OR');
    expect(c13.fibre.code).toBe('BL');
    expect(c13.label).toBe('#13 OR/BL');

    const c24 = getFibreColour(24, 12);
    expect(c24.tube.code).toBe('OR');
    expect(c24.fibre.code).toBe('AQ');
  });

  it('calculates PLC (1:2..1:64) and FBT asymmetric splitter insertion losses', () => {
    expect(splitterPortLossDb({ kind: 'PLC', ports: 2 }, 1)).toBeCloseTo(4.0, 1);
    expect(splitterPortLossDb({ kind: 'PLC', ports: 8 }, 1)).toBeCloseTo(10.5, 1);
    expect(splitterPortLossDb({ kind: 'PLC', ports: 64 }, 1)).toBeCloseTo(20.5, 1);

    const fbtTap = splitterPortLossDb({ kind: 'FBT', ports: 2, primaryPct: 10 }, 1);
    const fbtPass = splitterPortLossDb({ kind: 'FBT', ports: 2, primaryPct: 10 }, 2);
    expect(fbtTap).toBeCloseTo(10.35, 1);
    expect(fbtPass).toBeCloseTo(0.81, 1);
    expect(fbtTap).toBeGreaterThan(fbtPass);
  });

  it('computes cable attenuation at 0.3 dB/km including coil slack and standard join losses', () => {
    expect(SPLICE_DB).toBeCloseTo(0.1, 2);
    expect(CONNECTOR_DB).toBeCloseTo(0.5, 2);
    const loss = cableLossDb({
      id: 'cab1',
      fromId: 'n1',
      toId: 'n2',
      points: [
        [24.5, 92.1],
        [24.51, 92.1],
      ],
      meters: 1500,
      slackM: { n1: 250, n2: 250 },
    });
    expect(loss).toBeCloseTo(((1500 + 500) / 1000) * FIBRE_DB_PER_KM, 4);
  });

  it('enforces all 6 optical join validation rules', () => {
    const dummyPlant: PlantDocument = { mac: 'AA:BB', name: 'Test', nodes: [], cables: [] };
    expect(joinProblem(dummyPlant, { kind: 'Core', cableId: 'c1', core: 1 }, { kind: 'Core', cableId: 'c1', core: 1 })).toBeTruthy();
    expect(joinProblem(dummyPlant, { kind: 'SplitterIn', splitterId: 's1' }, { kind: 'SplitterOut', splitterId: 's1', port: 1 })).toBeTruthy();
    expect(joinProblem(dummyPlant, { kind: 'SplitterOut', splitterId: 's1', port: 1 }, { kind: 'SplitterOut', splitterId: 's2', port: 2 })).toBeTruthy();
    expect(joinProblem(dummyPlant, { kind: 'SplitterIn', splitterId: 's1' }, { kind: 'SplitterIn', splitterId: 's2' })).toBeTruthy();
    expect(joinProblem(dummyPlant, { kind: 'Core', cableId: 'c1', core: 1 }, { kind: 'Core', cableId: 'c1', core: 2 })).toBeTruthy();
    expect(joinProblem(dummyPlant, { kind: 'Pon', oltId: 'o1', ponPort: 1 }, { kind: 'Pon', oltId: 'o2', ponPort: 2 })).toBeTruthy();
    expect(joinProblem(dummyPlant, { kind: 'Core', cableId: 'c1', core: 1 }, { kind: 'SplitterIn', splitterId: 's1' })).toBeNull();
  });

  it('generates straight-through 1:1 splice plan skipping already-joined cores', () => {
    const plan = straightThroughPlan(
      {
        id: 'tj1',
        type: 'tj',
        name: 'TJ',
        lat: 24.5,
        lng: 92.1,
        joins: [{ id: 'j0', a: { kind: 'Core', cableId: 'cabA', core: 2 }, b: { kind: 'SplitterIn', splitterId: 'sp1' }, method: 'SPLICE' }],
      },
      { id: 'cabA', fromId: 'olt', toId: 'tj1', points: [[24.5, 92.1], [24.51, 92.1]], cores: '4F' },
      { id: 'cabB', fromId: 'tj1', toId: 'onu', points: [[24.51, 92.1], [24.52, 92.1]], cores: '6F' },
    );
    expect(plan.map((p) => (p.a.kind === 'Core' ? p.a.core : 0))).toEqual([1, 3, 4]);
  });

  it('repairs orphaned nodes/cables and round-trips .nexplant v4 JSON', () => {
    const broken: PlantDocument = {
      mac: '11:22:33:44:55:66',
      name: 'Main POP',
      nodes: [
        { id: 'olt1', type: 'olt', name: 'POP OLT', lat: 24.5, lng: 92.1 },
        { id: 'tj1', type: 'tj', name: 'TJ-01', lat: 24.505, lng: 92.1, splitters: [{ id: 'sp1', kind: 'PLC', ports: 8 }], glands: { c_ok: 'LEFT' } },
      ],
      cables: [
        { id: 'c_ok', fromId: 'olt1', toId: 'tj1', points: [[24.5, 92.1], [24.505, 92.1]], cores: '12F', meters: 1000 },
        { id: 'c_orphan', fromId: 'olt1', toId: 'missing', points: [[24.5, 92.1], [24.51, 92.1]], cores: '4F', meters: 500 },
      ],
    };
    const repaired = repairPlantIntegrity(broken);
    expect(repaired.cables.map((c) => c.id)).toEqual(['c_ok']);

    const json = exportNexplantJson(repaired);
    const imported = importNexplantJson(json);
    expect(imported.format).toBe('nexolt-plant');
    expect(imported.version).toBe(4);
    expect(imported.nodes).toHaveLength(2);
    expect(imported.cables).toHaveLength(1);
  });

  it('propagates exact light budget PON -> Feeder -> TJ Splitter -> Drop -> ONU and detects faults', () => {
    const plant: PlantDocument = {
      mac: 'AA:BB:CC:DD:EE:FF',
      name: 'Audit POP',
      defaultTxDbm: DEFAULT_OLT_TX_DBM,
      nodes: [
        {
          id: 'olt1',
          type: 'olt',
          name: 'VSOL OLT',
          lat: 24.5,
          lng: 92.1,
          txDbm: 4.0,
          ponPorts: 8,
          joins: [
            {
              id: 'jn1',
              a: { kind: 'Pon', oltId: 'olt1', ponPort: 1 },
              b: { kind: 'Core', cableId: 'c_feed', core: 1 },
              method: 'CONNECTOR', // -0.5 dB -> 3.5 dBm at feeder TX
            },
          ],
        },
        {
          id: 'tj1',
          type: 'tj',
          name: 'Main TJ',
          lat: 24.51,
          lng: 92.1,
          splitters: [{ id: 'sp8', name: 'PLC 1:8', kind: 'PLC', ports: 8 }],
          joins: [
            {
              id: 'jn2',
              a: { kind: 'Core', cableId: 'c_feed', core: 1 },
              b: { kind: 'SplitterIn', splitterId: 'sp8' },
              method: 'SPLICE', // -0.1 dB
            },
            {
              id: 'jn3',
              a: { kind: 'SplitterOut', splitterId: 'sp8', port: 1 },
              b: { kind: 'Core', cableId: 'c_drop1', core: 1 },
              method: 'SPLICE', // -0.1 dB
            },
            {
              id: 'jn4',
              a: { kind: 'SplitterOut', splitterId: 'sp8', port: 2 },
              b: { kind: 'Core', cableId: 'c_drop2', core: 1 },
              method: 'SPLICE',
            },
          ],
        },
        {
          id: 'onu_ok',
          type: 'onu',
          name: 'Client Good',
          lat: 24.512,
          lng: 92.101,
          onuMeta: { mac: '00:11:22:33:44:01', rx: '-8.2 dBm', status: 'Online', distance: '2100 m' },
          joins: [
            {
              id: 'jn5',
              a: { kind: 'Core', cableId: 'c_drop1', core: 1 },
              b: { kind: 'Onu', onuId: 'onu_ok' },
              method: 'CONNECTOR', // -0.5 dB
            },
          ],
        },
        {
          id: 'onu_bend',
          type: 'onu',
          name: 'Client High Loss',
          lat: 24.513,
          lng: 92.102,
          onuMeta: { mac: '00:11:22:33:44:02', rx: '-19.5 dBm', status: 'Online', distance: '2200 m' },
          joins: [
            {
              id: 'jn6',
              a: { kind: 'Core', cableId: 'c_drop2', core: 1 },
              b: { kind: 'Onu', onuId: 'onu_bend' },
              method: 'CONNECTOR',
            },
          ],
        },
      ],
      cables: [
        { id: 'c_feed', fromId: 'olt1', toId: 'tj1', points: [[24.5, 92.1], [24.51, 92.1]], meters: 2000, cores: '12F' }, // -0.6 dB
        { id: 'c_drop1', fromId: 'tj1', toId: 'onu_ok', points: [[24.51, 92.1], [24.512, 92.101]], meters: 1000, cores: '2F' }, // -0.3 dB
        { id: 'c_drop2', fromId: 'tj1', toId: 'onu_bend', points: [[24.51, 92.1], [24.513, 92.102]], meters: 1000, cores: '2F' }, // -0.3 dB
      ],
    };

    const report = auditPlantOpticalNetwork(plant, []);
    const tjAudit = report.nodeAudit.get('tj1');
    expect(tjAudit?.mode).toBe('exact');
    // 4.0 - 0.5 (conn) - 0.6 (2km) = 2.9 dBm entering TJ
    expect(tjAudit?.inDbm).toBeCloseTo(2.9, 1);
    // Splitter IN = 2.9 - 0.1 = 2.8 dBm -> Port #1 OUT = 2.8 - 10.5 = -7.7 dBm
    expect(tjAudit?.splitterInDbm['sp8']).toBeCloseTo(2.8, 1);
    expect(tjAudit?.splitterOutDbm['sp8'][1]).toBeCloseTo(-7.7, 1);

    const fOk = report.findings.find((f) => f.nodeId === 'onu_ok');
    // -7.7 - 0.1 (splice) - 0.3 (1km) - 0.5 (conn) = -8.6 dBm
    expect(fOk?.predictedRxDbm).toBeCloseTo(-8.6, 1);
    expect(fOk?.status).toBe('ok');
    expect(fOk?.marginDb).toBeCloseTo(-8.6 - ONU_SENSITIVITY_DBM, 1);

    const fBend = report.findings.find((f) => f.nodeId === 'onu_bend');
    expect(fBend?.status).toBe('weak'); // predicted -8.6 vs live -19.5 => +10.9 dB excess loss
    expect(fBend?.excessLossDb).toBeGreaterThan(3.5);
  });

  it('pinpoints shared upstream junction when downstream ONUs both fail with LOS while sibling branch is healthy', () => {
    const plant: PlantDocument = {
      mac: 'CC:DD:EE:FF:00:11',
      name: 'Fault POP',
      nodes: [
        { id: 'olt', type: 'olt', name: 'OLT', lat: 24.5, lng: 92.1 },
        { id: 'tj', type: 'tj', name: 'Junction Box A', lat: 24.505, lng: 92.1 },
        { id: 'onu1', type: 'onu', name: 'User 1', lat: 24.506, lng: 92.101, onuMeta: { mac: 'AA:00:00:00:00:01', status: 'Offline', disconnectReason: 'LOS' } },
        { id: 'onu2', type: 'onu', name: 'User 2', lat: 24.507, lng: 92.102, onuMeta: { mac: 'AA:00:00:00:00:02', status: 'Offline', disconnectReason: 'LOS' } },
        { id: 'onu_ok', type: 'onu', name: 'Healthy Branch', lat: 24.501, lng: 92.105, onuMeta: { mac: 'AA:00:00:00:00:03', status: 'Online', rx: '2.5 dBm' } },
      ],
      cables: [
        { id: 'cf', fromId: 'olt', toId: 'tj', points: [[24.5, 92.1], [24.505, 92.1]], meters: 1200, cores: '12F' },
        { id: 'cd1', fromId: 'tj', toId: 'onu1', points: [[24.505, 92.1], [24.506, 92.101]], meters: 300, cores: '2F' },
        { id: 'cd2', fromId: 'tj', toId: 'onu2', points: [[24.505, 92.1], [24.507, 92.102]], meters: 400, cores: '2F' },
        { id: 'c_ok', fromId: 'olt', toId: 'onu_ok', points: [[24.5, 92.1], [24.501, 92.105]], meters: 500, cores: '2F' },
      ],
    };

    const report = auditPlantOpticalNetwork(plant, []);
    expect(report.faultCount).toBe(2);
    expect(report.healthyCount).toBe(1);
    expect(report.nodeFaults.has('tj')).toBe(true);
    const badFindings = report.findings.filter((f) => f.nodeId !== 'onu_ok');
    expect(badFindings.every((f) => f.originNodeId === 'tj')).toBe(true);
  });
});

describe('OLT HUB - Auth License, Brand Helpers & Live Telemetry Collector', () => {
  it('evaluates license statuses accurately and restricts admin access to developer emails', () => {
    expect(isDeveloperAdminEmail('mahin20831186@gmail.com')).toBe(true);
    expect(isDeveloperAdminEmail('MAHIN20831186@GMAIL.COM')).toBe(true);
    expect(isDeveloperAdminEmail('mamnun253888@gmail.com')).toBe(true);
    expect(isDeveloperAdminEmail('FARAVIMAMNUN@GMAIL.COM')).toBe(true);
    expect(isDeveloperAdminEmail('other@example.com')).toBe(false);

    expect(evaluateLicenseStatus(null, 'mahin20831186@gmail.com', true)).toBe('ACTIVE');
    expect(evaluateLicenseStatus(null, 'mamnun253888@gmail.com', true)).toBe('ACTIVE');
    expect(evaluateLicenseStatus({ status: 'ACTIVE', permanent: true }, 'user@example.com')).toBe('ACTIVE');
    expect(evaluateLicenseStatus({ status: 'ACTIVE', expires: '2020-01-01' }, 'user@example.com', true, Date.UTC(2026, 0, 1))).toBe('EXPIRED');
    expect(evaluateLicenseStatus({ status: 'DEACTIVATED' }, 'user@example.com')).toBe('DEACTIVATED');
    expect(evaluateLicenseStatus({ status: 'INACTIVE' }, 'user@example.com')).toBe('INACTIVE');
    expect(evaluateLicenseStatus(null, 'newuser@example.com')).toBe('PENDING');
  });

  it('recognizes DBcone brand and applies vendor-specific optical signal thresholds', () => {
    expect(isDbconeBrand('DBcone')).toBe(true);
    expect(isDbconeBrand('DBC EPON')).toBe(true);

    const gponTh = getVendorOpticalThreshold('C-DATA', 'GPON');
    expect(gponTh.profile).toContain('GPON');

    const weakSig = classifyOpticalSignal(-27.2, 'Online', 'Online', 'None', 'BD-PON', 'EPON');
    expect(weakSig.signalStatus).toBe('Weak');

    const losSig = classifyOpticalSignal(-38.0, 'Offline', 'Offline', 'Optical LOS', 'V-SOL', 'EPON');
    expect(losSig.signalStatus).toBe('LOS');
    expect(losSig.los).toBe('Yes');

    const dgSig = classifyOpticalSignal(null, 'Offline', 'Power Off', 'Dying_Gasp', 'CoreLink', 'EPON');
    expect(dgSig.dyingGasp).toBe('Yes');
  });

  it('formats distance strictly or returns Unsupported rather than faking values', () => {
    expect(formatDistanceWithUnits('1250').meters).toBe(1250);
    expect(formatDistanceWithUnits('2.45 km').meters).toBe(2450);
    expect(formatDistanceWithUnits('Not Supported').meters).toBeNull();
    expect(formatDistanceWithUnits(undefined).label).toBe('Unsupported');
  });

  it('reconciles live ONUs, preserves stale records on poll error, and coalesces concurrent polls', async () => {
    const target = { host: '192.0.2.99', port: 80, brand: 'BD-PON', name: 'Test BDPON' };
    const reconciled = reconcileLiveOnus(target, [
      {
        id: 'EPON0/1:1',
        onuId: 'EPON0/1:1',
        ponPort: 'EPON0/1',
        mac: 'AA:BB:CC:11:22:33',
        rx: '-19.4 dBm',
        tx: '2.1 dBm',
        distance: '450 m',
        status: 'Online',
      } as unknown as ExtendedOnuItem,
    ]);
    expect(reconciled).toHaveLength(1);
    expect(reconciled[0].vendor).toBe('BD-PON');
    expect(reconciled[0].opticalQuality).not.toBe('Data Unavailable');

    const ov = buildOverviewSummaryFromOnus(reconciled, {
      cpu: null,
      mem: null,
      uptime: null,
      onuOnline: null,
      onuOffline: null,
      onuTotal: null,
      details: [],
    });
    saveOltSnapshot(target, ov, []);
    const stale = markOltLedgerStale(target, 'Connection timeout');
    expect(stale).not.toBeNull();
    expect(stale?.overview.stale).toBe(true);
    expect(stale?.onus.length).toBeGreaterThanOrEqual(1);
    expect(stale?.onus[0]?.stale).toBe(true);

    let calls = 0;
    const fn = async () => {
      calls++;
      await new Promise((r) => setTimeout(r, 25));
      return { ok: true };
    };
    const [a, b] = await Promise.all([
      coalesceOltPoll('192.0.2.99:80', fn),
      coalesceOltPoll('192.0.2.99:80', fn),
    ]);
    expect(calls).toBe(1);
    expect(a.ok).toBe(true);
    expect(b.ok).toBe(true);
  });

  it('moves visible dashboard sections up and down without trapping on hidden admin slot', async () => {
    const { moveVisibleSectionInOrder, moveOrderKeyInList } = await import('./components/dashboard.component');
    const base = ['metrics', 'license', 'operations', 'admin', 'olt-log'] as const;

    // Non-admin user: moving 'operations' down skips hidden 'admin' and swaps with 'olt-log'
    const afterDownNonAdmin = moveVisibleSectionInOrder(base, 'operations', 1, false);
    expect(afterDownNonAdmin).toEqual(['metrics', 'license', 'olt-log', 'admin', 'operations']);

    // Non-admin user: moving 'olt-log' back up skips hidden 'admin'
    const afterUpNonAdmin = moveVisibleSectionInOrder(afterDownNonAdmin, 'olt-log', -1, false);
    expect(afterUpNonAdmin).toEqual(['metrics', 'olt-log', 'license', 'admin', 'operations']);

    // Developer admin: moving 'operations' down swaps with visible 'admin'
    const afterDownAdmin = moveVisibleSectionInOrder(base, 'operations', 1, true);
    expect(afterDownAdmin).toEqual(['metrics', 'license', 'admin', 'operations', 'olt-log']);

    // Bounds check: moving first section up or last section down is a no-op
    expect(moveVisibleSectionInOrder(base, 'metrics', -1, false)).toEqual([...base]);
    expect(moveVisibleSectionInOrder(base, 'olt-log', 1, false)).toEqual([...base]);

    // OLT row up/down reordering
    const keys = ['olt:1', 'olt:2', 'device:3'];
    expect(moveOrderKeyInList(keys, 'olt:2', -1)).toEqual(['olt:2', 'olt:1', 'device:3']);
    expect(moveOrderKeyInList(keys, 'olt:2', 1)).toEqual(['olt:1', 'device:3', 'olt:2']);
    expect(moveOrderKeyInList(keys, 'olt:1', -1)).toEqual(keys);
  });
});
