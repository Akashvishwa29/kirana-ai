import { addDays, getRealIndiaDate } from '../services/clock.js';
import crypto from 'node:crypto';
import { stockServiceRequest } from './shopHistory.js';
import { AppMode, config } from '../config/env.js';
import { dbManager } from '../database/db.js';
import { ensureLiveShop } from '../database/seed.js';
import { CommitSubmissionInput, CommitTransactionInput, CommitTransactionSchema, commitInventoryTransaction, TransactionError } from '../services/transactionEngine.js';
import { billPackUnit, matchBillIdentity, readBillCatalog } from '../normalization/billCatalog.js';
import { normalizeTextKey, convertToBaseUnits, packageSizeMatches, packageSizes, normalizedPackageLabel } from '../normalization/normalizer.js';
import { commitSupabaseStock, readKiranaTable, SupabaseStockError } from './kiranaTables.js';

let queue: Promise<unknown> = Promise.resolve();
let refreshedAt = 0;
let snapshotDb: ReturnType<typeof dbManager.getDb> | undefined;
const skus = new Map<number, string>();

function serial<T>(job: () => Promise<T>): Promise<T> {
  const result = queue.then(job);
  queue = result.catch(() => {});
  return result;
}

async function refresh(): Promise<void> {
  const [inventory, sales, closures] = await Promise.all([
    readKiranaTable('kirana_demo_inventory'), readKiranaTable('kirana_demo_sales'),
    stockServiceRequest('kirana_sales_day_closures', new URLSearchParams({
      select: 'business_date,closed_at', order: 'business_date.desc', limit: '1000',
      business_date: 'gte.' + addDays(getRealIndiaDate(), -3660),
    })).then(async (res) => await res.json() as Array<{ business_date: string; closed_at: string }>).catch(() => []),
  ]);
  const ids = new Map<string, number>();
  const used = new Set<number>();
  for (const row of inventory) {
    if (typeof row.sku !== 'string' || row.unit !== 'pack') throw new Error('Unrecognized Supabase inventory unit or SKU.');
    const id = crypto.createHash('sha256').update(row.sku).digest().readUIntBE(0, 6);
    if (!id || used.has(id)) throw new Error('Supabase product ID collision.');
    used.add(id);
    ids.set(row.sku, id);
  }
  const db = dbManager.getDb('LIVE');
  ensureLiveShop(db);
  db.transaction(() => {
    const upsert = db.prepare(`INSERT INTO products
      (id,shop_id,name,base_unit,current_stock,opening_stock,purchase_price,selling_price,created_at,updated_at,is_archived)
      VALUES (?,1,?,'pcs',?,?,?,?,?,?,0)
      ON CONFLICT(id) DO UPDATE SET name=excluded.name,current_stock=excluded.current_stock,
       opening_stock=excluded.opening_stock,purchase_price=excluded.purchase_price,selling_price=excluded.selling_price,is_archived=0`);
    const stock = db.prepare('SELECT id FROM products');
    for (const row of stock.all() as {id:number}[]) {
      if (!used.has(row.id)) db.prepare('UPDATE products SET is_archived=1 WHERE id=?').run(row.id);
    }
    const now = new Date().toISOString();
    const close = db.prepare(`INSERT INTO data_coverage (shop_id,date,status,basis,closed_at)
      VALUES (1,?,'COMPLETE','SHOPKEEPER_CONFIRMED',?)
      ON CONFLICT(shop_id,date) DO UPDATE SET status=excluded.status,basis=excluded.basis,closed_at=excluded.closed_at`);
    for (const row of closures) close.run(row.business_date, row.closed_at);
    for (const row of inventory) {
      upsert.run(ids.get(String(row.sku)), row.product_name, row.remaining_quantity, row.opening_quantity,
        row.purchase_price, row.selling_price, now, now);
    }
    db.prepare("DELETE FROM sales_history WHERE source='supabase'").run();
    const sale = db.prepare(`INSERT INTO sales_history
      (shop_id,product_id,sale_date,quantity,synthetic,source,amount_paise) VALUES (1,?,?,?,0,'supabase',?)`);
    for (const row of sales) {
      const id = ids.get(String(row.sku));
      if (!id) throw new Error('Supabase sale has no inventory SKU.');
      const paise = row.revenue == null ? null : Math.round(Number(row.revenue) * 100);
      if (paise !== null && !Number.isSafeInteger(paise)) throw new Error('Invalid Supabase revenue.');
      sale.run(id, row.sale_date, row.quantity_sold, paise);
    }
  })();
  skus.clear();
  for (const [sku, id] of ids) skus.set(id, sku);
  dbManager.invalidateLiveReadSnapshot();
  snapshotDb = db;
  refreshedAt = Date.now();
}

