export type OltCapability =
  | 'onuList'
  | 'optical'
  | 'ponStatus'
  | 'macTable'
  | 'systemInfo'
  | 'reboot'
  | 'descriptionEdit';

export type DriverSupportLevel = 'supported' | 'readonly' | 'partial' | 'unsupported' | 'unverified';

export type DriverTransportProtocol = 'HTTP' | 'HTTPS' | 'SNMP' | 'SSH' | 'TELNET' | 'API';

export interface FirmwareTargetEntry {
  model: string;
  firmware: string;
  verified: boolean;
  notes: string;
}

export interface OltDriverDescriptor {
  id: string;
  family: string;
  label: string;
  matchBrands: readonly string[];
  matchModes: readonly string[];
  protocols: readonly DriverTransportProtocol[];
  defaultProtocol: DriverTransportProtocol;
  readOnlyConnectionTest: string;
  adapterSource: string;
  capabilities: Record<OltCapability, DriverSupportLevel>;
  firmwareTargets: readonly FirmwareTargetEntry[];
  writeRequiresVerifiedCapture: boolean;
  notes: string;
}

export interface VsolActionEndpoint {
  path: string;
  access: 'read' | 'auth' | 'write';
  scope: readonly ('epon' | 'gpon' | 'gpon-r')[];
  purpose: string;
  implemented: boolean;
  safeForConnectionTest: boolean;
}

export interface DriverCapabilityCheck {
  driverId: string;
  capability: OltCapability;
  supported: boolean;
  level: DriverSupportLevel;
  status: 'ok' | 'unsupported' | 'unverified';
  reason: string;
}

export interface FirmwareMatchResult {
  driverId: string;
  model: string;
  firmware: string;
  matched: boolean;
  verified: boolean;
  writeAllowed: boolean;
  note: string;
}

/**
 * Literal V-SOL HTTP /action/... endpoints implemented or cataloged in this codebase.
 * Read-only paths are separated from auth and mutating paths so connection tests
 * never touch write endpoints.
 */
