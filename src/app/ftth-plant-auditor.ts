/* eslint-disable @typescript-eslint/no-explicit-any */

/**
 * FTTH Plant Model, Optical Loss Budget, Validation & Line Fault Auditor Engine
 * Compatible with .nexplant v4 schema and live OLT ONU telemetry.
 */

export const FIBRE_DB_PER_KM = 0.3;
export const SPLICE_DB = 0.1;
export const CONNECTOR_DB = 0.5;
export const DEFAULT_OLT_TX_DBM = 3.0;
export const ONU_SENSITIVITY_DBM = -27.0;
export const EXCESS_LOSS_WARN_DB = 3.5;

export interface FibreColourInfo {
  n: number;
  name: string;
  code: string;
  hex: string;
}

export const TIA598_COLOURS: FibreColourInfo[] = [
  { n: 1, name: 'Blue', code: 'BL', hex: '#2563EB' },
  { n: 2, name: 'Orange', code: 'OR', hex: '#F97316' },
  { n: 3, name: 'Green', code: 'GR', hex: '#16A34A' },
  { n: 4, name: 'Brown', code: 'BR', hex: '#92400E' },
  { n: 5, name: 'Slate', code: 'SL', hex: '#64748B' },
  { n: 6, name: 'White', code: 'WH', hex: '#F8FAFC' },
  { n: 7, name: 'Red', code: 'RD', hex: '#DC2626' },
  { n: 8, name: 'Black', code: 'BK', hex: '#111827' },
  { n: 9, name: 'Yellow', code: 'YL', hex: '#EAB308' },
  { n: 10, name: 'Violet', code: 'VI', hex: '#9333EA' },
  { n: 11, name: 'Rose', code: 'RS', hex: '#EC4899' },
  { n: 12, name: 'Aqua', code: 'AQ', hex: '#06B6D4' },
];

export const FBT_RATIOS = [5, 10, 15, 20, 25, 30, 40, 50] as const;
export const PLC_PORT_COUNTS = [2, 4, 8, 16, 32, 64] as const;

export interface DeviceKitBrand {
  key: string;
  label: string;
  accent: string;
  badgeText: string;
  defaultPorts: number;
  tech: 'EPON' | 'GPON' | 'XPON' | 'Router';
}

export const DEVICE_KIT_BRANDS: DeviceKitBrand[] = [
  { key: 'vsol', label: 'V-SOL', accent: '#0284c7', badgeText: 'VSOL', defaultPorts: 8, tech: 'XPON' },
  { key: 'bdcom', label: 'BDCOM', accent: '#1d4ed8', badgeText: 'BDCOM', defaultPorts: 8, tech: 'EPON' },
  { key: 'bdpon', label: 'BD-PON', accent: '#0ea5e9', badgeText: 'BDPON', defaultPorts: 8, tech: 'EPON' },
  { key: 'cdata', label: 'C-DATA', accent: '#ea580c', badgeText: 'CDATA', defaultPorts: 8, tech: 'GPON' },
  { key: 'corelink', label: 'CoreLink', accent: '#0369a1', badgeText: 'CORELINK', defaultPorts: 8, tech: 'EPON' },
  { key: 'dbc', label: 'DBC / DBcone', accent: '#4338ca', badgeText: 'DBC', defaultPorts: 8, tech: 'EPON' },
  { key: 'hsgq', label: 'HSGQ', accent: '#dc2626', badgeText: 'HSGQ', defaultPorts: 8, tech: 'GPON' },
  { key: 'aveis', label: 'AVEIS', accent: '#0284c7', badgeText: 'AVEIS', defaultPorts: 8, tech: 'XPON' },
  { key: 'syrotech', label: 'Syrotech', accent: '#2563eb', badgeText: 'SYRO', defaultPorts: 8, tech: 'XPON' },
  { key: 'mikrotik', label: 'MikroTik', accent: '#334155', badgeText: 'MTK', defaultPorts: 8, tech: 'Router' },
  { key: 'ecom', label: 'ECOM', accent: '#16a34a', badgeText: 'ECOM', defaultPorts: 8, tech: 'XPON' },
  { key: 'lightx', label: 'LIGHTX', accent: '#2563eb', badgeText: 'LIGHTX', defaultPorts: 8, tech: 'EPON' },
  { key: 'optilink', label: 'OptiLink', accent: '#0891b2', badgeText: 'OPTI', defaultPorts: 8, tech: 'GPON' },
  { key: 'huawei', label: 'Huawei', accent: '#b91c1c', badgeText: 'HUAWEI', defaultPorts: 16, tech: 'GPON' },
  { key: 'richerlink', label: 'RicherLink', accent: '#7c3aed', badgeText: 'RICHER', defaultPorts: 8, tech: 'GPON' },
  { key: 'tbs', label: 'TBS', accent: '#0f766e', badgeText: 'TBS', defaultPorts: 4, tech: 'EPON' },
  { key: 'airmedia', label: 'AirMedia', accent: '#dc2626', badgeText: 'AIRM', defaultPorts: 8, tech: 'EPON' },
];

export type PlantNodeType = 'olt' | 'tj' | 'pole' | 'onu';
export type GlandSide = 'LEFT' | 'RIGHT' | 'TOP' | 'BOTTOM';
export type JoinMethod = 'SPLICE' | 'CONNECTOR';
export type SplitterKind = 'PLC' | 'FBT';

export interface PlantSplitter {
  id: string;
  name?: string;
  kind: SplitterKind;
  ports: number; // 2,4,8,16,32,64 for PLC; 2 for FBT
  primaryPct?: number; // e.g., 10 for 10/90 FBT
  ratio?: string; // legacy UI label e.g. '1:8' or 'FBT 10/90'
  pon?: string;
  mirrored?: boolean;
  x?: number;
  y?: number;
}

export type PlantEndpoint =
  | { kind: 'Core'; cableId: string; core: number }
  | { kind: 'SplitterIn'; splitterId: string }
  | { kind: 'SplitterOut'; splitterId: string; port: number }
  | { kind: 'Pon'; oltId: string; ponPort: number }
  | { kind: 'Onu'; onuId: string };

export interface PlantJoin {
  id: string;
  a: PlantEndpoint;
  b: PlantEndpoint;
  method: JoinMethod;
  note?: string;
}

export interface PlantOnuMeta {
  k?: string;
  id?: string;
  ponPort?: string;
  mac?: string;
  sn?: string;
  name?: string;
  rx?: string;
  tx?: string;
  distance?: string;
  status?: string;
  disconnectReason?: string;
  disconnectCount?: number;
}

export interface PlantNode {
  id: string;
  type: PlantNodeType;
  name: string;
  lat: number;
  lng: number;
  belongsTo?: string;
  brand?: string;
  kitKey?: string;
  ponPorts?: number;
  txDbm?: number;
  notes?: string;
  splitters?: PlantSplitter[];
  joins?: PlantJoin[];
  splices?: { inCore: number; outCore: number; cableId?: string; note?: string }[];
  glands?: Record<string, GlandSide>;
  onuMeta?: PlantOnuMeta | null;
}

