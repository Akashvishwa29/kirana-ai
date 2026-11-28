import type Database from 'better-sqlite3';

interface Migration {
  version: number;
  name: string;
  sql: string;
}

const MIGRATIONS: Migration[] = [
  {
    version: 1,
    name: 'initial_schema',
    sql: `
      CREATE TABLE IF NOT EXISTS shops (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        owner_name TEXT NOT NULL,
        preferred_language TEXT NOT NULL DEFAULT 'en',
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS products (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        shop_id INTEGER NOT NULL,
        name TEXT NOT NULL,
        hindi_name TEXT,
        category TEXT NOT NULL DEFAULT 'General',
        base_unit TEXT NOT NULL CHECK (base_unit IN ('g', 'ml', 'pcs')),
        current_stock INTEGER NOT NULL DEFAULT 0 CHECK (current_stock >= 0),
        reorder_pack_size INTEGER NOT NULL DEFAULT 1 CHECK (reorder_pack_size > 0),
        supplier_lead_days INTEGER NOT NULL DEFAULT 3 CHECK (supplier_lead_days >= 0),
        purchase_price REAL CHECK (purchase_price IS NULL OR purchase_price >= 0),
        selling_price REAL CHECK (selling_price IS NULL OR selling_price >= 0),
        is_archived INTEGER NOT NULL DEFAULT 0 CHECK (is_archived IN (0, 1)),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY (shop_id) REFERENCES shops(id) ON DELETE CASCADE,
        UNIQUE (shop_id, name)
      );

      CREATE TABLE IF NOT EXISTS product_aliases (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        product_id INTEGER NOT NULL,
        alias TEXT NOT NULL,
        normalized_alias TEXT NOT NULL,
        is_user_defined INTEGER NOT NULL DEFAULT 0 CHECK (is_user_defined IN (0, 1)),
        FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE,
        UNIQUE (product_id, normalized_alias)
      );
      CREATE INDEX IF NOT EXISTS idx_product_aliases_norm ON product_aliases(normalized_alias);

      CREATE TABLE IF NOT EXISTS transactions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        shop_id INTEGER NOT NULL,
        transaction_type TEXT NOT NULL CHECK (
          transaction_type IN ('PURCHASE', 'SALE', 'SUPPLIER_RETURN', 'CUSTOMER_RETURN', 'ADJUSTMENT', 'REVERSAL')
        ),
        source TEXT NOT NULL,
        channel TEXT NOT NULL,
        idempotency_key TEXT NOT NULL UNIQUE,
        payload_hash TEXT NOT NULL,
        supplier TEXT,
        invoice_number TEXT,
        document_hash TEXT,
        normalized_fingerprint TEXT,
        original_input TEXT,
        reason TEXT,
        reverses_transaction_id INTEGER,
        status TEXT NOT NULL DEFAULT 'COMMITTED' CHECK (status IN ('COMMITTED', 'REVERSED')),
        effective_date TEXT NOT NULL,
        created_at TEXT NOT NULL,
        FOREIGN KEY (shop_id) REFERENCES shops(id) ON DELETE CASCADE,
        FOREIGN KEY (reverses_transaction_id) REFERENCES transactions(id)
      );
      CREATE INDEX IF NOT EXISTS idx_transactions_shop_date ON transactions(shop_id, effective_date);
      CREATE INDEX IF NOT EXISTS idx_transactions_doc_hash ON transactions(shop_id, document_hash);
      CREATE INDEX IF NOT EXISTS idx_transactions_fingerprint ON transactions(shop_id, normalized_fingerprint);

      CREATE TABLE IF NOT EXISTS transaction_items (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        transaction_id INTEGER NOT NULL,
        product_id INTEGER NOT NULL,
        quantity INTEGER NOT NULL,
        unit TEXT NOT NULL,
        previous_stock INTEGER NOT NULL,
        updated_stock INTEGER NOT NULL CHECK (updated_stock >= 0),
        rate REAL,
        amount REAL,
        FOREIGN KEY (transaction_id) REFERENCES transactions(id) ON DELETE CASCADE,
        FOREIGN KEY (product_id) REFERENCES products(id)
      );
      CREATE INDEX IF NOT EXISTS idx_tx_items_tx ON transaction_items(transaction_id);
      CREATE INDEX IF NOT EXISTS idx_tx_items_product ON transaction_items(product_id);

      CREATE TABLE IF NOT EXISTS sales_history (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        shop_id INTEGER NOT NULL,
        product_id INTEGER NOT NULL,
        transaction_id INTEGER,
        sale_date TEXT NOT NULL,
        quantity INTEGER NOT NULL,
        synthetic INTEGER NOT NULL DEFAULT 0 CHECK (synthetic IN (0, 1)),
        FOREIGN KEY (shop_id) REFERENCES shops(id) ON DELETE CASCADE,
        FOREIGN KEY (product_id) REFERENCES products(id),
        FOREIGN KEY (transaction_id) REFERENCES transactions(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_sales_history_lookup ON sales_history(shop_id, product_id, sale_date);

      CREATE TABLE IF NOT EXISTS data_coverage (
        shop_id INTEGER NOT NULL,
        date TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('COMPLETE', 'PARTIAL')),
        basis TEXT NOT NULL,
        closed_at TEXT,
        notes TEXT,
        PRIMARY KEY (shop_id, date),
        FOREIGN KEY (shop_id) REFERENCES shops(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS forecast_history (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        shop_id INTEGER NOT NULL,
        product_id INTEGER NOT NULL,
        forecast_date TEXT NOT NULL,
        method TEXT NOT NULL,
        average_daily_sales REAL NOT NULL,
        adjusted_daily_sales REAL NOT NULL,
        forecast_horizon INTEGER NOT NULL,
        predicted_demand REAL NOT NULL,
        days_remaining REAL,
        recommended_order INTEGER NOT NULL,
        season_multiplier REAL NOT NULL,
        stock_status TEXT NOT NULL CHECK (
          stock_status IN ('CRITICAL', 'REORDER', 'HEALTHY', 'DEAD_STOCK', 'INSUFFICIENT_DATA')
        ),
        created_at TEXT NOT NULL,
        FOREIGN KEY (shop_id) REFERENCES shops(id) ON DELETE CASCADE,
        FOREIGN KEY (product_id) REFERENCES products(id)
      );
      CREATE INDEX IF NOT EXISTS idx_forecast_history_lookup ON forecast_history(shop_id, forecast_date, created_at);

      CREATE TABLE IF NOT EXISTS forecast_evaluations (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        run_at TEXT NOT NULL,
        method TEXT NOT NULL,
        fold_count INTEGER NOT NULL,
        mae REAL,
        wape REAL,
        scope TEXT NOT NULL,
        notes TEXT
      );

      CREATE TABLE IF NOT EXISTS settings (
        shop_id INTEGER NOT NULL,
        key TEXT NOT NULL,
        value TEXT NOT NULL,
        PRIMARY KEY (shop_id, key),
        FOREIGN KEY (shop_id) REFERENCES shops(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS report_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        shop_id INTEGER NOT NULL,
        report_date TEXT NOT NULL,
        report_type TEXT NOT NULL DEFAULT 'MANUAL' CHECK (report_type IN ('SCHEDULED', 'MANUAL')),
        generated_at TEXT NOT NULL,
        delivery_status TEXT NOT NULL,
        content TEXT,
        FOREIGN KEY (shop_id) REFERENCES shops(id) ON DELETE CASCADE
      );
      CREATE UNIQUE INDEX IF NOT EXISTS idx_report_logs_unique_scheduled
        ON report_logs(shop_id, report_date) WHERE report_type = 'SCHEDULED';

      CREATE TABLE IF NOT EXISTS message_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        shop_id INTEGER NOT NULL,
        channel TEXT NOT NULL,
        direction TEXT NOT NULL CHECK (direction IN ('INBOUND', 'OUTBOUND')),
        sender_id TEXT,
        recipient_id TEXT,
        external_message_id TEXT,
        message_type TEXT NOT NULL,
        body TEXT,
        media_id TEXT,
        status TEXT NOT NULL,
        error TEXT,
        created_at TEXT NOT NULL,
        FOREIGN KEY (shop_id) REFERENCES shops(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_message_logs_external ON message_logs(external_message_id);

      CREATE TABLE IF NOT EXISTS pending_commands (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        token TEXT NOT NULL UNIQUE,
        shop_id INTEGER NOT NULL,
        mode TEXT NOT NULL CHECK (mode IN ('DEMO', 'LIVE')),
        channel TEXT NOT NULL,
        sender_id TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'CONFIRMED', 'CANCELLED', 'EXPIRED')),
        expires_at TEXT NOT NULL,
        created_at TEXT NOT NULL,
        FOREIGN KEY (shop_id) REFERENCES shops(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_pending_commands_lookup ON pending_commands(mode, channel, sender_id, status);

      CREATE TABLE IF NOT EXISTS webhook_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        event_id TEXT NOT NULL UNIQUE,
        event_type TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'PROCESSED', 'FAILED')),
        error TEXT,
        created_at TEXT NOT NULL,
        processed_at TEXT
      );
    `,
  },
  {
    version: 2,
    name: 'v7_sales_integration_and_multilingual',
    sql: `
      -- Multilingual product display columns & integer paise monetary columns & opening stock baseline
      ALTER TABLE products ADD COLUMN name_mr TEXT;
      ALTER TABLE products ADD COLUMN name_gu TEXT;
      ALTER TABLE products ADD COLUMN opening_stock INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE products ADD COLUMN purchase_price_paise INTEGER;
      ALTER TABLE products ADD COLUMN selling_price_paise INTEGER;

      UPDATE products
      SET purchase_price_paise = CASE WHEN purchase_price IS NOT NULL THEN CAST(ROUND(purchase_price * 100) AS INTEGER) ELSE NULL END,
          selling_price_paise = CASE WHEN selling_price IS NOT NULL THEN CAST(ROUND(selling_price * 100) AS INTEGER) ELSE NULL END,
          opening_stock = current_stock;

      -- Extend sales_history for external/CSV imports, deduplication, and paise amounts
      ALTER TABLE sales_history ADD COLUMN source TEXT NOT NULL DEFAULT 'local';
      ALTER TABLE sales_history ADD COLUMN external_tx_id TEXT;
      ALTER TABLE sales_history ADD COLUMN amount_paise INTEGER;
      ALTER TABLE sales_history ADD COLUMN import_id INTEGER;

      CREATE UNIQUE INDEX IF NOT EXISTS idx_sales_history_ext_tx
        ON sales_history(shop_id, source, external_tx_id) WHERE external_tx_id IS NOT NULL;
      CREATE INDEX IF NOT EXISTS idx_sales_history_source_date
        ON sales_history(shop_id, source, sale_date, product_id);

      -- Safely migrate data_coverage to support COMPLETE, PARTIAL, MISSING, CONFIRMED_ZERO
      CREATE TABLE data_coverage_v2 (
        shop_id INTEGER NOT NULL,
        date TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('COMPLETE', 'PARTIAL', 'MISSING', 'CONFIRMED_ZERO')),
        basis TEXT NOT NULL,
        closed_at TEXT,
        notes TEXT,
        PRIMARY KEY (shop_id, date),
        FOREIGN KEY (shop_id) REFERENCES shops(id) ON DELETE CASCADE
      );
      INSERT INTO data_coverage_v2 (shop_id, date, status, basis, closed_at, notes)
      SELECT shop_id, date, status, basis, closed_at, notes FROM data_coverage;
      DROP TABLE data_coverage;
      ALTER TABLE data_coverage_v2 RENAME TO data_coverage;

      -- Sales import audit log table
      CREATE TABLE IF NOT EXISTS sales_imports (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        shop_id INTEGER NOT NULL,
        source TEXT NOT NULL,
        filename TEXT,
        file_hash TEXT NOT NULL,
        import_mode TEXT NOT NULL CHECK (import_mode IN ('analytics_only', 'inventory_affecting')),
        records_total INTEGER NOT NULL DEFAULT 0,
        records_inserted INTEGER NOT NULL DEFAULT 0,
        records_updated INTEGER NOT NULL DEFAULT 0,
        records_skipped INTEGER NOT NULL DEFAULT 0,
        deducted_from_stock INTEGER NOT NULL DEFAULT 0 CHECK (deducted_from_stock IN (0, 1)),
        status TEXT NOT NULL DEFAULT 'COMPLETED' CHECK (status IN ('COMPLETED', 'FAILED', 'DUPLICATE')),
        error TEXT,
        created_at TEXT NOT NULL,
        FOREIGN KEY (shop_id) REFERENCES shops(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_sales_imports_hash ON sales_imports(shop_id, file_hash);

      -- Persistent daily business summaries table
      CREATE TABLE IF NOT EXISTS daily_summaries (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        shop_id INTEGER NOT NULL,
        business_date TEXT NOT NULL,
        distinct_products_sold INTEGER NOT NULL DEFAULT 0,
        data_completeness TEXT NOT NULL,
        summary_json TEXT NOT NULL,
        generated_at TEXT NOT NULL,
        FOREIGN KEY (shop_id) REFERENCES shops(id) ON DELETE CASCADE,
        UNIQUE (shop_id, business_date)
      );

      -- Default daily report time to 21:00 (9:00 PM IST) for V7
      UPDATE settings SET value = '0 21 * * *' WHERE key = 'daily_report_cron' AND value = '0 8 * * *';
    `,
  },
  {
    version: 3,
    name: 'whatsapp_delivery_tracking',
    sql: `
      ALTER TABLE report_logs ADD COLUMN external_message_id TEXT;
      ALTER TABLE report_logs ADD COLUMN recipient TEXT;
      ALTER TABLE report_logs ADD COLUMN delivery_mode TEXT NOT NULL DEFAULT 'text';
      ALTER TABLE report_logs ADD COLUMN template_name TEXT;
      ALTER TABLE report_logs ADD COLUMN error_code TEXT;
      ALTER TABLE report_logs ADD COLUMN error_message TEXT;
      ALTER TABLE report_logs ADD COLUMN retry_count INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE report_logs ADD COLUMN last_attempt_at TEXT;
      ALTER TABLE report_logs ADD COLUMN status_updated_at TEXT;
      CREATE INDEX IF NOT EXISTS idx_report_logs_ext_msg ON report_logs(external_message_id);
    `,
  },
  {
    version: 4,
    name: 'whatsapp_delivery_evidence_and_window',
    sql: `
      CREATE TABLE whatsapp_delivery_events (
        message_id TEXT PRIMARY KEY,
        status TEXT NOT NULL,
        status_rank INTEGER NOT NULL,
        error_code TEXT,
        error_message TEXT,
        received_at TEXT NOT NULL
      );
      CREATE TABLE whatsapp_inbound_windows (
        sender_id TEXT PRIMARY KEY,
        message_timestamp INTEGER NOT NULL
      );
      UPDATE report_logs SET delivery_status = 'ACCEPTED'
        WHERE delivery_status = 'SENT' AND external_message_id IS NOT NULL;
      UPDATE message_logs SET status = 'ACCEPTED'
        WHERE channel = 'whatsapp' AND direction = 'OUTBOUND' AND status = 'SENT' AND external_message_id IS NOT NULL;
    `,
  },
  {
    version: 5,
    name: 'whatsapp_webhook_work_queue',
    sql: `
      ALTER TABLE webhook_events ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE webhook_events ADD COLUMN next_attempt_at TEXT;
      CREATE INDEX idx_webhook_pending ON webhook_events(status, next_attempt_at, id);
    `,
  },
  {
    version: 6,
    name: 'verified_opening_stock',
    sql: 'ALTER TABLE products ADD COLUMN opening_stock_verified_date TEXT;',
  },
  {
    version: 7,
    name: 'product_unit_conversions',
    sql: "ALTER TABLE products ADD COLUMN unit_conversions_json TEXT NOT NULL DEFAULT '{}';",
  },
  {
    version: 8,
    name: 'supplier_bill_metadata',
    sql: `
      ALTER TABLE transactions ADD COLUMN document_date TEXT;
      ALTER TABLE transactions ADD COLUMN document_total_paise INTEGER;
    `,
  },
];

export function runMigrations(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TEXT NOT NULL
    );
  `);

  const appliedRows = db.prepare('SELECT version FROM schema_migrations').all() as Array<{ version: number }>;
  const applied = new Set(appliedRows.map((r) => r.version));

  for (const migration of MIGRATIONS) {
    if (!applied.has(migration.version)) {
      const tx = db.transaction(() => {
        db.exec(migration.sql);
        db.prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)').run(
          migration.version,
          migration.name,
          new Date().toISOString()
        );
      });
      tx();
    }
  }
}
