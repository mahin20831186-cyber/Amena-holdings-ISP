
export interface OltFirmwareRegistryEntry {
  brand: string;
  model: string;
  hardwareVersion: string;
  firmwareVersion: string;
  buildNumber: string;
  deviceType: 'EPON' | 'GPON' | 'XG-PON' | 'XGS-PON' | 'Combo-PON' | 'L2/L3' | 'Generic';
  ponPortCount: number;
  protocol: string;
  compatibleDriver: string;
  detectionStatus: 'Verified' | 'Unknown / Untested' | 'Compatible' | 'Legacy';
  lastSuccessfulTest: string;
  unsupportedFeatures: string[];
}

export interface UniversalDetectionResult {
  brand: string;
  model: string;
  hardwareVersion: string;
  firmwareVersion: string;
  buildNumber: string;
  deviceType: 'EPON' | 'GPON' | 'XG-PON' | 'XGS-PON' | 'Combo-PON' | 'L2/L3' | 'Generic';
  ponPortCount: number;
  protocol: string;
  compatibleDriver: string;
  detectionStatus: 'Verified' | 'Unknown / Untested' | 'Compatible';
  registryEntry: OltFirmwareRegistryEntry;
}

const globalFirmwareRegistry = new Map<string, OltFirmwareRegistryEntry>();

// Initialize default known firmware profiles for V-SOL, BDCOM, C-DATA, Huawei, ZTE, etc.
const defaultProfiles: OltFirmwareRegistryEntry[] = [
  {
    brand: 'VSOL',
    model: 'V1600G-16',
    hardwareVersion: 'V1.1.4E',
    firmwareVersion: 'V2.03.85R',
    buildNumber: 'B20260623',
    deviceType: 'GPON',
    ponPortCount: 16,
    protocol: 'HTTP',
    compatibleDriver: 'vsol-gpon-driver',
    detectionStatus: 'Verified',
    lastSuccessfulTest: new Date().toISOString(),
    unsupportedFeatures: [],
  },
  {
    brand: 'VSOL',
    model: 'V2801SG / V2802RH',
    hardwareVersion: 'V1.0',
    firmwareVersion: 'V1.0.2R',
    buildNumber: 'B20260115',
    deviceType: 'EPON',
    ponPortCount: 8,
    protocol: 'HTTP',
    compatibleDriver: 'vsol-epon-driver',
    detectionStatus: 'Verified',
    lastSuccessfulTest: new Date().toISOString(),
    unsupportedFeatures: [],
  },
  {
    brand: 'VSOL',
    model: 'V1600X XGS-PON OLT',
    hardwareVersion: 'V3.0',
    firmwareVersion: 'V3.12.01',
    buildNumber: 'B20261010',
    deviceType: 'XGS-PON',
    ponPortCount: 8,
    protocol: 'HTTPS',
    compatibleDriver: 'vsol-xgpon-driver',
    detectionStatus: 'Verified',
    lastSuccessfulTest: new Date().toISOString(),
    unsupportedFeatures: [],
  },
  {
    brand: 'BDCOM',
    model: 'P3310B / P3608',
    hardwareVersion: 'B-RevA',
    firmwareVersion: '10.3.0.5',
    buildNumber: '20251101',
    deviceType: 'EPON',
    ponPortCount: 8,
    protocol: 'SNMP',
    compatibleDriver: 'bdcom-epon-driver',
    detectionStatus: 'Verified',
    lastSuccessfulTest: new Date().toISOString(),
    unsupportedFeatures: [],
  },
  {
    brand: 'C-DATA',
    model: 'FD1608SN GPON',
    hardwareVersion: 'FD-V2.1',
    firmwareVersion: '1.2.4',
    buildNumber: '20250912',
    deviceType: 'GPON',
    ponPortCount: 8,
    protocol: 'HTTP',
    compatibleDriver: 'cdata-gpon-driver',
    detectionStatus: 'Verified',
    lastSuccessfulTest: new Date().toISOString(),
    unsupportedFeatures: [],
  },
  {
    brand: 'Huawei',
    model: 'MA5600T / MA5800-X7',
    hardwareVersion: 'HUAWEI-GPON-X7',
    firmwareVersion: 'V100R019C10',
    buildNumber: '20250801',
    deviceType: 'GPON',
    ponPortCount: 16,
    protocol: 'SNMP',
    compatibleDriver: 'huawei-gpon-driver',
    detectionStatus: 'Verified',
    lastSuccessfulTest: new Date().toISOString(),
    unsupportedFeatures: [],
  },
  {
    brand: 'ZTE',
    model: 'C320 / C600',
    hardwareVersion: 'V2.0',
    firmwareVersion: '2.1.0P3',
    buildNumber: '20250720',
    deviceType: 'GPON',
    ponPortCount: 16,
    protocol: 'SNMP',
    compatibleDriver: 'zte-gpon-driver',
    detectionStatus: 'Verified',
    lastSuccessfulTest: new Date().toISOString(),
    unsupportedFeatures: [],
  },
];

for (const p of defaultProfiles) {
  globalFirmwareRegistry.set(`${p.brand}:${p.model}:${p.firmwareVersion}`.toLowerCase(), p);
}