export function refreshSupabaseLive(): Promise<void> {
  return config.useSupabase ? serial(async () => {
    if (snapshotDb !== dbManager.getDb('LIVE') || Date.now() - refreshedAt >= 5_000) await refresh();
  }) : Promise.resolve();
}

export async function commitActiveStock(input: CommitSubmissionInput, mode: AppMode) {
  if ((!config.useSupabase || mode !== 'LIVE' || input.transaction_type !== 'PURCHASE') && input.items.some((item) => item.new_product)) {
    throw new TransactionError(400, 'NEW_PRODUCT_PURCHASE_ONLY', 'New products can be added when confirming a live purchase.');
  }
  if (!config.useSupabase || mode !== 'LIVE') return commitInventoryTransaction(CommitTransactionSchema.parse(input), mode);
  if (input.transaction_type !== 'PURCHASE' && input.transaction_type !== 'SALE') {
    throw new TransactionError(409, 'UNSUPPORTED_SUPABASE_TRANSACTION', 'Supabase stock changes currently support purchases and sales.');
  }

  return serial(async () => {
    await refresh();
    const db = dbManager.getDb('LIVE');
    // Reuse the existing validation and unit conversions. Roll back the local plan before contacting Supabase.
    let result;
    let prepared: CommitTransactionInput['items'] = [];
    const newSkus = new Map<number, string>();
    const newProducts = new Map<number, NonNullable<CommitTransactionInput['items'][number]['new_product']>>();
    const fail = (message: string) => new TransactionError(400, 'BILL_REVIEW_REQUIRED', message);
    const isPurchase = input.transaction_type === 'PURCHASE';
    const today = getRealIndiaDate();
    const date = input.document_date ?? today;
    if (isPurchase && date > today) throw fail('The bill date must be today or earlier.');
    const netAmounts = new Map<typeof input.items[number], number>();
    db.exec('SAVEPOINT plan_supabase_stock');
    try {
      if (isPurchase) {
        const round = (n: number) => Math.round(n * 100);
        let subtotal = 0;
        let priced = true;
        const catalog = readBillCatalog(db, input.shop_id);
        const byId = new Map(catalog.map((product) => [product.id, product]));
        prepared = input.items.map((item, index) => {
          const fieldError = (field: string, message: string) =>
            new TransactionError(400, 'BILL_REVIEW_REQUIRED', message, [{ index, field, message }]);
          const selected = item.product_id == null ? null : byId.get(item.product_id);
          const unit = billPackUnit(item.unit, item.new_product?.name ?? selected?.name ?? '');
          if (!unit) throw fieldError('unit', 'Choose a unit that matches the product packaging.');
          if (!Number.isInteger(item.qty) || item.qty > 2147483647 || !convertToBaseUnits(item.qty, unit, 'pcs').ok) {
            throw fieldError('qty', 'Enter a positive whole number of packages.');
          }
          if (item.rate != null && item.amount != null && Math.abs(round(item.rate * item.qty) - round(item.amount)) > 1) {
            throw fieldError('amount', 'A line total differs from quantity × purchase rate. Review its price or enter the net rate.');
          }
          const amount = item.amount ?? (item.rate == null ? null : round(item.qty * item.rate) / 100);
          priced &&= amount !== null;
          if (amount !== null) subtotal += round(amount);
          if (!item.new_product) {
            if (!selected) throw fieldError('product_id', 'Choose an existing product.');
            if (item.bill_product_name && !packageSizeMatches(item.bill_product_name, selected.name)) {
              throw fieldError('product_id', `The package size on the bill does not match ${selected.name}.`);
            }
            const verified = item.bill_product_name
              ? matchBillIdentity(item.bill_product_name, catalog, packageSizes(item.bill_product_name).length > 0) : [];
            if (item.bill_product_name && !verified.some((product) => product.id === selected.id)) {
              throw fieldError('product_id', 'The selected product does not match the bill name, brand and package. Review the line or add a new product.');
            }
            return { ...item, unit, amount, product_id: selected.id };
          }
          const initialRate = item.rate ?? (amount === null ? null : round(amount / item.qty) / 100);
          if (initialRate === null) throw fieldError('rate', 'Enter the purchase rate for the new product.');
          if (item.bill_product_name && !packageSizeMatches(item.bill_product_name, item.new_product.name)) {
            throw fieldError('new_product.name', 'Keep the package size from the bill in the new product name.');
          }
          const nameKey = normalizedPackageLabel(item.new_product.name);
          const sku = 'KAI-' + crypto.createHash('sha256').update(nameKey).digest('hex').slice(0, 24);
          const productId = crypto.createHash('sha256').update(sku).digest().readUIntBE(0, 6);
          if (matchBillIdentity(item.new_product.name, catalog).some((product) => product.id !== productId)) {
            throw fieldError('new_product.name', 'This product already exists. Select it from the product list.');
          }
          const priorDraft = newProducts.get(productId);
          if (priorDraft && priorDraft.selling_price !== item.new_product.selling_price) {
            throw fieldError('new_product.selling_price', 'Use the same selling price for both lines of the new product.');
          }
          if (!newSkus.has(productId)) {
            db.prepare(`INSERT OR IGNORE INTO products
              (id,shop_id,name,base_unit,current_stock,opening_stock,purchase_price,selling_price,created_at,updated_at)
              VALUES (?,1,?,'pcs',0,0,?,?,?,?)`).run(productId, item.new_product.name, initialRate, item.new_product.selling_price, today, today);
            newSkus.set(productId, sku);
            newProducts.set(productId, item.new_product);
          }
          return { ...item, unit, amount, product_id: productId };
        });
        const adjustment = round(input.document_tax ?? 0) - round(input.document_discount ?? 0);
        const netTotal = subtotal + adjustment;
        if (priced && (netTotal < 0 || (input.document_total != null && Math.abs(netTotal - round(input.document_total)) > 1))) {
          throw fail('The bill total differs from the line totals after tax and discount. Review the bill.');
        }
        if (adjustment && (!priced || subtotal <= 0)) throw fail('Enter the line amounts before applying bill tax or discount.');
        if (priced && adjustment) {
          let cumulative = 0;
          let allocated = 0;
          for (const line of prepared) {
            cumulative += round(line.amount!);
            const next = Math.round(netTotal * (cumulative / subtotal));
            netAmounts.set(line, (next - allocated) / 100);
            allocated = next;
          }
        }
      } else {
        prepared = CommitTransactionSchema.parse(input).items;
      }
      result = commitInventoryTransaction({ ...input, items: prepared }, mode);
    } finally {
      db.exec('ROLLBACK TO plan_supabase_stock; RELEASE plan_supabase_stock');
    }
    const items = result.transaction.items.map((item) => {
      const sku = newSkus.get(item.product_id) ?? skus.get(item.product_id);
      if (!sku || item.base_unit !== 'pcs') throw new TransactionError(409, 'SKU_MISMATCH', 'Product has no Supabase pack SKU.');
      const lines = isPurchase ? prepared.filter((line) => line.product_id === item.product_id)
        .map((line) => ({ quantity: line.qty, rate: line.rate ?? null, total: line.amount ?? null, net_total: netAmounts.get(line) ?? line.amount ?? null })) : undefined;
      const newProduct = newProducts.get(item.product_id);
      return { sku, quantity: item.quantity, expected_stock: item.previous_stock, lines,
        ...(newProduct && { new_name: newProduct.name, selling_price: newProduct.selling_price, purchase_rate: lines?.[0]?.rate ?? (lines?.[0]?.total == null ? null : Math.round(lines[0].total / lines[0].quantity * 100) / 100) }) };

    });
    const supplier = normalizeTextKey(input.supplier ?? '');
    const invoice = normalizeTextKey(input.invoice_number ?? '');
    const fingerprint = (text: string) => crypto.createHash('sha256').update(text).digest('hex');
    const invoiceKey = input.transaction_type === 'PURCHASE' && supplier && invoice
      ? `invoice:${fingerprint(JSON.stringify([supplier, invoice]))}` : null;
    const billKey = input.transaction_type === 'PURCHASE' && input.document_hash
      ? fingerprint(input.document_hash) : null;
    try {
      refreshedAt = 0;
      const replayed = await commitSupabaseStock(input.transaction_type as 'PURCHASE' | 'SALE',
        input.transaction_type === 'SALE' ? result.transaction.effective_date : null, items,
        { requestKey: invoiceKey ?? input.idempotency_key, billKey, ...(isPurchase && {
          purchase: { date, supplier: input.supplier?.trim() || null, invoice: input.invoice_number?.trim() || null },
        }) });
      result.idempotent_replay = replayed;
    } catch (error) {
      if (error instanceof SupabaseStockError) {
        if (isPurchase && error.code === '23514') {
          throw new TransactionError(409, 'PURCHASE_ROLLED_BACK', 'Purchase data failed a database check. No stock changes were saved.');
        }
        throw new TransactionError(error.status === null || error.status >= 500 ? 503 : 409,
          error.code ?? 'SUPABASE_UNCONFIRMED', error.message);
      }
      throw error;
    }
    if (input.preview_token) db.prepare("UPDATE pending_commands SET status='CONFIRMED' WHERE token=?").run(input.preview_token);
    await refresh().catch(() => {
      result.warnings.push('Supabase saved the transaction. Reload to see the latest stock.');
    });
    return result;
  });
}
