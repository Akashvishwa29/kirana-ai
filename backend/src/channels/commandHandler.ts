import type Database from 'better-sqlite3';
import { AppMode } from '../config/env.js';
import { dbManager } from '../database/db.js';
import { extractWithGemini, isGeminiConfigured } from '../ai/geminiService.js';
import { generateAllForecasts } from '../forecasting/forecastEngine.js';
import { ExtractionResult, parseCommandLocally, SelectedTransactionMode } from '../normalization/localParser.js';
import { formatBaseQuantity, ProductRecord, resolveProductName } from '../normalization/normalizer.js';
import { getLogicalDate } from '../services/clock.js';
import { createPreviewToken } from '../services/transactionEngine.js';

export interface IncomingCommandRequest {
  channel: 'website' | 'whatsapp' | 'simulator' | 'telegram';
  senderId: string;
  messageId: string;
  mode: AppMode;
  shopId?: number;
  selectedMode?: SelectedTransactionMode;
  payload: {
    kind: 'text' | 'voice' | 'photo';
    text?: string;
    mediaBuffer?: Buffer;
    mimeType?: string;
    documentHash?: string;
    preferLocal?: boolean;
  };
}

export interface IncomingCommandResponse {
  ok: true;
  mode: AppMode;
  channel: string;
  message_id: string;
  extraction: ExtractionResult;
  preview_token: string | null;
  preview_expires_at: string | null;
  document_hash: string | null;
  query_answer: {
    en: string;
    hi: string;
    data: unknown;
  } | null;
  ai_warning: string | null;
}

function answerQuery(
  db: Database.Database,
  mode: AppMode,
  shopId: number,
  extraction: ExtractionResult
): { en: string; hi: string; data: unknown } | null {
  const logicalToday = getLogicalDate(db, mode, shopId);

  if (extraction.intent === 'STOCK_QUERY') {
    const targetName = extraction.items[0]?.normalized_name || extraction.query_product;
    if (targetName) {
      const res = resolveProductName(db, shopId, targetName);
      if (res.status === 'MATCHED' && res.product) {
        const p = res.product;
        const disp = formatBaseQuantity(p.current_stock, p.base_unit).display;
        return {
          en: `Current stock of ${p.name}: ${disp}.`,
          hi: `आपके पास ${p.hindi_name || p.name} का वर्तमान स्टॉक ${disp} है।`,
          data: { product_id: p.id, name: p.name, current_stock: p.current_stock, display_stock: disp },
        };
      }
      if (res.status === 'AMBIGUOUS') {
        const opts = res.candidates.map((c) => c.name).join(', ');
        return {
          en: `Multiple matching products found (${opts}). Please specify which one.`,
          hi: `एक से अधिक उत्पाद मिले (${opts})। कृपया सही नाम बताएं।`,
          data: { ambiguous: res.candidates },
        };
      }
    }
    const all = db
      .prepare('SELECT id, name, hindi_name, current_stock, base_unit FROM products WHERE shop_id = ? AND is_archived = 0 ORDER BY current_stock ASC LIMIT 5')
      .all(shopId) as ProductRecord[];
    return {
      en: `Lowest stock items: ${all.map((p) => `${p.name} (${formatBaseQuantity(p.current_stock, p.base_unit).display})`).join(', ')}.`,
      hi: `सबसे कम स्टॉक वाले उत्पाद: ${all.map((p) => `${p.hindi_name || p.name} (${formatBaseQuantity(p.current_stock, p.base_unit).display})`).join(', ')}।`,
      data: all,
    };
  }

  if (extraction.intent === 'SALES_QUERY') {
    const targetName = extraction.items[0]?.normalized_name || extraction.query_product;
    if (targetName) {
      const res = resolveProductName(db, shopId, targetName);
      if (res.status === 'MATCHED' && res.product) {
        const p = res.product;
        const row = db
          .prepare(
            'SELECT COALESCE(SUM(quantity), 0) as total FROM sales_history WHERE shop_id = ? AND product_id = ? AND sale_date = ?'
          )
          .get(shopId, p.id, logicalToday) as { total: number };
        const disp = formatBaseQuantity(Math.max(0, row.total), p.base_unit).display;
        return {
          en: `${p.name} sold on ${logicalToday}: ${disp}.`,
          hi: `${logicalToday} को ${p.hindi_name || p.name} की बिक्री: ${disp}।`,
          data: { product_id: p.id, name: p.name, date: logicalToday, sold_base: row.total, display_sold: disp },
        };
      }
    }
    const rows = db
      .prepare(
        `SELECT p.name, p.hindi_name, p.base_unit, COALESCE(SUM(sh.quantity), 0) as total
         FROM sales_history sh
         JOIN products p ON p.id = sh.product_id
         WHERE sh.shop_id = ? AND sh.sale_date = ?
         GROUP BY p.id HAVING total > 0`
      )
      .all(shopId, logicalToday) as Array<{ name: string; hindi_name: string | null; base_unit: ProductRecord['base_unit']; total: number }>;

    if (rows.length === 0) {
      return {
        en: `No sales recorded yet for ${logicalToday}.`,
        hi: `${logicalToday} के लिए अभी तक कोई बिक्री दर्ज नहीं हुई है।`,
        data: { date: logicalToday, items: [] },
      };
    }
    return {
      en: `Sales on ${logicalToday}: ${rows.map((r) => `${r.name} ${formatBaseQuantity(r.total, r.base_unit).display}`).join(', ')}.`,
      hi: `${logicalToday} की बिक्री: ${rows.map((r) => `${r.hindi_name || r.name} ${formatBaseQuantity(r.total, r.base_unit).display}`).join(', ')}।`,
      data: { date: logicalToday, items: rows },
    };
  }

  if (extraction.intent === 'FORECAST_QUERY') {
    const fc = generateAllForecasts(db, mode, { shopId, scenario: 'calendar', persist: false });
    const needOrder = fc.forecasts.filter((f) => f.stock_status === 'CRITICAL' || f.stock_status === 'REORDER');
    if (needOrder.length === 0) {
      return {
        en: 'All tracked products have healthy stock for the current forecast horizon.',
        hi: 'सभी ट्रैक किए गए उत्पादों का स्टॉक अभी पर्याप्त है।',
        data: [],
      };
    }
    return {
      en: `Recommended reorders: ${needOrder.map((f) => `${f.name} (${f.display_recommended_order}, ${f.stock_status})`).join(', ')}.`,
      hi: `मंगवाने योग्य सामान: ${needOrder.map((f) => `${f.hindi_name || f.name} (${f.display_recommended_order})`).join(', ')}।`,
      data: needOrder,
    };
  }

  return null;
}

