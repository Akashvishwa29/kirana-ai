import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Server } from 'node:http';
import { config } from '../config/env.js';
import { dbManager } from '../database/db.js';
import { seedDemoDatabase } from '../database/seed.js';
import { createApp } from '../index.js';
import { runScheduledReportJob } from '../scheduler/dailyScheduler.js';
import { processWhatsAppInbound } from '../whatsapp/whatsappService.js';
import { processTelegramUpdate } from '../telegram/telegramBot.js';

describe('API & messaging integration', () => {
  let tmpDir: string;
  let server: Server;
  let baseUrl: string;

  before(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kirana-int-'));
    config.geminiApiKey = '';
    config.telegramBotToken = '';
    config.enableScheduler = false;

    dbManager.resetConnectionsForTest(
      path.join(tmpDir, 'demo.db'),
      path.join(tmpDir, 'live.db')
    );
    seedDemoDatabase(dbManager.getDemoDbOnly());

    const app = createApp();
    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        const addr = server.address() as { port: number };
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    dbManager.closeAll();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('serves dashboard, products, forecast, and local text extraction endpoints', async () => {
    const dash = await fetch(`${baseUrl}/api/dashboard`).then((r) => r.json() as Promise<Record<string, unknown>>);
    assert.equal(dash.ok, true);
    assert.equal(dash.mode, 'DEMO');

    const parsed = await fetch(`${baseUrl}/api/command/text`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text: 'आटा 2 किलो आया है',
        selected_mode: 'ADD_STOCK',
        prefer_local: true,
      }),
    }).then((r) => r.json() as Promise<{ ok: boolean; preview_token: string; extraction: { intent: string; items: Array<{ product_id: number; qty: number; unit: string }> } }>);

    assert.equal(parsed.ok, true);
    assert.equal(parsed.extraction.intent, 'PURCHASE');
    assert.ok(parsed.preview_token);

    const committed = await fetch(`${baseUrl}/api/transactions/commit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        mode: 'DEMO',
        shop_id: 1,
        transaction_type: 'PURCHASE',
        source: 'text',
        channel: 'website',
        idempotency_key: 'int-tx-1',
        preview_token: parsed.preview_token,
        items: [
          {
            product_id: parsed.extraction.items[0].product_id,
            qty: parsed.extraction.items[0].qty,
            unit: parsed.extraction.items[0].unit,
          },
        ],
      }),
    }).then((r) => r.json() as Promise<{ ok: boolean; transaction: { items: Array<{ updated_stock: number }> } }>);

    assert.equal(committed.ok, true);
    assert.equal(committed.transaction.items[0].updated_stock, 14000);
  });

  it('handles WhatsApp simulator flow, duplicate message IDs, expired and repeated confirmations', async () => {
    const db = dbManager.getDb('DEMO');
    const flourBefore = (db.prepare("SELECT current_stock FROM products WHERE name = 'Wheat Flour'").get() as { current_stock: number }).current_stock;

    // 1. Send command
    const msg1 = await processWhatsAppInbound({
      channel: 'simulator',
      mode: 'DEMO',
      senderId: 'wa-user-1',
      externalMessageId: 'ext-msg-100',
      kind: 'text',
      text: 'आज पांच किलो आटा आया है',
    });
    assert.equal(msg1.ok, true);
    assert.ok(msg1.pending_token);

    // 2. Duplicate externalMessageId ignored
    const dup = await processWhatsAppInbound({
      channel: 'simulator',
      mode: 'DEMO',
      senderId: 'wa-user-1',
      externalMessageId: 'ext-msg-100',
      kind: 'text',
      text: 'आज पांच किलो आटा आया है',
    });
    assert.equal(dup.deduplicated, true);

    // 3. Confirm
    const conf = await processWhatsAppInbound({
      channel: 'simulator',
      mode: 'DEMO',
      senderId: 'wa-user-1',
      externalMessageId: 'ext-msg-101',
      kind: 'text',
      text: 'हाँ',
    });
    assert.equal(conf.ok, true);
    assert.ok(conf.committed_transaction_id);

    const flourAfter = (db.prepare("SELECT current_stock FROM products WHERE name = 'Wheat Flour'").get() as { current_stock: number }).current_stock;
    assert.equal(flourAfter, flourBefore + 5000);

    // 4. Repeated confirmation does NOT double-commit
    const repeatConf = await processWhatsAppInbound({
      channel: 'simulator',
      mode: 'DEMO',
      senderId: 'wa-user-1',
      externalMessageId: 'ext-msg-102',
      kind: 'text',
      text: 'हाँ',
    });
    assert.equal(repeatConf.committed_transaction_id, null);
    const flourAfterRepeat = (db.prepare("SELECT current_stock FROM products WHERE name = 'Wheat Flour'").get() as { current_stock: number }).current_stock;
    assert.equal(flourAfterRepeat, flourAfter);

    // 5. Expired WhatsApp confirmation
    await processWhatsAppInbound({
      channel: 'simulator',
      mode: 'DEMO',
      senderId: 'wa-user-2',
      externalMessageId: 'ext-msg-200',
      kind: 'text',
      text: 'एक किलो चीनी आई है',
    });
    db.prepare("UPDATE pending_commands SET expires_at = '2020-01-01T00:00:00.000Z' WHERE sender_id = 'wa-user-2'").run();

    const expConf = await processWhatsAppInbound({
      channel: 'simulator',
      mode: 'DEMO',
      senderId: 'wa-user-2',
      externalMessageId: 'ext-msg-201',
      kind: 'text',
      text: 'Confirm',
    });
    assert.equal(expConf.committed_transaction_id, null);
  });

  it('handles AI unavailability gracefully for voice/image without corrupting inventory', async () => {
    const origKey = config.geminiApiKey;
    config.geminiApiKey = '';
    try {
      const form = new FormData();
      form.append('image', new Blob([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])], { type: 'image/png' }), 'bill.png');
      const res = await fetch(`${baseUrl}/api/ai/extract/image`, { method: 'POST', body: form });
      assert.equal(res.status, 503);
    } finally {
      config.geminiApiKey = origKey;
    }
  });

  it('disables legacy WhatsApp and keeps Telegram private', async () => {
    assert.equal((await fetch(`${baseUrl}/api/whatsapp/status`)).status, 404);
    assert.equal((await fetch(`${baseUrl}/webhooks/whatsapp`)).status, 404);
    assert.equal((await fetch(`${baseUrl}/api/telegram/report-preview`, {
      headers: { 'cf-ray': 'public-proxy' },
    })).status, 403);
  });

  it('verifies Telegram, honors the private allowlist, and reuses LIVE reports and bill confirmation', async () => {
    const chatId = 5417275479;
    const botId = 123456;
    config.telegramChatId = String(chatId);
    config.telegramBotToken = '123456:isolated-test';
    config.geminiApiKey = 'isolated-test-key';
    const chat = { id: chatId, type: 'private' };
    const from = { id: chatId, is_bot: false };
    const sent: Array<{ chat_id: string; text: string; reply_markup?: { inline_keyboard: [[{ callback_data: string }]] } }> = [];
    let getMeCalls = 0;
    let getChatCalls = 0;
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input, init) => {
      const url = new URL(String(input));
      if (url.hostname === '127.0.0.1') return originalFetch(input, init);
      if (url.hostname === 'generativelanguage.googleapis.com') {
        const payload = JSON.parse(String(init?.body));
        const image = payload.contents[0].parts[0].inlineData?.mimeType === 'image/png';
        const result = image ? {
          intent: 'PURCHASE', items: [{ original_name: 'Test Rice', qty: 2, unit: 'kg' }],
        } : { tool: 'stock', products: ['Test Rice'], transcript: 'How much Test Rice is in stock?' };
        return Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify(result) }] } }] });
      }
      assert.equal(url.hostname, 'api.telegram.org');
      if (url.pathname.includes('/file/')) {
        return new Response(url.pathname.endsWith('.ogg') ? Buffer.from('OggSfixtureAudio') :
          Buffer.from('89504e470d0a1a0a00000000', 'hex'));
      }
      const body = JSON.parse(String(init?.body ?? '{}'));
      let result: unknown;
      switch (url.pathname.split('/').at(-1)) {
        case 'getMe':
          getMeCalls++;
          result = { id: botId, is_bot: true, username: 'kirana_test_bot' };
          break;
        case 'getChat':
          getChatCalls++;
          assert.equal(body.chat_id, String(chatId));
          result = chat;
          break;
        case 'sendMessage':
          assert.equal(body.chat_id, String(chatId));
          sent.push(body);
          result = { message_id: sent.length, chat };
          break;
        case 'answerCallbackQuery':
          result = true;
          break;
        case 'getFile':
          result = { file_path: body.file_id === 'voice' ? 'voice/test.ogg' : 'photos/test.png' };
          break;
        default:
          throw new Error('Unexpected test API method');
      }
      return Response.json({ ok: true, result });
    }) as typeof fetch;
    const httpPost = (path: string, body: unknown) => fetch(`${baseUrl}${path}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    try {
      dbManager.switchMode('LIVE');
      assert.equal((await httpPost('/api/products', {
        name: 'Test Rice', base_unit: 'g', initial_stock_qty: 8, initial_stock_unit: 'kg',
      })).status, 201);
      dbManager.switchMode('DEMO');
      const db = dbManager.getDb('LIVE');
      const stock = () => (db.prepare("SELECT current_stock FROM products WHERE name='Test Rice'").get() as
        { current_stock: number }).current_stock;
      const previewResponse = await fetch(`${baseUrl}/api/telegram/report-preview?lang=en`);
      assert.equal(previewResponse.status, 200);
      const preview = await previewResponse.json() as { chat_verified: boolean; text: string; preview_hash: string };
      assert.equal(preview.chat_verified, true);
      assert.match(preview.text, /No sales records are available/);
      assert.equal((await httpPost('/api/telegram/send-report', { lang: 'en', confirm: false, preview_hash: preview.preview_hash })).status, 400);
      assert.equal((await httpPost('/api/telegram/send-report', { lang: 'en', confirm: true, preview_hash: '0'.repeat(64) })).status, 409);
      await Promise.all([1, 2].map(() => httpPost('/api/telegram/send-report', { lang: 'en', confirm: true, preview_hash: preview.preview_hash })));
      assert.equal(sent.length, 1);
      assert.equal(sent[0].text, preview.text);
      assert.equal(getMeCalls, 1);
      assert.ok(getChatCalls > 0);

      await processTelegramUpdate(botId, { update_id: 1, message: { from: { ...from, id: 1 }, chat, text: '/report' } });
      await processTelegramUpdate(botId, { update_id: 2, message: { from, chat: { ...chat, type: 'group' }, text: '/report' } });
      assert.equal(sent.length, 1);
      const report = { update_id: 3, message: { from, chat, text: '/report' } };
      await processTelegramUpdate(botId, report);
      await processTelegramUpdate(botId, report);
      assert.equal(sent.length, 2);

      await processTelegramUpdate(botId, { update_id: 4, message: { from, chat, voice: { file_id: 'voice' } } });
      assert.match(sent[2].text, /8 kg/);
      await processTelegramUpdate(botId, { update_id: 5, message: { from, chat, photo: [{ file_id: 'bill' }] } });
      assert.equal(stock(), 8000);
      const confirm = sent[3].reply_markup?.inline_keyboard[0][0].callback_data;
      assert.ok(confirm);
      await processTelegramUpdate(botId, { update_id: 6, callback_query: {
        id: 'authorized-confirm', from, message: { from, chat }, data: confirm,
      } });
      assert.equal(stock(), 10000);
      await processTelegramUpdate(botId, { update_id: 7, callback_query: {
        id: 'replayed-confirm', from, message: { from, chat }, data: confirm,
      } });
      assert.equal(stock(), 10000);

      config.geminiApiKey = '';
      await processTelegramUpdate(botId, { update_id: 8, message: { from, chat, text: '/stock Test Rice' } });
      assert.match(sent.at(-1)?.text ?? '', /10 kg/);

      const previous = sent.length;
      await runScheduledReportJob();
      assert.equal(sent.length, previous);
      config.enableScheduler = true;
      await Promise.all([runScheduledReportJob(), runScheduledReportJob()]);
      assert.equal(sent.length, previous + 1);
    } finally {
      globalThis.fetch = originalFetch;
      config.geminiApiKey = '';
      config.telegramBotToken = '';
      config.enableScheduler = false;
    }
  });
});
