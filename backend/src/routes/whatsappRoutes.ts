import { Router } from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { z } from 'zod';
import { config, SupportedLang } from '../config/env.js';
import { dbManager } from '../database/db.js';
import {
  downloadMetaMedia,
  fetchApprovedMetaTemplates,
  getLiveWhatsAppReportPreview,
  getWhatsAppConfigStatus,
  hasVerifiedMessagingWindow,
  isAuthorizedWhatsAppSender,
  maskPhoneNumber,
  processWhatsAppInbound,
  sendLiveDailyReportToWhatsApp,
  sendMetaWhatsAppMessage,
  sendMetaWhatsAppTemplate,
  updateDeliveryStatusFromWebhook,
  applyDeliveryEvidence,
  verifyMetaWebhookSignature,
} from '../whatsapp/whatsappService.js';
import {
  computeSha256,
  detectAudioMimeFromMagic,
  detectImageMimeFromMagic,
  safeDeleteTempFile,
  uploadMedia,
} from '../middleware/upload.js';

export const whatsappWebhookRouter = Router();
export const whatsappApiRouter = Router();

const IncomingMessageSchema = z.object({
  id: z.string().min(1).max(512),
  from: z.string().regex(/^\d{8,15}$/),
  type: z.string().max(40),
  timestamp: z.string().regex(/^\d{1,12}$/).optional(),
  text: z.object({ body: z.string().max(4096) }).optional(),
  audio: z.object({ id: z.string() }).optional(),
  image: z.object({ id: z.string() }).optional(),
  interactive: z.object({ button_reply: z.object({ id: z.string().max(256) }).optional() }).optional(),
});

const WebhookSchema = z.object({
  entry: z.array(z.object({
    id: z.string().optional(),
    changes: z.array(z.object({
      field: z.string().optional(),
      value: z.object({
        metadata: z.object({ phone_number_id: z.string().optional() }).optional(),
        statuses: z.array(z.object({
          id: z.string().min(1).max(512), status: z.string().max(32),
          recipient_id: z.string().optional(), errors: z.array(z.object({ code: z.number().optional() })).optional(),
        })).optional(),
        messages: z.array(IncomingMessageSchema).optional(),
      }).optional(),
    })).optional(),
  })).optional(),
});

// Meta Webhook Verification Challenge
whatsappWebhookRouter.get('/', (req, res) => {
  const mode = req.query['hub.mode'];
  const token = req.query['hub.verify_token'];
  const challenge = req.query['hub.challenge'];

  if (mode === 'subscribe' && config.whatsappVerifyToken && token === config.whatsappVerifyToken) {
    res.status(200).send(String(challenge ?? ''));
    return;
  }
  res.status(403).json({ ok: false, error: 'Webhook verification failed' });
});

// Meta Webhook Incoming Events (uses rawBody for HMAC-SHA256 verification)
whatsappWebhookRouter.post('/', async (req, res) => {
  if (!config.enableWhatsapp) {
    res.status(503).json({ ok: false, error: 'WhatsApp integration is disabled (ENABLE_WHATSAPP=false)' });
    return;
  }

  const rawBody = (req as unknown as { rawBody?: Buffer }).rawBody;
  const sig = req.headers['x-hub-signature-256'] as string | undefined;

  if (!rawBody || !verifyMetaWebhookSignature(rawBody, sig)) {
    res.status(401).json({ ok: false, error: 'Invalid Meta webhook signature' });
    return;
  }

  const db = dbManager.getDb('LIVE');
  const event = WebhookSchema.safeParse(req.body);
  if (!event.success) {
    res.status(400).json({ ok: false, error: 'Invalid webhook event.' });
    return;
  }
  const body = event.data;

  const changes = (body.entry ?? [])
    .filter((entry) => entry.id === config.whatsappBusinessAccountId)
    .flatMap((entry) => entry.changes ?? [])
    .filter((change) => change.field === 'messages' && change.value?.metadata?.phone_number_id === config.whatsappPhoneNumberId);
  const statuses = changes.flatMap((change) => change.value?.statuses ?? []);
  for (const st of statuses) {
    updateDeliveryStatusFromWebhook(db, st);
  }

  // Acknowledge promptly after persisting incoming events
  const messages = changes.flatMap((change) => change.value?.messages ?? []);
  let received = 0;

  db.transaction(() => {
    for (const msg of messages) {
      if (!msg.id || !isAuthorizedWhatsAppSender(msg.from)) continue;
      const inserted = db.prepare(`
        INSERT OR IGNORE INTO webhook_events (event_id, event_type, payload_json, status, created_at)
        VALUES (?, ?, ?, 'PENDING', ?)
      `).run(msg.id, msg.type, JSON.stringify(msg), new Date().toISOString());
      if (!inserted.changes) continue;
      const timestamp = Number(msg.timestamp);
      if (Number.isSafeInteger(timestamp) && timestamp > 0 && timestamp <= Math.floor(Date.now() / 1000)) {
        db.prepare(`
          INSERT INTO whatsapp_inbound_windows (sender_id, message_timestamp) VALUES (?, ?)
          ON CONFLICT(sender_id) DO UPDATE SET message_timestamp = MAX(message_timestamp, excluded.message_timestamp)
        `).run(msg.from, timestamp);
      }
      received += 1;
    }
  })();

  res.status(200).json({ ok: true, received });
  void drainWhatsAppInbox().catch(() => console.error('WhatsApp inbox could not be processed'));
});

