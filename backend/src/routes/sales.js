const express = require('express');
const { pool, query } = require('../db');
const { requireAuth, allowRoles } = require('../middleware/auth');

const router = express.Router();
router.use(requireAuth);

function convertQuantity(quantity, unit, unitsPerSachet, sachetsPerPack) {
  const q = Number(quantity);
  if (!Number.isSafeInteger(q) || q <= 0) {
    throw Object.assign(new Error('Each item quantity must be a positive whole number'), { status: 400 });
  }
  const factor = unit === 'pack'
    ? unitsPerSachet * sachetsPerPack
    : unit === 'sachet' ? unitsPerSachet : unit === 'unit' ? 1 : null;
  if (!factor) throw Object.assign(new Error('quantity_unit must be pack, sachet, or unit'), { status: 400 });
  const base = q * factor;
  if (!Number.isSafeInteger(base) || base > 2147483647) {
    throw Object.assign(new Error('Converted sale quantity exceeds supported stock range'), { status: 400 });
  }
  return base;
}

router.get('/', allowRoles('pharmacist', 'cashier', 'accountant'), async (req, res, next) => {
  try {
    const limit = Math.min(Math.max(Number.parseInt(req.query.limit || '50', 10), 1), 200);
    const offset = Math.max(Number.parseInt(req.query.offset || '0', 10), 0);
    const result = await query(
      `SELECT s.*, p.full_name AS patient_name, COALESCE(u.full_name, s.cashier_name, 'Former staff account') AS cashier_name,
              COALESCE(json_agg(json_build_object(
                'id', si.id, 'drug_id', si.drug_id,
                'drug_name', COALESCE(d.brand_name, d.generic_name),
                'generic_name', d.generic_name, 'brand_name', d.brand_name,
                'batch_id', si.batch_id, 'batch_number', b.batch_number,
                'expiry_date', b.expiry_date,
                'quantity', si.quantity, 'quantity_unit', si.quantity_unit,
                'quantity_in_base_units', si.quantity_in_base_units,
                'unit_price', si.unit_price, 'subtotal', si.subtotal
              ) ORDER BY d.generic_name) FILTER (WHERE si.id IS NOT NULL), '[]'::json) AS items,
              COALESCE(pay.amount_paid, 0)::NUMERIC(12,2) AS amount_paid,
              GREATEST(s.total_amount - COALESCE(pay.amount_paid, 0), 0)::NUMERIC(12,2) AS balance_due
         FROM sales s
         LEFT JOIN LATERAL (
           SELECT SUM(amount) AS amount_paid FROM sale_payments WHERE sale_id = s.id
         ) pay ON TRUE
         LEFT JOIN patients p ON p.id = s.patient_id
         LEFT JOIN users u ON u.id = s.cashier_id
         LEFT JOIN sale_items si ON si.sale_id = s.id
         LEFT JOIN drugs d ON d.id = si.drug_id
         LEFT JOIN drug_batches b ON b.id = si.batch_id
        GROUP BY s.id, p.full_name, u.full_name, pay.amount_paid
        ORDER BY s.created_at DESC
        LIMIT $1 OFFSET $2`,
      [limit, offset]
    );
    return res.json({ sales: result.rows, limit, offset });
  } catch (error) {
    return next(error);
  }
});

