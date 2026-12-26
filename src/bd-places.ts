import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export type PlaceKind = 'district' | 'upazila' | 'union' | 'bazar' | 'place';

export interface GazetteerEntry {
  n: string;
  bn: string;
  p?: string;
  lat: number;
  lon: number;
  kind?: PlaceKind;
}

interface GazetteerData {
  d: GazetteerEntry[];
  u: GazetteerEntry[];
  un: GazetteerEntry[];
}

export interface BdPlaceHit {
  name: string;
  display_name: string;
  bn: string;
  en: string;
  lat: number;
  lon: number;
  type: string;
  kind: PlaceKind;
  parent: string;
}

function loadGazetteerData(): GazetteerData {
  const candidates = [
    join(process.cwd(), 'public/data/bd-gazetteer.json'),
    join(import.meta.dirname, '../browser/data/bd-gazetteer.json'),
    join(import.meta.dirname, '../public/data/bd-gazetteer.json'),
    join(import.meta.dirname, '../../public/data/bd-gazetteer.json'),
    join(import.meta.dirname, 'data/bd-gazetteer.json'),
  ];
  for (const filePath of candidates) {
    try {
      if (existsSync(filePath)) {
        const parsed = JSON.parse(readFileSync(filePath, 'utf8')) as GazetteerData;
        if (parsed && Array.isArray(parsed.d) && Array.isArray(parsed.u) && Array.isArray(parsed.un)) {
          return parsed;
        }
      }
    } catch {
      // Try next candidate path
    }
  }
  return { d: [], u: [], un: [] };
}

let cachedGaz: GazetteerData | null = null;
function getGazetteer(): GazetteerData {
  if (!cachedGaz) {
    cachedGaz = loadGazetteerData();
  }
  return cachedGaz;
}

