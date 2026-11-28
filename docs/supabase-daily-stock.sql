BEGIN;
CREATE TABLE public.kirana_daily_stock_entries (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  business_date date NOT NULL,
  sku text NOT NULL REFERENCES public.kirana_demo_inventory(sku),
  product_name text NOT NULL,
  unit text NOT NULL,
  quantity_received integer NOT NULL CHECK (quantity_received > 0),
  purchase_rate numeric(14,2) CHECK (purchase_rate >= 0),
  line_total numeric(16,2) CHECK (line_total >= 0),
  net_line_total numeric(16,2) CHECK (net_line_total >= 0),
  supplier_name text,
  invoice_number text,
  transaction_id text NOT NULL REFERENCES public.kirana_stock_receipts(request_key),
  line_number integer NOT NULL CHECK (line_number > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (transaction_id, line_number)
);
CREATE INDEX ON public.kirana_daily_stock_entries (business_date, id);
CREATE INDEX ON public.kirana_daily_stock_entries (sku, business_date);
ALTER TABLE public.kirana_daily_stock_entries ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.kirana_daily_stock_entries FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON public.kirana_daily_stock_entries TO service_role;
GRANT USAGE ON SEQUENCE public.kirana_daily_stock_entries_id_seq TO service_role;
GRANT INSERT ON public.kirana_demo_inventory TO service_role;

CREATE FUNCTION public.kirana_confirm_purchase(
  p_request_key text, p_bill_key text, p_business_date date,
  p_supplier text, p_invoice text, p_items jsonb
)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  item record;
  receipt jsonb;
  receipt_items jsonb;
BEGIN
  IF p_business_date IS NULL OR p_business_date > (now() AT TIME ZONE 'Asia/Kolkata')::date
     OR jsonb_typeof(p_items) IS DISTINCT FROM 'array'
     OR jsonb_array_length(p_items) NOT BETWEEN 1 AND 100 THEN
    RAISE EXCEPTION 'Invalid purchase date or items' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (
    SELECT 1 FROM jsonb_to_recordset(p_items) AS i(quantity integer, lines jsonb)
    WHERE i.quantity IS DISTINCT FROM (SELECT sum(l.quantity) FROM jsonb_to_recordset(i.lines) AS l(quantity integer))
  ) THEN
    RAISE EXCEPTION 'Purchase line quantities do not match stock delta' USING ERRCODE = '22023';
  END IF;
  FOR item IN SELECT * FROM jsonb_to_recordset(p_items)
      AS i(sku text, new_name text, purchase_rate numeric, selling_price numeric) ORDER BY i.sku LOOP
    IF item.new_name IS NOT NULL THEN
      IF item.sku !~ '^KAI-[a-f0-9]{24}$' OR length(btrim(item.new_name)) NOT BETWEEN 1 AND 160
           OR item.selling_price IS NULL OR item.selling_price < 0 THEN
        RAISE EXCEPTION 'Invalid new product' USING ERRCODE = '22023';
      END IF;
      INSERT INTO public.kirana_demo_inventory
        (sku, product_name, unit, opening_quantity, remaining_quantity, purchase_price, selling_price)
      VALUES (item.sku, item.new_name, 'pack', 0, 0, item.purchase_rate, item.selling_price)
      ON CONFLICT (sku) DO NOTHING;
      IF NOT FOUND AND NOT EXISTS (
          SELECT 1 FROM public.kirana_stock_receipts WHERE request_key = p_request_key
      ) THEN
        RAISE EXCEPTION 'Product already exists. Select the existing SKU.' USING ERRCODE = '23505';
      END IF;
    END IF;
  END LOOP;

  SELECT jsonb_agg(value || jsonb_build_object('supplier', p_supplier, 'invoice', p_invoice))
    INTO receipt_items FROM jsonb_array_elements(p_items);
  receipt := public.kirana_commit_stock_once(p_request_key, p_bill_key, 'PURCHASE', p_business_date, receipt_items);
  IF NOT (receipt->>'replayed')::boolean THEN
    INSERT INTO public.kirana_daily_stock_entries
      (business_date, sku, product_name, unit, quantity_received, purchase_rate, line_total, net_line_total,
       supplier_name, invoice_number, transaction_id, line_number)
    SELECT p_business_date, i.sku, p.product_name, p.unit, l.quantity, l.rate, l.total, l.net_total,
      p_supplier, p_invoice, p_request_key, row_number() OVER (ORDER BY i.sku, l.ordinality)
    FROM jsonb_to_recordset(p_items) AS i(sku text, lines jsonb)
    JOIN public.kirana_demo_inventory p ON p.sku=i.sku
    CROSS JOIN LATERAL ROWS FROM (jsonb_to_recordset(i.lines) AS (quantity integer, rate numeric, total numeric, net_total numeric))
      WITH ORDINALITY AS l;
  END IF;
  RETURN receipt;
END;
$$;
REVOKE ALL ON FUNCTION public.kirana_confirm_purchase(text,text,date,text,text,jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.kirana_confirm_purchase(text,text,date,text,text,jsonb) TO service_role;
CREATE TABLE public.kirana_report_deliveries (
  request_id text PRIMARY KEY,
  message_id text,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'unconfirmed')),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE public.kirana_sales_day_closures (
  business_date date PRIMARY KEY,
  closed_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.kirana_report_deliveries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.kirana_sales_day_closures ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.kirana_report_deliveries, public.kirana_sales_day_closures FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.kirana_report_deliveries TO service_role;
GRANT SELECT, INSERT, UPDATE ON public.kirana_sales_day_closures TO service_role;
NOTIFY pgrst, 'reload schema';
COMMIT;