export interface PlantCable {
  id: string;
  fromId: string;
  toId: string;
  points: [number, number][];
  meters?: number;
  cores?: string | number;
  perTube?: number;
  slackM?: Record<string, number>;
  name?: string;
  notes?: string;
  color?: string;
}

export interface PlantDocument {
  format?: 'nexolt-plant';
  version?: number;
  mac: string;
  name: string;
  brand?: string;
  ip?: string;
  ponPorts?: number;
  defaultTxDbm?: number;
  isDemo?: boolean;
  updatedAt?: number;
  nodes: PlantNode[];
  cables: PlantCable[];
  deleted?: Record<string, number>;
}

export interface OpticalHop {
  step: number;
  nodeId: string;
  nodeName: string;
  nodeType: PlantNodeType;
  label: string;
  inDbm: number | null;
  lossDb: number;
  outDbm: number | null;
  detail: string;
}

export interface NodeOpticalAudit {
  nodeId: string;
  mode: 'exact' | 'topology' | 'unconnected';
  inDbm: number | null;
  outDbm: number | null;
  minOutDbm: number | null;
  maxOutDbm: number | null;
  totalLossDb: number | null;
  splitterInDbm: Record<string, number | null>;
  splitterOutDbm: Record<string, Record<number, number | null>>;
  joinLevels: Record<string, { aDbm: number | null; bDbm: number | null; lossDb: number }>;
  pathHops: OpticalHop[];
  upstreamOltId?: string;
  upstreamPon?: number;
  distanceFromOltM?: number;
}

export interface OnuAuditFinding {
  nodeId: string;
  nodeName: string;
  mac: string;
  ponPort: string;
  status: 'ok' | 'fault' | 'weak' | 'budget_deficit' | 'open_path' | 'flap' | 'power' | 'unlinked';
  severity: 'ok' | 'warn' | 'critical';
  short: string;
  reason: string;
  originNodeId: string;
  originNodeName: string;
  originCableId?: string;
  originText: string;
  predictedRxDbm: number | null;
  liveRxDbm: number | null;
  marginDb: number | null;
  excessLossDb: number | null;
  distanceFromOltM: number | null;
  oltRangingM: number | null;
  hops: OpticalHop[];
}

export interface PlantAuditReport {
  nodeAudit: Map<string, NodeOpticalAudit>;
  cableAudit: Map<string, { inDbm: number | null; outDbm: number | null; lossDb: number; meters: number; slackM: number; fault?: { severity: 'warn' | 'critical'; reason: string } }>;
  nodeFaults: Map<string, { severity: 'warn' | 'critical'; label: string; reason: string; originText: string }>;
  findings: OnuAuditFinding[];
  healthyCount: number;
  faultCount: number;
  warnCount: number;
}

