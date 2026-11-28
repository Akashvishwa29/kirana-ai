import type Database from 'better-sqlite3';
import crypto from 'node:crypto';
import { AppMode, config } from '../config/env.js';
import { dbManager } from '../database/db.js';
import {
  BaseUnit,
  convertToBaseUnits,
  formatBaseQuantity,
  getLocalizedProductName,
  getStandardUnitLabel,
  normalizeUnicodeAndDigits,
  resolveProductName,
} from '../normalization/normalizer.js';
import { addDays, getLogicalDate, isValidIsoDate } from './clock.js';
import { generateAllForecasts, getShopSettingsMap } from '../forecasting/forecastEngine.js';

export interface DailySalesProductRow {
  product_id: number;
  name: string;
  hindi_name: string | null;
  name_mr: string | null;
  name_gu: string | null;
  display_name: string;
  base_unit: BaseUnit;
  quantity_base: number;
  display_quantity: string;
  yesterday_base: number;
  diff_vs_yesterday_base: number;
  diff_display: string;
}

export interface TodaySalesSummary {
  mode: AppMode;
  business_date: string;
  distinct_products_sold: number;
  recorded_revenue_paise: number | null;
  revenue_complete: boolean;
  products: DailySalesProductRow[];
  top_by_unit: Array<{
    base_unit: BaseUnit;
    product_id: number;
    display_name: string;
    display_quantity: string;
    diff_vs_yesterday_base: number;
    comparison_text: string;
  }>;
  data_completeness: 'COMPLETE' | 'PARTIAL' | 'MISSING' | 'CONFIRMED_ZERO';
  completeness_message_key:
    | 'sales_status_complete'
    | 'sales_status_partial'
    | 'sales_status_missing'
    | 'sales_status_zero';
  last_sync_at: string | null;
  sales_source: string;
  insights: string[];
}

