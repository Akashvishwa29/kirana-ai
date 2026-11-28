-- Install in the Supabase SQL Editor. This does not modify existing rows or tables.
BEGIN;

CREATE OR REPLACE FUNCTION public.kirana_commit_stock(
  p_kind text,
  p_sale_date date,
  p_items jsonb
)
RETURNS void
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  item record;
  product public.kirana_demo_inventory%ROWTYPE;
BEGIN
  IF p_kind IS NULL OR p_kind NOT IN ('PURCHASE', 'SALE')
    OR (p_kind = 'SALE' AND p_sale_date IS NULL)
    OR jsonb_typeof(p_items) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'Invalid stock transaction' USING ERRCODE = '22023';
  END IF;
  IF jsonb_array_length(p_items) NOT BETWEEN 1 AND 100 THEN
    RAISE EXCEPTION 'Invalid number of stock items' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (
    SELECT 1 FROM jsonb_to_recordset(p_items) AS i(sku text)
    GROUP BY i.sku HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION 'Duplicate SKU in stock transaction' USING ERRCODE = '22023';
  END IF;

  -- Lock in SKU order so concurrent multi-product transactions serialize consistently.
  FOR item IN
    SELECT * FROM jsonb_to_recordset(p_items) AS i(sku text, quantity integer, expected_stock integer)
    ORDER BY i.sku
  LOOP
    IF item.sku IS NULL OR item.quantity IS NULL OR item.quantity <= 0 OR item.expected_stock IS NULL THEN
      RAISE EXCEPTION 'Invalid stock item' USING ERRCODE = '22023';
    END IF;

    SELECT * INTO product FROM public.kirana_demo_inventory
    WHERE sku = item.sku FOR UPDATE;
    IF NOT FOUND OR product.remaining_quantity IS DISTINCT FROM item.expected_stock THEN
      RAISE EXCEPTION 'Stock changed. Refresh before confirming.' USING ERRCODE = '40001';
    END IF;
    IF p_kind = 'SALE' AND product.remaining_quantity < item.quantity THEN
      RAISE EXCEPTION 'Insufficient stock' USING ERRCODE = '23514';
    END IF;

    UPDATE public.kirana_demo_inventory
    SET remaining_quantity = remaining_quantity +
      CASE WHEN p_kind = 'SALE' THEN -item.quantity ELSE item.quantity END
    WHERE sku = item.sku;

    IF p_kind = 'SALE' THEN
      INSERT INTO public.kirana_demo_sales AS sales
        (sale_date, sku, product_name, quantity_sold, selling_price, revenue)
      VALUES (p_sale_date, item.sku, product.product_name, item.quantity,
        product.selling_price, product.selling_price * item.quantity)
      ON CONFLICT (sale_date, sku) DO UPDATE
        SET product_name = EXCLUDED.product_name,
            quantity_sold = sales.quantity_sold + EXCLUDED.quantity_sold,
            selling_price = (sales.revenue + EXCLUDED.revenue) /
              (sales.quantity_sold + EXCLUDED.quantity_sold),
            revenue = sales.revenue + EXCLUDED.revenue;
    END IF;
  END LOOP;
END;
$$;

REVOKE ALL ON FUNCTION public.kirana_commit_stock(text, date, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.kirana_commit_stock(text, date, jsonb) TO service_role;
COMMIT;