router.post('/', allowRoles('pharmacist', 'cashier'), async (req, res, next) => {
  const client = await pool.connect();
  try {
    const body = req.body || {};
    const rawPatientId = body.patient_id;
    const patient_id = rawPatientId && rawPatientId !== 'undefined' && rawPatientId !== 'null' ? rawPatientId : null;
    const { payment_method, amount_paid, items } = body;
    if (!payment_method || typeof payment_method !== 'string' || !Array.isArray(items) || !items.length) {
      return res.status(400).json({ error: 'payment_method and a non-empty items array are required' });
    }
    if (amount_paid !== undefined && (!Number.isFinite(Number(amount_paid)) || Number(amount_paid) < 0)) {
      return res.status(400).json({ error: 'amount_paid must be a non-negative number' });
    }

    await client.query('BEGIN');
    const receiptNumber = `EXT-${Date.now()}-${Math.floor(Math.random() * 10000).toString().padStart(4, '0')}`;
    const saleResult = await client.query(
      `INSERT INTO sales (receipt_number, patient_id, cashier_id, cashier_name, payment_method, total_amount)
       VALUES ($1, $2, $3, $4, $5, 0) RETURNING *`,
      [receiptNumber, patient_id, req.user.id, req.user.full_name, payment_method.trim()]
    );
    const sale = saleResult.rows[0];
    let total = 0;
    const receiptItems = [];

    for (const item of items) {
      if (!item || !item.drug_id) {
        throw Object.assign(new Error('Every sale item must include drug_id'), { status: 400 });
      }
      const drugResult = await client.query(
        `SELECT id, generic_name, brand_name, unit_price, units_per_sachet, sachets_per_pack
           FROM drugs WHERE id = $1 FOR SHARE`,
        [item.drug_id]
      );
      if (!drugResult.rowCount) {
        throw Object.assign(new Error(`Drug not found: ${item.drug_id}`), { status: 404 });
      }
      const drug = drugResult.rows[0];
      const unit = item.quantity_unit || 'unit';
      const baseUnits = convertQuantity(item.quantity, unit, drug.units_per_sachet, drug.sachets_per_pack);
      const unitPrice = item.unit_price === undefined ? Number(drug.unit_price) : Number(item.unit_price);
      if (!Number.isFinite(unitPrice) || unitPrice < 0) {
        throw Object.assign(new Error('unit_price must be a non-negative number'), { status: 400 });
      }

      let remaining = baseUnits;
      const batchResult = await client.query(
        `SELECT id, batch_number, expiry_date, quantity_remaining, cost_price
           FROM drug_batches
          WHERE drug_id = $1 AND expiry_date >= CURRENT_DATE AND quantity_remaining > 0
          ORDER BY expiry_date ASC, created_at ASC FOR UPDATE`,
        [drug.id]
      );

      for (const batch of batchResult.rows) {
        if (remaining <= 0) break;
        const allocated = Math.min(remaining, batch.quantity_remaining);
        const subtotal = Number((allocated * unitPrice).toFixed(2));
        const inserted = await client.query(
          `INSERT INTO sale_items
            (sale_id, drug_id, batch_id, quantity, quantity_unit, quantity_in_base_units, unit_price, subtotal, cost_price_at_sale)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING *`,
          [sale.id, drug.id, batch.id, allocated, baseUnits === allocated ? unit : 'unit', allocated, unitPrice, subtotal, Number(batch.cost_price)]
        );
        if (allocated === baseUnits) {
          await client.query(
            `UPDATE sale_items SET quantity = $1, quantity_unit = $2 WHERE id = $3`,
            [Number(item.quantity), unit, inserted.rows[0].id]
          );
        }
        total += subtotal;
        remaining -= allocated;
        receiptItems.push({
          ...inserted.rows[0],
          drug_name: drug.brand_name || drug.generic_name,
          batch_number: batch.batch_number,
          expiry_date: batch.expiry_date
        });
      }
      if (remaining > 0) {
        throw Object.assign(
          new Error(`Insufficient non-expired stock for ${drug.brand_name || drug.generic_name}; short by ${remaining} base units`),
          { status: 409 }
        );
      }
    }

    const saleTotal = Number(total.toFixed(2));
    const paid = amount_paid === undefined ? saleTotal : Number(Number(amount_paid).toFixed(2));
    if (paid > saleTotal) {
      throw Object.assign(new Error('Amount paid cannot exceed the sale total'), { status: 400 });
    }
    if (!patient_id && paid < saleTotal) {
      throw Object.assign(new Error('Walk-in sales must be paid in full. Select a registered patient to record an outstanding balance.'), { status: 400 });
    }
    const updatedSale = await client.query(
      `UPDATE sales SET total_amount = $1 WHERE id = $2 RETURNING *`,
      [saleTotal, sale.id]
    );
    if (paid > 0) {
      await client.query(
        `INSERT INTO sale_payments (sale_id, amount, payment_method, received_by)
         VALUES ($1, $2, $3, $4)`,
        [sale.id, paid, payment_method.trim(), req.user.id]
      );
    }
    await client.query('COMMIT');
    return res.status(201).json({ receipt: { ...updatedSale.rows[0], amount_paid: paid, balance_due: Number((saleTotal-paid).toFixed(2)), items: receiptItems } });
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    return next(error);
  } finally {
    client.release();
  }
});

router.post('/:id/payments', allowRoles('pharmacist', 'cashier', 'accountant'), async (req, res, next) => {
  const client = await pool.connect();
  try {
    const { amount, payment_method } = req.body || {};
    const paymentAmount = Number(amount);
    if (!Number.isFinite(paymentAmount) || paymentAmount <= 0) {
      return res.status(400).json({ error: 'Enter a payment amount greater than zero' });
    }
    if (!payment_method || typeof payment_method !== 'string' || !payment_method.trim()) {
      return res.status(400).json({ error: 'payment_method is required' });
    }
    await client.query('BEGIN');
    const saleResult = await client.query(
      `SELECT id, patient_id, total_amount FROM sales WHERE id = $1 FOR UPDATE`,
      [req.params.id]
    );
    if (!saleResult.rowCount) throw Object.assign(new Error('Sale not found'), { status: 404 });
    if (!saleResult.rows[0].patient_id) {
      throw Object.assign(new Error('Payments can only be posted to a registered patient sale'), { status: 400 });
    }
    const paidResult = await client.query(
      `SELECT COALESCE(SUM(amount), 0) AS amount_paid FROM sale_payments WHERE sale_id = $1`,
      [req.params.id]
    );
    const alreadyPaid = Number(paidResult.rows[0].amount_paid);
    const balance = Number(saleResult.rows[0].total_amount) - alreadyPaid;
    const roundedAmount = Number(paymentAmount.toFixed(2));
    if (roundedAmount > balance + 0.001) {
      throw Object.assign(new Error(`Payment exceeds the outstanding balance of ₦${balance.toFixed(2)}`), { status: 400 });
    }
    const inserted = await client.query(
      `INSERT INTO sale_payments (sale_id, amount, payment_method, received_by)
       VALUES ($1, $2, $3, $4)
       RETURNING id, sale_id, amount, payment_method, received_by, created_at`,
      [req.params.id, roundedAmount, payment_method.trim(), req.user.id]
    );
    const newPaid = Number((alreadyPaid + roundedAmount).toFixed(2));
    await client.query('COMMIT');
    return res.status(201).json({
      payment: inserted.rows[0],
      amount_paid: newPaid,
      balance_due: Number((Number(saleResult.rows[0].total_amount) - newPaid).toFixed(2))
    });
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    return next(error);
  } finally {
    client.release();
  }
});

module.exports = router;