let drainingInbox = false;

export async function drainWhatsAppInbox(): Promise<void> {
  if (drainingInbox || !config.enableWhatsapp || config.whatsappDatabaseMode !== 'LIVE') return;
  drainingInbox = true;
  try {
    await dbManager.withAsyncJobLock(async () => {
      const db = dbManager.getDb('LIVE');
      const rows = db.prepare(`
        SELECT event_id, payload_json, attempts FROM webhook_events
        WHERE status = 'PENDING' AND (next_attempt_at IS NULL OR next_attempt_at <= ?)
        ORDER BY id LIMIT 20
      `).all(new Date().toISOString()) as Array<{ event_id: string; payload_json: string; attempts: number }>;
      const update = db.prepare('UPDATE webhook_events SET status = ?, error = ?, processed_at = ? WHERE event_id = ?');
      for (const row of rows) {
        const msg = IncomingMessageSchema.parse(JSON.parse(row.payload_json));
        if (!isAuthorizedWhatsAppSender(msg.from) || !hasVerifiedMessagingWindow(db, msg.from)) {
          update.run('FAILED', 'The sender is unauthorized or the messaging window expired.', new Date().toISOString(), msg.id);
          continue;
        }
        // Claim the event before calling providers. The lease covers configured AI retries.
        const claimed = db.prepare(`
          UPDATE webhook_events SET attempts = attempts + 1, next_attempt_at = ?
          WHERE event_id = ? AND status = 'PENDING' AND attempts = ?
        `).run(new Date(Date.now() + 15 * 60000).toISOString(), msg.id, row.attempts);
        if (!claimed.changes) continue;

        let kind: 'text' | 'voice' | 'photo' | 'interactive' = 'text';
        let text = msg.text?.body;
        let mediaBuffer: Buffer | undefined;
        let mimeType: string | undefined;
        let documentHash: string | undefined;
        try {
          if (msg.type === 'interactive' && msg.interactive?.button_reply) {
            kind = 'interactive';
            text = msg.interactive.button_reply.id;
          } else if (msg.type === 'audio' && msg.audio?.id) {
            kind = 'voice';
            mediaBuffer = (await downloadMetaMedia(msg.audio.id)).buffer;
            mimeType = detectAudioMimeFromMagic(mediaBuffer) ?? undefined;
            if (!mimeType) throw new Error('Unsupported WhatsApp audio format.');
          } else if (msg.type === 'image' && msg.image?.id) {
            kind = 'photo';
            mediaBuffer = (await downloadMetaMedia(msg.image.id)).buffer;
            mimeType = detectImageMimeFromMagic(mediaBuffer) ?? undefined;
            if (!mimeType) throw new Error('Unsupported WhatsApp image format.');
            documentHash = computeSha256(mediaBuffer);
          } else if (msg.type !== 'text' || !text) {
            update.run('FAILED', 'Unsupported WhatsApp message type.', new Date().toISOString(), msg.id);
            continue;
          }
        } catch {
          if (row.attempts >= 2) {
            update.run('FAILED', 'WhatsApp media could not be read.', new Date().toISOString(), msg.id);
          } else {
            db.prepare('UPDATE webhook_events SET next_attempt_at = ? WHERE event_id = ?')
              .run(new Date(Date.now() + (row.attempts + 1) * 30000).toISOString(), msg.id);
          }
          continue;
        }

        try {
          if (kind === 'text' && /^(hi|hello|namaste|नमस्ते|नमस्कार|નમસ્તે)[.! ]*$/i.test(text?.trim() ?? '')) {
            update.run('PROCESSED', null, new Date().toISOString(), msg.id);
            continue;
          }
          const result = await processWhatsAppInbound({
            channel: 'whatsapp', mode: 'LIVE', senderId: msg.from, externalMessageId: msg.id,
            kind, text, mediaBuffer, mimeType, documentHash,
          });
          if (result.deduplicated || !result.reply_text) {
            update.run('FAILED', 'No new reply available.', new Date().toISOString(), msg.id);
            continue;
          }
          // A lost response after submission is ambiguous. Record this before sending so restart cannot duplicate a reply.
          update.run('FAILED', 'Reply submission outcome unknown.', new Date().toISOString(), msg.id);
          const reply = result.reply_text;
          const buttons = reply.length <= 1024 ? result.buttons : undefined;
          const sent = await sendMetaWhatsAppMessage(msg.from, reply, buttons);
          const status = sent.ok ? 'ACCEPTED' : sent.uncertain ? 'OUTCOME_UNKNOWN' : 'FAILED';
          db.transaction(() => {
            db.prepare(`
              INSERT INTO message_logs (shop_id, channel, direction, sender_id, recipient_id, external_message_id,
                message_type, body, status, error, created_at)
              VALUES (1, 'whatsapp', 'OUTBOUND', 'kirana-ai', ?, ?, ?, ?, ?, ?, ?)
            `).run(maskPhoneNumber(msg.from), sent.external_id ?? null, buttons ? 'interactive' : 'text',
              reply, status, sent.error ?? null, new Date().toISOString());
            if (sent.external_id) applyDeliveryEvidence(db, sent.external_id);
            update.run(sent.ok ? 'PROCESSED' : 'FAILED', sent.error ?? null, new Date().toISOString(), msg.id);
          })();
        } catch {
          update.run('FAILED', 'WhatsApp message could not be processed.', new Date().toISOString(), msg.id);
        }
      }
    });
  } finally {
    drainingInbox = false;
  }
}

