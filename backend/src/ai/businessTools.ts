import { z } from 'zod';
import { AppMode, config, SupportedLang } from '../config/env.js';
import { dbManager } from '../database/db.js';
import { generateAllForecasts } from '../forecasting/forecastEngine.js';
import { formatBaseQuantity, getLocalizedProductName, normalizeTextKey, ProductRecord, resolveProductName } from '../normalization/normalizer.js';
import { addDays, isValidIsoDate } from '../services/clock.js';

export const tools = ['sales', 'stock', 'forecast', 'reorder', 'budget', 'received', 'lowStock', 'refuse', 'clarify'] as const;
export const metrics = ['quantity', 'revenue', 'profit', 'price'] as const;
const dates = z.object({ start: z.string().refine(isValidIsoDate), end: z.string().refine(isValidIsoDate) }).strict();
export const businessIntent = z.object({
  tool: z.enum(tools), metric: z.enum(metrics).nullish(), products: z.array(z.string().trim().min(1).max(100)).max(8).default([]),
  period: dates.nullish(), compare: dates.nullish(), allHistory: z.boolean().optional(), dailyAverage: z.boolean().optional(),
  group: z.enum(['product', 'day', 'total']).nullish(), sort: z.enum(['asc', 'desc']).nullish(),
  limit: z.number().int().min(1).max(20).nullish(),
  deliver: z.boolean().optional(),
  language: z.enum(['en', 'hi', 'mr', 'gu']).optional(),
  budget: z.number().positive().max(10_000_000).nullish(), transcript: z.string().max(1000).nullish(),
}).strict();
export type BusinessIntent = z.infer<typeof businessIntent>;

const dateJson = { type: ['object', 'null'], properties: { start: { type: 'string' }, end: { type: 'string' } }, required: ['start', 'end'] };
export const businessJsonSchema = {
  type: 'object', required: ['tool', 'products'],
  properties: {
    tool: { type: 'string', enum: tools }, products: { type: 'array', items: { type: 'string' }, maxItems: 8 },
    metric: { type: 'string', enum: metrics }, period: dateJson, compare: dateJson, allHistory: { type: 'boolean' }, dailyAverage: { type: 'boolean' },
    group: { type: 'string', enum: ['product', 'day', 'total'] }, sort: { type: 'string', enum: ['asc', 'desc'] },
    deliver: { type: 'boolean' }, language: { type: 'string', enum: ['en', 'hi', 'mr', 'gu'] },
    limit: { type: 'integer', minimum: 1, maximum: 20 }, budget: { type: 'number' }, transcript: { type: 'string' },
  },
};

