const tables = ['kirana_demo_inventory', 'kirana_demo_sales'] as const;
type KiranaTable = typeof tables[number];

export async function readKiranaTable(table: KiranaTable) {
  const url = 'https://lueznygkgskwpcyaapnm.supabase.co/rest/v1/';
  const key = process.env.SUPABASE_SECRET_KEY?.trim();
  if (!key) throw new Error('SUPABASE_SECRET_KEY is missing.');

  const rows: Record<string, unknown>[] = [];
  const order = table === 'kirana_demo_inventory' ? 'sku.asc' : 'sale_date.asc,sku.asc';
  const select = table === 'kirana_demo_inventory'
    ? 'sku,unit,product_name,opening_quantity,remaining_quantity,purchase_price,selling_price'
    : 'sku,sale_date,quantity_sold,revenue';
  for (;;) {
    const query = new URLSearchParams({ select, order, limit: '100', offset: String(rows.length) });
    const response = await fetch(`${url}${table}?${query}`, {
      headers: { apikey: key, Accept: 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(10000),
    }).catch(() => null);
    if (!response?.ok) throw new Error(`Supabase ${table} read failed (${response?.status ?? 'network error'}).`);
    const page = await response.json() as Record<string, unknown>[];
    if (!Array.isArray(page)) throw new Error(`Unexpected response for ${table}.`);
    if (!page.length) return rows;
    rows.push(...page);
  }
}

export class SupabaseStockError extends Error {
  constructor(readonly code: string | null, readonly status: number | null) {
    super(code === '23505' ? 'Duplicate bill or conflicting transaction key.'
      : code === '40001' ? 'Stock changed. Refresh before confirming.'
      : code === '23514' ? 'Insufficient stock.'
      : status === null || status >= 500 ? 'Supabase did not confirm the stock transaction.'
      : 'Supabase rejected the stock transaction.');
  }
}

export async function commitSupabaseStock(
  kind: 'PURCHASE' | 'SALE',
  saleDate: string | null,
  items: ReadonlyArray<{ sku: string; quantity: number; expected_stock: number; new_name?: string; purchase_rate?: number | null; selling_price?: number; lines?: readonly { quantity: number; rate: number | null; total: number | null; net_total: number | null }[] }>,
  receipt?: { requestKey: string; billKey: string | null; purchase?: { date: string; supplier: string | null; invoice: string | null } },
): Promise<boolean> {
  const key = process.env.SUPABASE_SECRET_KEY?.trim();
  if (!key) throw new Error('SUPABASE_SECRET_KEY is missing.');
  const rpc = receipt?.purchase ? 'kirana_confirm_purchase' : receipt ? 'kirana_commit_stock_once' : 'kirana_commit_stock';
  const response = await fetch('https://lueznygkgskwpcyaapnm.supabase.co/rest/v1/rpc/' + rpc, {
    method: 'POST',
    headers: { apikey: key, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      p_items: items, ...(receipt && { p_request_key: receipt.requestKey, p_bill_key: receipt.billKey }),
      ...(receipt?.purchase ? { p_business_date: receipt.purchase.date, p_supplier: receipt.purchase.supplier, p_invoice: receipt.purchase.invoice }
        : { p_kind: kind, p_sale_date: saleDate }),
    }),
    redirect: 'error',
    signal: AbortSignal.timeout(10000),
  }).catch(() => null);
  if (response?.ok) return receipt ? (await response.json()).replayed === true : false;
  const error = await response?.json().catch(() => null) as { code?: string } | null | undefined;
  if (receipt?.purchase && response?.status === 404) throw Object.assign(new Error('Install the consolidated daily stock migration in Supabase before confirming purchases.'), { status: 503 });
  throw new SupabaseStockError(error?.code ?? null, response?.status ?? null);
}
