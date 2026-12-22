BEGIN;

CREATE TABLE IF NOT EXISTS other_financial_transactions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  transaction_date DATE NOT NULL DEFAULT CURRENT_DATE,
  transaction_type TEXT NOT NULL CHECK (transaction_type IN ('income','expense')),
  category TEXT NOT NULL,
  description TEXT NOT NULL,
  gross_amount NUMERIC(14,2) NOT NULL CHECK (gross_amount > 0),
  tax_amount NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (tax_amount >= 0),
  net_amount NUMERIC(14,2) NOT NULL CHECK (net_amount >= 0),
  tax_treatment TEXT NOT NULL DEFAULT 'not_applicable'
    CHECK (tax_treatment IN ('not_applicable','vatable','vat_exempt','zero_rated','withholding')),
  tax_inclusive BOOLEAN NOT NULL DEFAULT TRUE,
  expense_class TEXT
    CHECK (expense_class IS NULL OR expense_class IN ('operating','capital')),
  amount_paid NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (amount_paid >= 0),
  payment_date DATE,
  payment_status TEXT NOT NULL DEFAULT 'paid'
    CHECK (payment_status IN ('paid','unpaid','part_paid')),
  payment_method TEXT,
  counterparty TEXT,
  reference_number TEXT,
  receipt_reference TEXT,
  notes TEXT,
  recorded_by UUID REFERENCES users(id) ON UPDATE CASCADE ON DELETE SET NULL,
  updated_by UUID REFERENCES users(id) ON UPDATE CASCADE ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);


CREATE TABLE IF NOT EXISTS other_financial_transaction_audit (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  transaction_id UUID NOT NULL REFERENCES other_financial_transactions(id) ON UPDATE CASCADE ON DELETE RESTRICT,
  action TEXT NOT NULL CHECK (action IN ('created','updated')),
  old_values JSONB,
  new_values JSONB NOT NULL,
  changed_by UUID REFERENCES users(id) ON UPDATE CASCADE ON DELETE SET NULL,
  changed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_other_financial_audit_transaction
  ON other_financial_transaction_audit (transaction_id, changed_at DESC);

CREATE OR REPLACE FUNCTION audit_other_financial_transaction()
RETURNS TRIGGER LANGUAGE plpgsql AS $audit$
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO other_financial_transaction_audit
      (transaction_id, action, new_values, changed_by)
    VALUES (NEW.id, 'created', to_jsonb(NEW), NEW.recorded_by);
    RETURN NEW;
  ELSIF TG_OP = 'UPDATE' THEN
    INSERT INTO other_financial_transaction_audit
      (transaction_id, action, old_values, new_values, changed_by)
    VALUES (NEW.id, 'updated', to_jsonb(OLD), to_jsonb(NEW), COALESCE(NEW.updated_by, NEW.recorded_by));
    RETURN NEW;
  END IF;
  RETURN NEW;
END;
$audit$;

DROP TRIGGER IF EXISTS trg_audit_other_financial_transaction ON other_financial_transactions;
CREATE TRIGGER trg_audit_other_financial_transaction
AFTER INSERT OR UPDATE ON other_financial_transactions
FOR EACH ROW EXECUTE FUNCTION audit_other_financial_transaction();

CREATE TABLE IF NOT EXISTS purchase_order_payments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  po_id UUID NOT NULL REFERENCES purchase_orders(id) ON UPDATE CASCADE ON DELETE RESTRICT,
  amount NUMERIC(14,2) NOT NULL CHECK (amount > 0),
  payment_date DATE NOT NULL DEFAULT CURRENT_DATE,
  payment_method TEXT NOT NULL,
  reference_number TEXT,
  notes TEXT,
  recorded_by UUID REFERENCES users(id) ON UPDATE CASCADE ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_po_payments_po_date ON purchase_order_payments (po_id, payment_date);
CREATE INDEX IF NOT EXISTS idx_po_payments_date ON purchase_order_payments (payment_date);

CREATE INDEX IF NOT EXISTS idx_other_financial_date_type
  ON other_financial_transactions (transaction_date, transaction_type);
CREATE INDEX IF NOT EXISTS idx_other_financial_status
  ON other_financial_transactions (payment_status);

COMMIT;
