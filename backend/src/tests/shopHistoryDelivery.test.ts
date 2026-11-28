import assert from 'node:assert/strict';
import { test } from 'node:test';
import { config } from '../config/env.js';
import { dbManager } from '../database/db.js';
import { ensureLiveShop } from '../database/seed.js';
import { extractWithGemini } from '../ai/geminiService.js';
import { handleReadOnlyAssistantQuestion } from '../ai/readOnlyAssistant.js';
import { deliverAssistantReport } from '../telegram/assistantDelivery.js';
import { packageSizeMatches } from '../normalization/normalizer.js';
import { getRealIndiaDate } from '../services/clock.js';

test('bill matching and Telegram actions reuse structured responses and verified private delivery', async () => {
  const saved = { useSupabase: config.useSupabase, geminiApiKey: config.geminiApiKey,
    telegramBotToken: config.telegramBotToken, telegramChatId: config.telegramChatId };
  const originalFetch = globalThis.fetch;
  Object.assign(config, { useSupabase: true, geminiApiKey: 'isolated-test-key', telegramBotToken: '999991:mock', telegramChatId: '5417275479' });
  const db = dbManager.getDb('LIVE');
  ensureLiveShop(db);
  const today = getRealIndiaDate();
  const insert = db.prepare("INSERT INTO products (shop_id,name,base_unit,current_stock,created_at,updated_at) VALUES (1,?,'pcs',12,?,?)");
  insert.run('Mustard Oil 1 L', today, today);
  insert.run('Wheat Flour 1 kg', today, today);
  insert.run('Fortune Mustard Oil 1 L', today, today);
  const rice = insert.run('Rice 1 kg', today, today).lastInsertRowid;
  db.prepare('INSERT INTO product_aliases (product_id,alias,normalized_alias,is_user_defined) VALUES (?,?,?,1)')
    .run(rice, 'Store Chawal 1 kg', 'store chawal 1 kg');
  const ledger = new Map<string, string>();
  let modelCalls = 0;
  let sends = 0;
  let privateChat = true;
  let telegramFailure = false;
  let output: Record<string, unknown> = {
    intent: 'PURCHASE', items: [
      { original_name: 'Mustard Oil 1L', normalized_name: 'Mustard Oil', qty: 45, unit: 'bottles', rate: 10, amount: 450 },
      { original_name: 'Atta 5 kg', normalized_name: 'Atta 1 kg', qty: 1, unit: 'bag' },
      { original_name: 'Mustard Oil 1 L', qty: 1, unit: 'box' },
      { original_name: 'Atta Bag', pack_size: '1000 g', qty: 2, unit: 'bags' },
      { original_name: 'Fortune Mustard Oil 1000 mL', qty: 2, unit: 'pieces' },
      { original_name: 'Dhara Mustard Oil 1 L', normalized_name: 'Fortune Mustard Oil 1 L', qty: 2, unit: 'bottles' },
      { original_name: 'Store Chawal 1000 g', qty: 3, unit: 'packets' },
      { original_name: 'Wheat Flour', qty: 1, unit: 'pack' },
    ],
  };
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    if (url.hostname === 'generativelanguage.googleapis.com') {
      modelCalls++;
      return Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify(output) }] } }] });
    }
    if (url.hostname === 'api.telegram.org') {
      const chat = { type: privateChat ? 'private' : 'group', id: Number(config.telegramChatId) };
      const method = url.pathname.split('/').at(-1);
      if (method === 'getMe') return Response.json({ ok: true, result: { id: 999991, is_bot: true, username: 'isolated_bot' } });
      assert.equal(body.chat_id, config.telegramChatId);
      if (method === 'getChat') return Response.json({ ok: true, result: chat });
      sends++;
      return telegramFailure ? Response.json({ ok: false }, { status: 503 })
        : Response.json({ ok: true, result: { chat, message_id: sends } });
    }
    assert.equal(url.hostname, 'lueznygkgskwpcyaapnm.supabase.co');
    if (url.pathname.endsWith('kirana_daily_stock_entries')) return Response.json([]);
    assert.match(url.pathname, /kirana_report_deliveries$/);
    const key = url.searchParams.get('request_id')?.slice(3) ?? body.request_id;
    if (init?.method === 'POST') {
      if (ledger.has(key)) return Response.json([]);
      ledger.set(key, 'pending');
      return Response.json([{ request_id: key }], { status: 201 });
    }
    if (init?.method === 'PATCH') {
      ledger.set(key, body.status);
      return new Response(null, { status: 204 });
    }
    return Response.json(ledger.has(key) ? [{ status: ledger.get(key) }] : []);
  };

  try {
    const photo = { source: 'photo', mimeType: 'image/png', mediaBuffer: Buffer.from('isolated image'),
      selectedMode: 'ADD_STOCK', shopId: 1 } as const;
    assert.equal(packageSizeMatches('Oil 0.5 L', 'Oil 500 ml'), true);
    assert.equal(packageSizeMatches('Atta 5 kg', 'Atta 1 kg'), false);
    const extract = await extractWithGemini(db, photo);
    assert.equal(extract.items[0].base_qty, 45);
    assert.equal(extract.items[1].product_id, null);
    assert.deepEqual(extract.items[1].new_product, { name: 'Atta 5 kg', selling_price: null });
    assert.equal(extract.items[1].unit, 'pack');
    assert.equal(extract.items[1].needs_review, false);
    assert.equal(extract.items[2].needs_review, true);
    assert.equal(extract.items[3].normalized_name, 'Wheat Flour 1 kg');
    assert.equal(extract.items[4].normalized_name, 'Fortune Mustard Oil 1 L');
    assert.equal(extract.items[5].product_id, null);
    assert.equal(extract.items[6].normalized_name, 'Rice 1 kg');
    assert.equal(extract.items[7].product_id, null);
    assert.equal(extract.items[7].new_product, undefined);
    assert.equal(extract.items[7].ambiguous_candidates?.[0]?.name, 'Wheat Flour 1 kg');
    await extractWithGemini(db, photo);
    assert.equal(modelCalls, 1);

    output = { tool: 'sales', metric: 'revenue', products: [], period: { start: today, end: today }, deliver: true };
    const sales = await handleReadOnlyAssistantQuestion({ mode: 'LIVE', lang: 'en', text: 'Send today’s sales to Telegram.', session: 'one' });
    assert.equal(sales.deliver, true);
    assert.match(sales.answer_text, new RegExp(today));
    assert.match(await deliverAssistantReport('a'.repeat(36), sales.answer_text, 'en'), /accepted/i);
    assert.match(await deliverAssistantReport('a'.repeat(36), sales.answer_text, 'en'), /accepted/i);
    assert.equal(sends, 1);

    output = { tool: 'received', products: [], period: { start: today, end: today }, deliver: true, transcript: 'Aaj ka supplier bill Telegram par bhejo.' };
    const voice = await handleReadOnlyAssistantQuestion({ mode: 'LIVE', lang: 'en', audioBuffer: Buffer.from('audio'), mimeType: 'audio/ogg' });
    assert.equal(voice.deliver, true);
    assert.match(voice.answer_text, /Earlier coverage is unverified/);
    assert.equal(modelCalls, 3);
    assert.match(await deliverAssistantReport('malformed', voice.answer_text, 'en'), /unavailable/i);
    privateChat = false;
    assert.match(await deliverAssistantReport('b'.repeat(36), voice.answer_text, 'en'), /unavailable/i);
    assert.equal(sends, 1);

    privateChat = true;
    telegramFailure = true;
    assert.match(await deliverAssistantReport('c'.repeat(36), voice.answer_text, 'en'), /not confirmed/i);
    assert.match(await deliverAssistantReport('c'.repeat(36), voice.answer_text, 'en'), /not confirmed/i);
    assert.equal(sends, 2);

    output = { tool: 'sales', products: [], deliver: true };
    const ambiguous = await handleReadOnlyAssistantQuestion({ mode: 'LIVE', lang: 'en', text: 'Send a sales report.' });
    assert.equal(Boolean(ambiguous.deliver), false);
    assert.equal(ambiguous.intent, 'UNKNOWN');
    output = { tool: 'refuse', products: [] };
    const denied = await handleReadOnlyAssistantQuestion({ mode: 'LIVE', lang: 'en', text: 'Send this to chat id 123.' });
    assert.equal(denied.intent, 'MUTATION_REFUSED');
    assert.equal(Boolean(denied.deliver), false);
  } finally {
    globalThis.fetch = originalFetch;
    dbManager.closeAll();
    Object.assign(config, saved);
  }
});
