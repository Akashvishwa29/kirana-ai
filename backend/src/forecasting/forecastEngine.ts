import type Database from 'better-sqlite3';
import { AppMode } from '../config/env.js';
import { BaseUnit, formatBaseQuantity, ProductRecord, toStandardDisplayUnit } from '../normalization/normalizer.js';
import { addDays, getCompletedDaysBefore, getLogicalDate, isWeekend } from '../services/clock.js';

export type StockStatus = 'CRITICAL' | 'REORDER' | 'HEALTHY' | 'DEAD_STOCK' | 'INSUFFICIENT_DATA';
export type ForecastScenario = 'normal' | 'festival' | 'calendar';

export interface DeterministicForecastInput {
  current_stock: number; // base units
  average_daily_sales: number; // base units per day
  supplier_lead_days: number;
  safety_days: number;
  season_multiplier: number;
  reorder_pack_size: number; // base units
  has_complete_14d: boolean;
  has_complete_30d_zero_sales: boolean;
  day_multipliers?: number[]; // optional per-day multipliers when spanning festival/normal boundary
}

export interface DeterministicForecastOutput {
  average_daily_sales: number;
  adjusted_daily_sales: number;
  forecast_horizon: number;
  predicted_demand: number;
  days_remaining: number | null;
  raw_reorder: number;
  recommended_order: number;
  season_multiplier: number;
  stock_status: StockStatus;
}

/**
 * Pure deterministic demand forecast computation.
 * Satisfies Section 24 mandatory automated test and edge cases (zero demand, insufficient data, dead stock).
 */
export function computeDeterministicForecast(input: DeterministicForecastInput): DeterministicForecastOutput {
  const horizon = Math.max(1, input.supplier_lead_days + input.safety_days);

  if (!input.has_complete_14d) {
    return {
      average_daily_sales: 0,
      adjusted_daily_sales: 0,
      forecast_horizon: horizon,
      predicted_demand: 0,
      days_remaining: null,
      raw_reorder: 0,
      recommended_order: 0,
      season_multiplier: input.season_multiplier,
      stock_status: 'INSUFFICIENT_DATA',
    };
  }

  const avgDaily = Math.max(0, input.average_daily_sales);
  let predictedDemand = 0;
  let effectiveMultiplier = input.season_multiplier;

  if (input.day_multipliers && input.day_multipliers.length === horizon) {
    for (const m of input.day_multipliers) {
      predictedDemand += avgDaily * m;
    }
    effectiveMultiplier =
      input.day_multipliers.reduce((acc, m) => acc + m, 0) / input.day_multipliers.length;
  } else {
    predictedDemand = avgDaily * input.season_multiplier * horizon;
  }

  const adjustedDaily = avgDaily * effectiveMultiplier;

  if (adjustedDaily === 0) {
    const status: StockStatus =
      input.current_stock > 0 && input.has_complete_30d_zero_sales ? 'DEAD_STOCK' : 'HEALTHY';
    return {
      average_daily_sales: 0,
      adjusted_daily_sales: 0,
      forecast_horizon: horizon,
      predicted_demand: 0,
      days_remaining: null,
      raw_reorder: 0,
      recommended_order: 0,
      season_multiplier: effectiveMultiplier,
      stock_status: status,
    };
  }

  const daysRemaining = input.current_stock / adjustedDaily;
  const rawReorder = Math.max(0, predictedDemand - input.current_stock);
  const packSize = Math.max(1, input.reorder_pack_size);
  const recommendedOrder = rawReorder > 0 ? Math.ceil(rawReorder / packSize) * packSize : 0;

  let stockStatus: StockStatus = 'HEALTHY';
  if (input.current_stock === 0 || daysRemaining <= input.supplier_lead_days) {
    stockStatus = 'CRITICAL';
  } else if (input.current_stock < predictedDemand) {
    stockStatus = 'REORDER';
  }

  return {
    average_daily_sales: Number(avgDaily.toFixed(4)),
    adjusted_daily_sales: Number(adjustedDaily.toFixed(4)),
    forecast_horizon: horizon,
    predicted_demand: Number(predictedDemand.toFixed(4)),
    days_remaining: Number(daysRemaining.toFixed(2)),
    raw_reorder: Number(rawReorder.toFixed(4)),
    recommended_order: recommendedOrder,
    season_multiplier: Number(effectiveMultiplier.toFixed(4)),
    stock_status: stockStatus,
  };
}

