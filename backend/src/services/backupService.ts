import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import { AppMode, config } from '../config/env.js';
import { dbManager } from '../database/db.js';
import { runMigrations } from '../database/migrations.js';

export interface BackupMetadata {
  filename: string;
  mode: AppMode;
  size_bytes: number;
  created_at: string;
}

export async function createDatabaseBackup(mode: AppMode = dbManager.getMode()): Promise<BackupMetadata> {
  return dbManager.withAsyncJobLock(async () => {
    fs.mkdirSync(config.backupDir, { recursive: true });
    const db = dbManager.getDb(mode);
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const filename = `kirana.${mode.toLowerCase()}.${stamp}.db`;
    const destPath = path.join(config.backupDir, filename);

    // WAL-safe SQLite online backup API
    await db.backup(destPath);

    // Verify integrity of newly created backup
    const checkDb = new Database(destPath, { readonly: true });
    try {
      const row = checkDb.prepare('PRAGMA integrity_check').get() as { integrity_check: string };
      if (row.integrity_check !== 'ok') {
        throw new Error(`Backup integrity check failed: ${row.integrity_check}`);
      }
    } finally {
      checkDb.close();
    }

    const stat = fs.statSync(destPath);
    return {
      filename,
      mode,
      size_bytes: stat.size,
      created_at: new Date().toISOString(),
    };
  });
}

export function listDatabaseBackups(): BackupMetadata[] {
  fs.mkdirSync(config.backupDir, { recursive: true });
  const files = fs.readdirSync(config.backupDir).filter((f) => f.endsWith('.db'));
  const results: BackupMetadata[] = [];
  for (const file of files) {
    const lower = file.toLowerCase();
    const mode: AppMode | null = lower.startsWith('kirana.demo.')
      ? 'DEMO'
      : lower.startsWith('kirana.live.')
      ? 'LIVE'
      : null;
    if (!mode) continue;
    const stat = fs.statSync(path.join(config.backupDir, file));
    results.push({
      filename: file,
      mode,
      size_bytes: stat.size,
      created_at: stat.mtime.toISOString(),
    });
  }
  return results.sort((a, b) => b.created_at.localeCompare(a.created_at));
}

export function restoreDatabaseBackup(filename: string, targetMode: AppMode): { ok: true; mode: AppMode; filename: string } {
  // Prevent path traversal
  const baseName = path.basename(filename);
  if (baseName !== filename || !baseName.endsWith('.db')) {
    throw new Error('Invalid backup filename.');
  }

  const lower = baseName.toLowerCase();
  const backupMode: AppMode | null = lower.startsWith('kirana.demo.')
    ? 'DEMO'
    : lower.startsWith('kirana.live.')
    ? 'LIVE'
    : null;

  if (!backupMode || backupMode !== targetMode) {
    const err = new Error(`Cannot restore a ${backupMode ?? 'unknown'} backup into ${targetMode} mode.`);
    (err as Error & { status?: number }).status = 409;
    throw err;
  }

  const backupPath = path.join(config.backupDir, baseName);
  if (!fs.existsSync(backupPath)) {
    const err = new Error('Backup file not found.');
    (err as Error & { status?: number }).status = 404;
    throw err;
  }

  // Validate integrity & required schema before replacing active DB
  const verifyDb = new Database(backupPath, { readonly: true });
  try {
    const integrity = verifyDb.prepare('PRAGMA integrity_check').get() as { integrity_check: string };
    if (integrity.integrity_check !== 'ok') {
      throw new Error(`Backup integrity check failed: ${integrity.integrity_check}`);
    }
    const tables = verifyDb
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all() as Array<{ name: string }>;
    const tableSet = new Set(tables.map((t) => t.name));
    if (!tableSet.has('products') || !tableSet.has('transactions') || !tableSet.has('shops')) {
      throw new Error('Backup file is missing required Kirana AI schema tables.');
    }
  } finally {
    verifyDb.close();
  }

  return dbManager.withJobLock(() => {
    const targetPath = targetMode === 'DEMO' ? config.demoDbPath : config.liveDbPath;
    dbManager.closeDb(targetMode);

    // Remove WAL/SHM sidecars if present before copying verified backup
    for (const suffix of ['', '-wal', '-shm']) {
      const p = `${targetPath}${suffix}`;
      if (fs.existsSync(p) && suffix !== '') {
        fs.unlinkSync(p);
      }
    }
    fs.copyFileSync(backupPath, targetPath);

    // Reopen and ensure migrations
    const reopened = dbManager.getDb(targetMode);
    runMigrations(reopened);
    return { ok: true, mode: targetMode, filename: baseName };
  });
}