export const VSOL_HTTP_ACTION_CATALOG: readonly VsolActionEndpoint[] = [
  {
    path: '/action/login.html',
    access: 'auth',
    scope: ['epon', 'gpon', 'gpon-r'],
    purpose: 'Probe login form fields, SessionKey, captcha, and session cookies',
    implemented: true,
    safeForConnectionTest: true,
  },
  {
    path: '/action/main.html',
    access: 'auth',
    scope: ['epon', 'gpon', 'gpon-r'],
    purpose: 'Submit login form and establish authenticated web session',
    implemented: true,
    safeForConnectionTest: false,
  },
  {
    path: '/action/system_info.html',
    access: 'read',
    scope: ['epon'],
    purpose: 'Read EPON system info and verify active session',
    implemented: true,
    safeForConnectionTest: true,
  },
  {
    path: '/action/systeminfo.html',
    access: 'read',
    scope: ['gpon', 'gpon-r'],
    purpose: 'Read GPON/GPON-R system info and verify active session',
    implemented: true,
    safeForConnectionTest: true,
  },
  {
    path: '/action/poninfo.html',
    access: 'read',
    scope: ['epon'],
    purpose: 'Read EPON PON port summary and link state',
    implemented: true,
    safeForConnectionTest: true,
  },
  {
    path: '/action/pontrafficestaticstic.html',
    access: 'read',
    scope: ['epon'],
    purpose: 'Read EPON PON port traffic statistics',
    implemented: true,
    safeForConnectionTest: true,
  },
  {
    path: '/action/gponinfo.html',
    access: 'read',
    scope: ['gpon', 'gpon-r'],
    purpose: 'Read GPON PON port status',
    implemented: true,
    safeForConnectionTest: true,
  },
  {
    path: '/action/gponcfg.html',
    access: 'read',
    scope: ['gpon', 'gpon-r'],
    purpose: 'Read GPON configuration summary',
    implemented: true,
    safeForConnectionTest: true,
  },
  {
    path: '/action/geinfo.html',
    access: 'read',
    scope: ['epon', 'gpon', 'gpon-r'],
    purpose: 'Read uplink GE port status',
    implemented: true,
    safeForConnectionTest: true,
  },
  {
    path: '/action/geoptical.html',
    access: 'read',
    scope: ['epon', 'gpon', 'gpon-r'],
    purpose: 'Read uplink GE SFP optical diagnostics',
    implemented: true,
    safeForConnectionTest: true,
  },
  {
    path: '/action/onuauthinfo.html',
    access: 'read',
    scope: ['epon', 'gpon'],
    purpose: 'List authorized ONUs (EPON query ?select=255 or GPON per-PON POST)',
    implemented: true,
    safeForConnectionTest: true,
  },
  {
    path: '/action/gpononuauthinfo.html',
    access: 'read',
    scope: ['gpon-r'],
    purpose: 'List authorized ONUs for GPON-R slot/PON layout',
    implemented: true,
    safeForConnectionTest: true,
  },
  {
    path: '/action/onuinfo.html',
    access: 'read',
    scope: ['epon', 'gpon'],
    purpose: 'Read ONU status, distance, and basic optical telemetry',
    implemented: true,
    safeForConnectionTest: true,
  },
  {
    path: '/action/gpononuinfo.html',
    access: 'read',
    scope: ['gpon-r'],
    purpose: 'Read GPON-R ONU details and telemetry',
    implemented: true,
    safeForConnectionTest: true,
  },
  {
    path: '/action/onuopmdiag.html',
    access: 'read',
    scope: ['epon'],
    purpose: 'Read per-PON EPON ONU optical diagnostics',
    implemented: true,
    safeForConnectionTest: true,
  },
  {
    path: '/action/onuopm.html',
    access: 'read',
    scope: ['epon', 'gpon'],
    purpose: 'Read ONU optical power monitor fallback page',
    implemented: true,
    safeForConnectionTest: true,
  },
  {
    path: '/action/onuopticalinfo.html',
    access: 'read',
    scope: ['epon'],
    purpose: 'Read EPON optical info table',
    implemented: true,
    safeForConnectionTest: true,
  },
  {
    path: '/action/pononuopticalinfo.html',
    access: 'read',
    scope: ['epon', 'gpon'],
    purpose: 'Read PON-grouped ONU optical readings',
    implemented: true,
    safeForConnectionTest: true,
  },
  {
    path: '/action/gpononuopticalinfo.html',
    access: 'read',
    scope: ['gpon-r'],
    purpose: 'Read GPON-R optical group readings',
    implemented: true,
    safeForConnectionTest: true,
  },
  {
    path: '/action/macinfo.html',
    access: 'read',
    scope: ['epon', 'gpon', 'gpon-r'],
    purpose: 'Read system MAC address table',
    implemented: true,
    safeForConnectionTest: true,
  },
  {
    path: '/action/macinfoPon.html',
    access: 'read',
    scope: ['epon', 'gpon', 'gpon-r'],
    purpose: 'Read PON MAC address table',
    implemented: true,
    safeForConnectionTest: true,
  },
  {
    path: '/action/onudesc.html',
    access: 'write',
    scope: ['epon', 'gpon', 'gpon-r'],
    purpose: 'Update ONU description (mutating — requires explicit operator action)',
    implemented: true,
    safeForConnectionTest: false,
  },
  {
    path: '/action/configsave.html',
    access: 'write',
    scope: ['epon', 'gpon', 'gpon-r'],
    purpose: 'Save running configuration to flash (mutating)',
    implemented: true,
    safeForConnectionTest: false,
  },
  {
    path: '/action/reboot.html',
    access: 'write',
    scope: ['epon', 'gpon', 'gpon-r'],
    purpose: 'Reboot OLT chassis (destructive — requires confirmation)',
    implemented: true,
    safeForConnectionTest: false,
  },
];

/**
 * Capability matrix separated by exact brand/model/protocol adapter.
 * No CLI commands or unverified hardware claims are fabricated here.
 */
