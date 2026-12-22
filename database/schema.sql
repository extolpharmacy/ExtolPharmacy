-- PharmCare Rx / ExtolPharmacy
-- Standard PostgreSQL schema. Stock quantities are stored in BASE UNITS.
-- A base unit is the smallest sellable/dispensable unit for a drug (e.g. one tablet).
-- gen_random_uuid() is available in supported modern PostgreSQL releases.

BEGIN;

CREATE TABLE IF NOT EXISTS users (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    full_name TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('administrator', 'pharmacist', 'cashier', 'accountant')),
    license_number TEXT,
    status TEXT NOT NULL DEFAULT 'approved' CHECK (status IN ('pending', 'approved', 'rejected', 'suspended')),
    approved_by UUID REFERENCES users(id) ON UPDATE CASCADE ON DELETE SET NULL,
    approved_at TIMESTAMPTZ DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS drugs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    sku TEXT NOT NULL UNIQUE,
    generic_name TEXT NOT NULL,
    brand_name TEXT,
    dosage_form TEXT NOT NULL,
    category TEXT,
    unit_price NUMERIC(12,2) NOT NULL CHECK (unit_price >= 0),
    reorder_threshold INT NOT NULL DEFAULT 0 CHECK (reorder_threshold >= 0),
    is_cold_chain BOOLEAN NOT NULL DEFAULT FALSE,
    is_controlled BOOLEAN NOT NULL DEFAULT FALSE,
    -- Packaging conversion: one sachet = units_per_sachet base units;
    -- one pack = units_per_sachet * sachets_per_pack base units.
    units_per_sachet INT NOT NULL DEFAULT 1 CHECK (units_per_sachet > 0),
    sachets_per_pack INT NOT NULL DEFAULT 1 CHECK (sachets_per_pack > 0),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS suppliers (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name TEXT NOT NULL,
    contact_person TEXT,
    phone TEXT,
    email TEXT,
    lead_time_days INT NOT NULL DEFAULT 0 CHECK (lead_time_days >= 0),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS drug_batches (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    drug_id UUID NOT NULL REFERENCES drugs(id) ON UPDATE CASCADE ON DELETE RESTRICT,
    batch_number TEXT NOT NULL,
    expiry_date DATE NOT NULL,
    -- Always stored as the smallest/base units, never packs or sachets.
    quantity_remaining INT NOT NULL CHECK (quantity_remaining >= 0),
    cost_price NUMERIC(12,2) NOT NULL CHECK (cost_price >= 0),
    supplier_id UUID REFERENCES suppliers(id) ON UPDATE CASCADE ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (drug_id, batch_number)
);

CREATE TABLE IF NOT EXISTS patients (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    full_name TEXT NOT NULL,
    phone TEXT,
    date_of_birth DATE,
    allergies TEXT,
    chronic_conditions TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS prescriptions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    rx_number TEXT NOT NULL UNIQUE,
    patient_id UUID NOT NULL REFERENCES patients(id) ON UPDATE CASCADE ON DELETE RESTRICT,
    prescriber_name TEXT NOT NULL,
    medication_details TEXT NOT NULL,
    clinical_notes TEXT,
    interaction_flag BOOLEAN NOT NULL DEFAULT FALSE,
    status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'verified', 'dispensed')),
    verified_by UUID REFERENCES users(id) ON UPDATE CASCADE ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CHECK (status = 'pending' OR verified_by IS NOT NULL)
);

CREATE TABLE IF NOT EXISTS purchase_orders (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    po_number TEXT NOT NULL UNIQUE,
    supplier_id UUID NOT NULL REFERENCES suppliers(id) ON UPDATE CASCADE ON DELETE RESTRICT,
    status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'ordered', 'received')),
    total_amount NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (total_amount >= 0),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS purchase_order_items (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    po_id UUID NOT NULL REFERENCES purchase_orders(id) ON UPDATE CASCADE ON DELETE CASCADE,
    drug_id UUID NOT NULL REFERENCES drugs(id) ON UPDATE CASCADE ON DELETE RESTRICT,
    batch_number TEXT NOT NULL,
    expiry_date DATE NOT NULL,
    quantity INT NOT NULL CHECK (quantity > 0),
    unit_cost NUMERIC(12,2) NOT NULL CHECK (unit_cost >= 0),
    -- Procurement dropdown selection. quantity_in_base_units is calculated by trigger.
    quantity_unit TEXT NOT NULL DEFAULT 'unit'
        CHECK (quantity_unit IN ('pack', 'sachet', 'unit')),
    quantity_in_base_units INT NOT NULL DEFAULT 0 CHECK (quantity_in_base_units >= 0)
);

