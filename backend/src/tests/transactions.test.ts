import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { dbManager } from '../database/db.js';
import { ensureLiveShop, seedDemoDatabase } from '../database/seed.js';
import {
  commitInventoryTransaction,
  createPreviewToken,
  reverseTransaction,
  TransactionError,
} from '../services/transactionEngine.js';

describe('Inventory Transaction Engine, Undo & Isolation', () => {
  let tmpDir: string;

  before(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kirana-tx-'));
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

  it('commits multi-product PURCHASE and SALE atomically and records sales history', () => {
    const db = dbManager.getDb('DEMO');
    const flourBefore = (db.prepare("SELECT id, current_stock FROM products WHERE name = 'Wheat Flour'").get() as { id: number; current_stock: number });
    const riceBefore = (db.prepare("SELECT id, current_stock FROM products WHERE name = 'Rice'").get() as { id: number; current_stock: number });

    const purchase = commitInventoryTransaction({
      mode: 'DEMO',
      shop_id: 1,
      transaction_type: 'PURCHASE',
      source: 'text',
      channel: 'website',
      idempotency_key: 'test-purchase-1',
      items: [
        { product_id: flourBefore.id, qty: 5, unit: 'kg' },
        { product_id: riceBefore.id, qty: 2, unit: 'kg' },
      ],
      confirm_duplicate: false,
    });

    assert.equal(purchase.transaction.items[0].updated_stock, flourBefore.current_stock + 5000);
    assert.equal(purchase.transaction.items[1].updated_stock, riceBefore.current_stock + 2000);

    const sale = commitInventoryTransaction({
      mode: 'DEMO',
      shop_id: 1,
      transaction_type: 'SALE',
      source: 'voice',
      channel: 'website',
      idempotency_key: 'test-sale-1',
      items: [{ product_id: flourBefore.id, qty: 1.5, unit: 'kg' }],
      confirm_duplicate: false,
    });
    assert.equal(sale.transaction.items[0].updated_stock, flourBefore.current_stock + 3500);

    const saleRow = db
      .prepare('SELECT quantity, synthetic FROM sales_history WHERE transaction_id = ?')
      .get(sale.transaction.id) as { quantity: number; synthetic: number };
    assert.equal(saleRow.quantity, 1500);
    assert.equal(saleRow.synthetic, 0);
  });

  it('prevents negative stock and rolls back entire multi-item transaction atomically', () => {
    const db = dbManager.getDb('DEMO');
    const flour = db.prepare("SELECT id, current_stock FROM products WHERE name = 'Wheat Flour'").get() as { id: number; current_stock: number };
    const oil = db.prepare("SELECT id, current_stock FROM products WHERE name = 'Mustard Oil'").get() as { id: number; current_stock: number };

    assert.throws(
      () =>
        commitInventoryTransaction({
          mode: 'DEMO',
          shop_id: 1,
          transaction_type: 'SALE',
          source: 'text',
          channel: 'website',
          idempotency_key: 'test-neg-rollback',
          items: [
            { product_id: flour.id, qty: 1, unit: 'kg' },
            { product_id: oil.id, qty: 500, unit: 'L' }, // far above available
          ],
          confirm_duplicate: false,
        }),
      (err: unknown) => err instanceof TransactionError && err.code === 'NEGATIVE_STOCK_PREVENTED'
    );

    const flourAfter = (db.prepare('SELECT current_stock FROM products WHERE id = ?').get(flour.id) as { current_stock: number }).current_stock;
    assert.equal(flourAfter, flour.current_stock);
  });

  it('enforces idempotency replay and rejects idempotency key reuse with different payload', () => {
    const db = dbManager.getDb('DEMO');
    const sugar = db.prepare("SELECT id, current_stock FROM products WHERE name = 'Sugar'").get() as { id: number; current_stock: number };

    const first = commitInventoryTransaction({
      mode: 'DEMO',
      shop_id: 1,
      transaction_type: 'PURCHASE',
      source: 'text',
      channel: 'website',
      idempotency_key: 'idem-key-1',
      items: [{ product_id: sugar.id, qty: 2, unit: 'kg' }],
      confirm_duplicate: false,
    });
    assert.equal(first.idempotent_replay, false);

    const replay = commitInventoryTransaction({
      mode: 'DEMO',
      shop_id: 1,
      transaction_type: 'PURCHASE',
      source: 'text',
      channel: 'website',
      idempotency_key: 'idem-key-1',
      items: [{ product_id: sugar.id, qty: 2, unit: 'kg' }],
      confirm_duplicate: false,
    });
    assert.equal(replay.idempotent_replay, true);
    assert.equal(replay.transaction.id, first.transaction.id);

    assert.throws(
      () =>
        commitInventoryTransaction({
          mode: 'DEMO',
          shop_id: 1,
          transaction_type: 'PURCHASE',
          source: 'text',
          channel: 'website',
          idempotency_key: 'idem-key-1',
          items: [{ product_id: sugar.id, qty: 3, unit: 'kg' }],
          confirm_duplicate: false,
        }),
      (err: unknown) => err instanceof TransactionError && err.code === 'IDEMPOTENCY_CONFLICT'
    );
  });

  it('blocks duplicate formal invoices and SHA-256 document hashes, while allowing confirmed separate informal slips', () => {
    const db = dbManager.getDb('DEMO');
    const salt = db.prepare("SELECT id FROM products WHERE name = 'Salt'").get() as { id: number };

    commitInventoryTransaction({
      mode: 'DEMO',
      shop_id: 1,
      transaction_type: 'PURCHASE',
      source: 'photo',
      channel: 'website',
      idempotency_key: 'doc-1',
      supplier: 'Mahavir Traders',
      invoice_number: 'INV-101',
      document_hash: 'sha256_abc123',
      document_date: '2026-11-05',
      items: [{ product_id: salt.id, qty: 5, unit: 'kg' }],
      confirm_duplicate: false,
    });

    // Exact formal invoice duplicate blocked
    assert.throws(
      () =>
        commitInventoryTransaction({
          mode: 'DEMO',
          shop_id: 1,
          transaction_type: 'PURCHASE',
          source: 'photo',
          channel: 'website',
          idempotency_key: 'doc-2',
          supplier: 'mahavir traders',
          invoice_number: 'inv-101',
          items: [{ product_id: salt.id, qty: 5, unit: 'kg' }],
          confirm_duplicate: false,
        }),
      (err: unknown) => err instanceof TransactionError && err.code === 'DUPLICATE_INVOICE'
    );

    // Exact document hash blocked
    assert.throws(
      () =>
        commitInventoryTransaction({
          mode: 'DEMO',
          shop_id: 1,
          transaction_type: 'PURCHASE',
          source: 'photo',
          channel: 'website',
          idempotency_key: 'doc-3',
          document_hash: 'sha256_abc123',
          items: [{ product_id: salt.id, qty: 5, unit: 'kg' }],
          confirm_duplicate: false,
        }),
      (err: unknown) => err instanceof TransactionError && err.code === 'DUPLICATE_DOCUMENT'
    );

    // Same supplier + date + quantities without confirm_duplicate triggers POSSIBLE_DUPLICATE
    assert.throws(
      () =>
        commitInventoryTransaction({
          mode: 'DEMO',
          shop_id: 1,
          transaction_type: 'PURCHASE',
          source: 'photo',
          channel: 'website',
          idempotency_key: 'doc-4',
          supplier: 'Mahavir Traders',
          document_date: '2026-11-05',
          items: [{ product_id: salt.id, qty: 5, unit: 'kg' }],
          confirm_duplicate: false,
        }),
      (err: unknown) => err instanceof TransactionError && err.code === 'POSSIBLE_DUPLICATE'
    );

    // Explicitly confirmed separate purchase succeeds
    const confirmed = commitInventoryTransaction({
      mode: 'DEMO',
      shop_id: 1,
      transaction_type: 'PURCHASE',
      source: 'photo',
      channel: 'website',
      idempotency_key: 'doc-5',
      supplier: 'Mahavir Traders',
      document_date: '2026-11-05',
      items: [{ product_id: salt.id, qty: 5, unit: 'kg' }],
      confirm_duplicate: true,
    });
    assert.equal(confirmed.ok, true);
  });

  it('supports supplier returns, customer returns, undo reversal, double reversal prevention, and sales history corrections', () => {
    const db = dbManager.getDb('DEMO');
    const tea = db.prepare("SELECT id, current_stock FROM products WHERE name = 'Tea'").get() as { id: number; current_stock: number };

    const saleTx = commitInventoryTransaction({
      mode: 'DEMO',
      shop_id: 1,
      transaction_type: 'SALE',
      source: 'text',
      channel: 'website',
      idempotency_key: 'undo-sale-1',
      items: [{ product_id: tea.id, qty: 1, unit: 'kg' }],
      confirm_duplicate: false,
    });

    const afterSale = (db.prepare('SELECT current_stock FROM products WHERE id = ?').get(tea.id) as { current_stock: number }).current_stock;
    assert.equal(afterSale, tea.current_stock - 1000);

    // Undo the sale
    const rev = reverseTransaction(saleTx.transaction.id, 'Wrong entry', 'DEMO');
    assert.equal(rev.transaction.transaction_type, 'REVERSAL');
    const afterUndo = (db.prepare('SELECT current_stock FROM products WHERE id = ?').get(tea.id) as { current_stock: number }).current_stock;
    assert.equal(afterUndo, tea.current_stock);

    // Net sales on effective date for this sale + reversal should be 0
    const netSale = db
      .prepare('SELECT COALESCE(SUM(quantity), 0) as net FROM sales_history WHERE product_id = ? AND sale_date = ? AND synthetic = 0')
      .get(tea.id, saleTx.transaction.effective_date) as { net: number };
    assert.equal(netSale.net, 0);

    // Double reversal prevented
    assert.throws(
      () => reverseTransaction(saleTx.transaction.id, 'Second try', 'DEMO'),
      (err: unknown) => err instanceof TransactionError && err.code === 'ALREADY_REVERSED'
    );

    // Reversing a reversal prevented
    assert.throws(
      () => reverseTransaction(rev.transaction.id, 'Undo undo', 'DEMO'),
      (err: unknown) => err instanceof TransactionError && err.code === 'CANNOT_REVERSE_REVERSAL'
    );

    // Supplier return reduces stock without sales_history
    const supRet = commitInventoryTransaction({
      mode: 'DEMO',
      shop_id: 1,
      transaction_type: 'SUPPLIER_RETURN',
      source: 'manual',
      channel: 'website',
      idempotency_key: 'sup-ret-1',
      items: [{ product_id: tea.id, qty: 500, unit: 'g' }],
      confirm_duplicate: false,
    });
    const supRetSales = db
      .prepare('SELECT COUNT(*) as c FROM sales_history WHERE transaction_id = ?')
      .get(supRet.transaction.id) as { c: number };
    assert.equal(supRetSales.c, 0);

    // Customer return increases stock
    const custRet = commitInventoryTransaction({
      mode: 'DEMO',
      shop_id: 1,
      transaction_type: 'CUSTOMER_RETURN',
      source: 'manual',
      channel: 'website',
      idempotency_key: 'cust-ret-1',
      items: [{ product_id: tea.id, qty: 500, unit: 'g' }],
      confirm_duplicate: false,
    });
    assert.equal(custRet.transaction.items[0].updated_stock, tea.current_stock);
  });

  it('enforces demo/live isolation and rejects stale preview tokens after mode switch', () => {
    const demoDb = dbManager.getDb('DEMO');
    const liveDb = dbManager.getDb('LIVE');

    const demoCount = (demoDb.prepare('SELECT COUNT(*) as c FROM products').get() as { c: number }).c;
    const liveCount = (liveDb.prepare('SELECT COUNT(*) as c FROM products').get() as { c: number }).c;
    assert.equal(demoCount, 18);
    assert.equal(liveCount, 0);

    const flour = demoDb.prepare("SELECT id FROM products WHERE name = 'Wheat Flour'").get() as { id: number };
    const { token } = createPreviewToken(demoDb, {
      shopId: 1,
      mode: 'DEMO',
      channel: 'website',
      senderId: 'web-user',
      payload: { test: true },
    });

    // Switch to LIVE -> invalidates DEMO pending previews and rejects DEMO commit
    const switched = dbManager.switchMode('LIVE');
    assert.equal(switched.currentMode, 'LIVE');
    assert.ok(switched.invalidatedPreviews >= 1);

    assert.throws(
      () =>
        commitInventoryTransaction({
          mode: 'DEMO',
          shop_id: 1,
          transaction_type: 'PURCHASE',
          source: 'text',
          channel: 'website',
          idempotency_key: 'cross-mode-1',
          preview_token: token,
          items: [{ product_id: flour.id, qty: 1, unit: 'kg' }],
          confirm_duplicate: false,
        }),
      (err: unknown) => err instanceof TransactionError && err.code === 'MODE_MISMATCH'
    );

    // Switch back to DEMO and confirm stale token cannot be committed
    dbManager.switchMode('DEMO');
    assert.throws(
      () =>
        commitInventoryTransaction({
          mode: 'DEMO',
          shop_id: 1,
          transaction_type: 'PURCHASE',
          source: 'text',
          channel: 'website',
          idempotency_key: 'stale-token-1',
          preview_token: token,
          items: [{ product_id: flour.id, qty: 1, unit: 'kg' }],
          confirm_duplicate: false,
        }),
      (err: unknown) => err instanceof TransactionError && err.code === 'PREVIEW_ALREADY_USED'
    );
  });
});