export const OLT_DRIVER_REGISTRY: readonly OltDriverDescriptor[] = [
  {
    id: 'vsol-epon',
    family: 'V-SOL',
    label: 'V-SOL EPON (HTTP)',
    matchBrands: ['vsol', 'v-sol', 'syrotech'],
    matchModes: ['EPON'],
    protocols: ['HTTP', 'HTTPS', 'SNMP'],
    defaultProtocol: 'HTTP',
    readOnlyConnectionTest: 'GET /action/system_info.html (after login form probe on /action/login.html)',
    adapterSource: 'src/olt-brands.ts',
    capabilities: {
      onuList: 'supported',
      optical: 'supported',
      ponStatus: 'supported',
      macTable: 'supported',
      systemInfo: 'supported',
      reboot: 'partial',
      descriptionEdit: 'partial',
    },
    firmwareTargets: [
      {
        model: 'V1600D',
        firmware: 'V1.56',
        verified: false,
        notes: 'Target test profile — verify live read-only /action/ capture before enabling write operations.',
      },
    ],
    writeRequiresVerifiedCapture: true,
    notes: 'Uses /action/onuauthinfo.html?select=255 and optical diagnostic pages; write paths require SessionKey match on target firmware.',
  },
  {
    id: 'vsol-gpon',
    family: 'V-SOL',
    label: 'V-SOL GPON (HTTP)',
    matchBrands: ['vsol', 'v-sol', 'syrotech'],
    matchModes: ['GPON'],
    protocols: ['HTTP', 'HTTPS', 'SNMP'],
    defaultProtocol: 'HTTP',
    readOnlyConnectionTest: 'GET /action/systeminfo.html',
    adapterSource: 'src/olt-brands.ts',
    capabilities: {
      onuList: 'supported',
      optical: 'supported',
      ponStatus: 'supported',
      macTable: 'supported',
      systemInfo: 'supported',
      reboot: 'partial',
      descriptionEdit: 'partial',
    },
    firmwareTargets: [],
    writeRequiresVerifiedCapture: true,
    notes: 'Per-PON POST on /action/onuauthinfo.html and /action/pononuopticalinfo.html.',
  },
  {
    id: 'vsol-gpon-r',
    family: 'V-SOL',
    label: 'V-SOL GPON-R (HTTP)',
    matchBrands: ['vsol', 'v-sol'],
    matchModes: ['GPON R', 'GPON-R', 'GPONR'],
    protocols: ['HTTP', 'HTTPS'],
    defaultProtocol: 'HTTP',
    readOnlyConnectionTest: 'GET /action/systeminfo.html',
    adapterSource: 'src/olt-brands.ts',
    capabilities: {
      onuList: 'supported',
      optical: 'supported',
      ponStatus: 'supported',
      macTable: 'supported',
      systemInfo: 'supported',
      reboot: 'partial',
      descriptionEdit: 'partial',
    },
    firmwareTargets: [],
    writeRequiresVerifiedCapture: true,
    notes: 'Slot/PON form layout on /action/gpononuauthinfo.html and /action/gpononuopticalinfo.html.',
  },
  {
    id: 'cdata-fd11',
    family: 'C-Data',
    label: 'C-Data FD11 (HTTP)',
    matchBrands: ['cdata', 'c-data', 'ecom', 'lightx', 'optilink'],
    matchModes: ['FD11', 'EPON FD11'],
    protocols: ['HTTP', 'HTTPS', 'SNMP'],
    defaultProtocol: 'HTTP',
    readOnlyConnectionTest: 'Read-only system device info request',
    adapterSource: 'src/olt-brands.ts',
    capabilities: {
      onuList: 'supported',
      optical: 'partial',
      ponStatus: 'partial',
      macTable: 'partial',
      systemInfo: 'supported',
      reboot: 'unsupported',
      descriptionEdit: 'unsupported',
    },
    firmwareTargets: [],
    writeRequiresVerifiedCapture: true,
    notes: 'Remote reboot/save endpoints are intentionally skipped for FD11 HTTP panels.',
  },
  {
    id: 'cdata-fd12',
    family: 'C-Data',
    label: 'C-Data FD12 (HTTP)',
    matchBrands: ['cdata', 'c-data', 'ecom', 'lightx', 'optilink'],
    matchModes: ['FD12', 'GPON FD12'],
    protocols: ['HTTP', 'HTTPS', 'SNMP'],
    defaultProtocol: 'HTTP',
    readOnlyConnectionTest: 'Read-only FD12 card discovery request',
    adapterSource: 'src/olt-brands.ts',
    capabilities: {
      onuList: 'supported',
      optical: 'partial',
      ponStatus: 'partial',
      macTable: 'partial',
      systemInfo: 'supported',
      reboot: 'unsupported',
      descriptionEdit: 'unsupported',
    },
    firmwareTargets: [],
    writeRequiresVerifiedCapture: true,
    notes: 'Remote reboot/save endpoints are intentionally skipped for FD12 HTTP panels.',
  },
  {
    id: 'cdata-gpon',
    family: 'C-Data',
    label: 'C-Data GPON / CGI (HTTP)',
    matchBrands: ['cdata', 'c-data', 'ecom', 'lightx', 'optilink'],
    matchModes: ['GPON', 'EPON'],
    protocols: ['HTTP', 'HTTPS', 'SNMP'],
    defaultProtocol: 'HTTP',
    readOnlyConnectionTest: 'GET /cgi-bin/h.cgi read-only system status',
    adapterSource: 'src/olt-brands.ts',
    capabilities: {
      onuList: 'supported',
      optical: 'supported',
      ponStatus: 'supported',
      macTable: 'partial',
      systemInfo: 'supported',
      reboot: 'partial',
      descriptionEdit: 'partial',
    },
    firmwareTargets: [],
    writeRequiresVerifiedCapture: true,
    notes: 'CGI module interface varies by FD16xx/FD12xx firmware release.',
  },
  {
    id: 'bdcom-epon',
    family: 'BDCOM',
    label: 'BDCOM EPON (HTTP / SNMP)',
    matchBrands: ['bdcom', 'bdpon'],
    matchModes: ['EPON'],
    protocols: ['HTTP', 'HTTPS', 'SNMP'],
    defaultProtocol: 'SNMP',
    readOnlyConnectionTest: 'GET /onuintfstate.asp (HTTP) or SNMP sysDescr/sysName walk',
    adapterSource: 'src/olt-brands.ts',
    capabilities: {
      onuList: 'supported',
      optical: 'supported',
      ponStatus: 'supported',
      macTable: 'partial',
      systemInfo: 'supported',
      reboot: 'partial',
      descriptionEdit: 'partial',
    },
    firmwareTargets: [],
    writeRequiresVerifiedCapture: true,
    notes: 'Dedicated BDPON login/action module in src/drivers/bdpon-driver.ts; SNMP MIB fallback available.',
  },
  {
    id: 'bdcom-gpon',
    family: 'BDCOM',
    label: 'BDCOM GPON (HTTP / SNMP)',
    matchBrands: ['bdcom', 'bdpon'],
    matchModes: ['GPON'],
    protocols: ['HTTP', 'HTTPS', 'SNMP'],
    defaultProtocol: 'SNMP',
    readOnlyConnectionTest: 'SNMP sysDescr probe or web session read-only page',
    adapterSource: 'src/olt-brands.ts',
    capabilities: {
      onuList: 'partial',
      optical: 'partial',
      ponStatus: 'partial',
      macTable: 'partial',
      systemInfo: 'supported',
      reboot: 'unverified',
      descriptionEdit: 'unverified',
    },
    firmwareTargets: [],
    writeRequiresVerifiedCapture: true,
    notes: 'GPON HTTP/OID layouts require live capture per firmware version before enabling write actions.',
  },
  {
    id: 'bdcom-ssh',
    family: 'BDCOM',
    label: 'BDCOM CLI (SSH)',
    matchBrands: ['bdcom', 'bdpon'],
    matchModes: ['SSH', 'CLI', 'EPON SSH', 'GPON SSH'],
    protocols: ['SSH'],
    defaultProtocol: 'SSH',
    readOnlyConnectionTest: 'None (SSH CLI driver not yet enabled)',
    adapterSource: 'unimplemented',
    capabilities: {
      onuList: 'unsupported',
      optical: 'unsupported',
      ponStatus: 'unsupported',
      macTable: 'unsupported',
      systemInfo: 'unsupported',
      reboot: 'unsupported',
      descriptionEdit: 'unsupported',
    },
    firmwareTargets: [],
    writeRequiresVerifiedCapture: true,
    notes: 'Intentionally unsupported until verified SSH command transcripts are provided; no guessed CLI commands are sent.',
  },
  {
    id: 'corelink-epon-old',
    family: 'Corelink',
    label: 'Corelink EPON Old (ASP)',
    matchBrands: ['corelink'],
    matchModes: ['EPON OLD', 'OLD'],
    protocols: ['HTTP'],
    defaultProtocol: 'HTTP',
    readOnlyConnectionTest: 'Read-only ASP system info probe',
    adapterSource: 'src/drivers/corelink-driver.ts',
    capabilities: {
      onuList: 'supported',
      optical: 'partial',
      ponStatus: 'partial',
      macTable: 'partial',
      systemInfo: 'supported',
      reboot: 'unsupported',
      descriptionEdit: 'unsupported',
    },
    firmwareTargets: [],
    writeRequiresVerifiedCapture: true,
    notes: 'Legacy ASP interface; mutating /sw.cgi actions are disabled for EPON OLD.',
  },
  {
    id: 'corelink-epon-new',
    family: 'Corelink',
    label: 'Corelink EPON New (XML / CGI)',
    matchBrands: ['corelink', 'airmedia'],
    matchModes: ['EPON', 'EPON NEW'],
    protocols: ['HTTP', 'HTTPS'],
    defaultProtocol: 'HTTP',
    readOnlyConnectionTest: 'Read-only XML system info probe',
    adapterSource: 'src/drivers/corelink-driver.ts',
    capabilities: {
      onuList: 'supported',
      optical: 'partial',
      ponStatus: 'partial',
      macTable: 'partial',
      systemInfo: 'supported',
      reboot: 'partial',
      descriptionEdit: 'unsupported',
    },
    firmwareTargets: [],
    writeRequiresVerifiedCapture: true,
    notes: 'XML/CGI read paths in corelink-driver.ts and olt-brands.ts.',
  },
  {
    id: 'hsgq-epon',
    family: 'HSGQ',
    label: 'HSGQ EPON (JSON HTTP)',
    matchBrands: ['hsgq', 'aveis'],
    matchModes: ['EPON', 'GPON'],
    protocols: ['HTTP', 'HTTPS', 'SNMP'],
    defaultProtocol: 'HTTP',
    readOnlyConnectionTest: 'Authenticated read-only overview/system request',
    adapterSource: 'src/olt-brands.ts',
    capabilities: {
      onuList: 'supported',
      optical: 'supported',
      ponStatus: 'supported',
      macTable: 'partial',
      systemInfo: 'supported',
      reboot: 'partial',
      descriptionEdit: 'partial',
    },
    firmwareTargets: [],
    writeRequiresVerifiedCapture: true,
    notes: 'Uses JSON endpoints (/onutable, /system_save, /system_reboot).',
  },
  {
    id: 'richerlink',
    family: 'RicherLink',
    label: 'RicherLink (HTTP / SNMP)',
    matchBrands: ['richerlink'],
    matchModes: ['EPON', 'GPON'],
    protocols: ['HTTP', 'SNMP'],
    defaultProtocol: 'HTTP',
    readOnlyConnectionTest: 'Read-only XML/HTTP overview or SNMP sysDescr check',
    adapterSource: 'src/olt-brands.ts',
    capabilities: {
      onuList: 'partial',
      optical: 'partial',
      ponStatus: 'partial',
      macTable: 'unsupported',
      systemInfo: 'supported',
      reboot: 'unsupported',
      descriptionEdit: 'unsupported',
    },
    firmwareTargets: [],
    writeRequiresVerifiedCapture: true,
    notes: 'Shares Corelink-style HTTP parsing; write commands require device-specific verification.',
  },
  {
    id: 'huawei',
    family: 'Huawei',
    label: 'Huawei GPON (SNMP)',
    matchBrands: ['huawei'],
    matchModes: ['GPON', 'EPON'],
    protocols: ['SNMP'],
    defaultProtocol: 'SNMP',
    readOnlyConnectionTest: 'SNMPv2c/v1 sysDescr + sysObjectID GET',
    adapterSource: 'src/olt-client.ts',
    capabilities: {
      onuList: 'supported',
      optical: 'supported',
      ponStatus: 'supported',
      macTable: 'unsupported',
      systemInfo: 'supported',
      reboot: 'partial',
      descriptionEdit: 'unverified',
    },
    firmwareTargets: [],
    writeRequiresVerifiedCapture: true,
    notes: 'Uses enterprise OID tree 1.3.6.1.4.1.2011; requires SNMP RO (RW for write ops).',
  },
  {
    id: 'tbs',
    family: 'TBS',
    label: 'TBS (HTTP JSON)',
    matchBrands: ['tbs'],
    matchModes: ['EPON', 'GPON'],
    protocols: ['HTTP', 'HTTPS'],
    defaultProtocol: 'HTTP',
    readOnlyConnectionTest: 'Read-only web status probe',
    adapterSource: 'src/olt-brands.ts',
    capabilities: {
      onuList: 'supported',
      optical: 'partial',
      ponStatus: 'supported',
      macTable: 'partial',
      systemInfo: 'supported',
      reboot: 'partial',
      descriptionEdit: 'partial',
    },
    firmwareTargets: [],
    writeRequiresVerifiedCapture: true,
    notes: 'Uses /goform/setGlobalConfig and /goform/setOnuName for write actions.',
  },
  {
    id: 'pyhome',
    family: 'Pyhome',
    label: 'Pyhome / Phyhome (HTTP)',
    matchBrands: ['pyhome', 'phyhome'],
    matchModes: ['EPON', 'GPON'],
    protocols: ['HTTP'],
    defaultProtocol: 'HTTP',
    readOnlyConnectionTest: 'Read-only ONU table probe',
    adapterSource: 'src/olt-brands.ts',
    capabilities: {
      onuList: 'partial',
      optical: 'unverified',
      ponStatus: 'unsupported',
      macTable: 'unsupported',
      systemInfo: 'partial',
      reboot: 'unsupported',
      descriptionEdit: 'unsupported',
    },
    firmwareTargets: [],
    writeRequiresVerifiedCapture: true,
    notes: 'Read-only monitoring adapter; no write endpoints exposed.',
  },
  {
    id: 'zte',
    family: 'ZTE',
    label: 'ZTE GPON (SNMP)',
    matchBrands: ['zte'],
    matchModes: ['GPON'],
    protocols: ['SNMP'],
    defaultProtocol: 'SNMP',
    readOnlyConnectionTest: 'SNMPv2c/v1 sysDescr + sysObjectID GET',
    adapterSource: 'src/olt-client.ts',
    capabilities: {
      onuList: 'supported',
      optical: 'supported',
      ponStatus: 'supported',
      macTable: 'unsupported',
      systemInfo: 'supported',
      reboot: 'unsupported',
      descriptionEdit: 'unsupported',
    },
    firmwareTargets: [],
    writeRequiresVerifiedCapture: true,
    notes: 'Uses enterprise OID tree 1.3.6.1.4.1.3902; read-only monitoring.',
  },
  {
    id: 'fiberhome',
    family: 'FiberHome',
    label: 'FiberHome (Pending Adapter)',
    matchBrands: ['fiberhome'],
    matchModes: ['EPON', 'GPON'],
    protocols: ['SNMP'],
    defaultProtocol: 'SNMP',
    readOnlyConnectionTest: 'SNMP sysDescr reachability only',
    adapterSource: 'unimplemented',
    capabilities: {
      onuList: 'unsupported',
      optical: 'unsupported',
      ponStatus: 'unsupported',
      macTable: 'unsupported',
      systemInfo: 'unverified',
      reboot: 'unsupported',
      descriptionEdit: 'unsupported',
    },
    firmwareTargets: [],
    writeRequiresVerifiedCapture: true,
    notes: 'Catalog placeholder only — supply MIB/OIDs or captured responses to enable polling.',
  },
  {
    id: 'mikrotik',
    family: 'MikroTik',
    label: 'MikroTik RouterOS (API / HTTP)',
    matchBrands: ['mikrotik', 'routeros'],
    matchModes: ['API', 'HTTP', 'PPP', 'L3'],
    protocols: ['API', 'HTTP', 'HTTPS'],
    defaultProtocol: 'API',
    readOnlyConnectionTest: 'Read-only system resource / identity request',
    adapterSource: 'src/drivers/mikrotik-driver.ts',
    capabilities: {
      onuList: 'unsupported',
      optical: 'unsupported',
      ponStatus: 'partial',
      macTable: 'partial',
      systemInfo: 'supported',
      reboot: 'unsupported',
      descriptionEdit: 'unsupported',
    },
    firmwareTargets: [],
    writeRequiresVerifiedCapture: true,
    notes: 'Subscriber/PPPoE router integration; ONU optical tables do not apply.',
  },
];

