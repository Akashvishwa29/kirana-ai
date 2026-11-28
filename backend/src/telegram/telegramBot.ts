import { setTimeout as delay } from 'node:timers/promises';
import { executeReadOnlyQuery } from '../ai/readOnlyAssistant.js';
import { config, SupportedLang } from '../config/env.js';
import { dbManager } from '../database/db.js';
import { computeSha256, detectAudioMimeFromMagic, detectImageMimeFromMagic } from '../middleware/upload.js';
import { refreshSupabaseLive } from '../supabase/liveStock.js';
import { processMessagingInbound } from '../whatsapp/whatsappService.js';

type Chat = { id: number; type: string };
type User = { id: number; is_bot: boolean };
type File = { file_id: string; file_size?: number; mime_type?: string };
type Message = {
  chat: Chat;
  from?: User;
  text?: string;
  voice?: File;
  audio?: File;
  photo?: File[];
  document?: File;
};
type Update = {
  update_id: number;
  message?: Message;
  callback_query?: { id: string; from: User; message?: Message; data?: string };
};
type Bot = { id: number; is_bot: boolean; username?: string };
type Button = { id: string; title: string };

const origin = 'https://api.telegram.org';
const mediaLimit = 15 * 1024 * 1024;

export class TelegramError extends Error {
  constructor(readonly code: number | null, readonly retryAfter = 0) {
    super(code === 401 ? 'Telegram rejected the bot token.'
      : code === 403 ? 'The private chat is unavailable. Open the bot and press Start.'
      : code === 409 ? 'Telegram polling conflicts with another bot session or webhook.'
      : code === 429 ? 'Telegram asked the app to wait before trying again.'
      : code === null ? 'Telegram did not confirm the request outcome.'
      : `Telegram rejected the request (${code}).`);
  }
}

export function telegramConfigured(): boolean {
  return /^\d+:[\w-]+$/.test(config.telegramBotToken) && /^\d+$/.test(config.telegramChatId);
}

