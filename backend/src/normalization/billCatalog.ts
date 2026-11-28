import type Database from 'better-sqlite3';
import { normalizedPackageLabel, normalizeTextKey, ProductRecord } from './normalizer.js';

// These are equivalent product names. Brand names and broader categories are excluded.
const synonyms: Record<string, string[]> = {
  'wheat flour': ['atta', 'aata', 'gehu ka atta', 'आटा', 'गेहूं का आटा', 'गहू पीठ', 'घઉંનો લોટ'],
  rice: ['chawal', 'chaval', 'चावल', 'तांदूळ', 'ચોખા'],
  sugar: ['chini', 'cheeni', 'shakkar', 'चीनी', 'शक्कर', 'साखर', 'ખાંડ'],
  'mustard oil': ['sarson tel', 'sarso tel', 'सरसों तेल', 'सरसों का तेल', 'मोहरी तेल', 'સરસવનું તેલ'],
  'toor dal': ['arhar dal', 'tuvar dal', 'तूर दाल', 'अरहर दाल', 'तूर डाळ', 'તુવેર દાળ'],
  salt: ['namak', 'नमक', 'मीठ', 'મીઠું'],
  tea: ['tea leaves', 'chai patti', 'चाय पत्ती', 'ચા પત્તી'],
  milk: ['doodh', 'dudh', 'दूध', 'દૂધ'],
  biscuit: ['biscuits', 'बिस्कुट', 'બિસ્કિટ'],
  besan: ['gram flour', 'बेसन', 'ચણાનો લોટ'],
  turmeric: ['haldi', 'हल्दी', 'હળદર'],
  cumin: ['jeera', 'jira', 'जीरा', 'જીરું'],
};

export interface BillCatalogProduct extends ProductRecord {
  bill_aliases: string[];
}

export function readBillCatalog(db: Database.Database, shopId: number): BillCatalogProduct[] {
  const rows = db.prepare(`SELECT p.*,
    COALESCE((SELECT json_group_array(alias) FROM product_aliases
      WHERE product_id=p.id AND is_user_defined=1), '[]') AS aliases_json
    FROM products p WHERE shop_id=? AND is_archived=0`).all(shopId) as Array<ProductRecord & { aliases_json: string }>;
  return rows.map((product) => ({ ...product, bill_aliases: JSON.parse(product.aliases_json) }));
}

const massOrVolume = /(?:^|\s)(\d+(?:\.\d+)?(?:ml|g))(?=\s|$)/g;
const packagingWord = /\s+(?:pack(?:et)?s?|bags?|bottles?|pouches?)$/;

function labelParts(name: string) {
  const label = normalizedPackageLabel(name.normalize('NFKC'));
  const sizes = Array.from(label.matchAll(massOrVolume), (part) => part[1]);
  const identity = label.replace(massOrVolume, ' ').trim().replace(packagingWord, '').replace(/\s+/g, ' ');
  return { identity, size: sizes.join(':'), boxed: /\b(?:box(?:es)?|cartons?)\b/.test(identity) };
}

export function billPackUnit(unit: string, catalogName: string): 'pack' | null {
  const quantityUnit = normalizeTextKey(unit);
  if (/^(?:packs?|packets?|pkts?|bags?|bottles?|pouches?|pieces?|pcs?|units?|nos?|पैक|पैकेट|बोतल|पीस|पॅकेट|પેકેટ)$/.test(quantityUnit)) return 'pack';
  if (/^(?:box(?:es)?|cartons?)$/.test(quantityUnit) && labelParts(catalogName).boxed) return 'pack';
  return null;
}

export function matchBillIdentity(label: string, catalog: BillCatalogProduct[], requireSize = true): BillCatalogProduct[] {
  const actual = labelParts(label);
  if (!actual.identity) return [];
  return catalog.filter((product) => {
    if (product.base_unit !== 'pcs') return false;
    const expected = labelParts(product.name);
    if ((requireSize && actual.size !== expected.size) || actual.boxed !== expected.boxed) return false;
    const identities = [
      expected.identity, ...(synonyms[expected.identity] ?? []),
      ...[product.hindi_name, product.name_mr, product.name_gu, ...product.bill_aliases]
        .filter((name): name is string => Boolean(name))
        .map(labelParts).filter((alias) => !alias.size || alias.size === expected.size).map((alias) => alias.identity),
    ];
    return identities.includes(actual.identity);
  });
}
