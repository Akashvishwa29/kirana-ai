import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import '../config/env.js';
import { commitSupabaseStock, readKiranaTable, SupabaseStockError } from '../supabase/kiranaTables.js';

const before = await Promise.all([
  readKiranaTable('kirana_demo_inventory'),
  readKiranaTable('kirana_demo_sales'),
]);
const product = before[0].find((row) =>
  typeof row.sku === 'string' && typeof row.remaining_quantity === 'number' &&
  Number.isInteger(row.remaining_quantity) && row.remaining_quantity >= 0 && row.remaining_quantity < 2147483647
);
assert.ok(product, 'An existing product with an integer stock count is required for the read-only rejection tests.');
const sku = product.sku as string;
const stock = product.remaining_quantity as number;
const matches = (code: string) => (error: unknown) => error instanceof SupabaseStockError && error.code === code;

await assert.rejects(commitSupabaseStock('PURCHASE', null, []), matches('22023'));
await assert.rejects(commitSupabaseStock('PURCHASE', null, [{ sku, quantity: 1, expected_stock: -1 }]), matches('40001'));
const receipt = { requestKey: `rejection-test:${randomUUID()}`, billKey: null };
for (let attempt = 0; attempt < 2; attempt++) {
  await assert.rejects(commitSupabaseStock('SALE', '2026-11-29', [{ sku, quantity: stock + 1, expected_stock: stock }], receipt), matches('23514'));
}

const after = await Promise.all([
  readKiranaTable('kirana_demo_inventory'),
  readKiranaTable('kirana_demo_sales'),
]);
assert.deepEqual(after, before, 'The source tables changed during the test.');
console.log('Passed: invalid purchase, stale stock, and negative-stock sale rejected and its receipt rolled back. Both tables unchanged.');
