import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { dbManager } from '../database/db.js';
import { ensureLiveShop, seedDemoDatabase } from '../database/seed.js';
import {
  computeDeterministicForecast,
  computeWorkingCapitalInsights,
  generateAllForecasts,
  runForecastBacktest,
} from '../forecasting/forecastEngine.js';
import { closeSalesDay } from '../services/transactionEngine.js';

describe('Deterministic Forecasting, Festival Scenarios & Backtesting', () => {
  let tmpDir: string;

  before(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kirana-fc-'));
    dbManager.resetConnectionsForTest(
      path.join(tmpDir, 'demo.db'),
      path.join(tmpDir, 'live.db')
    );
    seedDemoDatabase(dbManager.getDemoDbOnly());
    ensureLiveShop(dbManager.getDb('LIVE'));
  });

  after(() => {
    dbManager.closeAll();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('passes MANDATORY Section 24 forecast test', () => {
    // Stock: 12 kg, Avg daily: 4 kg, Lead: 3 days, Safety: 2 days, Festival multiplier: 1.5, Pack: 5 kg
    const out = computeDeterministicForecast({
      current_stock: 12000,
      average_daily_sales: 4000,
      supplier_lead_days: 3,
      safety_days: 2,
      season_multiplier: 1.5,
      reorder_pack_size: 5000,
      has_complete_14d: true,
      has_complete_30d_zero_sales: false,
    });

    assert.equal(out.adjusted_daily_sales, 6000); // 6 kg
    assert.equal(out.days_remaining, 2);
    assert.equal(out.forecast_horizon, 5);
    assert.equal(out.predicted_demand, 30000); // 30 kg
    assert.equal(out.raw_reorder, 18000); // 18 kg
    assert.equal(out.recommended_order, 20000); // 20 kg
    assert.equal(out.stock_status, 'CRITICAL');
  });

  it('handles zero demand, dead stock, missing coverage, and avoids dividing by zero', () => {
    const insufficient = computeDeterministicForecast({
      current_stock: 5000,
      average_daily_sales: 0,
      supplier_lead_days: 3,
      safety_days: 2,
      season_multiplier: 1.0,
      reorder_pack_size: 1000,
      has_complete_14d: false,
      has_complete_30d_zero_sales: false,
    });
    assert.equal(insufficient.stock_status, 'INSUFFICIENT_DATA');
    assert.equal(insufficient.days_remaining, null);

    const deadStock = computeDeterministicForecast({
      current_stock: 48,
      average_daily_sales: 0,
      supplier_lead_days: 4,
      safety_days: 2,
      season_multiplier: 1.5,
      reorder_pack_size: 12,
      has_complete_14d: true,
      has_complete_30d_zero_sales: true,
    });
    assert.equal(deadStock.stock_status, 'DEAD_STOCK');
    assert.equal(deadStock.recommended_order, 0);

    const zeroStockPositiveDemand = computeDeterministicForecast({
      current_stock: 0,
      average_daily_sales: 500,
      supplier_lead_days: 3,
      safety_days: 2,
      season_multiplier: 1.0,
      reorder_pack_size: 1000,
      has_complete_14d: true,
      has_complete_30d_zero_sales: false,
    });
    assert.equal(zeroStockPositiveDemand.stock_status, 'CRITICAL');
  });

  it('applies festival multiplier per day without double-uplift when horizon spans normal and festival days', () => {
    // 5-day horizon: 2 festival days (1.5) + 3 normal days (1.0) => total demand = 4 * (1.5*2 + 1.0*3) = 24 kg
    const span = computeDeterministicForecast({
      current_stock: 10000,
      average_daily_sales: 4000,
      supplier_lead_days: 3,
      safety_days: 2,
      season_multiplier: 1.5,
      reorder_pack_size: 5000,
      has_complete_14d: true,
      has_complete_30d_zero_sales: false,
      day_multipliers: [1.5, 1.5, 1.0, 1.0, 1.0],
    });
    assert.equal(span.predicted_demand, 24000);
    assert.equal(span.raw_reorder, 14000);
    assert.equal(span.recommended_order, 15000);
  });

  it('detects dead stock and computes working capital completeness on demo data', () => {
    const db = dbManager.getDb('DEMO');
    const fc = generateAllForecasts(db, 'DEMO', { scenario: 'festival', persist: true });
    assert.equal(fc.forecasts.length, 18);

    const agarbatti = fc.forecasts.find((f) => f.name === 'Incense Sticks');
    assert.equal(agarbatti?.stock_status, 'DEAD_STOCK');

    const wc = computeWorkingCapitalInsights(fc.forecasts);
    assert.equal(wc.priced_product_count, 16);
    assert.equal(wc.total_product_count, 18);
    assert.equal(wc.is_partial_estimate, true);
    assert.ok((wc.estimated_inventory_value ?? 0) > 0);
    assert.ok((wc.estimated_dead_stock_capital ?? 0) > 0);
  });

  it('runs chronological rolling-origin backtesting without leakage and requires 56 days in LIVE mode', () => {
    const demoDb = dbManager.getDb('DEMO');
    const demoBt = runForecastBacktest(demoDb, 'DEMO', 1, true);
    assert.equal(demoBt.eligible, true);
    assert.equal(demoBt.methods.length, 3);
    assert.ok(demoBt.disclaimer.includes('synthetic demo data'));
    for (const m of demoBt.methods) {
      assert.ok(m.by_unit_group.length >= 2); // g, ml, pcs kept in compatible unit groups
    }

    const liveDb = dbManager.getDb('LIVE');
    const liveBt = runForecastBacktest(liveDb, 'LIVE', 1, false);
    assert.equal(liveBt.eligible, false);
    assert.equal(liveBt.required_days, 56);
    assert.equal(liveBt.selected_method, 'MA14');
  });

  it('supports daily sales closing with COMPLETE coverage', () => {
    const db = dbManager.getDb('DEMO');
    const closed = closeSalesDay(1, '2026-11-05', 'End of day confirmed', 'DEMO');
    assert.equal(closed.status, 'COMPLETE');
    const row = db
      .prepare("SELECT status, basis FROM data_coverage WHERE shop_id = 1 AND date = '2026-11-05'")
      .get() as { status: string; basis: string };
    assert.equal(row.status, 'COMPLETE');
    assert.equal(row.basis, 'SHOPKEEPER_CONFIRMED');
  });
});
