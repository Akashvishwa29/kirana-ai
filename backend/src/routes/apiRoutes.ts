import { deliverAssistantReport } from '../telegram/assistantDelivery.js';
import { readSalesDay, readStockEntries, stockServiceRequest } from '../supabase/shopHistory.js';
import { commitActiveStock } from '../supabase/liveStock.js';
import { telegramConfigured } from '../telegram/telegramBot.js';
import { Router, Request, Response, NextFunction } from 'express';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { z } from 'zod';
import { AppMode, config, SupportedLang, timeToCron } from '../config/env.js';
import { dbManager } from '../database/db.js';
import { seedDemoDatabase } from '../database/seed.js';
import {
  BaseUnit,
  convertToBaseUnits,
  formatBaseQuantity,
  getLocalizedProductName,
  normalizeTextKey,
  ProductRecord,
} from '../normalization/normalizer.js';
import { SelectedTransactionMode } from '../normalization/localParser.js';
import { handleIncomingCommand } from '../channels/commandHandler.js';
import {
  applyPhysicalStockCount,
  closeSalesDay,
  CommitSubmissionSchema,
  reverseTransaction,
  setupOpeningStock,
  TransactionError,
} from '../services/transactionEngine.js';
import {
  computeWorkingCapitalInsights,
  ForecastScenario,
  generateAllForecasts,
  getShopSettingsMap,
  runForecastBacktest,
} from '../forecasting/forecastEngine.js';
import { buildReorderReport, generateDailyReport } from '../services/reportService.js';
import { importSalesCsv, refreshDailySummary } from '../services/salesIntegration.js';
import {
  computeBudgetRecommendation,
  quickBusinessAnswer,
  handleReadOnlyAssistantQuestion,
  QuickAnswerType,
} from '../ai/readOnlyAssistant.js';
import { createDatabaseBackup, listDatabaseBackups, restoreDatabaseBackup } from '../services/backupService.js';
import { getCompletedDaysBefore, getLogicalDate, isValidIsoDate } from '../services/clock.js';
import { isGeminiConfigured, listAvailableGeminiModels } from '../ai/geminiService.js';
import {
  computeSha256,
  detectAudioMimeFromMagic,
  detectImageMimeFromMagic,
  safeDeleteTempFile,
  uploadMedia,
} from '../middleware/upload.js';
import { rescheduleDailyReport } from '../scheduler/dailyScheduler.js';

export const apiRouter = Router();

