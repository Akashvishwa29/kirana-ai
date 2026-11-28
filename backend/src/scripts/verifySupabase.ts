import '../config/env.js';
import { readKiranaTable } from '../supabase/kiranaTables.js';

try {
  const [inventory, sales] = await Promise.all([
    readKiranaTable('kirana_demo_inventory'),
    readKiranaTable('kirana_demo_sales'),
  ]);
  const skus = new Set(inventory.map((row) => row.sku));
  const salesKeys = new Set(sales.map((row) => JSON.stringify([row.sale_date, row.sku])));
  if (skus.size !== inventory.length || salesKeys.size !== sales.length ||
      sales.some((row) => !skus.has(row.sku))) {
    throw new Error('The Supabase snapshot did not match the existing key relationships.');
  }
  console.log({ inventoryRows: inventory.length, salesRows: sales.length, keysVerified: true });
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Supabase verification failed.');
  process.exitCode = 1;
}
