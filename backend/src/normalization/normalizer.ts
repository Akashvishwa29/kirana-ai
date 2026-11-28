import type Database from 'better-sqlite3';

export type BaseUnit = 'g' | 'ml' | 'pcs';

export interface ProductRecord {
  id: number;
  shop_id: number;
  name: string;
  hindi_name: string | null;
  name_mr?: string | null;
  name_gu?: string | null;
  category: string;
  base_unit: BaseUnit;
  current_stock: number;
  opening_stock?: number;
  opening_stock_verified_date?: string | null;
  unit_conversions_json?: string;
  reorder_pack_size: number;
  supplier_lead_days: number;
  purchase_price: number | null;
  selling_price: number | null;
  purchase_price_paise?: number | null;
  selling_price_paise?: number | null;
  is_archived: number;
}

export function getLocalizedProductName(
  product: { name: string; hindi_name?: string | null; name_mr?: string | null; name_gu?: string | null },
  lang: string
): string {
  if (lang === 'hi' && product.hindi_name) return product.hindi_name;
  if (lang === 'mr' && product.name_mr) return product.name_mr;
  if (lang === 'gu' && product.name_gu) return product.name_gu;
  return product.name;
}

const DEVANAGARI_DIGITS: Record<string, string> = {
  '०': '0',
  '१': '1',
  '२': '2',
  '३': '3',
  '४': '4',
  '५': '5',
  '६': '6',
  '७': '7',
  '८': '8',
  '९': '9',
};

export function normalizeUnicodeAndDigits(input: string): string {
  let out = input.normalize('NFC');
  out = out.replace(/[०-९]/g, (ch) => DEVANAGARI_DIGITS[ch] ?? ch);
  return out;
}