function asyncHandler(fn: (req: Request, res: Response, next: NextFunction) => Promise<void> | void) {
  return (req: Request, res: Response, next: NextFunction) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

// Attach active mode header to all API responses
apiRouter.use((_req, res, next) => {
  res.setHeader('X-Kirana-Mode', dbManager.getMode());
  next();
});

apiRouter.get('/health', (_req, res) => {
  const mode = dbManager.getMode();
  const db = dbManager.getDb(mode);
  const logicalDate = getLogicalDate(db, mode, 1);
  res.json({
    ok: true,
    service: 'kirana-ai-backend',
    mode,
    logical_date: logicalDate,
    timezone: config.timezone,
    gemini_configured: isGeminiConfigured(),
    stock_source: config.useSupabase ? 'supabase' : 'sqlite',
    telegram_configured: telegramConfigured(),
    timestamp: new Date().toISOString(),
  });
});

apiRouter.get(
  '/ai/models',
  asyncHandler(async (_req, res) => {
    const mode = dbManager.getMode();
    const info = await listAvailableGeminiModels();
    res.json({
      ok: true,
      mode,
      configured: info.configured,
      active_models: {
        text: config.geminiModel,
        audio: config.geminiAudioModel,
        vision: config.geminiVisionModel,
      },
      available_models: info.models,
      error: info.error ?? null,
    });
  })
);

apiRouter.get('/samples', (_req, res) => {
  const mode = dbManager.getMode();
  res.json({
    ok: true,
    mode,
    notice: 'Clearly labeled sample transcripts & extraction fixtures for testing and offline fallback.',
    voice_samples: [
      {
        label: 'Hindi Purchase (Multi-item)',
        mode: 'ADD_STOCK',
        transcript: 'आज पांच किलो आटा, दस किलो चावल और तीन किलो अरहर दाल आई है।',
      },
      {
        label: 'Hindi Sale (Fractional)',
        mode: 'RECORD_SALE',
        transcript: 'डेढ़ किलो बेसन बेच दिया।',
      },
      {
        label: 'Hinglish Sale',
        mode: 'RECORD_SALE',
        transcript: 'Atta 5 kilo aur chawal 2 kilo bik gaya.',
      },
      {
        label: 'Hindi Dozen Purchase',
        mode: 'ADD_STOCK',
        transcript: 'दो दर्जन साबुन आए हैं।',
      },
      {
        label: 'Stock Query (Hindi)',
        mode: 'AUTO',
        transcript: 'मेरे पास कितना आटा बचा है?',
      },
    ],
    invoice_fixtures: [
      {
        label: 'Sample Supplier Slip (Mahavir Kirana Distributors)',
        supplier: 'Mahavir Kirana Distributors',
        invoice_number: 'MKD-2026-409',
        document_date: '2026-11-05',
        text: 'आटा 10 किलो, चीनी 5 किलो, सरसों तेल 5 लीटर आया है',
      },
    ],
  });
});

apiRouter.get(
  '/dashboard',
  asyncHandler(async (req, res) => {
    const mode = dbManager.getMode();
    const db = dbManager.getDb(mode);
    const shopId = 1;
    const logicalToday = getLogicalDate(db, mode, shopId);
    const scenario = (req.query.scenario as ForecastScenario) || 'calendar';

    const fc = generateAllForecasts(db, mode, { shopId, scenario, persist: false });
    const fcNormal = generateAllForecasts(db, mode, { shopId, scenario: 'normal', persist: false });
    const fcFestival = generateAllForecasts(db, mode, { shopId, scenario: 'festival', persist: false });

    const criticalCount = fc.forecasts.filter((f) => f.stock_status === 'CRITICAL').length;
    const reorderCount = fc.forecasts.filter((f) => f.stock_status === 'REORDER').length;
    const deadStockCount = fc.forecasts.filter((f) => f.stock_status === 'DEAD_STOCK').length;
    const healthyCount = fc.forecasts.filter((f) => f.stock_status === 'HEALTHY').length;
    const insufficientCount = fc.forecasts.filter((f) => f.stock_status === 'INSUFFICIENT_DATA').length;

    const todayTxCount = (
      db
        .prepare(
          "SELECT COUNT(*) as c FROM transactions WHERE shop_id = ? AND effective_date = ? AND status = 'COMMITTED'"
        )
        .get(shopId, logicalToday) as { c: number }
    ).c;

    // 14-day sales trend (in standard display units per day, separated by unit or aggregated transactions count + kg/L/pcs)
    const days14 = getCompletedDaysBefore(logicalToday, 14);
    const trendDays = [...days14, logicalToday];
    const salesRows = db
      .prepare(
        `SELECT sh.sale_date, p.base_unit, SUM(sh.quantity) as total
         FROM sales_history sh
         JOIN products p ON p.id = sh.product_id
         WHERE sh.shop_id = ? AND sh.sale_date >= ? AND sh.sale_date <= ?
         GROUP BY sh.sale_date, p.base_unit`
      )
      .all(shopId, trendDays[0], logicalToday) as Array<{
      sale_date: string;
      base_unit: BaseUnit;
      total: number;
    }>;

    const trendMap = new Map<string, { date: string; kg: number; liters: number; pcs: number }>();
    for (const d of trendDays) {
      trendMap.set(d, { date: d, kg: 0, liters: 0, pcs: 0 });
    }
    for (const r of salesRows) {
      const entry = trendMap.get(r.sale_date);
      if (!entry) continue;
      if (r.base_unit === 'g') entry.kg = Number((Math.max(0, r.total) / 1000).toFixed(2));
      else if (r.base_unit === 'ml') entry.liters = Number((Math.max(0, r.total) / 1000).toFixed(2));
      else entry.pcs = Math.max(0, r.total);
    }

    const recentTransactions = db
      .prepare(
        `SELECT t.id, t.transaction_type, t.source, t.channel, t.status, t.effective_date, t.created_at, t.original_input, t.supplier, t.invoice_number
         FROM transactions t
         WHERE t.shop_id = ?
         ORDER BY t.id DESC
         LIMIT 8`
      )
      .all(shopId) as Array<Record<string, unknown>>;

    const txItemsStmt = db.prepare(
      `SELECT ti.product_id, p.name, p.hindi_name, p.base_unit, ti.quantity, ti.unit
       FROM transaction_items ti
       JOIN products p ON p.id = ti.product_id
       WHERE ti.transaction_id = ?`
    );

    const hydratedRecent = recentTransactions.map((tx) => {
      const items = txItemsStmt.all(tx.id) as Array<{
        product_id: number;
        name: string;
        hindi_name: string | null;
        base_unit: BaseUnit;
        quantity: number;
        unit: string;
      }>;
      return {
        ...tx,
        items: items.map((it) => ({
          ...it,
          display_quantity: formatBaseQuantity(Math.abs(it.quantity), it.base_unit).display,
        })),
      };
    });

    const todayCoverage = db
      .prepare('SELECT status, basis, closed_at FROM data_coverage WHERE shop_id = ? AND date = ?')
      .get(shopId, logicalToday) as { status: string; basis: string; closed_at: string | null } | undefined;

    const workingCapital = computeWorkingCapitalInsights(fc.forecasts);

    // Festival demand comparison (top 6 products by predicted demand)
    const festivalComparison = fcNormal.forecasts
      .map((norm) => {
        const fest = fcFestival.forecasts.find((f) => f.product_id === norm.product_id)!;
        const scale = norm.base_unit === 'pcs' ? 1 : 1000;
        return {
          product_id: norm.product_id,
          name: norm.name,
          hindi_name: norm.hindi_name,
          unit: norm.base_unit === 'g' ? 'kg' : norm.base_unit === 'ml' ? 'L' : 'pcs',
          normal_demand: Number((norm.predicted_demand / scale).toFixed(2)),
          festival_demand: Number((fest.predicted_demand / scale).toFixed(2)),
        };
      })
      .sort((a, b) => b.festival_demand - a.festival_demand)
      .slice(0, 6);

    const shop = db.prepare('SELECT * FROM shops WHERE id = ?').get(shopId);

    res.json({
      ok: true,
      mode,
      logical_date: logicalToday,
      shop,
      today_coverage: todayCoverage ?? { status: 'UNKNOWN', basis: 'NONE', closed_at: null },
      summary: {
        total_products: fc.forecasts.length,
        critical_count: criticalCount,
        reorder_count: reorderCount,
        dead_stock_count: deadStockCount,
        healthy_count: healthyCount,
        insufficient_data_count: insufficientCount,
        today_transactions: todayTxCount,
      },
      health_distribution: [
        { status: 'CRITICAL', count: criticalCount },
        { status: 'REORDER', count: reorderCount },
        { status: 'HEALTHY', count: healthyCount },
        { status: 'DEAD_STOCK', count: deadStockCount },
        { status: 'INSUFFICIENT_DATA', count: insufficientCount },
      ],
      sales_trend: Array.from(trendMap.values()),
      critical_alerts: fc.forecasts.filter((f) => f.stock_status === 'CRITICAL'),
      recommended_purchases: fc.forecasts.filter(
        (f) => (f.stock_status === 'CRITICAL' || f.stock_status === 'REORDER') && f.recommended_order > 0
      ),
      recent_transactions: hydratedRecent,
      festival_comparison: festivalComparison,
      festival_meta: {
        name: fc.festival_name,
        start: fc.festival_start,
        end: fc.festival_end,
        multiplier: fc.configured_festival_multiplier,
      },
      working_capital: workingCapital,
    });
  })
);

apiRouter.get('/products', (req, res) => {
  const mode = dbManager.getMode();
  const db = dbManager.getDb(mode);
  const shopId = 1;
  const includeArchived = req.query.archived === 'true';
  const search = typeof req.query.search === 'string' ? normalizeTextKey(req.query.search) : '';
  const statusFilter = typeof req.query.status === 'string' ? req.query.status : '';

  const fc = generateAllForecasts(db, mode, { shopId, scenario: 'calendar', persist: false });
  const fcMap = new Map(fc.forecasts.map((f) => [f.product_id, f]));

  const rows = db
    .prepare(
      includeArchived
        ? 'SELECT * FROM products WHERE shop_id = ? ORDER BY name ASC'
        : 'SELECT * FROM products WHERE shop_id = ? AND is_archived = 0 ORDER BY name ASC'
    )
    .all(shopId) as ProductRecord[];

  const aliasRows = db
    .prepare('SELECT id, product_id, alias, is_user_defined FROM product_aliases')
    .all() as Array<{ id: number; product_id: number; alias: string; is_user_defined: number }>;

  const aliasMap = new Map<number, typeof aliasRows>();
  for (const a of aliasRows) {
    const arr = aliasMap.get(a.product_id) ?? [];
    arr.push(a);
    aliasMap.set(a.product_id, arr);
  }

  let items = rows.map((p) => {
    const f = fcMap.get(p.id);
    return {
      ...p,
      display_stock: formatBaseQuantity(p.current_stock, p.base_unit).display,
      display_pack_size: formatBaseQuantity(p.reorder_pack_size, p.base_unit).display,
      aliases: aliasMap.get(p.id) ?? [],
      average_daily_sales: f?.average_daily_sales ?? 0,
      display_avg_daily: f?.display_avg_daily ?? '0',
      days_remaining: f?.days_remaining ?? null,
      stock_status: f?.stock_status ?? (p.is_archived ? 'ARCHIVED' : 'INSUFFICIENT_DATA'),
      recommended_order: f?.recommended_order ?? 0,
      display_recommended_order: f?.display_recommended_order ?? '0',
    };
  });

  if (search) {
    items = items.filter((it) => {
      const inName = normalizeTextKey(it.name).includes(search);
      const inHi = it.hindi_name ? normalizeTextKey(it.hindi_name).includes(search) : false;
      const inMr = it.name_mr ? normalizeTextKey(it.name_mr).includes(search) : false;
      const inGu = it.name_gu ? normalizeTextKey(it.name_gu).includes(search) : false;
      const inCat = normalizeTextKey(it.category).includes(search);
      const inAlias = it.aliases.some((a) => normalizeTextKey(a.alias).includes(search));
      return inName || inHi || inMr || inGu || inCat || inAlias;
    });
  }

  if (statusFilter && statusFilter !== 'ALL') {
    items = items.filter((it) => it.stock_status === statusFilter);
  }

  res.json({ ok: true, mode, products: items });
});

const UnitConversionsSchema = z.record(
  z.string().min(1).max(24).transform(normalizeTextKey), z.number().int().positive().max(1_000_000_000)
).refine((units) => Object.keys(units).length <= 20 && Object.keys(units).every(Boolean), 'Invalid product unit conversions');

const CreateProductSchema = z.object({
  name: z.string().trim().min(1).max(120),
  hindi_name: z.string().max(120).nullable().optional(),
  name_mr: z.string().max(120).nullable().optional(),
  name_gu: z.string().max(120).nullable().optional(),
  category: z.string().min(1).max(60).default('General'),
  base_unit: z.enum(['g', 'ml', 'pcs']),
  initial_stock_qty: z.number().nonnegative().default(0),
  initial_stock_unit: z.string().optional(),
  reorder_pack_qty: z.number().positive().default(1),
  reorder_pack_unit: z.string().optional(),
  supplier_lead_days: z.number().int().min(0).max(60).default(3),
  purchase_price: z.number().nonnegative().nullable().optional(),
  selling_price: z.number().nonnegative().nullable().optional(),
  aliases: z.array(z.string().trim().min(1).max(120)).max(30).optional(),
  unit_conversions: UnitConversionsSchema.optional(),
});

apiRouter.post('/products', (req, res) => {
  const mode = dbManager.getMode();
  const db = dbManager.getDb(mode);
  const parsed = CreateProductSchema.parse(req.body);

  const stockUnit = parsed.initial_stock_unit || parsed.base_unit;
  let baseStock = 0;
  if (parsed.initial_stock_qty > 0) {
    const conv = convertToBaseUnits(parsed.initial_stock_qty, stockUnit, parsed.base_unit, JSON.stringify(parsed.unit_conversions ?? {}));
    if (!conv.ok) {
      res.status(400).json({ ok: false, mode, error: conv.error });
      return;
    }
    baseStock = conv.baseQty;
  }

  const packUnit = parsed.reorder_pack_unit || parsed.base_unit;
  const packConv = convertToBaseUnits(parsed.reorder_pack_qty, packUnit, parsed.base_unit, JSON.stringify(parsed.unit_conversions ?? {}));
  if (!packConv.ok) {
    res.status(400).json({ ok: false, mode, error: packConv.error });
    return;
  }

  const now = new Date().toISOString();
  const pPaise = parsed.purchase_price !== undefined && parsed.purchase_price !== null ? Math.round(parsed.purchase_price * 100) : null;
  const sPaise = parsed.selling_price !== undefined && parsed.selling_price !== null ? Math.round(parsed.selling_price * 100) : null;
  const productId = db.transaction(() => {
    const info = db
      .prepare(
        `INSERT INTO products
         (shop_id, name, hindi_name, name_mr, name_gu, category, base_unit, current_stock, opening_stock, reorder_pack_size, supplier_lead_days, purchase_price, selling_price, purchase_price_paise, selling_price_paise, is_archived, created_at, updated_at)
         VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`
      )
      .run(
        parsed.name.trim(),
        parsed.hindi_name?.trim() || null,
        parsed.name_mr?.trim() || null,
        parsed.name_gu?.trim() || null,
        parsed.category.trim(),
        parsed.base_unit,
        baseStock,
        baseStock,
        packConv.baseQty,
        parsed.supplier_lead_days,
        parsed.purchase_price ?? null,
        parsed.selling_price ?? null,
        pPaise,
        sPaise,
        now,
        now
      );

    const productId = Number(info.lastInsertRowid);
    if (parsed.unit_conversions) db.prepare('UPDATE products SET unit_conversions_json = ? WHERE id = ?').run(JSON.stringify(parsed.unit_conversions), productId);
    const insertAlias = db.prepare(
      'INSERT OR IGNORE INTO product_aliases (product_id, alias, normalized_alias, is_user_defined) VALUES (?, ?, ?, 1)'
    );
    for (const label of [parsed.hindi_name, parsed.name_mr, parsed.name_gu]) {
      if (label && label.trim()) {
        insertAlias.run(productId, label.trim(), normalizeTextKey(label));
      }
    }
    if (parsed.aliases) {
      for (const a of parsed.aliases) {
        insertAlias.run(productId, a.trim(), normalizeTextKey(a));
      }
    }
    return productId;
  })();

  const created = db.prepare('SELECT * FROM products WHERE id = ?').get(productId);
  res.status(201).json({ ok: true, mode, product: created });
});

const UpdateProductSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  hindi_name: z.string().max(120).nullable().optional(),
  name_mr: z.string().max(120).nullable().optional(),
  name_gu: z.string().max(120).nullable().optional(),
  category: z.string().min(1).max(60).optional(),
  reorder_pack_qty: z.number().positive().optional(),
  reorder_pack_unit: z.string().optional(),
  supplier_lead_days: z.number().int().min(0).max(60).optional(),
  purchase_price: z.number().nonnegative().nullable().optional(),
  selling_price: z.number().nonnegative().nullable().optional(),
  is_archived: z.boolean().optional(),
  unit_conversions: UnitConversionsSchema.optional(),
});

