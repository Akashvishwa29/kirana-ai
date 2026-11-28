import type Database from 'better-sqlite3';
import { addDays, DEFAULT_DEMO_DATE, isWeekend } from '../services/clock.js';
import { BaseUnit, normalizeTextKey } from '../normalization/normalizer.js';

export interface SeedProductDef {
  name: string;
  hindi_name: string;
  name_mr: string;
  name_gu: string;
  category: string;
  base_unit: BaseUnit;
  current_stock: number; // in base_unit
  reorder_pack_size: number; // in base_unit
  supplier_lead_days: number;
  purchase_price: number | null; // INR per display unit (kg/L/pcs)
  selling_price: number | null; // INR per display unit (kg/L/pcs)
  avg_daily_base: number; // synthetic daily demand mean in base units
  is_dead_stock?: boolean;
  aliases: string[];
}

export const DEMO_PRODUCTS: SeedProductDef[] = [
  {
    name: 'Wheat Flour',
    hindi_name: 'आटा',
    name_mr: 'गहू पीठ',
    name_gu: 'ઘઉંનો લોટ',
    category: 'Staples',
    base_unit: 'g',
    current_stock: 12000,
    reorder_pack_size: 5000,
    supplier_lead_days: 3,
    purchase_price: 34,
    selling_price: 40,
    avg_daily_base: 4000,
    aliases: ['आटा', 'Atta', 'Aata', 'गेहूं का आटा', 'Gehu ka Atta', 'Flour', 'गहू पीठ', 'कणिक', 'ઘઉંનો લોટ'],
  },
  {
    name: 'Rice',
    hindi_name: 'चावल',
    name_mr: 'तांदूळ',
    name_gu: 'ચોખા',
    category: 'Staples',
    base_unit: 'g',
    current_stock: 48000,
    reorder_pack_size: 10000,
    supplier_lead_days: 3,
    purchase_price: 48,
    selling_price: 58,
    avg_daily_base: 4500,
    aliases: ['चावल', 'Chawal', 'Basmati', 'Chaval', 'तांदूळ', 'Tandul', 'ચોખા', 'Chokha'],
  },
  {
    name: 'Sugar',
    hindi_name: 'चीनी',
    name_mr: 'साखर',
    name_gu: 'ખાંડ',
    category: 'Staples',
    base_unit: 'g',
    current_stock: 11000,
    reorder_pack_size: 5000,
    supplier_lead_days: 2,
    purchase_price: 41,
    selling_price: 46,
    avg_daily_base: 3000,
    aliases: ['चीनी', 'शक्कर', 'Chini', 'Cheeni', 'Shakkar', 'साखर', 'Sakhar', 'ખાંડ', 'Khand'],
  },
  {
    name: 'Mustard Oil',
    hindi_name: 'सरसों तेल',
    name_mr: 'मोहरी तेल',
    name_gu: 'સરસવનું તેલ',
    category: 'Oils & Ghee',
    base_unit: 'ml',
    current_stock: 3500,
    reorder_pack_size: 5000,
    supplier_lead_days: 3,
    purchase_price: 145,
    selling_price: 165,
    avg_daily_base: 1800,
    aliases: ['सरसों तेल', 'सरसों का तेल', 'Sarso Tel', 'Sarson Tel', 'Mustard Oil', 'मोहरी तेल', 'સરસવનું તેલ'],
  },
  {
    name: 'Toor Dal',
    hindi_name: 'अरहर दाल',
    name_mr: 'तूर डाळ',
    name_gu: 'તુવેર દાળ',
    category: 'Pulses',
    base_unit: 'g',
    current_stock: 16000,
    reorder_pack_size: 5000,
    supplier_lead_days: 3,
    purchase_price: 130,
    selling_price: 155,
    avg_daily_base: 1800,
    aliases: ['अरहर दाल', 'तूर दाल', 'Arhar Dal', 'Toor Dal', 'Tuvar Dal', 'तूर डाळ', 'તુવેર દાળ'],
  },
  {
    name: 'Chana Dal',
    hindi_name: 'चना दाल',
    name_mr: 'हरभरा डाळ',
    name_gu: 'ચણાની દાળ',
    category: 'Pulses',
    base_unit: 'g',
    current_stock: 14000,
    reorder_pack_size: 5000,
    supplier_lead_days: 3,
    purchase_price: 78,
    selling_price: 92,
    avg_daily_base: 1200,
    aliases: ['चना दाल', 'Chana Dal', 'हरभरा डाळ', 'ચણાની દાળ'],
  },
  {
    name: 'Salt',
    hindi_name: 'नमक',
    name_mr: 'मीठ',
    name_gu: 'મીઠું',
    category: 'Staples',
    base_unit: 'g',
    current_stock: 22000,
    reorder_pack_size: 5000,
    supplier_lead_days: 2,
    purchase_price: 20,
    selling_price: 26,
    avg_daily_base: 1500,
    aliases: ['नमक', 'Namak', 'Tata Salt', 'मीठ', 'Mith', 'મીઠું', 'Mithu'],
  },
  {
    name: 'Tea',
    hindi_name: 'चाय पत्ती',
    name_mr: 'चहा पावडर',
    name_gu: 'ચા પત્તી',
    category: 'Beverages',
    base_unit: 'g',
    current_stock: 2500,
    reorder_pack_size: 1000,
    supplier_lead_days: 3,
    purchase_price: 320,
    selling_price: 380,
    avg_daily_base: 600,
    aliases: ['चाय पत्ती', 'चाय', 'Chai Patti', 'Chai', 'Tea Leaves', 'चहा पावडर', 'ચા પત્તી'],
  },
  {
    name: 'Biscuits',
    hindi_name: 'बिस्कुट',
    name_mr: 'बिस्किटे',
    name_gu: 'બિસ્કિટ',
    category: 'Snacks',
    base_unit: 'pcs',
    current_stock: 96,
    reorder_pack_size: 24,
    supplier_lead_days: 2,
    purchase_price: 8.5,
    selling_price: 10,
    avg_daily_base: 14,
    aliases: ['बिस्कुट', 'Biscuit', 'Biscuits', 'Parle G', 'बिस्किटे', 'બિસ્કિટ'],
  },
  {
    name: 'Soap',
    hindi_name: 'साबुन',
    name_mr: 'साबण',
    name_gu: 'સાબુ',
    category: 'Personal Care',
    base_unit: 'pcs',
    current_stock: 32,
    reorder_pack_size: 12,
    supplier_lead_days: 3,
    purchase_price: 28,
    selling_price: 35,
    avg_daily_base: 6,
    aliases: ['साबुन', 'Sabun', 'Bath Soap', 'साबण', 'સાબુ'],
  },
  {
    name: 'Milk',
    hindi_name: 'दूध',
    name_mr: 'दूध',
    name_gu: 'દૂધ',
    category: 'Dairy',
    base_unit: 'ml',
    current_stock: 8000,
    reorder_pack_size: 5000,
    supplier_lead_days: 1,
    purchase_price: 54,
    selling_price: 60,
    avg_daily_base: 9000,
    aliases: ['दूध', 'Doodh', 'Dudh', 'Milk', 'દૂધ'],
  },
  {
    name: 'Poha',
    hindi_name: 'पोहा',
    name_mr: 'पोहे',
    name_gu: 'પૌઆ',
    category: 'Staples',
    base_unit: 'g',
    current_stock: 11000,
    reorder_pack_size: 5000,
    supplier_lead_days: 3,
    purchase_price: 44,
    selling_price: 54,
    avg_daily_base: 1000,
    aliases: ['पोहा', 'Poha', 'Chivda', 'पोहे', 'પૌઆ'],
  },
  {
    name: 'Besan',
    hindi_name: 'बेसन',
    name_mr: 'बेसन',
    name_gu: 'ચણાનો લોટ',
    category: 'Staples',
    base_unit: 'g',
    current_stock: 5000,
    reorder_pack_size: 5000,
    supplier_lead_days: 3,
    purchase_price: 75,
    selling_price: 90,
    avg_daily_base: 1200,
    aliases: ['बेसन', 'Besan', 'Gram Flour', 'ચણાનો લોટ'],
  },
  {
    name: 'Ghee',
    hindi_name: 'घी',
    name_mr: 'तूप',
    name_gu: 'ઘી',
    category: 'Oils & Ghee',
    base_unit: 'ml',
    current_stock: 7000,
    reorder_pack_size: 2000,
    supplier_lead_days: 4,
    purchase_price: 520,
    selling_price: 600,
    avg_daily_base: 800,
    aliases: ['घी', 'देसी घी', 'Ghee', 'Desi Ghee', 'तूप', 'ઘી'],
  },
  {
    name: 'Detergent',
    hindi_name: 'डिटर्जेंट',
    name_mr: 'डिटर्जंट पावडर',
    name_gu: 'ડિટર્જન્ટ',
    category: 'Household',
    base_unit: 'g',
    current_stock: 20000,
    reorder_pack_size: 5000,
    supplier_lead_days: 3,
    purchase_price: null,
    selling_price: null,
    avg_daily_base: 1200,
    aliases: ['डिटर्जेंट', 'सर्फ', 'Washing Powder', 'Detergent', 'Surf', 'डिटर्जंट पावडर', 'ડિટર્જન્ટ'],
  },
  {
    name: 'Turmeric',
    hindi_name: 'हल्दी',
    name_mr: 'हळद',
    name_gu: 'હળદર',
    category: 'Spices',
    base_unit: 'g',
    current_stock: 4500,
    reorder_pack_size: 1000,
    supplier_lead_days: 3,
    purchase_price: 180,
    selling_price: 220,
    avg_daily_base: 300,
    aliases: ['हल्दी', 'Haldi', 'Turmeric Powder', 'हळद', 'હળદર'],
  },
  {
    name: 'Incense Sticks',
    hindi_name: 'अगरबत्ती',
    name_mr: 'अगरबत्ती',
    name_gu: 'અગરબત્તી',
    category: 'Pooja & Misc',
    base_unit: 'pcs',
    current_stock: 48,
    reorder_pack_size: 12,
    supplier_lead_days: 4,
    purchase_price: 20,
    selling_price: 30,
    avg_daily_base: 0,
    is_dead_stock: true,
    aliases: ['अगरबत्ती', 'Agarbatti', 'Agarbati', 'અગરબત્તી'],
  },
  {
    name: 'Pickle',
    hindi_name: 'अचार',
    name_mr: 'लोणचे',
    name_gu: 'અથાણું',
    category: 'Condiments',
    base_unit: 'g',
    current_stock: 7000,
    reorder_pack_size: 1000,
    supplier_lead_days: 4,
    purchase_price: null,
    selling_price: null,
    avg_daily_base: 250,
    aliases: ['अचार', 'Achar', 'Achaar', 'Mango Pickle', 'लोणचे', 'અથાણું'],
  },
];

function createSeededRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Safely backfills regional Marathi/Gujarati product display names & aliases
 * onto existing databases without altering existing stock or transaction records.
 */
export function backfillRegionalProductNames(db: Database.Database): void {
  const getProd = db.prepare('SELECT id, name_mr, name_gu FROM products WHERE shop_id = 1 AND name = ?');
  const updateProd = db.prepare('UPDATE products SET name_mr = COALESCE(name_mr, ?), name_gu = COALESCE(name_gu, ?) WHERE id = ?');
  const insertAlias = db.prepare(
    'INSERT OR IGNORE INTO product_aliases (product_id, alias, normalized_alias, is_user_defined) VALUES (?, ?, ?, 0)'
  );

  db.transaction(() => {
    for (const def of DEMO_PRODUCTS) {
      const row = getProd.get(def.name) as { id: number; name_mr: string | null; name_gu: string | null } | undefined;
      if (!row) continue;
      if (!row.name_mr || !row.name_gu) {
        updateProd.run(def.name_mr, def.name_gu, row.id);
      }
      for (const alias of def.aliases) {
        insertAlias.run(row.id, alias, normalizeTextKey(alias));
      }
    }
  })();
}

export function ensureLiveShop(db: Database.Database): number {
  const existing = db.prepare('SELECT id FROM shops LIMIT 1').get() as { id: number } | undefined;
  if (existing) {
    backfillRegionalProductNames(db);
    return existing.id;
  }

  const now = new Date().toISOString();
  const tx = db.transaction(() => {
    const info = db
      .prepare('INSERT INTO shops (id, name, owner_name, preferred_language, created_at) VALUES (1, ?, ?, ?, ?)')
      .run('My Kirana Store', 'Shopkeeper', 'en', now);
    const shopId = Number(info.lastInsertRowid);

    const defaults: Array<[string, string]> = [
      ['safety_stock_days', '2'],
      ['festival_name', 'Normal'],
      ['festival_start', ''],
      ['festival_end', ''],
      ['festival_multiplier', '1.0'],
      ['daily_report_cron', '0 21 * * *'],
      ['default_transaction_mode', 'AUTO'],
      ['sales_source', 'local'],
      ['sales_import_mode', 'analytics_only'],
      ['inventory_baseline_date', ''],
    ];
    const stmt = db.prepare('INSERT OR IGNORE INTO settings (shop_id, key, value) VALUES (?, ?, ?)');
    for (const [k, v] of defaults) {
      stmt.run(shopId, k, v);
    }
    return shopId;
  });

  return tx();
}

