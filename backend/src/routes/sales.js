const express = require('express');
const { pool, query } = require('../db');
const { requireAuth } = require('../middleware/auth');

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

router.get('/', async (req, res, next) => {
  try {
    const limit = Math.min(Math.max(Number.parseInt(req.query.limit || '50', 10), 1), 200);
    const offset = Math.max(Number.parseInt(req.query.offset || '0', 10), 0);
    const result = await query(
      `SELECT s.*, p.full_name AS patient_name, u.full_name AS cashier_name,
              COALESCE(json_agg(json_build_object(
                'id', si.id, 'drug_id', si.drug_id, 'generic_name', d.generic_name,
                'brand_name', d.brand_name, 'batch_id', si.batch_id,
                'quantity', si.quantity, 'quantity_unit', si.quantity_unit,
                'quantity_in_base_units', si.quantity_in_base_units,
                'unit_price', si.unit_price, 'subtotal', si.subtotal
              )) FILTER (WHERE si.id IS NOT NULL), '[]'::json) AS items
         FROM sales s
         LEFT JOIN patients p ON p.id = s.patient_id
         JOIN users u ON u.id = s.cashier_id
         LEFT JOIN sale_items si ON si.sale_id = s.id
         LEFT JOIN drugs d ON d.id = si.drug_id
        GROUP BY s.id, p.full_name, u.full_name
        ORDER BY s.created_at DESC
        LIMIT $1 OFFSET $2`,
      [limit, offset]
    );
    return res.json({ sales: result.rows, limit, offset });
  } catch (error) {
    return next(error);
  }
});

router.post('/', async (req, res, next) => {
  const client = await pool.connect();
  try {
    const { patient_id = null, payment_method, items } = req.body || {};
    if (!payment_method || typeof payment_method !== 'string' || !Array.isArray(items) || !items.length) {
      return res.status(400).json({ error: 'payment_method and a non-empty items array are required' });
    }

    await client.query('BEGIN');

    const receiptNumber = `EXT-${Date.now()}-${Math.floor(Math.random() * 10000).toString().padStart(4, '0')}`;
    const saleResult = await client.query(
      `INSERT INTO sales (receipt_number, patient_id, cashier_id, payment_method, total_amount)
       VALUES ($1,$2,$3,$4,0)
       RETURNING *`,
      [receiptNumber, patient_id, req.user.id, payment_method.trim()]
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
        `SELECT id, batch_number, expiry_date, quantity_remaining
           FROM drug_batches
          WHERE drug_id = $1
            AND expiry_date >= CURRENT_DATE
            AND quantity_remaining > 0
          ORDER BY expiry_date ASC, created_at ASC
          FOR UPDATE`,
        [drug.id]
      );

      for (const batch of batchResult.rows) {
        if (remaining <= 0) break;
        const allocated = Math.min(remaining, batch.quantity_remaining);
        const subtotal = Number((allocated * unitPrice).toFixed(2));

        // The schema's AFTER INSERT trigger performs the atomic batch stock deduction.
        const inserted = await client.query(
          `INSERT INTO sale_items
            (sale_id, drug_id, batch_id, quantity, quantity_unit, quantity_in_base_units,
             unit_price, subtotal)
           VALUES ($1,$2,$3,$4,'unit',$5,$6,$7)
           RETURNING *`,
          [sale.id, drug.id, batch.id, allocated, baseUnits === allocated ? unit : 'unit',
           allocated, unitPrice, subtotal]
        );

        // Store the original entered unit/quantity only on a single-batch allocation.
        // For split FEFO allocations each row records its allocated base units as units.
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

    const updatedSale = await client.query(
      `UPDATE sales SET total_amount = $1 WHERE id = $2 RETURNING *`,
      [Number(total.toFixed(2)), sale.id]
    );

    await client.query('COMMIT');
    return res.status(201).json({
      receipt: {
        ...updatedSale.rows[0],
        items: receiptItems
      }
    });
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    return next(error);
  } finally {
    client.release();
  }
});

module.exports = router;