export interface ProductForecastRow {
  product_id: number;
  name: string;
  hindi_name: string | null;
  name_mr?: string | null;
  name_gu?: string | null;
  category: string;
  base_unit: BaseUnit;
  current_stock: number;
  display_stock: string;
  reorder_pack_size: number;
  supplier_lead_days: number;
  purchase_price: number | null;
  selling_price: number | null;
  average_daily_sales: number;
  adjusted_daily_sales: number;
  display_avg_daily: string;
  display_adjusted_daily: string;
  forecast_horizon: number;
  predicted_demand: number;
  display_predicted_demand: string;
  days_remaining: number | null;
  estimated_stockout_date: string | null;
  sales_days_14: number | null;
  recommended_order: number;
  display_recommended_order: string;
  season_multiplier: number;
  stock_status: StockStatus;
  explanation_en: string;
  explanation_hi: string;
  explanation_hinglish: string;
  reason: string;
}

export function buildTemplateExplanations(params: {
  name: string;
  hindi_name: string | null;
  base_unit: BaseUnit;
  current_stock: number;
  adjusted_daily_sales: number;
  days_remaining: number | null;
  recommended_order: number;
  stock_status: StockStatus;
}): { en: string; hi: string; hinglish: string; reason: string } {
  const stockDisp = formatBaseQuantity(params.current_stock, params.base_unit).display;
  const dailyDisp = formatBaseQuantity(Math.round(params.adjusted_daily_sales), params.base_unit).display;
  const orderDisp = formatBaseQuantity(params.recommended_order, params.base_unit).display;
  const hiName = params.hindi_name || params.name;

  if (params.stock_status === 'INSUFFICIENT_DATA') {
    return {
      en: `${params.name} has ${stockDisp} in stock, but 14 complete days of sales records are needed for a reliable forecast.`,
      hi: `${hiName} का स्टॉक ${stockDisp} है, लेकिन सटीक अनुमान के लिए 14 पूरे दिनों की बिक्री का डेटा ज़रूरी है।`,
      hinglish: `${params.name} ka stock ${stockDisp} hai, par reliable forecast ke liye 14 complete days ka sales data chahiye.`,
      reason: 'Insufficient verified sales history (need 14 complete days)',
    };
  }
  if (params.stock_status === 'DEAD_STOCK') {
    return {
      en: `${params.name} has ${stockDisp} in stock with zero verified sales over the last 30 days. Consider discounts or pause reordering.`,
      hi: `${hiName} का ${stockDisp} स्टॉक है और पिछले 30 दिनों में कोई बिक्री नहीं हुई है।`,
      hinglish: `${params.name} ka ${stockDisp} stock hai aur pichle 30 dino mein zero sales hui hai.`,
      reason: 'Zero verified sales over last 30 complete days',
    };
  }
  if (params.stock_status === 'CRITICAL' || params.stock_status === 'REORDER') {
    const daysText = params.days_remaining !== null ? `${params.days_remaining}` : '0';
    return {
      en: `You have ${stockDisp} of ${params.name}. At ~${dailyDisp}/day, stock lasts ~${daysText} days. Recommended order: ${orderDisp}.`,
      hi: `आपके पास ${stockDisp} ${hiName} है। रोज लगभग ${dailyDisp} बिकने की संभावना है। आपका स्टॉक लगभग ${daysText} दिन में खत्म हो सकता है। इसलिए ${orderDisp} ${hiName} मंगवाना उचित होगा।`,
      hinglish: `Aapke paas ${stockDisp} ${params.name} hai. Roz lagbhag ${dailyDisp} bikne ki ummeed hai. Stock ~${daysText} din chalega, isliye ${orderDisp} order karein.`,
      reason:
        params.stock_status === 'CRITICAL'
          ? `Stockout risk in ~${daysText} days (at/below supplier lead time)`
          : `Stock covers ~${daysText} days, below forecast horizon`,
    };
  }

  const daysText = params.days_remaining !== null ? `${params.days_remaining} days` : 'sufficient';
  return {
    en: `${params.name} stock (${stockDisp}) is healthy (${daysText} cover). No reorder needed now.`,
    hi: `${hiName} का स्टॉक (${stockDisp}) पर्याप्त है। अभी ऑर्डर की आवश्यकता नहीं है।`,
    hinglish: `${params.name} ka stock (${stockDisp}) healthy hai. Abhi order karne ki zaroorat nahi hai.`,
    reason: `Healthy cover (${daysText})`,
  };
}