whatsappApiRouter.get('/status', (_req, res) => {
  const uiMode = dbManager.getMode();
  const waMode = 'LIVE';
  const waDb = dbManager.getDb(waMode);
  const simDb = dbManager.getDemoDbOnly();
  const status = getWhatsAppConfigStatus();

  const lastInbound = waDb
    .prepare("SELECT * FROM message_logs WHERE channel = 'whatsapp' AND direction = 'INBOUND' ORDER BY id DESC LIMIT 1")
    .get();
  const lastOutbound = waDb
    .prepare("SELECT * FROM message_logs WHERE channel = 'whatsapp' AND direction = 'OUTBOUND' ORDER BY id DESC LIMIT 1")
    .get();
  const latestReport = waDb
    .prepare('SELECT * FROM report_logs WHERE shop_id = 1 ORDER BY id DESC LIMIT 1')
    .get();
  const recentReportLogs = waDb
    .prepare('SELECT * FROM report_logs WHERE shop_id = 1 ORDER BY id DESC LIMIT 10')
    .all();
  const messages = waDb
    .prepare("SELECT * FROM message_logs WHERE channel = 'whatsapp' ORDER BY id DESC LIMIT 40")
    .all();
  const simulatorMessages = simDb
    .prepare("SELECT * FROM message_logs WHERE channel = 'simulator' ORDER BY id DESC LIMIT 20")
    .all();

  res.json({
    ok: true,
    mode: uiMode,
    whatsapp_database_mode: waMode,
    whatsapp: status,
    last_received: lastInbound ?? null,
    last_sent: lastOutbound ?? null,
    latest_report: latestReport ?? null,
    recent_reports: recentReportLogs,
    messages,
    simulator_messages: simulatorMessages,
  });
});

whatsappApiRouter.get('/templates', async (_req, res) => {
  try {
    const tpl = await fetchApprovedMetaTemplates();
    res.status(tpl.ok ? 200 : 502).json({
      ok: tpl.ok,
      templates: tpl.templates,
      configured: config.whatsappTemplates,
      error: tpl.error ?? null,
      remediation: tpl.remediation ?? null,
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: err instanceof Error ? err.message : 'Failed to load templates' });
  }
});

whatsappApiRouter.get('/live-report-preview', async (req, res) => {
  try {
    const langParam =
      typeof req.query.lang === 'string' && ['en', 'hi', 'mr', 'gu'].includes(req.query.lang)
        ? (req.query.lang as SupportedLang)
        : config.defaultLanguage;
    const preview = await getLiveWhatsAppReportPreview(langParam);
    res.json(preview);
  } catch (err) {
    res.status(500).json({ ok: false, error: 'Failed to generate LIVE report preview' });
  }
});

whatsappApiRouter.post('/send-report', async (req, res) => {
  try {
    const body = z
      .object({
        lang: z.enum(['en', 'hi', 'mr', 'gu']).optional(),
        confirm: z.boolean(),
        preview_hash: z.string().regex(/^[a-f0-9]{64}$/).optional(),
        delivery_mode: z.enum(['auto', 'text', 'template']).optional().default('auto'),
        retry_report_id: z.number().int().positive().optional(),
      })
      .parse(req.body);

    const result = await sendLiveDailyReportToWhatsApp({
      lang: (body.lang ?? config.defaultLanguage) as SupportedLang,
      confirm: body.confirm,
      previewHash: body.preview_hash ?? '',
      deliveryMode: body.delivery_mode,
      retryReportId: body.retry_report_id,
    });
    res.status(result.status).json(result);
  } catch (err) {
    if (err instanceof z.ZodError) {
      res.status(400).json({ ok: false, error: err.issues.map((i) => i.message).join(', ') });
      return;
    }
    res.status(500).json({ ok: false, error: 'Failed to send WhatsApp report' });
  }
});

