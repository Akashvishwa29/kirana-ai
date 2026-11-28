import crypto from 'node:crypto';
import type Database from 'better-sqlite3';
import { AppMode, config, SupportedLang } from '../config/env.js';
import { dbManager } from '../database/db.js';
import { handleIncomingCommand } from '../channels/commandHandler.js';
import { handleReadOnlyAssistantQuestion } from '../ai/readOnlyAssistant.js';
import { commitActiveStock } from '../supabase/liveStock.js';
import { formatBaseQuantity } from '../normalization/normalizer.js';
import { ExtractionResult } from '../normalization/localParser.js';
import { generateDailyReport } from '../services/reportService.js';

export function maskPhoneNumber(phone?: string | null): string {
  if (!phone) return '';
  const clean = phone.replace(/[^\d+]/g, '');
  if (clean.length <= 4) return '••••';
  return `${clean.slice(0, Math.min(3, clean.length - 4))}••••••${clean.slice(-4)}`;
}

export function sanitizeMetaError(
  rawErr:
    | {
        code?: number | string;
        error_subcode?: number | string;
        message?: string;
        error_data?: { details?: string };
      }
    | string
    | null
    | undefined,
  httpStatus?: number
): { error: string; error_code: string | null; remediation: string } {
  const code =
    rawErr && typeof rawErr === 'object' && rawErr.code !== undefined
      ? String(rawErr.code)
      : httpStatus
      ? String(httpStatus)
      : null;

  const messages: Record<string, string> = {
    '190': 'The access token is invalid or expired.',
    '131030': 'The recipient is missing from the Meta Test Number allowlist.',
    '131047': 'The customer service window is closed.',
    '131026': 'Meta could not deliver this message to the recipient.',
    '132000': 'The approved template expects different parameters.',
    '132001': 'The requested template or language is unavailable.',
    '132012': 'The template parameters have the wrong format.',
  };
  const message = messages[code ?? ''] ?? 'WhatsApp delivery could not be confirmed.';

  let remediation =
    'Check Meta WhatsApp Cloud API settings in backend/.env and retry without creating a duplicate report.';

  if (code === '190') {
    remediation =
      'Your WhatsApp Access Token is expired or invalid. Generate a new System User or temporary token in Meta App Dashboard, update WHATSAPP_ACCESS_TOKEN in backend/.env, and restart the backend.';
  } else if (code === '131030') {
    remediation =
      'This recipient number is not in your Meta Test Number allowed list. Add and verify the number under Meta App Dashboard → WhatsApp → API Setup → To (Manage phone number list), then retry.';
  } else if (code === '131047') {
    remediation =
      'Meta requires an open 24-hour customer service window for free-form text messages. Send any message (like "Hi") from your WhatsApp number to the business test number to open the 24h window, OR switch to an approved Meta template.';
  } else if (code === '131026') {
    remediation = 'Verify the recipient can receive WhatsApp messages from this business number and check the Meta error details.';
  } else if (code === '132000' || code === '132001' || code === '132012') {
    remediation =
      'The configured WhatsApp template does not exist or is not yet approved in your Meta WABA. Create and wait for APPROVED status in Meta WhatsApp Manager, or send as text within an active 24h window.';
  } else if (code === '10' || code === '200' || code === '100') {
    remediation =
      'Check WhatsApp Phone Number ID permissions and request format in Meta App Dashboard → WhatsApp → API Setup.';
  } else if (code === '131000' || code === '130429' || code === '80007') {
    remediation = 'Temporary Meta WhatsApp API limit or gateway error. Click Retry Failed Send in a few seconds.';
  }

  return {
    error: code ? `Meta API Error (${code}): ${message}` : message,
    error_code: code,
    remediation,
  };
}

export function getWhatsAppConfigStatus() {
  const hasToken = Boolean(config.whatsappAccessToken);
  const hasPhoneId = Boolean(config.whatsappPhoneNumberId);
  const hasVerifyToken = Boolean(config.whatsappVerifyToken);
  const hasSecret = Boolean(config.metaAppSecret);

  return {
    enabled: config.enableWhatsapp,
    configured: config.enableWhatsapp && hasToken && hasPhoneId,
    has_access_token: hasToken,
    has_phone_number_id: hasPhoneId,
    has_business_account_id: Boolean(config.whatsappBusinessAccountId),
    has_verify_token: hasVerifyToken,
    has_app_secret: hasSecret,
    graph_api_version: config.metaGraphApiVersion,
    database_mode: config.whatsappDatabaseMode,
    test_recipient_configured: Boolean(config.whatsappTestRecipient),
    recipient_masked: maskPhoneNumber(config.whatsappTestRecipient),
    allowed_senders_count: config.whatsappAllowedSenders.length,
    scheduler_enabled: config.enableScheduler,
    daily_report_time: config.dailyReportTime,
    configured_templates: config.whatsappTemplates,
  };
}

