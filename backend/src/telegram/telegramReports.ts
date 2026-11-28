import crypto from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { config, SupportedLang } from '../config/env.js';
import { dbManager } from '../database/db.js';
import { refreshSupabaseLive } from '../supabase/liveStock.js';
import { generateDailyReport } from '../services/reportService.js';
import { sendTelegramMessage, telegramConfigured, TelegramError, telegramText, verifyTelegramConnection } from './telegramBot.js';

type ReportAttempt = { id: number; delivery_status: string; external_message_id: string | null; error_message: string | null };
const languages = z.enum(['en', 'hi', 'mr', 'gu']);

async function liveReport(lang?: SupportedLang, reportType: 'MANUAL' | 'SCHEDULED' = 'MANUAL') {
  await refreshSupabaseLive();
  const report = await generateDailyReport(dbManager.getDb('LIVE'), 'LIVE', { lang, reportType, persistLog: false });
  const text = telegramText(report.summary_text);
  const hash = crypto.createHash('sha256').update(JSON.stringify([text, config.telegramChatId, report.report_date])).digest('hex');
  return { report, text, hash };
}

export async function sendTelegramReport(options: { lang?: SupportedLang; scheduled?: boolean; previewHash?: string }) {
  const reportType = options.scheduled ? 'SCHEDULED' : 'MANUAL';
  if (options.scheduled && !config.enableScheduler) return { http: 409, error: 'Automatic reports are disabled.' };
  if (!telegramConfigured()) return { http: 503, error: 'Telegram is not configured.' };
  const connection = await verifyTelegramConnection();
  if (!connection.chat_verified) return { http: 503, error: connection.error };
  const { report, text, hash } = await liveReport(options.lang, reportType);
  if (report.skipped_duplicate) return { http: 200, skipped_duplicate: true };
  if (!options.scheduled && options.previewHash !== hash) {
    return { http: 409, error: 'The report changed. Review the updated preview and confirm again.' };
  }
  const db = dbManager.getDb('LIVE');
  const claim = db.transaction(() => {
    const previous = db.prepare(`
      SELECT id, delivery_status, external_message_id, error_message
      FROM report_logs WHERE shop_id=1 AND report_date=? AND report_type=?
        AND delivery_mode='telegram' AND recipient=? AND content=? ORDER BY id DESC LIMIT 1
    `).get(report.report_date, reportType, config.telegramChatId, text) as ReportAttempt | undefined;
    if (previous && previous.delivery_status !== 'FAILED') return { previous };
    const now = new Date().toISOString();
    const result = db.prepare(`
      INSERT INTO report_logs
      (shop_id, report_date, report_type, generated_at, delivery_status, content, recipient, delivery_mode, last_attempt_at, status_updated_at)
      VALUES (1, ?, ?, ?, 'SENDING', ?, ?, 'telegram', ?, ?)
      ON CONFLICT DO NOTHING
    `).run(report.report_date, reportType, now, text, config.telegramChatId, now, now);
    return { id: result.changes ? Number(result.lastInsertRowid) : null };
  }).immediate();
  if (claim.previous) {
    return { http: claim.previous.delivery_status === 'SENT' ? 200 : 409, attempt: claim.previous, skipped_duplicate: true,
      error: claim.previous.delivery_status === 'SENT' ? undefined : 'An earlier Telegram send is still unresolved.' };
  }
  if (!claim.id) return { http: 200, skipped_duplicate: true };
  let status: string;
  let messageId: string | null = null;
  let errorMessage: string | null = null;
  try {
    messageId = await sendTelegramMessage(text);
    status = 'SENT';
  } catch (error) {
    status = error instanceof TelegramError && error.code !== null ? 'FAILED' : 'OUTCOME_UNKNOWN';
    errorMessage = error instanceof TelegramError ? error.message : 'Telegram did not confirm the request outcome.';
  }
  db.prepare(`
    UPDATE report_logs SET delivery_status=?, external_message_id=?, error_message=?, status_updated_at=? WHERE id=?
  `).run(status, messageId, errorMessage, new Date().toISOString(), claim.id);
  return {
    http: status === 'SENT' ? 200 : 502, error: errorMessage,
    attempt: { id: claim.id, delivery_status: status, external_message_id: messageId, error_message: errorMessage },
  };
}

export const telegramApiRouter = Router();

telegramApiRouter.get('/report-preview', async (req, res, next) => {
  try {
    const lang = languages.catch(config.defaultLanguage).parse(req.query.lang);
    const [{ report, text, hash }, connection] = await Promise.all([liveReport(lang), verifyTelegramConnection()]);
    const attempt = dbManager.getDb('LIVE').prepare(`
      SELECT id, delivery_status, external_message_id, error_message
      FROM report_logs WHERE shop_id=1 AND report_date=? AND delivery_mode='telegram' AND report_type='MANUAL' AND recipient=? AND content=?
      ORDER BY id DESC LIMIT 1
    `).get(report.report_date, config.telegramChatId, text) ?? null;
    res.json({ ...connection, report_date: report.report_date, text, preview_hash: hash, attempt });
  } catch (error) {
    next(error);
  }
});

telegramApiRouter.post('/send-report', async (req, res, next) => {
  try {
    const body = z.object({ lang: languages, confirm: z.literal(true), preview_hash: z.string().regex(/^[a-f0-9]{64}$/) }).parse(req.body);
    const { http, ...result } = await sendTelegramReport({ lang: body.lang, previewHash: body.preview_hash });
    res.status(http).json(result);
  } catch (error) {
    next(error);
  }
});