export function normalizeBrandKey(brand: string | undefined | null): string {
  const raw = String(brand || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  if (!raw) return 'vsol';
  if (raw.includes('vsol')) return 'vsol';
  if (raw.includes('bdpon')) return 'bdpon';
  if (raw.includes('bdcom')) return 'bdcom';
  if (raw.includes('cdata')) return 'cdata';
  if (raw.includes('corelink')) return 'corelink';
  if (raw.includes('dbcone') || raw.startsWith('dbc')) return 'dbc';
  if (raw.includes('hsgq')) return 'hsgq';
  if (raw.includes('aveis')) return 'aveis';
  if (raw.includes('syrotech')) return 'syrotech';
  if (raw.includes('mikrotik')) return 'mikrotik';
  if (raw.includes('ecom')) return 'ecom';
  if (raw.includes('lightx')) return 'lightx';
  if (raw.includes('optilink')) return 'optilink';
  if (raw.includes('huawei')) return 'huawei';
  if (raw.includes('richer')) return 'richerlink';
  if (raw.startsWith('tbs')) return 'tbs';
  if (raw.includes('airmedia')) return 'airmedia';
  return 'vsol';
}

export function defaultPerTube(cores: number): number {
  return cores <= 12 ? Math.max(1, cores) : 12;
}

export function parseCoreCount(cores: string | number | undefined): number {
  if (typeof cores === 'number' && Number.isFinite(cores) && cores > 0) return Math.round(cores);
  const n = parseInt(String(cores || '12'), 10);
  return Number.isFinite(n) && n > 0 ? n : 12;
}

export function getFibreColour(core1Based: number, perTube = 12): { tube: FibreColourInfo; fibre: FibreColourInfo; label: string } {
  const safeCore = Math.max(1, Math.round(core1Based));
  const safePerTube = Math.max(1, Math.round(perTube));
  const tubeIdx = Math.floor((safeCore - 1) / safePerTube) % 12;
  const fibIdx = (safeCore - 1) % safePerTube % 12;
  const tube = TIA598_COLOURS[tubeIdx] || TIA598_COLOURS[0]!;
  const fibre = TIA598_COLOURS[fibIdx] || TIA598_COLOURS[0]!;
  const label = safePerTube < safeCore || safeCore > 12 ? `#${safeCore} ${tube.code}/${fibre.code}` : `#${safeCore} ${fibre.code}`;
  return { tube, fibre, label };
}

export function geoDistanceMeters(a: [number, number], b: [number, number]): number {
  const R = 6371000;
  const rad = Math.PI / 180;
  const dLat = (b[0] - a[0]) * rad;
  const dLng = (b[1] - a[1]) * rad;
  const s =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(a[0] * rad) * Math.cos(b[0] * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(s), Math.sqrt(1 - s));
}

export function pathLengthMeters(points: [number, number][] | undefined): number {
  if (!Array.isArray(points) || points.length < 2) return 0;
  let total = 0;
  for (let i = 1; i < points.length; i++) {
    const p1 = points[i - 1];
    const p2 = points[i];
    if (p1 && p2) total += geoDistanceMeters(p1, p2);
  }
  return total;
}

export function parseSplitterSpec(sp: Partial<PlantSplitter>): PlantSplitter {
  const ratioStr = String(sp.ratio || '').trim();
  const kind: SplitterKind = sp.kind === 'FBT' || /^fbt/i.test(ratioStr) ? 'FBT' : 'PLC';
  let ports = Number(sp.ports || 0);
  let primaryPct = Number(sp.primaryPct || 0);

  if (kind === 'FBT') {
    const m = ratioStr.match(/(\d{1,2})\s*\/\s*(\d{1,2})/);
    if (m && !primaryPct) primaryPct = Number(m[1]);
    if (!primaryPct || primaryPct <= 0 || primaryPct >= 100) primaryPct = 10;
    ports = 2;
  } else {
    if (!ports) {
      const m = ratioStr.match(/1\s*:\s*(\d+)/);
      ports = m ? Number(m[1]) : 8;
    }
    if (!ports || ports < 2) ports = 8;
  }

  return {
    id: sp.id || `sp_${Math.random().toString(36).slice(2, 8)}`,
    name: sp.name || (kind === 'FBT' ? `FBT ${primaryPct}/${100 - primaryPct}` : `PLC 1:${ports}`),
    kind,
    ports,
    primaryPct: kind === 'FBT' ? primaryPct : undefined,
    ratio: sp.ratio || (kind === 'FBT' ? `FBT ${primaryPct}/${100 - primaryPct}` : `1:${ports}`),
    pon: sp.pon,
    mirrored: Boolean(sp.mirrored),
    x: sp.x,
    y: sp.y,
  };
}

export function splitterPortLossDb(splitter: Partial<PlantSplitter>, port1Based = 1): number {
  const sp = parseSplitterSpec(splitter);
  if (sp.kind === 'FBT') {
    const p1 = sp.primaryPct || 10;
    const pct = port1Based === 1 ? p1 : 100 - p1;
    return Number((10 * Math.log10(100 / Math.max(pct, 0.1)) + 0.35).toFixed(2));
  }
  switch (sp.ports) {
    case 2:
      return 4.0;
    case 4:
      return 7.3;
    case 8:
      return 10.5;
    case 16:
      return 13.7;
    case 32:
      return 17.1;
    case 64:
      return 20.5;
    default:
      return Number((10 * Math.log10(Math.max(2, sp.ports)) + 1.5).toFixed(2));
  }
}

export function cableLossDb(cable: PlantCable): number {
  const len = Number(cable.meters) > 0 ? Number(cable.meters) : pathLengthMeters(cable.points);
  const slack = Object.values(cable.slackM || {}).reduce((acc, v) => acc + Math.max(0, Number(v) || 0), 0);
  return ((len + slack) / 1000) * FIBRE_DB_PER_KM;
}

export function oneDecimal(v: number): string {
  return `${Number(v).toFixed(1)}`;
}

export function endpointKey(ep: PlantEndpoint): string {
  switch (ep.kind) {
    case 'Core':
      return `Core:${ep.cableId}:${ep.core}`;
    case 'SplitterIn':
      return `SpIn:${ep.splitterId}`;
    case 'SplitterOut':
      return `SpOut:${ep.splitterId}:${ep.port}`;
    case 'Pon':
      return `Pon:${ep.oltId}:${ep.ponPort}`;
    case 'Onu':
      return `Onu:${ep.onuId}`;
  }
}

/**
 * Validates whether two endpoints inside a TJ box or OLT/ONU can be joined.
 * Mirrors BoxWords.joinProblem(plant, a, b) from Kotlin source.
 */
export function joinProblem(_plant: PlantDocument, a: PlantEndpoint, b: PlantEndpoint): string | null {
  if (endpointKey(a) === endpointKey(b)) {
    return 'Cannot join a port or fiber core to itself';
  }
  const spA = a.kind === 'SplitterIn' || a.kind === 'SplitterOut' ? a.splitterId : null;
  const spB = b.kind === 'SplitterIn' || b.kind === 'SplitterOut' ? b.splitterId : null;
  if (spA && spA === spB) {
    return "A splitter's ports cannot be joined to each other";
  }
  if (a.kind === 'SplitterOut' && b.kind === 'SplitterOut') {
    return "Two splitter outputs cannot be joined: an output goes to a fibre or another splitter's input";
  }
  if (a.kind === 'SplitterIn' && b.kind === 'SplitterIn') {
    return "Two splitter inputs cannot be joined: an input is fed from a fibre or another splitter's output";
  }
  if (a.kind === 'Pon' && b.kind === 'Pon') {
    return 'Two PON ports cannot be joined directly';
  }
  if (a.kind === 'Onu' && b.kind === 'Onu') {
    return 'Two ONU drop ports cannot be joined directly';
  }
  if (a.kind === 'Core' && b.kind === 'Core' && a.cableId === b.cableId) {
    return 'Two cores of the same cable cannot be joined (loopback)';
  }
  return null;
}

export function describeEndpoint(plant: PlantDocument, ep: PlantEndpoint): string {
  switch (ep.kind) {
    case 'Pon': {
      const olt = plant.nodes.find((n) => n.id === ep.oltId);
      return `${olt?.name || 'OLT'} PON${ep.ponPort}`;
    }
    case 'Core': {
      const cab = plant.cables.find((c) => c.id === ep.cableId);
      const cnt = parseCoreCount(cab?.cores);
      const col = getFibreColour(ep.core, cab?.perTube || defaultPerTube(cnt));
      return `${cab?.name || `${cnt}F`} ${col.label}`;
    }
    case 'SplitterIn': {
      const owner = plant.nodes.find((n) => (n.splitters || []).some((s) => s.id === ep.splitterId));
      const sp = owner?.splitters?.find((s) => s.id === ep.splitterId);
      return `${sp?.name || sp?.ratio || 'Splitter'} IN`;
    }
    case 'SplitterOut': {
      const owner = plant.nodes.find((n) => (n.splitters || []).some((s) => s.id === ep.splitterId));
      const sp = owner?.splitters?.find((s) => s.id === ep.splitterId);
      return `${sp?.name || sp?.ratio || 'Splitter'} OUT #${ep.port}`;
    }
    case 'Onu': {
      const onu = plant.nodes.find((n) => n.id === ep.onuId);
      return `${onu?.name || 'ONU'} RX Port`;
    }
  }
}

export function straightThroughPlan(
  box: PlantNode,
  cableA: PlantCable,
  cableB: PlantCable,
): PlantJoin[] {
  const existing = new Set<string>();
  for (const j of box.joins || []) {
    existing.add(endpointKey(j.a));
    existing.add(endpointKey(j.b));
  }
  const n = Math.min(parseCoreCount(cableA.cores), parseCoreCount(cableB.cores));
  const out: PlantJoin[] = [];
  for (let core = 1; core <= n; core++) {
    const a: PlantEndpoint = { kind: 'Core', cableId: cableA.id, core };
    const b: PlantEndpoint = { kind: 'Core', cableId: cableB.id, core };
    if (existing.has(endpointKey(a)) || existing.has(endpointKey(b))) continue;
    out.push({
      id: `st_${cableA.id}_${cableB.id}_${core}`,
      a,
      b,
      method: 'SPLICE',
      note: 'Straight-through',
    });
  }
  return out;
}

/**
 * Repairs orphaned references, invalid splitter specs, and missing cable lengths.
 */
export function repairPlantIntegrity(raw: PlantDocument): PlantDocument {
  const doc: PlantDocument = {
    ...raw,
    format: 'nexolt-plant',
    version: 4,
    defaultTxDbm: Number.isFinite(Number(raw.defaultTxDbm)) ? Number(raw.defaultTxDbm) : DEFAULT_OLT_TX_DBM,
    nodes: [],
    cables: [],
    deleted: { ...(raw.deleted || {}) },
  };
  const nodeIds = new Set<string>();
  for (const n of raw.nodes || []) {
    if (!n || !n.id || nodeIds.has(n.id)) continue;
    if (!Number.isFinite(Number(n.lat)) || !Number.isFinite(Number(n.lng))) continue;
    nodeIds.add(n.id);
    const normSplitters = Array.isArray(n.splitters) ? n.splitters.map(parseSplitterSpec) : undefined;
    doc.nodes.push({
      ...n,
      lat: Number(n.lat),
      lng: Number(n.lng),
      splitters: normSplitters,
      joins: Array.isArray(n.joins) ? [...n.joins] : n.type === 'tj' || n.type === 'olt' ? [] : undefined,
    });
  }

  const cabIds = new Set<string>();
  const validCabCoreMap = new Map<string, number>();
  for (const c of raw.cables || []) {
    if (!c || !c.id || cabIds.has(c.id)) continue;
    if (!nodeIds.has(c.fromId) || !nodeIds.has(c.toId) || c.fromId === c.toId) continue;
    if (!Array.isArray(c.points) || c.points.length < 2) continue;
    cabIds.add(c.id);
    const cores = parseCoreCount(c.cores);
    validCabCoreMap.set(c.id, cores);
    const meters = Number(c.meters) > 0 ? Number(c.meters) : pathLengthMeters(c.points);
    doc.cables.push({
      ...c,
      meters,
      perTube: c.perTube || defaultPerTube(cores),
    });
  }

  const splitterIds = new Set<string>();
  for (const n of doc.nodes) {
    for (const s of n.splitters || []) splitterIds.add(s.id);
  }

  const isEndpointValid = (ep: PlantEndpoint): boolean => {
    if (!ep) return false;
    switch (ep.kind) {
      case 'Core': {
        const cnt = validCabCoreMap.get(ep.cableId);
        return cnt !== undefined && ep.core >= 1 && ep.core <= cnt;
      }
      case 'SplitterIn':
        return splitterIds.has(ep.splitterId);
      case 'SplitterOut': {
        const owner = doc.nodes.find((n) => (n.splitters || []).some((s) => s.id === ep.splitterId));
        const sp = owner?.splitters?.find((s) => s.id === ep.splitterId);
        return !!sp && ep.port >= 1 && ep.port <= sp.ports;
      }
      case 'Pon':
        return nodeIds.has(ep.oltId) && ep.ponPort >= 1;
      case 'Onu':
        return nodeIds.has(ep.onuId);
    }
  };

  for (const n of doc.nodes) {
    if (!Array.isArray(n.joins)) continue;
    n.joins = n.joins.filter((j) => j && isEndpointValid(j.a) && isEndpointValid(j.b) && !joinProblem(doc, j.a, j.b));
  }

  return doc;
}

export function exportNexplantJson(plant: PlantDocument): string {
  const repaired = repairPlantIntegrity(plant);
  return JSON.stringify(repaired, null, 2);
}

export function importNexplantJson(jsonText: string): PlantDocument {
  const parsed = JSON.parse(jsonText);
  if (!parsed || !Array.isArray(parsed.nodes)) {
    throw new Error('Invalid .nexplant or FTTH plant JSON file');
  }
  const nodes: PlantNode[] = parsed.nodes.map((n: any) => {
    const rawKind = String(n.kind || n.type || 'tj').toUpperCase();
    const type: PlantNodeType =
      rawKind === 'OLT' ? 'olt' : rawKind === 'POLE' ? 'pole' : rawKind === 'CUSTOMER' || rawKind === 'ONU' ? 'onu' : 'tj';
    return {
      ...n,
      type,
      name: String(n.name || type.toUpperCase()),
      lat: Number(n.lat),
      lng: Number(n.lng),
    };
  });
  const cables: PlantCable[] = Array.isArray(parsed.cables)
    ? parsed.cables.map((c: any) => ({
        ...c,
        cores: typeof c.cores === 'number' ? `${c.cores}F` : c.cores || '12F',
      }))
    : [];
  return repairPlantIntegrity({
    ...parsed,
    mac: parsed.oltMac || parsed.mac || 'OL:T0:00:00:00:01',
    name: parsed.oltName || parsed.name || 'OLT',
    nodes,
    cables,
  });
}

function parseNumDbm(raw: unknown): number | null {
  if (raw === null || raw === undefined) return null;
  const s = String(raw).trim();
  if (!s || /^n\/?a$/i.test(s) || /^not\s*supported$/i.test(s)) return null;
  const m = s.match(/-?\d+(?:\.\d+)?/);
  if (!m) return null;
  const v = Number(m[0]);
  return Number.isFinite(v) && v >= -60 && v <= 20 ? v : null;
}

function parseDistM(raw: unknown): number | null {
  if (raw === null || raw === undefined) return null;
  const s = String(raw).trim();
  if (!s || /^n\/?a$/i.test(s) || /unsupported/i.test(s)) return null;
  const km = s.match(/(\d+(?:\.\d+)?)\s*km/i);
  if (km) return Number(km[1]) * 1000;
  const m = s.match(/(\d+(?:\.\d+)?)\s*m\b/i) || s.match(/^(\d+(?:\.\d+)?)$/);
  if (m) return Number(m[1]);
  return null;
}

/**
 * Full Optical Auditor:
 * 1) Solves exact light propagation across PON -> Core -> Splice/Connector -> Splitter -> Core -> ONU
 * 2) Falls back gracefully with topology estimate for boxes/cables not yet manually core-spliced
 * 3) Pinpoints open fiber breaks, excess attenuation, budget deficit, LOS fiber cuts, power-off, and laser flap
 */
export function auditPlantOpticalNetwork(
  plantInput: PlantDocument,
  liveOnus: (PlantOnuMeta & { signalStatus?: string })[] = [],
  rxHistory?: Map<string, { rx: number | null; status: string; ts: number }[]>,
): PlantAuditReport {
  const plant = repairPlantIntegrity(plantInput);
  const nodeById = new Map(plant.nodes.map((n) => [n.id, n]));
  const cabById = new Map(plant.cables.map((c) => [c.id, c]));

  // Live ONU lookup helper
  const findLive = (n: PlantNode): (PlantOnuMeta & { signalStatus?: string }) | null => {
    if (n.type !== 'onu') return null;
    const m = n.onuMeta;
    if (!m && !liveOnus.length) return null;
    const normMac = (v: string | undefined) => String(v || '').toLowerCase().replace(/[^0-9a-f]/g, '');
    const mMac = normMac(m?.mac);
    const hit = liveOnus.find(
      (o) =>
        (mMac && normMac(o.mac) === mMac) ||
        (m?.k && String(o.k) === String(m.k)) ||
        (m?.id && o.id === m.id),
    );
    return hit || m || null;
  };

  // --- Phase 1: Exact Endpoint-Graph Light Propagation (if explicit joins exist) ---
  // We key cores by `CoreAt:<nodeId>:<cableId>:<core>` so each end of a cable shows exact TX vs RX after cable attenuation.
  const epPower = new Map<string, { dbm: number; oltId: string; pon: number; hops: OpticalHop[] }>();
  const queue: { key: string; nodeId: string; ep: PlantEndpoint }[] = [];

  const scopedKey = (nodeId: string, ep: PlantEndpoint): string =>
    ep.kind === 'Core' ? `CoreAt:${nodeId}:${ep.cableId}:${ep.core}` : endpointKey(ep);

  for (const n of plant.nodes) {
    if (n.type !== 'olt') continue;
    const ports = Math.max(1, n.ponPorts || plant.ponPorts || 8);
    const tx = Number.isFinite(Number(n.txDbm)) ? Number(n.txDbm) : (plant.defaultTxDbm ?? DEFAULT_OLT_TX_DBM);
    for (let p = 1; p <= ports; p++) {
      const ep: PlantEndpoint = { kind: 'Pon', oltId: n.id, ponPort: p };
      const k = scopedKey(n.id, ep);
      epPower.set(k, {
        dbm: tx,
        oltId: n.id,
        pon: p,
        hops: [
          {
            step: 1,
            nodeId: n.id,
            nodeName: n.name,
            nodeType: 'olt',
            label: `OLT PON${p} TX`,
            inDbm: tx,
            lossDb: 0,
            outDbm: tx,
            detail: `Laser TX ${tx.toFixed(1)} dBm`,
          },
        ],
      });
      queue.push({ key: k, nodeId: n.id, ep });
    }
  }

  let safety = 0;
  while (queue.length > 0 && safety < 10000) {
    safety++;
    const cur = queue.shift()!;
    const curState = epPower.get(cur.key);
    if (!curState) continue;

    // 1) Traverse any joins inside the current node involving cur.ep
    const curNode = nodeById.get(cur.nodeId);
    if (curNode) {
      for (const j of curNode.joins || []) {
        const ka = endpointKey(j.a);
        const kb = endpointKey(j.b);
        const curFlat = endpointKey(cur.ep);
        const matchOther = ka === curFlat ? j.b : kb === curFlat ? j.a : null;
        if (!matchOther) continue;
        const loss = j.method === 'CONNECTOR' ? CONNECTOR_DB : SPLICE_DB;
        const nextDbm = Number((curState.dbm - loss).toFixed(2));
        const okKey = scopedKey(curNode.id, matchOther);
        const prev = epPower.get(okKey);
        if (!prev || nextDbm > prev.dbm + 0.01) {
          epPower.set(okKey, {
            dbm: nextDbm,
            oltId: curState.oltId,
            pon: curState.pon,
            hops: [
              ...curState.hops,
              {
                step: curState.hops.length + 1,
                nodeId: curNode.id,
                nodeName: curNode.name,
                nodeType: curNode.type,
                label: `${curNode.name} (${j.method === 'CONNECTOR' ? 'Connector' : 'Splice'})`,
                inDbm: curState.dbm,
                lossDb: loss,
                outDbm: nextDbm,
                detail: `${describeEndpoint(plant, cur.ep)} → ${describeEndpoint(plant, matchOther)} (-${loss.toFixed(1)} dB)`,
              },
            ],
          });
          queue.push({ key: okKey, nodeId: curNode.id, ep: matchOther });
        }
      }
    }

    // 2) If cur is a SplitterIn, fan out to all SplitterOut ports inside the owner node
    if (cur.ep.kind === 'SplitterIn') {
      const spId = cur.ep.splitterId;
      const owner = plant.nodes.find((n) => (n.splitters || []).some((s) => s.id === spId));
      const sp = owner?.splitters?.find((s) => s.id === spId);
      if (owner && sp) {
        for (let port = 1; port <= sp.ports; port++) {
          const loss = splitterPortLossDb(sp, port);
          const nextDbm = Number((curState.dbm - loss).toFixed(2));
          const outEp: PlantEndpoint = { kind: 'SplitterOut', splitterId: sp.id, port };
          const outKey = scopedKey(owner.id, outEp);
          const prev = epPower.get(outKey);
          if (!prev || nextDbm > prev.dbm + 0.01) {
            epPower.set(outKey, {
              dbm: nextDbm,
              oltId: curState.oltId,
              pon: curState.pon,
              hops: [
                ...curState.hops,
                {
                  step: curState.hops.length + 1,
                  nodeId: owner.id,
                  nodeName: owner.name,
                  nodeType: owner.type,
                  label: `${sp.name || sp.ratio} Port #${port}`,
                  inDbm: curState.dbm,
                  lossDb: loss,
                  outDbm: nextDbm,
                  detail: `IN ${curState.dbm.toFixed(1)} dBm → Splitter (-${loss.toFixed(1)} dB) → OUT ${nextDbm.toFixed(1)} dBm`,
                },
              ],
            });
            queue.push({ key: outKey, nodeId: owner.id, ep: outEp });
          }
        }
      }
    }

    // 3) If cur is a Core at cur.nodeId, propagate across the physical cable to the far-end node (with cable + slack loss)
    if (cur.ep.kind === 'Core') {
      const cab = cabById.get(cur.ep.cableId);
      if (cab) {
        const farNodeId = cab.fromId === cur.nodeId ? cab.toId : cab.toId === cur.nodeId ? cab.fromId : '';
        const farNode = farNodeId ? nodeById.get(farNodeId) : undefined;
        if (farNode) {
          const meters = Number(cab.meters) > 0 ? Number(cab.meters) : pathLengthMeters(cab.points);
          const loss = Number(cableLossDb(cab).toFixed(2));
          const farDbm = Number((curState.dbm - loss).toFixed(2));
          const farKey = scopedKey(farNode.id, cur.ep);
          const prevFar = epPower.get(farKey);
          if (!prevFar || farDbm > prevFar.dbm + 0.01) {
            epPower.set(farKey, {
              dbm: farDbm,
              oltId: curState.oltId,
              pon: curState.pon,
              hops: [
                ...curState.hops,
                {
                  step: curState.hops.length + 1,
                  nodeId: farNode.id,
                  nodeName: farNode.name,
                  nodeType: farNode.type,
                  label: `${cab.name || `${parseCoreCount(cab.cores)}F`} Core #${cur.ep.core}`,
                  inDbm: curState.dbm,
                  lossDb: loss,
                  outDbm: farDbm,
                  detail: `${Math.round(meters)} m @ 0.3 dB/km (-${loss.toFixed(2)} dB) → Arrives ${farDbm.toFixed(1)} dBm`,
                },
              ],
            });
            queue.push({ key: farKey, nodeId: farNode.id, ep: cur.ep });
          }
        }
      }
    }
  }

  // --- Phase 2: Shortest Optical Path Tree from OLTs (Topology + Splitter Estimation) ---
  const adj = new Map<string, { to: string; cab: PlantCable; lenM: number; lossDb: number }[]>();
  for (const n of plant.nodes) adj.set(n.id, []);
  for (const c of plant.cables) {
    const lenM = Number(c.meters) > 0 ? Number(c.meters) : pathLengthMeters(c.points);
    const lossDb = Number(cableLossDb(c).toFixed(2));
    adj.get(c.fromId)?.push({ to: c.toId, cab: c, lenM, lossDb });
    adj.get(c.toId)?.push({ to: c.fromId, cab: c, lenM, lossDb });
  }

  interface TopoState {
    inDbm: number;
    outDbm: number;
    minOutDbm: number;
    maxOutDbm: number;
    distM: number;
    parentId?: string;
    viaCab?: PlantCable;
    oltId: string;
    hops: OpticalHop[];
  }
  const topo = new Map<string, TopoState>();
  const tq: string[] = [];

  for (const n of plant.nodes) {
    if (n.type === 'olt') {
      const tx = Number.isFinite(Number(n.txDbm)) ? Number(n.txDbm) : (plant.defaultTxDbm ?? DEFAULT_OLT_TX_DBM);
      topo.set(n.id, {
        inDbm: tx,
        outDbm: tx,
        minOutDbm: tx,
        maxOutDbm: tx,
        distM: 0,
        oltId: n.id,
        hops: [
          {
            step: 1,
            nodeId: n.id,
            nodeName: n.name,
            nodeType: 'olt',
            label: `${n.name} Laser TX`,
            inDbm: tx,
            lossDb: 0,
            outDbm: tx,
            detail: `OLT PON TX ${tx.toFixed(1)} dBm`,
          },
        ],
      });
      tq.push(n.id);
    }
  }

  while (tq.length) {
    tq.sort((a, b) => (topo.get(a)?.distM ?? 1e12) - (topo.get(b)?.distM ?? 1e12));
    const u = tq.shift()!;
    const uSt = topo.get(u)!;
    for (const edge of adj.get(u) || []) {
      const nextDist = uSt.distM + edge.lenM;
      const existing = topo.get(edge.to);
      if (existing && existing.distM <= nextDist) continue;
      const targetNode = nodeById.get(edge.to);
      if (!targetNode) continue;

      const arriveDbm = Number((uSt.outDbm - edge.lossDb - SPLICE_DB).toFixed(2));
      const cableHop: OpticalHop = {
        step: uSt.hops.length + 1,
        nodeId: edge.to,
        nodeName: targetNode.name,
        nodeType: targetNode.type,
        label: `${edge.cab.name || `${parseCoreCount(edge.cab.cores)}F`} (${Math.round(edge.lenM)} m)`,
        inDbm: uSt.outDbm,
        lossDb: Number((edge.lossDb + SPLICE_DB).toFixed(2)),
        outDbm: arriveDbm,
        detail: `${Math.round(edge.lenM)} m @ 0.3 dB/km (-${edge.lossDb.toFixed(2)} dB) + Splice (-${SPLICE_DB} dB)`,
      };

      let nodeOutDbm = arriveDbm;
      let minOut = arriveDbm;
      let maxOut = arriveDbm;
      const extraHops: OpticalHop[] = [];

      if (targetNode.type === 'tj' && (targetNode.splitters || []).length > 0) {
        const sp = targetNode.splitters![0]!;
        const p1Loss = splitterPortLossDb(sp, 1);
        const pLastLoss = splitterPortLossDb(sp, sp.ports);
        nodeOutDbm = Number((arriveDbm - p1Loss).toFixed(2));
        minOut = Number((arriveDbm - Math.max(p1Loss, pLastLoss)).toFixed(2));
        maxOut = Number((arriveDbm - Math.min(p1Loss, pLastLoss)).toFixed(2));
        extraHops.push({
          step: uSt.hops.length + 2,
          nodeId: targetNode.id,
          nodeName: targetNode.name,
          nodeType: 'tj',
          label: `${targetNode.name} (${sp.name || sp.ratio})`,
          inDbm: arriveDbm,
          lossDb: p1Loss,
          outDbm: nodeOutDbm,
          detail: `Box IN ${arriveDbm.toFixed(1)} dBm → ${sp.name || sp.ratio} (-${p1Loss.toFixed(1)} dB) → OUT ${nodeOutDbm.toFixed(1)} dBm`,
        });
      }

      topo.set(edge.to, {
        inDbm: arriveDbm,
        outDbm: nodeOutDbm,
        minOutDbm: minOut,
        maxOutDbm: maxOut,
        distM: nextDist,
        parentId: u,
        viaCab: edge.cab,
        oltId: uSt.oltId,
        hops: [...uSt.hops, cableHop, ...extraHops],
      });
      tq.push(edge.to);
    }
  }

  // --- Phase 3: Build Per-Node & Per-Cable Audit + ONU Findings ---
  const nodeAudit = new Map<string, NodeOpticalAudit>();
  const cableAudit = new Map<string, { inDbm: number | null; outDbm: number | null; lossDb: number; meters: number; slackM: number; fault?: { severity: 'warn' | 'critical'; reason: string } }>();
  const nodeFaults = new Map<string, { severity: 'warn' | 'critical'; label: string; reason: string; originText: string }>();

  for (const n of plant.nodes) {
    const tSt = topo.get(n.id);
    const spIn: Record<string, number | null> = {};
    const spOut: Record<string, Record<number, number | null>> = {};
    const joinLevels: Record<string, { aDbm: number | null; bDbm: number | null; lossDb: number }> = {};

    let bestExactIn: { dbm: number; oltId: string; pon: number; hops: OpticalHop[] } | null = null;
    for (const c of plant.cables) {
      if (c.fromId !== n.id && c.toId !== n.id) continue;
      const cnt = parseCoreCount(c.cores);
      for (let core = 1; core <= cnt; core++) {
        const epState = epPower.get(scopedKey(n.id, { kind: 'Core', cableId: c.id, core }));
        if (epState && (!bestExactIn || epState.dbm > bestExactIn.dbm)) {
          bestExactIn = epState;
        }
      }
    }
    const directOnu = n.type === 'onu' ? epPower.get(endpointKey({ kind: 'Onu', onuId: n.id })) ?? null : null;

    for (const j of n.joins || []) {
      const stA = epPower.get(scopedKey(n.id, j.a));
      const stB = epPower.get(scopedKey(n.id, j.b));
      const loss = j.method === 'CONNECTOR' ? CONNECTOR_DB : SPLICE_DB;
      const pA = stA?.dbm ?? null;
      const pB = stB?.dbm ?? null;
      const inVal = pA !== null ? pA : pB !== null ? pB : tSt?.inDbm ?? null;
      const outVal = inVal !== null ? Number((inVal - loss).toFixed(2)) : null;
      joinLevels[j.id] = { aDbm: inVal, bDbm: outVal, lossDb: loss };
      if (!directOnu && stA && (!bestExactIn || stA.dbm > bestExactIn.dbm)) bestExactIn = stA;
    }

    if (directOnu) {
      bestExactIn = directOnu;
    }

    const boxIn = bestExactIn?.dbm ?? tSt?.inDbm ?? null;
    let minSpOut: number | null = null;
    let maxSpOut: number | null = null;
    for (const sp of n.splitters || []) {
      const exactSp = epPower.get(endpointKey({ kind: 'SplitterIn', splitterId: sp.id }));
      const spInDbm = exactSp?.dbm ?? boxIn;
      spIn[sp.id] = spInDbm;
      spOut[sp.id] = {};
      for (let p = 1; p <= sp.ports; p++) {
        const loss = splitterPortLossDb(sp, p);
        const outVal = spInDbm !== null ? Number((spInDbm - loss).toFixed(2)) : null;
        spOut[sp.id]![p] = outVal;
        if (outVal !== null) {
          if (minSpOut === null || outVal < minSpOut) minSpOut = outVal;
          if (maxSpOut === null || outVal > maxSpOut) maxSpOut = outVal;
        }
      }
    }

    const finalOut = maxSpOut ?? tSt?.outDbm ?? boxIn;
    const hops = bestExactIn?.hops?.length ? bestExactIn.hops : tSt?.hops || [];
    nodeAudit.set(n.id, {
      nodeId: n.id,
      mode: bestExactIn ? 'exact' : tSt ? 'topology' : 'unconnected',
      inDbm: boxIn,
      outDbm: finalOut,
      minOutDbm: minSpOut ?? tSt?.minOutDbm ?? finalOut,
      maxOutDbm: maxSpOut ?? tSt?.maxOutDbm ?? finalOut,
      totalLossDb:
        hops.length && finalOut !== null
          ? Number(((hops[0]?.inDbm ?? DEFAULT_OLT_TX_DBM) - finalOut).toFixed(2))
          : null,
      splitterInDbm: spIn,
      splitterOutDbm: spOut,
      joinLevels,
      pathHops: hops,
      upstreamOltId: bestExactIn?.oltId ?? tSt?.oltId,
      upstreamPon: bestExactIn?.pon,
      distanceFromOltM: tSt?.distM,
    });
  }

  for (const c of plant.cables) {
    const meters = Number(c.meters) > 0 ? Number(c.meters) : pathLengthMeters(c.points);
    const slackM = Object.values(c.slackM || {}).reduce((acc, v) => acc + Math.max(0, Number(v) || 0), 0);
    const lossDb = Number(cableLossDb(c).toFixed(2));
    const fromTopo = topo.get(c.fromId);
    const toTopo = topo.get(c.toId);
    const upstream = !fromTopo ? toTopo : !toTopo ? fromTopo : fromTopo.distM <= toTopo.distM ? fromTopo : toTopo;
    const inDbm = upstream?.outDbm ?? null;
    const outDbm = inDbm !== null ? Number((inDbm - lossDb).toFixed(2)) : null;
    cableAudit.set(c.id, { inDbm, outDbm, lossDb, meters, slackM });
  }

  // Evaluate each ONU node and group upstream common faults
  const children = new Map<string, { childId: string; cab: PlantCable }[]>();
  for (const [nid, st] of topo.entries()) {
    if (st.parentId && st.viaCab) {
      if (!children.has(st.parentId)) children.set(st.parentId, []);
      children.get(st.parentId)!.push({ childId: nid, cab: st.viaCab });
    }
  }

  const findings: OnuAuditFinding[] = [];
  const rawDiagById = new Map<string, {
    status: OnuAuditFinding['status'];
    severity: OnuAuditFinding['severity'];
    short: string;
    reason: string;
    opticalFault: boolean;
    predictedRxDbm: number | null;
    liveRxDbm: number | null;
    marginDb: number | null;
    excessLossDb: number | null;
    oltRangingM: number | null;
    live: (PlantOnuMeta & { signalStatus?: string }) | null;
  }>();

  for (const n of plant.nodes) {
    if (n.type !== 'onu') continue;
    const live = findLive(n);
    const audit = nodeAudit.get(n.id);
    const predicted = audit?.inDbm ?? null;
    const margin = predicted !== null ? Number((predicted - ONU_SENSITIVITY_DBM).toFixed(2)) : null;

    if (!live) {
      rawDiagById.set(n.id, {
        status: audit?.mode === 'unconnected' ? 'open_path' : 'unlinked',
        severity: audit?.mode === 'unconnected' ? 'warn' : 'ok',
        short: audit?.mode === 'unconnected' ? 'No OLT Path' : 'Unlinked',
        reason: audit?.mode === 'unconnected' ? 'OLT থেকে এই ONU পর্যন্ত কেবল/স্প্লাইস সংযোগ সম্পূর্ণ নেই' : 'ONU টি লাইভ OLT-এর সাথে লিঙ্ক করা হয়নি',
        opticalFault: false,
        predictedRxDbm: predicted,
        liveRxDbm: null,
        marginDb: margin,
        excessLossDb: null,
        oltRangingM: null,
        live: null,
      });
      continue;
    }

    const liveRx = parseNumDbm(live.rx);
    const oltDist = parseDistM(live.distance);
    const excessLoss = predicted !== null && liveRx !== null ? Number((predicted - liveRx).toFixed(2)) : null;
    const reasonRaw = String(live.disconnectReason || '');
    const macKey = String(live.mac || '').toLowerCase().replace(/[^0-9a-f]/g, '');
    const hist = rxHistory?.get(macKey) || [];
    const rxVals = hist.map((h) => h.rx).filter((v): v is number => v !== null);
    const rxSwing = rxVals.length >= 2 ? Math.max(...rxVals) - Math.min(...rxVals) : 0;

    if (String(live.status || '').toLowerCase() === 'offline') {
      if (/power|dying|gasp|ups|adapter|electric/i.test(reasonRaw)) {
        rawDiagById.set(n.id, {
          status: 'power',
          severity: 'warn',
          short: 'Power Off',
          reason: `গ্রাহকের বিদ্যুৎ বন্ধ (Dying Gasp)${reasonRaw && reasonRaw !== 'N/A' ? ` · ${reasonRaw}` : ''}`,
          opticalFault: false,
          predictedRxDbm: predicted,
          liveRxDbm: liveRx,
          marginDb: margin,
          excessLossDb: excessLoss,
          oltRangingM: oltDist,
          live,
        });
      } else {
        rawDiagById.set(n.id, {
          status: 'fault',
          severity: 'critical',
          short: 'LOS / Fiber Cut',
          reason: `ফাইবার কাট / LOS সংযোগ বিচ্ছিন্ন${reasonRaw && reasonRaw !== 'N/A' ? ` (${reasonRaw})` : ''}`,
          opticalFault: true,
          predictedRxDbm: predicted,
          liveRxDbm: liveRx,
          marginDb: margin,
          excessLossDb: excessLoss,
          oltRangingM: oltDist,
          live,
        });
      }
      continue;
    }

    if (rxSwing >= 2.5 || Number(live.disconnectCount || 0) >= 2) {
      rawDiagById.set(n.id, {
        status: 'flap',
        severity: 'warn',
        short: 'Laser Flap',
        reason: `লেজার আপ-ডাউন হচ্ছে (Flap · ${rxSwing >= 2.5 ? `±${rxSwing.toFixed(1)} dB` : `${live.disconnectCount} drops`})`,
        opticalFault: true,
        predictedRxDbm: predicted,
        liveRxDbm: liveRx,
        marginDb: margin,
        excessLossDb: excessLoss,
        oltRangingM: oltDist,
        live,
      });
    } else if (excessLoss !== null && excessLoss >= EXCESS_LOSS_WARN_DB) {
      rawDiagById.set(n.id, {
        status: 'weak',
        severity: 'warn',
        short: `+${excessLoss.toFixed(1)} dB Extra Loss`,
        reason: `অতিরিক্ত অপটিক্যাল লস (+${excessLoss.toFixed(1)} dB): হিসাবকৃত RX ${predicted?.toFixed(1)} dBm বনাম লাইভ ${liveRx?.toFixed(1)} dBm (ফাইবার বেন্ড/ডার্টি কানেক্টর/দুর্বল স্প্লাইস)`,
        opticalFault: true,
        predictedRxDbm: predicted,
        liveRxDbm: liveRx,
        marginDb: margin,
        excessLossDb: excessLoss,
        oltRangingM: oltDist,
        live,
      });
    } else if (liveRx !== null && liveRx <= -26.5) {
      rawDiagById.set(n.id, {
        status: 'weak',
        severity: 'warn',
        short: 'Weak Laser',
        reason: `দুর্বল লেজার RX ${liveRx.toFixed(1)} dBm (থ্রেশহোল্ড -27.0 dBm-এর কাছাকাছি)`,
        opticalFault: true,
        predictedRxDbm: predicted,
        liveRxDbm: liveRx,
        marginDb: margin,
        excessLossDb: excessLoss,
        oltRangingM: oltDist,
        live,
      });
    } else if (margin !== null && margin < 0) {
      rawDiagById.set(n.id, {
        status: 'budget_deficit',
        severity: 'warn',
        short: 'Budget Deficit',
        reason: `স্প্লিটার/দূরত্ব অনুযায়ী পাওয়ার বাজেট ঘাটতি (প্রত্যাশিত RX ${predicted?.toFixed(1)} dBm < -27.0 dBm)`,
        opticalFault: true,
        predictedRxDbm: predicted,
        liveRxDbm: liveRx,
        marginDb: margin,
        excessLossDb: excessLoss,
        oltRangingM: oltDist,
        live,
      });
    } else if (audit?.mode === 'unconnected') {
      rawDiagById.set(n.id, {
        status: 'open_path',
        severity: 'warn',
        short: 'Unmapped Path',
        reason: 'ম্যাপে OLT থেকে এই ONU পর্যন্ত কেবল সংযোগ টানা হয়নি',
        opticalFault: false,
        predictedRxDbm: predicted,
        liveRxDbm: liveRx,
        marginDb: margin,
        excessLossDb: excessLoss,
        oltRangingM: oltDist,
        live,
      });
    } else {
      rawDiagById.set(n.id, {
        status: 'ok',
        severity: 'ok',
        short: 'Online',
        reason: `স্বাভাবিক অনলাইন${liveRx !== null ? ` (Live ${liveRx.toFixed(1)} dBm` : ''}${predicted !== null ? ` · Budget ${predicted.toFixed(1)} dBm)` : liveRx !== null ? ')' : ''}`,
        opticalFault: false,
        predictedRxDbm: predicted,
        liveRxDbm: liveRx,
        marginDb: margin,
        excessLossDb: excessLoss,
        oltRangingM: oltDist,
        live,
      });
    }
  }

  // Subtree aggregation for common upstream fault localization
  const subtreeCache = new Map<string, { optFaults: number; healthy: number }>();
  const collectSubtree = (nid: string): { optFaults: number; healthy: number } => {
    const cached = subtreeCache.get(nid);
    if (cached) return cached;
    const acc = { optFaults: 0, healthy: 0 };
    const dg = rawDiagById.get(nid);
    if (dg && dg.status !== 'unlinked') {
      if (dg.opticalFault) acc.optFaults++;
      else if (dg.status === 'ok') acc.healthy++;
    }
    for (const ch of children.get(nid) || []) {
      const sub = collectSubtree(ch.childId);
      acc.optFaults += sub.optFaults;
      acc.healthy += sub.healthy;
    }
    subtreeCache.set(nid, acc);
    return acc;
  };
  for (const n of plant.nodes) collectSubtree(n.id);

  let healthyCount = 0;
  let faultCount = 0;
  let warnCount = 0;

  for (const n of plant.nodes) {
    if (n.type !== 'onu') continue;
    const dg = rawDiagById.get(n.id);
    if (!dg) continue;
    if (dg.status === 'ok') healthyCount++;
    else if (dg.severity === 'critical') faultCount++;
    else if (dg.severity === 'warn') warnCount++;

    let originNode: PlantNode = n;
    let originCab: PlantCable | undefined = topo.get(n.id)?.viaCab;
    let scopeCount = 1;

    if (dg.opticalFault) {
      let cursor = n.id;
      while (topo.get(cursor)?.parentId) {
        const st = topo.get(cursor)!;
        const pNode = nodeById.get(st.parentId!);
        if (!pNode) break;
        const pSub = collectSubtree(pNode.id);
        if (pSub.optFaults >= 2 && pSub.healthy === 0) {
          originNode = pNode;
          originCab = topo.get(pNode.id)?.viaCab || st.viaCab;
          scopeCount = pSub.optFaults;
          if (pNode.type === 'olt') break;
          cursor = pNode.id;
        } else {
          break;
        }
      }
    }

    const originText =
      dg.status === 'power'
        ? `${n.name} সাইটে বিদ্যুৎ সংযোগ নেই`
        : originNode.id === n.id
          ? originCab
            ? `${nodeById.get(originCab.fromId === n.id ? originCab.toId : originCab.fromId)?.name || 'TJ Box'} → ${n.name} অংশে সমস্যা`
            : `${n.name} ড্রপ লাইন`
          : `${originNode.name} থেকে সমস্যা শুরু (${scopeCount}টি ONU প্রভাবিত)`;

    findings.push({
      nodeId: n.id,
      nodeName: n.name,
      mac: dg.live?.mac || '-',
      ponPort: dg.live?.ponPort || '-',
      status: dg.status,
      severity: dg.severity,
      short: dg.short,
      reason: dg.reason,
      originNodeId: originNode.id,
      originNodeName: originNode.name,
      originCableId: originCab?.id,
      originText,
      predictedRxDbm: dg.predictedRxDbm,
      liveRxDbm: dg.liveRxDbm,
      marginDb: dg.marginDb,
      excessLossDb: dg.excessLossDb,
      distanceFromOltM: topo.get(n.id)?.distM ?? null,
      oltRangingM: dg.oltRangingM,
      hops: topo.get(n.id)?.hops || [],
    });

    if (dg.opticalFault) {
      const prevNf = nodeFaults.get(originNode.id);
      if (!prevNf || dg.severity === 'critical') {
        nodeFaults.set(originNode.id, {
          severity: dg.severity === 'critical' ? 'critical' : 'warn',
          label: originNode.id === n.id ? dg.short : `⚠ Fault Start (${scopeCount})`,
          reason: dg.reason,
          originText,
        });
      }
      let walk = n.id;
      while (topo.get(walk)?.parentId) {
        const st = topo.get(walk)!;
        if (st.viaCab) {
          const prevC = cableAudit.get(st.viaCab.id);
          if (prevC && (!prevC.fault || dg.severity === 'critical')) {
            prevC.fault = {
              severity: dg.severity === 'critical' ? 'critical' : 'warn',
              reason: dg.reason,
            };
          }
        }
        if (walk === originNode.id || st.parentId === originNode.id) break;
        walk = st.parentId!;
      }
    }
  }

  return {
    nodeAudit,
    cableAudit,
    nodeFaults,
    findings,
    healthyCount,
    faultCount,
    warnCount,
  };
}
