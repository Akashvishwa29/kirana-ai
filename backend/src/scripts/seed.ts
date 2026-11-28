import { dbManager } from '../database/db.js';
import { ensureLiveShop, seedDemoDatabase } from '../database/seed.js';

const demoDb = dbManager.getDemoDbOnly();
const res = seedDemoDatabase(demoDb);
const liveDb = dbManager.getDb('LIVE');
ensureLiveShop(liveDb);
console.log('Seeded DEMO database:', res);
dbManager.closeAll();
