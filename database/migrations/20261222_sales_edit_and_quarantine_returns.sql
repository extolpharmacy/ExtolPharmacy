-- Audited completed-sale edits and returned medicines held out of sellable stock.
BEGIN;

ALTER TABLE sales
  ADD COLUMN IF NOT EXISTS last_edited_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS last_edited_by UUID REFERENCES users(id) ON UPDATE CASCADE ON DELETE SET NULL;

CREATE TABLE IF NOT EXISTS sale_edit_audit (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  sale_id UUID NOT NULL REFERENCES sales(id) ON UPDATE CASCADE ON DELETE CASCADE,
  edited_by UUID REFERENCES users(id) ON UPDATE CASCADE ON DELETE SET NULL,
  editor_name TEXT NOT NULL,
  reason TEXT NOT NULL,
  before_snapshot JSONB NOT NULL,
  after_snapshot JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS sale_return_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  sale_id UUID NOT NULL REFERENCES sales(id) ON UPDATE CASCADE ON DELETE RESTRICT,
  original_sale_item_id UUID REFERENCES sale_items(id) ON UPDATE CASCADE ON DELETE SET NULL,
  drug_id UUID NOT NULL REFERENCES drugs(id) ON UPDATE CASCADE ON DELETE RESTRICT,
  batch_id UUID REFERENCES drug_batches(id) ON UPDATE CASCADE ON DELETE SET NULL,
  drug_name TEXT NOT NULL,
  batch_number TEXT,
  quantity_in_base_units INT NOT NULL CHECK (quantity_in_base_units > 0),
  unit_price NUMERIC(12,2) NOT NULL CHECK (unit_price >= 0),
  reason TEXT NOT NULL,
  inspection_status TEXT NOT NULL DEFAULT 'pending'
    CHECK (inspection_status IN ('pending', 'approved', 'damaged', 'expired', 'disposed')),
  inspected_by UUID REFERENCES users(id) ON UPDATE CASCADE ON DELETE SET NULL,
  inspected_by_name TEXT,
  inspection_note TEXT,
  inspected_at TIMESTAMPTZ,
  created_by UUID REFERENCES users(id) ON UPDATE CASCADE ON DELETE SET NULL,
  created_by_name TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_sale_edit_audit_sale_created
  ON sale_edit_audit(sale_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_sale_returns_status_created
  ON sale_return_items(inspection_status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_sale_returns_sale
  ON sale_return_items(sale_id);

COMMIT;
