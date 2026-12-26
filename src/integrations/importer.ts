/* eslint-disable @typescript-eslint/no-explicit-any */
import { createHash, randomBytes } from 'node:crypto';
import { inflateRawSync } from 'node:zlib';
import { normalizeMac } from '../olt-client';
import {
  type ImportedCustomerRecord,
  appendConnectionLog,
  loadIntegrationDb,
  saveIntegrationDb,
} from './store';

export const IMPORT_TARGET_FIELDS = [
  { key: 'customerId', label: 'Customer ID', aliases: ['customer_id', 'cust_id', 'cid', 'id', 'code', 'subscriber_id'] },
  { key: 'billId', label: 'Bill ID', aliases: ['bill_id', 'billing_id', 'invoice_id', 'account_no', 'bill_no'] },
  { key: 'name', label: 'Customer Name', aliases: ['name', 'customer_name', 'full_name', 'client_name', 'subscriber'] },
  { key: 'mobile', label: 'Mobile', aliases: ['mobile', 'phone', 'cell', 'contact', 'phone_no', 'mobile_no'] },
  { key: 'address', label: 'Address', aliases: ['address', 'location', 'area', 'zone', 'street'] },
  { key: 'pppoeUsername', label: 'PPPoE Username', aliases: ['pppoe_username', 'pppoe', 'pppoe_user', 'username', 'user_id', 'login'] },
  { key: 'macAddress', label: 'MAC Address', aliases: ['mac', 'mac_address', 'client_mac', 'router_mac', 'caller_mac'] },
  { key: 'oltMac', label: 'OLT MAC', aliases: ['olt_mac', 'olt_mac_address'] },
  { key: 'onuMac', label: 'ONU MAC', aliases: ['onu_mac', 'onu_mac_address', 'ont_mac'] },
  { key: 'serialNumber', label: 'Serial Number', aliases: ['sn', 'serial', 'serial_number', 'onu_sn', 'ont_sn'] },
  { key: 'ponPort', label: 'PON Port', aliases: ['pon', 'pon_port', 'pon_id', 'interface'] },
  { key: 'onuId', label: 'ONU ID', aliases: ['onu_id', 'ont_id', 'onu_index', 'onu'] },
  { key: 'ipAddress', label: 'IP Address', aliases: ['ip', 'ip_address', 'framed_ip', 'static_ip', 'ipv4'] },
  { key: 'package', label: 'Package', aliases: ['package', 'plan', 'profile', 'tariff', 'speed', 'bandwidth'] },
  { key: 'status', label: 'Status', aliases: ['status', 'account_status', 'state'] },
  { key: 'expiryDate', label: 'Expiry Date', aliases: ['expiry', 'expiry_date', 'expire_date', 'valid_till', 'due_date'] },
] as const;

export type ImportFieldKey = (typeof IMPORT_TARGET_FIELDS)[number]['key'];

function parseCsvText(text: string): { headers: string[]; rows: Record<string, string>[] } {
  const clean = text.replace(/^\uFEFF/, '');
  const lines = clean.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length === 0) return { headers: [], rows: [] };

  const sample = lines[0];
  const delimiter =
    sample.split('\t').length > sample.split(',').length
      ? '\t'
      : sample.split(';').length > sample.split(',').length
        ? ';'
        : ',';

  const splitLine = (line: string): string[] => {
    const out: string[] = [];
    let cur = '';
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') {
        if (inQuotes && line[i + 1] === '"') {
          cur += '"';
          i++;
        } else {
          inQuotes = !inQuotes;
        }
      } else if (ch === delimiter && !inQuotes) {
        out.push(cur.trim());
        cur = '';
      } else {
        cur += ch;
      }
    }
    out.push(cur.trim());
    return out;
  };

  const rawHeaders = splitLine(lines[0]).map((h, i) => h || `Column ${i + 1}`);
  const rows: Record<string, string>[] = [];
  for (let r = 1; r < lines.length; r++) {
    const cells = splitLine(lines[r]);
    if (cells.every((c) => !c)) continue;
    const obj: Record<string, string> = {};
    rawHeaders.forEach((h, i) => {
      obj[h] = cells[i] ?? '';
    });
    rows.push(obj);
  }
  return { headers: rawHeaders, rows };
}

