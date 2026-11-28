import { config, SupportedLang } from '../config/env.js';
import { normalizeTextKey, resolveProductName } from '../normalization/normalizer.js';
import { BusinessIntent, businessCopy } from '../ai/businessTools.js';
import { dbManager } from '../database/db.js';

export interface StockEntry {
  business_date: string;
  sku: string;
  product_name: string;
  unit: string;
  quantity_received: number;
  purchase_rate: number | null;
  line_total: number | null;
  net_line_total: number | null;
  supplier_name: string | null;
  invoice_number: string | null;
}

export async function readStockEntries(start: string, end: string): Promise<StockEntry[]> {
  if (!config.useSupabase) throw Object.assign(new Error('Stock received history requires live Supabase.'), { status: 503 });
  const rows: StockEntry[] = [];
  for (;;) {
    const query = new URLSearchParams({
      select: 'business_date,sku,product_name,unit,quantity_received,purchase_rate,line_total,net_line_total,supplier_name,invoice_number',
      order: 'business_date.asc,id.asc', limit: '100', offset: String(rows.length),
    });
    query.append('business_date', 'gte.' + start);
    query.append('business_date', 'lte.' + end);
    const response = await fetch('https://lueznygkgskwpcyaapnm.supabase.co/rest/v1/kirana_daily_stock_entries?' + query, {
      headers: { apikey: process.env.SUPABASE_SECRET_KEY ?? '' }, redirect: 'error', signal: AbortSignal.timeout(10000),
    }).catch(() => null);
    if (!response?.ok) throw Object.assign(new Error('Stock received history is unavailable.'), { status: 503 });
    const page = await response.json() as StockEntry[];
    rows.push(...page);
    if (page.length < 100) return rows;
  }
}

export function readSalesDay(date: string) {
  const mode = config.useSupabase ? 'LIVE' : dbManager.getMode();
  const db = dbManager.getReadOnlyDb(mode);
  const rows = db.prepare(`SELECT p.name AS product_name, p.base_unit AS unit, SUM(s.quantity) AS quantity,
    SUM(s.amount_paise) AS revenue_paise, COUNT(*)=COUNT(s.amount_paise) AS priced
    FROM sales_history s JOIN products p ON p.id=s.product_id
    WHERE s.shop_id=1 AND s.sale_date=? AND s.quantity<>0 ${config.useSupabase ? "AND s.source='supabase'" : ''}
    GROUP BY p.id ORDER BY p.name`).all(date) as Array<{
      product_name: string; unit: string; quantity: number; revenue_paise: number | null; priced: number;
    }>;
  const status = db.prepare('SELECT status FROM data_coverage WHERE shop_id=1 AND date=?').pluck().get(date) ?? 'MISSING';
  const units: Record<string, number> = {};
  const items = rows.map((row) => {
    const unit = config.useSupabase && row.unit === 'pcs' ? 'pack' : row.unit;
    units[unit] = (units[unit] ?? 0) + row.quantity;
    const revenue = row.revenue_paise == null ? null : row.revenue_paise / 100;
    return { ...row, unit, revenue, price: revenue != null && row.priced && row.quantity > 0 ? revenue / row.quantity : null };
  });
  const priced = rows.filter((row) => row.revenue_paise != null);
  return { status, items, units, total: priced.length ? priced.reduce((sum, row) => sum + row.revenue_paise!, 0) / 100
    : !items.length && ['COMPLETE', 'CONFIRMED_ZERO'].includes(String(status)) ? 0 : null };
}

export async function stockReceivedReport(plan: BusinessIntent, lang: SupportedLang, today: string): Promise<string> {
  const period = plan.period;
  if (!period || plan.compare || plan.allHistory || plan.dailyAverage || period.end < period.start ||
      period.end > today || Date.parse(period.end) - Date.parse(period.start) > 31 * 86_400_000) return businessCopy(lang)[0];
  const entries = await readStockEntries(period.start, period.end);
  const keys = new Set<string>();
  const db = dbManager.getReadOnlyDb('LIVE');
  for (const name of plan.products) {
    const match = resolveProductName(db, 1, name);
    const key = normalizeTextKey(match.product?.name ?? name);
    if (match.status !== 'MATCHED' && !entries.some((entry) => normalizeTextKey(entry.product_name) === key)) {
      return `${businessCopy(lang)[1]} — ${name}`;
    }
    keys.add(key);
  }
  const rows = entries.filter((row) => !keys.size || keys.has(normalizeTextKey(row.product_name)));
  const words = {
    en: ['Stock received', 'No matching purchase entries recorded. Earlier coverage is unverified.', 'Recorded purchase amount', 'Some purchase amounts are missing.'],
    hi: ['आया हुआ माल', 'मिलती खरीद दर्ज नहीं है। पुराने रिकॉर्ड की पुष्टि नहीं है।', 'दर्ज खरीद राशि', 'कुछ खरीद राशियाँ उपलब्ध नहीं हैं।'],
    mr: ['प्राप्त माल', 'जुळणारी खरेदी नोंदलेली नाही. जुन्या नोंदी पडताळलेल्या नाहीत.', 'नोंदवलेली खरेदी रक्कम', 'काही खरेदी रकमा उपलब्ध नाहीत.'],
    gu: ['મળેલો માલ', 'મેળ ખાતી ખરીદી નોંધાયેલી નથી. જૂના રેકોર્ડ ચકાસેલા નથી.', 'નોંધાયેલી ખરીદી રકમ', 'કેટલીક ખરીદી રકમ ઉપલબ્ધ નથી.'],
  }[lang];
  const title = `${words[0]} · ${period.start === period.end ? period.start : `${period.start} – ${period.end}`}`;
  if (!rows.length) return `${title}\n${words[1]}`;
  const currency = new Intl.NumberFormat(`${lang}-IN`, { style: 'currency', currency: 'INR' });
  const priced = rows.filter((row) => row.net_line_total != null);
  const total = priced.reduce((sum, row) => sum + Math.round(Number(row.net_line_total) * 100), 0);
  return [title, ...rows.map((row) => [row.business_date, row.product_name, `${row.quantity_received} ${row.unit}`,
    row.purchase_rate == null ? '—' : currency.format(row.purchase_rate), row.line_total == null ? '—' : currency.format(row.line_total),
    row.supplier_name, row.invoice_number].filter(Boolean).join(' · ')),
  `${words[2]} — ${priced.length ? currency.format(total / 100) : '—'}`, ...(priced.length !== rows.length ? [words[3]] : [])].join('\n');
}

export async function stockServiceRequest(
  table: 'kirana_report_deliveries' | 'kirana_sales_day_closures',
  query: URLSearchParams,
  init: RequestInit = {},
): Promise<Response> {
  const res = await fetch(`https://lueznygkgskwpcyaapnm.supabase.co/rest/v1/${table}?${query}`, {
    ...init, headers: { apikey: process.env.SUPABASE_SECRET_KEY ?? '', 'Content-Type': 'application/json', ...init.headers },
    redirect: 'error', signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) throw new Error('Supabase history or delivery storage is unavailable.');
  return res;
}