const labels = {
  en: ['Could you clarify the business question, product, or dates?', 'Product not found or ambiguous', 'No sales records are available for this selection.', 'Some days are unverified. Figures show recorded sales.', 'Recorded revenue is incomplete because some prices are missing.', 'Profit is unavailable. Recorded sales do not include historical costs.', 'Insufficient verified sales for a forecast.', 'Recorded sales', 'Current stock', 'Selling price', 'Estimated stockout', 'Recommended purchase', 'No purchase recommendations for this selection.', 'Assistant interpretation is temporarily unavailable. Try again or use Quick Answers.', 'Recorded revenue', 'Unverified forecast', 'Sales prices are unavailable.'],
  hi: ['कृपया सवाल, सामान या तारीख स्पष्ट करें।', 'सामान नहीं मिला या नाम अस्पष्ट है', 'इस चयन के लिए बिक्री रिकॉर्ड उपलब्ध नहीं हैं।', 'कुछ दिनों की पुष्टि नहीं है। आँकड़े दर्ज बिक्री के हैं।', 'कुछ कीमतें उपलब्ध नहीं हैं, इसलिए दर्ज राजस्व अधूरा है।', 'मुनाफ़ा उपलब्ध नहीं है। बिक्री के समय की लागत दर्ज नहीं है।', 'अनुमान के लिए पर्याप्त सत्यापित बिक्री नहीं है।', 'दर्ज बिक्री', 'मौजूदा स्टॉक', 'बिक्री मूल्य', 'स्टॉक खत्म होने का अनुमान', 'खरीद की सिफारिश', 'इस चयन के लिए कोई खरीद सुझाव नहीं है।', 'सवाल समझने की सेवा अभी उपलब्ध नहीं है। फिर कोशिश करें या त्वरित उत्तर चुनें।', 'दर्ज राजस्व', 'अनुमान की पुष्टि नहीं है', 'बिक्री की कीमतें उपलब्ध नहीं हैं।'],
  mr: ['कृपया प्रश्न, उत्पादन किंवा तारखा स्पष्ट करा.', 'उत्पादन सापडले नाही किंवा नाव संदिग्ध आहे', 'या निवडीसाठी विक्री नोंदी उपलब्ध नाहीत.', 'काही दिवसांची पडताळणी झालेली नाही. आकडे नोंदवलेल्या विक्रीचे आहेत.', 'काही किमती उपलब्ध नसल्याने नोंदवलेले उत्पन्न अपूर्ण आहे.', 'नफा उपलब्ध नाही. विक्रीच्या वेळी असलेला खर्च नोंदवलेला नाही.', 'अंदाजासाठी पुरेशी पडताळलेली विक्री उपलब्ध नाही.', 'नोंदवलेली विक्री', 'सध्याचा साठा', 'विक्री किंमत', 'साठा संपण्याचा अंदाज', 'खरेदीची शिफारस', 'या निवडीसाठी खरेदीची शिफारस नाही.', 'प्रश्न समजून घेण्याची सेवा सध्या उपलब्ध नाही. पुन्हा प्रयत्न करा किंवा झटपट उत्तरे वापरा.', 'नोंदवलेले उत्पन्न', 'अंदाज पडताळलेला नाही', 'विक्रीच्या किमती उपलब्ध नाहीत.'],
  gu: ['કૃપા કરીને પ્રશ્ન, વસ્તુ અથવા તારીખો સ્પષ્ટ કરો.', 'વસ્તુ મળી નથી અથવા નામ અસ્પષ્ટ છે', 'આ પસંદગી માટે વેચાણના રેકોર્ડ ઉપલબ્ધ નથી.', 'કેટલાક દિવસો ચકાસેલા નથી. આંકડા નોંધાયેલા વેચાણના છે.', 'કેટલીક કિંમતો ઉપલબ્ધ નથી, તેથી નોંધાયેલી આવક અધૂરી છે.', 'નફો ઉપલબ્ધ નથી. વેચાણ સમયે થયેલો ખર્ચ નોંધાયેલો નથી.', 'અંદાજ માટે પૂરતું ચકાસાયેલ વેચાણ નથી.', 'નોંધાયેલ વેચાણ', 'હાલનો સ્ટોક', 'વેચાણ કિંમત', 'સ્ટોક ખૂટવાનો અંદાજ', 'ખરીદીની ભલામણ', 'આ પસંદગી માટે ખરીદીની ભલામણ નથી.', 'પ્રશ્ન સમજવાની સેવા અત્યારે ઉપલબ્ધ નથી. ફરી પ્રયાસ કરો અથવા ઝડપી જવાબો વાપરો.', 'નોંધાયેલી આવક', 'અંદાજ ચકાસાયેલો નથી', 'વેચાણની કિંમતો ઉપલબ્ધ નથી.'],
} as const;
export const businessCopy = (lang: SupportedLang) => labels[lang];
const money = (paise: number, lang: SupportedLang) =>
  new Intl.NumberFormat(`${lang}-IN`, { style: 'currency', currency: 'INR' }).format(paise / 100);

function differsByOneEdit(a: string, b: string): boolean {
  if (a.length > b.length) return differsByOneEdit(b, a);
  const i = Array.from(a).findIndex((c, j) => c !== b[j]);
  if (i < 0) return b.length === a.length + 1;
  if (a.length !== b.length) return a.slice(i) === b.slice(i + 1);
  return a.slice(i + 1) === b.slice(i + 1) ||
    (a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2));
}

