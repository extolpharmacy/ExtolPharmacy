-- ExtolPharmacy: immutable stock adjustment history
CREATE TABLE IF NOT EXISTS inventory_stock_adjustments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  batch_id UUID NOT NULL REFERENCES drug_batches(id) ON UPDATE CASCADE ON DELETE RESTRICT,
  drug_id UUID NOT NULL REFERENCES drugs(id) ON UPDATE CASCADE ON DELETE RESTRICT,
  quantity_entered INTEGER NOT NULL,
  quantity_unit TEXT NOT NULL CHECK (quantity_unit IN ('unit','sachet','pack')),
  quantity_delta_base_units INTEGER NOT NULL CHECK (quantity_delta_base_units <> 0),
  quantity_before_base_units INTEGER NOT NULL CHECK (quantity_before_base_units >= 0),
  quantity_after_base_units INTEGER NOT NULL CHECK (quantity_after_base_units >= 0),
  reason TEXT NOT NULL,
  adjusted_by UUID REFERENCES users(id) ON UPDATE CASCADE ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_inventory_stock_adjustments_batch_date
  ON inventory_stock_adjustments(batch_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_inventory_stock_adjustments_drug_date
  ON inventory_stock_adjustments(drug_id, created_at DESC);