const EXTRA_BAZARS: GazetteerEntry[] = [
  { n: 'Juri Bazar', bn: 'জুড়ী বাজার (কামিনীগঞ্জ বাজার)', p: 'জুড়ী, মৌলভীবাজার', lat: 24.5972, lon: 92.1139, kind: 'bazar' },
  { n: 'Kamininganj Bazar', bn: 'কামিনীগঞ্জ বাজার', p: 'জুড়ী, মৌলভীবাজার', lat: 24.5975, lon: 92.1142, kind: 'bazar' },
  { n: 'Bhabaniganj Bazar', bn: 'ভবানীগঞ্জ বাজার', p: 'জুড়ী, মৌলভীবাজার', lat: 24.5964, lon: 92.1105, kind: 'bazar' },
  { n: 'Fultola Bazar', bn: 'ফুলতলা বাজার', p: 'জুড়ী, মৌলভীবাজার', lat: 24.5179, lon: 92.1642, kind: 'bazar' },
  { n: 'Goalbari Bazar', bn: 'গোয়ালবাড়ী বাজার', p: 'জুড়ী, মৌলভীবাজার', lat: 24.5608, lon: 92.1381, kind: 'bazar' },
  { n: 'Sagornal Bazar', bn: 'সাগরনাল বাজার', p: 'জুড়ী, মৌলভীবাজার', lat: 24.5449, lon: 92.1422, kind: 'bazar' },
  { n: 'Jaifarnagar Bazar', bn: 'জায়ফরনগর বাজার', p: 'জুড়ী, মৌলভীবাজার', lat: 24.6182, lon: 92.0914, kind: 'bazar' },
  { n: 'Naya Bazar Juri', bn: 'নয়া বাজার (পূর্ব জুড়ী)', p: 'জুড়ী, মৌলভীবাজার', lat: 24.5882, lon: 92.1425, kind: 'bazar' },
  { n: 'Paschim Juri Bazar', bn: 'পশ্চিম জুড়ী বাজার', p: 'জুড়ী, মৌলভীবাজার', lat: 24.6078, lon: 92.0942, kind: 'bazar' },
  { n: 'Juri Railway Station', bn: 'জুড়ী রেল স্টেশন', p: 'জুড়ী, মৌলভীবাজার', lat: 24.6024, lon: 92.1117, kind: 'bazar' },
  { n: 'Barlekha Bazar', bn: 'বড়লেখা বাজার', p: 'বড়লেখা, মৌলভীবাজার', lat: 24.7042, lon: 92.2017, kind: 'bazar' },
  { n: 'Kulaura Bazar', bn: 'কুলাউড়া বাজার', p: 'কুলাউড়া, মৌলভীবাজার', lat: 24.5205, lon: 92.0329, kind: 'bazar' },
  { n: 'Moulvibazar Town', bn: 'মৌলভীবাজার শহর', p: 'মৌলভীবাজার', lat: 24.4829, lon: 91.7774, kind: 'bazar' },
  { n: 'Sreemangal Bazar', bn: 'শ্রীমঙ্গল বাজার', p: 'শ্রীমঙ্গল, মৌলভীবাজার', lat: 24.3065, lon: 91.7296, kind: 'bazar' },
  { n: 'Kamalganj Bazar', bn: 'কমলগঞ্জ (ভানুগাছ) বাজার', p: 'কমলগঞ্জ, মৌলভীবাজার', lat: 24.3469, lon: 91.8551, kind: 'bazar' },
  { n: 'Rajnagar Bazar', bn: 'রাজনগর বাজার', p: 'রাজনগর, মৌলভীবাজার', lat: 24.5177, lon: 91.8744, kind: 'bazar' },
  { n: 'Beanibazar Town', bn: 'বিয়ানীবাজার', p: 'সিলেট', lat: 24.8286, lon: 92.1642, kind: 'bazar' },
  { n: 'Golapganj Bazar', bn: 'গোলাপগঞ্জ বাজার', p: 'সিলেট', lat: 24.8552, lon: 92.0124, kind: 'bazar' },
  { n: 'Fenchuganj Bazar', bn: 'ফেঞ্চুগঞ্জ বাজার', p: 'সিলেট', lat: 24.7024, lon: 91.9465, kind: 'bazar' },
  { n: 'Zindabazar Sylhet', bn: 'জিন্দাবাজার, সিলেট', p: 'সিলেট', lat: 24.8949, lon: 91.8687, kind: 'bazar' },
  { n: 'Dakshinbagh Bazar', bn: 'দক্ষিণভাগ বাজার', p: 'বড়লেখা, মৌলভীবাজার', lat: 24.6632, lon: 92.1869, kind: 'bazar' },
  { n: 'Kathaltali Bazar', bn: 'কাঁঠালতলী বাজার', p: 'বড়লেখা, মৌলভীবাজার', lat: 24.6821, lon: 92.1945, kind: 'bazar' },
  { n: 'Kuchai Bazar', bn: 'কুচাই বাজার', p: 'জুড়ী, মৌলভীবাজার', lat: 24.5735, lon: 92.1261, kind: 'bazar' },
  { n: 'Hakaluki Bazar', bn: 'হাকালুকি হাওর ও বাজার', p: 'জুড়ী, মৌলভীবাজার', lat: 24.6395, lon: 92.0498, kind: 'bazar' },
];