apiRouter.patch('/products/:id', (req, res) => {
  const mode = dbManager.getMode();
  const db = dbManager.getDb(mode);
  const id = Number(req.params.id);
  const existing = db.prepare('SELECT * FROM products WHERE id = ? AND shop_id = 1').get(id) as
    | ProductRecord
    | undefined;

  if (!existing) {
    res.status(404).json({ ok: false, mode, error: 'Product not found' });
    return;
  }

  const parsed = UpdateProductSchema.parse(req.body);
  const unitConversions = parsed.unit_conversions ? JSON.stringify(parsed.unit_conversions) : existing.unit_conversions_json ?? '{}';
  let reorderPackSize = existing.reorder_pack_size;
  if (parsed.reorder_pack_qty !== undefined) {
    const conv = convertToBaseUnits(
      parsed.reorder_pack_qty,
      parsed.reorder_pack_unit || existing.base_unit,
      existing.base_unit,
      unitConversions
    );
    if (!conv.ok) {
      res.status(400).json({ ok: false, mode, error: conv.error });
      return;
    }
    reorderPackSize = conv.baseQty;
  }

  const now = new Date().toISOString();
  db.prepare(
    `UPDATE products SET
       name = ?,
       hindi_name = ?,
       name_mr = ?,
       name_gu = ?,
       category = ?,
       reorder_pack_size = ?,
       supplier_lead_days = ?,
       purchase_price = ?,
       selling_price = ?,
       unit_conversions_json = ?,
       is_archived = ?,
       updated_at = ?
     WHERE id = ?`
  ).run(
    parsed.name?.trim() ?? existing.name,
    parsed.hindi_name !== undefined ? parsed.hindi_name?.trim() || null : existing.hindi_name,
    parsed.name_mr === undefined ? existing.name_mr : parsed.name_mr?.trim() || null,
    parsed.name_gu === undefined ? existing.name_gu : parsed.name_gu?.trim() || null,
    parsed.category?.trim() ?? existing.category,
    reorderPackSize,
    parsed.supplier_lead_days ?? existing.supplier_lead_days,
    parsed.purchase_price !== undefined ? parsed.purchase_price : existing.purchase_price,
    parsed.selling_price !== undefined ? parsed.selling_price : existing.selling_price,
    unitConversions,
    parsed.is_archived !== undefined ? (parsed.is_archived ? 1 : 0) : existing.is_archived,
    now,
    id
  );

  const updated = db.prepare('SELECT * FROM products WHERE id = ?').get(id);
  res.json({ ok: true, mode, product: updated });
});