export function getOltDrivers(): readonly OltDriverDescriptor[] {
  return OLT_DRIVER_REGISTRY;
}

function normToken(raw: unknown): string {
  return String(raw || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
}

export function resolveDriverAdapter(
  brand: string,
  mode = 'EPON',
  protocol = '',
): OltDriverDescriptor | null {
  const bNorm = normToken(brand);
  if (!bNorm) return null;
  const mUpper = String(mode || '').trim().toUpperCase();
  const pUpper = String(protocol || '').trim().toUpperCase();

  let best: OltDriverDescriptor | null = null;
  let bestScore = 0;

  for (const driver of OLT_DRIVER_REGISTRY) {
    const brandMatched = driver.matchBrands.some((mb) => {
      const m = normToken(mb);
      return bNorm === m || bNorm.includes(m) || m.includes(bNorm);
    });
    if (!brandMatched) continue;

    let score = 10;
    if (pUpper === 'SSH' && driver.protocols.includes('SSH')) score += 12;
    else if (pUpper && driver.protocols.some((pr) => pr === pUpper)) score += 3;

    if (mUpper) {
      if (driver.matchModes.some((mm) => mm.toUpperCase() === mUpper)) score += 8;
      else if (driver.matchModes.some((mm) => mUpper.includes(mm.toUpperCase()))) score += 5;
      else if (mUpper.includes('SSH') && driver.id.endsWith('-ssh')) score += 9;
    }
    if (driver.id === 'vsol-gpon-r' && /GPON[\s-]*R/.test(mUpper)) score += 4;
    if (driver.id === 'cdata-fd11' && mUpper.includes('FD11')) score += 4;
    if (driver.id === 'cdata-fd12' && mUpper.includes('FD12')) score += 4;
    if (driver.id === 'corelink-epon-old' && mUpper.includes('OLD')) score += 4;
    if (driver.id === 'corelink-epon-new' && !mUpper.includes('OLD') && mUpper.includes('EPON')) score += 2;

    if (score > bestScore) {
      bestScore = score;
      best = driver;
    }
  }

  return best;
}

export function checkDriverCapability(
  driverId: string,
  capability: OltCapability,
): DriverCapabilityCheck {
  const driver = OLT_DRIVER_REGISTRY.find((d) => d.id === driverId);
  if (!driver) {
    return {
      driverId,
      capability,
      supported: false,
      level: 'unsupported',
      status: 'unsupported',
      reason: `Unknown driver adapter "${driverId}".`,
    };
  }
  const level = driver.capabilities[capability];
  if (level === 'unsupported') {
    return {
      driverId: driver.id,
      capability,
      supported: false,
      level,
      status: 'unsupported',
      reason: `${driver.label} does not support "${capability}".`,
    };
  }
  if (level === 'unverified') {
    return {
      driverId: driver.id,
      capability,
      supported: false,
      level,
      status: 'unverified',
      reason: `${driver.label} capability "${capability}" is unverified pending live hardware capture.`,
    };
  }
  return {
    driverId: driver.id,
    capability,
    supported: true,
    level,
    status: 'ok',
    reason:
      level === 'partial'
        ? `${driver.label} supports "${capability}" with firmware-dependent behavior.`
        : `${driver.label} supports "${capability}".`,
  };
}

export function matchFirmwareProfile(
  driverId: string,
  model: string,
  firmware: string,
): FirmwareMatchResult {
  const driver = OLT_DRIVER_REGISTRY.find((d) => d.id === driverId);
  const cleanModel = String(model || '').trim();
  const cleanFw = String(firmware || '').trim();
  if (!driver) {
    return {
      driverId,
      model: cleanModel,
      firmware: cleanFw,
      matched: false,
      verified: false,
      writeAllowed: false,
      note: 'Unknown driver adapter; write operations are blocked.',
    };
  }

  const mNorm = normToken(cleanModel);
  const fNorm = normToken(cleanFw);
  const hit = driver.firmwareTargets.find(
    (t) =>
      mNorm &&
      fNorm &&
      (mNorm.includes(normToken(t.model)) || normToken(t.model).includes(mNorm)) &&
      (fNorm === normToken(t.firmware) || fNorm.startsWith(normToken(t.firmware))),
  );

  if (hit) {
    return {
      driverId: driver.id,
      model: cleanModel,
      firmware: cleanFw,
      matched: true,
      verified: hit.verified,
      writeAllowed: hit.verified || !driver.writeRequiresVerifiedCapture,
      note: hit.notes,
    };
  }

  return {
    driverId: driver.id,
    model: cleanModel,
    firmware: cleanFw,
    matched: false,
    verified: false,
    writeAllowed: false,
    note: `Model "${cleanModel || 'unknown'}" / firmware "${cleanFw || 'unknown'}" has no verified hardware capture for ${driver.label}. Run a read-only connection test first.`,
  };
}

export function getVsolActionCatalog(filter?: {
  access?: 'read' | 'auth' | 'write';
  implementedOnly?: boolean;
}): readonly VsolActionEndpoint[] {
  return VSOL_HTTP_ACTION_CATALOG.filter((item) => {
    if (filter?.access && item.access !== filter.access) return false;
    if (filter?.implementedOnly && !item.implemented) return false;
    return true;
  });
}
