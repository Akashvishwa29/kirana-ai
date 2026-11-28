import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import { AppMode, config } from '../config/env.js';
import { runMigrations } from './migrations.js';

class DatabaseManager {
  private demoDb: Database.Database | null = null;
  private liveDb: Database.Database | null = null;
  private demoReadOnlyDb: Database.Database | null = null;
  private liveReadOnlyDb: Database.Database | null = null;
  private currentMode: AppMode = config.initialAppMode;
  private activeJobCount = 0;

  private assertSeparateFiles(): void {
    const resolveDatabasePath = (file: string) => {
      if (fs.existsSync(file)) return fs.realpathSync(file);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      return path.join(fs.realpathSync(path.dirname(file)), path.basename(file));
    };
    const demo = resolveDatabasePath(config.demoDbPath);
    const live = resolveDatabasePath(config.liveDbPath);
    const demoStat = fs.statSync(demo, { throwIfNoEntry: false });
    const liveStat = fs.statSync(live, { throwIfNoEntry: false });
    if (demo === live || (demoStat && liveStat && demoStat.dev === liveStat.dev && demoStat.ino === liveStat.ino)) {
      throw new Error('DEMO and LIVE require separate SQLite files.');
    }
  }

  private openConnection(dbPath: string): Database.Database {
    this.assertSeparateFiles();
    const db = new Database(dbPath);
    db.pragma('foreign_keys = ON');
    db.pragma('journal_mode = WAL');
    db.pragma('busy_timeout = 5000');
    runMigrations(db);
    return db;
  }

  public getDb(mode: AppMode = this.currentMode): Database.Database {
    if (mode === 'DEMO') {
      if (!this.demoDb) {
        this.demoDb = this.openConnection(config.demoDbPath);
      }
      return this.demoDb;
    }
    if (!this.liveDb) {
      if (config.useSupabase) {
        this.liveDb = new Database(':memory:');
        this.liveDb.pragma('foreign_keys = ON');
        runMigrations(this.liveDb);
        if (fs.existsSync(config.liveDbPath)) {
          const backup = new Database(config.liveDbPath, { readonly: true, fileMustExist: true });
          try {
            const shop = backup.prepare('SELECT id,name,owner_name,preferred_language,created_at FROM shops WHERE id=1').get();
            if (shop) this.liveDb.prepare('INSERT INTO shops VALUES (@id,@name,@owner_name,@preferred_language,@created_at)').run(shop);
            for (const row of backup.prepare('SELECT key,value FROM settings WHERE shop_id=1').all()) {
              if (shop) this.liveDb.prepare('INSERT INTO settings VALUES (1,@key,@value)').run(row);
            }
          } finally { backup.close(); }
        }
      } else {
        this.liveDb = this.openConnection(config.liveDbPath);
      }
    }
    return this.liveDb;
  }

  /**
   * Returns a strictly READ-ONLY SQLite connection for the AI assistant.
   * Any write attempt (INSERT/UPDATE/DELETE) on this connection fails at the SQLite engine level.
   */
  public getReadOnlyDb(mode: AppMode = this.currentMode): Database.Database {
    // Ensure database file and migrations exist first
    this.getDb(mode);
    if (mode === 'DEMO') {
      if (!this.demoReadOnlyDb) {
        this.demoReadOnlyDb = new Database(config.demoDbPath, { readonly: true });
        this.demoReadOnlyDb.pragma('busy_timeout = 5000');
      }
      return this.demoReadOnlyDb;
    }
    if (config.useSupabase) {
      if (!this.liveReadOnlyDb) {
        this.liveReadOnlyDb = new Database(this.getDb('LIVE').serialize());
        this.liveReadOnlyDb.pragma('query_only = ON');
      }
      return this.liveReadOnlyDb;
    }
    if (!this.liveReadOnlyDb) {
      this.liveReadOnlyDb = new Database(config.liveDbPath, { readonly: true });
      this.liveReadOnlyDb.pragma('busy_timeout = 5000');
    }
    return this.liveReadOnlyDb;
  }

  public invalidateLiveReadSnapshot(): void {
    if (!config.useSupabase) return;
    this.liveReadOnlyDb?.close();
    this.liveReadOnlyDb = null;
  }

  public getDemoDbOnly(): Database.Database {
    return this.getDb('DEMO');
  }

  public getMode(): AppMode {
    return this.currentMode;
  }

  public withJobLock<T>(fn: () => T): T {
    this.activeJobCount++;
    try {
      return fn();
    } finally {
      this.activeJobCount--;
    }
  }

  public async withAsyncJobLock<T>(fn: () => Promise<T>): Promise<T> {
    this.activeJobCount++;
    try {
      return await fn();
    } finally {
      this.activeJobCount--;
    }
  }

  public isBusy(): boolean {
    return this.activeJobCount > 0;
  }

  public switchMode(nextMode: AppMode): { previousMode: AppMode; currentMode: AppMode; invalidatedPreviews: number } {
    if (this.activeJobCount > 0) {
      const err = new Error('Cannot switch database mode while a transaction or background job is in progress');
      (err as Error & { status?: number }).status = 409;
      throw err;
    }
    const previousMode = this.currentMode;
    let invalidatedPreviews = 0;
    if (previousMode !== nextMode) {
      const prevDb = this.getDb(previousMode);
      const info = prevDb
        .prepare("UPDATE pending_commands SET status = 'EXPIRED' WHERE status = 'PENDING'")
        .run();
      invalidatedPreviews = info.changes;
      this.currentMode = nextMode;
    }
    // Ensure target DB is initialized
    this.getDb(nextMode);
    return { previousMode, currentMode: this.currentMode, invalidatedPreviews };
  }

  public closeDb(mode: AppMode): void {
    if (mode === 'DEMO') {
      if (this.demoReadOnlyDb) {
        this.demoReadOnlyDb.close();
        this.demoReadOnlyDb = null;
      }
      if (this.demoDb) {
        this.demoDb.close();
        this.demoDb = null;
      }
    } else if (mode === 'LIVE') {
      if (this.liveReadOnlyDb) {
        this.liveReadOnlyDb.close();
        this.liveReadOnlyDb = null;
      }
      if (this.liveDb) {
        this.liveDb.close();
        this.liveDb = null;
      }
    }
  }

  public closeAll(): void {
    this.closeDb('DEMO');
    this.closeDb('LIVE');
  }

  public resetConnectionsForTest(demoPath?: string, livePath?: string): void {
    this.closeAll();
    if (demoPath) config.demoDbPath = demoPath;
    if (livePath) config.liveDbPath = livePath;
    this.currentMode = 'DEMO';
    this.activeJobCount = 0;
  }
}

export const dbManager = new DatabaseManager();
