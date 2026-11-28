import type Database from 'better-sqlite3';
import crypto from 'node:crypto';
import { z } from 'zod';
import { AppMode } from '../config/env.js';
import { dbManager } from '../database/db.js';
import { BaseUnit, convertToBaseUnits, formatBaseQuantity, normalizeTextKey } from '../normalization/normalizer.js';
import { getLogicalDate, isValidIsoDate } from './clock.js';

export type TransactionType =
  | 'PURCHASE'
  | 'SALE'
  | 'SUPPLIER_RETURN'
  | 'CUSTOMER_RETURN'
  | 'ADJUSTMENT'
  | 'REVERSAL';

export const CommitItemSchema = z.object({
  product_id: z.number().int().positive(),
  qty: z.number().finite(),
  unit: z.string().min(1),
  rate: z.number().nonnegative().nullable().optional(),
  amount: z.number().nonnegative().nullable().optional(),
  bill_product_name: z.string().max(500).optional(),
  new_product: z.object({ name: z.string().trim().min(2).max(160), selling_price: z.number().nonnegative().max(1_000_000) }).optional(),
});

export const CommitTransactionSchema = z.object({
  mode: z.enum(['DEMO', 'LIVE']),
  shop_id: z.number().int().positive().default(1),
  transaction_type: z.enum(['PURCHASE', 'SALE', 'SUPPLIER_RETURN', 'CUSTOMER_RETURN', 'ADJUSTMENT']),
  source: z.string().min(1).default('manual'),
  channel: z.string().min(1).default('website'),
  idempotency_key: z.string().min(4),
  preview_token: z.string().optional(),
  sender_id: z.string().optional(),
  supplier: z.string().nullable().optional(),
  invoice_number: z.string().nullable().optional(),
  document_hash: z.string().nullable().optional(),
  document_date: z.string().refine(isValidIsoDate, 'Use a valid bill date').nullable().optional(),
  document_discount: z.number().nonnegative().nullable().optional(),
  document_tax: z.number().nonnegative().nullable().optional(),
  document_total: z.number().finite().nonnegative().max(1_000_000_000).nullable().optional(),
  original_input: z.string().nullable().optional(),
  reason: z.string().nullable().optional(),
  effective_date: z.string().optional(),
  confirm_duplicate: z.boolean().optional().default(false),
  items: z.array(CommitItemSchema).min(1),
});

export type CommitTransactionInput = z.infer<typeof CommitTransactionSchema>;

export const CommitSubmissionSchema = CommitTransactionSchema.extend({
  items: z.array(CommitItemSchema.extend({
    product_id: CommitItemSchema.shape.product_id.nullish(),
  }).refine((item) => Boolean(item.product_id) !== Boolean(item.new_product), {
    message: 'Choose an existing product or provide a new product.',
  })).min(1),
}).superRefine((submission, ctx) => {
  if (submission.transaction_type !== 'PURCHASE') return;
  submission.items.forEach((item, index) => {
    if (item.qty <= 0) ctx.addIssue({ code: 'custom', path: ['items', index, 'qty'], message: 'Enter a positive quantity.' });
    if (item.new_product && item.rate == null && item.amount == null) {
      ctx.addIssue({ code: 'custom', path: ['items', index, 'rate'], message: 'Enter the purchase rate or line total.' });
    }
  });
});
export type CommitSubmissionInput = z.infer<typeof CommitSubmissionSchema>;

export interface CommitResult {
  ok: true;
  mode: AppMode;
  idempotent_replay: boolean;
  transaction: {
    id: number;
    transaction_type: TransactionType;
    source: string;
    channel: string;
    status: string;
    effective_date: string;
    created_at: string;
    supplier: string | null;
    invoice_number: string | null;
    items: Array<{
      product_id: number;
      product_name: string;
      hindi_name: string | null;
      quantity: number;
      unit: string;
      base_unit: BaseUnit;
      previous_stock: number;
      updated_stock: number;
      display_quantity: string;
      display_updated_stock: string;
    }>;
  };
  warnings: string[];
}