function decodeXmlEntities(str: string): string {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

function colRefToIndex(ref: string): number {
  const letters = ref.replace(/[^A-Z]/gi, '').toUpperCase();
  let idx = 0;
  for (let i = 0; i < letters.length; i++) {
    idx = idx * 26 + (letters.charCodeAt(i) - 64);
  }
  return Math.max(0, idx - 1);
}

/**
 * Pure-Node zero-dependency XLSX parser via Central Directory + node:zlib inflateRawSync.
 */
function parseXlsxBuffer(buf: Buffer): { headers: string[]; rows: Record<string, string>[] } {
  const entries = new Map<string, Buffer>();
  let offset = 0;
  let extractedTotal = 0;
  const MAX_TOTAL_UNZIPPED = 25 * 1024 * 1024;

  while (offset + 30 <= buf.length) {
    if (buf.readUInt32LE(offset) !== 0x04034b50) break;
    const flags = buf.readUInt16LE(offset + 6);
    const compression = buf.readUInt16LE(offset + 8);
    let compSize = buf.readUInt32LE(offset + 18);
    const nameLen = buf.readUInt16LE(offset + 26);
    const extraLen = buf.readUInt16LE(offset + 28);
    const name = buf.subarray(offset + 30, offset + 30 + nameLen).toString('utf8');
    const dataStart = offset + 30 + nameLen + extraLen;

    if ((flags & 0x08) !== 0 && compSize === 0) {
      // Find next local file header or central directory signature
      let scan = dataStart;
      while (scan + 4 <= buf.length) {
        const sig = buf.readUInt32LE(scan);
        if (sig === 0x08074b50 || sig === 0x04034b50 || sig === 0x02014b50) break;
        scan++;
      }
      compSize = Math.max(0, scan - dataStart);
      if (buf.readUInt32LE(scan) === 0x08074b50) {
        compSize = buf.readUInt32LE(scan + 8);
      }
    }

    const compressed = buf.subarray(dataStart, Math.min(buf.length, dataStart + compSize));
    let nextOffset = dataStart + compSize;
    if ((flags & 0x08) !== 0 && nextOffset + 16 <= buf.length && buf.readUInt32LE(nextOffset) === 0x08074b50) {
      nextOffset += 16;
    }

    if (
      name === 'xl/sharedStrings.xml' ||
      /^xl\/worksheets\/sheet1\.xml$/i.test(name) ||
      /^xl\/worksheets\/sheet\d+\.xml$/i.test(name)
    ) {
      const content =
        compression === 0
          ? compressed
          : compression === 8
            ? inflateRawSync(compressed)
            : Buffer.alloc(0);
      extractedTotal += content.length;
      if (extractedTotal > MAX_TOTAL_UNZIPPED) {
        throw new Error('XLSX uncompressed XML exceeds safe 25MB limit');
      }
      entries.set(name, content);
    }
    offset = nextOffset;
  }

  const sheetBuf =
    entries.get('xl/worksheets/sheet1.xml') ||
    [...entries.entries()].find(([k]) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(k))?.[1];
  if (!sheetBuf) {
    throw new Error('Could not find worksheet inside XLSX archive (for legacy binary .xls, convert or upload via UI parser)');
  }

  const sharedStrings: string[] = [];
  const ssBuf = entries.get('xl/sharedStrings.xml');
  if (ssBuf) {
    const ssXml = ssBuf.toString('utf8');
    const sis = ssXml.match(/<si[\s>][\s\S]*?<\/si>/gi) || [];
    for (const si of sis) {
      const texts = [...si.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/gi)].map((m) => decodeXmlEntities(m[1]));
      sharedStrings.push(texts.join(''));
    }
  }

  const sheetXml = sheetBuf.toString('utf8');
  const grid: string[][] = [];
  const rowMatches = sheetXml.match(/<row\b[^>]*>[\s\S]*?<\/row>/gi) || [];
  for (const rowXml of rowMatches) {
    const rowArr: string[] = [];
    const cellMatches = rowXml.match(/<c\b([^>]*)>([\s\S]*?)<\/c>/gi) || [];
    for (const cellXml of cellMatches) {
      const rAttr = cellXml.match(/\br=["']([A-Z]+\d+)["']/i)?.[1] || '';
      const tAttr = cellXml.match(/\bt=["']([^"']+)["']/i)?.[1] || '';
      const colIdx = rAttr ? colRefToIndex(rAttr) : rowArr.length;
      let val = '';
      if (tAttr === 'inlineStr') {
        val = decodeXmlEntities(cellXml.match(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/i)?.[1] || '');
      } else {
        const rawV = cellXml.match(/<v>([\s\S]*?)<\/v>/i)?.[1] || '';
        val = tAttr === 's' ? (sharedStrings[Number(rawV)] ?? '') : decodeXmlEntities(rawV);
      }
      rowArr[colIdx] = val.trim();
    }
    if (rowArr.some((v) => Boolean(v))) {
      grid.push(rowArr);
    }
  }

  if (grid.length === 0) return { headers: [], rows: [] };
  const headers = grid[0].map((h, i) => h || `Column ${i + 1}`);
  const rows: Record<string, string>[] = [];
  for (let i = 1; i < grid.length; i++) {
    const obj: Record<string, string> = {};
    headers.forEach((h, col) => {
      obj[h] = grid[i][col] ?? '';
    });
    rows.push(obj);
  }
  return { headers, rows };
}

export function autoDetectColumnMapping(headers: string[]): Partial<Record<ImportFieldKey, string>> {
  const mapping: Partial<Record<ImportFieldKey, string>> = {};
  const normalizedHeaders = headers.map((h) => ({
    raw: h,
    norm: h.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, ''),
  }));

  for (const field of IMPORT_TARGET_FIELDS) {
    const exact = normalizedHeaders.find((h) =>
      field.aliases.some((a) => h.norm === a),
    );
    if (exact) {
      mapping[field.key] = exact.raw;
      continue;
    }
    const partial = normalizedHeaders.find((h) =>
      field.aliases.some((a) => h.norm.includes(a)),
    );
    if (partial) {
      mapping[field.key] = partial.raw;
    }
  }
  return mapping;
}

export function parseUploadedCustomerFile(params: {
  fileName: string;
  contentBase64?: string;
  textContent?: string;
  preParsedRows?: Record<string, any>[];
}): {
  fileName: string;
  headers: string[];
  rows: Record<string, string>[];
  suggestedMapping: Partial<Record<ImportFieldKey, string>>;
} {
  const fileName = String(params.fileName || 'customers.csv');
  if (Array.isArray(params.preParsedRows) && params.preParsedRows.length > 0) {
    const headerSet = new Set<string>();
    const rows: Record<string, string>[] = params.preParsedRows.slice(0, 15000).map((r) => {
      const clean: Record<string, string> = {};
      if (r && typeof r === 'object') {
        for (const [k, v] of Object.entries(r)) {
          const cleanKey = String(k).trim();
          if (!cleanKey || /pass/i.test(cleanKey)) continue; // never retain optional PPPoE password
          headerSet.add(cleanKey);
          clean[cleanKey] = String(v ?? '').trim();
        }
      }
      return clean;
    });
    const headers = [...headerSet];
    return {
      fileName,
      headers,
      rows,
      suggestedMapping: autoDetectColumnMapping(headers),
    };
  }

  let parsed: { headers: string[]; rows: Record<string, string>[] };
  if (params.contentBase64) {
    const cleanB64 = params.contentBase64.replace(/^data:[^;]+;base64,/, '');
    const buf = Buffer.from(cleanB64, 'base64');
    if (buf.length > 10 * 1024 * 1024) {
      throw new Error('Uploaded file exceeds 10MB limit');
    }
    if (buf[0] === 0x50 && buf[1] === 0x4b) {
      parsed = parseXlsxBuffer(buf);
    } else {
      parsed = parseCsvText(buf.toString('utf8'));
    }
  } else if (params.textContent) {
    parsed = parseCsvText(params.textContent);
  } else {
    throw new Error('No file content provided for import');
  }

  const filteredHeaders = parsed.headers.filter((h) => !/pppoe.*pass|password/i.test(h));
  return {
    fileName,
    headers: filteredHeaders,
    rows: parsed.rows.slice(0, 15000),
    suggestedMapping: autoDetectColumnMapping(filteredHeaders),
  };
}

export function commitImportedCustomers(params: {
  fileName: string;
  rows: Record<string, any>[];
  mapping: Partial<Record<ImportFieldKey, string>>;
  replaceExisting?: boolean;
}): {
  batchId: string;
  importedCount: number;
  totalStored: number;
} {
  const db = loadIntegrationDb();
  const batchId = `imp_${Date.now()}_${randomBytes(3).toString('hex')}`;
  const importedAt = new Date().toISOString();
  const m = params.mapping || {};

  const getCell = (row: Record<string, any>, key: ImportFieldKey): string => {
    const col = m[key];
    if (!col) return '';
    return String(row[col] ?? '').trim();
  };

  const normalizedRows: ImportedCustomerRecord[] = [];
  for (const row of params.rows.slice(0, 15000)) {
    if (!row || typeof row !== 'object') continue;
    const customerId = getCell(row, 'customerId');
    const billId = getCell(row, 'billId');
    const name = getCell(row, 'name');
    const pppoeUsername = getCell(row, 'pppoeUsername');
    const macRaw = getCell(row, 'macAddress');
    const oltMacRaw = getCell(row, 'oltMac');
    const onuMacRaw = getCell(row, 'onuMac');
    const serialNumber = getCell(row, 'serialNumber');

    if (!customerId && !billId && !name && !pppoeUsername && !macRaw && !onuMacRaw && !serialNumber) {
      continue;
    }

    const uniqueKey = customerId || pppoeUsername || onuMacRaw || macRaw || serialNumber || name;
    normalizedRows.push({
      id: `cust_${createHash('sha1').update(uniqueKey).digest('hex').slice(0, 12)}`,
      batchId,
      sourceFile: String(params.fileName || 'upload'),
      customerId: customerId || 'N/A',
      billId: billId || customerId || 'N/A',
      name: name || pppoeUsername || 'Unknown',
      mobile: getCell(row, 'mobile') || 'N/A',
      address: getCell(row, 'address') || 'N/A',
      pppoeUsername,
      macAddress: macRaw ? normalizeMac(macRaw).toUpperCase() : '',
      oltMac: oltMacRaw ? normalizeMac(oltMacRaw).toUpperCase() : '',
      onuMac: onuMacRaw ? normalizeMac(onuMacRaw).toUpperCase() : '',
      serialNumber,
      ponPort: getCell(row, 'ponPort') || '',
      onuId: getCell(row, 'onuId') || '',
      ipAddress: getCell(row, 'ipAddress') || '',
      package: getCell(row, 'package') || 'N/A',
      status: getCell(row, 'status') || 'Active',
      expiryDate: getCell(row, 'expiryDate') || 'N/A',
      importedAt,
    });
  }

  if (params.replaceExisting) {
    db.imported_customers = normalizedRows;
  } else {
    const byId = new Map<string, ImportedCustomerRecord>(
      db.imported_customers.map((c) => [c.id, c]),
    );
    for (const rec of normalizedRows) {
      byId.set(rec.id, rec);
    }
    db.imported_customers = [...byId.values()];
  }

  saveIntegrationDb(db);
  appendConnectionLog(
    'import',
    'info',
    params.fileName,
    `Imported ${normalizedRows.length} customer row(s) (total stored: ${db.imported_customers.length})`,
  );

  return {
    batchId,
    importedCount: normalizedRows.length,
    totalStored: db.imported_customers.length,
  };
}
