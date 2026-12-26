import { describe, it, expect } from 'vitest';
import {
  OLT_DRIVER_REGISTRY,
  checkDriverCapability,
  getVsolActionCatalog,
  matchFirmwareProfile,
  resolveDriverAdapter,
} from '../drivers/driver-registry';

describe('OLT driver capability registry', () => {
  it('separates adapters across exact brand/model/protocol families', () => {
    const ids = new Set(OLT_DRIVER_REGISTRY.map((d) => d.id));
    expect(ids.has('vsol-epon')).toBe(true);
    expect(ids.has('vsol-gpon')).toBe(true);
    expect(ids.has('vsol-gpon-r')).toBe(true);
    expect(ids.has('cdata-fd11')).toBe(true);
    expect(ids.has('cdata-fd12')).toBe(true);
    expect(ids.has('cdata-gpon')).toBe(true);
    expect(ids.has('bdcom-epon')).toBe(true);
    expect(ids.has('bdcom-gpon')).toBe(true);
    expect(ids.has('bdcom-ssh')).toBe(true);
    expect(ids.has('corelink-epon-old')).toBe(true);
    expect(ids.has('corelink-epon-new')).toBe(true);
    expect(ids.has('hsgq-epon')).toBe(true);
    expect(ids.has('richerlink')).toBe(true);
    expect(ids.has('huawei')).toBe(true);
    expect(ids.has('tbs')).toBe(true);
    expect(ids.has('pyhome')).toBe(true);
    expect(ids.has('fiberhome')).toBe(true);
  });

  it('resolves brand and mode to the most specific adapter', () => {
    expect(resolveDriverAdapter('V-SOL', 'GPON R')?.id).toBe('vsol-gpon-r');
    expect(resolveDriverAdapter('VSOL', 'EPON')?.id).toBe('vsol-epon');
    expect(resolveDriverAdapter('C-DATA', 'FD11')?.id).toBe('cdata-fd11');
    expect(resolveDriverAdapter('C-DATA', 'FD12')?.id).toBe('cdata-fd12');
    expect(resolveDriverAdapter('BDCOM', 'EPON', 'SSH')?.id).toBe('bdcom-ssh');
    expect(resolveDriverAdapter('Corelink', 'EPON OLD')?.id).toBe('corelink-epon-old');
  });

  it('reports unsupported operations honestly instead of faking success', () => {
    expect(checkDriverCapability('cdata-fd11', 'reboot').status).toBe('unsupported');
    expect(checkDriverCapability('bdcom-ssh', 'onuList').status).toBe('unsupported');
    expect(checkDriverCapability('fiberhome', 'onuList').status).toBe('unsupported');
    expect(checkDriverCapability('vsol-epon', 'onuList').supported).toBe(true);
  });

  it('marks V-SOL V1600D V1.56 as unverified and blocks writes until captured', () => {
    const match = matchFirmwareProfile('vsol-epon', 'V1600D', 'V1.56');
    expect(match.matched).toBe(true);
    expect(match.verified).toBe(false);
    expect(match.writeAllowed).toBe(false);
  });

  it('separates read-only V-SOL /action/ endpoints from write endpoints', () => {
    const writes = getVsolActionCatalog({ access: 'write' });
    expect(writes.length).toBeGreaterThan(0);
    expect(writes.every((e) => !e.safeForConnectionTest)).toBe(true);

    const reads = getVsolActionCatalog({ access: 'read' });
    expect(reads.some((e) => e.path === '/action/system_info.html')).toBe(true);
    expect(reads.some((e) => e.path === '/action/onuauthinfo.html')).toBe(true);
    expect(reads.every((e) => e.safeForConnectionTest)).toBe(true);
  });
});