export function verifyMetaWebhookSignature(rawBody: Buffer, signatureHeader?: string): boolean {
  if (!config.metaAppSecret) return false;
  if (!signatureHeader || !signatureHeader.startsWith('sha256=')) return false;
  const expected =
    'sha256=' +
    crypto.createHmac('sha256', config.metaAppSecret).update(rawBody).digest('hex');
  const a = Buffer.from(signatureHeader);
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export function isAuthorizedWhatsAppSender(senderId: string): boolean {
  if (config.whatsappAllowedSenders.length === 0) return false;
  return config.whatsappAllowedSenders.includes(senderId);
}

function logMessage(
  db: Database.Database,
  params: {
    shopId: number;
    channel: 'whatsapp' | 'simulator' | 'telegram';
    direction: 'INBOUND' | 'OUTBOUND';
    senderId: string;
    recipientId: string;
    externalMessageId?: string | null;
    messageType: string;
    body: string;
    mediaId?: string | null;
    status: string;
    error?: string | null;
  }
) {
  db.prepare(
    `INSERT INTO message_logs
     (shop_id, channel, direction, sender_id, recipient_id, external_message_id, message_type, body, media_id, status, error, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    params.shopId,
    params.channel,
    params.direction,
    params.senderId,
    params.recipientId,
    params.externalMessageId ?? null,
    params.messageType,
    params.body,
    params.mediaId ?? null,
    params.status,
    params.error ?? null,
    new Date().toISOString()
  );
}

export interface MetaTemplateSummary {
  name: string;
  status: string;
  language: string;
  category: string;
  components?: Array<{ type: string; text?: string }>;
}

export async function fetchApprovedMetaTemplates(name?: string): Promise<{
  ok: boolean;
  templates: MetaTemplateSummary[];
  error?: string;
  error_code?: string | null;
  remediation?: string;
}> {
  if (!config.whatsappAccessToken || !config.whatsappBusinessAccountId) {
    return {
      ok: false,
      templates: [],
      error: 'WHATSAPP_ACCESS_TOKEN or WHATSAPP_BUSINESS_ACCOUNT_ID is not configured.',
      remediation: 'Enter valid Meta WhatsApp credentials in backend/.env.',
    };
  }
  try {
    const query = new URLSearchParams({ fields: 'name,status,language,category,components', limit: '100' });
    if (name) query.set('name', name);
    const url = `https://graph.facebook.com/${config.metaGraphApiVersion}/${config.whatsappBusinessAccountId}/message_templates?${query}`;
    const resp = await fetch(url, {
      headers: { Authorization: `Bearer ${config.whatsappAccessToken}` },
      signal: AbortSignal.timeout(10000),
    });
    const data = (await resp.json().catch(() => ({}))) as {
      data?: MetaTemplateSummary[];
      error?: { code?: number; message?: string };
    };
    if (!resp.ok) {
      const sanitized = sanitizeMetaError(data.error, resp.status);
      return {
        ok: false,
        templates: [],
        error: sanitized.error,
        error_code: sanitized.error_code,
        remediation: sanitized.remediation,
      };
    }
    const approved = (data.data || []).filter((t) => t.status === 'APPROVED');
    return { ok: true, templates: approved };
  } catch {
    return {
      ok: false,
      templates: [],
      error: 'Failed to fetch Meta templates.',
      remediation: 'Check internet connectivity to graph.facebook.com and try again.',
    };
  }
}

export interface MetaSendResult {
  ok: boolean;
  external_id?: string;
  delivery_mode: 'text' | 'template';
  template_name?: string | null;
  error?: string;
  error_code?: string | null;
  remediation?: string;
  uncertain?: boolean;
}

async function postMetaMessagePayload(
  payload: Record<string, unknown>,
  deliveryMode: 'text' | 'template',
  templateName?: string | null
): Promise<MetaSendResult> {
  if (!config.enableWhatsapp) {
    return {
      ok: false,
      delivery_mode: deliveryMode,
      template_name: templateName ?? null,
      error: 'WhatsApp integration is disabled (ENABLE_WHATSAPP=false).',
      error_code: 'DISABLED',
      remediation: 'Set ENABLE_WHATSAPP=true in backend/.env after verifying connectivity and restart the backend.',
    };
  }
  if (!config.whatsappAccessToken || !config.whatsappPhoneNumberId) {
    return {
      ok: false,
      delivery_mode: deliveryMode,
      template_name: templateName ?? null,
      error: 'Meta WhatsApp Cloud API credentials are not configured.',
      error_code: 'MISSING_CREDENTIALS',
      remediation: 'Configure WHATSAPP_ACCESS_TOKEN and WHATSAPP_PHONE_NUMBER_ID in backend/.env.',
    };
  }

  const url = `https://graph.facebook.com/${config.metaGraphApiVersion}/${config.whatsappPhoneNumberId}/messages`;
  try {
    const resp = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.whatsappAccessToken}`,
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(15000),
    });
    const data = (await resp.json().catch(() => ({}))) as {
      messages?: Array<{ id: string }>;
      error?: { code?: number; error_subcode?: number; message?: string; error_data?: { details?: string } };
    };
    if (!resp.ok) {
      const sanitized = sanitizeMetaError(data.error, resp.status);
      return {
        ok: false,
        delivery_mode: deliveryMode,
        template_name: templateName ?? null,
        error: sanitized.error,
        error_code: sanitized.error_code,
        uncertain: resp.status >= 500,
        remediation: sanitized.remediation,
      };
    }
    const id = data.messages?.[0]?.id;
    if (typeof id === 'string' && id.length > 0) {
      return { ok: true, external_id: id, delivery_mode: deliveryMode, template_name: templateName ?? null };
    }
  } catch {
    // The request may have reached Meta before the response was lost.
  }
  return {
    ok: false,
    uncertain: true,
    delivery_mode: deliveryMode,
    template_name: templateName ?? null,
    error: 'Meta acceptance could not be confirmed.',
    error_code: 'OUTCOME_UNKNOWN',
    remediation: 'Check the recipient and delivery evidence before attempting another send.',
  };
}

export async function sendMetaWhatsAppMessage(
  to: string,
  text: string,
  interactiveButtons?: Array<{ id: string; title: string }>
): Promise<MetaSendResult> {
  const payload =
    interactiveButtons && interactiveButtons.length > 0
      ? {
          messaging_product: 'whatsapp',
          to,
          type: 'interactive',
          interactive: {
            type: 'button',
            body: { text },
            action: {
              buttons: interactiveButtons.map((b) => ({
                type: 'reply',
                reply: { id: b.id, title: b.title.slice(0, 20) },
              })),
            },
          },
        }
      : {
          messaging_product: 'whatsapp',
          to,
          type: 'text',
          text: { body: text },
        };

  return postMetaMessagePayload(payload, 'text', null);
}

export async function sendMetaWhatsAppTemplate(params: {
  to: string;
  templateName: string;
  languageCode: string;
  bodyParameters?: string[];
}): Promise<MetaSendResult> {
  const templateObj: Record<string, unknown> = {
    name: params.templateName,
    language: { code: params.languageCode },
  };
  if (params.bodyParameters && params.bodyParameters.length > 0) {
    templateObj.components = [
      {
        type: 'body',
        parameters: params.bodyParameters.map((val) => ({
          type: 'text',
          text: String(val).slice(0, 500),
        })),
      },
    ];
  }
  return postMetaMessagePayload(
    {
      messaging_product: 'whatsapp',
      to: params.to,
      type: 'template',
      template: templateObj,
    },
    'template',
    params.templateName
  );
}

type DeliveryEvent = {
  id: string;
  status: string;
  timestamp?: string;
  errors?: Array<{ code?: number }>;
};

export function applyDeliveryEvidence(db: Database.Database, id: string): void {
  const event = db.prepare('SELECT status, error_code, error_message, received_at FROM whatsapp_delivery_events WHERE message_id = ?')
    .get(id) as { status: string; error_code: string | null; error_message: string | null; received_at: string } | undefined;
  if (!event) return;
  db.prepare(
    "UPDATE message_logs SET status = ?, error = ? WHERE external_message_id = ? AND direction = 'OUTBOUND' AND channel = 'whatsapp'"
  ).run(event.status, event.error_message, id);
  db.prepare(
    'UPDATE report_logs SET delivery_status = ?, error_code = ?, error_message = ?, status_updated_at = ? WHERE external_message_id = ?'
  ).run(event.status, event.error_code, event.error_message, event.received_at, id);
}

export function updateDeliveryStatusFromWebhook(db: Database.Database, event: DeliveryEvent): void {
  const status = event.status.toUpperCase();
  const rank = new Map([['SENT', 1], ['FAILED', 2], ['DELIVERED', 3], ['READ', 4]]).get(status);
  if (!rank || !event.id) return;
  const error = status === 'FAILED' ? sanitizeMetaError(event.errors?.[0]) : null;
  db.transaction(() => {
    db.prepare(`
      INSERT INTO whatsapp_delivery_events (message_id, status, status_rank, error_code, error_message, received_at)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(message_id) DO UPDATE SET status = excluded.status, status_rank = excluded.status_rank,
        error_code = excluded.error_code, error_message = excluded.error_message, received_at = excluded.received_at
      WHERE excluded.status_rank > whatsapp_delivery_events.status_rank
    `).run(event.id, status, rank, error?.error_code ?? null,
      error ? `${error.error} ${error.remediation}` : null, new Date().toISOString());
    applyDeliveryEvidence(db, event.id);
  })();
}

export function hasVerifiedMessagingWindow(db: Database.Database, recipient: string): boolean {
  const now = Math.floor(Date.now() / 1000);
  return Boolean(db.prepare(
    'SELECT 1 FROM whatsapp_inbound_windows WHERE sender_id = ? AND message_timestamp > ? AND message_timestamp <= ?'
  ).get(recipient, now - 86400, now));
}

type DailyReport = Awaited<ReturnType<typeof generateDailyReport>>;
type DeliveryMode = 'auto' | 'text' | 'template';

function planReportDelivery(
  db: Database.Database,
  report: DailyReport,
  recipient: string,
  templates: MetaTemplateSummary[],
  mode: DeliveryMode
) {
  const payload = report.template_payload;
  const windowOpen = hasVerifiedMessagingWindow(db, recipient);
  const useText = mode === 'text' || (mode === 'auto' && windowOpen);
  const template = templates.find((item) => {
    if (item.name !== payload.template_name || item.category !== 'UTILITY' || item.components?.length !== 1) return false;
    if (item.language !== payload.language_code && !(payload.language_code === 'en' && item.language === 'en_US')) return false;
    const component = item.components[0];
    const variables = component.text?.match(/\{\{[^}]+\}\}/g);
    return component.type === 'BODY' && variables?.join() === payload.variables.map((_, i) => `{{${i + 1}}}`).join();
  });
  const bodyParameters = payload.variables.map((value) => value.replace(/\s+/g, ' ').slice(0, 500));
  const templateText = template?.components?.[0].text?.replace(/\{\{(\d+)\}\}/g, (_, i) => bodyParameters[Number(i) - 1]);
  const text = useText ? report.summary_text : templateText ?? report.summary_text;
  const hash = crypto.createHash('sha256').update(JSON.stringify([
    text, recipient, useText ? 'text' : [template?.name, template?.language], report.report_date,
  ])).digest('hex');

  return { windowOpen, useText, template, text, hash, bodyParameters, available: useText ? windowOpen : Boolean(templateText) };
}

export async function getLiveWhatsAppReportPreview(lang: SupportedLang) {
  const liveDb = dbManager.getDb('LIVE');
  const rep = await generateDailyReport(liveDb, 'LIVE', {
    shopId: 1,
    reportType: 'MANUAL',
    lang,
    persistLog: false,
  });

  const tplCheck = await fetchApprovedMetaTemplates(rep.template_payload.template_name);
  const plans = { auto: planReportDelivery(liveDb, rep, config.whatsappTestRecipient, tplCheck.templates, 'auto'),
    text: planReportDelivery(liveDb, rep, config.whatsappTestRecipient, tplCheck.templates, 'text'),
    template: planReportDelivery(liveDb, rep, config.whatsappTestRecipient, tplCheck.templates, 'template') };
  const latestReportLog = liveDb
    .prepare(
      `SELECT id, report_date, report_type, generated_at, delivery_status, external_message_id, delivery_mode, template_name, error_code, error_message, retry_count, last_attempt_at, status_updated_at
       FROM report_logs
       WHERE shop_id = 1 AND report_date = ? AND report_type = 'MANUAL' AND last_attempt_at IS NOT NULL
       ORDER BY id DESC LIMIT 1`
    )
    .get(rep.report_date);

  return {
    ok: true,
    database_mode: 'LIVE' as const,
    timezone: config.timezone,
    report_date: rep.report_date,
    language: rep.language,
    has_sales_data: rep.has_sales_data,
    products_count: rep.products_count,
    data_completeness: rep.data_completeness,
    summary_text: rep.summary_text,
    template_payload: rep.template_payload,
    window_open: plans.text.windowOpen,
    delivery_previews: Object.fromEntries(Object.entries(plans).map(([key, plan]) => [
      key, { preview_hash: plan.hash, text: plan.text, available: plan.available },
    ])),
    recipient_configured: Boolean(config.whatsappTestRecipient),
    recipient_masked: maskPhoneNumber(config.whatsappTestRecipient),
    configured_template_approved: Boolean(plans.template.template),
    configured_template_language: plans.template.template?.language ?? null,
    approved_templates: tplCheck.templates,
    templates_check_error: tplCheck.ok ? null : tplCheck.error,
    templates_check_error_code: tplCheck.error_code ?? null,
    latest_report_log: latestReportLog ?? null,
  };
}

export async function sendLiveDailyReportToWhatsApp(params: {
  lang?: SupportedLang;
  confirm: boolean;
  deliveryMode?: DeliveryMode;
  reportType?: 'MANUAL' | 'SCHEDULED';
  retryReportId?: number;
  previewHash?: string;
}) {
  if (!params.confirm) {
    return {
      ok: false,
      status: 400,
      error: 'Explicit confirmation is required before sending the daily report to WhatsApp.',
      remediation: 'Confirm the LIVE report preview and recipient before sending.',
    };
  }

  if (!config.enableWhatsapp) {
    return {
      ok: false,
      status: 503,
      error: 'WhatsApp integration is disabled (ENABLE_WHATSAPP=false).',
      remediation: 'Enable WHATSAPP integration in backend/.env and restart the backend.',
    };
  }

  if (!config.whatsappAccessToken || !config.whatsappPhoneNumberId) {
    return {
      ok: false,
      status: 503,
      error: 'Meta WhatsApp credentials are missing.',
      remediation: 'Configure WHATSAPP_ACCESS_TOKEN and WHATSAPP_PHONE_NUMBER_ID in backend/.env.',
    };
  }

  const recipient = config.whatsappTestRecipient;
  if (!/^\d{8,15}$/.test(recipient) || !isAuthorizedWhatsAppSender(recipient)) {
    return {
      ok: false,
      status: 400,
      error: 'The configured WhatsApp recipient is missing or unauthorized.',
      remediation: 'Set WHATSAPP_RECIPIENT_NUMBER in backend/.env, authorize it in WHATSAPP_ALLOWED_SENDERS, and verify it in Meta API Setup.',
    };
  }

  const reportType = params.reportType ?? 'MANUAL';
  const liveDb = dbManager.getDb('LIVE');
  const rep = await generateDailyReport(liveDb, 'LIVE', {
    shopId: 1,
    reportType,
    lang: params.lang,
    persistLog: false,
  });
  if (rep.skipped_duplicate) return { ok: true, status: 200, skipped_duplicate: true };

  const requestedMode = params.deliveryMode ?? 'auto';
  const tplCheck = requestedMode === 'text' ? { templates: [] } : await fetchApprovedMetaTemplates(rep.template_payload.template_name);
  const plan = planReportDelivery(liveDb, rep, recipient, tplCheck.templates, requestedMode);
  if (reportType === 'MANUAL' && params.previewHash !== plan.hash) {
    return { ok: false, status: 409, error: 'The LIVE report or delivery route changed. Review the refreshed preview and confirm again.' };
  }
  const { useText, template: matchingTpl, windowOpen } = plan;
  const effectiveMode = useText ? 'text' : 'template';
  const templateNameUsed = useText ? null : rep.template_payload.template_name;

  const now = new Date().toISOString();
  const maskedRecipient = maskPhoneNumber(recipient);
  const reportLogId = liveDb.transaction(() => {
    const recent = liveDb.prepare(
      `SELECT id, delivery_status, content, recipient FROM report_logs WHERE shop_id = 1 AND report_date = ?
       AND report_type = ? AND last_attempt_at IS NOT NULL ORDER BY id DESC LIMIT 1`
    ).get(rep.report_date, reportType) as { id: number; delivery_status: string; content: string; recipient: string } | undefined;

    if (reportType === 'SCHEDULED' && recent) return null;
    if (recent && ['SENDING', 'OUTCOME_UNKNOWN'].includes(recent.delivery_status)) return null;
    if (params.retryReportId && (recent?.id !== params.retryReportId || recent.delivery_status !== 'FAILED')) return null;
    if (recent && recent.delivery_status !== 'FAILED' && recent.content === plan.text && recent.recipient === maskedRecipient) {
      return null;
    }
    if (recent?.delivery_status === 'FAILED') {
      liveDb.prepare(`
        UPDATE report_logs SET generated_at = ?, delivery_status = 'SENDING', content = ?, recipient = ?,
          delivery_mode = ?, template_name = ?, external_message_id = NULL, error_code = NULL, error_message = NULL,
          retry_count = retry_count + 1, last_attempt_at = ?, status_updated_at = ? WHERE id = ?
      `).run(now, plan.text, maskedRecipient, effectiveMode, templateNameUsed, now, now, recent.id);
      return recent.id;
    }
    const inserted = liveDb.prepare(`
      INSERT INTO report_logs (shop_id, report_date, report_type, generated_at, delivery_status,
        content, recipient, delivery_mode, template_name, last_attempt_at, status_updated_at)
      VALUES (1, ?, ?, ?, 'SENDING', ?, ?, ?, ?, ?, ?)
    `).run(rep.report_date, reportType, now, plan.text, maskedRecipient, effectiveMode, templateNameUsed, now, now);
    return Number(inserted.lastInsertRowid);
  }).immediate();
  if (reportLogId === null) {
    return { ok: false, status: 409, error: 'An existing attempt already covers this report. Check its delivery status before retrying.' };
  }

  let sendResult: MetaSendResult;
  if (useText && windowOpen) {
    sendResult = await sendMetaWhatsAppMessage(recipient, plan.text);
  } else if (!useText && matchingTpl) {
    sendResult = await sendMetaWhatsAppTemplate({
      to: recipient,
      templateName: matchingTpl.name,
      languageCode: matchingTpl.language,
      bodyParameters: plan.bodyParameters,
    });
  } else {
    sendResult = {
      ok: false,
      delivery_mode: effectiveMode,
      error: useText ? 'A 24-hour messaging window could not be verified.'
        : `No approved report template was verified for ${rep.template_payload.template_name}.`,
      error_code: useText ? 'WINDOW_UNVERIFIED' : 'TEMPLATE_UNAVAILABLE',
      remediation: 'Send “Hi” from the authorized recipient to the business number and wait for it to appear in Kirana AI, or create and approve the configured report template in WhatsApp Manager.',
    };
  }

  const finalStatus = sendResult.ok ? 'ACCEPTED' : sendResult.uncertain ? 'OUTCOME_UNKNOWN' : 'FAILED';
  const combinedErr = sendResult.ok
    ? null
    : `${sendResult.error || 'Delivery failed'}${sendResult.remediation ? ` — Fix: ${sendResult.remediation}` : ''}`;

  liveDb.transaction(() => {
    liveDb
      .prepare(
        `UPDATE report_logs
         SET delivery_status = ?,
             external_message_id = ?,
             error_code = ?,
             error_message = ?,
             status_updated_at = ?
         WHERE id = ?`
      )
      .run(finalStatus, sendResult.external_id ?? null, sendResult.error_code ?? null, combinedErr, new Date().toISOString(), reportLogId);

    logMessage(liveDb, {
      shopId: 1,
      channel: 'whatsapp',
      direction: 'OUTBOUND',
      senderId: 'kirana-ai',
      recipientId: maskedRecipient,
      externalMessageId: sendResult.external_id ?? null,
      messageType: effectiveMode,
      body: plan.text,
      status: finalStatus,
      error: combinedErr,
    });
    if (sendResult.external_id) applyDeliveryEvidence(liveDb, sendResult.external_id);
  })();

  const savedLog = liveDb.prepare('SELECT * FROM report_logs WHERE id = ?').get(reportLogId) as { delivery_status: string };

  return {
    ok: sendResult.ok,
    status: sendResult.ok ? 200 : 502,
    database_mode: 'LIVE' as const,
    report_log_id: reportLogId,
    external_message_id: sendResult.external_id ?? null,
    delivery_status: savedLog.delivery_status,
    delivery_mode: effectiveMode,
    template_name: templateNameUsed,
    recipient_masked: maskedRecipient,
    report_date: rep.report_date,
    has_sales_data: rep.has_sales_data,
    summary_text: rep.summary_text,
    error: sendResult.error ?? null,
    error_code: sendResult.error_code ?? null,
    remediation: sendResult.remediation ?? null,
    configured_template_approved: Boolean(matchingTpl),
    approved_templates: tplCheck.templates,
    report_log: savedLog,
  };
}

export async function downloadMetaMedia(mediaId: string): Promise<{ buffer: Buffer; mimeType: string }> {
  if (!/^\d{1,30}$/.test(mediaId)) throw new Error('Invalid WhatsApp media ID.');
  const limit = 15 * 1024 * 1024;
  const headers = { Authorization: `Bearer ${config.whatsappAccessToken}` };
  const metaUrl = new URL(`https://graph.facebook.com/${config.metaGraphApiVersion}/${mediaId}`);
  metaUrl.searchParams.set('phone_number_id', config.whatsappPhoneNumberId);
  const options = { headers, redirect: 'error' as const };
  const metaResp = await fetch(metaUrl, { ...options, signal: AbortSignal.timeout(15000) });
  if (!metaResp.ok) throw new Error('Could not fetch WhatsApp media metadata.');
  const meta = (await metaResp.json()) as { url: string; mime_type: string; file_size?: number };
  if ((meta.file_size ?? 0) > limit) throw new Error('WhatsApp media exceeds 15 MB.');
  const url = new URL(meta.url);
  if (url.protocol !== 'https:' || url.username || url.password || url.port ||
      !['lookaside.fbsbx.com', 'lookaside.facebook.com', 'graph.facebook.com'].includes(url.hostname)) {
    throw new Error('Unexpected WhatsApp media host.');
  }
  const file = await fetch(url, { ...options, signal: AbortSignal.timeout(20000) });
  if (!file.ok || !file.body) throw new Error('Could not download WhatsApp media.');
  const reader = file.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.length;
      if (size > limit) {
        await reader.cancel();
        throw new Error('WhatsApp media exceeds 15 MB.');
      }
      chunks.push(chunk.value);
    }
  } finally {
    reader.releaseLock();
  }
  return { buffer: Buffer.concat(chunks, size), mimeType: meta.mime_type };
}