async function telegram<T>(method: string, body: object = {}, timeout = 10000): Promise<T> {
  if (!telegramConfigured()) throw new TelegramError(401);
  let response: Response;
  try {
    response = await fetch(`${origin}/bot${config.telegramBotToken}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(timeout),
    });
  } catch {
    throw new TelegramError(null);
  }
  const data = await response.json().catch(() => null) as {
    ok: boolean; result?: T; error_code?: number; parameters?: { retry_after?: number };
  } | null;
  if (response.ok && data?.ok && data.result !== undefined) return data.result;
  throw new TelegramError(response.status >= 500 || !data ? null : data.error_code ?? response.status,
    data?.parameters?.retry_after ?? 0);
}

let identity: { token: string; promise: Promise<Bot> } | undefined;
function getBot(): Promise<Bot> {
  if (identity?.token === config.telegramBotToken) return identity.promise;
  const promise = telegram<Bot>('getMe').then((bot) => {
    if (!bot.is_bot || !Number.isSafeInteger(bot.id)) throw new TelegramError(401);
    return bot;
  }).catch((error) => {
    if (identity?.promise === promise) identity = undefined;
    throw error;
  });
  identity = { token: config.telegramBotToken, promise };
  return promise;
}

function privateChatMatches(chat?: Chat): boolean {
  return chat?.type === 'private' && String(chat.id) === config.telegramChatId;
}

export async function verifyTelegramConnection() {
  if (!telegramConfigured()) return { configured: false, bot_username: null, chat_verified: false, error: null };
  let bot: Bot | undefined;
  try {
    bot = await getBot();
    const chat = await telegram<Chat>('getChat', { chat_id: config.telegramChatId });
    const verified = privateChatMatches(chat);
    return { configured: true, bot_username: bot.username ?? null, chat_verified: verified,
      error: verified ? null : 'The configured chat could not be verified as private.' };
  } catch (error) {
    return { configured: true, bot_username: bot?.username ?? null, chat_verified: false,
      error: bot ? 'Open the bot and press Start to connect your private chat.' : (error as TelegramError).message };
  }
}

export function telegramText(text: string): string {
  const limit = 4096;
  return text.length <= limit ? text : text.slice(0, limit - 1).replace(/[\uD800-\uDBFF]$/, '') + '…';
}

export async function sendTelegramMessage(text: string, buttons?: Button[]): Promise<string> {
  const message = await telegram<{ message_id: number; chat: Chat }>('sendMessage', {
    chat_id: config.telegramChatId,
    text: telegramText(text),
    ...(buttons?.length ? { reply_markup: { inline_keyboard: [buttons.map((button) => ({
      text: button.title, callback_data: button.id,
    }))] } } : {}),
  });
  if (!privateChatMatches(message.chat) || !Number.isSafeInteger(message.message_id)) throw new TelegramError(null);
  return String(message.message_id);
}

async function download(file: File): Promise<Buffer> {
  if ((file.file_size ?? 0) > mediaLimit) throw new Error('Media exceeds the size limit.');
  const info = await telegram<{ file_path?: string; file_size?: number }>('getFile', { file_id: file.file_id });
  if (!info.file_path || (info.file_size ?? 0) > mediaLimit) throw new Error('Media is unavailable.');
  const parts = info.file_path.split('/');
  if (parts.some((part) => !/^[\w.-]+$/.test(part) || part === '.' || part === '..')) throw new Error('Invalid media path.');
  const response = await fetch(`${origin}/file/bot${config.telegramBotToken}/${parts.join('/')}`, {
    redirect: 'error', signal: AbortSignal.timeout(20000),
  }).catch(() => null);
  if (!response?.ok || !response.body) throw new Error('Media could not be downloaded.');
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.length;
      if (size > mediaLimit) {
        await reader.cancel();
        throw new Error('Media exceeds the size limit.');
      }
      chunks.push(chunk.value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, size);
}

const chatCopy = {
  en: { help: 'Kirana AI connected. Send /report, ask about stock, send a voice note or upload a supplier bill photo.',
    unavailable: 'Could not read this message. Try again, or use the website to review the bill.' },
  hi: { help: 'Kirana AI जुड़ गया। /report भेजें, स्टॉक पूछें, वॉइस नोट भेजें या सप्लायर बिल की फ़ोटो भेजें।',
    unavailable: 'संदेश पढ़ा नहीं जा सका। दोबारा कोशिश करें या वेबसाइट पर बिल जाँचें।' },
  mr: { help: 'Kirana AI जोडले गेले. /report पाठवा, साठ्याबद्दल विचारा, व्हॉइस नोट किंवा बिलाचा फोटो पाठवा.',
    unavailable: 'संदेश वाचता आला नाही. पुन्हा प्रयत्न करा किंवा वेबसाइटवर बिल तपासा.' },
  gu: { help: 'Kirana AI જોડાઈ ગયું. /report મોકલો, સ્ટોક વિશે પૂછો, વૉઇસ નોટ કે બિલનો ફોટો મોકલો.',
    unavailable: 'સંદેશ વાંચી શકાયો નથી. ફરી પ્રયાસ કરો અથવા વેબસાઇટ પર બિલ તપાસો.' },
};

export async function processTelegramUpdate(botId: number, update: Update): Promise<void> {
  if (!telegramConfigured() || !Number.isSafeInteger(update.update_id)) return;
  const callback = update.callback_query;
  const message = callback ? callback.message : update.message;
  const sender = callback?.from ?? message?.from;
  if (!message || !privateChatMatches(message.chat) || sender?.is_bot !== false ||
      String(sender.id) !== config.telegramChatId) return;

  await dbManager.withAsyncJobLock(async () => {
    const db = dbManager.getDb('LIVE');
    const id = `telegram:${botId}:${update.update_id}`;
    const claim = db.prepare(`
      INSERT OR IGNORE INTO webhook_events (event_id,event_type,payload_json,status,created_at)
      VALUES (?,'telegram','{}','PENDING',?)
    `).run(id, new Date().toISOString());
    if (!claim.changes) return;
    const finish = (status: 'PROCESSED' | 'FAILED', error?: string) => db.prepare(
      'UPDATE webhook_events SET status=?, error=?, processed_at=? WHERE event_id=?'
    ).run(status, error ?? null, new Date().toISOString(), id);
    const lang = (db.prepare('SELECT preferred_language FROM shops WHERE id=1').get() as
      { preferred_language?: SupportedLang } | undefined)?.preferred_language ?? config.defaultLanguage;
    const copy = chatCopy[lang] ?? chatCopy.en;
    let reply: string;
    let buttons: Button[] | undefined;
    try {
      await refreshSupabaseLive();
      if (callback) {
        await telegram('answerCallbackQuery', { callback_query_id: callback.id }).catch(() => {});
      }
      const text = callback?.data ?? message.text ?? '';
      const shortcut = /^\/(start|help|report|stock)(?:@[\w]+)?(?:\s+([\s\S]*))?$/i.exec(text.trim());
      if (!callback && shortcut && ['start', 'help'].includes(shortcut[1].toLowerCase())) {
        reply = copy.help;
      } else if (!callback && shortcut?.[1].toLowerCase() === 'stock') {
        const productName = shortcut[2]?.trim();
        reply = executeReadOnlyQuery('LIVE', productName ? 'STOCK_CHECK' : 'LOW_STOCK', lang, { productName }).answerText;
      } else {
        const audio = message.voice ?? message.audio;
        const photo = message.photo?.at(-1) ??
          (message.document && /^image\/(jpeg|png|webp)$/.test(message.document.mime_type ?? '') ? message.document : undefined);
        const file = callback ? undefined : audio ?? photo;
        const mediaBuffer = file ? await download(file) : undefined;
        const kind = callback ? 'interactive' : audio ? 'voice' : photo ? 'photo' : 'text';
        const mimeType = mediaBuffer ? (kind === 'voice' ? detectAudioMimeFromMagic(mediaBuffer) : detectImageMimeFromMagic(mediaBuffer)) : null;
        if ((file && !mimeType) || (!file && !text)) throw new Error('Unsupported Telegram message.');
        let requested = text;
        if (shortcut?.[1].toLowerCase() === 'report') requested = '/report';
        const outcome = await processMessagingInbound({
          channel: 'telegram', mode: 'LIVE', senderId: config.telegramChatId, externalMessageId: id,
          kind, text: requested.slice(0, 4096), mediaBuffer, mimeType: mimeType ?? undefined,
          documentHash: kind === 'photo' && mediaBuffer ? computeSha256(mediaBuffer) : undefined,
        });
        reply = outcome.reply_text || copy.unavailable;
        buttons = outcome.buttons;
      }
    } catch {
      reply = copy.unavailable;
    }
    try {
      await sendTelegramMessage(reply, buttons);
      finish('PROCESSED');
    } catch (error) {
      finish('FAILED', error instanceof TelegramError ? error.message : 'Telegram reply failed.');
    }
  });
}

export async function pollTelegram(): Promise<void> {
  if (!telegramConfigured()) return;
  let offset: number | undefined;
  let lastError: string | undefined;
  for (;;) {
    try {
      const bot = await getBot();
      const updates = await telegram<Update[]>('getUpdates', {
        offset, timeout: 25, limit: 20, allowed_updates: ['message', 'callback_query'],
      }, 35000);
      for (const update of updates) {
        if (!Number.isSafeInteger(update.update_id)) continue;
        await processTelegramUpdate(bot.id, update);
        offset = Math.max(offset ?? 0, update.update_id + 1);
      }
      lastError = undefined;
    } catch (error) {
      const message = error instanceof TelegramError ? error.message : 'Telegram polling could not process an update.';
      if (message !== lastError) console.warn(message);
      lastError = message;
      await delay(Math.max(5, error instanceof TelegramError ? error.retryAfter : 0) * 1000);
    }
  }
}