export class TransactionError extends Error {
  public status: number;
  public code: string;
  public details?: unknown;
  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function computePayloadHash(input: CommitTransactionInput): string {
  const canonical = {
    mode: input.mode,
    shop_id: input.shop_id,
    transaction_type: input.transaction_type,
    supplier: input.supplier ? normalizeTextKey(input.supplier) : null,
    invoice_number: input.invoice_number ? normalizeTextKey(input.invoice_number) : null,
    document_hash: input.document_hash ?? null,
    reason: input.reason ?? null,
    ...(input.document_total != null ? { document_total: input.document_total } : {}),
    items: input.items.map((it) => ({
      product_id: it.product_id,
      qty: it.qty,
      unit: it.unit,
      rate: it.rate ?? null,
      amount: it.amount ?? null,
    })),
  };
  return crypto.createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}

export function computeNormalizedFingerprint(
  supplier: string | null | undefined,
  docDate: string | null | undefined,
  aggregatedItems: Array<{ product_id: number; delta: number }>
): string {
  const normSupplier = supplier ? normalizeTextKey(supplier) : '';
  const normDate = docDate ? docDate.trim() : '';
  const sortedItems = [...aggregatedItems]
    .sort((a, b) => a.product_id - b.product_id)
    .map((it) => `${it.product_id}:${it.delta}`)
    .join(',');
  return crypto
    .createHash('sha256')
    .update(`${normSupplier}|${normDate}|${sortedItems}`)
    .digest('hex');
}

export function createPreviewToken(
  db: Database.Database,
  params: {
    shopId: number;
    mode: AppMode;
    channel: string;
    senderId: string;
    payload: unknown;
    ttlMinutes?: number;
  }
): { token: string; expiresAt: string } {
  const token = `prv_${crypto.randomBytes(16).toString('hex')}`;
  const now = new Date();
  const expiresAt = new Date(now.getTime() + (params.ttlMinutes ?? 30) * 60 * 1000).toISOString();
  db.prepare(
    `INSERT INTO pending_commands (token, shop_id, mode, channel, sender_id, payload_json, status, expires_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, 'PENDING', ?, ?)`
  ).run(
    token,
    params.shopId,
    params.mode,
    params.channel,
    params.senderId,
    JSON.stringify(params.payload),
    expiresAt,
    now.toISOString()
  );
  return { token, expiresAt };
}

export function commitInventoryTransaction(
  rawInput: CommitTransactionInput,
  explicitMode?: AppMode
): CommitResult {
  const parsed = CommitTransactionSchema.parse(rawInput);
  const activeMode = explicitMode ?? dbManager.getMode();

  if (parsed.mode !== activeMode) {
    throw new TransactionError(
      409,
      'MODE_MISMATCH',
      `Transaction mode "${parsed.mode}" does not match active mode "${activeMode}". Preview invalidated.`
    );
  }

  return dbManager.withJobLock(() => {
    const db = dbManager.getDb(activeMode);
    const payloadHash = computePayloadHash(parsed);

    // 1. Idempotency check
    const existingByKey = db
      .prepare('SELECT * FROM transactions WHERE idempotency_key = ?')
      .get(parsed.idempotency_key) as
      | {
          id: number;
          transaction_type: TransactionType;
          source: string;
          channel: string;
          payload_hash: string;
          status: string;
          effective_date: string;
          created_at: string;
          supplier: string | null;
          invoice_number: string | null;
        }
      | undefined;

    if (existingByKey) {
      if (existingByKey.payload_hash !== payloadHash) {
        throw new TransactionError(
          409,
          'IDEMPOTENCY_CONFLICT',
          'Idempotency key already used with a different transaction payload.'
        );
      }
      const items = db
        .prepare(
          `SELECT ti.*, p.name as product_name, p.hindi_name, p.base_unit
           FROM transaction_items ti
           JOIN products p ON p.id = ti.product_id
           WHERE ti.transaction_id = ?`
        )
        .all(existingByKey.id) as Array<{
        product_id: number;
        product_name: string;
        hindi_name: string | null;
        quantity: number;
        unit: string;
        base_unit: BaseUnit;
        previous_stock: number;
        updated_stock: number;
      }>;

      return {
        ok: true,
        mode: activeMode,
        idempotent_replay: true,
        transaction: {
          id: existingByKey.id,
          transaction_type: existingByKey.transaction_type,
          source: existingByKey.source,
          channel: existingByKey.channel,
          status: existingByKey.status,
          effective_date: existingByKey.effective_date,
          created_at: existingByKey.created_at,
          supplier: existingByKey.supplier,
          invoice_number: existingByKey.invoice_number,
          items: items.map((it) => ({
            ...it,
            display_quantity: formatBaseQuantity(Math.abs(it.quantity), it.base_unit).display,
            display_updated_stock: formatBaseQuantity(it.updated_stock, it.base_unit).display,
          })),
        },
        warnings: ['Duplicate request suppressed via idempotency key; returning original committed transaction.'],
      };
    }

    // 2. Preview token validation (if provided)
    if (parsed.preview_token) {
      const pending = db
        .prepare('SELECT * FROM pending_commands WHERE token = ?')
        .get(parsed.preview_token) as
        | {
            id: number;
            shop_id: number;
            mode: AppMode;
            channel: string;
            sender_id: string;
            payload_json: string;
            status: string;
            expires_at: string;
          }
        | undefined;

      if (!pending) {
        throw new TransactionError(400, 'INVALID_PREVIEW_TOKEN', 'Confirmation token is unknown.');
      }
      if (pending.mode !== activeMode || pending.shop_id !== parsed.shop_id) {
        throw new TransactionError(409, 'STALE_PREVIEW_MODE', 'Confirmation token belongs to another mode or shop.');
      }
      if (pending.channel !== parsed.channel || (pending.channel !== 'website' && pending.sender_id !== parsed.sender_id)
        || (parsed.sender_id && pending.sender_id !== parsed.sender_id)) {
        throw new TransactionError(403, 'SENDER_MISMATCH', 'Confirmation token does not belong to this sender.');
      }
      const stored = JSON.parse(pending.payload_json) as { documentHash?: string | null } | null;
      if ((stored?.documentHash ?? null) !== (parsed.document_hash ?? null)) {
        throw new TransactionError(409, 'PREVIEW_DOCUMENT_MISMATCH', 'The bill file does not match the confirmed preview.');
      }
      if (pending.status !== 'PENDING') {
        throw new TransactionError(409, 'PREVIEW_ALREADY_USED', `Confirmation token is already ${pending.status}.`);
      }
      if (new Date(pending.expires_at).getTime() < Date.now()) {
        db.prepare("UPDATE pending_commands SET status = 'EXPIRED' WHERE id = ?").run(pending.id);
        throw new TransactionError(409, 'PREVIEW_EXPIRED', 'Confirmation token has expired. Please re-submit.');
      }
    }

    // 3. Reason check for ADJUSTMENT
    if (parsed.transaction_type === 'ADJUSTMENT' && (!parsed.reason || !parsed.reason.trim())) {
      throw new TransactionError(400, 'REASON_REQUIRED', 'A reason is required for manual stock adjustments.');
    }

    // 4. Resolve products, convert quantities to integer base units, aggregate repeated products
    const productCache = new Map<
      number,
      {
        id: number;
        name: string;
        hindi_name: string | null;
        base_unit: BaseUnit;
        current_stock: number;
        is_archived: number;
        selling_price: number | null;
        unit_conversions_json: string;
      }
    >();
    const aggregated = new Map<
      number,
      {
        product_id: number;
        product_name: string;
        hindi_name: string | null;
        base_unit: BaseUnit;
        current_stock: number;
        base_qty: number; // signed delta for ADJUSTMENT, positive for others
        unit: string;
        rate: number | null;
        amount: number | null;
      }
    >();

    for (const item of parsed.items) {
      let prod = productCache.get(item.product_id);
      if (!prod) {
        const row = db
          .prepare('SELECT id, name, hindi_name, base_unit, current_stock, is_archived, selling_price, unit_conversions_json FROM products WHERE id = ? AND shop_id = ?')
          .get(item.product_id, parsed.shop_id) as
          | {
              id: number;
              name: string;
              hindi_name: string | null;
              base_unit: BaseUnit;
              current_stock: number;
              is_archived: number;
              selling_price: number | null;
              unit_conversions_json: string;
            }
          | undefined;
        if (!row) {
          throw new TransactionError(404, 'PRODUCT_NOT_FOUND', `Product #${item.product_id} not found.`);
        }
        if (row.is_archived === 1) {
          throw new TransactionError(400, 'PRODUCT_ARCHIVED', `Product "${row.name}" is archived.`);
        }
        prod = row;
        productCache.set(item.product_id, prod);
      }

      if (parsed.transaction_type !== 'ADJUSTMENT' && item.qty <= 0) {
        throw new TransactionError(
          400,
          'INVALID_QUANTITY',
          `Quantity for "${prod.name}" must be greater than zero.`
        );
      }
      if (parsed.transaction_type === 'ADJUSTMENT' && item.qty === 0) {
        throw new TransactionError(400, 'INVALID_QUANTITY', `Adjustment quantity for "${prod.name}" cannot be zero.`);
      }

      const absQty = Math.abs(item.qty);
      const conv = convertToBaseUnits(absQty, item.unit, prod.base_unit, prod.unit_conversions_json);
      if (!conv.ok) {
        throw new TransactionError(400, 'INVALID_UNIT_OR_PRECISION', `${prod.name}: ${conv.error}`);
      }

      const signedQty = item.qty < 0 ? -conv.baseQty : conv.baseQty;
      const amount = item.amount ?? (item.rate != null ? item.rate * absQty
        : parsed.transaction_type === 'SALE' && prod.selling_price != null
          ? prod.selling_price * conv.baseQty / (prod.base_unit === 'pcs' ? 1 : 1000) : null);
      const recordedAmount = amount === null ? null : Math.round(amount * 100) / 100;
      const existing = aggregated.get(prod.id);
      if (existing) {
        existing.base_qty += signedQty;
        existing.amount = existing.amount === null || recordedAmount === null ? null : existing.amount + recordedAmount;
      } else {
        aggregated.set(prod.id, {
          product_id: prod.id,
          product_name: prod.name,
          hindi_name: prod.hindi_name,
          base_unit: prod.base_unit,
          current_stock: prod.current_stock,
          base_qty: signedQty,
          unit: conv.canonicalUnit,
          rate: item.rate ?? null,
          amount: recordedAmount,
        });
      }
    }

    const itemsList = Array.from(aggregated.values());

    // 5. Duplicate document checks
    const warnings: string[] = [];
    const normSupplier = parsed.supplier ? normalizeTextKey(parsed.supplier) : null;
    const normInvoice = parsed.invoice_number ? normalizeTextKey(parsed.invoice_number) : null;

    if (normSupplier && normInvoice) {
      const dupInvoice = db
        .prepare(
          `SELECT id, created_at FROM transactions
           WHERE shop_id = ? AND status = 'COMMITTED'
           AND lower(trim(supplier)) = ? AND lower(trim(invoice_number)) = ?`
        )
        .get(parsed.shop_id, normSupplier, normInvoice) as { id: number; created_at: string } | undefined;

      if (dupInvoice) {
        throw new TransactionError(
          409,
          'DUPLICATE_INVOICE',
          `Duplicate invoice detected: supplier "${parsed.supplier}" invoice "${parsed.invoice_number}" was already recorded (TX #${dupInvoice.id}).`,
          { existing_transaction_id: dupInvoice.id }
        );
      }
    }

    if (parsed.document_hash) {
      const dupDoc = db
        .prepare(
          `SELECT id, created_at FROM transactions
           WHERE shop_id = ? AND status = 'COMMITTED' AND document_hash = ?`
        )
        .get(parsed.shop_id, parsed.document_hash) as { id: number; created_at: string } | undefined;

      if (dupDoc) {
        throw new TransactionError(
          409,
          'DUPLICATE_DOCUMENT',
          `Exact duplicate bill image detected (matches TX #${dupDoc.id}).`,
          { existing_transaction_id: dupDoc.id }
        );
      }
    }

    const normalizedFingerprint = computeNormalizedFingerprint(
      parsed.supplier,
      parsed.document_date,
      itemsList.map((it) => ({ product_id: it.product_id, delta: it.base_qty }))
    );

    if ((parsed.source === 'photo' || parsed.document_date || parsed.supplier) && !parsed.confirm_duplicate) {
      const possibleDup = db
        .prepare(
          `SELECT id, created_at FROM transactions
           WHERE shop_id = ? AND status = 'COMMITTED' AND transaction_type = ? AND normalized_fingerprint = ?`
        )
        .get(parsed.shop_id, parsed.transaction_type, normalizedFingerprint) as
        | { id: number; created_at: string }
        | undefined;

      if (possibleDup) {
        throw new TransactionError(
          409,
          'POSSIBLE_DUPLICATE',
          `Possible duplicate slip detected matching TX #${possibleDup.id}. Confirm explicitly if this is a separate purchase.`,
          { existing_transaction_id: possibleDup.id }
        );
      }
    }

    // 6. Validate stock levels for EVERY item before modifying anything
    const computedChanges: Array<{
      item: (typeof itemsList)[number];
      stockDelta: number;
      previousStock: number;
      updatedStock: number;
    }> = [];

    for (const item of itemsList) {
      let stockDelta = 0;
      if (parsed.transaction_type === 'PURCHASE' || parsed.transaction_type === 'CUSTOMER_RETURN') {
        stockDelta = item.base_qty;
      } else if (parsed.transaction_type === 'SALE' || parsed.transaction_type === 'SUPPLIER_RETURN') {
        stockDelta = -item.base_qty;
      } else if (parsed.transaction_type === 'ADJUSTMENT') {
        stockDelta = item.base_qty;
        if (stockDelta === 0) {
          throw new TransactionError(400, 'INVALID_QUANTITY', `Net adjustment for "${item.product_name}" cannot be zero.`);
        }
      }

      const previousStock = item.current_stock;
      const updatedStock = previousStock + stockDelta;
      if (updatedStock < 0) {
        const avail = formatBaseQuantity(previousStock, item.base_unit).display;
        const req = formatBaseQuantity(Math.abs(stockDelta), item.base_unit).display;
        throw new TransactionError(
          400,
          'NEGATIVE_STOCK_PREVENTED',
          `Insufficient stock for "${item.product_name}". Available: ${avail}, requested reduction: ${req}.`
        );
      }

      computedChanges.push({
        item,
        stockDelta,
        previousStock,
        updatedStock,
      });
    }

    if (parsed.effective_date && !isValidIsoDate(parsed.effective_date)) {
      throw new TransactionError(400, 'INVALID_DATE', 'effective_date must be YYYY-MM-DD');
    }
    const logicalDate = getLogicalDate(db, activeMode, parsed.shop_id);
    const effectiveDate = parsed.effective_date || logicalDate;
    if (activeMode === 'LIVE' && effectiveDate > logicalDate) {
      throw new TransactionError(400, 'INVALID_DATE', 'The transaction date cannot be in the future.');
    }
    const createdAt = new Date().toISOString();

    // 7. Atomic SQLite commit
    const txId = db.transaction(() => {
      const txInfo = db
        .prepare(
          `INSERT INTO transactions
           (shop_id, transaction_type, source, channel, idempotency_key, payload_hash, supplier, invoice_number, document_hash, normalized_fingerprint, original_input, reason, reverses_transaction_id, status, effective_date, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 'COMMITTED', ?, ?)`
        )
        .run(
          parsed.shop_id,
          parsed.transaction_type,
          parsed.source,
          parsed.channel,
          parsed.idempotency_key,
          payloadHash,
          parsed.supplier ?? null,
          parsed.invoice_number ?? null,
          parsed.document_hash ?? null,
          normalizedFingerprint,
          parsed.original_input ?? null,
          parsed.reason ?? null,
          effectiveDate,
          createdAt
        );
      const insertedTxId = Number(txInfo.lastInsertRowid);
      if (parsed.document_date || parsed.document_total != null) {
        db.prepare('UPDATE transactions SET document_date = ?, document_total_paise = ? WHERE id = ?')
          .run(parsed.document_date ?? null, parsed.document_total == null ? null : Math.round(parsed.document_total * 100), insertedTxId);
      }


      const insertTxItem = db.prepare(
        `INSERT INTO transaction_items
         (transaction_id, product_id, quantity, unit, previous_stock, updated_stock, rate, amount)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      );
      const updateStock = db.prepare(
        'UPDATE products SET current_stock = ?, updated_at = ? WHERE id = ?'
      );
      const insertSale = db.prepare(
        `INSERT INTO sales_history (shop_id, product_id, transaction_id, sale_date, quantity, synthetic, amount_paise)
         VALUES (?, ?, ?, ?, ?, 0, ?)`
      );

      for (const ch of computedChanges) {
        insertTxItem.run(
          insertedTxId,
          ch.item.product_id,
          ch.item.base_qty,
          ch.item.unit,
          ch.previousStock,
          ch.updatedStock,
          ch.item.rate,
          ch.item.amount
        );
        updateStock.run(ch.updatedStock, createdAt, ch.item.product_id);

        if (parsed.transaction_type === 'SALE') {
          insertSale.run(parsed.shop_id, ch.item.product_id, insertedTxId, effectiveDate, ch.item.base_qty, ch.item.amount === null ? null : Math.round(ch.item.amount * 100));
        } else if (parsed.transaction_type === 'CUSTOMER_RETURN') {
          // Customer return offsets recorded sales without counting as a new sale
          insertSale.run(parsed.shop_id, ch.item.product_id, insertedTxId, effectiveDate, -ch.item.base_qty, ch.item.amount === null ? null : -Math.round(ch.item.amount * 100));
        }
      }

      if (['SALE', 'CUSTOMER_RETURN'].includes(parsed.transaction_type)) db.prepare(
        `INSERT INTO data_coverage (shop_id, date, status, basis, closed_at, notes)
         VALUES (?, ?, 'PARTIAL', 'AUTO_ACTIVITY', NULL, 'Sales activity recorded')
         ON CONFLICT(shop_id, date) DO UPDATE SET status = 'PARTIAL', closed_at = NULL
         WHERE data_coverage.status IN ('CONFIRMED_ZERO', 'MISSING')`
      ).run(parsed.shop_id, effectiveDate);

      if (parsed.preview_token) {
        db.prepare("UPDATE pending_commands SET status = 'CONFIRMED' WHERE token = ?").run(parsed.preview_token);
      }

      return insertedTxId;
    })();

    return {
      ok: true,
      mode: activeMode,
      idempotent_replay: false,
      transaction: {
        id: txId,
        transaction_type: parsed.transaction_type,
        source: parsed.source,
        channel: parsed.channel,
        status: 'COMMITTED',
        effective_date: effectiveDate,
        created_at: createdAt,
        supplier: parsed.supplier ?? null,
        invoice_number: parsed.invoice_number ?? null,
        items: computedChanges.map((ch) => ({
          product_id: ch.item.product_id,
          product_name: ch.item.product_name,
          hindi_name: ch.item.hindi_name,
          quantity: ch.item.base_qty,
          unit: ch.item.unit,
          base_unit: ch.item.base_unit,
          previous_stock: ch.previousStock,
          updated_stock: ch.updatedStock,
          display_quantity: formatBaseQuantity(Math.abs(ch.item.base_qty), ch.item.base_unit).display,
          display_updated_stock: formatBaseQuantity(ch.updatedStock, ch.item.base_unit).display,
        })),
      },
      warnings,
    };
  });
}

export function reverseTransaction(
  transactionId: number,
  reason = 'User requested undo',
  explicitMode?: AppMode
): CommitResult {
  const activeMode = explicitMode ?? dbManager.getMode();

  return dbManager.withJobLock(() => {
    const db = dbManager.getDb(activeMode);

    const orig = db
      .prepare('SELECT * FROM transactions WHERE id = ?')
      .get(transactionId) as
      | {
          id: number;
          shop_id: number;
          transaction_type: TransactionType;
          status: string;
          effective_date: string;
        }
      | undefined;

    if (!orig) {
      throw new TransactionError(404, 'TRANSACTION_NOT_FOUND', `Transaction #${transactionId} not found.`);
    }
    if (orig.transaction_type === 'REVERSAL') {
      throw new TransactionError(
        400,
        'CANNOT_REVERSE_REVERSAL',
        'A reversal transaction cannot be reversed. Create a new corrective transaction instead.'
      );
    }
    if (orig.status === 'REVERSED') {
      throw new TransactionError(
        409,
        'ALREADY_REVERSED',
        `Transaction #${transactionId} has already been reversed.`
      );
    }

    const origItems = db
      .prepare(
        `SELECT ti.*, p.name as product_name, p.hindi_name, p.base_unit, p.current_stock
         FROM transaction_items ti
         JOIN products p ON p.id = ti.product_id
         WHERE ti.transaction_id = ?`
      )
      .all(transactionId) as Array<{
      product_id: number;
      product_name: string;
      hindi_name: string | null;
      base_unit: BaseUnit;
      current_stock: number;
      quantity: number;
      unit: string;
    }>;

    if (origItems.length === 0) {
      throw new TransactionError(400, 'EMPTY_TRANSACTION', 'Cannot reverse a transaction with no items.');
    }

    const changes: Array<{
      item: (typeof origItems)[number];
      reverseDelta: number;
      previousStock: number;
      updatedStock: number;
    }> = [];

    for (const item of origItems) {
      let originalStockDelta = 0;
      if (orig.transaction_type === 'PURCHASE' || orig.transaction_type === 'CUSTOMER_RETURN') {
        originalStockDelta = item.quantity;
      } else if (orig.transaction_type === 'SALE' || orig.transaction_type === 'SUPPLIER_RETURN') {
        originalStockDelta = -item.quantity;
      } else if (orig.transaction_type === 'ADJUSTMENT') {
        originalStockDelta = item.quantity;
      }

      const reverseDelta = -originalStockDelta;
      const previousStock = item.current_stock;
      const updatedStock = previousStock + reverseDelta;

      if (updatedStock < 0) {
        const avail = formatBaseQuantity(previousStock, item.base_unit).display;
        const needed = formatBaseQuantity(Math.abs(reverseDelta), item.base_unit).display;
        throw new TransactionError(
          400,
          'REVERSAL_NEGATIVE_STOCK',
          `Cannot undo TX #${transactionId} because "${item.product_name}" would drop below zero (current: ${avail}, reversal deduction: ${needed}).`
        );
      }

      changes.push({ item, reverseDelta, previousStock, updatedStock });
    }

    const effectiveDate = getLogicalDate(db, activeMode, orig.shop_id);
    const createdAt = new Date().toISOString();
    const idempotencyKey = `rev_${transactionId}_${crypto.randomUUID()}`;
    const payloadHash = crypto.createHash('sha256').update(`REVERSAL:${transactionId}:${reason}`).digest('hex');

    const revTxId = db.transaction(() => {
      db.prepare("UPDATE transactions SET status = 'REVERSED' WHERE id = ?").run(transactionId);

      const revInfo = db
        .prepare(
          `INSERT INTO transactions
           (shop_id, transaction_type, source, channel, idempotency_key, payload_hash, supplier, invoice_number, document_hash, normalized_fingerprint, original_input, reason, reverses_transaction_id, status, effective_date, created_at)
           VALUES (?, 'REVERSAL', 'undo', 'website', ?, ?, NULL, NULL, NULL, NULL, ?, ?, ?, 'COMMITTED', ?, ?)`
        )
        .run(
          orig.shop_id,
          idempotencyKey,
          payloadHash,
          `Reversal of TX #${transactionId}`,
          reason,
          transactionId,
          effectiveDate,
          createdAt
        );
      const insertedRevId = Number(revInfo.lastInsertRowid);

      const insertItem = db.prepare(
        `INSERT INTO transaction_items
         (transaction_id, product_id, quantity, unit, previous_stock, updated_stock, rate, amount)
         VALUES (?, ?, ?, ?, ?, ?, NULL, NULL)`
      );
      const updateStock = db.prepare('UPDATE products SET current_stock = ?, updated_at = ? WHERE id = ?');
      const insertSaleCorrection = db.prepare(
        `INSERT INTO sales_history (shop_id, product_id, transaction_id, sale_date, quantity, synthetic, amount_paise)
         VALUES (?, ?, ?, ?, ?, 0, ?)`
      );

      const originalSale = db.prepare('SELECT amount_paise FROM sales_history WHERE transaction_id = ? AND product_id = ?');
      for (const ch of changes) {
        const originalAmount = (originalSale.get(transactionId, ch.item.product_id) as
          { amount_paise: number | null } | undefined)?.amount_paise;
        const reverseAmount = originalAmount == null ? null : -originalAmount;
        insertItem.run(
          insertedRevId,
          ch.item.product_id,
          ch.reverseDelta,
          ch.item.unit,
          ch.previousStock,
          ch.updatedStock
        );
        updateStock.run(ch.updatedStock, createdAt, ch.item.product_id);

        // Apply sales history correction to the original effective sales date
        if (orig.transaction_type === 'SALE') {
          insertSaleCorrection.run(
            orig.shop_id,
            ch.item.product_id,
            insertedRevId,
            orig.effective_date,
            -ch.item.quantity,
            reverseAmount
          );
        } else if (orig.transaction_type === 'CUSTOMER_RETURN') {
          insertSaleCorrection.run(
            orig.shop_id,
            ch.item.product_id,
            insertedRevId,
            orig.effective_date,
            ch.item.quantity,
            reverseAmount
          );
        }
      }

      return insertedRevId;
    })();

    return {
      ok: true,
      mode: activeMode,
      idempotent_replay: false,
      transaction: {
        id: revTxId,
        transaction_type: 'REVERSAL',
        source: 'undo',
        channel: 'website',
        status: 'COMMITTED',
        effective_date: effectiveDate,
        created_at: createdAt,
        supplier: null,
        invoice_number: null,
        items: changes.map((ch) => ({
          product_id: ch.item.product_id,
          product_name: ch.item.product_name,
          hindi_name: ch.item.hindi_name,
          quantity: ch.reverseDelta,
          unit: ch.item.unit,
          base_unit: ch.item.base_unit,
          previous_stock: ch.previousStock,
          updated_stock: ch.updatedStock,
          display_quantity: formatBaseQuantity(Math.abs(ch.reverseDelta), ch.item.base_unit).display,
          display_updated_stock: formatBaseQuantity(ch.updatedStock, ch.item.base_unit).display,
        })),
      },
      warnings: [],
    };
  });
}

export function closeSalesDay(
  shopId: number,
  targetDate?: string,
  notes?: string,
  explicitMode?: AppMode
): { ok: true; mode: AppMode; date: string; status: 'COMPLETE'; previous_status: string | null } {
  const activeMode = explicitMode ?? dbManager.getMode();
  const db = dbManager.getDb(activeMode);
  const date = targetDate || getLogicalDate(db, activeMode, shopId);
  const now = new Date().toISOString();

  const prev = db
    .prepare('SELECT status, basis FROM data_coverage WHERE shop_id = ? AND date = ?')
    .get(shopId, date) as { status: string; basis: string } | undefined;

  const auditNote = prev?.status === 'COMPLETE'
    ? `Re-confirmed/corrected by shopkeeper (${now})${notes ? `: ${notes}` : ''}`
    : notes || 'Confirmed by shopkeeper ("आज की सारी बिक्री दर्ज हो गई है")';

  db.prepare(
    `INSERT INTO data_coverage (shop_id, date, status, basis, closed_at, notes)
     VALUES (?, ?, 'COMPLETE', 'SHOPKEEPER_CONFIRMED', ?, ?)
     ON CONFLICT(shop_id, date) DO UPDATE SET
       status = 'COMPLETE',
       basis = 'SHOPKEEPER_CONFIRMED',
       closed_at = excluded.closed_at,
       notes = excluded.notes`
  ).run(shopId, date, now, auditNote);

  return {
    ok: true,
    mode: activeMode,
    date,
    status: 'COMPLETE',
    previous_status: prev?.status ?? null,
  };
}

export function applyPhysicalStockCount(params: {
  mode: AppMode;
  shopId?: number;
  productId: number;
  countedQty: number;
  unit: string;
  notes?: string;
  idempotencyKey: string;
}) {
  const shopId = params.shopId ?? 1;
  if (!Number.isFinite(params.countedQty) || params.countedQty < 0) {
    throw new TransactionError(400, 'INVALID_QUANTITY', 'Counted quantity cannot be negative.');
  }
  const db = dbManager.getDb(params.mode);
  const prod = db
    .prepare('SELECT id, name, base_unit, current_stock, unit_conversions_json FROM products WHERE id = ? AND shop_id = ?')
    .get(params.productId, shopId) as
    | { id: number; name: string; base_unit: BaseUnit; current_stock: number; unit_conversions_json: string }
    | undefined;
  if (!prod) {
    throw new TransactionError(404, 'PRODUCT_NOT_FOUND', 'Product not found.');
  }

  let countedBase = 0;
  if (params.countedQty > 0) {
    const conv = convertToBaseUnits(params.countedQty, params.unit, prod.base_unit, prod.unit_conversions_json);
    if (!conv.ok) throw new TransactionError(400, 'INVALID_UNIT_OR_PRECISION', conv.error);
    countedBase = conv.baseQty;
  }

  const diffBase = countedBase - prod.current_stock;
  if (diffBase === 0) {
    return {
      ok: true,
      mode: params.mode,
      no_change: true,
      product_id: prod.id,
      difference_display: formatBaseQuantity(0, prod.base_unit).display,
    };
  }

  const res = commitInventoryTransaction(
    {
      mode: params.mode,
      shop_id: shopId,
      transaction_type: 'ADJUSTMENT',
      source: 'physical_count',
      channel: 'website',
      idempotency_key: params.idempotencyKey,
      reason: `Physical stock count (${formatBaseQuantity(prod.current_stock, prod.base_unit).display} → ${formatBaseQuantity(countedBase, prod.base_unit).display})${params.notes ? `: ${params.notes}` : ''}`,
      items: [
        {
          product_id: prod.id,
          qty: diffBase,
          unit: prod.base_unit,
        },
      ],
      confirm_duplicate: true,
    },
    params.mode
  );

  return {
    ...res,
    no_change: false,
    difference_base: diffBase,
  };
}

export function setupOpeningStock(params: {
  mode: AppMode;
  shopId?: number;
  baselineDate: string;
  entries: Array<{ product_id: number; qty: number; unit: string }>;
}) {
  const shopId = params.shopId ?? 1;
  if (!isValidIsoDate(params.baselineDate)) {
    throw new TransactionError(400, 'INVALID_DATE', 'Baseline date must be YYYY-MM-DD.');
  }
  return dbManager.withJobLock(() => {
    const db = dbManager.getDb(params.mode);
    if (params.mode === 'LIVE' && params.baselineDate > getLogicalDate(db, params.mode, shopId)) {
      throw new TransactionError(400, 'INVALID_DATE', 'The opening stock date cannot be in the future.');
    }
    const now = new Date().toISOString();
    const getProd = db.prepare('SELECT id, name, base_unit, opening_stock_verified_date, unit_conversions_json FROM products WHERE id = ? AND shop_id = ? AND is_archived = 0');
    const updateProd = db.prepare(
      'UPDATE products SET opening_stock = ?, current_stock = ?, updated_at = ?, opening_stock_verified_date = ? WHERE id = ?'
    );

    const updated: Array<{ product_id: number; name: string; display_stock: string }> = [];

    db.transaction(() => {
      if (new Set(params.entries.map((entry) => entry.product_id)).size !== params.entries.length) {
        throw new TransactionError(400, 'DUPLICATE_PRODUCT', 'Enter one opening quantity per product.');
      }
      for (const entry of params.entries) {
        if (!Number.isFinite(entry.qty) || entry.qty < 0) {
          throw new TransactionError(400, 'INVALID_QUANTITY', 'Opening stock cannot be negative.');
        }
        const prod = getProd.get(entry.product_id, shopId) as
          | { id: number; name: string; base_unit: BaseUnit; opening_stock_verified_date: string | null; unit_conversions_json: string }
          | undefined;
        if (!prod) {
          throw new TransactionError(404, 'PRODUCT_NOT_FOUND', `Product #${entry.product_id} not found.`);
        }
        if (params.mode === 'LIVE') {
          const recordedActivity = db.prepare(`
            SELECT 1 FROM transaction_items WHERE product_id = ?
            UNION ALL SELECT 1 FROM sales_history WHERE product_id = ? LIMIT 1
          `).get(prod.id, prod.id);
          if (recordedActivity || prod.opening_stock_verified_date) {
            throw new TransactionError(409, 'OPENING_STOCK_LOCKED',
              `Opening stock for ${prod.name} is already set or has recorded activity. Use a physical stock count for corrections.`);
          }
        }
        let baseQty = 0;
        if (entry.qty > 0) {
          const conv = convertToBaseUnits(entry.qty, entry.unit, prod.base_unit, prod.unit_conversions_json);
          if (!conv.ok) throw new TransactionError(400, 'INVALID_UNIT_OR_PRECISION', conv.error);
          baseQty = conv.baseQty;
        }
        updateProd.run(baseQty, baseQty, now, params.baselineDate, prod.id);
        updated.push({
          product_id: prod.id,
          name: prod.name,
          display_stock: formatBaseQuantity(baseQty, prod.base_unit).display,
        });
      }

      db.prepare(
        `INSERT INTO settings (shop_id, key, value) VALUES (?, 'inventory_baseline_date', ?)
         ON CONFLICT(shop_id, key) DO UPDATE SET value = excluded.value`
      ).run(shopId, params.baselineDate);
    })();

    return {
      ok: true,
      mode: params.mode,
      baseline_date: params.baselineDate,
      updated,
    };
  });
}