apiRouter.post('/products/:id/aliases', (req, res) => {
  const mode = dbManager.getMode();
  const db = dbManager.getDb(mode);
  const id = Number(req.params.id);
  const { alias } = z.object({ alias: z.string().min(1).max(100) }).parse(req.body);

  const existing = db.prepare('SELECT id FROM products WHERE id = ? AND shop_id = 1').get(id);
  if (!existing) {
    res.status(404).json({ ok: false, mode, error: 'Product not found' });
    return;
  }

  const clean = alias.trim();
  db.prepare(
    'INSERT OR IGNORE INTO product_aliases (product_id, alias, normalized_alias, is_user_defined) VALUES (?, ?, ?, 1)'
  ).run(id, clean, normalizeTextKey(clean));

  const aliases = db.prepare('SELECT * FROM product_aliases WHERE product_id = ?').all(id);
  res.status(201).json({ ok: true, mode, aliases });
});

const TextExtractSchema = z.object({
  text: z.string().min(1).max(2000),
  selected_mode: z.enum(['ADD_STOCK', 'RECORD_SALE', 'AUTO']).default('AUTO'),
  prefer_local: z.boolean().optional().default(false),
});

apiRouter.post(
  '/command/text',
  asyncHandler(async (req, res) => {
    const mode = dbManager.getMode();
    const parsed = TextExtractSchema.parse(req.body);
    const result = await handleIncomingCommand({
      channel: 'website',
      senderId: 'web-shopkeeper',
      messageId: `web_txt_${crypto.randomUUID()}`,
      mode,
      selectedMode: parsed.selected_mode as SelectedTransactionMode,
      payload: {
        kind: 'text',
        text: parsed.text,
        preferLocal: parsed.prefer_local,
      },
    });
    res.json(result);
  })
);

apiRouter.post(
  '/ai/extract/text',
  asyncHandler(async (req, res) => {
    const mode = dbManager.getMode();
    const parsed = TextExtractSchema.parse(req.body);
    const result = await handleIncomingCommand({
      channel: 'website',
      senderId: 'web-shopkeeper',
      messageId: `web_ai_txt_${crypto.randomUUID()}`,
      mode,
      selectedMode: parsed.selected_mode as SelectedTransactionMode,
      payload: {
        kind: 'text',
        text: parsed.text,
        preferLocal: parsed.prefer_local,
      },
    });
    res.json(result);
  })
);

