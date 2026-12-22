const express = require('express');
const { query } = require('../db');
const { requireAuth, allowRoles } = require('../middleware/auth');

const router = express.Router();
router.use(requireAuth);

router.get('/', async (req, res, next) => {
  try {
    const result = await query(
      `SELECT p.*,
              (SELECT COUNT(*)::INT FROM sales s WHERE s.patient_id = p.id) AS sale_count,
              (SELECT COALESCE(SUM(s.total_amount), 0)::NUMERIC(12,2)
                 FROM sales s WHERE s.patient_id = p.id) AS lifetime_spend,
              (SELECT COALESCE(SUM(sp.amount), 0)::NUMERIC(12,2)
                 FROM sale_payments sp JOIN sales s ON s.id = sp.sale_id
                WHERE s.patient_id = p.id) AS total_paid,
              (SELECT GREATEST(COALESCE(SUM(s.total_amount), 0) -
                       COALESCE((SELECT SUM(sp.amount) FROM sale_payments sp JOIN sales sx ON sx.id = sp.sale_id WHERE sx.patient_id = p.id), 0), 0)::NUMERIC(12,2)
                 FROM sales s WHERE s.patient_id = p.id) AS outstanding_balance,
              (SELECT COUNT(*)::INT FROM prescriptions rx WHERE rx.patient_id = p.id) AS prescription_count
         FROM patients p
        ORDER BY p.created_at DESC`
    );
    return res.json({ customers: result.rows });
  } catch (error) {
    return next(error);
  }
});

router.get('/:id/timeline', async (req, res, next) => {
  try {
    const patient = await query(
      `SELECT id, full_name, phone, date_of_birth, allergies, chronic_conditions, created_at
         FROM patients WHERE id = $1`,
      [req.params.id]
    );
    if (!patient.rowCount) return res.status(404).json({ error: 'Customer not found' });

    const [sales, prescriptions] = await Promise.all([
      query(
        `SELECT s.id, s.receipt_number, s.payment_method, s.total_amount, s.created_at,
                COALESCE(pay.amount_paid, 0)::NUMERIC(12,2) AS amount_paid,
                GREATEST(s.total_amount - COALESCE(pay.amount_paid, 0), 0)::NUMERIC(12,2) AS balance_due,
                COALESCE(pay.payments, '[]'::jsonb) AS payments,
                u.full_name AS cashier_name,
                COALESCE(json_agg(json_build_object(
                  'drug_id', si.drug_id,
                  'drug_name', COALESCE(d.brand_name, d.generic_name),
                  'brand_name', d.brand_name,
                  'generic_name', d.generic_name,
                  'batch_number', b.batch_number,
                  'expiry_date', b.expiry_date,
                  'quantity', si.quantity,
                  'quantity_unit', si.quantity_unit,
                  'quantity_in_base_units', si.quantity_in_base_units,
                  'unit_price', si.unit_price,
                  'subtotal', si.subtotal
                ) ORDER BY d.generic_name) FILTER (WHERE si.id IS NOT NULL), '[]'::json) AS items
           FROM sales s
           LEFT JOIN LATERAL (
             SELECT SUM(sp.amount) AS amount_paid,
                    jsonb_agg(jsonb_build_object('id', sp.id, 'amount', sp.amount,
                      'payment_method', sp.payment_method, 'created_at', sp.created_at,
                      'received_by_name', pu.full_name) ORDER BY sp.created_at) AS payments
               FROM sale_payments sp
               LEFT JOIN users pu ON pu.id = sp.received_by
              WHERE sp.sale_id = s.id
           ) pay ON TRUE
           LEFT JOIN users u ON u.id = s.cashier_id
           LEFT JOIN sale_items si ON si.sale_id = s.id
           LEFT JOIN drugs d ON d.id = si.drug_id
           LEFT JOIN drug_batches b ON b.id = si.batch_id
          WHERE s.patient_id = $1
          GROUP BY s.id, u.full_name, pay.amount_paid, pay.payments
          ORDER BY s.created_at DESC`,
        [req.params.id]
      ),
      query(
        `SELECT id, rx_number, prescriber_name, medication_details, clinical_notes,
                interaction_flag, status, created_at
           FROM prescriptions
          WHERE patient_id = $1
          ORDER BY created_at DESC`,
        [req.params.id]
      )
    ]);

    const timeline = [
      ...sales.rows.map(entry => ({ type: 'sale', date: entry.created_at, ...entry })),
      ...prescriptions.rows.map(entry => ({ type: 'prescription', date: entry.created_at, ...entry }))
    ].sort((a, b) => new Date(b.date) - new Date(a.date));

    return res.json({ customer: patient.rows[0], timeline });
  } catch (error) {
    return next(error);
  }
});

