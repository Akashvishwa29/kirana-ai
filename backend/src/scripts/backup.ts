import { dbManager } from '../database/db.js';
import { createDatabaseBackup } from '../services/backupService.js';

const mode = dbManager.getMode();
createDatabaseBackup(mode)
  .then((res) => {
    console.log('Created backup:', res);
    dbManager.closeAll();
  })
  .catch((err) => {
    console.error('Backup failed:', err);
    dbManager.closeAll();
    process.exit(1);
  });