apiRouter.post(
  '/ai/extract/voice',
  uploadMedia.single('audio'),
  asyncHandler(async (req, res) => {
    const file = req.file;
    try {
      const mode = dbManager.getMode();
      if (!file) {
        res.status(400).json({ ok: false, mode, error: 'Audio file is required.' });
        return;
      }
      const buf = fs.readFileSync(file.path);
      const mimeType = detectAudioMimeFromMagic(buf);
      if (!mimeType) {
        res.status(400).json({ ok: false, mode, error: 'Unsupported audio file format.' });
        return;
      }
      const selectedMode = (['ADD_STOCK', 'RECORD_SALE', 'AUTO'].includes(req.body?.selected_mode)
        ? req.body.selected_mode
        : 'AUTO') as SelectedTransactionMode;

      const result = await handleIncomingCommand({
        channel: 'website',
        senderId: 'web-shopkeeper',
        messageId: `web_voice_${crypto.randomUUID()}`,
        mode,
        selectedMode,
        payload: {
          kind: 'voice',
          mediaBuffer: buf,
          mimeType,
        },
      });
      res.json(result);
    } finally {
      safeDeleteTempFile(file?.path);
    }
  })
);

apiRouter.post(
  '/ai/extract/image',
  uploadMedia.single('image'),
  asyncHandler(async (req, res) => {
    const file = req.file;
    try {
      const mode = dbManager.getMode();
      if (!file) {
        res.status(400).json({ ok: false, mode, error: 'Bill image file is required.' });
        return;
      }
      const buf = fs.readFileSync(file.path);
      const mimeType = detectImageMimeFromMagic(buf);
      if (!mimeType) {
        res.status(400).json({
          ok: false,
          mode,
          error: 'Unsupported image format. Only JPEG, PNG, and WEBP images are accepted.',
        });
        return;
      }
      const documentHash = computeSha256(buf);
      const selectedMode = (['ADD_STOCK', 'RECORD_SALE', 'AUTO'].includes(req.body?.selected_mode)
        ? req.body.selected_mode
        : 'ADD_STOCK') as SelectedTransactionMode;

      const result = await handleIncomingCommand({
        channel: 'website',
        senderId: 'web-shopkeeper',
        messageId: `web_img_${crypto.randomUUID()}`,
        mode,
        selectedMode,
        payload: {
          kind: 'photo',
          mediaBuffer: buf,
          mimeType,
          documentHash,
        },
      });
      res.json(result);
    } finally {
      safeDeleteTempFile(file?.path);
    }
  })
);

apiRouter.post('/transactions/commit', async (req, res, next) => {
  const mode = dbManager.getMode();
  try {
    const parsed = CommitSubmissionSchema.safeParse(req.body);
    if (!parsed.success) {
      const details = parsed.error.issues.map(({ path, message }) => ({
        index: path[0] === 'items' && typeof path[1] === 'number' ? path[1] : undefined,
        field: (path[0] === 'items' ? path.slice(2) : path).join('.'),
        message,
      }));
      res.status(400).json({ ok: false, mode, error: details[0]?.message || 'Review the bill fields.', details });
      return;
    }
    const body = parsed.data;
    if (body.channel !== 'website' || (body.source === 'photo' && !body.preview_token)) {
      throw new TransactionError(400, 'WEB_PREVIEW_REQUIRED', 'Review this bill in the app before confirming it.');
    }
    const result = await commitActiveStock(body, mode);
    res.status(201).json(result);
  } catch (err) {
    if (err instanceof TransactionError) {
      res.status(err.status).json({
        ok: false,
        mode,
        code: err.code,
        error: err.message,
        details: err.details ?? null,
      });
      return;
    }
    next(err);
  }
});

apiRouter.post('/transactions/:id/reverse', (req, res) => {
  const mode = dbManager.getMode();
  const id = Number(req.params.id);
  const reason = typeof req.body?.reason === 'string' && req.body.reason.trim()
    ? req.body.reason.trim()
    : 'User requested undo';
  try {
    const result = reverseTransaction(id, reason, mode);
    res.status(201).json(result);
  } catch (err) {
    if (err instanceof TransactionError) {
      res.status(err.status).json({ ok: false, mode, code: err.code, error: err.message });
      return;
    }
    throw err;
  }
});

apiRouter.get('/transactions', (req, res) => {
  const mode = dbManager.getMode();
  const db = dbManager.getDb(mode);
  const typeFilter = typeof req.query.type === 'string' ? req.query.type : '';
  const productIdFilter = req.query.product_id ? Number(req.query.product_id) : null;
  const search = typeof req.query.search === 'string' ? normalizeTextKey(req.query.search) : '';

  const txs = db
    .prepare(
      `SELECT * FROM transactions
       WHERE shop_id = 1
       ${typeFilter && typeFilter !== 'ALL' ? 'AND transaction_type = ?' : ''}
       ORDER BY id DESC
       LIMIT 200`
    )
    .all(...(typeFilter && typeFilter !== 'ALL' ? [typeFilter] : [])) as Array<{
      id: number;
      original_input: string | null;
      supplier: string | null;
      [key: string]: unknown;
    }>;

  const itemStmt = db.prepare(
    `SELECT ti.*, p.name as product_name, p.hindi_name, p.base_unit
     FROM transaction_items ti
     JOIN products p ON p.id = ti.product_id
     WHERE ti.transaction_id = ?`
  );

  let hydrated = txs.map((tx) => {
    const items = itemStmt.all(tx.id) as Array<{
      id: number;
      product_id: number;
      product_name: string;
      hindi_name: string | null;
      base_unit: BaseUnit;
      quantity: number;
      unit: string;
      previous_stock: number;
      updated_stock: number;
      rate: number | null;
      amount: number | null;
    }>;

    return {
      ...tx,
      items: items.map((it) => ({
        ...it,
        display_quantity: formatBaseQuantity(Math.abs(it.quantity), it.base_unit).display,
        display_previous_stock: formatBaseQuantity(it.previous_stock, it.base_unit).display,
        display_updated_stock: formatBaseQuantity(it.updated_stock, it.base_unit).display,
      })),
    };
  });

  if (productIdFilter) {
    hydrated = hydrated.filter((tx) => tx.items.some((it) => it.product_id === productIdFilter));
  }
  if (search) {
    hydrated = hydrated.filter((tx) => {
      const origMatch = typeof tx.original_input === 'string' && normalizeTextKey(tx.original_input).includes(search);
      const supMatch = typeof tx.supplier === 'string' && normalizeTextKey(tx.supplier).includes(search);
      const itemMatch = tx.items.some(
        (it) =>
          normalizeTextKey(it.product_name).includes(search) ||
          (it.hindi_name ? normalizeTextKey(it.hindi_name).includes(search) : false)
      );
      return origMatch || supMatch || itemMatch;
    });
  }

  res.json({ ok: true, mode, transactions: hydrated });
});

