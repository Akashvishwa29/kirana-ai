import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { config } from '../config/env.js';
import { dbManager } from '../database/db.js';
import { ensureLiveShop, seedDemoDatabase } from '../database/seed.js';
import { createDatabaseBackup, listDatabaseBackups, restoreDatabaseBackup } from '../services/backupService.js';

describe('WAL-Safe Backup & Restore Isolation', () => {
  let tmpDir: string;
  let origBackupDir: string;

  before(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kirana-bak-'));
    origBackupDir = config.backupDir;
    config.backupDir = path.join(tmpDir, 'backups');
    dbManager.resetConnectionsForTest(
      path.join(tmpDir, 'demo.db'),
      path.join(tmpDir, 'live.db')
    );
    seedDemoDatabase(dbManager.getDemoDbOnly());
    ensureLiveShop(dbManager.getDb('LIVE'));
  });

  after(() => {
    config.backupDir = origBackupDir;
    dbManager.closeAll();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('creates WAL-safe backups, prevents cross-mode restore, and restores matching mode cleanly', async () => {
    const demoBak = await createDatabaseBackup('DEMO');
    assert.ok(demoBak.filename.startsWith('kirana.demo.'));
    assert.ok(demoBak.size_bytes > 0);

    const list = listDatabaseBackups();
    assert.equal(list.length, 1);

    // Cross-mode restore MUST fail
    assert.throws(
      () => restoreDatabaseBackup(demoBak.filename, 'LIVE'),
      (err: unknown) => err instanceof Error && err.message.includes('Cannot restore')
    );

    // Modify DEMO DB, then restore from backup and verify original state returns
    const demoDb = dbManager.getDb('DEMO');
    demoDb.prepare("UPDATE products SET current_stock = 999999 WHERE name = 'Wheat Flour'").run();
    const modified = (demoDb.prepare("SELECT current_stock FROM products WHERE name = 'Wheat Flour'").get() as { current_stock: number }).current_stock;
    assert.equal(modified, 999999);

    restoreDatabaseBackup(demoBak.filename, 'DEMO');
    const restoredDb = dbManager.getDb('DEMO');
    const restoredStock = (restoredDb.prepare("SELECT current_stock FROM products WHERE name = 'Wheat Flour'").get() as { current_stock: number }).current_stock;
    assert.equal(restoredStock, 12000);
  });
});