CREATE TABLE IF NOT EXISTS sales (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    receipt_number TEXT NOT NULL UNIQUE,
    patient_id UUID REFERENCES patients(id) ON UPDATE CASCADE ON DELETE SET NULL,
    cashier_id UUID REFERENCES users(id) ON UPDATE CASCADE ON DELETE SET NULL,
    cashier_name TEXT,
    last_edited_at TIMESTAMPTZ,
    last_edited_by UUID REFERENCES users(id) ON UPDATE CASCADE ON DELETE SET NULL,
    payment_method TEXT NOT NULL,
    total_amount NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (total_amount >= 0),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS sale_payments (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    sale_id UUID NOT NULL REFERENCES sales(id) ON UPDATE CASCADE ON DELETE RESTRICT,
    amount NUMERIC(12,2) NOT NULL CHECK (amount > 0),
    payment_method TEXT NOT NULL,
    received_by UUID REFERENCES users(id) ON UPDATE CASCADE ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_sale_payments_sale_created ON sale_payments (sale_id, created_at);

CREATE TABLE IF NOT EXISTS sale_items (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    sale_id UUID NOT NULL REFERENCES sales(id) ON UPDATE CASCADE ON DELETE CASCADE,
    drug_id UUID NOT NULL REFERENCES drugs(id) ON UPDATE CASCADE ON DELETE RESTRICT,
    batch_id UUID NOT NULL REFERENCES drug_batches(id) ON UPDATE CASCADE ON DELETE RESTRICT,
    quantity INT NOT NULL CHECK (quantity > 0),
    unit_price NUMERIC(12,2) NOT NULL CHECK (unit_price >= 0),
    subtotal NUMERIC(12,2) NOT NULL CHECK (subtotal >= 0),
    cost_price_at_sale NUMERIC(12,2) CHECK (cost_price_at_sale IS NULL OR cost_price_at_sale >= 0),
    -- Checkout dropdown selection; quantity is expressed in quantity_unit.
    quantity_unit TEXT NOT NULL DEFAULT 'unit'
        CHECK (quantity_unit IN ('pack', 'sachet', 'unit')),
    -- Persisted base-unit quantity makes historical stock movements immutable
    -- even if the drug's packaging configuration is changed later.
    quantity_in_base_units INT NOT NULL DEFAULT 0 CHECK (quantity_in_base_units >= 0)
);

CREATE TABLE IF NOT EXISTS pharmacy_settings (
    id INT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
    facility_name TEXT NOT NULL,
    license_number TEXT,
    superintendent_name TEXT,
    currency_symbol TEXT NOT NULL DEFAULT '₦',
    low_stock_threshold INT NOT NULL DEFAULT 10 CHECK (low_stock_threshold >= 0),
    expiry_alert_days INT NOT NULL DEFAULT 90 CHECK (expiry_alert_days >= 0)
);

-- Helpful indexes for common inventory, patient, prescription, and reporting queries.
CREATE INDEX IF NOT EXISTS idx_drugs_generic_name ON drugs (generic_name);
CREATE INDEX IF NOT EXISTS idx_batches_drug_expiry ON drug_batches (drug_id, expiry_date);
CREATE INDEX IF NOT EXISTS idx_batches_expiry ON drug_batches (expiry_date);
CREATE INDEX IF NOT EXISTS idx_batches_supplier ON drug_batches (supplier_id);
CREATE INDEX IF NOT EXISTS idx_prescriptions_patient_created ON prescriptions (patient_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_prescriptions_status ON prescriptions (status);
CREATE INDEX IF NOT EXISTS idx_purchase_orders_supplier_created ON purchase_orders (supplier_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_purchase_order_items_po ON purchase_order_items (po_id);
CREATE INDEX IF NOT EXISTS idx_sales_created_at ON sales (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_sales_patient ON sales (patient_id);
CREATE INDEX IF NOT EXISTS idx_sale_items_sale ON sale_items (sale_id);
CREATE INDEX IF NOT EXISTS idx_sale_items_drug ON sale_items (drug_id);
CREATE INDEX IF NOT EXISTS idx_sale_items_batch ON sale_items (batch_id);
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

CREATE INDEX IF NOT EXISTS idx_sale_edit_audit_sale_created ON sale_edit_audit (sale_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_sale_returns_status_created ON sale_return_items (inspection_status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_sale_returns_sale ON sale_return_items (sale_id);

CREATE INDEX IF NOT EXISTS idx_sale_payments_received_by ON sale_payments (received_by);

-- Shared conversion expression implemented in triggers:
-- pack = units_per_sachet * sachets_per_pack; sachet = units_per_sachet; unit = 1.

CREATE OR REPLACE FUNCTION set_purchase_item_base_quantity()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
    v_units_per_sachet INT;
    v_sachets_per_pack INT;
    v_factor BIGINT;
BEGIN
    SELECT units_per_sachet, sachets_per_pack
      INTO v_units_per_sachet, v_sachets_per_pack
      FROM drugs
     WHERE id = NEW.drug_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Drug % does not exist', NEW.drug_id;
    END IF;

    v_factor := CASE NEW.quantity_unit
        WHEN 'pack' THEN v_units_per_sachet::BIGINT * v_sachets_per_pack
        WHEN 'sachet' THEN v_units_per_sachet
        ELSE 1
    END;

    IF NEW.quantity::BIGINT * v_factor > 2147483647 THEN
        RAISE EXCEPTION 'Procurement quantity exceeds supported stock range';
    END IF;

    NEW.quantity_in_base_units := (NEW.quantity::BIGINT * v_factor)::INT;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_purchase_item_base_quantity ON purchase_order_items;
CREATE TRIGGER trg_purchase_item_base_quantity
BEFORE INSERT OR UPDATE OF drug_id, quantity, quantity_unit
ON purchase_order_items
FOR EACH ROW
EXECUTE FUNCTION set_purchase_item_base_quantity();

CREATE OR REPLACE FUNCTION set_sale_item_base_quantity()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
    v_units_per_sachet INT;
    v_sachets_per_pack INT;
    v_batch_drug_id UUID;
    v_factor BIGINT;
BEGIN
    SELECT units_per_sachet, sachets_per_pack
      INTO v_units_per_sachet, v_sachets_per_pack
      FROM drugs
     WHERE id = NEW.drug_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Drug % does not exist', NEW.drug_id;
    END IF;

    SELECT drug_id
      INTO v_batch_drug_id
      FROM drug_batches
     WHERE id = NEW.batch_id;

    IF NOT FOUND OR v_batch_drug_id <> NEW.drug_id THEN
        RAISE EXCEPTION 'Selected batch does not belong to the selected drug';
    END IF;

    v_factor := CASE NEW.quantity_unit
        WHEN 'pack' THEN v_units_per_sachet::BIGINT * v_sachets_per_pack
        WHEN 'sachet' THEN v_units_per_sachet
        ELSE 1
    END;

    IF NEW.quantity::BIGINT * v_factor > 2147483647 THEN
        RAISE EXCEPTION 'Sale quantity exceeds supported stock range';
    END IF;

    NEW.quantity_in_base_units := (NEW.quantity::BIGINT * v_factor)::INT;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_sale_item_base_quantity ON sale_items;
CREATE TRIGGER trg_sale_item_base_quantity
BEFORE INSERT OR UPDATE OF drug_id, batch_id, quantity, quantity_unit
ON sale_items
FOR EACH ROW
EXECUTE FUNCTION set_sale_item_base_quantity();

-- Deduct stock when a sale line is added. On edits/deletes, restore the old
-- movement first, then apply the new movement. The UPDATE is atomic and locked.
CREATE OR REPLACE FUNCTION apply_sale_item_stock_movement()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    IF TG_OP = 'UPDATE' OR TG_OP = 'DELETE' THEN
        UPDATE drug_batches
           SET quantity_remaining = quantity_remaining + OLD.quantity_in_base_units
         WHERE id = OLD.batch_id;
    END IF;

    IF TG_OP = 'INSERT' OR TG_OP = 'UPDATE' THEN
        UPDATE drug_batches
           SET quantity_remaining = quantity_remaining - NEW.quantity_in_base_units
         WHERE id = NEW.batch_id
           AND quantity_remaining >= NEW.quantity_in_base_units;

        IF NOT FOUND THEN
            RAISE EXCEPTION 'Insufficient stock in batch % for requested quantity of % base units',
                NEW.batch_id, NEW.quantity_in_base_units;
        END IF;

        RETURN NEW;
    END IF;

    RETURN OLD;
END;
$$;

DROP TRIGGER IF EXISTS trg_sale_item_stock_movement ON sale_items;
CREATE TRIGGER trg_sale_item_stock_movement
AFTER INSERT OR UPDATE OR DELETE
ON sale_items
FOR EACH ROW
EXECUTE FUNCTION apply_sale_item_stock_movement();

-- A convenience view returns stock as packs, sachets, and loose base units.
-- It is derived from the authoritative base-unit balance in drug_batches.
CREATE OR REPLACE VIEW drug_stock_summary AS
SELECT
    d.id AS drug_id,
    d.sku,
    d.generic_name,
    d.brand_name,
    COALESCE(SUM(b.quantity_remaining), 0)::BIGINT AS total_base_units,
    (COALESCE(SUM(b.quantity_remaining), 0)::BIGINT /
        (d.units_per_sachet::BIGINT * d.sachets_per_pack))::BIGINT AS full_packs,
    ((COALESCE(SUM(b.quantity_remaining), 0)::BIGINT %
        (d.units_per_sachet::BIGINT * d.sachets_per_pack)) /
        d.units_per_sachet::BIGINT)::BIGINT AS full_sachets,
    (COALESCE(SUM(b.quantity_remaining), 0)::BIGINT %
        d.units_per_sachet::BIGINT)::BIGINT AS loose_units,
    COALESCE(SUM(b.quantity_remaining), 0)::BIGINT <= d.reorder_threshold AS at_or_below_reorder_threshold
FROM drugs d
LEFT JOIN drug_batches b ON b.drug_id = d.id
GROUP BY d.id, d.sku, d.generic_name, d.brand_name,
         d.units_per_sachet, d.sachets_per_pack, d.reorder_threshold;

COMMIT;