apiRouter.post('/sales/close-day', asyncHandler(async (req, res) => {
  const mode = dbManager.getMode();
  const parsed = z
    .object({
      date: z.string().optional(),
      notes: z.string().max(300).optional(),
    })
    .parse(req.body || {});

  if (parsed.date && !isValidIsoDate(parsed.date)) {
    res.status(400).json({ ok: false, mode, error: 'Invalid date format (expected YYYY-MM-DD)' });
    return;
  }
  const today = getLogicalDate(dbManager.getDb(mode), mode);
  const date = parsed.date ?? today;
  if (date > today) {
    res.status(400).json({ error: 'Select a business date up to today.' });
    return;
  }
  if (config.useSupabase) await stockServiceRequest('kirana_sales_day_closures', new URLSearchParams({ on_conflict: 'business_date' }), {
    method: 'POST', headers: { Prefer: 'resolution=ignore-duplicates' }, body: JSON.stringify({ business_date: date }),
  });
  const result = closeSalesDay(1, date, parsed.notes, mode);
  dbManager.invalidateLiveReadSnapshot();
  res.json(result);
}));

apiRouter.post('/forecast/generate', (req, res) => {
  const mode = dbManager.getMode();
  const db = dbManager.getDb(mode);
  const parsed = z
    .object({
      scenario: z.enum(['normal', 'festival', 'calendar']).default('calendar'),
      multiplier: z.number().positive().max(10).optional(),
      persist: z.boolean().default(true),
    })
    .parse(req.body || {});

  const result = generateAllForecasts(db, mode, {
    shopId: 1,
    scenario: parsed.scenario,
    overrideMultiplier: parsed.multiplier,
    persist: parsed.persist,
  });
  const workingCapital = computeWorkingCapitalInsights(result.forecasts);

  res.json({
    ok: true,
    ...result,
    working_capital: workingCapital,
  });
});

apiRouter.get('/forecast/history', (_req, res) => {
  const mode = dbManager.getMode();
  const db = dbManager.getDb(mode);
  const rows = db
    .prepare(
      `SELECT fh.*, p.name, p.hindi_name, p.base_unit
       FROM forecast_history fh
       JOIN products p ON p.id = fh.product_id
       WHERE fh.shop_id = 1
       ORDER BY fh.id DESC
       LIMIT 100`
    )
    .all();
  res.json({ ok: true, mode, history: rows });
});

apiRouter.get('/forecast/evaluation', (req, res) => {
  const mode = dbManager.getMode();
  const db = dbManager.getDb(mode);
  const persist = req.query.persist === 'true';
  const evaluation = runForecastBacktest(db, mode, 1, persist);
  res.json({ ok: true, evaluation });
});

apiRouter.get('/reports/reorder', (req, res) => {
  const mode = dbManager.getMode();
  const db = dbManager.getDb(mode);
  const scenario = (req.query.scenario as ForecastScenario) || 'calendar';
  const report = buildReorderReport(db, mode, 1, scenario);
  res.json({ ok: true, ...report });
});

apiRouter.get(
  '/reports/daily',
  asyncHandler(async (req, res) => {
    const mode = dbManager.getMode();
    const db = dbManager.getDb(mode);
    const generate = req.query.generate === 'true';
    const langParam = typeof req.query.lang === 'string' && ['en', 'hi', 'mr', 'gu'].includes(req.query.lang)
      ? (req.query.lang as SupportedLang)
      : undefined;
    let generated = null;
    if (generate) {
      generated = await generateDailyReport(db, mode, { shopId: 1, reportType: 'MANUAL', lang: langParam });
    }
    const logs = db
      .prepare('SELECT * FROM report_logs WHERE shop_id = 1 ORDER BY id DESC LIMIT 20')
      .all();
    res.json({ ok: true, mode, latest_generated: generated, logs });
  })
);

// --- V7 Sales Integration, Physical Count, Opening Stock & Strictly Read-Only AI Endpoints ---

apiRouter.get('/sales/today', (req, res) => {
  const mode = dbManager.getMode();
  const db = dbManager.getDb(mode);
  const lang = typeof req.query.lang === 'string' && ['en', 'hi', 'mr', 'gu'].includes(req.query.lang)
    ? req.query.lang
    : 'en';
  const date = req.query.date;
  if (date !== undefined && (typeof date !== 'string' || !isValidIsoDate(date) || date > getLogicalDate(db, mode))) {
    res.status(400).json({ ok: false, mode, error: 'Select a valid business date up to today.' });
    return;
  }
  const summary = refreshDailySummary(db, mode, 1, date as string | undefined, lang, true);
  res.json({ ok: true, ...summary });
});

apiRouter.get('/shop-history', asyncHandler(async (req, res) => {
  const mode = dbManager.getMode();
  const input = z.object({ date: z.string().refine(isValidIsoDate), kind: z.enum(['sales', 'stock']) }).parse(req.query);
  if (input.date > getLogicalDate(dbManager.getDb(mode), mode)) {
    res.status(400).json({ error: 'Select a business date up to today.' });
    return;
  }
  if (input.kind === 'sales') {
    res.json(readSalesDay(input.date));
    return;
  }
  const items = await readStockEntries(input.date, input.date);
  const priced = items.filter((item) => item.net_line_total !== null);
  res.json({ status: items.length ? 'RECORDED' : 'MISSING', items,
    total: priced.length ? priced.reduce((sum, item) => sum + Math.round(Number(item.net_line_total) * 100), 0) / 100 : null });
}));

apiRouter.get('/sales/imports', (_req, res) => {
  const mode = dbManager.getMode();
  const db = dbManager.getDb(mode);
  const imports = db.prepare('SELECT * FROM sales_imports WHERE shop_id = 1 ORDER BY id DESC LIMIT 30').all();
  res.json({ ok: true, mode, imports });
});

