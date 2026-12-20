const express = require('express');
const { query } = require('../db');
const { requireAuth, allowRoles } = require('../middleware/auth');

const router = express.Router();
router.use(requireAuth);

router.get('/', async (req, res, next) => {
  try {
    const result = await query(
      `SELECT rx.*, p.full_name AS patient_name, p.phone AS patient_phone,
              v.full_name AS verifier_name
         FROM prescriptions rx
         JOIN patients p ON p.id = rx.patient_id
         LEFT JOIN users v ON v.id = rx.verified_by
        ORDER BY rx.created_at DESC`
    );
    return res.json({ prescriptions: result.rows });
  } catch (error) {
    return next(error);
  }
});

router.post('/', async (req, res, next) => {
  try {
    const {
      rx_number, patient_id, prescriber_name, medication_details,
      clinical_notes = null, interaction_flag = false
    } = req.body || {};

    if (!rx_number || !patient_id || !prescriber_name || !medication_details) {
      return res.status(400).json({
        error: 'rx_number, patient_id, prescriber_name, and medication_details are required'
      });
    }

    const result = await query(
      `INSERT INTO prescriptions
        (rx_number, patient_id, prescriber_name, medication_details, clinical_notes, interaction_flag)
       VALUES ($1,$2,$3,$4,$5,$6)
       RETURNING *`,
      [rx_number, patient_id, prescriber_name, medication_details, clinical_notes, Boolean(interaction_flag)]
    );
    return res.status(201).json({ prescription: result.rows[0] });
  } catch (error) {
    if (error.code === '23505') return res.status(409).json({ error: 'Prescription number already exists' });
    return next(error);
  }
});

router.patch('/:id/verify', allowRoles('pharmacist'), async (req, res, next) => {
  try {
    const { status = 'verified' } = req.body || {};
    if (!['verified', 'dispensed'].includes(status)) {
      return res.status(400).json({ error: 'status must be verified or dispensed' });
    }

    const result = await query(
      `UPDATE prescriptions
          SET status = $1, verified_by = $2
        WHERE id = $3
        RETURNING *`,
      [status, req.user.id, req.params.id]
    );

    if (!result.rowCount) return res.status(404).json({ error: 'Prescription not found' });
    return res.json({ prescription: result.rows[0] });
  } catch (error) {
    return next(error);
  }
});

module.exports = router;

