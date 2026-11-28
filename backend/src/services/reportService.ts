import type Database from 'better-sqlite3';
import { AppMode, config, SupportedLang } from '../config/env.js';
import {
  computeWorkingCapitalInsights,
  ForecastScenario,
  generateAllForecasts,
  ProductForecastRow,
} from '../forecasting/forecastEngine.js';
import { formatBaseQuantity, getLocalizedProductName } from '../normalization/normalizer.js';
import { getLogicalDate } from './clock.js';
import { refreshDailySummary } from './salesIntegration.js';

export interface ReorderListItem {
  product_id: number;
  name: string;
  hindi_name: string | null;
  name_mr?: string | null;
  name_gu?: string | null;
  current_stock: number;
  display_stock: string;
  days_remaining: number | null;
  supplier_lead_days: number;
  recommended_order: number;
  display_recommended_order: string;
  reorder_pack_size: number;
  base_unit: string;
  purchase_price: number | null;
  reason: string;
  priority: 'CRITICAL' | 'REORDER';
}

export function buildReorderReport(
  db: Database.Database,
  mode: AppMode,
  shopId = 1,
  scenario: ForecastScenario = 'calendar'
): {
  mode: AppMode;
  forecast_date: string;
  scenario: ForecastScenario;
  items: ReorderListItem[];
  whatsapp_text_hi: string;
  whatsapp_text_en: string;
} {
  const fc = generateAllForecasts(db, mode, { shopId, scenario, persist: false });
  const items: ReorderListItem[] = fc.forecasts
    .filter((f) => (f.stock_status === 'CRITICAL' || f.stock_status === 'REORDER') && f.recommended_order > 0)
    .sort((a, b) => {
      if (a.stock_status !== b.stock_status) return a.stock_status === 'CRITICAL' ? -1 : 1;
      return (a.days_remaining ?? 0) - (b.days_remaining ?? 0);
    })
    .map((f) => ({
      product_id: f.product_id,
      name: f.name,
      hindi_name: f.hindi_name,
      current_stock: f.current_stock,
      display_stock: f.display_stock,
      days_remaining: f.days_remaining,
      supplier_lead_days: f.supplier_lead_days,
      recommended_order: f.recommended_order,
      display_recommended_order: f.display_recommended_order,
      reorder_pack_size: f.reorder_pack_size,
      base_unit: f.base_unit,
      purchase_price: f.purchase_price,
      reason: f.reason,
      priority: f.stock_status as 'CRITICAL' | 'REORDER',
    }));

  const hiLines = items.map((it) => `${it.hindi_name || it.name} — ${it.display_recommended_order}`);
  const enLines = items.map((it) => `${it.name} — ${it.display_recommended_order}`);

  const whatsappTextHi =
    items.length > 0
      ? `नमस्ते भैया, ये सामान भेज दीजिए:\n\n${hiLines.join('\n')}`
      : 'आज कोई नया ऑर्डर आवश्यक नहीं है।';

  const whatsappTextEn =
    items.length > 0
      ? `Hello, please send the following items:\n\n${enLines.join('\n')}`
      : 'No reorder items required today.';

  return {
    mode,
    forecast_date: fc.forecast_date,
    scenario,
    items,
    whatsapp_text_hi: whatsappTextHi,
    whatsapp_text_en: whatsappTextEn,
  };
}

function getPartialNotice(lang: SupportedLang): string {
  if (lang === 'hi') return 'आज की कुछ बिक्री अभी बाकी हो सकती है। यह रिपोर्ट उपलब्ध डेटा पर आधारित है।';
  if (lang === 'mr') return 'आजची काही विक्री अद्याप बाकी असू शकते. हा अहवाल उपलब्ध डेटावर आधारित आहे.';
  if (lang === 'gu') return 'આજનું કેટલુંક વેચાણ હજુ બાકી હોઈ શકે છે. આ રિપોર્ટ ઉપલબ્ધ ડેટા પર આધારિત છે.';
  return "Some of today's sales may still be missing. This report is based on the available data.";
}