/**
 * Resets and seeds ONLY the DEMO database. Technically incapable of modifying LIVE DB.
 */
export function seedDemoDatabase(demoDb: Database.Database): {
  shopId: number;
  productCount: number;
  salesRecordsCount: number;
  coverageDaysCount: number;
} {
  const rng = createSeededRng(20261105);
  const now = '2026-11-05T08:00:00.000Z';

  const result = demoDb.transaction(() => {
    demoDb.exec(`
      DELETE FROM message_logs;
      DELETE FROM pending_commands;
      DELETE FROM webhook_events;
      DELETE FROM report_logs;
      DELETE FROM daily_summaries;
      DELETE FROM sales_imports;
      DELETE FROM forecast_evaluations;
      DELETE FROM forecast_history;
      DELETE FROM sales_history;
      DELETE FROM transaction_items;
      DELETE FROM transactions;
      DELETE FROM data_coverage;
      DELETE FROM product_aliases;
      DELETE FROM products;
      DELETE FROM settings;
      DELETE FROM shops;
      DELETE FROM sqlite_sequence WHERE name IN ('shops', 'products', 'transactions', 'transaction_items', 'sales_history', 'sales_imports', 'daily_summaries');
    `);

    const shopInfo = demoDb
      .prepare('INSERT INTO shops (id, name, owner_name, preferred_language, created_at) VALUES (1, ?, ?, ?, ?)')
      .run('Sharma Kirana Store', 'Ramesh Sharma', 'en', now);
    const shopId = Number(shopInfo.lastInsertRowid);

    const settingsEntries: Array<[string, string]> = [
      ['simulated_date', DEFAULT_DEMO_DATE],
      ['festival_name', 'Diwali'],
      ['festival_start', '2026-11-05'],
      ['festival_end', '2026-11-11'],
      ['festival_multiplier', '1.5'],
      ['safety_stock_days', '2'],
      ['daily_report_cron', '0 21 * * *'],
      ['default_transaction_mode', 'AUTO'],
      ['sales_source', 'local'],
      ['sales_import_mode', 'analytics_only'],
      ['inventory_baseline_date', '2026-11-05'],
    ];
    const insertSetting = demoDb.prepare('INSERT INTO settings (shop_id, key, value) VALUES (?, ?, ?)');
    for (const [k, v] of settingsEntries) {
      insertSetting.run(shopId, k, v);
    }

    const insertProduct = demoDb.prepare(
      `INSERT INTO products
       (shop_id, name, hindi_name, name_mr, name_gu, category, base_unit, current_stock, opening_stock, reorder_pack_size, supplier_lead_days, purchase_price, selling_price, purchase_price_paise, selling_price_paise, is_archived, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`
    );
    const insertAlias = demoDb.prepare(
      'INSERT OR IGNORE INTO product_aliases (product_id, alias, normalized_alias, is_user_defined) VALUES (?, ?, ?, 0)'
    );

    const productIds: Array<{ id: number; def: SeedProductDef }> = [];
    for (const def of DEMO_PRODUCTS) {
      const pPaise = def.purchase_price !== null ? Math.round(def.purchase_price * 100) : null;
      const sPaise = def.selling_price !== null ? Math.round(def.selling_price * 100) : null;
      const info = insertProduct.run(
        shopId,
        def.name,
        def.hindi_name,
        def.name_mr,
        def.name_gu,
        def.category,
        def.base_unit,
        def.current_stock,
        def.current_stock,
        def.reorder_pack_size,
        def.supplier_lead_days,
        def.purchase_price,
        def.selling_price,
        pPaise,
        sPaise,
        now,
        now
      );
      const productId = Number(info.lastInsertRowid);
      productIds.push({ id: productId, def });
      for (const alias of def.aliases) {
        insertAlias.run(productId, alias, normalizeTextKey(alias));
      }
    }

    const insertCoverage = demoDb.prepare(
      'INSERT INTO data_coverage (shop_id, date, status, basis, closed_at, notes) VALUES (?, ?, ?, ?, ?, ?)'
    );
    const insertSale = demoDb.prepare(
      "INSERT INTO sales_history (shop_id, product_id, transaction_id, sale_date, quantity, synthetic, source) VALUES (?, ?, NULL, ?, ?, 1, 'synthetic_seed')"
    );

    let salesRecordsCount = 0;
    const totalDays = 60;

    for (let offset = totalDays; offset >= 1; offset--) {
      const saleDate = addDays(DEFAULT_DEMO_DATE, -offset);
      insertCoverage.run(shopId, saleDate, 'COMPLETE', 'SYNTHETIC_SEED', `${saleDate}T22:00:00.000Z`, 'Synthetic 60-day demo history');

      const weekendBoost = isWeekend(saleDate) ? 1.25 : 0.9;

      for (const { id, def } of productIds) {
        let qty = 0;
        if (def.is_dead_stock || def.avg_daily_base <= 0) {
          qty = 0;
        } else {
          const jitter = 0.7 + rng() * 0.6;
          if (def.avg_daily_base <= 300 && rng() < 0.35) {
            qty = 0;
          } else {
            const raw = def.avg_daily_base * weekendBoost * jitter;
            if (def.base_unit === 'pcs') {
              qty = Math.max(0, Math.round(raw));
            } else {
              const step = def.avg_daily_base >= 2000 ? 500 : 250;
              qty = Math.max(step, Math.round(raw / step) * step);
            }
          }
        }
        insertSale.run(shopId, id, saleDate, qty);
        salesRecordsCount++;
      }
    }

    return {
      shopId,
      productCount: productIds.length,
      salesRecordsCount,
      coverageDaysCount: totalDays,
    };
  })();

  return result;
}
