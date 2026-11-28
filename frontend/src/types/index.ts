export type AppMode = 'DEMO' | 'LIVE';
export type LangCode = 'en' | 'hi' | 'mr' | 'gu';
export type BaseUnit = 'g' | 'ml' | 'pcs';
export type StockStatus = 'CRITICAL' | 'REORDER' | 'HEALTHY' | 'DEAD_STOCK' | 'INSUFFICIENT_DATA';
export type SelectedMode = 'ADD_STOCK' | 'RECORD_SALE' | 'AUTO';

export interface ProductItem {
  id: number;
  shop_id: number;
  name: string;
  hindi_name: string | null;
  name_mr?: string | null;
  name_gu?: string | null;
  category: string;
  base_unit: BaseUnit;
  current_stock: number;
  opening_stock?: number;
  unit_conversions_json?: string;
  display_stock: string;
  reorder_pack_size: number;
  display_pack_size: string;
  supplier_lead_days: number;
  purchase_price: number | null;
  selling_price: number | null;
  is_archived: number;
  aliases: Array<{ id: number; alias: string; is_user_defined: number }>;
  average_daily_sales: number;
  display_avg_daily: string;
  days_remaining: number | null;
  stock_status: StockStatus | 'ARCHIVED';
  recommended_order: number;
  display_recommended_order: string;
}

export interface ExtractedItem {
  original_name: string;
  normalized_name: string | null;
  product_id: number | null;
  qty: number | null;
  unit: string | null;
  base_qty: number | null;
  base_unit: BaseUnit | null;
  rate: number | null;
  amount: number | null;
  needs_review: boolean;
  issue: string | null;
  new_product?: { name: string; selling_price: number | null };
  ambiguous_candidates?: Array<{ id: number; name: string; hindi_name: string | null }>;
}

export interface ExtractionResult {
  source: 'voice' | 'photo' | 'text' | 'manual' | 'whatsapp';
  parser_mode: 'GEMINI' | 'LOCAL_DETERMINISTIC';
  transcript: string;
  language: string;
  intent: string;
  supplier: string | null;
  invoice_number: string | null;
  document_date: string | null;
  document_total: number | null;
  document_discount?: number | null;
  document_tax?: number | null;
  items: ExtractedItem[];
  needs_review: boolean;
  clarification: string | null;
  query_product?: string | null;
}

export interface CommandResponse {
  ok: boolean;
  mode: AppMode;
  channel: string;
  message_id: string;
  extraction: ExtractionResult;
  preview_token: string | null;
  preview_expires_at: string | null;
  document_hash: string | null;
  query_answer: { en: string; hi: string; data: unknown } | null;
  ai_warning: string | null;
}

export interface TodaySalesData {
  mode: AppMode;
  business_date: string;
  distinct_products_sold: number;
  recorded_revenue_paise: number | null;
  revenue_complete: boolean;
  products: Array<{
    product_id: number;
    name: string;
    hindi_name: string | null;
    name_mr?: string | null;
    name_gu?: string | null;
    display_name: string;
    base_unit: BaseUnit;
    quantity_base: number;
    display_quantity: string;
    yesterday_base: number;
    diff_vs_yesterday_base: number;
    diff_display: string;
  }>;
  top_by_unit: Array<{
    base_unit: BaseUnit;
    product_id: number;
    display_name: string;
    display_quantity: string;
    diff_vs_yesterday_base: number;
    comparison_text: string;
  }>;
  data_completeness: 'COMPLETE' | 'PARTIAL' | 'MISSING' | 'CONFIRMED_ZERO';
  completeness_message_key: string;
  last_sync_at: string | null;
  sales_source: string;
  insights: string[];
}

export interface BudgetPlan {
  budget_inr: number;
  estimated_total_inr: number;
  remaining_budget_inr: number;
  recommended_items: Array<{
    product_id: number;
    name: string;
    display_name: string;
    recommended_order: number;
    display_order: string;
    estimated_cost_inr: number;
    priority: string;
  }>;
  excluded_items: Array<{
    product_id: number;
    display_name: string;
    reason: string;
  }>;
}

export interface TransactionRecord {
  id: number;
  transaction_type: string;
  source: string;
  channel: string;
  status: string;
  effective_date: string;
  created_at: string;
  original_input: string | null;
  supplier: string | null;
  invoice_number: string | null;
  reason: string | null;
  reverses_transaction_id: number | null;
  items: Array<{
    product_id: number;
    product_name?: string;
    name?: string;
    hindi_name: string | null;
    base_unit: BaseUnit;
    quantity: number;
    unit: string;
    previous_stock: number;
    updated_stock: number;
    display_quantity: string;
    display_previous_stock?: string;
    display_updated_stock?: string;
  }>;
}
