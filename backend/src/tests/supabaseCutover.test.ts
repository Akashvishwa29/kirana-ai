import assert from 'node:assert/strict';
import { test } from 'node:test';
import { config } from '../config/env.js';
import { dbManager } from '../database/db.js';
import { ensureLiveShop } from '../database/seed.js';
import { readSalesDay, readStockEntries } from '../supabase/shopHistory.js';
import { getRealIndiaDate } from '../services/clock.js';
import { createPreviewToken, CommitSubmissionSchema } from '../services/transactionEngine.js';
import { commitActiveStock, refreshSupabaseLive } from '../supabase/liveStock.js';

test('Supabase purchase and sale share inventory, sales, AI and the private read snapshot', async () => {
  config.useSupabase = true;
  process.env.SUPABASE_SECRET_KEY = 'isolated-fixture';
  const oldFetch = globalThis.fetch;
  const docs = new Set<string>();
  let count = 12;
  let sold = 0;
  const history: Record<string, unknown>[] = [];
  const extraInventory: Record<string, unknown>[] = [];
  const today = getRealIndiaDate();
  globalThis.fetch = (async (input, options) => {
    const url = new URL(String(input));
    assert.equal(url.hostname, 'lueznygkgskwpcyaapnm.supabase.co');
    if (url.pathname.endsWith('/kirana_confirm_purchase')) {
      const { p_bill_key, p_items, p_business_date, p_supplier, p_invoice } = JSON.parse(String(options?.body));
      if (p_bill_key && docs.has(p_bill_key)) return Response.json({ code: '23505' }, { status: 409 });
      for (const item of p_items) {
        assert.equal(item.quantity, item.lines.reduce((sum: number, line: {quantity: number}) => sum + line.quantity, 0));
        if (item.new_name) {
          assert.match(item.sku, /^KAI-[a-f0-9]{24}$/);
          extraInventory.push({ sku: item.sku, unit: 'pack', product_name: item.new_name,
            opening_quantity: 0, remaining_quantity: item.quantity, purchase_price: item.purchase_rate, selling_price: item.selling_price });
        } else {
          assert.equal(item.expected_stock, count);
          count += item.quantity;
        }
        for (const line of item.lines) history.push({ business_date: p_business_date, sku: item.sku,
          product_name: item.new_name ?? 'Fixture Rice', unit: 'pack', quantity_received: line.quantity,
          purchase_rate: line.rate, line_total: line.total, net_line_total: line.net_total,
          supplier_name: p_supplier, invoice_number: p_invoice });
      }
      if (p_bill_key) docs.add(p_bill_key);
      return Response.json({ replayed: false });
    }
    if (url.pathname.endsWith('kirana_daily_stock_entries')) {
      assert.deepEqual(url.searchParams.getAll('business_date'), ['gte.' + today, 'lte.' + today]);
      return Response.json(history);
    }
    if (url.pathname.endsWith('/kirana_commit_stock_once')) {
      const { p_kind, p_bill_key, p_items } = JSON.parse(String(options?.body));
      if (p_bill_key && docs.has(p_bill_key)) return Response.json({ code: '23505' }, { status: 409 });
      assert.equal(p_items[0].sku, 'SKU1');
      assert.equal(p_items[0].expected_stock, count);
      if (p_kind === 'SALE') sold += p_items[0].quantity;
      count += p_items[0].quantity * (p_kind === 'SALE' ? -1 : 1);
      if (p_bill_key) docs.add(p_bill_key);
      return Response.json({ replayed: false });
    }
    if (url.searchParams.get('offset') !== '0') return Response.json([]);
    if (url.pathname.endsWith('kirana_demo_inventory')) return Response.json([{
      sku: 'SKU1', unit: 'pack', product_name: 'Fixture Rice', opening_quantity: 12, remaining_quantity: count,
      purchase_price: 8, selling_price: 10,
    }, ...extraInventory]);
    return Response.json(sold ? [{ sku: 'SKU1', sale_date: '2026-11-28', quantity_sold: sold, revenue: sold * 10 }] : []);
  }) as typeof fetch;

  try {
    const db = dbManager.getDb('LIVE');
    ensureLiveShop(db);
    await refreshSupabaseLive();
    const { id } = db.prepare("SELECT id FROM products WHERE name='Fixture Rice'").get() as { id: number };
    const preview = () => createPreviewToken(db, {
      shopId: 1, senderId: 'web', channel: 'website', mode: 'LIVE', payload: { documentHash: 'same-file' },
    }).token;
    const items = [{ product_id: id, qty: 2, unit: 'pack', rate: 8 }];
    const purchase = { mode: 'LIVE', shop_id: 1, channel: 'website', source: 'photo', transaction_type: 'PURCHASE',
      idempotency_key: 'bill-one', document_hash: 'same-file', preview_token: preview(), confirm_duplicate: false, items } as const;
    await commitActiveStock({ ...purchase, items }, 'LIVE');
    assert.equal(count, 14);
    assert.equal(history[0].line_total, 16);
    assert.equal(history[0].business_date, today);
    await assert.rejects(commitActiveStock({ ...purchase, items, idempotency_key: 'bill-two', preview_token: preview() }, 'LIVE'), /Duplicate bill/);
    await commitActiveStock({ mode: 'LIVE', shop_id: 1, channel: 'website', source: 'manual', transaction_type: 'SALE',
      idempotency_key: 'sale-one', effective_date: '2026-11-28', confirm_duplicate: false, items }, 'LIVE');
    assert.equal(count, 12);
    assert.equal(history.length, 1);
    assert.equal(readSalesDay('2026-11-28').total, 20);
    assert.equal(readSalesDay('2000-01-01').total, null);
    await assert.rejects(commitActiveStock({ ...purchase, idempotency_key: 'wrong-total', preview_token: preview(), document_total: 1, items }, 'LIVE'), /bill total/);
    const mixedPreview = () => createPreviewToken(db, {
      shopId: 1, senderId: 'web', channel: 'website', mode: 'LIVE', payload: { documentHash: 'mixed-bill' },
    }).token;
    const mixed = CommitSubmissionSchema.parse({ ...purchase, document_hash: 'mixed-bill', preview_token: mixedPreview(),
      idempotency_key: 'mixed-1', supplier: 'Supplier A', invoice_number: 'X12',
      document_total: 206, document_tax: 10, document_discount: 20, items: [
        { product_id: id, bill_product_name: 'Fixture Rice', qty: 2, unit: 'bags', rate: 8 },
        { new_product: { name: 'Mustard Oil 1 L', selling_price: 125 }, bill_product_name: 'Mustard Oil 1000 ml',
          qty: 2, unit: 'bottles', rate: 100 },
      ],
    });
    await commitActiveStock(mixed, 'LIVE');
    const entries = await readStockEntries(today, today);
    assert.equal(entries.length, 3);
    assert.equal(entries.slice(1).reduce((sum, row) => sum + Number(row.net_line_total), 0), 206);
    assert(entries.slice(1).every((row) => row.invoice_number === 'X12'));
    assert.equal(extraInventory[0].remaining_quantity, 2);
    assert.equal(count, 14);
    await assert.rejects(commitActiveStock({ ...mixed, preview_token: mixedPreview() }, 'LIVE'), /Duplicate bill/);
    assert.equal(history.length, 3);
    assert.equal(extraInventory.length, 1);
    assert.equal(count, 14);
    await assert.rejects(commitActiveStock({ ...mixed, items: [
      { product_id: id, bill_product_name: 'Branded Fixture Rice', qty: 1, unit: 'pack' },
    ] }, 'LIVE'), /does not match/);
    const ro = dbManager.getReadOnlyDb('LIVE');
    assert.deepEqual(ro.prepare("SELECT quantity, amount_paise FROM sales_history WHERE source='supabase'").get(), { quantity: 2, amount_paise: 2000 });
    assert.throws(() => ro.prepare('DELETE FROM products').run(), /readonly/);
  } finally {
    globalThis.fetch = oldFetch;
    dbManager.closeAll();
  }
});
