ALTER TABLE sale_items
  ADD COLUMN IF NOT EXISTS cost_price_at_sale NUMERIC(12,2)
  CHECK (cost_price_at_sale IS NULL OR cost_price_at_sale >= 0);

CREATE INDEX IF NOT EXISTS idx_sale_items_cost_snapshot
  ON sale_items (sale_id, cost_price_at_sale);
