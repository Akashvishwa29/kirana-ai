import type Database from 'better-sqlite3';
import {
  AMBIGUOUS_CONTAINERS,
  isAmbiguousContainerUnit,
  normalizeTextKey,
  normalizeUnicodeAndDigits,
  parseNaturalQuantity,
  resolveProductName,
  resolveUnit,
  convertToBaseUnits,
  getStandardUnitLabel,
} from './normalizer.js';

export type ExtractionIntent =
  | 'PURCHASE'
  | 'SALE'
  | 'STOCK_QUERY'
  | 'SALES_QUERY'
  | 'FORECAST_QUERY'
  | 'SUPPLIER_RETURN'
  | 'CUSTOMER_RETURN'
  | 'UNKNOWN';

export type SelectedTransactionMode = 'ADD_STOCK' | 'RECORD_SALE' | 'AUTO';

export interface ExtractedItem {
  original_name: string;
  normalized_name: string | null;
  product_id: number | null;
  qty: number | null;
  unit: string | null;
  base_qty: number | null;
  base_unit: 'g' | 'ml' | 'pcs' | null;
  rate: number | null;
  amount: number | null;
  needs_review: boolean;
  issue: string | null;
  new_product?: { name: string; selling_price: number | null };
  ambiguous_candidates?: Array<{ id: number; name: string; hindi_name: string | null }>;
}

export interface ExtractionResult {
  source: 'voice' | 'photo' | 'text' | 'manual' | 'whatsapp';
  parser_mode: 'GEMINI' | 'LOCAL_DETERMINISTIC';
  transcript: string;
  language: string;
  intent: ExtractionIntent;
  supplier: string | null;
  invoice_number: string | null;
  document_date: string | null;
  document_total: number | null;
  document_discount?: number | null;
  document_tax?: number | null;
  items: ExtractedItem[];
  needs_review: boolean;
  clarification: string | null;
  query_product?: string | null;
}

const PURCHASE_KEYWORDS = [
  'आया', 'आया है', 'आई', 'आई है', 'आए', 'आए हैं', 'खरीदा', 'खरीदी', 'मंगवाया', 'स्टॉक में जोड़', 'जोड़',
  'aaya', 'aaya hai', 'aayi', 'aaye', 'aye hain', 'kharida', 'received', 'add', 'added', 'purchase', 'purchased', 'bought', 'restock', 'stock in', 'inward',
];

const SALE_KEYWORDS = [
  'बिका', 'बिकी', 'बिके', 'बिक गया', 'बिक गई', 'बिक गए', 'बेचा', 'बेची', 'बेच दिया', 'बिक्री',
  'bika', 'biki', 'bik gaya', 'bik gayi', 'becha', 'bech diya', 'sold', 'sale', 'sell', 'sales', 'stock out',
];

const SUPPLIER_RETURN_KEYWORDS = [
  'supplier return', 'वापस भेजा', 'सप्लायर को वापस', 'wapas bheja', 'return to supplier',
];

const CUSTOMER_RETURN_KEYWORDS = [
  'customer return', 'ग्राहक ने वापस', 'वापस आया', 'grahak wapas', 'customer returned',
];

const FORECAST_QUERY_KEYWORDS = [
  'मंगवाना', 'मंगवाएं', 'कमी', 'खत्म होने', 'order', 'reorder', 'running out', 'low stock', 'forecast', 'khatam hone wala',
];

const SALES_QUERY_KEYWORDS = [
  'कितनी बिकी', 'कितना बिका', 'कितने बिके', 'आज की बिक्री', 'kitni biki', 'kitna bika', 'how much sold', 'sold today', 'today sales', 'todays sales',
];

const STOCK_QUERY_KEYWORDS = [
  'कितना बचा', 'कितनी बची', 'कितने बचे', 'स्टॉक कितना', 'कितना है', 'kitna bacha', 'kitni bachi', 'how much', 'check stock', 'stock of', 'bacha hai', 'remaining',
];

const STOPWORDS = new Set([
  'आज', 'कल', 'मेरे', 'पास', 'कितना', 'कितनी', 'कितने', 'बचा', 'बची', 'बचे', 'है', 'हैं', 'और', 'को', 'का', 'की', 'के', 'में', 'से', 'ने', 'गया', 'गई', 'गए', 'दिया', 'दिए', 'आया', 'आई', 'आए', 'बिका', 'बिकी', 'बिके', 'हुआ', 'हुई',
  'aaj', 'kal', 'mere', 'paas', 'kitna', 'kitni', 'kitne', 'bacha', 'bachi', 'bache', 'hai', 'hain', 'aur', 'ko', 'ka', 'ki', 'ke', 'mein', 'se', 'ne', 'gaya', 'gayi', 'gaye', 'diya', 'aaya', 'aayi', 'aaye', 'bika', 'biki', 'bik', 'becha', 'bech',
  'today', 'yesterday', 'add', 'record', 'please', 'of', 'the', 'in', 'to', 'and', 'sold', 'bought', 'purchased', 'received', 'have', 'left', 'remaining', 'stock', 'check', 'how', 'much', 'many', 'is', 'are', 'running', 'out',
]);

