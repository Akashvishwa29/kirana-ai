-- Add transaction receipts without changing the inventory or sales tables.
BEGIN;
CREATE TABLE IF NOT EXISTS public.kirana_stock_receipts (
  request_key text PRIMARY KEY,
  bill_key text UNIQUE,
  payload jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.kirana_stock_receipts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.kirana_stock_receipts FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON public.kirana_stock_receipts TO service_role;

CREATE OR REPLACE FUNCTION public.kirana_commit_stock_once(
  p_request_key text, p_bill_key text, p_kind text, p_sale_date date, p_items jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  request_payload jsonb;
  previous_payload jsonb;
BEGIN
  IF p_request_key IS NULL OR length(p_request_key) NOT BETWEEN 4 AND 160
     OR (p_bill_key IS NOT NULL AND (p_kind IS DISTINCT FROM 'PURCHASE' OR length(p_bill_key) NOT BETWEEN 1 AND 160))
     OR jsonb_typeof(p_items) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'Invalid transaction receipt key or items' USING ERRCODE = '22023';
  END IF;
  -- Stock preconditions can change after a successful submit. They are not part of the order identity.
  SELECT jsonb_build_array(p_kind, p_sale_date, p_bill_key,
    jsonb_agg(value - 'expected_stock' ORDER BY value->>'sku'))
    INTO request_payload FROM jsonb_array_elements(p_items);

  INSERT INTO public.kirana_stock_receipts (request_key, bill_key, payload)
    VALUES (p_request_key, p_bill_key, request_payload)
    ON CONFLICT DO NOTHING;

  IF NOT FOUND THEN
    SELECT payload INTO previous_payload
      FROM public.kirana_stock_receipts WHERE request_key = p_request_key;
    IF FOUND AND previous_payload = request_payload THEN
      RETURN '{"replayed":true}'::jsonb;
    END IF;
    RAISE EXCEPTION 'Duplicate bill or conflicting transaction key' USING ERRCODE = '23505';
  END IF;

  PERFORM public.kirana_commit_stock(p_kind, p_sale_date, p_items);
  RETURN '{"replayed":false}'::jsonb;
END;
$$;
REVOKE ALL ON FUNCTION public.kirana_commit_stock_once(text, text, text, date, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.kirana_commit_stock_once(text, text, text, date, jsonb) TO service_role;
COMMIT;
