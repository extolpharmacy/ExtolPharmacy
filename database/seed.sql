-- PharmCare Rx / ExtolPharmacy sample Nigerian pharmacy data.
-- Password for the seeded pharmacist account: Admin123!
-- The password_hash below is a valid bcrypt hash (cost factor 12).
-- Drug and batch quantities are stored in base units (the smallest unit).

BEGIN;

INSERT INTO users (id, full_name, email, password_hash, role, license_number)
VALUES (
    '10000000-0000-4000-8000-000000000001',
    'Extol Pharmacy Administrator',
    'admin@extolpharmacy.com',
    '$2y$12$Lon/j9GGQfgw42VwV5KDyejJZJ..nyb.efoO9yQDns57hcPvJKxwO',
    'pharmacist',
    'PCN-PH-000001'
)
ON CONFLICT (email) DO NOTHING;

INSERT INTO suppliers (id, name, contact_person, phone, email, lead_time_days)
VALUES
('20000000-0000-4000-8000-000000000001', 'MedPlus Distribution Nigeria', 'Chinedu Okafor', '+2348035550101', 'orders@medplusdistribution.ng', 2),
('20000000-0000-4000-8000-000000000002', 'Emzor Pharmaceutical Industries', 'Amina Yusuf', '+2348025550102', 'supply@emzor.com.ng', 4),
('20000000-0000-4000-8000-000000000003', 'Nigerian Medical Supplies Ltd', 'Tunde Balogun', '+2348055550103', 'sales@nmsupplies.ng', 3)
ON CONFLICT (id) DO NOTHING;

INSERT INTO drugs (
    id, sku, generic_name, brand_name, dosage_form, category, unit_price,
    reorder_threshold, is_cold_chain, is_controlled, units_per_sachet, sachets_per_pack
)
VALUES
('30000000-0000-4000-8000-000000000001', 'EXT-PAR-500', 'Paracetamol 500 mg', 'Emzor Paracetamol', 'Tablet', 'Analgesic', 35.00, 200, FALSE, FALSE, 10, 10),
('30000000-0000-4000-8000-000000000002', 'EXT-AMX-500', 'Amoxicillin 500 mg', 'Amoxil', 'Capsule', 'Antibiotic', 180.00, 100, FALSE, FALSE, 10, 10),
('30000000-0000-4000-8000-000000000003', 'EXT-MET-500', 'Metformin 500 mg', 'Glucophage', 'Tablet', 'Antidiabetic', 75.00, 150, FALSE, FALSE, 10, 10),
('30000000-0000-4000-8000-000000000004', 'EXT-ALU-20', 'Artemether/Lumefantrine 20/120 mg', 'Lonart', 'Tablet', 'Antimalarial', 95.00, 100, FALSE, FALSE, 6, 1),
('30000000-0000-4000-8000-000000000005', 'EXT-INS-GLA', 'Insulin glargine 100 IU/mL', 'Lantus', 'Injection pen', 'Insulin', 18500.00, 5, TRUE, FALSE, 1, 1),
('30000000-0000-4000-8000-000000000006', 'EXT-SAL-100', 'Salbutamol 100 mcg/dose', 'Ventolin', 'Metered-dose inhaler', 'Respiratory', 6500.00, 10, FALSE, FALSE, 1, 1),
('30000000-0000-4000-8000-000000000007', 'EXT-DIA-5', 'Diazepam 5 mg', 'Valium', 'Tablet', 'Controlled medicine', 120.00, 20, FALSE, TRUE, 10, 10),
('30000000-0000-4000-8000-000000000008', 'EXT-TRA-50', 'Tramadol 50 mg', 'Tramal', 'Capsule', 'Controlled medicine', 250.00, 30, FALSE, TRUE, 10, 10)
ON CONFLICT (id) DO NOTHING;