function matchesAnyPhrase(normText: string, phrases: string[]): boolean {
  const padded = ` ${normText} `;
  return phrases.some((p) => padded.includes(` ${normalizeTextKey(p)} `));
}

export function detectIntentFromText(
  rawText: string,
  selectedMode: SelectedTransactionMode = 'AUTO'
): { intent: ExtractionIntent; contradiction: string | null } {
  const norm = normalizeTextKey(rawText);

  const isForecastQuery =
    (matchesAnyPhrase(norm, FORECAST_QUERY_KEYWORDS) &&
      (norm.includes('?') ||
        norm.includes('कौन') ||
        norm.includes('which') ||
        norm.includes('what') ||
        norm.includes('चाहिए') ||
        norm.includes('should'))) ||
    /(?:कौन\s*सा\s*सामान|which\s+products|what\s+to\s+order)/.test(norm);
  if (isForecastQuery) {
    return { intent: 'FORECAST_QUERY', contradiction: null };
  }

  const isSalesQuery =
    matchesAnyPhrase(norm, SALES_QUERY_KEYWORDS) ||
    /(?:कितना|कितनी|कितने|kitna|kitni|kitne|how\s+much).*(?:बिका|बिकी|बिके|bika|biki|bike|sold)/.test(norm);
  if (isSalesQuery) {
    return { intent: 'SALES_QUERY', contradiction: null };
  }

  const isStockQuery =
    matchesAnyPhrase(norm, STOCK_QUERY_KEYWORDS) ||
    /(?:कितना|कितनी|कितने|kitna|kitni|kitne|how\s+much).*(?:बचा|बची|बचे|bacha|bachi|bache|left|remaining|stock)/.test(
      norm
    );
  if (isStockQuery) {
    return { intent: 'STOCK_QUERY', contradiction: null };
  }

  if (matchesAnyPhrase(norm, SUPPLIER_RETURN_KEYWORDS)) {
    return { intent: 'SUPPLIER_RETURN', contradiction: null };
  }
  if (matchesAnyPhrase(norm, CUSTOMER_RETURN_KEYWORDS)) {
    return { intent: 'CUSTOMER_RETURN', contradiction: null };
  }

  const hasPurchase = matchesAnyPhrase(norm, PURCHASE_KEYWORDS);
  const hasSale = matchesAnyPhrase(norm, SALE_KEYWORDS);

  if (hasPurchase && hasSale) {
    return {
      intent: 'UNKNOWN',
      contradiction: 'The command mentions both purchase and sale words. Please clarify whether to add stock or record a sale.',
    };
  }

  if (selectedMode === 'ADD_STOCK') {
    if (hasSale) {
      return {
        intent: 'UNKNOWN',
        contradiction: 'You selected Add Stock mode, but your command uses sale words. Please clarify or switch to Record Sale mode.',
      };
    }
    return { intent: 'PURCHASE', contradiction: null };
  }

  if (selectedMode === 'RECORD_SALE') {
    if (hasPurchase) {
      return {
        intent: 'UNKNOWN',
        contradiction: 'You selected Record Sale mode, but your command uses purchase/incoming stock words. Please clarify or switch to Add Stock mode.',
      };
    }
    return { intent: 'SALE', contradiction: null };
  }

  // AUTO mode: NEVER guess purchase or sale intent without explicit indicators
  if (hasPurchase) return { intent: 'PURCHASE', contradiction: null };
  if (hasSale) return { intent: 'SALE', contradiction: null };

  return { intent: 'UNKNOWN', contradiction: null };
}

function detectLanguage(text: string): string {
  const hasDevanagari = /[\u0900-\u097F]/.test(text);
  const hasLatin = /[a-zA-Z]/.test(text);
  if (hasDevanagari && hasLatin) return 'hi-en';
  if (hasDevanagari) return 'hi-IN';
  return 'en-IN';
}