whatsappApiRouter.post('/test', async (req, res) => {
  const mode = dbManager.getMode();
  const waDb = dbManager.getDb('LIVE');
  const recipient = config.whatsappTestRecipient;
  if (req.body?.confirm !== true || (req.body?.recipient && req.body.recipient !== recipient) || !isAuthorizedWhatsAppSender(recipient)) {
    res.status(400).json({ ok: false, mode, error: 'Confirm the configured, authorized WhatsApp recipient before testing.' });
    return;
  }
  const useTemplate = req.body?.use_template === true;
  if (!useTemplate && !hasVerifiedMessagingWindow(waDb, recipient)) {
    res.status(409).json({ ok: false, error: 'Open a verified messaging window or use the Meta hello_world test template.' });
    return;
  }
  const testBody = useTemplate
    ? '[Template hello_world] Kirana AI connectivity ping'
    : 'Namaste from Kirana AI! Live WhatsApp connection test successful.';
  const sent = useTemplate
    ? await sendMetaWhatsAppTemplate({
        to: recipient,
        templateName: 'hello_world',
        languageCode: 'en_US',
      })
    : await sendMetaWhatsAppMessage(recipient, testBody);

  const errMsg = sent.ok ? null : `${sent.error || 'Delivery failed'}${sent.remediation ? ` — Fix: ${sent.remediation}` : ''}`;
  waDb
    .prepare(
      `INSERT INTO message_logs
       (shop_id, channel, direction, sender_id, recipient_id, external_message_id, message_type, body, status, error, created_at)
       VALUES (1, 'whatsapp', 'OUTBOUND', 'kirana-ai', ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      maskPhoneNumber(recipient),
      sent.external_id ?? null,
      sent.delivery_mode,
      testBody,
      sent.ok ? 'ACCEPTED' : sent.uncertain ? 'OUTCOME_UNKNOWN' : 'FAILED',
      errMsg,
      new Date().toISOString()
    );

  if (sent.external_id) applyDeliveryEvidence(waDb, sent.external_id);

  if (!sent.ok) {
    res.status(502).json({
      ok: false,
      mode,
      error: sent.error,
      error_code: sent.error_code ?? null,
      remediation: sent.remediation ?? null,
    });
    return;
  }
  res.json({
    ok: true,
    mode,
    external_id: sent.external_id,
    delivery_status: 'ACCEPTED',
    delivery_mode: sent.delivery_mode,
    template_name: sent.template_name ?? null,
    recipient_masked: maskPhoneNumber(recipient),
  });
});

whatsappApiRouter.post('/simulator/text', async (req, res) => {
  const mode = 'DEMO' as const;
  const parsed = z
    .object({
      sender_id: z.string().default('sim-owner-1'),
      text: z.string().min(1).max(2000),
    })
    .parse(req.body);

  const result = await processWhatsAppInbound({
    channel: 'simulator',
    mode,
    senderId: parsed.sender_id,
    externalMessageId: `sim_${crypto.randomUUID()}`,
    kind: 'text',
    text: parsed.text,
  });

  res.json({ mode, simulated: true, ...result });
});

whatsappApiRouter.post('/simulator/media', uploadMedia.single('media'), async (req, res) => {
  const file = req.file;
  const mode = 'DEMO' as const;
  try {
    if (!file) {
      res.status(400).json({ ok: false, mode, error: 'Media file is required' });
      return;
    }
    const buf = fs.readFileSync(file.path);
    const kind = req.body?.kind === 'voice' ? 'voice' : 'photo';
    const mimeType =
      kind === 'voice'
        ? detectAudioMimeFromMagic(buf)
        : detectImageMimeFromMagic(buf);

    if (!mimeType) {
      res.status(400).json({ ok: false, mode, error: `Unsupported ${kind} file format` });
      return;
    }

    const result = await processWhatsAppInbound({
      channel: 'simulator',
      mode,
      senderId: req.body?.sender_id || 'sim-owner-1',
      externalMessageId: `sim_media_${crypto.randomUUID()}`,
      kind,
      mediaBuffer: buf,
      mimeType,
      documentHash: kind === 'photo' ? computeSha256(buf) : undefined,
    });
    res.json({ mode, simulated: true, ...result });
  } catch (err) {
    const status = (err as { status?: number })?.status || 500;
    res.status(status).json({
      ok: false,
      mode,
      error: err instanceof Error ? err.message : 'Simulator media error',
    });
  } finally {
    safeDeleteTempFile(file?.path);
  }
});