INSERT INTO drug_batches (
    id, drug_id, batch_number, expiry_date, quantity_remaining, cost_price, supplier_id
)
VALUES
-- Healthy stock
('40000000-0000-4000-8000-000000000001', '30000000-0000-4000-8000-000000000001', 'PAR-24081', '2027-11-30', 5000, 18.00, '20000000-0000-4000-8000-000000000002'),
('40000000-0000-4000-8000-000000000002', '30000000-0000-4000-8000-000000000002', 'AMX-24110', '2027-08-31', 1800, 105.00, '20000000-0000-4000-8000-000000000001'),
('40000000-0000-4000-8000-000000000003', '30000000-0000-4000-8000-000000000003', 'MET-24077', '2028-03-31', 2400, 42.00, '20000000-0000-4000-8000-000000000003'),
('40000000-0000-4000-8000-000000000004', '30000000-0000-4000-8000-000000000004', 'ALU-24052', '2027-09-30', 720, 58.00, '20000000-0000-4000-8000-000000000001'),
('40000000-0000-4000-8000-000000000005', '30000000-0000-4000-8000-000000000005', 'INS-GLA-25014', '2027-05-31', 12, 12500.00, '20000000-0000-4000-8000-000000000003'),
-- Low stock (below reorder thresholds)
('40000000-0000-4000-8000-000000000006', '30000000-0000-4000-8000-000000000006', 'SAL-25003', '2027-12-31', 6, 4200.00, '20000000-0000-4000-8000-000000000002'),
('40000000-0000-4000-8000-000000000007', '30000000-0000-4000-8000-000000000007', 'DIA-25008', '2027-06-30', 120, 65.00, '20000000-0000-4000-8000-000000000001'),
-- Near expiry batches
('40000000-0000-4000-8000-000000000008', '30000000-0000-4000-8000-000000000001', 'PAR-NEAR-25001', '2027-02-28', 300, 16.00, '20000000-0000-4000-8000-000000000002'),
('40000000-0000-4000-8000-000000000009', '30000000-0000-4000-8000-000000000008', 'TRA-NEAR-25002', '2027-01-31', 180, 140.00, '20000000-0000-4000-8000-000000000003'),
('40000000-0000-4000-8000-000000000010', '30000000-0000-4000-8000-000000000002', 'AMX-LOW-25004', '2027-04-30', 80, 108.00, '20000000-0000-4000-8000-000000000001')
ON CONFLICT (id) DO NOTHING;

INSERT INTO patients (id, full_name, phone, date_of_birth, allergies, chronic_conditions)
VALUES
('50000000-0000-4000-8000-000000000001', 'Ngozi Eze', '+2348031112201', '1988-04-12', 'No known drug allergies', 'Hypertension'),
('50000000-0000-4000-8000-000000000002', 'Ibrahim Musa', '+2348022223302', '1975-09-23', 'Penicillin', 'Type 2 diabetes'),
('50000000-0000-4000-8000-000000000003', 'Chiamaka Okoro', '+2348053334403', '1996-01-08', 'No known drug allergies', NULL),
('50000000-0000-4000-8000-000000000004', 'Adebayo Johnson', '+2348074445504', '1969-06-17', 'Sulfonamides', 'Asthma')
ON CONFLICT (id) DO NOTHING;

INSERT INTO prescriptions (
    id, rx_number, patient_id, prescriber_name, medication_details,
    clinical_notes, interaction_flag, status, verified_by
)
VALUES
('60000000-0000-4000-8000-000000000001', 'RX-2026-0001', '50000000-0000-4000-8000-000000000001',
 'Dr. Kemi Adeyemi', 'Amlodipine 5 mg tablets: take as prescribed.',
 'Confirm blood pressure follow-up with prescriber.', FALSE, 'verified',
 '10000000-0000-4000-8000-000000000001'),
('60000000-0000-4000-8000-000000000002', 'RX-2026-0002', '50000000-0000-4000-8000-000000000002',
 'Dr. Samuel Okafor', 'Metformin 500 mg tablets: take as prescribed.',
 'Check documented penicillin allergy before dispensing any beta-lactam antibiotic.', TRUE, 'pending', NULL),
('60000000-0000-4000-8000-000000000003', 'RX-2026-0003', '50000000-0000-4000-8000-000000000004',
 'Dr. Fatima Bello', 'Salbutamol 100 mcg/dose inhaler: use as prescribed.',
 'Review inhaler technique and asthma control at follow-up.', FALSE, 'dispensed',
 '10000000-0000-4000-8000-000000000001')
ON CONFLICT (id) DO NOTHING;

INSERT INTO pharmacy_settings (
    id, facility_name, license_number, superintendent_name,
    currency_symbol, low_stock_threshold, expiry_alert_days
)
VALUES (
    1, 'ExtolPharmacy', 'PCN-PH-000001', 'Dr. Amara Adu',
    '₦', 10, 90
)
ON CONFLICT (id) DO NOTHING;

COMMIT;
