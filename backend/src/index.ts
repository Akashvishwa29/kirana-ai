import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ZodError } from 'zod';
import { config } from './config/env.js';
import { dbManager } from './database/db.js';
import { backfillRegionalProductNames, ensureLiveShop, seedDemoDatabase } from './database/seed.js';
import { apiRouter } from './routes/apiRoutes.js';
import { refreshSupabaseLive } from './supabase/liveStock.js';
import { pollTelegram } from './telegram/telegramBot.js';
import { telegramApiRouter } from './telegram/telegramReports.js';
import { startDailyScheduler } from './scheduler/dailyScheduler.js';

fs.mkdirSync(config.backupDir, { recursive: true });
fs.mkdirSync(config.uploadDir, { recursive: true });

export function initializeDatabases(): void {
  if (!config.useSupabase) {
    const demoDb = dbManager.getDemoDbOnly();
    const shopCount = (demoDb.prepare('SELECT COUNT(*) as c FROM shops').get() as { c: number }).c;
    if (shopCount === 0) {
      seedDemoDatabase(demoDb);
    } else {
      backfillRegionalProductNames(demoDb);
    }
  }
  const liveDb = dbManager.getDb('LIVE');
  ensureLiveShop(liveDb);
}

export function createApp() {
  initializeDatabases();
  const app = express();

  app.use(
    helmet({
      crossOriginResourcePolicy: { policy: 'same-origin' },
    })
  );

  app.use(
    cors({
      origin: (origin, callback) => {
        if (!origin || config.allowedOrigins.includes(origin)) {
          callback(null, true);
        } else {
          callback(new Error('Not allowed by CORS'));
        }
      },
      credentials: true,
    })
  );

  app.use(
    rateLimit({
      windowMs: 60 * 1000,
      max: 300,
      standardHeaders: true,
      legacyHeaders: false,
    })
  );

  app.use(express.json({ limit: '2mb' }));

  app.use((req, res, next) => {
    const localHost = /^(127\.0\.0\.1|localhost)(:\d+)?$/i.test(req.headers.host ?? '');
    const localSocket = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress ?? '');
    const isProxy = ['cf-ray', 'cf-connecting-ip', 'x-forwarded-host', 'forwarded'].some((header) => header in req.headers);
    if (localHost && localSocket && !isProxy) {
      next();
      return;
    }
    res.status(403).json({ ok: false, error: 'Private application routes are restricted to localhost.' });
  });

  app.use('/api', (req, res, next) => {
    if (!config.useSupabase || req.path === '/health') return next();
    const unsupported = req.method === 'PATCH' && req.path.startsWith('/products')
      || req.method === 'POST' && (/^\/(products|inventory|mode|restore|backup|demo)(\/|$)/.test(req.path)
        || /^\/transactions\/[^/]+\/reverse$/.test(req.path) || req.path === '/sales/import-csv');
    if (unsupported) {
      res.status(409).json({ ok: false, error: 'This operation is unavailable for Supabase stock. Use bill confirmation or record a sale.' });
      return;
    }
    void refreshSupabaseLive().then(() => next(), () => res.status(503).json({
      ok: false, error: 'Supabase stock and sales are temporarily unavailable.',
    }));
  });
  app.use('/api', apiRouter);
  app.use('/api/telegram', telegramApiRouter);

  app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    if (err instanceof ZodError) {
      res.status(400).json({
        ok: false,
        mode: dbManager.getMode(),
        error: 'Validation failed',
        details: err.issues.map((i) => `${i.path.join('.')}: ${i.message}`),
      });
      return;
    }

    const uploadCode = (err as { code?: string })?.code;
    if (uploadCode?.startsWith('LIMIT_')) {
      res.status(413).json({ ok: false, mode: dbManager.getMode(), error: 'The file or upload exceeds the allowed size.' });
      return;
    }
    const status = (err as { status?: number })?.status || 500;
    const message = err instanceof Error ? err.message : 'Internal server error';
    res.status(status).json({
      ok: false,
      mode: dbManager.getMode(),
      error: status >= 500 ? 'Internal server error' : message,
    });
  });

  return app;
}

const currentFilePath = fileURLToPath(import.meta.url);
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(currentFilePath)) {
  const app = createApp();
  startDailyScheduler();
  app.listen(config.port, config.bindHost, () => {
    void pollTelegram().catch(() => console.error('Telegram polling stopped.'));
    console.log(`Kirana AI backend listening on http://${config.bindHost}:${config.port} [mode=${dbManager.getMode()}]`);
  });
}