function formatPreviewHindiReply(ext: ExtractionResult): string {
  const action =
    ext.intent === 'PURCHASE' || ext.intent === 'CUSTOMER_RETURN'
      ? 'आपके स्टॉक में जोड़ना है:'
      : 'आपके स्टॉक से बिक्री दर्ज करनी है:';
  const lines = ext.items.map(
    (it) =>
      `• ${it.normalized_name || it.original_name}: ${it.qty ?? '?'} ${it.unit ?? ''}${
        it.needs_review ? ' (जांचें)' : ''
      }`
  );
  return `${action}\n\n${lines.join('\n')}\n\nक्या यह सही है? (हाँ / Confirm या नहीं / Cancel भेजें)`;
}

const CONFIRM_WORDS = new Set([
  'yes', 'confirm', 'ok', 'haan', 'ha', 'han', 'हाँ', 'हा', 'सही है', 'हो', 'होय', 'હા', 'confirm_tx',
]);
const CANCEL_WORDS = new Set(['no', 'cancel', 'nahi', 'नहीं', 'रद्द', 'नाही', 'ના', 'cancel_tx']);

const telegramBillCopy = {
  en: { preview: 'Review this supplier bill before adding stock.', confirm: 'Confirm', cancel: 'Cancel',
    expired: 'This bill confirmation expired. Send the bill again.', cancelled: 'Bill cancelled.', updated: 'Stock updated.',
    review: 'Some bill details need review. Open Scan Stock Bill on the website to correct them.' },
  hi: { preview: 'स्टॉक जोड़ने से पहले बिल जाँचें।', confirm: 'पुष्टि करें', cancel: 'रद्द करें',
    expired: 'पुष्टि का समय निकल गया। बिल दोबारा भेजें।', cancelled: 'बिल रद्द हुआ।', updated: 'स्टॉक अपडेट हो गया।',
    review: 'बिल में कुछ जानकारी जाँचनी है। वेबसाइट पर बिल स्कैन करके सुधारें।' },
  mr: { preview: 'साठा वाढवण्यापूर्वी बिल तपासा.', confirm: 'पुष्टी करा', cancel: 'रद्द करा',
    expired: 'पुष्टीची वेळ संपली. बिल पुन्हा पाठवा.', cancelled: 'बिल रद्द झाले.', updated: 'साठा अद्ययावत झाला.',
    review: 'बिलातील काही तपशील तपासणे आवश्यक आहे. वेबसाइटवर बिल स्कॅन करून दुरुस्त करा.' },
  gu: { preview: 'સ્ટોક ઉમેરતા પહેલાં બિલ તપાસો.', confirm: 'પુષ્ટિ કરો', cancel: 'રદ કરો',
    expired: 'પુષ્ટિનો સમય પૂરો થયો. બિલ ફરી મોકલો.', cancelled: 'બિલ રદ થયું.', updated: 'સ્ટોક અપડેટ થયો.',
    review: 'બિલની કેટલીક વિગતો તપાસવાની છે. વેબસાઇટ પર બિલ સ્કેન કરીને સુધારો.' },
};