apiRouter.post('/sales/import-csv', (req, res) => {
  const mode = dbManager.getMode();
  const parsed = z
    .object({
      csv_text: z.string().min(1).max(1_500_000),
      filename: z.string().max(240).optional(),
      source: z.string().trim().min(1).max(60).optional(),
      import_mode: z.enum(['analytics_only', 'inventory_affecting']).default('analytics_only'),
      authorize_inventory_sync: z.boolean().optional().default(false),
      confirm_not_already_deducted: z.boolean().optional().default(false),
      mark_days_complete: z.boolean().optional().default(false),
    })
    .parse(req.body);

  const result = importSalesCsv({
    mode,
    shopId: 1,
    csvText: parsed.csv_text,
    filename: parsed.filename,
    source: parsed.source,
    importMode: parsed.import_mode,
    authorizeInventorySync: parsed.authorize_inventory_sync,
    confirmNotAlreadyDeducted: parsed.confirm_not_already_deducted,
    markDaysComplete: parsed.mark_days_complete,
  });
  res.status(201).json(result);
});

apiRouter.post('/inventory/physical-count', (req, res) => {
  const mode = dbManager.getMode();
  const parsed = z
    .object({
      product_id: z.number().int().positive(),
      counted_qty: z.number().nonnegative(),
      unit: z.string().min(1),
      notes: z.string().max(300).optional(),
      idempotency_key: z.string().min(4),
    })
    .parse(req.body);

  try {
    const out = applyPhysicalStockCount({
      mode,
      shopId: 1,
      productId: parsed.product_id,
      countedQty: parsed.counted_qty,
      unit: parsed.unit,
      notes: parsed.notes,
      idempotencyKey: parsed.idempotency_key,
    });
    res.status(201).json(out);
  } catch (err) {
    if (err instanceof TransactionError) {
      res.status(err.status).json({ ok: false, mode, code: err.code, error: err.message });
      return;
    }
    throw err;
  }
});

apiRouter.post('/inventory/opening-stock', (req, res) => {
  const mode = dbManager.getMode();
  const parsed = z
    .object({
      baseline_date: z.string(),
      confirm: z.literal(true),
      entries: z.array(
        z.object({
          product_id: z.number().int().positive(),
          qty: z.number().nonnegative(),
          unit: z.string().min(1),
        })
      ).min(1),
    })
    .parse(req.body);

  try {
    const out = setupOpeningStock({
      mode,
      shopId: 1,
      baselineDate: parsed.baseline_date,
      entries: parsed.entries,
    });
    res.json(out);
  } catch (err) {
    if (err instanceof TransactionError) {
      res.status(err.status).json({ ok: false, mode, code: err.code, error: err.message });
      return;
    }
    throw err;
  }
});

// Strictly Read-Only AI Voice & Text Assistant (uses read-only SQLite handle)
apiRouter.post(
  '/assistant/ask',
  uploadMedia.single('audio'),
  asyncHandler(async (req, res) => {
    const mode = dbManager.getMode();
    const file = req.file;
    try {
      const langParam = (req.body?.lang || 'en') as SupportedLang;
      const lang: SupportedLang = ['en', 'hi', 'mr', 'gu'].includes(langParam) ? langParam : 'en';

      const sessionHeader = req.get('X-Kirana-Assistant-Session');
      const session = sessionHeader && /^[a-f0-9]{36}$/i.test(sessionHeader) ? `web:${sessionHeader}` : undefined;

      const respond = async (answer: Awaited<ReturnType<typeof handleReadOnlyAssistantQuestion>>) => {
        if (answer.deliver) answer.answer_text = await deliverAssistantReport(
          req.get('X-Kirana-Assistant-Request') ?? '', answer.answer_text, answer.language,
        );
        const { deliver: _deliver, ...body } = answer;
        res.json(body);
      };

      if (file) {
        const buf = fs.readFileSync(file.path);
        const mimeType = detectAudioMimeFromMagic(buf);
        if (!mimeType) {
          res.status(400).json({ ok: false, mode, error: 'Unsupported audio file format.' });
          return;
        }
        const ans = await handleReadOnlyAssistantQuestion({
          mode,
          lang,
          session,
          audioBuffer: buf,
          mimeType,
        });
        await respond(ans);
        return;
      }

      const text = typeof req.body?.text === 'string' ? req.body.text : '';
      const ans = await handleReadOnlyAssistantQuestion({ mode, lang, text, session });
      await respond(ans);
    } finally {
      safeDeleteTempFile(file?.path);
    }
  })
);

// Predefined Quick Answers WITHOUT Gemini API calls
apiRouter.post('/assistant/quick-answer', (req, res) => {
  const mode = dbManager.getMode();
  const parsed = z
    .object({
      type: z.enum(['TODAY_SALES', 'BEST_SELLERS', 'WHAT_TO_BUY', 'LOW_STOCK', 'WEEKLY_SALES']),
      lang: z.enum(['en', 'hi', 'mr', 'gu']).default('en'),
    })
    .parse(req.body || {});

  const sessionHeader = req.get('X-Kirana-Assistant-Session');
  const session = sessionHeader && /^[a-f0-9]{36}$/i.test(sessionHeader) ? `web:${sessionHeader}` : undefined;
  const out = quickBusinessAnswer(mode, parsed.type as QuickAnswerType, parsed.lang, session);
  res.json({
    ok: true,
    mode,
    language: parsed.lang,
    intent: parsed.type,
    parser_mode: 'QUICK_DETERMINISTIC',
    answer_text: out.answerText,
    data: out.data,
  });
});

apiRouter.post('/assistant/budget', (req, res) => {
  const mode = dbManager.getMode();
  const parsed = z
    .object({
      budget_inr: z.number().positive().max(10000000),
      lang: z.enum(['en', 'hi', 'mr', 'gu']).default('en'),
    })
    .parse(req.body);
  const plan = computeBudgetRecommendation(mode, parsed.budget_inr, parsed.lang);
  res.json({ ok: true, mode, plan });
});

apiRouter.get('/settings', (_req, res) => {
  const mode = dbManager.getMode();
  const db = dbManager.getDb(mode);
  const shop = db.prepare('SELECT * FROM shops WHERE id = 1').get();
  const settingsMap = getShopSettingsMap(db, 1);
  const logicalDate = getLogicalDate(db, mode, 1);

  res.json({
    ok: true,
    mode,
    logical_date: logicalDate,
    shop,
    settings: settingsMap,
    ai_status: {
      gemini_configured: isGeminiConfigured(),
      model: config.geminiModel,
      audio_model: config.geminiAudioModel,
      vision_model: config.geminiVisionModel,
    },
    telegram_status: { configured: telegramConfigured() },
    scheduler: {
      enabled: config.enableScheduler,
      cron: settingsMap.daily_report_cron || config.dailyReportCron,
    },
  });
});