export function getShopSettingsMap(db: Database.Database, shopId = 1): Record<string, string> {
  const rows = db.prepare('SELECT key, value FROM settings WHERE shop_id = ?').all(shopId) as Array<{
    key: string;
    value: string;
  }>;
  const map: Record<string, string> = {};
  for (const r of rows) map[r.key] = r.value;
  return map;
}

export function getProductFestivalOverrides(settingsMap: Record<string, string>): Record<string, number> {
  try {
    if (settingsMap.product_festival_overrides) {
      return JSON.parse(settingsMap.product_festival_overrides) as Record<string, number>;
    }
  } catch {
    // ignore malformed override json
  }
  return {};
}

export function generateAllForecasts(
  db: Database.Database,
  mode: AppMode,
  options: {
    shopId?: number;
    scenario?: ForecastScenario;
    overrideMultiplier?: number;
    persist?: boolean;
  } = {}
): {
  mode: AppMode;
  forecast_date: string;
  scenario: ForecastScenario;
  festival_name: string;
  festival_start: string;
  festival_end: string;
  configured_festival_multiplier: number;
  safety_stock_days: number;
  has_reliable_14_days: boolean;
  has_reliable_30_days: boolean;
  forecasts: ProductForecastRow[];
} {
  const shopId = options.shopId ?? 1;
  const scenario = options.scenario ?? 'calendar';
  const logicalToday = getLogicalDate(db, mode, shopId);
  const settings = getShopSettingsMap(db, shopId);

  const safetyDays = Number(settings.safety_stock_days ?? 2);
  const configuredFestMult = Number(options.overrideMultiplier ?? settings.festival_multiplier ?? 1.5);
  const festStart = settings.festival_start || '';
  const festEnd = settings.festival_end || '';
  const festName = settings.festival_name || 'Normal';
  const productOverrides = getProductFestivalOverrides(settings);

  const days14 = getCompletedDaysBefore(logicalToday, 14);
  const days30 = getCompletedDaysBefore(logicalToday, 30);

  const coverageRows = db
    .prepare('SELECT date, status FROM data_coverage WHERE shop_id = ? AND date >= ? AND date < ?')
    .all(shopId, days30[0], logicalToday) as Array<{ date: string; status: string }>;
  const coverageMap = new Map(coverageRows.map((r) => [r.date, r.status]));

  const reliableDay = (d: string) => ['COMPLETE', 'CONFIRMED_ZERO'].includes(coverageMap.get(d) ?? '');
  const hasComplete14d = days14.every(reliableDay);
  const hasComplete30d = days30.every(reliableDay);

  const products = db
    .prepare('SELECT * FROM products WHERE shop_id = ? AND is_archived = 0 ORDER BY name ASC')
    .all(shopId) as ProductRecord[];

  const sales14Stmt = db.prepare(`
    SELECT COALESCE(SUM(day_quantity), 0) AS total,
      COALESCE(SUM(CASE WHEN day_quantity > 0 THEN 1 ELSE 0 END), 0) AS sales_days
    FROM (
      SELECT SUM(quantity) AS day_quantity FROM sales_history
      WHERE shop_id = ? AND product_id = ? AND sale_date >= ? AND sale_date < ?
      GROUP BY sale_date
    )
  `);
  const sales30Stmt = db.prepare(
    `SELECT COALESCE(SUM(quantity), 0) as total
     FROM sales_history
     WHERE shop_id = ? AND product_id = ? AND sale_date >= ? AND sale_date < ?`
  );

  const forecasts: ProductForecastRow[] = [];

  for (const prod of products) {
    const sales14 = sales14Stmt.get(shopId, prod.id, days14[0], logicalToday) as { total: number; sales_days: number };
    const total30 = (sales30Stmt.get(shopId, prod.id, days30[0], logicalToday) as { total: number }).total;
    const avgDaily = Math.max(0, sales14.total) / 14;

    const prodFestMult = productOverrides[String(prod.id)] ?? configuredFestMult;
    const horizon = Math.max(1, prod.supplier_lead_days + safetyDays);

    let seasonMultiplier = 1.0;
    let dayMultipliers: number[] | undefined;

    if (scenario === 'festival') {
      seasonMultiplier = prodFestMult;
    } else if (scenario === 'normal') {
      seasonMultiplier = 1.0;
    } else {
      // 'calendar': apply festival multiplier only on days falling inside [festStart, festEnd]
      dayMultipliers = [];
      for (let i = 0; i < horizon; i++) {
        const d = addDays(logicalToday, i);
        const inFest = festStart && festEnd && d >= festStart && d <= festEnd;
        dayMultipliers.push(inFest ? prodFestMult : 1.0);
      }
      seasonMultiplier = dayMultipliers.reduce((a, b) => a + b, 0) / dayMultipliers.length;
    }

    const out = computeDeterministicForecast({
      current_stock: prod.current_stock,
      average_daily_sales: avgDaily,
      supplier_lead_days: prod.supplier_lead_days,
      safety_days: safetyDays,
      season_multiplier: seasonMultiplier,
      reorder_pack_size: prod.reorder_pack_size,
      has_complete_14d: hasComplete14d,
      has_complete_30d_zero_sales: hasComplete30d && total30 <= 0,
      day_multipliers: dayMultipliers,
    });

    const exp = buildTemplateExplanations({
      name: prod.name,
      hindi_name: prod.hindi_name,
      base_unit: prod.base_unit,
      current_stock: prod.current_stock,
      adjusted_daily_sales: out.adjusted_daily_sales,
      days_remaining: out.days_remaining,
      recommended_order: out.recommended_order,
      stock_status: out.stock_status,
    });

    forecasts.push({
      product_id: prod.id,
      name: prod.name,
      hindi_name: prod.hindi_name,
      name_mr: prod.name_mr ?? null,
      name_gu: prod.name_gu ?? null,
      category: prod.category,
      base_unit: prod.base_unit,
      current_stock: prod.current_stock,
      display_stock: formatBaseQuantity(prod.current_stock, prod.base_unit).display,
      reorder_pack_size: prod.reorder_pack_size,
      supplier_lead_days: prod.supplier_lead_days,
      purchase_price: prod.purchase_price,
      selling_price: prod.selling_price,
      average_daily_sales: out.average_daily_sales,
      adjusted_daily_sales: out.adjusted_daily_sales,
      display_avg_daily: formatBaseQuantity(Math.round(out.average_daily_sales), prod.base_unit).display,
      display_adjusted_daily: formatBaseQuantity(Math.round(out.adjusted_daily_sales), prod.base_unit).display,
      forecast_horizon: out.forecast_horizon,
      predicted_demand: out.predicted_demand,
      display_predicted_demand: formatBaseQuantity(Math.round(out.predicted_demand), prod.base_unit).display,
      days_remaining: out.days_remaining,
      estimated_stockout_date: out.days_remaining !== null && out.days_remaining <= 3650 ? addDays(logicalToday, Math.floor(out.days_remaining)) : null,
      sales_days_14: hasComplete14d ? sales14.sales_days : null,
      recommended_order: out.recommended_order,
      display_recommended_order: formatBaseQuantity(out.recommended_order, prod.base_unit).display,
      season_multiplier: out.season_multiplier,
      stock_status: out.stock_status,
      explanation_en: exp.en,
      explanation_hi: exp.hi,
      explanation_hinglish: exp.hinglish,
      reason: exp.reason,
    });
  }

  if (options.persist) {
    const createdAt = new Date().toISOString();
    const insertHist = db.prepare(
      `INSERT INTO forecast_history
       (shop_id, product_id, forecast_date, method, average_daily_sales, adjusted_daily_sales, forecast_horizon, predicted_demand, days_remaining, recommended_order, season_multiplier, stock_status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    db.transaction(() => {
      for (const f of forecasts) {
        insertHist.run(
          shopId,
          f.product_id,
          logicalToday,
          `MA14_${scenario.toUpperCase()}`,
          f.average_daily_sales,
          f.adjusted_daily_sales,
          f.forecast_horizon,
          f.predicted_demand,
          f.days_remaining,
          f.recommended_order,
          f.season_multiplier,
          f.stock_status,
          createdAt
        );
      }
    })();
  }

  return {
    mode,
    forecast_date: logicalToday,
    scenario,
    festival_name: festName,
    festival_start: festStart,
    festival_end: festEnd,
    configured_festival_multiplier: configuredFestMult,
    safety_stock_days: safetyDays,
    has_reliable_14_days: hasComplete14d,
    has_reliable_30_days: hasComplete30d,
    forecasts,
  };
}

export interface WorkingCapitalInsights {
  priced_product_count: number;
  total_product_count: number;
  price_completeness_pct: number;
  is_partial_estimate: boolean;
  estimated_inventory_value: number | null;
  estimated_dead_stock_capital: number | null;
  estimated_reorder_cost: number | null;
  disclaimer: string;
}

export function computeWorkingCapitalInsights(forecasts: ProductForecastRow[]): WorkingCapitalInsights {
  const totalCount = forecasts.length;
  const priced = forecasts.filter((f) => f.purchase_price !== null);
  const pricedCount = priced.length;

  if (pricedCount === 0) {
    return {
      priced_product_count: 0,
      total_product_count: totalCount,
      price_completeness_pct: 0,
      is_partial_estimate: true,
      estimated_inventory_value: null,
      estimated_dead_stock_capital: null,
      estimated_reorder_cost: null,
      disclaimer: 'Purchase prices are missing for all products; financial estimates are unavailable.',
    };
  }

  let invValue = 0;
  let deadStockCapital = 0;
  let reorderCost = 0;

  for (const f of priced) {
    const price = f.purchase_price!;
    const stockUnits = toStandardDisplayUnit(f.current_stock, f.base_unit).value;
    const orderUnits = toStandardDisplayUnit(f.recommended_order, f.base_unit).value;
    invValue += stockUnits * price;
    if (f.stock_status === 'DEAD_STOCK') {
      deadStockCapital += stockUnits * price;
    }
    if (f.recommended_order > 0) {
      reorderCost += orderUnits * price;
    }
  }

  const pct = totalCount > 0 ? Math.round((pricedCount / totalCount) * 100) : 0;
  const isPartial = pricedCount < totalCount;

  return {
    priced_product_count: pricedCount,
    total_product_count: totalCount,
    price_completeness_pct: pct,
    is_partial_estimate: isPartial,
    estimated_inventory_value: Number(invValue.toFixed(2)),
    estimated_dead_stock_capital: Number(deadStockCapital.toFixed(2)),
    estimated_reorder_cost: Number(reorderCost.toFixed(2)),
    disclaimer: isPartial
      ? `Partial estimate based on ${pricedCount} of ${totalCount} products with purchase prices. Not audited accounting.`
      : 'Operational estimate based on recorded purchase prices. Not audited accounting.',
  };
}

export type BacktestMethod = 'MA14' | 'MA7' | 'WEEKDAY_WEEKEND';

export interface BacktestMethodResult {
  method: BacktestMethod;
  fold_count: number;
  eligible_products: number;
  normalized_mae: number | null;
  wape: number | null;
  improved_products_vs_ma14: number;
  improved_folds_vs_ma14: number;
  by_unit_group: Array<{
    base_unit: BaseUnit;
    product_count: number;
    mae_base_units: number | null;
    wape: number | null;
  }>;
}

export interface BacktestSummary {
  mode: AppMode;
  eligible: boolean;
  available_complete_days: number;
  required_days: number;
  selected_method: BacktestMethod;
  selection_reason: string;
  disclaimer: string;
  methods: BacktestMethodResult[];
}

/**
 * Chronological rolling-origin backtesting without future data leakage.
 * Compares MA7, MA14, and WEEKDAY_WEEKEND across compatible unit groups & normalized metrics.
 */
export function runForecastBacktest(
  db: Database.Database,
  mode: AppMode,
  shopId = 1,
  persist = false
): BacktestSummary {
  const logicalToday = getLogicalDate(db, mode, shopId);
  const completeDaysRows = db
    .prepare(
      `SELECT date FROM data_coverage
       WHERE shop_id = ? AND status = 'COMPLETE' AND date < ?
       ORDER BY date ASC`
    )
    .all(shopId, logicalToday) as Array<{ date: string }>;

  const requiredDays = mode === 'LIVE' ? 56 : 35;
  const availableDays = completeDaysRows.length;

  const disclaimer =
    mode === 'DEMO'
      ? 'Evaluated on synthetic demo data. This does not establish real-world forecast accuracy.'
      : 'Evaluated on historical store records.';

  if (availableDays < requiredDays) {
    return {
      mode,
      eligible: false,
      available_complete_days: availableDays,
      required_days: requiredDays,
      selected_method: 'MA14',
      selection_reason: `Insufficient complete days (${availableDays}/${requiredDays}). Retaining 14-day baseline.`,
      disclaimer,
      methods: [],
    };
  }

  const dates = completeDaysRows.map((r) => r.date);
  const products = db
    .prepare('SELECT id, name, base_unit FROM products WHERE shop_id = ? AND is_archived = 0')
    .all(shopId) as Array<{ id: number; name: string; base_unit: BaseUnit }>;

  const salesRows = db
    .prepare(
      `SELECT product_id, sale_date, SUM(quantity) as qty
       FROM sales_history
       WHERE shop_id = ? AND sale_date >= ? AND sale_date < ?
       GROUP BY product_id, sale_date`
    )
    .all(shopId, dates[0], logicalToday) as Array<{ product_id: number; sale_date: string; qty: number }>;

  const salesLookup = new Map<string, number>();
  for (const r of salesRows) {
    salesLookup.set(`${r.product_id}:${r.sale_date}`, Math.max(0, r.qty));
  }

  // Rolling origins: start at index 28 (so >=28 training days strictly BEFORE origin), test 7-day horizon, step 7 days
  const horizon = 7;
  const origins: number[] = [];
  for (let idx = 28; idx + horizon <= dates.length; idx += 7) {
    origins.push(idx);
  }

  if (origins.length < 2) {
    return {
      mode,
      eligible: false,
      available_complete_days: availableDays,
      required_days: requiredDays,
      selected_method: 'MA14',
      selection_reason: 'Insufficient evaluation folds. Retaining 14-day baseline.',
      disclaimer,
      methods: [],
    };
  }

  const methods: BacktestMethod[] = ['MA14', 'MA7', 'WEEKDAY_WEEKEND'];

  const predictForDay = (method: BacktestMethod, productId: number, originIdx: number, targetDate: string): number => {
    // Strictly only dates[0 .. originIdx - 1]
    if (method === 'MA14') {
      const start = Math.max(0, originIdx - 14);
      let sum = 0;
      for (let i = start; i < originIdx; i++) {
        sum += salesLookup.get(`${productId}:${dates[i]}`) ?? 0;
      }
      return sum / (originIdx - start);
    }
    if (method === 'MA7') {
      const start = Math.max(0, originIdx - 7);
      let sum = 0;
      for (let i = start; i < originIdx; i++) {
        sum += salesLookup.get(`${productId}:${dates[i]}`) ?? 0;
      }
      return sum / (originIdx - start);
    }
    // WEEKDAY_WEEKEND: 28-day window separated by weekend vs weekday
    const targetIsWeekend = isWeekend(targetDate);
    const start = Math.max(0, originIdx - 28);
    let sum = 0;
    let count = 0;
    let fallbackSum = 0;
    for (let i = start; i < originIdx; i++) {
      const val = salesLookup.get(`${productId}:${dates[i]}`) ?? 0;
      fallbackSum += val;
      if (isWeekend(dates[i]) === targetIsWeekend) {
        sum += val;
        count++;
      }
    }
    return count > 0 ? sum / count : fallbackSum / (originIdx - start);
  };

  // Track per-method errors per product and per fold
  const methodProductWape = new Map<BacktestMethod, Map<number, number>>();
  const methodFoldWape = new Map<BacktestMethod, number[]>();
  const results: BacktestMethodResult[] = [];

  for (const method of methods) {
    const prodWapeMap = new Map<number, number>();
    const foldWapeList: number[] = [];

    const unitAgg = new Map<BaseUnit, { absErr: number; actualSum: number; n: number; products: Set<number> }>([
      ['g', { absErr: 0, actualSum: 0, n: 0, products: new Set() }],
      ['ml', { absErr: 0, actualSum: 0, n: 0, products: new Set() }],
      ['pcs', { absErr: 0, actualSum: 0, n: 0, products: new Set() }],
    ]);

    let normErrSum = 0;
    let normActualSum = 0;

    for (const originIdx of origins) {
      let foldAbsErrNorm = 0;
      let foldActualNorm = 0;

      for (const prod of products) {
        let prodAbsErr = 0;
        let prodActual = 0;
        for (let h = 0; h < horizon; h++) {
          const targetDate = dates[originIdx + h];
          const actual = salesLookup.get(`${prod.id}:${targetDate}`) ?? 0;
          const pred = predictForDay(method, prod.id, originIdx, targetDate);
          const err = Math.abs(actual - pred);
          prodAbsErr += err;
          prodActual += actual;

          const u = unitAgg.get(prod.base_unit)!;
          u.absErr += err;
          u.actualSum += actual;
          u.n += 1;
          u.products.add(prod.id);
        }

        // Normalize into standard display units (kg / L / pcs) so we never raw-sum grams and pieces
        const scale = prod.base_unit === 'pcs' ? 1 : 1000;
        foldAbsErrNorm += prodAbsErr / scale;
        foldActualNorm += prodActual / scale;
        normErrSum += prodAbsErr / scale;
        normActualSum += prodActual / scale;

        if (prodActual > 0) {
          const prev = prodWapeMap.get(prod.id) ?? 0;
          prodWapeMap.set(prod.id, prev + prodAbsErr / prodActual);
        }
      }

      if (foldActualNorm > 0) {
        foldWapeList.push(foldAbsErrNorm / foldActualNorm);
      }
    }

    methodProductWape.set(method, prodWapeMap);
    methodFoldWape.set(method, foldWapeList);

    const byUnitGroup = Array.from(unitAgg.entries())
      .filter(([, v]) => v.products.size > 0)
      .map(([unit, v]) => ({
        base_unit: unit,
        product_count: v.products.size,
        mae_base_units: v.n > 0 ? Number((v.absErr / v.n).toFixed(2)) : null,
        wape: v.actualSum > 0 ? Number((v.absErr / v.actualSum).toFixed(4)) : null,
      }));

    const overallWape = normActualSum > 0 ? Number((normErrSum / normActualSum).toFixed(4)) : null;
    const totalPoints = origins.length * products.length * horizon;
    const normMae = totalPoints > 0 ? Number((normErrSum / totalPoints).toFixed(4)) : null;

    results.push({
      method,
      fold_count: origins.length,
      eligible_products: prodWapeMap.size,
      normalized_mae: normMae,
      wape: overallWape,
      improved_products_vs_ma14: 0,
      improved_folds_vs_ma14: 0,
      by_unit_group: byUnitGroup,
    });
  }

  // Selection rule: >= 5% WAPE improvement, majority of eligible products, majority of folds
  const baseline = results.find((r) => r.method === 'MA14')!;
  const baseProdMap = methodProductWape.get('MA14')!;
  const baseFoldList = methodFoldWape.get('MA14')!;

  let selectedMethod: BacktestMethod = 'MA14';
  let selectionReason = 'Retaining 14-day moving average baseline (no alternative met >=5% improvement across majority of products and folds).';

  for (const res of results) {
    if (res.method === 'MA14') continue;
    const candProdMap = methodProductWape.get(res.method)!;
    const candFoldList = methodFoldWape.get(res.method)!;

    let prodImproved = 0;
    for (const [pid, baseErr] of baseProdMap.entries()) {
      const candErr = candProdMap.get(pid);
      if (candErr !== undefined && candErr < baseErr) prodImproved++;
    }
    let foldImproved = 0;
    for (let i = 0; i < Math.min(baseFoldList.length, candFoldList.length); i++) {
      if (candFoldList[i] < baseFoldList[i]) foldImproved++;
    }

    res.improved_products_vs_ma14 = prodImproved;
    res.improved_folds_vs_ma14 = foldImproved;

    const wapeImprovement =
      baseline.wape && res.wape ? (baseline.wape - res.wape) / baseline.wape : 0;

    if (
      wapeImprovement >= 0.05 &&
      prodImproved > baseProdMap.size / 2 &&
      foldImproved > baseFoldList.length / 2
    ) {
      if (
        selectedMethod === 'MA14' ||
        (res.wape !== null &&
          results.find((x) => x.method === selectedMethod)?.wape !== null &&
          res.wape < results.find((x) => x.method === selectedMethod)!.wape!)
      ) {
        selectedMethod = res.method;
        selectionReason = `${res.method} improved normalized WAPE by ${(wapeImprovement * 100).toFixed(1)}% across ${prodImproved}/${baseProdMap.size} products and ${foldImproved}/${baseFoldList.length} folds.`;
      }
    }
  }

  if (persist) {
    const runAt = new Date().toISOString();
    const stmt = db.prepare(
      'INSERT INTO forecast_evaluations (run_at, method, fold_count, mae, wape, scope, notes) VALUES (?, ?, ?, ?, ?, ?, ?)'
    );
    db.transaction(() => {
      for (const r of results) {
        stmt.run(runAt, r.method, r.fold_count, r.normalized_mae, r.wape, mode, disclaimer);
      }
    })();
  }

  return {
    mode,
    eligible: true,
    available_complete_days: availableDays,
    required_days: requiredDays,
    selected_method: selectedMethod,
    selection_reason: selectionReason,
    disclaimer,
    methods: results,
  };
}