/**
 * Channel-independent command handler shared by Website, WhatsApp Simulator, and Live Meta WhatsApp.
 */
export async function handleIncomingCommand(req: IncomingCommandRequest): Promise<IncomingCommandResponse> {
  const shopId = req.shopId ?? 1;
  const db = dbManager.getDb(req.mode);
  const selectedMode = req.selectedMode ?? 'AUTO';

  let extraction: ExtractionResult;
  let aiWarning: string | null = null;

  if (req.payload.kind === 'text') {
    const rawText = (req.payload.text || '').trim();
    if (!rawText) {
      throw new Error('Command text cannot be empty');
    }

    if (!req.payload.preferLocal && isGeminiConfigured()) {
      try {
        extraction = await extractWithGemini(db, {
          shopId,
          source: req.channel === 'whatsapp' ? 'whatsapp' : 'text',
          selectedMode,
          text: rawText,
        });
      } catch (err) {
        aiWarning = `Gemini unavailable (${err instanceof Error ? err.message : 'error'}); used local deterministic parser.`;
        extraction = parseCommandLocally(db, shopId, rawText, selectedMode, req.channel === 'whatsapp' ? 'whatsapp' : 'text');
      }
    } else {
      if (!isGeminiConfigured() && !req.payload.preferLocal) {
        aiWarning = 'Gemini API key is not configured; using local deterministic parser.';
      }
      extraction = parseCommandLocally(db, shopId, rawText, selectedMode, req.channel === 'whatsapp' ? 'whatsapp' : 'text');
    }
  } else if (req.payload.kind === 'voice' || req.payload.kind === 'photo') {
    if (!req.payload.mediaBuffer || !req.payload.mimeType) {
      throw new Error(`Missing media buffer or mime type for ${req.payload.kind}`);
    }
    if (!isGeminiConfigured()) {
      const err = new Error(
        `Gemini API key is required for live ${req.payload.kind} processing. Configure GEMINI_API_KEY in .env or use manual text/sample fixtures.`
      );
      (err as Error & { status?: number }).status = 503;
      throw err;
    }
    extraction = await extractWithGemini(db, {
      shopId,
      source: req.payload.kind,
      selectedMode,
      mediaBuffer: req.payload.mediaBuffer,
      mimeType: req.payload.mimeType,
    });
  } else {
    throw new Error('Unsupported command payload kind');
  }

  const queryAnswer = answerQuery(db, req.mode, shopId, extraction);

  let previewToken: string | null = null;
  let previewExpiresAt: string | null = null;

  const isMutationIntent = ['PURCHASE', 'SALE', 'SUPPLIER_RETURN', 'CUSTOMER_RETURN', 'UNKNOWN'].includes(
    extraction.intent
  );

  if (isMutationIntent && !queryAnswer) {
    const created = createPreviewToken(db, {
      shopId,
      mode: req.mode,
      channel: req.channel,
      senderId: req.senderId,
      payload: {
        extraction,
        documentHash: req.payload.documentHash ?? null,
      },
    });
    previewToken = created.token;
    previewExpiresAt = created.expiresAt;
  }

  return {
    ok: true,
    mode: req.mode,
    channel: req.channel,
    message_id: req.messageId,
    extraction,
    preview_token: previewToken,
    preview_expires_at: previewExpiresAt,
    document_hash: req.payload.documentHash ?? null,
    query_answer: queryAnswer,
    ai_warning: aiWarning,
  };
}