apiRouter.patch('/settings', (req, res) => {
  const mode = dbManager.getMode();
  const db = dbManager.getDb(mode);
  const parsed = z
    .object({
      shop_name: z.string().trim().min(1).max(120).optional(),
      owner_name: z.string().trim().min(1).max(120).optional(),
      preferred_language: z.enum(['en', 'hi', 'mr', 'gu']).optional(),
      simulated_date: z.string().optional(),
      safety_stock_days: z.number().int().min(0).max(30).optional(),
      festival_name: z.string().max(60).optional(),
      festival_start: z.string().optional(),
      festival_end: z.string().optional(),
      festival_multiplier: z.number().positive().max(10).optional(),
      default_transaction_mode: z.enum(['ADD_STOCK', 'RECORD_SALE', 'AUTO']).optional(),
      daily_report_cron: z.string().min(5).max(50).optional(),
      daily_report_time: z.string().regex(/^\d{1,2}:\d{2}$/).optional(),
      sales_source: z.string().trim().min(1).max(60).optional(),
      sales_import_mode: z.enum(['analytics_only', 'inventory_affecting']).optional(),
      inventory_baseline_date: z.string().optional(),
      product_festival_overrides: z.record(z.string(), z.number().positive().max(10)).optional(),
    })
    .parse(req.body || {});

  if (parsed.simulated_date && !isValidIsoDate(parsed.simulated_date)) {
    res.status(400).json({ ok: false, mode, error: 'Invalid simulated_date' });
    return;
  }

  db.transaction(() => {
    if (parsed.shop_name || parsed.owner_name || parsed.preferred_language) {
      const shop = db.prepare('SELECT * FROM shops WHERE id = 1').get() as {
        name: string;
        owner_name: string;
        preferred_language: string;
      };
      db.prepare('UPDATE shops SET name = ?, owner_name = ?, preferred_language = ? WHERE id = 1').run(
        parsed.shop_name?.trim() ?? shop.name,
        parsed.owner_name?.trim() ?? shop.owner_name,
        parsed.preferred_language ?? shop.preferred_language
      );
    }

    const upsert = db.prepare(
      `INSERT INTO settings (shop_id, key, value) VALUES (1, ?, ?)
       ON CONFLICT(shop_id, key) DO UPDATE SET value = excluded.value`
    );

    if (parsed.simulated_date !== undefined && mode === 'DEMO') upsert.run('simulated_date', parsed.simulated_date);
    if (parsed.safety_stock_days !== undefined) upsert.run('safety_stock_days', String(parsed.safety_stock_days));
    if (parsed.festival_name !== undefined) upsert.run('festival_name', parsed.festival_name);
    if (parsed.festival_start !== undefined) upsert.run('festival_start', parsed.festival_start);
    if (parsed.festival_end !== undefined) upsert.run('festival_end', parsed.festival_end);
    if (parsed.festival_multiplier !== undefined) upsert.run('festival_multiplier', String(parsed.festival_multiplier));
    if (parsed.default_transaction_mode !== undefined) {
      upsert.run('default_transaction_mode', parsed.default_transaction_mode);
    }
    if (parsed.daily_report_time !== undefined) {
      const cronExpr = timeToCron(parsed.daily_report_time);
      upsert.run('daily_report_cron', cronExpr);
      upsert.run('daily_report_time', parsed.daily_report_time);
      if (mode === 'LIVE') rescheduleDailyReport(cronExpr);
    } else if (parsed.daily_report_cron !== undefined) {
      upsert.run('daily_report_cron', parsed.daily_report_cron);
      if (mode === 'LIVE') rescheduleDailyReport(parsed.daily_report_cron);
    }
    if (parsed.sales_source !== undefined) upsert.run('sales_source', parsed.sales_source);
    if (parsed.sales_import_mode !== undefined) upsert.run('sales_import_mode', parsed.sales_import_mode);
    if (parsed.inventory_baseline_date !== undefined) upsert.run('inventory_baseline_date', parsed.inventory_baseline_date);
    if (parsed.product_festival_overrides !== undefined) {
      upsert.run('product_festival_overrides', JSON.stringify(parsed.product_festival_overrides));
    }
  })();

  const updatedShop = db.prepare('SELECT * FROM shops WHERE id = 1').get();
  const updatedSettings = getShopSettingsMap(db, 1);
  res.json({ ok: true, mode, shop: updatedShop, settings: updatedSettings });
});

apiRouter.post('/mode', (req, res) => {
  const { mode } = z.object({ mode: z.enum(['DEMO', 'LIVE']) }).parse(req.body);
  const switched = dbManager.switchMode(mode as AppMode);
  res.json({ ok: true, ...switched });
});

apiRouter.post(
  '/backup',
  asyncHandler(async (_req, res) => {
    const mode = dbManager.getMode();
    const backup = await createDatabaseBackup(mode);
    res.status(201).json({ ok: true, mode, backup });
  })
);

apiRouter.get('/backups', (_req, res) => {
  const mode = dbManager.getMode();
  const backups = listDatabaseBackups();
  res.json({ ok: true, mode, backups });
});

apiRouter.post('/restore', (req, res) => {
  const mode = dbManager.getMode();
  const { filename, confirm } = z
    .object({ filename: z.string().min(1), confirm: z.boolean() })
    .parse(req.body);
  if (!confirm) {
    res.status(400).json({ ok: false, mode, error: 'Explicit confirmation is required before restoring a backup.' });
    return;
  }
  const result = restoreDatabaseBackup(filename, mode);
  res.json(result);
});

apiRouter.post('/demo/reset', (req, res) => {
  const activeMode = dbManager.getMode();
  const { confirm_text } = z.object({ confirm_text: z.string() }).parse(req.body || {});
  if (confirm_text.trim() !== 'RESET DEMO') {
    res.status(400).json({
      ok: false,
      mode: activeMode,
      error: 'Type "RESET DEMO" to confirm resetting the sample demo database.',
    });
    return;
  }
  // Strictly touches DEMO database ONLY!
  const seeded = dbManager.withJobLock(() => {
    const demoDb = dbManager.getDemoDbOnly();
    return seedDemoDatabase(demoDb);
  });
  res.json({ ok: true, mode: activeMode, reset_target: 'DEMO', seeded });
});
