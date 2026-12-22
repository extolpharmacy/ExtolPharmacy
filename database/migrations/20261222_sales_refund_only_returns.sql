-- Audited refund-only returns; original sale and item rows remain unchanged.
BEGIN;
CREATE TABLE IF NOT EXISTS sale_refunds (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
 sale_id UUID NOT NULL REFERENCES sales(id) ON UPDATE CASCADE ON DELETE RESTRICT,
 amount NUMERIC(12,2) NOT NULL CHECK (amount > 0),
 payment_method TEXT NOT NULL,
 reason TEXT NOT NULL,
 processed_by UUID REFERENCES users(id) ON UPDATE CASCADE ON DELETE SET NULL,
 processed_by_name TEXT NOT NULL,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_sale_refunds_sale_created ON sale_refunds(sale_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_sale_refunds_created ON sale_refunds(created_at);
COMMIT;