router.patch('/:id', allowRoles('pharmacist', 'cashier'), async (req, res, next) => {
  try {
    const { full_name, phone = null, date_of_birth = null, allergies = null, chronic_conditions = null } = req.body || {};
    if (!full_name || typeof full_name !== 'string' || !full_name.trim()) {
      return res.status(400).json({ error: 'full_name is required' });
    }
    const result = await query(
      `UPDATE patients
          SET full_name = $1,
              phone = $2,
              date_of_birth = $3,
              allergies = $4,
              chronic_conditions = $5
        WHERE id = $6
        RETURNING *`,
      [full_name.trim(), phone, date_of_birth, allergies, chronic_conditions, req.params.id]
    );
    if (!result.rowCount) return res.status(404).json({ error: 'Customer not found' });
    return res.json({ customer: result.rows[0] });
  } catch (error) {
    return next(error);
  }
});

router.delete('/:id', allowRoles('pharmacist'), async (req, res, next) => {
  try {
    const patient = await query(
      `SELECT id, full_name FROM patients WHERE id = $1`,
      [req.params.id]
    );
    if (!patient.rowCount) return res.status(404).json({ error: 'Customer not found' });

    const history = await query(
      `SELECT
          EXISTS(SELECT 1 FROM sales WHERE patient_id = $1) AS has_sales,
          EXISTS(SELECT 1 FROM prescriptions WHERE patient_id = $1) AS has_prescriptions`,
      [req.params.id]
    );
    if (history.rows[0].has_sales || history.rows[0].has_prescriptions) {
      return res.status(409).json({
        error: 'This patient has sales or prescription history and cannot be deleted. Edit the patient record instead to preserve the clinical history.'
      });
    }

    const result = await query(`DELETE FROM patients WHERE id = $1 RETURNING id`, [req.params.id]);
    if (!result.rowCount) return res.status(404).json({ error: 'Customer not found' });
    return res.json({ success: true, deleted_id: req.params.id });
  } catch (error) {
    return next(error);
  }
});

router.post('/', allowRoles('pharmacist', 'cashier'), async (req, res, next) => {
  try {
    const {
      full_name,
      phone = null,
      date_of_birth = null,
      allergies = null,
      chronic_conditions = null
    } = req.body || {};

    if (!full_name || typeof full_name !== 'string' || !full_name.trim()) {
      return res.status(400).json({ error: 'full_name is required' });
    }

    // Generate the UUID explicitly so older databases without the column default
    // can still create patients. Never accept an id from browser form data.
    const result = await query(
      `INSERT INTO patients (id, full_name, phone, date_of_birth, allergies, chronic_conditions)
       VALUES (gen_random_uuid(), $1, $2, NULLIF($3, '')::DATE, $4, $5)
       RETURNING *`,
      [full_name.trim(), phone || null, date_of_birth || null, allergies || null, chronic_conditions || null]
    );
    return res.status(201).json({ customer: result.rows[0] });
  } catch (error) {
    return next(error);
  }
});

module.exports = router;
