-- ExtolPharmacy: payment tracking and patient balances
-- Run this once in the Supabase SQL Editor for an existing installation.
BEGIN;
CREATE TABLE IF NOT EXISTS sale_payments (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    sale_id UUID NOT NULL REFERENCES sales(id) ON UPDATE CASCADE ON DELETE RESTRICT,
    amount NUMERIC(12,2) NOT NULL CHECK (amount > 0),
    payment_method TEXT NOT NULL,
    received_by UUID REFERENCES users(id) ON UPDATE CASCADE ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_sale_payments_sale_created ON sale_payments (sale_id, created_at);
CREATE INDEX IF NOT EXISTS idx_sale_payments_received_by ON sale_payments (received_by);
-- Existing historical sales are treated as fully paid because the old system
-- did not store the amount actually received and cannot reliably reconstruct it.
INSERT INTO sale_payments (sale_id, amount, payment_method, received_by, created_at)
SELECT s.id, s.total_amount, s.payment_method, s.cashier_id, s.created_at
FROM sales s
WHERE s.total_amount > 0
  AND NOT EXISTS (SELECT 1 FROM sale_payments sp WHERE sp.sale_id = s.id);
COMMIT;