export function runBusinessTool(mode: AppMode, lang: SupportedLang, plan: BusinessIntent, today: string): string {
  const copy = businessCopy(lang);
  if (plan.tool === 'clarify' || plan.tool === 'refuse' || plan.tool === 'budget') return copy[0];
  const db = dbManager.getReadOnlyDb(mode);
  const named = new Map<number, ProductRecord>();
  for (const name of plan.products) {
    const result = resolveProductName(db, 1, name);
    let product = result.product;
    const key = normalizeTextKey(name);
    if (result.status === 'UNKNOWN' && /^[a-z0-9 ]{4,}$/.test(key)) {
      const candidates = (db.prepare(
        'SELECT id, name, hindi_name, name_mr, name_gu, base_unit, current_stock, selling_price FROM products WHERE shop_id=1 AND is_archived=0'
      ).all() as ProductRecord[]).filter((p) => differsByOneEdit(key, normalizeTextKey(p.name)));
      if (candidates.length === 1) product = candidates[0];
    }
    if (!product) return `${copy[1]} — ${name}`;
    named.set(product.id, product);
  }
  const productIds = [...named.keys()];
  const limit = plan.limit ?? 8;
  const units = (n: number, unit: ProductRecord['base_unit']) =>
    config.useSupabase && mode === 'LIVE' && unit === 'pcs'
      ? `${n} ${{ en: 'packs', hi: 'पैक', mr: 'पॅक', gu: 'પેક' }[lang]}` : formatBaseQuantity(n, unit).display;
  if (plan.tool === 'lowStock') {
    if (plan.period || plan.compare || plan.allHistory) return copy[0];
    const tagged = generateAllForecasts(db, mode, { shopId: 1, scenario: 'calendar', persist: false });
    const low = tagged.forecasts.filter((f) => (!named.size || named.has(f.product_id)) &&
      (f.current_stock === 0 || f.stock_status === 'CRITICAL' || f.stock_status === 'REORDER'));
    const heading = { en: 'Low stock', hi: 'कम स्टॉक', mr: 'कमी साठा', gu: 'ઓછો સ્ટોક' }[lang];
    const empty = { en: 'No low-stock products in this selection.', hi: 'इस चयन में कम स्टॉक वाला सामान नहीं है।',
      mr: 'या निवडीत कमी साठा असलेली उत्पादने नाहीत.', gu: 'આ પસંદગીમાં ઓછા સ્ટોકની વસ્તુઓ નથી.' }[lang];
    return [heading, ...low.map((f) => `${getLocalizedProductName(f, lang)} — ${units(f.current_stock, f.base_unit)}`),
      ...(!tagged.has_reliable_14_days ? [copy[6]] : !low.length ? [empty] : [])].join('\n');
  }
  if (plan.tool === 'stock') {
    if (plan.period || plan.compare || plan.allHistory || plan.dailyAverage) return copy[0]; // No historical stock snapshots.
    const rows = productIds.length ? [...named.values()] : db.prepare(
      'SELECT id, name, hindi_name, name_mr, name_gu, base_unit, current_stock, selling_price FROM products WHERE shop_id=1 AND is_archived=0 ORDER BY name'
    ).all() as ProductRecord[];
    if (plan.sort) {
      const value = (p: ProductRecord) => plan.metric === 'price' ? p.selling_price ?? Infinity : p.current_stock;
      const direction = plan.sort === 'asc' ? 1 : -1;
      rows.sort((a, b) => a.base_unit.localeCompare(b.base_unit) ||
        (plan.metric === 'price' ? Number(a.selling_price == null) - Number(b.selling_price == null) : 0) ||
        direction * (value(a) - value(b)));
    }
    return rows.length ? [copy[plan.metric === 'price' ? 9 : 8], ...rows.slice(0, limit).map((p) =>
      `${getLocalizedProductName(p, lang)} — ${plan.metric === 'price'
        ? p.selling_price == null ? copy[16] : `${money(Math.round(p.selling_price * 100), lang)} / ${p.base_unit === 'g' ? 'kg' : p.base_unit === 'ml' ? 'L' : units(1, 'pcs').replace(/^1 /, '')}`
        : units(p.current_stock, p.base_unit)}`
    )].join('\n') : copy[1];
  }
  if (plan.tool === 'forecast' || plan.tool === 'reorder') {
    if (plan.period || plan.compare || plan.allHistory || plan.dailyAverage) return copy[0];
    const forecasts = generateAllForecasts(db, mode, { shopId: 1, scenario: 'calendar', persist: false }).forecasts
      .filter((p) => !productIds.length || named.has(p.product_id));
    if (!forecasts.length || forecasts.every((p) => p.stock_status === 'INSUFFICIENT_DATA')) return copy[6];
    const rows = forecasts.filter((p) => plan.tool === 'forecast' || ['CRITICAL', 'REORDER'].includes(p.stock_status) && p.recommended_order > 0)
      .sort((a, b) => (a.days_remaining ?? Infinity) - (b.days_remaining ?? Infinity)).slice(0, limit);
    return rows.length ? [copy[plan.tool === 'forecast' ? 10 : 11], ...rows.map((p) =>
      `${getLocalizedProductName(p, lang)} — ${plan.tool === 'forecast' ? p.estimated_stockout_date ?? copy[15] : units(p.recommended_order, p.base_unit)}`
    )].join('\n') : copy[12];
  }

  if (plan.metric === 'price') return copy[0];
  const fromSupabase = config.useSupabase && mode === 'LIVE';
  const source = fromSupabase ? " AND s.source='supabase'" : '';
  const earliest = plan.allHistory ? db.prepare(
    `SELECT MIN(s.sale_date) FROM sales_history s WHERE s.shop_id=1${source}`
  ).pluck().get() as string | null : null;
  if (plan.allHistory && (plan.period || plan.compare)) return copy[0];
  if (plan.allHistory && !earliest) return copy[2];
  const period = plan.period ?? { start: earliest ?? today, end: today };
  const metric = plan.metric ?? 'quantity';
  const group = plan.group ?? (plan.compare || plan.dailyAverage ? 'total' : 'product');
  if (plan.dailyAverage && group === 'day') return copy[0];
  const validRange = ({ start, end }: typeof period) => start <= end && end <= today &&
    (plan.allHistory || (Date.parse(end) - Date.parse(start)) / 86400000 <= 3660);
  if (!validRange(period) || (plan.compare && !validRange(plan.compare))) return copy[0];
  if (plan.metric === 'profit') return copy[5];
  const report = ({ start, end }: typeof period) => {

    const filter = productIds.length ? ` AND s.product_id IN (${productIds.map(() => '?').join(',')})` : '';
    const dimension = group === 'day' ? 's.sale_date' : group === 'product' ? 'p.id' : "'total'";
    const rows = db.prepare(`
      SELECT ${dimension} AS bucket, p.base_unit AS unit, MIN(p.name) AS name,
        MIN(p.hindi_name) AS hindi_name, MIN(p.name_mr) AS name_mr, MIN(p.name_gu) AS name_gu,
        SUM(s.quantity) AS quantity, SUM(s.amount_paise) AS revenue,
        COUNT(*) - COUNT(s.amount_paise) AS unpriced
      FROM sales_history s JOIN products p ON p.id=s.product_id
      WHERE s.shop_id=1 AND s.sale_date BETWEEN ? AND ?${source}${filter}
      GROUP BY bucket${metric === 'quantity' ? ', p.base_unit' : ''}
    `).all(start, end, ...productIds) as Array<{
      bucket: string | number; unit: ProductRecord['base_unit']; name: string; hindi_name: string | null;
      name_mr: string | null; name_gu: string | null; quantity: number; revenue: number | null; unpriced: number;
    }>;
    const verified = new Set(db.prepare("SELECT date FROM data_coverage WHERE shop_id=1 AND date BETWEEN ? AND ? AND status IN ('COMPLETE','CONFIRMED_ZERO')")
      .pluck().all(start, end) as string[]);
    const totalDays = (Date.parse(addDays(end, 1)) - Date.parse(start)) / 86400000;
    const complete = verified.size === totalDays;
    const averageLabel = { en: 'Daily average', hi: 'दैनिक औसत', mr: 'दैनिक सरासरी', gu: 'દૈનિક સરેરાશ' }[lang];
    const title = `${plan.dailyAverage ? `${averageLabel} · ` : ''}${copy[metric === 'revenue' ? 14 : 7]} (${start === end ? start : `${start} – ${end}`})`;
    if (plan.dailyAverage && !complete) return `${title}\n${copy[3]}`;
    const divisor = plan.dailyAverage ? totalDays : 1;
    if (!rows.length) return `${title}\n${complete ? (metric === 'revenue' ? money(0, lang) : '0') : copy[2]}`;
    const value = (row: typeof rows[number]) => metric === 'quantity' ? row.quantity : row.revenue ?? 0;
    const sorted = plan.sort ? rows.sort((a, b) =>
      (metric === 'quantity' ? a.unit.localeCompare(b.unit) : Number(a.revenue === null) - Number(b.revenue === null)) ||
      (plan.sort === 'asc' ? value(a) - value(b) : value(b) - value(a))) : rows;
    const cap = plan.limit ?? (group === 'day' ? 31 : group === 'product' ? 20 : sorted.length);
    const shown = {
      en: `Showing ${cap} of ${rows.length} groups.`,
      hi: `${rows.length} में से ${cap} समूह दिखाए गए।`,
      mr: `${rows.length} पैकी ${cap} गट दाखवले आहेत.`,
      gu: `${rows.length} માંથી ${cap} જૂથ બતાવ્યાં છે.`,
    }[lang];
    return [
      title,
      ...sorted.slice(0, cap).map((row) => {
        const label = group === 'day' ? String(row.bucket)
          : group === 'product' ? getLocalizedProductName(row, lang) : '';
        const amount = metric === 'revenue'
          ? row.revenue == null ? copy[16] : money(Math.round(row.revenue / divisor), lang)
          : units(Number((row.quantity / divisor).toFixed(2)), row.unit);
        return label ? `${label} — ${amount}` : amount;
      }),
      ...(rows.length > cap ? [shown] : []),
      ...(!complete ? [copy[3]] : []),
      ...(metric === 'revenue' && rows.some((row) => row.unpriced) ? [copy[4]] : []),
    ].join('\n');
  };
  const reports = [report(period), ...(plan.compare ? [report(plan.compare)] : [])];
  if (named.size && group !== 'product') {
    reports.unshift([...named.values()].map((p) => getLocalizedProductName(p, lang)).join(', '));
  }
  return reports.join('\n\n');
}