export async function processMessagingInbound(params: {
  channel: 'whatsapp' | 'simulator' | 'telegram';
  mode?: AppMode;
  senderId: string;
  externalMessageId: string;
  kind: 'text' | 'voice' | 'photo' | 'interactive';
  text?: string;
  mediaBuffer?: Buffer;
  mimeType?: string;
  documentHash?: string;
}): Promise<{
  ok: boolean;
  deduplicated: boolean;
  reply_text: string;
  pending_token: string | null;
  committed_transaction_id: number | null;
  buttons?: Array<{ id: string; title: string }>;
}> {
  const mode = params.mode ?? (params.channel === 'telegram' ? 'LIVE' : params.channel === 'whatsapp' ? config.whatsappDatabaseMode : dbManager.getMode());
  const db = dbManager.getDb(mode);
  const shopId = 1;

  // Deduplicate by externalMessageId
  const existingMsg = db
    .prepare("SELECT id FROM message_logs WHERE external_message_id = ? AND direction = 'INBOUND'")
    .get(params.externalMessageId) as { id: number } | undefined;

  if (existingMsg) {
    return {
      ok: true,
      deduplicated: true,
      reply_text: 'Duplicate message ignored.',
      pending_token: null,
      committed_transaction_id: null,
    };
  }

  if ((params.channel === 'whatsapp' && (!isAuthorizedWhatsAppSender(params.senderId) || mode !== 'LIVE')) ||
      (params.channel === 'telegram' && (params.senderId !== config.telegramChatId || mode !== 'LIVE'))) {
    return { ok: false, deduplicated: false, reply_text: '', pending_token: null, committed_transaction_id: null };
  }

  const bodyText = (params.text || '').trim();
  logMessage(db, {
    shopId,
    channel: params.channel,
    direction: 'INBOUND',
    senderId: params.senderId,
    recipientId: 'kirana-ai',
    externalMessageId: params.externalMessageId,
    messageType: params.kind,
    body: bodyText || `[${params.kind} media]`,
    status: 'RECEIVED',
  });

  const real = params.channel !== 'simulator';
  const lang = (db.prepare('SELECT preferred_language FROM shops WHERE id = ?').get(shopId) as
    { preferred_language: SupportedLang } | undefined)?.preferred_language ?? config.defaultLanguage;
  const tg = params.channel === 'telegram' ? telegramBillCopy[lang] ?? telegramBillCopy.en : null;
  const normReply = bodyText.toLowerCase();
  const reportRequested = params.kind === 'text' && ['/report', 'report', 'daily report', 'रिपोर्ट', 'अहवाल', 'રિપોર્ટ'].includes(normReply);
  if (real && (params.kind === 'text' || params.kind === 'voice')) {
    const answer = reportRequested ? null : await handleReadOnlyAssistantQuestion({
      mode, lang, session: `${params.channel}:${params.senderId}`, text: bodyText,
      audioBuffer: params.mediaBuffer, mimeType: params.mimeType,
    });
    const reply = answer ? (
      answer.deliver && answer.answer_text.length > 4096
        ? ({ en: 'This report is too long for Telegram. Choose a shorter date range.', hi: 'रिपोर्ट Telegram के लिए लंबी है। कम तारीखें चुनें।',
          mr: 'अहवाल Telegram साठी खूप मोठा आहे. कमी तारखा निवडा.', gu: 'રિપોર્ટ Telegram માટે લાંબો છે. ટૂંકી તારીખ શ્રેણી પસંદ કરો.' }[lang])
        : answer.answer_text
    ) : (await generateDailyReport(db, mode, { shopId, lang, persistLog: false })).summary_text;
    return { ok: true, deduplicated: false, reply_text: reply, pending_token: null, committed_transaction_id: null };
  }

  const button = real && params.kind === 'interactive' ? /^(confirm|cancel):(prv_[a-f0-9]{32})$/.exec(bodyText) : null;
  const confirm = real ? button?.[1] === 'confirm' : CONFIRM_WORDS.has(normReply);
  const cancel = real ? button?.[1] === 'cancel' : CANCEL_WORDS.has(normReply);

  // Check if user is responding to an active pending command
  const activePending = db
    .prepare(
      `SELECT * FROM pending_commands
       WHERE shop_id = ? AND mode = ? AND channel = ? AND sender_id = ? AND status = 'PENDING'
       ORDER BY id DESC LIMIT 1`
    )
    .get(shopId, mode, params.channel, params.senderId) as
    | {
        id: number;
        token: string;
        expires_at: string;
        payload_json: string;
      }
    | undefined;

  if (activePending && (confirm || cancel) && (!real || button?.[2] === activePending.token)) {
    if (new Date(activePending.expires_at).getTime() < Date.now()) {
      db.prepare("UPDATE pending_commands SET status = 'EXPIRED' WHERE id = ?").run(activePending.id);
      const reply = tg?.expired ?? 'पिछला अनुरोध समय सीमा समाप्त होने के कारण रद्द हो गया है। कृपया नया संदेश भेजें।';
      if (!real) logMessage(db, {
        shopId,
        channel: params.channel,
        direction: 'OUTBOUND',
        senderId: 'kirana-ai',
        recipientId: params.senderId,
        messageType: 'text',
        body: reply,
        status: params.channel === 'simulator' ? 'SIMULATED' : 'SENT',
      });
      return { ok: true, deduplicated: false, reply_text: reply, pending_token: null, committed_transaction_id: null };
    }

    if (cancel) {
      db.prepare("UPDATE pending_commands SET status = 'CANCELLED' WHERE id = ?").run(activePending.id);
      const reply = tg?.cancelled ?? 'अनुरोध रद्द कर दिया गया है। स्टॉक में कोई बदलाव नहीं हुआ।';
      if (!real) logMessage(db, {
        shopId,
        channel: params.channel,
        direction: 'OUTBOUND',
        senderId: 'kirana-ai',
        recipientId: params.senderId,
        messageType: 'text',
        body: reply,
        status: params.channel === 'simulator' ? 'SIMULATED' : 'SENT',
      });
      return { ok: true, deduplicated: false, reply_text: reply, pending_token: null, committed_transaction_id: null };
    }

    // Confirm and commit!
    const stored = JSON.parse(activePending.payload_json) as {
      extraction: ExtractionResult;
      documentHash?: string | null;
    };
    const ext = stored.extraction;
    if (ext.needs_review || (ext.intent !== 'PURCHASE' && (params.channel === 'telegram' || ext.intent !== 'SALE'))) {
      const reply =
        tg?.review || ext.clarification ||
        'इस संदेश में कुछ जानकारी अधूरी या अस्पष्ट है। कृपया वेबसाइट पर या स्पष्ट संदेश भेजकर ठीक करें।';
      return {
        ok: false,
        deduplicated: false,
        reply_text: reply,
        pending_token: activePending.token,
        committed_transaction_id: null,
      };
    }

    const validItems = ext.items
      .filter((it) => it.product_id && it.qty && it.unit)
      .map((it) => ({
        product_id: it.product_id!,
        qty: it.qty!,
        unit: it.unit!,
        rate: it.rate,
        amount: it.amount,
      }));

    try {
      const commitRes = await commitActiveStock(
        {
          mode,
          shop_id: shopId,
          transaction_type: ext.intent,
          source: real ? 'photo' : 'simulator',
          channel: params.channel,
          idempotency_key: `${params.channel === 'telegram' ? 'tg' : 'wa'}_${activePending.token}`,
          preview_token: activePending.token,
          sender_id: params.senderId,
          supplier: ext.supplier,
          invoice_number: ext.invoice_number,
          document_hash: stored.documentHash ?? null,
          document_date: ext.document_date,
          document_total: ext.document_total,
          document_discount: ext.document_discount,
          document_tax: ext.document_tax,
          original_input: ext.transcript,
          items: validItems,
          confirm_duplicate: false,
        },
        mode
      );

      const summary = commitRes.transaction.items
        .map((it) => `• ${lang === 'hi' ? it.hindi_name || it.product_name : it.product_name}: ${it.display_updated_stock}`)
        .join('\n');
      const reply = `${tg?.updated ?? 'स्टॉक सफलतापूर्वक अपडेट हो गया है।'}\n\n${summary}`;

      if (!real) logMessage(db, {
        shopId,
        channel: params.channel,
        direction: 'OUTBOUND',
        senderId: 'kirana-ai',
        recipientId: params.senderId,
        messageType: 'text',
        body: reply,
        status: params.channel === 'simulator' ? 'SIMULATED' : 'SENT',
      });

      return {
        ok: true,
        deduplicated: false,
        reply_text: reply,
        pending_token: null,
        committed_transaction_id: commitRes.transaction.id,
      };
    } catch (err) {
      const reply = err instanceof Error ? err.message : 'Unable to commit transaction.';
      return { ok: false, deduplicated: false, reply_text: reply, pending_token: null, committed_transaction_id: null };
    }
  }

  if (real && params.kind !== 'photo') {
    return { ok: false, deduplicated: false, reply_text: tg?.expired ?? 'This bill confirmation has expired. Send the bill again to review it.',
      pending_token: null, committed_transaction_id: null };
  }

  // If user sends a new command while another is pending, cancel earlier pending command cleanly
  if (activePending) {
    db.prepare("UPDATE pending_commands SET status = 'CANCELLED' WHERE id = ?").run(activePending.id);
  }

  if (reportRequested) {
    const rep = await generateDailyReport(db, mode, {
      shopId,
      reportType: 'MANUAL',
      deliveryStatus: params.channel === 'simulator' ? 'SIMULATED_DELIVERY' : 'WHATSAPP_SENT',
    });
    if (!real) logMessage(db, {
      shopId,
      channel: params.channel,
      direction: 'OUTBOUND',
      senderId: 'kirana-ai',
      recipientId: params.senderId,
      messageType: 'text',
      body: rep.summary_text,
      status: params.channel === 'simulator' ? 'SIMULATED' : 'SENT',
    });
    return {
      ok: true,
      deduplicated: false,
      reply_text: rep.summary_text,
      pending_token: null,
      committed_transaction_id: null,
    };
  }

  // Run shared command handler
  const cmd = await handleIncomingCommand({
    channel: params.channel,
    senderId: params.senderId,
    messageId: params.externalMessageId,
    mode,
    shopId,
    selectedMode: real ? 'ADD_STOCK' : 'AUTO',
    payload: {
      kind: params.kind === 'interactive' ? 'text' : params.kind,
      text: bodyText,
      mediaBuffer: params.mediaBuffer,
      mimeType: params.mimeType,
      documentHash: params.documentHash,
    },
  });

  let replyText = '';
  let buttons: Array<{ id: string; title: string }> | undefined;

  if (cmd.query_answer) {
    const shopRow = db.prepare('SELECT preferred_language FROM shops WHERE id = ?').get(shopId) as
      | { preferred_language: string }
      | undefined;
    const lang = (['en', 'hi', 'mr', 'gu'].includes(shopRow?.preferred_language || '')
      ? shopRow!.preferred_language
      : 'en') as SupportedLang;
    const roAns = await handleReadOnlyAssistantQuestion({
      mode,
      lang,
      text: cmd.extraction.transcript || bodyText,
    });
    replyText = roAns.answer_text || (lang === 'hi' ? cmd.query_answer.hi : cmd.query_answer.en);
  } else if (cmd.extraction.needs_review || cmd.extraction.intent === 'UNKNOWN' || (tg && cmd.extraction.intent !== 'PURCHASE')) {
    replyText =
      tg?.review || cmd.extraction.clarification ||
      'कृपया स्पष्ट करें कि यह खरीद (स्टॉक जोड़ना) है या बिक्री, और मात्रा व उत्पाद का नाम सही लिखें।';
  } else if (cmd.preview_token) {
    replyText = tg ? [
      tg.preview,
      cmd.extraction.supplier,
      cmd.extraction.invoice_number,
      ...cmd.extraction.items.map((item) => `• ${item.normalized_name || item.original_name}: ${item.qty} ${item.unit}`),
    ].filter(Boolean).join('\n') : formatPreviewHindiReply(cmd.extraction);
    buttons = [
      { id: real ? `confirm:${cmd.preview_token}` : 'confirm_tx', title: tg?.confirm ?? 'हाँ / Confirm' },
      { id: real ? `cancel:${cmd.preview_token}` : 'cancel_tx', title: tg?.cancel ?? 'नहीं / Cancel' },
    ];
  }

  if (!real) logMessage(db, {
    shopId,
    channel: params.channel,
    direction: 'OUTBOUND',
    senderId: 'kirana-ai',
    recipientId: params.senderId,
    messageType: buttons ? 'interactive' : 'text',
    body: replyText,
    status: params.channel === 'simulator' ? 'SIMULATED' : 'SENT',
  });

  return {
    ok: true,
    deduplicated: false,
    reply_text: replyText,
    pending_token: cmd.preview_token,
    committed_transaction_id: null,
    buttons,
  };
}

export const processWhatsAppInbound = processMessagingInbound;