export function refreshDailySummary(
  db: Database.Database,
  mode: AppMode,
  shopId = 1,
  targetDate?: string,
  lang = 'en',
  readOnly = false
): TodaySalesSummary {
  const businessDate = targetDate || getLogicalDate(db, mode, shopId);
  const yesterdayDate = addDays(businessDate, -1);

  const todayRows = db
    .prepare(
      `SELECT p.id as product_id, p.name, p.hindi_name, p.name_mr, p.name_gu, p.base_unit,
              COALESCE(SUM(sh.quantity), 0) as qty_base
       FROM sales_history sh
       JOIN products p ON p.id = sh.product_id
       WHERE sh.shop_id = ? AND sh.sale_date = ?
       GROUP BY p.id
       HAVING qty_base > 0
       ORDER BY qty_base DESC`
    )
    .all(shopId, businessDate) as Array<{
    product_id: number;
    name: string;
    hindi_name: string | null;
    name_mr: string | null;
    name_gu: string | null;
    base_unit: BaseUnit;
    qty_base: number;
  }>;

  const yestRows = db
    .prepare(
      `SELECT product_id, COALESCE(SUM(quantity), 0) as qty_base
       FROM sales_history
       WHERE shop_id = ? AND sale_date = ?
       GROUP BY product_id`
    )
    .all(shopId, yesterdayDate) as Array<{ product_id: number; qty_base: number }>;
  const yestMap = new Map(yestRows.map((r) => [r.product_id, Math.max(0, r.qty_base)]));

  const products: DailySalesProductRow[] = todayRows.map((r) => {
    const yest = yestMap.get(r.product_id) ?? 0;
    const diff = r.qty_base - yest;
    const absDiffDisp = formatBaseQuantity(Math.abs(diff), r.base_unit).display;
    const displayName = getLocalizedProductName(r, lang);
    return {
      product_id: r.product_id,
      name: r.name,
      hindi_name: r.hindi_name,
      name_mr: r.name_mr,
      name_gu: r.name_gu,
      display_name: displayName,
      base_unit: r.base_unit,
      quantity_base: r.qty_base,
      display_quantity: formatBaseQuantity(r.qty_base, r.base_unit).display,
      yesterday_base: yest,
      diff_vs_yesterday_base: diff,
      diff_display: diff >= 0 ? `+${absDiffDisp}` : `-${absDiffDisp}`,
    };
  });

  // Top-selling product per compatible unit (never mix kg, L, pcs)
  const topByUnit: TodaySalesSummary['top_by_unit'] = [];
  for (const unit of ['g', 'ml', 'pcs'] as BaseUnit[]) {
    const match = products.find((p) => p.base_unit === unit);
    if (!match) continue;
    let comp = '';
    const absDiff = formatBaseQuantity(Math.abs(match.diff_vs_yesterday_base), unit).display;
    if (match.yesterday_base === 0) {
      comp = `${match.display_name}: ${match.display_quantity} sold today.`;
    } else if (match.diff_vs_yesterday_base > 0) {
      comp = `You sold ${absDiff} more ${match.display_name} than yesterday.`;
    } else if (match.diff_vs_yesterday_base < 0) {
      comp = `You sold ${absDiff} less ${match.display_name} than yesterday.`;
    } else {
      comp = `Same ${match.display_name} sales as yesterday (${match.display_quantity}).`;
    }
    topByUnit.push({
      base_unit: unit,
      product_id: match.product_id,
      display_name: match.display_name,
      display_quantity: match.display_quantity,
      diff_vs_yesterday_base: match.diff_vs_yesterday_base,
      comparison_text: comp,
    });
  }

  const cov = db
    .prepare('SELECT status, closed_at FROM data_coverage WHERE shop_id = ? AND date = ?')
    .get(shopId, businessDate) as { status: string; closed_at: string | null } | undefined;

  let completeness: TodaySalesSummary['data_completeness'] = 'MISSING';
  if (cov?.status === 'COMPLETE') {
    completeness = products.length === 0 ? 'CONFIRMED_ZERO' : 'COMPLETE';
  } else if (cov?.status === 'CONFIRMED_ZERO') {
    completeness = 'CONFIRMED_ZERO';
  } else if (cov?.status === 'PARTIAL' || products.length > 0) {
    completeness = 'PARTIAL';
  }

  const completenessKey =
    completeness === 'COMPLETE'
      ? 'sales_status_complete'
      : completeness === 'PARTIAL'
      ? 'sales_status_partial'
      : completeness === 'CONFIRMED_ZERO'
      ? 'sales_status_zero'
      : 'sales_status_missing';

  const lastImport = db
    .prepare("SELECT created_at FROM sales_imports WHERE shop_id = ? AND status = 'COMPLETED' ORDER BY id DESC LIMIT 1")
    .get(shopId) as { created_at: string } | undefined;
  const lastTx = db
    .prepare("SELECT created_at FROM transactions WHERE shop_id = ? AND transaction_type = 'SALE' AND status = 'COMMITTED' ORDER BY id DESC LIMIT 1")
    .get(shopId) as { created_at: string } | undefined;
  const lastSyncAt = [lastImport?.created_at, lastTx?.created_at, cov?.closed_at]
    .filter(Boolean)
    .sort()
    .pop() ?? null;

  const settings = getShopSettingsMap(db, shopId);
  const fc = generateAllForecasts(db, mode, { shopId, scenario: 'calendar', persist: false });
  const insights: string[] = [];

  for (const top of topByUnit.slice(0, 2)) {
    insights.push(top.comparison_text);
  }
  const urgent = fc.forecasts.filter((f) => f.stock_status === 'CRITICAL' || f.stock_status === 'REORDER');
  for (const item of urgent.slice(0, 3)) {
    const pName = getLocalizedProductName(item, lang);
    if (item.stock_status === 'CRITICAL') {
      insights.push(
        `Buy ${pName} today (${item.display_recommended_order}). ${
          item.days_remaining !== null && item.days_remaining <= 1
            ? 'It may run out tomorrow.'
            : `It may run out in ${Math.max(1, Math.round(item.days_remaining ?? 1))} days.`
        }`
      );
    } else {
      insights.push(`You may need ${item.display_recommended_order} of ${pName} soon.`);
    }
  }
  const dead = fc.forecasts.filter((f) => f.stock_status === 'DEAD_STOCK');
  if (dead.length > 0) {
    insights.push(
      `${getLocalizedProductName(dead[0], lang)} has not sold in the last 30 complete days.`
    );
  }

  const revenue = db.prepare(`
    SELECT SUM(amount_paise) AS total, COUNT(*) AS records, COUNT(amount_paise) AS priced
    FROM sales_history
    WHERE shop_id = ? AND sale_date = ? AND quantity != 0
      AND (transaction_id IS NULL OR EXISTS (
        SELECT 1 FROM transactions AS tx WHERE tx.id = sales_history.transaction_id
          AND tx.status = 'COMMITTED' AND tx.transaction_type != 'REVERSAL'
      ))
  `).get(shopId, businessDate) as { total: number | null; records: number; priced: number };

  const summary: TodaySalesSummary = {
    mode,
    business_date: businessDate,
    distinct_products_sold: products.length,
    recorded_revenue_paise: revenue.total,
    revenue_complete: revenue.priced === revenue.records && completeness === 'COMPLETE',
    products,
    top_by_unit: topByUnit,
    data_completeness: completeness,
    completeness_message_key: completenessKey,
    last_sync_at: lastSyncAt,
    sales_source: settings.sales_source || config.salesSource,
    insights,
  };

  if (!readOnly) {
    try {
      db.prepare(
        `INSERT INTO daily_summaries (shop_id, business_date, distinct_products_sold, data_completeness, summary_json, generated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(shop_id, business_date) DO UPDATE SET
           distinct_products_sold = excluded.distinct_products_sold,
           data_completeness = excluded.data_completeness,
           summary_json = excluded.summary_json,
           generated_at = excluded.generated_at`
      ).run(shopId, businessDate, products.length, completeness, JSON.stringify(summary), new Date().toISOString());
    } catch {
      // ignore if read-only handle
    }
  }

  return summary;
}