export function normalizeBdText(raw: string): string {
  return String(raw || '')
    .normalize('NFC')
    .toLowerCase()
    .replace(/\u09dc/g, 'ড়')
    .replace(/\u09dd/g, 'ঢ়')
    .replace(/\u09df/g, 'য়')
    .replace(/ড়/g, 'র')
    .replace(/ঢ়/g, 'র')
    .replace(/য়/g, 'য়')
    .replace(/ূ/g, 'ু')
    .replace(/ী/g, 'ি')
    .replace(/শ|ষ/g, 'স')
    .replace(/ৌ/g, 'ো')
    .replace(/(উপজেলা|জেলা|বাজার|ইউনিয়ন|ইউনিয়ন|পৌরসভা|সদর|upazila|district|union|bazar|bazaar|market)/gi, ' ')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function makeHit(e: GazetteerEntry, kind: PlaceKind): BdPlaceHit {
  const typeLabel =
    kind === 'district'
      ? 'District / জেলা'
      : kind === 'upazila'
        ? 'Upazila / উপজেলা'
        : kind === 'union'
          ? 'Union / ইউনিয়ন'
          : 'Bazar / বাজার';
  const mainName = e.bn ? `${e.bn} (${e.n})` : e.n;
  const displayName = e.p ? `${mainName}, ${e.p}, Bangladesh` : `${mainName}, Bangladesh`;
  return {
    name: e.bn || e.n,
    display_name: displayName,
    bn: e.bn || e.n,
    en: e.n || e.bn,
    lat: e.lat,
    lon: e.lon,
    type: typeLabel,
    kind,
    parent: e.p || '',
  };
}

interface IndexedPlace {
  entry: GazetteerEntry;
  kind: PlaceKind;
  normBn: string;
  normEn: string;
  normRaw: string;
  hit: BdPlaceHit;
}

let cachedIndex: IndexedPlace[] | null = null;
function getIndex(): IndexedPlace[] {
  if (cachedIndex) return cachedIndex;
  const gaz = getGazetteer();
  const list: IndexedPlace[] = [];
  const push = (arr: GazetteerEntry[], kind: PlaceKind) => {
    for (const entry of arr) {
      if (!Number.isFinite(entry.lat) || !Number.isFinite(entry.lon) || (entry.lat === 0 && entry.lon === 0)) continue;
      list.push({
        entry,
        kind,
        normBn: normalizeBdText(entry.bn),
        normEn: normalizeBdText(entry.n),
        normRaw: `${entry.bn} ${entry.n} ${entry.p || ''}`.normalize('NFC').toLowerCase(),
        hit: makeHit(entry, kind),
      });
    }
  };
  push(EXTRA_BAZARS, 'bazar');
  push(gaz.d, 'district');
  push(gaz.u, 'upazila');
  push(gaz.un, 'union');
  cachedIndex = list;
  return list;
}

export function searchBdPlaces(rawQuery: string, limit = 10): BdPlaceHit[] {
  const raw = String(rawQuery || '').normalize('NFC').toLowerCase().trim();
  const norm = normalizeBdText(raw);
  if (!raw && !norm) return [];

  const tokens = (norm || raw).split(' ').filter(Boolean);
  const scored: { hit: BdPlaceHit; score: number }[] = [];

  for (const item of getIndex()) {
    let score = 0;
    if (norm) {
      if (item.normBn === norm || item.normEn === norm) {
        score = 120;
      } else if (item.normBn.startsWith(norm) || item.normEn.startsWith(norm)) {
        score = 95;
      } else if (item.normBn.includes(norm) || item.normEn.includes(norm)) {
        score = 72;
      } else if (tokens.length > 1 && tokens.every((t) => item.normRaw.includes(t) || item.normBn.includes(t) || item.normEn.includes(t))) {
        score = 60;
      }
    }
    if (score === 0 && item.normRaw.includes(raw)) {
      score = 65;
    }
    if (score > 0) {
      if (item.kind === 'upazila') score += 12;
      else if (item.kind === 'district') score += 10;
      else if (item.kind === 'bazar') score += 8;
      scored.push({ hit: item.hit, score });
    }
  }

  scored.sort((a, b) => b.score - a.score);
  const out: BdPlaceHit[] = [];
  const seen = new Set<string>();
  for (const s of scored) {
    const key = `${s.hit.kind}:${s.hit.lat.toFixed(3)}:${s.hit.lon.toFixed(3)}:${s.hit.en.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(s.hit);
    if (out.length >= limit) break;
  }
  return out;
}

interface OverpassCacheEntry {
  expiresAt: number;
  items: BdPlaceHit[];
}

interface OverpassElement {
  lat?: number;
  lon?: number;
  center?: { lat?: number; lon?: number };
  tags?: Record<string, string>;
}

interface OverpassResponse {
  elements?: OverpassElement[];
}

const overpassCache = new Map<string, OverpassCacheEntry>();

async function fetchOsmPlacesInView(s: number, w: number, n: number, e: number): Promise<BdPlaceHit[]> {
  const key = `${s.toFixed(2)},${w.toFixed(2)},${n.toFixed(2)},${e.toFixed(2)}`;
  const cached = overpassCache.get(key);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.items;
  }

  const latSpan = Math.abs(n - s);
  const lonSpan = Math.abs(e - w);
  if (latSpan > 0.45 || lonSpan > 0.45) {
    return [];
  }

  const query = `[out:json][timeout:6];(node["amenity"="marketplace"](${s},${w},${n},${e});way["amenity"="marketplace"](${s},${w},${n},${e});node["place"~"^(town|village|hamlet|suburb|neighbourhood|locality)$"](${s},${w},${n},${e}););out center 80;`;

  try {
    const res = await fetch('https://overpass-api.de/api/interpreter', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
        'User-Agent': 'OLT-Hub-FTTH-Map/1.0',
      },
      body: `data=${encodeURIComponent(query)}`,
      signal: AbortSignal.timeout(4500),
    });
    if (!res.ok) return [];
    const data = (await res.json()) as OverpassResponse;
    const elements = Array.isArray(data?.elements) ? data.elements : [];
    const items: BdPlaceHit[] = [];

    for (const el of elements) {
      const lat = Number(el?.lat ?? el?.center?.lat);
      const lon = Number(el?.lon ?? el?.center?.lon);
      const tags = el?.tags || {};
      const bn = String(tags['name:bn'] || tags['name'] || '').trim();
      const en = String(tags['name:en'] || tags['name'] || bn).trim();
      if (!Number.isFinite(lat) || !Number.isFinite(lon) || (!bn && !en)) continue;
      const isBazar = tags['amenity'] === 'marketplace' || /bazar|bazaar|বাজার|হাট/i.test(`${bn} ${en}`);
      const kind: PlaceKind = isBazar ? 'bazar' : 'place';
      items.push({
        name: bn || en,
        display_name: bn && en && bn !== en ? `${bn} (${en})` : bn || en,
        bn: bn || en,
        en: en || bn,
        lat,
        lon,
        type: isBazar ? 'Bazar / বাজার' : String(tags['place'] || 'Area'),
        kind,
        parent: '',
      });
    }

    if (overpassCache.size > 120) {
      const oldest = overpassCache.keys().next().value;
      if (oldest) overpassCache.delete(oldest);
    }
    overpassCache.set(key, { expiresAt: Date.now() + 10 * 60 * 1000, items });
    return items;
  } catch {
    return [];
  }
}

export async function getPlacesInView(
  s: number,
  w: number,
  n: number,
  e: number,
  zoom: number,
): Promise<BdPlaceHit[]> {
  const gaz = getGazetteer();
  const out: BdPlaceHit[] = [];
  const inBox = (lat: number, lon: number) => lat >= s && lat <= n && lon >= w && lon <= e;

  for (const d of gaz.d) {
    if (zoom >= 6 && zoom <= 14 && inBox(d.lat, d.lon)) {
      out.push(makeHit(d, 'district'));
    }
  }
  for (const u of gaz.u) {
    if (zoom >= 10 && inBox(u.lat, u.lon)) {
      out.push(makeHit(u, 'upazila'));
    }
  }
  for (const b of EXTRA_BAZARS) {
    if (zoom >= 12 && inBox(b.lat, b.lon)) {
      out.push(makeHit(b, 'bazar'));
    }
  }
  if (zoom >= 12) {
    for (const un of gaz.un) {
      if (inBox(un.lat, un.lon)) {
        out.push(makeHit(un, 'union'));
      }
      if (out.length >= 90) break;
    }
  }

  if (zoom >= 13 && out.length < 110) {
    const osmHits = await fetchOsmPlacesInView(s, w, n, e);
    for (const h of osmHits) {
      const duplicate = out.some(
        (existing) =>
          Math.abs(existing.lat - h.lat) < 0.0025 &&
          Math.abs(existing.lon - h.lon) < 0.0025,
      );
      if (!duplicate) {
        out.push(h);
      }
      if (out.length >= 130) break;
    }
  }

  return out;
}