const KNOWN_UNIT_TOKENS = new Set([
  'kg', 'kgs', 'kilo', 'kilos', 'kilogram', 'kilograms', 'किलो', 'किलोग्राम', 'किग्रा',
  'g', 'gm', 'gms', 'gram', 'grams', 'ग्राम',
  'quintal', 'quintals', 'क्विंटल',
  'l', 'lt', 'ltr', 'ltrs', 'liter', 'liters', 'litre', 'litres', 'लीटर', 'लिटर',
  'ml', 'milliliter', 'milliliters', 'millilitre', 'millilitres', 'मिलीलीटर', 'मिली',
  'pc', 'pcs', 'piece', 'pieces', 'unit', 'units', 'पीस', 'नग',
  'dozen', 'dozens', 'darjan', 'दर्जन',
  ...AMBIGUOUS_CONTAINERS,
]);

const QTY_PREFIX_MODIFIERS = new Set(['पौने', 'paune', 'pone', 'सवा', 'sawa', 'sava', 'साढ़े', 'साढे', 'sadhe']);

function parseClause(
  db: Database.Database,
  shopId: number,
  rawClause: string
): ExtractedItem | null {
  const normalized = normalizeUnicodeAndDigits(rawClause).trim();
  if (!normalized) return null;

  // Separate attached number+unit like "500g", "2kg", "1.5L", "500ml"
  const spaced = normalized
    .replace(/(\d+(?:\.\d+)?)([a-zA-Z\u0900-\u097F]+)/g, '$1 $2')
    .replace(/([a-zA-Z\u0900-\u097F]+)(\d+(?:\.\d+)?)/g, '$1 $2');

  const tokens = spaced
    .replace(/[।.,!?;:'"()[\]{}]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);

  // Strip noise stopwords from ends while keeping product & qty/unit tokens
  let qtyVal: number | null = null;
  let unitToken: string | null = null;
  const usedIndices = new Set<number>();

  for (let i = 0; i < tokens.length; i++) {
    const tLow = normalizeTextKey(tokens[i]);
    if (QTY_PREFIX_MODIFIERS.has(tLow) && i + 1 < tokens.length) {
      const combined = `${tLow} ${normalizeTextKey(tokens[i + 1])}`;
      const q = parseNaturalQuantity(combined);
      if (q !== null) {
        qtyVal = q;
        usedIndices.add(i);
        usedIndices.add(i + 1);
        if (i + 2 < tokens.length && KNOWN_UNIT_TOKENS.has(normalizeTextKey(tokens[i + 2]))) {
          unitToken = tokens[i + 2];
          usedIndices.add(i + 2);
        }
        break;
      }
    }

    const q = parseNaturalQuantity(tLow);
    if (q !== null) {
      qtyVal = q;
      usedIndices.add(i);
      if (i + 1 < tokens.length && KNOWN_UNIT_TOKENS.has(normalizeTextKey(tokens[i + 1]))) {
        unitToken = tokens[i + 1];
        usedIndices.add(i + 1);
      }
      break;
    }
  }

  // Remaining tokens form candidate product name (excluding stopwords)
  const productTokens: string[] = [];
  for (let i = 0; i < tokens.length; i++) {
    if (usedIndices.has(i)) continue;
    const low = normalizeTextKey(tokens[i]);
    if (STOPWORDS.has(low) || KNOWN_UNIT_TOKENS.has(low)) continue;
    productTokens.push(tokens[i]);
  }

  const originalName = productTokens.join(' ').trim();
  if (!originalName) {
    return null;
  }

  const resolution = resolveProductName(db, shopId, originalName);

  if (resolution.status === 'AMBIGUOUS') {
    return {
      original_name: originalName,
      normalized_name: null,
      product_id: null,
      qty: qtyVal,
      unit: unitToken,
      base_qty: null,
      base_unit: null,
      rate: null,
      amount: null,
      needs_review: true,
      issue: `Ambiguous product "${originalName}". Matches: ${resolution.candidates.map((c) => c.name).join(', ')}`,
      ambiguous_candidates: resolution.candidates.map((c) => ({
        id: c.id,
        name: c.name,
        hindi_name: c.hindi_name,
      })),
    };
  }

  if (resolution.status === 'UNKNOWN' || !resolution.product) {
    const unitSpec = unitToken ? resolveUnit(unitToken) : null;
    return {
      original_name: originalName,
      normalized_name: null,
      product_id: null,
      qty: qtyVal,
      unit: unitSpec?.canonicalUnit ?? unitToken,
      base_qty: null,
      base_unit: unitSpec?.baseUnit ?? null,
      rate: null,
      amount: null,
      needs_review: true,
      issue: `Unknown product "${originalName}". Confirm to map to an existing product or create a new one.`,
    };
  }

  const prod = resolution.product;

  // If unit wasn't specified, only default if it's a piece product or mark review if ambiguous
  let effectiveUnit = unitToken;
  if (!effectiveUnit && prod.base_unit === 'pcs') {
    effectiveUnit = 'pcs';
  }

  if (qtyVal === null) {
    return {
      original_name: originalName,
      normalized_name: prod.name,
      product_id: prod.id,
      qty: null,
      unit: effectiveUnit || getStandardUnitLabel(prod.base_unit),
      base_qty: null,
      base_unit: prod.base_unit,
      rate: null,
      amount: null,
      needs_review: true,
      issue: `Missing quantity for "${prod.name}"`,
    };
  }

  if (!effectiveUnit) {
    return {
      original_name: originalName,
      normalized_name: prod.name,
      product_id: prod.id,
      qty: qtyVal,
      unit: null,
      base_qty: null,
      base_unit: prod.base_unit,
      rate: null,
      amount: null,
      needs_review: true,
      issue: `Missing unit for "${prod.name}" (expected ${getStandardUnitLabel(prod.base_unit)})`,
    };
  }

  const conv = convertToBaseUnits(qtyVal, effectiveUnit, prod.base_unit, prod.unit_conversions_json);
  if (!conv.ok) {
    return {
      original_name: originalName,
      normalized_name: prod.name,
      product_id: prod.id,
      qty: qtyVal,
      unit: effectiveUnit,
      base_qty: null,
      base_unit: prod.base_unit,
      rate: null,
      amount: null,
      needs_review: true,
      issue: conv.error,
    };
  }

  return {
    original_name: originalName,
    normalized_name: prod.name,
    product_id: prod.id,
    qty: qtyVal,
    unit: conv.canonicalUnit,
    base_qty: conv.baseQty,
    base_unit: prod.base_unit,
    rate: null,
    amount: null,
    needs_review: false,
    issue: null,
  };
}

export function parseCommandLocally(
  db: Database.Database,
  shopId: number,
  rawText: string,
  selectedMode: SelectedTransactionMode = 'AUTO',
  source: ExtractionResult['source'] = 'text'
): ExtractionResult {
  const transcript = normalizeUnicodeAndDigits(rawText).trim();
  const language = detectLanguage(transcript);
  const { intent, contradiction } = detectIntentFromText(transcript, selectedMode);

  if (intent === 'STOCK_QUERY' || intent === 'SALES_QUERY' || intent === 'FORECAST_QUERY') {
    // Try to locate product name mentioned in query
    const cleaned = transcript
      .replace(/[?।.,!]/g, ' ')
      .split(/\s+/)
      .filter((t) => !STOPWORDS.has(normalizeTextKey(t)))
      .join(' ')
      .trim();

    const prodMatch = cleaned ? resolveProductName(db, shopId, cleaned) : null;
    return {
      source,
      parser_mode: 'LOCAL_DETERMINISTIC',
      transcript,
      language,
      intent,
      supplier: null,
      invoice_number: null,
      document_date: null,
      document_total: null,
      items: prodMatch?.product
        ? [
            {
              original_name: cleaned,
              normalized_name: prodMatch.product.name,
              product_id: prodMatch.product.id,
              qty: null,
              unit: getStandardUnitLabel(prodMatch.product.base_unit),
              base_qty: null,
              base_unit: prodMatch.product.base_unit,
              rate: null,
              amount: null,
              needs_review: false,
              issue: null,
            },
          ]
        : [],
      needs_review: false,
      clarification: null,
      query_product: prodMatch?.product?.name ?? (cleaned || null),
    };
  }

  // Split multi-item command into clauses
  const clauses = transcript
    .split(/(?:,|\n|&|\s+(?:और|aur|and)\s+)/i)
    .map((c) => c.trim())
    .filter(Boolean);

  const items: ExtractedItem[] = [];
  for (const clause of clauses) {
    const parsed = parseClause(db, shopId, clause);
    if (parsed) items.push(parsed);
  }

  let clarification = contradiction;
  if (!clarification && intent === 'UNKNOWN') {
    clarification =
      'Please specify whether this is a purchase (Add Stock) or a sale (Record Sale) before confirming.';
  }
  if (!clarification && items.length === 0) {
    clarification = 'Could not detect any product and quantity. Please rephrase or add items manually.';
  }
  const anyItemNeedsReview = items.some((it) => it.needs_review);
  if (!clarification && anyItemNeedsReview) {
    clarification = items.find((it) => it.issue)?.issue ?? 'Please review highlighted items before confirming.';
  }

  return {
    source,
    parser_mode: 'LOCAL_DETERMINISTIC',
    transcript,
    language,
    intent,
    supplier: null,
    invoice_number: null,
    document_date: null,
    document_total: null,
    items,
    needs_review: Boolean(clarification) || intent === 'UNKNOWN' || anyItemNeedsReview || items.length === 0,
    clarification,
  };
}
