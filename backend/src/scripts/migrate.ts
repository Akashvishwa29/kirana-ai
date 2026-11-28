import { dbManager } from '../database/db.js';
import { backfillRegionalProductNames, ensureLiveShop } from '../database/seed.js';

const demoDb = dbManager.getDb('DEMO');
backfillRegionalProductNames(demoDb);
const liveDb = dbManager.getDb('LIVE');
ensureLiveShop(liveDb);
console.log('Safe migrations & regional product backfills applied to DEMO and LIVE databases.');
dbManager.closeAll();