export interface CsvImportOptions {
  shopId?: number;
  mode: AppMode;
  filename?: string;
  csvText: string;
  source?: string;
  importMode?: 'analytics_only' | 'inventory_affecting';
  authorizeInventorySync?: boolean;
  confirmNotAlreadyDeducted?: boolean;
  markDaysComplete?: boolean;
}

export interface CsvImportResult {
  ok: true;
  mode: AppMode;
  import_id: number;
  import_mode: 'analytics_only' | 'inventory_affecting';
  records_total: number;
  records_inserted: number;
  records_updated: number;
  records_skipped: number;
  deducted_from_stock: boolean;
  warnings: string[];
}

function parseCsvLine(line: string): string[] {
  const result: string[] = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      result.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  result.push(current.trim());
  return result;
}

/**
 * Modular CSV Sales Integration (Date, Product, Quantity + optional Unit, ExternalId, Amount).
 * Defaults to analytics_only (never deducts stock).
 * Inventory-affecting mode requires explicit authorization, verified opening stock baseline, and applies delta only for daily aggregates.
 */
export function importSalesCsv(opts: CsvImportOptions): CsvImportResult {
  const shopId = opts.shopId ?? 1;
  const importMode = opts.importMode ?? 'analytics_only';
  const source = (opts.source || 'csv_import').trim();

  if (importMode === 'inventory_affecting') {
    if (!opts.authorizeInventorySync || !opts.confirmNotAlreadyDeducted) {
      const err = new Error(
        'Inventory-affecting import requires explicit authorization and confirmation that imported sales have not already been deducted.'
      );
      (err as Error & { status?: number }).status = 400;
      throw err;
    }
  }

  return dbManager.withJobLock(() => {
    const db = dbManager.getDb(opts.mode);
    const cleanCsv = normalizeUnicodeAndDigits(opts.csvText).replace(/^\uFEFF/, '').trim();
    const lines = cleanCsv.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    if (lines.length < 2) {
      const err = new Error('CSV must contain a header row and at least one data row (Date, Product, Quantity).');
      (err as Error & { status?: number }).status = 400;
      throw err;
    }

    const fileHash = crypto
      .createHash('sha256')
      .update(`${opts.mode}|${source}|${importMode}|${cleanCsv}`)
      .digest('hex');

    const dupFile = db
      .prepare("SELECT id FROM sales_imports WHERE shop_id = ? AND file_hash = ? AND status = 'COMPLETED'")
      .get(shopId, fileHash) as { id: number } | undefined;

    if (dupFile) {
      const err = new Error(`Duplicate CSV import prevented (already imported as Import #${dupFile.id}).`);
      (err as Error & { status?: number }).status = 409;
      throw err;
    }

    const headers = parseCsvLine(lines[0]).map((h) => h.toLowerCase().replace(/[^a-z0-9_]/g, ''));
    const dateIdx = headers.findIndex((h) => h === 'date' || h === 'saledate');
    const prodIdx = headers.findIndex((h) => h === 'product' || h === 'item' || h === 'productname');
    const qtyIdx = headers.findIndex((h) => h === 'quantity' || h === 'qty');
    const unitIdx = headers.findIndex((h) => h === 'unit');
    const extIdIdx = headers.findIndex((h) => h === 'externalid' || h === 'txid' || h === 'id');
    const amountIdx = headers.findIndex((h) => h === 'amount' || h === 'total');

    if (dateIdx === -1 || prodIdx === -1 || qtyIdx === -1) {
      const err = new Error('CSV header must include Date, Product, and Quantity columns.');
      (err as Error & { status?: number }).status = 400;
      throw err;
    }

    const settings = getShopSettingsMap(db, shopId);
    const baselineDate = settings.inventory_baseline_date || '';

    if (opts.mode === 'LIVE' && importMode === 'inventory_affecting' &&
      (!settings.sales_source || settings.sales_source === 'local' || settings.sales_source !== source)) {
      throw Object.assign(new Error('Set the authoritative sales source in Settings before enabling stock deductions.'), { status: 400 });
    }
    if (importMode === 'inventory_affecting' && !baselineDate) {
      const err = new Error('Configure an Inventory Baseline Date (Opening Stock Setup) in Settings before enabling inventory-affecting imports.');
      (err as Error & { status?: number }).status = 400;
      throw err;
    }

    const parsedRows: Array<{
      lineNum: number;
      date: string;
      productId: number;
      productName: string;
      productBaseline: string;
      baseQty: number;
      externalId: string | null;
      amountPaise: number | null;
    }> = [];
    const warnings: string[] = [];

    for (let i = 1; i < lines.length; i++) {
      const cols = parseCsvLine(lines[i]);
      const dateStr = cols[dateIdx]?.trim();
      const prodStr = cols[prodIdx]?.trim();
      const qtyNum = Number(cols[qtyIdx]);

      if (!dateStr || !isValidIsoDate(dateStr) || (opts.mode === 'LIVE' && dateStr > getLogicalDate(db, opts.mode, shopId))) {
        throw new Error(`Row ${i + 1}: invalid Date "${dateStr}" (expected YYYY-MM-DD).`);
      }
      if (!prodStr) {
        throw new Error(`Row ${i + 1}: missing Product name.`);
      }
      if (!cols[qtyIdx]?.trim() || !Number.isFinite(qtyNum) || qtyNum < 0) {
        throw new Error(`Row ${i + 1}: invalid Quantity "${cols[qtyIdx]}".`);
      }

      const res = resolveProductName(db, shopId, prodStr);
      if (res.status !== 'MATCHED' || !res.product) {
        throw new Error(
          res.status === 'AMBIGUOUS'
            ? `Row ${i + 1}: ambiguous product "${prodStr}".`
            : `Row ${i + 1}: unknown product "${prodStr}". Add product or alias first.`
        );
      }

      const verifiedBaseline = res.product.opening_stock_verified_date;
      if (opts.mode === 'LIVE' && importMode === 'inventory_affecting' && !verifiedBaseline) {
        throw new Error(`Row ${i + 1}: confirm opening stock for ${res.product.name} in Settings first.`);
      }
      const unitStr = unitIdx !== -1 && cols[unitIdx] ? cols[unitIdx] : getStandardUnitLabel(res.product.base_unit);
      let baseQty = 0;
      if (qtyNum > 0) {
        const conv = convertToBaseUnits(qtyNum, unitStr, res.product.base_unit, res.product.unit_conversions_json);
        if (!conv.ok) {
          throw new Error(`Row ${i + 1} (${res.product.name}): ${conv.error}`);
        }
        baseQty = conv.baseQty;
      }

      const extId = extIdIdx !== -1 && cols[extIdIdx] ? cols[extIdIdx].trim() : null;
      const amtNum = amountIdx !== -1 && cols[amountIdx] ? Number(cols[amountIdx]) : null;
      const amountPaise = amtNum !== null && Number.isFinite(amtNum) && amtNum >= 0 ? Math.round(amtNum * 100) : null;

      parsedRows.push({
        lineNum: i + 1,
        date: dateStr,
        productId: res.product.id,
        productName: res.product.name,
        productBaseline: verifiedBaseline || baselineDate,
        baseQty,
        externalId: extId,
        amountPaise,
      });
    }

    const now = new Date().toISOString();
    let inserted = 0;
    let updated = 0;
    let skipped = 0;
    let deductedAny = false;
    const touchedDates = new Set<string>();

    const importId = db.transaction(() => {
      const impInfo = db
        .prepare(
          `INSERT INTO sales_imports
           (shop_id, source, filename, file_hash, import_mode, records_total, records_inserted, records_updated, records_skipped, deducted_from_stock, status, error, created_at)
           VALUES (?, ?, ?, ?, ?, ?, 0, 0, 0, 0, 'COMPLETED', NULL, ?)`
        )
        .run(shopId, source, opts.filename || 'upload.csv', fileHash, importMode, parsedRows.length, now);
      const id = Number(impInfo.lastInsertRowid);

      const findExisting = db.prepare(`
        SELECT sh.id, sh.quantity, sh.amount_paise, sh.sale_date, sh.product_id, si.import_mode
        FROM sales_history AS sh JOIN sales_imports AS si ON si.id = sh.import_id
        WHERE sh.shop_id = ? AND sh.source = ? AND (
          (? IS NOT NULL AND sh.external_tx_id = ?) OR
          (? IS NULL AND sh.external_tx_id IS NULL AND sh.sale_date = ? AND sh.product_id = ?)
        )
      `);
      const getStock = db.prepare('SELECT current_stock FROM products WHERE id = ?');
      const updateStock = db.prepare('UPDATE products SET current_stock = ?, updated_at = ? WHERE id = ?');

      for (const row of parsedRows) {
        touchedDates.add(row.date);
        let stockDelta = 0;

        const existing = findExisting.get(shopId, source, row.externalId, row.externalId, row.externalId, row.date, row.productId) as
          { id: number; quantity: number; amount_paise: number | null; sale_date: string; product_id: number; import_mode: string } | undefined;
        if (existing) {
          if (existing.sale_date !== row.date || existing.product_id !== row.productId) {
            throw new Error(`Row ${row.lineNum}: this external ID already belongs to another date or product.`);
          }
          if (existing.quantity === row.baseQty && existing.amount_paise === row.amountPaise) {
            skipped++;
            continue;
          }
          if (existing.import_mode !== importMode) {
            throw new Error(`Row ${row.lineNum}: apply corrections using the same import mode as the original row.`);
          }
          db.prepare('UPDATE sales_history SET quantity = ?, amount_paise = ?, import_id = ? WHERE id = ?')
            .run(row.baseQty, row.amountPaise, id, existing.id);
          updated++;
          stockDelta = row.baseQty - existing.quantity;
        } else {
          db.prepare(`
            INSERT INTO sales_history (shop_id, product_id, transaction_id, sale_date, quantity, synthetic, source, external_tx_id, amount_paise, import_id)
            VALUES (?, ?, NULL, ?, ?, 0, ?, ?, ?, ?)
          `).run(shopId, row.productId, row.date, row.baseQty, source, row.externalId, row.amountPaise, id);
          inserted++;
          stockDelta = row.baseQty;
        }

        // Only deduct from stock when explicitly authorized AND date is strictly after inventory baseline date
        if (importMode === 'inventory_affecting' && stockDelta !== 0) {
          if (row.date > row.productBaseline) {
            const cur = (getStock.get(row.productId) as { current_stock: number }).current_stock;
            const next = cur - stockDelta;
            if (next < 0) {
              throw new Error(
                `Row ${row.lineNum}: deducting ${row.productName} would cause negative stock (current ${cur}, deduction ${stockDelta}).`
              );
            }
            updateStock.run(next, now, row.productId);
            deductedAny = true;
          } else {
            warnings.push(
              `Row ${row.lineNum} (${row.date}): kept as analytics-only because date is on or before baseline (${row.productBaseline}).`
            );
          }
        }
      }

      const covStatus = opts.markDaysComplete ? 'COMPLETE' : 'PARTIAL';
      const covStmt = db.prepare(
        `INSERT INTO data_coverage (shop_id, date, status, basis, closed_at, notes)
         VALUES (?, ?, ?, 'VERIFIED_IMPORT', ?, ?)
         ON CONFLICT(shop_id, date) DO UPDATE SET
           status = CASE WHEN data_coverage.status = 'COMPLETE' OR excluded.status = 'COMPLETE' THEN 'COMPLETE' ELSE 'PARTIAL' END,
           basis = 'VERIFIED_IMPORT',
           closed_at = COALESCE(excluded.closed_at, data_coverage.closed_at),
           notes = excluded.notes`
      );
      for (const d of touchedDates) {
        covStmt.run(shopId, d, covStatus, opts.markDaysComplete ? now : null, `CSV import #${id} (${source})`);
      }

      db.prepare(
        `UPDATE sales_imports SET records_inserted = ?, records_updated = ?, records_skipped = ?, deducted_from_stock = ? WHERE id = ?`
      ).run(inserted, updated, skipped, deductedAny ? 1 : 0, id);

      return id;
    })();

    for (const d of touchedDates) {
      refreshDailySummary(db, opts.mode, shopId, d);
    }

    return {
      ok: true,
      mode: opts.mode,
      import_id: importId,
      import_mode: importMode,
      records_total: parsedRows.length,
      records_inserted: inserted,
      records_updated: updated,
      records_skipped: skipped,
      deducted_from_stock: deductedAny,
      warnings,
    };
  });
}
