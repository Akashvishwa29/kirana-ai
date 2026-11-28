function assistantSessionHeaders(): Record<string, string> {
  const makeId = () => Array.from(crypto.getRandomValues(new Uint8Array(18)),
    (byte) => byte.toString(16).padStart(2, '0')).join('');
  const key = 'kirana-assistant-session';
  const session = sessionStorage.getItem(key) ?? makeId();
  sessionStorage.setItem(key, session);
  return { 'X-Kirana-Assistant-Session': session, 'X-Kirana-Assistant-Request': makeId() };
}

export class ApiError extends Error {
  status: number;
  code?: string;
  details?: unknown;
  constructor(status: number, message: string, code?: string, details?: unknown) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new ApiError(
      res.status,
      data.error || `Request failed (${res.status})`,
      data.code || data.error_code,
      data.remediation || data.details
    );
  }
  return data as T;
}

export interface TelegramReportPreview {
  configured: boolean;
  bot_username: string | null;
  chat_verified: boolean;
  error: string | null;
  report_date: string;
  text: string;
  preview_hash: string;
  attempt: { delivery_status: string; error_message: string | null } | null;
}

export const api = {
  health: () =>
    request<{
      ok: boolean;
      mode: 'DEMO' | 'LIVE';
      logical_date: string;
      timezone: string;
      gemini_configured: boolean;
      telegram_configured: boolean;
    }>('/api/health'),

  dashboard: (scenario = 'calendar') => request<any>(`/api/dashboard?scenario=${scenario}`),

  products: (params?: { search?: string; status?: string; archived?: boolean }) => {
    const qs = new URLSearchParams();
    if (params?.search) qs.set('search', params.search);
    if (params?.status) qs.set('status', params.status);
    if (params?.archived) qs.set('archived', 'true');
    return request<{ ok: boolean; mode: string; products: any[] }>(`/api/products?${qs.toString()}`);
  },

  createProduct: (body: any) =>
    request<any>('/api/products', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),

  updateProduct: (id: number, body: any) =>
    request<any>(`/api/products/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),

  addAlias: (id: number, alias: string) =>
    request<any>(`/api/products/${id}/aliases`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ alias }),
    }),

  extractText: (body: { text: string; selected_mode: string; prefer_local?: boolean }) =>
    request<any>('/api/command/text', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),

  extractVoice: (formData: FormData) =>
    request<any>('/api/ai/extract/voice', { method: 'POST', body: formData }),

  extractImage: (formData: FormData) =>
    request<any>('/api/ai/extract/image', { method: 'POST', body: formData }),

  commitTransaction: (body: any) =>
    request<any>('/api/transactions/commit', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),

  reverseTransaction: (id: number, reason?: string) =>
    request<any>(`/api/transactions/${id}/reverse`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason }),
    }),

  transactions: (params?: { type?: string; search?: string; product_id?: number }) => {
    const qs = new URLSearchParams();
    if (params?.type) qs.set('type', params.type);
    if (params?.search) qs.set('search', params.search);
    if (params?.product_id) qs.set('product_id', String(params.product_id));
    return request<any>(`/api/transactions?${qs.toString()}`);
  },

  physicalStockCount: (body: {
    product_id: number;
    counted_qty: number;
    unit: string;
    notes?: string;
    idempotency_key: string;
  }) =>
    request<any>('/api/inventory/physical-count', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),

  setupOpeningStock: (body: {
    baseline_date: string;
    confirm: true;
    entries: Array<{ product_id: number; qty: number; unit: string }>;
  }) =>
    request<any>('/api/inventory/opening-stock', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),

  shopHistory: (date: string, kind: 'sales' | 'stock', signal?: AbortSignal) =>
    request<{ status: string; total: number | null; units?: Record<string, number>; items: Array<{
      product_name: string; unit: string; quantity?: number; quantity_received?: number; price?: number | null;
      revenue?: number | null; purchase_rate?: number | null; line_total?: number | null;
      supplier_name?: string | null; invoice_number?: string | null;
    }> }>(`/api/shop-history?${new URLSearchParams({ date, kind })}`, { signal }),

  salesToday: (lang = 'en', date?: string) =>
    request<any>(`/api/sales/today?${new URLSearchParams(date ? { lang, date } : { lang })}`),
  salesImports: () => request<any>('/api/sales/imports'),
  importSalesCsv: (body: {
    csv_text: string;
    filename?: string;
    source?: string;
    import_mode: 'analytics_only' | 'inventory_affecting';
    authorize_inventory_sync?: boolean;
    confirm_not_already_deducted?: boolean;
    mark_days_complete?: boolean;
  }) =>
    request<any>('/api/sales/import-csv', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),

  closeSalesDay: (body?: { date?: string; notes?: string }) =>
    request<any>('/api/sales/close-day', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body || {}),
    }),

  askAssistantText: (text: string, lang: string) =>
    request<any>('/api/assistant/ask', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...assistantSessionHeaders() },
      body: JSON.stringify({ text, lang }),
    }),

  askAssistantVoice: (formData: FormData) =>
    request<any>('/api/assistant/ask', { method: 'POST', headers: assistantSessionHeaders(), body: formData }),

  quickAnswer: (type: 'TODAY_SALES' | 'BEST_SELLERS' | 'WHAT_TO_BUY' | 'LOW_STOCK' | 'WEEKLY_SALES', lang: string) =>
    request<any>('/api/assistant/quick-answer', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...assistantSessionHeaders() },
      body: JSON.stringify({ type, lang }),
    }),

  budgetPlan: (budget_inr: number, lang: string) =>
    request<any>('/api/assistant/budget', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ budget_inr, lang }),
    }),

  generateForecast: (body: { scenario: string; multiplier?: number; persist?: boolean }) =>
    request<any>('/api/forecast/generate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),

  reorderReport: (scenario = 'calendar') => request<any>(`/api/reports/reorder?scenario=${scenario}`),

  dailyReport: (generate = false, lang?: string) =>
    request<any>(`/api/reports/daily?generate=${generate}${lang ? `&lang=${lang}` : ''}`),

  samples: () => request<any>('/api/samples'),
  settings: () => request<any>('/api/settings'),
  updateSettings: (body: any) =>
    request<any>('/api/settings', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),

  switchMode: (mode: 'DEMO' | 'LIVE') =>
    request<any>('/api/mode', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode }),
    }),

  createBackup: () => request<any>('/api/backup', { method: 'POST' }),
  listBackups: () => request<any>('/api/backups'),
  restoreBackup: (filename: string, confirm: boolean) =>
    request<any>('/api/restore', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ filename, confirm }),
    }),

  resetDemo: (confirm_text: string) =>
    request<any>('/api/demo/reset', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ confirm_text }),
    }),


  telegramReportPreview: (lang: string) =>
    request<TelegramReportPreview>(`/api/telegram/report-preview?lang=${encodeURIComponent(lang)}`),
  telegramSendReport: (body: { lang: string; confirm: true; preview_hash: string }) =>
    request('/api/telegram/send-report', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
};