export function buildWhatsAppTemplateData(params: {
  lang: SupportedLang;
  reportDate: string;
  bestSellerText: string;
  completeness: string;
  salesText?: string;
  purchasesText?: string;
  inventoryText?: string;
}) {
  const templateName = config.whatsappTemplates[params.lang] || config.whatsappTemplates.en;
  const coverageText = {
    en: { COMPLETE: 'Complete', PARTIAL: 'Partial', CONFIRMED_ZERO: 'Confirmed zero sales', MISSING: 'Sales unavailable' },
    hi: { COMPLETE: 'पूरी', PARTIAL: 'आंशिक', CONFIRMED_ZERO: 'शून्य बिक्री की पुष्टि', MISSING: 'बिक्री की जानकारी उपलब्ध नहीं' },
    mr: { COMPLETE: 'पूर्ण', PARTIAL: 'अपूर्ण', CONFIRMED_ZERO: 'शून्य विक्रीची पुष्टी', MISSING: 'विक्रीची माहिती उपलब्ध नाही' },
    gu: { COMPLETE: 'પૂર્ણ', PARTIAL: 'આંશિક', CONFIRMED_ZERO: 'શૂન્ય વેચાણની પુષ્ટિ', MISSING: 'વેચાણની માહિતી ઉપલબ્ધ નથી' },
  }[params.lang];
  const statusLabel = coverageText[params.completeness as keyof typeof coverageText] ?? coverageText.MISSING;
  const none = { en: 'None', hi: 'कोई नहीं', mr: 'एकही नाही', gu: 'કોઈ નહીં' }[params.lang];
  return {
    template_name: templateName,
    language_code:
      params.lang === 'hi' ? 'hi' : params.lang === 'mr' ? 'mr' : params.lang === 'gu' ? 'gu' : 'en',
    variables: [
      params.reportDate,
      params.salesText ? `${params.salesText} (${statusLabel})` : statusLabel,
      params.bestSellerText || statusLabel,
      params.purchasesText || none,
      params.inventoryText || none,
    ],
  };
}