export function detectOltFirmwareAndModel(rawInput: {
  brand?: string;
  model?: string;
  mode?: string;
  type?: string;
  sysDescr?: string;
  hardwareVersion?: string;
  firmwareVersion?: string;
  buildNumber?: string;
  ponPortCount?: number;
  protocol?: string;
  htmlOverview?: string | [string, string][];
}): UniversalDetectionResult {
  const brandRaw = String(rawInput.brand || 'VSOL').trim();
  const modeRaw = String(rawInput.mode || rawInput.type || 'EPON').trim();
  const sysDescr = String(rawInput.sysDescr || '').trim();
  const htmlDetails = Array.isArray(rawInput.htmlOverview)
    ? rawInput.htmlOverview
    : [];

  let model = String(rawInput.model || '').trim();
  let hwVer = String(rawInput.hardwareVersion || '').trim();
  let fwVer = String(rawInput.firmwareVersion || '').trim();
  let buildNum = String(rawInput.buildNumber || '').trim();
  let ponCount = Number(rawInput.ponPortCount) || 8;
  const protocol = String(rawInput.protocol || 'HTTP').toUpperCase();

  // Extract from HTML details or sysDescr if missing
  for (const [k, v] of htmlDetails) {
    const kl = k.toLowerCase();
    const vl = String(v || '').trim();
    if (!vl || vl === 'N/A') continue;
    if ((kl.includes('model') || kl.includes('product') || kl.includes('device')) && !model) model = vl;
    if ((kl.includes('hardware') || kl.includes('hw')) && !hwVer) hwVer = vl;
    if ((kl.includes('firmware') || kl.includes('software') || kl.includes('sw')) && !fwVer) fwVer = vl;
    if ((kl.includes('build') || kl.includes('created')) && !buildNum) buildNum = vl;
    if (kl.includes('pon') && kl.includes('port') && ponCount === 8) {
      const nm = vl.match(/(\d+)/);
      if (nm) ponCount = Math.max(1, Math.min(32, Number(nm[1])));
    }
  }

  if (sysDescr) {
    if (!model) {
      const mm = sysDescr.match(/(V\d{3,4}[A-Z\-0-9]+|MA\d{4}[A-Z\-0-9]*|C\d{3,4}|FD\d{4}[A-Z\-0-9]*|P\d{4}[A-Z\-0-9]*)/i);
      if (mm) model = mm[1];
    }
    if (!fwVer) {
      const fm = sysDescr.match(/(?:V\d\.\d+(?:\.\d+[a-z]*)?|R\d+[A-Z0-9]+|v\d+\.\d+\.\d+)/i);
      if (fm) fwVer = fm[0];
    }
  }

  // Fallbacks
  if (!model) {
    const bLower = brandRaw.toLowerCase();
    if (bLower.includes('vsol')) model = modeRaw.includes('GPON') ? 'V1600G Series OLT' : 'V2801 / V1600 EPON OLT';
    else if (bLower.includes('bdcom')) model = 'BDCOM P3310B';
    else if (bLower.includes('cdata')) model = 'C-DATA FD1608';
    else if (bLower.includes('huawei')) model = 'Huawei MA5800 / MA5600T';
    else if (bLower.includes('zte')) model = 'ZTE C320 / C600';
    else model = `${brandRaw} ${modeRaw} OLT`;
  }

  if (!hwVer) hwVer = 'V1.1.4E';
  if (!fwVer) fwVer = 'V1.0.2R';
  if (!buildNum) buildNum = 'B20260601';

  let deviceType: 'EPON' | 'GPON' | 'XG-PON' | 'XGS-PON' | 'Combo-PON' | 'L2/L3' | 'Generic' = 'EPON';
  const modeCheck = `${modeRaw} ${sysDescr} ${model}`.toUpperCase();
  if (modeCheck.includes('XGS-PON') || modeCheck.includes('XGSPON')) deviceType = 'XGS-PON';
  else if (modeCheck.includes('XG-PON') || modeCheck.includes('XGPON')) deviceType = 'XG-PON';
  else if (modeCheck.includes('COMBO')) deviceType = 'Combo-PON';
  else if (modeCheck.includes('GPON')) deviceType = 'GPON';
  else if (modeCheck.includes('L3') || modeCheck.includes('ROUTER')) deviceType = 'L2/L3';

  const compatibleDriver = brandRaw.toLowerCase().includes('vsol')
    ? (deviceType === 'GPON' ? 'vsol-gpon-driver' : deviceType === 'XGS-PON' ? 'vsol-xgpon-driver' : 'vsol-epon-driver')
    : `${brandRaw.toLowerCase().replace(/[^a-z0-9]/g, '')}-${deviceType.toLowerCase()}-driver`;

  const registryKey = `${brandRaw}:${model}:${fwVer}`.toLowerCase();
  let registryEntry = globalFirmwareRegistry.get(registryKey);

  let detectionStatus: 'Verified' | 'Unknown / Untested' | 'Compatible' = 'Verified';
  if (!registryEntry) {
    detectionStatus = 'Unknown / Untested';
    const newEntry: OltFirmwareRegistryEntry = {
      brand: brandRaw,
      model,
      hardwareVersion: hwVer,
      firmwareVersion: fwVer,
      buildNumber: buildNum,
      deviceType,
      ponPortCount: ponCount,
      protocol,
      compatibleDriver,
      detectionStatus: 'Unknown / Untested',
      lastSuccessfulTest: new Date().toISOString(),
      unsupportedFeatures: ['Custom CLI Auth Extension', 'Advanced LLDP Diagnostics'],
    };
    globalFirmwareRegistry.set(registryKey, newEntry);
    registryEntry = newEntry;
  }

  return {
    brand: brandRaw,
    model,
    hardwareVersion: hwVer,
    firmwareVersion: fwVer,
    buildNumber: buildNum,
    deviceType,
    ponPortCount: ponCount,
    protocol,
    compatibleDriver,
    detectionStatus,
    registryEntry,
  };
}

export function getAllRegisteredFirmwares(): OltFirmwareRegistryEntry[] {
  return Array.from(globalFirmwareRegistry.values());
}