export function normalizeTextKey(input: string): string {
  return normalizeUnicodeAndDigits(input)
    .toLowerCase()
    .replace(/[।.,!?;:'"()[\]{}]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const NUMBER_WORDS: Record<string, number> = {
  // Hindi Devanagari
  'एक': 1,
  'दो': 2,
  'तीन': 3,
  'चार': 4,
  'पांच': 5,
  'पाँच': 5,
  'छह': 6,
  'छः': 6,
  'सात': 7,
  'आठ': 8,
  'नौ': 9,
  'दस': 10,
  'ग्यारह': 11,
  'बारह': 12,
  'तेरह': 13,
  'चौदह': 14,
  'पंद्रह': 15,
  'पन्द्रह': 15,
  'बीस': 20,
  'पच्चीस': 25,
  'तीस': 30,
  'चालीस': 40,
  'पचास': 50,
  'सौ': 100,
  // Roman Hindi
  ek: 1,
  do: 2,
  teen: 3,
  char: 4,
  chaar: 4,
  paanch: 5,
  panch: 5,
  chhah: 6,
  chhe: 6,
  saat: 7,
  aath: 8,
  nau: 9,
  das: 10,
  gyarah: 11,
  barah: 12,
  pandrah: 15,
  bees: 20,
  pachis: 25,
  pachas: 50,
  sau: 100,
  // English
  one: 1,
  a: 1,
  an: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  fifteen: 15,
  twenty: 20,
  twentyfive: 25,
  thirty: 30,
  fifty: 50,
  hundred: 100,
};

const STANDALONE_FRACTIONS: Record<string, number> = {
  'आधा': 0.5,
  'आधी': 0.5,
  'आधे': 0.5,
  aadha: 0.5,
  adha: 0.5,
  half: 0.5,
  'पाव': 0.25,
  pav: 0.25,
  paav: 0.25,
  quarter: 0.25,
  'डेढ़': 1.5,
  'डेढ': 1.5,
  dedh: 1.5,
  'ढाई': 2.5,
  dhai: 2.5,
  'सवा': 1.25,
  sawa: 1.25,
  sava: 1.25,
};

/**
 * Parses natural Hindi/Hinglish/English quantity expressions such as:
 * "5", "५", "पांच", "आधा", "डेढ़", "ढाई", "सवा", "सवा दो", "पौने दो", "साढ़े तीन", "two"
 */
export function parseNaturalQuantity(raw: string): number | null {
  const text = normalizeTextKey(raw);
  if (!text) return null;

  // Numeric directly
  if (/^\d+(?:\.\d+)?$/.test(text)) {
    const val = Number(text);
    return Number.isFinite(val) && val > 0 ? val : null;
  }

  // Compound Hindi expressions:
  // पौने X => X - 0.25 (e.g. पौने दो = 1.75)
  const pauneMatch = text.match(/^(?:पौने|paune|pone)\s+(\S+)$/);
  if (pauneMatch) {
    const base = parseSimpleNumber(pauneMatch[1]);
    if (base !== null && base >= 1) return base - 0.25;
  }

  // सवा X => X + 0.25 (e.g. सवा दो = 2.25)
  const sawaMatch = text.match(/^(?:सवा|sawa|sava)\s+(\S+)$/);
  if (sawaMatch) {
    const base = parseSimpleNumber(sawaMatch[1]);
    if (base !== null) return base + 0.25;
  }

  // साढ़े X => X + 0.5 (e.g. साढ़े तीन = 3.5)
  const sadheMatch = text.match(/^(?:साढ़े|साढे|sadhe)\s+(\S+)$/);
  if (sadheMatch) {
    const base = parseSimpleNumber(sadheMatch[1]);
    if (base !== null) return base + 0.5;
  }

  if (text in STANDALONE_FRACTIONS) {
    return STANDALONE_FRACTIONS[text];
  }

  return parseSimpleNumber(text);
}

function parseSimpleNumber(token: string): number | null {
  if (/^\d+(?:\.\d+)?$/.test(token)) {
    const val = Number(token);
    return Number.isFinite(val) && val > 0 ? val : null;
  }
  if (token in NUMBER_WORDS) {
    return NUMBER_WORDS[token];
  }
  return null;
}

export interface UnitSpec {
  canonicalUnit: string;
  baseUnit: BaseUnit;
  multiplierToBase: number;
}

const UNIT_MAP: Record<string, UnitSpec> = {
  // Weight -> g
  kg: { canonicalUnit: 'kg', baseUnit: 'g', multiplierToBase: 1000 },
  kgs: { canonicalUnit: 'kg', baseUnit: 'g', multiplierToBase: 1000 },
  kilo: { canonicalUnit: 'kg', baseUnit: 'g', multiplierToBase: 1000 },
  kilos: { canonicalUnit: 'kg', baseUnit: 'g', multiplierToBase: 1000 },
  kilogram: { canonicalUnit: 'kg', baseUnit: 'g', multiplierToBase: 1000 },
  kilograms: { canonicalUnit: 'kg', baseUnit: 'g', multiplierToBase: 1000 },
  'किलो': { canonicalUnit: 'kg', baseUnit: 'g', multiplierToBase: 1000 },
  'किलोग्राम': { canonicalUnit: 'kg', baseUnit: 'g', multiplierToBase: 1000 },
  'किग्रा': { canonicalUnit: 'kg', baseUnit: 'g', multiplierToBase: 1000 },
  g: { canonicalUnit: 'g', baseUnit: 'g', multiplierToBase: 1 },
  gm: { canonicalUnit: 'g', baseUnit: 'g', multiplierToBase: 1 },
  gms: { canonicalUnit: 'g', baseUnit: 'g', multiplierToBase: 1 },
  gram: { canonicalUnit: 'g', baseUnit: 'g', multiplierToBase: 1 },
  grams: { canonicalUnit: 'g', baseUnit: 'g', multiplierToBase: 1 },
  'ग्राम': { canonicalUnit: 'g', baseUnit: 'g', multiplierToBase: 1 },
  quintal: { canonicalUnit: 'quintal', baseUnit: 'g', multiplierToBase: 100000 },
  quintals: { canonicalUnit: 'quintal', baseUnit: 'g', multiplierToBase: 100000 },
  'क्विंटल': { canonicalUnit: 'quintal', baseUnit: 'g', multiplierToBase: 100000 },

  // Volume -> ml
  l: { canonicalUnit: 'L', baseUnit: 'ml', multiplierToBase: 1000 },
  lt: { canonicalUnit: 'L', baseUnit: 'ml', multiplierToBase: 1000 },
  ltr: { canonicalUnit: 'L', baseUnit: 'ml', multiplierToBase: 1000 },
  ltrs: { canonicalUnit: 'L', baseUnit: 'ml', multiplierToBase: 1000 },
  liter: { canonicalUnit: 'L', baseUnit: 'ml', multiplierToBase: 1000 },
  liters: { canonicalUnit: 'L', baseUnit: 'ml', multiplierToBase: 1000 },
  litre: { canonicalUnit: 'L', baseUnit: 'ml', multiplierToBase: 1000 },
  litres: { canonicalUnit: 'L', baseUnit: 'ml', multiplierToBase: 1000 },
  'लीटर': { canonicalUnit: 'L', baseUnit: 'ml', multiplierToBase: 1000 },
  'लिटर': { canonicalUnit: 'L', baseUnit: 'ml', multiplierToBase: 1000 },
  ml: { canonicalUnit: 'ml', baseUnit: 'ml', multiplierToBase: 1 },
  milliliter: { canonicalUnit: 'ml', baseUnit: 'ml', multiplierToBase: 1 },
  milliliters: { canonicalUnit: 'ml', baseUnit: 'ml', multiplierToBase: 1 },
  millilitre: { canonicalUnit: 'ml', baseUnit: 'ml', multiplierToBase: 1 },
  millilitres: { canonicalUnit: 'ml', baseUnit: 'ml', multiplierToBase: 1 },
  'मिलीलीटर': { canonicalUnit: 'ml', baseUnit: 'ml', multiplierToBase: 1 },
  'मिली': { canonicalUnit: 'ml', baseUnit: 'ml', multiplierToBase: 1 },

  // Count -> pcs
  pc: { canonicalUnit: 'pcs', baseUnit: 'pcs', multiplierToBase: 1 },
  pcs: { canonicalUnit: 'pcs', baseUnit: 'pcs', multiplierToBase: 1 },
  piece: { canonicalUnit: 'pcs', baseUnit: 'pcs', multiplierToBase: 1 },
  pieces: { canonicalUnit: 'pcs', baseUnit: 'pcs', multiplierToBase: 1 },
  unit: { canonicalUnit: 'pcs', baseUnit: 'pcs', multiplierToBase: 1 },
  units: { canonicalUnit: 'pcs', baseUnit: 'pcs', multiplierToBase: 1 },
  'पीस': { canonicalUnit: 'pcs', baseUnit: 'pcs', multiplierToBase: 1 },
  'नग': { canonicalUnit: 'pcs', baseUnit: 'pcs', multiplierToBase: 1 },
  dozen: { canonicalUnit: 'dozen', baseUnit: 'pcs', multiplierToBase: 12 },
  dozens: { canonicalUnit: 'dozen', baseUnit: 'pcs', multiplierToBase: 12 },
  darjan: { canonicalUnit: 'dozen', baseUnit: 'pcs', multiplierToBase: 12 },
  'दर्जन': { canonicalUnit: 'dozen', baseUnit: 'pcs', multiplierToBase: 12 },
};

export const AMBIGUOUS_CONTAINERS = new Set([
  'packet', 'packets', 'pack', 'packs', 'pkt', 'पैक', 'पैकेट',
  'bora', 'bori', 'sack', 'sacks', 'bag', 'bags', 'बोरी', 'बोरा',
  'box', 'boxes', 'carton', 'cartons', 'peti', 'dibba', 'डिब्बा', 'पेटी',
  'bottle', 'bottles', 'jar', 'jars', 'बोतल',
]);

export function resolveUnit(rawUnit: string): UnitSpec | null {
  const key = normalizeTextKey(rawUnit);
  return UNIT_MAP[key] ?? null;
}

export function isAmbiguousContainerUnit(rawUnit: string): boolean {
  const key = normalizeTextKey(rawUnit);
  return AMBIGUOUS_CONTAINERS.has(key);
}

/**
 * Converts a display quantity + unit into safe integer base units.
 * Rejects incompatible units, non-positive quantities, and fractional base units (e.g. 0.5 pcs or 0.1 g).
 */
const BOX_ALIASES = new Set(['box', 'boxes', 'carton', 'cartons', 'peti', 'dibba', 'डिब्बा', 'पेटी', 'બોક્સ']);
const PACKET_ALIASES = new Set(['packet', 'packets', 'pack', 'packs', 'pkt', 'पैक', 'पैकेट', 'पॅकेट', 'પેકેટ']);

export function convertToBaseUnits(
  qty: number,
  rawUnit: string,
  expectedBaseUnit: BaseUnit,
  unitConversionsJson?: string
): { ok: true; baseQty: number; canonicalUnit: string } | { ok: false; error: string } {
  if (!Number.isFinite(qty) || qty <= 0) {
    return { ok: false, error: `Quantity must be a positive number (received ${qty})` };
  }
  const unitKey = normalizeTextKey(rawUnit);
  const customKey = BOX_ALIASES.has(unitKey) ? 'box' : PACKET_ALIASES.has(unitKey) ? 'packet' : unitKey;
  const configured = JSON.parse(unitConversionsJson ?? '{}') as Record<string, number>;
  const baseSpec = resolveUnit(rawUnit);
  const factor = Object.hasOwn(configured, customKey) ? configured[customKey] : undefined;
  const spec = baseSpec ?? (factor !== undefined
    ? { canonicalUnit: customKey, baseUnit: expectedBaseUnit, multiplierToBase: factor }
    : expectedBaseUnit === 'pcs' && customKey === 'packet'
      ? { canonicalUnit: 'pcs', baseUnit: expectedBaseUnit, multiplierToBase: 1 }
      : null);
  if (!spec) {
    if (isAmbiguousContainerUnit(rawUnit)) {
      return {
        ok: false,
        error: `Container unit "${rawUnit}" has no standard size. Please specify exact weight, volume, or pieces.`,
      };
    }
    return { ok: false, error: `Unknown unit "${rawUnit}"` };
  }
  if (spec.baseUnit !== expectedBaseUnit) {
    return {
      ok: false,
      error: `Unit "${rawUnit}" (${spec.baseUnit}) is incompatible with product base unit "${expectedBaseUnit}"`,
    };
  }
  const exact = qty * spec.multiplierToBase;
  const rounded = Math.round(exact);
  if (Math.abs(exact - rounded) > 1e-6 || !Number.isSafeInteger(rounded) || rounded <= 0) {
    return {
      ok: false,
      error: `Quantity ${qty} ${rawUnit} cannot be represented safely as an integer in base unit "${expectedBaseUnit}"`,
    };
  }
  return { ok: true, baseQty: rounded, canonicalUnit: spec.canonicalUnit };
}

export function formatBaseQuantity(baseQty: number, baseUnit: BaseUnit): { value: number; unit: string; display: string } {
  if (baseUnit === 'g') {
    if (Math.abs(baseQty) >= 1000 || baseQty === 0) {
      const kg = Number((baseQty / 1000).toFixed(3));
      return { value: kg, unit: 'kg', display: `${kg} kg` };
    }
    return { value: baseQty, unit: 'g', display: `${baseQty} g` };
  }
  if (baseUnit === 'ml') {
    if (Math.abs(baseQty) >= 1000 || baseQty === 0) {
      const l = Number((baseQty / 1000).toFixed(3));
      return { value: l, unit: 'L', display: `${l} L` };
    }
    return { value: baseQty, unit: 'ml', display: `${baseQty} ml` };
  }
  return { value: baseQty, unit: 'pcs', display: `${baseQty} pcs` };
}

export function toStandardDisplayUnit(baseQty: number, baseUnit: BaseUnit): { value: number; unit: string } {
  if (baseUnit === 'g') return { value: Number((baseQty / 1000).toFixed(4)), unit: 'kg' };
  if (baseUnit === 'ml') return { value: Number((baseQty / 1000).toFixed(4)), unit: 'L' };
  return { value: baseQty, unit: 'pcs' };
}

export function getStandardUnitLabel(baseUnit: BaseUnit): string {
  if (baseUnit === 'g') return 'kg';
  if (baseUnit === 'ml') return 'L';
  return 'pcs';
}

export interface ProductResolution {
  status: 'MATCHED' | 'AMBIGUOUS' | 'UNKNOWN';
  product: ProductRecord | null;
  candidates: ProductRecord[];
}

const AMBIGUOUS_GENERIC_TERMS = new Set(['दाल', 'डाळ', 'દાળ', 'dal', 'तेल', 'તેલ', 'tel', 'oil', 'मसाला', 'masala']);

export function normalizedPackageLabel(name: string): string {
  return normalizeTextKey(normalizeUnicodeAndDigits(name).toLowerCase().replace(
    /(\d+(?:[.,]\d+)?)\s*(kilograms?|kgs?|grams?|gms?|g|millilit(?:er|re)s?|mls?|lit(?:er|re)s?|ltrs?|l)\b/g,
    (_value, n: string, unit: string) => {
      const amount = Number(n.replace(',', '.'));
      const weight = /^(?:k|g)/.test(unit);
      const factor = /^(?:k|l)/.test(unit) ? 1000 : 1;
      return `${amount * factor}${weight ? 'g' : 'ml'}`;
    },
  ));
}

export function packageSizes(name: string): string[] {
  return Array.from(normalizedPackageLabel(name).matchAll(/(?:^|\s)(\d+(?:\.\d+)?(?:ml|g))(?=\s|$)/g), (match) => match[1]);
}

export function packageSizeMatches(bill: string, catalog: string): boolean {
  const actual = packageSizes(bill);
  const expected = packageSizes(catalog);
  return !actual.length || (actual.length === expected.length && actual.every((size, index) => size === expected[index]));
}

export function resolveProductName(
  db: Database.Database,
  shopId: number,
  rawName: string
): ProductResolution {
  const norm = normalizeTextKey(rawName);
  if (!norm) {
    return { status: 'UNKNOWN', product: null, candidates: [] };
  }

  const products = db
    .prepare('SELECT * FROM products WHERE shop_id = ? AND is_archived = 0')
    .all(shopId) as ProductRecord[];

  // 1. Exact product name, hindi_name, name_mr, or name_gu match
  for (const p of products) {
    if (
      normalizeTextKey(p.name) === norm ||
      (p.hindi_name && normalizeTextKey(p.hindi_name) === norm) ||
      (p.name_mr && normalizeTextKey(p.name_mr) === norm) ||
      (p.name_gu && normalizeTextKey(p.name_gu) === norm)
    ) {
      return { status: 'MATCHED', product: p, candidates: [p] };
    }
  }

  // 2. Exact alias match
  const aliasMatches = db
    .prepare(
      `SELECT p.* FROM product_aliases pa
       JOIN products p ON p.id = pa.product_id
       WHERE p.shop_id = ? AND p.is_archived = 0 AND pa.normalized_alias = ?`
    )
    .all(shopId, norm) as ProductRecord[];

  if (aliasMatches.length === 1) {
    return { status: 'MATCHED', product: aliasMatches[0], candidates: aliasMatches };
  }
  if (aliasMatches.length > 1) {
    return { status: 'AMBIGUOUS', product: null, candidates: aliasMatches };
  }

  // 3. Explicit generic ambiguous terms (e.g., "दाल" when multiple dals exist)
  if (AMBIGUOUS_GENERIC_TERMS.has(norm)) {
    const partial = products.filter((p) => {
      const en = normalizeTextKey(p.name);
      const hi = p.hindi_name ? normalizeTextKey(p.hindi_name) : '';
      return en.includes(norm) || hi.includes(norm) || (norm === 'oil' && en.includes('oil')) || (norm === 'तेल' && hi.includes('तेल'));
    });
    if (partial.length > 1) {
      return { status: 'AMBIGUOUS', product: null, candidates: partial };
    }
    if (partial.length === 1) {
      return { status: 'MATCHED', product: partial[0], candidates: partial };
    }
  }

  // 4. Token-contained match only if uniquely matches one product and is not a generic ambiguous word
  const partialMatches = products.filter((p) => {
    const en = normalizeTextKey(p.name);
    const hi = p.hindi_name ? normalizeTextKey(p.hindi_name) : '';
    const mr = p.name_mr ? normalizeTextKey(p.name_mr) : '';
    const gu = p.name_gu ? normalizeTextKey(p.name_gu) : '';
    return (
      (en.includes(norm) && norm.length >= 3) ||
      (hi.includes(norm) && norm.length >= 2) ||
      (mr.includes(norm) && norm.length >= 2) ||
      (gu.includes(norm) && norm.length >= 2)
    );
  });

  if (partialMatches.length === 1) {
    return { status: 'MATCHED', product: partialMatches[0], candidates: partialMatches };
  }
  if (partialMatches.length > 1) {
    return { status: 'AMBIGUOUS', product: null, candidates: partialMatches };
  }

  return { status: 'UNKNOWN', product: null, candidates: [] };
}