export async function generateDailyReport(
  db: Database.Database,
  mode: AppMode,
  options: {
    shopId?: number;
    reportType?: 'MANUAL' | 'SCHEDULED';
    deliveryStatus?: string;
    lang?: SupportedLang;
    persistLog?: boolean;
  } = {}
): Promise<{
  skipped_duplicate: boolean;
  report_log_id: number | null;
  report_date: string;
  generated_at: string;
  language: SupportedLang;
  is_synthetic_demo: boolean;
  has_sales_data: boolean;
  products_count: number;
  data_completeness: string;
  summary_text: string;
  template_payload: ReturnType<typeof buildWhatsAppTemplateData>;
  critical: ProductForecastRow[];
  reorder: ProductForecastRow[];
  dead_stock: ProductForecastRow[];
  working_capital: ReturnType<typeof computeWorkingCapitalInsights>;
}> {
  const shopId = options.shopId ?? 1;
  const reportType = options.reportType ?? 'MANUAL';
  const reportDate = getLogicalDate(db, mode, shopId);

  const shop = db.prepare('SELECT name, preferred_language FROM shops WHERE id = ?').get(shopId) as
    | { name: string; preferred_language: string }
    | undefined;
  const lang = (options.lang ||
    (['en', 'hi', 'mr', 'gu'].includes(shop?.preferred_language || '')
      ? shop!.preferred_language
      : 'en')) as SupportedLang;

  if (reportType === 'SCHEDULED') {
    const existing = db
      .prepare("SELECT id FROM report_logs WHERE shop_id = ? AND report_date = ? AND report_type = 'SCHEDULED'")
      .get(shopId, reportDate) as { id: number } | undefined;
    if (existing) {
      return {
        skipped_duplicate: true,
        report_log_id: existing.id,
        report_date: reportDate,
        generated_at: new Date().toISOString(),
        language: lang,
        is_synthetic_demo: mode === 'DEMO',
        has_sales_data: false,
        products_count: 0,
        data_completeness: 'UNKNOWN',
        summary_text: 'Scheduled report already generated for today.',
        template_payload: buildWhatsAppTemplateData({
          lang,
          reportDate,
          bestSellerText: 'None',
          completeness: 'PARTIAL',
        }),
        critical: [],
        reorder: [],
        dead_stock: [],
        working_capital: computeWorkingCapitalInsights([]),
      };
    }
  }

  const todaySales = refreshDailySummary(db, mode, shopId, reportDate, lang, true);
  const fc = generateAllForecasts(db, mode, { shopId, scenario: 'calendar', persist: false });
  const productsCount = fc.forecasts.length;
  const hasSalesData = todaySales.products.length > 0;
  const critical = fc.forecasts.filter((f) => f.stock_status === 'CRITICAL');
  const reorder = fc.forecasts.filter((f) => f.stock_status === 'REORDER');
  const deadStock = fc.forecasts.filter((f) => f.stock_status === 'DEAD_STOCK');
  const toBuy = [...critical, ...reorder].filter((f) => f.recommended_order > 0);
  const workingCapital = computeWorkingCapitalInsights(fc.forecasts);

  const shopName = shop?.name || 'Kirana AI';
  const salesLines = todaySales.products
    .slice(0, 8)
    .map((p) => `${p.display_name} — ${p.display_quantity}`);
  const buyLines = toBuy
    .slice(0, 6)
    .map((b) => `${getLocalizedProductName(b, lang)} — ${b.display_recommended_order}`);
  const deadLines = deadStock
    .slice(0, 4)
    .map((d) => `${getLocalizedProductName(d, lang)} (${formatBaseQuantity(d.current_stock, d.base_unit).display})`);

  const bestSellerText = todaySales.top_by_unit.map((top) => `${top.display_name} (${top.display_quantity})`).join(', ');
  const noForecast = fc.forecasts.some((item) => item.stock_status === 'INSUFFICIENT_DATA');
  const noForecastNote = {
    en: 'There is not enough verified sales history for purchase recommendations.',
    hi: 'खरीद सुझाव देने के लिए पर्याप्त सत्यापित बिक्री रिकॉर्ड नहीं हैं।',
    mr: 'खरेदी सुचवण्यासाठी पुरेशा पडताळलेल्या विक्री नोंदी नाहीत.',
    gu: 'ખરીદીની ભલામણ કરવા પૂરતી ચકાસેલી વેચાણ નોંધ નથી.',
  };
  const outOfStock = fc.forecasts.filter((item) => item.current_stock === 0).slice(0, 6);
  const outOfStockHeading = { en: 'Out of stock', hi: 'स्टॉक खत्म', mr: 'साठा संपला', gu: 'સ્ટોક ખતમ' };
  const stockLine = outOfStock.length
    ? `${outOfStockHeading[lang]} — ${outOfStock.map((item) => getLocalizedProductName(item, lang)).join(', ')}`
    : '';
  const zeroSalesNote = { en: 'Zero sales confirmed for today.', hi: 'आज शून्य बिक्री की पुष्टि हुई है।',
    mr: 'आज शून्य विक्रीची पुष्टी झाली आहे.', gu: 'આજે શૂન્ય વેચાણની પુષ્ટિ થઈ છે.' };

  const partialWarning =
    todaySales.data_completeness === 'PARTIAL'
      ? `\n⚠️ ${getPartialNotice(lang)}`
      : '';

  const demoPrefix = mode === 'DEMO' ? '[SIMULATED DEMO REPORT — NOT FOR LIVE WHATSAPP]\n' : '';
  const priceHeading = { en: 'Estimated purchase cost', hi: 'अनुमानित खरीद खर्च', mr: 'अंदाजे खरेदी खर्च', gu: 'અંદાજિત ખરીદી ખર્ચ' };
  const estCostLine = workingCapital.estimated_reorder_cost !== null && toBuy.length > 0
    ? `${priceHeading[lang]} ₹${Math.round(workingCapital.estimated_reorder_cost).toLocaleString('en-IN')}`
    : '';

  const noProductsNote = {
    en: 'No products or sales records are available in the LIVE store yet.',
    hi: 'लाइव स्टोर में अभी कोई उत्पाद या बिक्री रिकॉर्ड उपलब्ध नहीं है।',
    mr: 'लाइव्ह स्टोअरमध्ये अद्याप कोणतेही उत्पादन किंवा विक्री नोंदी उपलब्ध नाहीत.',
    gu: 'લાઇવ સ્ટોરમાં હજુ સુધી કોઈ પ્રોડક્ટ કે વેચાણ રેકોર્ડ ઉપલબ્ધ નથી.',
  };
  const noSalesNote = {
    en: `No sales records are available for today (${reportDate}).`,
    hi: `आज (${reportDate}) के लिए कोई बिक्री रिकॉर्ड उपलब्ध नहीं है।`,
    mr: `आज (${reportDate}) साठी कोणतीही विक्री नोंद उपलब्ध नाही.`,
    gu: `આજે (${reportDate}) માટે કોઈ વેચાણ રેકોર્ડ ઉપલબ્ધ નથી.`,
  };

  const salesNote = todaySales.data_completeness === 'CONFIRMED_ZERO' ? zeroSalesNote[lang] : noSalesNote[lang];
  let summaryText = '';
  if (lang === 'hi') {
    summaryText = [
      `${demoPrefix}नमस्ते! ${shopName} की दैनिक रिपोर्ट (${reportDate}):`,
      '',
      'आज की बिक्री:',
      ...(salesLines.length ? salesLines : [salesNote]),
      bestSellerText ? `\nसबसे अधिक बिक्री: ${bestSellerText}` : '',
      '',
      'कल खरीदने योग्य सामान:',
      ...(buyLines.length
        ? buyLines
        : [productsCount === 0 ? noProductsNote.hi : noForecast ? noForecastNote.hi : 'अभी कोई नया ऑर्डर आवश्यक नहीं है।']),
      deadLines.length ? `\nनहीं बिक रहा (30 दिन): ${deadLines.join(', ')}` : '',
      workingCapital.estimated_reorder_cost !== null
        ? `\nअनुमानित खरीद खर्च: ₹${Math.round(workingCapital.estimated_reorder_cost).toLocaleString('en-IN')}`
        : '',
      stockLine,
      partialWarning,
    ]
      .filter((s) => s !== '')
      .join('\n');
  } else if (lang === 'mr') {
    summaryText = [
      `${demoPrefix}नमस्कार! ${shopName} चा दैनिक अहवाल (${reportDate}):`,
      '',
      'आजची विक्री:',
      ...(salesLines.length ? salesLines : [salesNote]),
      bestSellerText ? `\nसर्वाधिक विक्री: ${bestSellerText}` : '',
      '',
      'उद्या खरेदीसाठी सामान:',
      ...(buyLines.length
        ? buyLines
        : [productsCount === 0 ? noProductsNote.mr : noForecast ? noForecastNote.mr : 'सध्या नवीन ऑर्डरची आवश्यकता नाही.']),
      deadLines.length ? `\nविक्री नसलेले (30 दिवस): ${deadLines.join(', ')}` : '',
      workingCapital.estimated_reorder_cost !== null
        ? `\nअंदाजे खरेदी खर्च: ₹${Math.round(workingCapital.estimated_reorder_cost).toLocaleString('en-IN')}`
        : '',
      stockLine,
      partialWarning,
    ]
      .filter((s) => s !== '')
      .join('\n');
  } else if (lang === 'gu') {
    summaryText = [
      `${demoPrefix}નમસ્તે! ${shopName} નો દૈનિક રિપોર્ટ (${reportDate}):`,
      '',
      'આજનું વેચાણ:',
      ...(salesLines.length ? salesLines : [salesNote]),
      bestSellerText ? `\nસૌથી વધુ વેચાણ: ${bestSellerText}` : '',
      '',
      'આવતીકાલે ખરીદવાનો માલ:',
      ...(buyLines.length
        ? buyLines
        : [productsCount === 0 ? noProductsNote.gu : noForecast ? noForecastNote.gu : 'હાલમાં નવા ઓર્ડરની જરૂર નથી.']),
      deadLines.length ? `\nવેચાણ વગરનો માલ (30 દિવસ): ${deadLines.join(', ')}` : '',
      workingCapital.estimated_reorder_cost !== null
        ? `\nઅંદાજિત ખરીદી ખર્ચ: ₹${Math.round(workingCapital.estimated_reorder_cost).toLocaleString('en-IN')}`
        : '',
      stockLine,
      partialWarning,
    ]
      .filter((s) => s !== '')
      .join('\n');
  } else {
    summaryText = [
      `${demoPrefix}Good evening! Here is ${shopName}'s shop report (${reportDate}).`,
      '',
      "Today's Sales:",
      ...(salesLines.length ? salesLines : [salesNote]),
      bestSellerText ? `\nBest Selling: ${bestSellerText}` : '',
      '',
      'Products to Buy Tomorrow:',
      ...(buyLines.length
        ? buyLines
        : [productsCount === 0 ? noProductsNote.en : noForecast ? noForecastNote.en : 'You have enough stock. No purchase needed right now.']),
      deadLines.length ? `\nNot Selling (30 complete days): ${deadLines.join(', ')}` : '',
      estCostLine ? `\n${estCostLine}` : '',
      stockLine,
      partialWarning,
    ]
      .filter((s) => s !== '')
      .join('\n');
  }

  const templatePayload = buildWhatsAppTemplateData({
    lang,
    reportDate,
    bestSellerText,
    completeness: todaySales.data_completeness,
    salesText: salesLines.join(' · '),
    purchasesText: buyLines.length ? [...buyLines, estCostLine].filter(Boolean).join(' · ')
      : (productsCount === 0 ? noProductsNote[lang] : noForecast ? noForecastNote[lang] : ''),
    inventoryText: [stockLine, ...deadLines].filter(Boolean).join(' · '),
  });

  const generatedAt = new Date().toISOString();
  let reportLogId: number | null = null;
  if (options.persistLog !== false) {
    const info = db.prepare(
      `INSERT INTO report_logs (shop_id, report_date, report_type, generated_at, delivery_status, content)
       VALUES (?, ?, ?, ?, ?, ?)`
    ).run(shopId, reportDate, reportType, generatedAt, options.deliveryStatus || 'WEBSITE_PREVIEW', summaryText);
    reportLogId = Number(info.lastInsertRowid);
  }

  return {
    skipped_duplicate: false,
    report_log_id: reportLogId,
    report_date: reportDate,
    generated_at: generatedAt,
    language: lang,
    is_synthetic_demo: mode === 'DEMO',
    has_sales_data: hasSalesData,
    products_count: productsCount,
    data_completeness: todaySales.data_completeness,
    summary_text: summaryText,
    template_payload: templatePayload,
    critical,
    reorder,
    dead_stock: deadStock,
    working_capital: workingCapital,
  };
}
