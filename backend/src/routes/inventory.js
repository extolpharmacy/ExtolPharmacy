const express = require('express');
const { pool, query } = require('../db');
const { requireAuth, allowRoles } = require('../middleware/auth');

const router = express.Router();
router.use(requireAuth);

function positiveInteger(value, field) {
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number <= 0) {
    throw Object.assign(new Error(field + ' must be a positive whole number'), { status: 400 });
  }
  return number;
}

function toBaseUnits(quantity, unit, unitsPerSachet, sachetsPerPack) {
  const factors = {
    unit: 1,
    sachet: unitsPerSachet,
    pack: unitsPerSachet * sachetsPerPack
  };
  if (!Object.prototype.hasOwnProperty.call(factors, unit)) {
    throw Object.assign(new Error('quantity_unit must be pack, sachet, or unit'), { status: 400 });
  }
  const total = quantity * factors[unit];
  if (!Number.isSafeInteger(total) || total > 2147483647) {
    throw Object.assign(new Error('Converted quantity exceeds supported stock range'), { status: 400 });
  }
  return total;
}

router.get('/', async (req, res, next) => {
  try {
    const result = await query(
      `SELECT
          d.*,
          COALESCE(
            json_agg(json_build_object(
              'id', b.id, 'batch_number', b.batch_number, 'expiry_date', b.expiry_date,
              'quantity_remaining', b.quantity_remaining, 'cost_price', b.cost_price,
              'supplier_id', b.supplier_id, 'created_at', b.created_at
            ) ORDER BY b.expiry_date, b.created_at) FILTER (WHERE b.id IS NOT NULL),
            '[]'::json
          ) AS batches,
          COALESCE(SUM(b.quantity_remaining) FILTER (WHERE b.expiry_date >= CURRENT_DATE), 0)::BIGINT
            AS available_base_units,
          MIN(b.expiry_date) FILTER (
            WHERE b.expiry_date >= CURRENT_DATE AND b.quantity_remaining > 0
          ) AS nearest_expiry,
          COUNT(b.id) FILTER (WHERE b.expiry_date >= CURRENT_DATE AND b.quantity_remaining > 0)::INT
            AS active_batch_count,
          (COALESCE(SUM(b.quantity_remaining) FILTER (WHERE b.expiry_date >= CURRENT_DATE), 0)
            <= d.reorder_threshold) AS low_stock,
          (COALESCE(SUM(b.quantity_remaining) FILTER (WHERE b.expiry_date >= CURRENT_DATE), 0)::BIGINT
            / (d.units_per_sachet::BIGINT * d.sachets_per_pack)) AS full_packs,
          ((COALESCE(SUM(b.quantity_remaining) FILTER (WHERE b.expiry_date >= CURRENT_DATE), 0)::BIGINT
            % (d.units_per_sachet::BIGINT * d.sachets_per_pack))
            / d.units_per_sachet::BIGINT) AS full_sachets,
          (COALESCE(SUM(b.quantity_remaining) FILTER (WHERE b.expiry_date >= CURRENT_DATE), 0)::BIGINT
            % d.units_per_sachet::BIGINT) AS loose_units
       FROM drugs d
       LEFT JOIN drug_batches b ON b.drug_id = d.id
       GROUP BY d.id
       ORDER BY d.generic_name, d.brand_name`
    );
    return res.json({ inventory: result.rows });
  } catch (error) {
    return next(error);
  }
});

router.post('/', allowRoles('pharmacist', 'pharmacist'), async (req, res, next) => {
  const client = await pool.connect();
  try {
    const {
      sku, generic_name, brand_name = null, dosage_form, category = null,
      unit_price, reorder_threshold = 0, is_cold_chain = false, is_controlled = false,
      units_per_sachet = 1, sachets_per_pack = 1,
      opening_quantity = 0, opening_quantity_unit = 'unit',
      batch_number = null, expiry_date = null, cost_price = 0, supplier_id = null
    } = req.body || {};

    if (!sku || !generic_name || !dosage_form || unit_price === undefined) {
      return res.status(400).json({ error: 'sku, generic_name, dosage_form, and unit_price are required' });
    }

    const ups = positiveInteger(units_per_sachet, 'units_per_sachet');
    const spp = positiveInteger(sachets_per_pack, 'sachets_per_pack');
    const openingQty = Number(opening_quantity);
    if (!Number.isSafeInteger(openingQty) || openingQty < 0) {
      return res.status(400).json({ error: 'opening_quantity must be a non-negative whole number' });
    }
    if (openingQty > 0 && (!batch_number || !expiry_date)) {
      return res.status(400).json({ error: 'batch_number and expiry_date are required for opening stock' });
    }
    const baseQty = openingQty ? toBaseUnits(openingQty, opening_quantity_unit, ups, spp) : 0;

    await client.query('BEGIN');
    const drugResult = await client.query(
      `INSERT INTO drugs
        (sku, generic_name, brand_name, dosage_form, category, unit_price,
         reorder_threshold, is_cold_chain, is_controlled, units_per_sachet, sachets_per_pack)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
       RETURNING *`,
      [sku, generic_name, brand_name, dosage_form, category, unit_price,
        reorder_threshold, Boolean(is_cold_chain), Boolean(is_controlled), ups, spp]
    );

    let batch = null;
    if (openingQty > 0) {
      const batchResult = await client.query(
        `INSERT INTO drug_batches
          (drug_id, batch_number, expiry_date, quantity_remaining, cost_price, supplier_id)
         VALUES ($1,$2,$3,$4,$5,$6)
         RETURNING *`,
        [drugResult.rows[0].id, batch_number, expiry_date, baseQty, cost_price, supplier_id]
      );
      batch = batchResult.rows[0];
    }

    await client.query('COMMIT');
    return res.status(201).json({ drug: drugResult.rows[0], opening_batch: batch });
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    if (error.code === '23505') {
      return res.status(409).json({ error: 'SKU or batch number already exists for this drug' });
    }
    return next(error);
  } finally {
    client.release();
  }
});

router.patch('/:id', allowRoles('pharmacist', 'pharmacist'), async (req, res, next) => {
  try {
    const fields = [
      'sku', 'generic_name', 'brand_name', 'dosage_form', 'category',
      'unit_price', 'reorder_threshold', 'is_cold_chain', 'is_controlled',
      'units_per_sachet', 'sachets_per_pack'
    ];
    const body = req.body || {};
    const values = [];
    const sets = [];

    for (const field of fields) {
      if (!Object.prototype.hasOwnProperty.call(body, field)) continue;
      let value = body[field];

      if (['brand_name', 'category'].includes(field)) {
        value = value === '' ? null : value;
      }
      if (['unit_price', 'reorder_threshold', 'units_per_sachet', 'sachets_per_pack'].includes(field)) {
        value = Number(value);
        if (!Number.isFinite(value) || value < 0 ||
            (['reorder_threshold', 'units_per_sachet', 'sachets_per_pack'].includes(field) && !Number.isSafeInteger(value))) {
          return res.status(400).json({ error: field + ' has an invalid value' });
        }
        if (['units_per_sachet', 'sachets_per_pack'].includes(field) && value < 1) {
          return res.status(400).json({ error: field + ' must be at least 1' });
        }
      }
      if (['sku', 'generic_name', 'dosage_form'].includes(field)) {
        if (!String(value || '').trim()) {
          return res.status(400).json({ error: field + ' is required' });
        }
        value = String(value).trim();
      }
      if (['is_cold_chain', 'is_controlled'].includes(field)) {
        value = value === true || value === 'true';
      }

      values.push(value);
      sets.push(field + ' = $' + values.length);
    }

    if (!sets.length) {
      return res.status(400).json({ error: 'No editable drug fields were provided' });
    }

    values.push(req.params.id);
    const result = await query(
      'UPDATE drugs SET ' + sets.join(', ') + ' WHERE id = $' + values.length + ' RETURNING *',
      values
    );
    if (!result.rowCount) return res.status(404).json({ error: 'Drug not found' });
    return res.json({ drug: result.rows[0] });
  } catch (error) {
    if (error.code === '23505') {
      return res.status(409).json({ error: 'That SKU is already assigned to another drug' });
    }
    return next(error);
  }
});

router.patch('/batches/:id', allowRoles('pharmacist', 'pharmacist'), async (req, res, next) => {
  const client = await pool.connect();
  try {
    const { batch_number, expiry_date, cost_price } = req.body || {};
    if (!String(batch_number || '').trim() || !expiry_date || cost_price === undefined) {
      return res.status(400).json({ error: 'Batch number, expiry date and cost price are required' });
    }
    const cost = Number(cost_price);
    if (!Number.isFinite(cost) || cost < 0) {
      return res.status(400).json({ error: 'Cost price must be a non-negative amount' });
    }

    await client.query('BEGIN');
    const current = await client.query(
      'SELECT id, drug_id, batch_number FROM drug_batches WHERE id = $1 FOR UPDATE',
      [req.params.id]
    );
    if (!current.rowCount) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Batch not found' });
    }

    const batch = current.rows[0];
    const updated = await client.query(
      'UPDATE drug_batches SET batch_number=$1, expiry_date=$2, cost_price=$3 WHERE id=$4 RETURNING *',
      [String(batch_number).trim(), expiry_date, cost, req.params.id]
    );

    // Keep the originating procurement line(s) in sync with the edited batch cost.
    const linked = await client.query(
      'UPDATE purchase_order_items SET unit_cost=$1 WHERE drug_id=$2 AND batch_number=$3 RETURNING po_id',
      [cost, batch.drug_id, batch.batch_number]
    );
    const orderIds = [...new Set(linked.rows.map(row => row.po_id))];
    for (const orderId of orderIds) {
      await client.query(
        `UPDATE purchase_orders po
            SET total_amount = COALESCE((
              SELECT SUM(poi.quantity_in_base_units * poi.unit_cost)
                FROM purchase_order_items poi
               WHERE poi.po_id = po.id
            ), 0)
          WHERE po.id = $1`,
        [orderId]
      );
    }

    await client.query('COMMIT');
    return res.json({
      batch: updated.rows[0],
      updated_purchase_orders: orderIds.length
    });
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    if (error.code === '23505') {
      return res.status(409).json({ error: 'That batch number already exists for this medicine' });
    }
    return next(error);
  } finally {
    client.release();
  }
});

// Explicit drug-scoped batch endpoints used by the inventory editor.
router.post('/:drugId/batches', allowRoles('pharmacist', 'pharmacist'), async (req, res, next) => {
  const client = await pool.connect();
  try {
    const { batch_number, expiry_date, cost_price = 0, quantity = 0, quantity_unit = 'unit', supplier_id = null } = req.body || {};
    if (!String(batch_number || '').trim() || !expiry_date) return res.status(400).json({ error: 'Batch number and expiry date are required' });
    const cost = Number(cost_price), qty = Number(quantity);
    if (!Number.isFinite(cost) || cost < 0 || !Number.isSafeInteger(qty) || qty < 0) return res.status(400).json({ error: 'Cost price and opening quantity must be valid non-negative amounts' });
    await client.query('BEGIN');
    const drug = await client.query('SELECT id, units_per_sachet, sachets_per_pack FROM drugs WHERE id=$1 FOR UPDATE', [req.params.drugId]);
    if (!drug.rowCount) { await client.query('ROLLBACK'); return res.status(404).json({ error: 'Drug not found' }); }
    const d = drug.rows[0], baseQty = qty ? toBaseUnits(qty, quantity_unit, d.units_per_sachet, d.sachets_per_pack) : 0;
    const created = await client.query(
      'INSERT INTO drug_batches (drug_id,batch_number,expiry_date,quantity_remaining,cost_price,supplier_id) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *',
      [req.params.drugId, String(batch_number).trim(), expiry_date, baseQty, cost, supplier_id]
    );
    await client.query('COMMIT');
    return res.status(201).json({ batch: created.rows[0] });
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    if (error.code === '23505') return res.status(409).json({ error: 'That batch number already exists' });
    return next(error);
  } finally { client.release(); }
});

router.patch('/:drugId/batches/:batchId', allowRoles('pharmacist', 'pharmacist'), async (req, res, next) => {
  const client = await pool.connect();
  try {
    const { batch_number, expiry_date, cost_price } = req.body || {};
    if (!String(batch_number || '').trim() || !expiry_date || cost_price === undefined) return res.status(400).json({ error: 'Batch number, expiry date and cost price are required' });
    const cost = Number(cost_price);
    if (!Number.isFinite(cost) || cost < 0) return res.status(400).json({ error: 'Cost price must be a non-negative amount' });
    await client.query('BEGIN');
    const current = await client.query('SELECT id, drug_id, batch_number FROM drug_batches WHERE id=$1 AND drug_id=$2 FOR UPDATE', [req.params.batchId, req.params.drugId]);
    if (!current.rowCount) { await client.query('ROLLBACK'); return res.status(404).json({ error: 'Batch not found for this medicine' }); }
    const batch = current.rows[0];
    const updated = await client.query('UPDATE drug_batches SET batch_number=$1, expiry_date=$2, cost_price=$3 WHERE id=$4 RETURNING *', [String(batch_number).trim(), expiry_date, cost, req.params.batchId]);
    const linked = await client.query('UPDATE purchase_order_items SET unit_cost=$1 WHERE drug_id=$2 AND batch_number=$3 RETURNING po_id', [cost, batch.drug_id, batch.batch_number]);
    for (const orderId of [...new Set(linked.rows.map(row => row.po_id))]) {
      await client.query('UPDATE purchase_orders po SET total_amount=COALESCE((SELECT SUM(poi.quantity_in_base_units * poi.unit_cost) FROM purchase_order_items poi WHERE poi.po_id=po.id),0) WHERE po.id=$1', [orderId]);
    }
    await client.query('COMMIT');
    return res.json({ batch: updated.rows[0] });
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    if (error.code === '23505') return res.status(409).json({ error: 'That batch number already exists for this medicine' });
    return next(error);
  } finally { client.release(); }
});

router.get('/adjustments', async (req,res,next)=>{
  try {
    const result=await query(`SELECT a.id,a.batch_id,a.drug_id,a.quantity_entered,a.quantity_unit,
      a.quantity_delta_base_units,a.quantity_before_base_units,a.quantity_after_base_units,
      a.reason,a.created_at,u.full_name AS adjusted_by_name
      FROM inventory_stock_adjustments a LEFT JOIN users u ON u.id=a.adjusted_by
      ORDER BY a.created_at DESC LIMIT 10000`);
    res.json({adjustments:result.rows});
  } catch(error){next(error);}
});

router.get('/batches/:id/adjustments', async (req,res,next)=>{
  try {
    const result=await query(`SELECT a.id,a.quantity_entered,a.quantity_unit,a.quantity_delta_base_units,
      a.quantity_before_base_units,a.quantity_after_base_units,a.reason,a.created_at,
      u.full_name AS adjusted_by_name
      FROM inventory_stock_adjustments a
      LEFT JOIN users u ON u.id=a.adjusted_by
      WHERE a.batch_id=$1 ORDER BY a.created_at DESC LIMIT 500`,[req.params.id]);
    res.json({adjustments:result.rows});
  } catch(error){next(error);}
});

router.patch('/batches/:id/adjust', allowRoles('pharmacist', 'pharmacist'), async (req, res, next) => {
  const client = await pool.connect();
  try {
    const { quantity, quantity_unit = 'unit', reason } = req.body || {};
    const adjustment = Number(quantity);
    if (!Number.isSafeInteger(adjustment) || adjustment === 0) {
      return res.status(400).json({ error: 'quantity must be a non-zero whole number; use a negative value to remove stock' });
    }
    if (!reason || typeof reason !== 'string' || !reason.trim()) {
      return res.status(400).json({ error: 'A reason for the stock adjustment is required' });
    }

    await client.query('BEGIN');
    const batchResult = await client.query(
      `SELECT b.*, d.units_per_sachet, d.sachets_per_pack
         FROM drug_batches b
         JOIN drugs d ON d.id = b.drug_id
        WHERE b.id = $1
        FOR UPDATE OF b`,
      [req.params.id]
    );

    if (!batchResult.rowCount) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Batch not found' });
    }

    const batch = batchResult.rows[0];
    const factor = quantity_unit === 'pack'
      ? batch.units_per_sachet * batch.sachets_per_pack
      : quantity_unit === 'sachet'
        ? batch.units_per_sachet
        : quantity_unit === 'unit' ? 1 : null;

    if (!factor) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'quantity_unit must be pack, sachet, or unit' });
    }

    const delta = adjustment * factor;
    const before = Number(batch.quantity_remaining);
    const updated = await client.query(
      `UPDATE drug_batches
          SET quantity_remaining = quantity_remaining + $1
        WHERE id = $2 AND quantity_remaining + $1 >= 0
        RETURNING *`,
      [delta, req.params.id]
    );

    if (!updated.rowCount) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Adjustment would make batch stock negative' });
    }

    await client.query(
      `INSERT INTO inventory_stock_adjustments
        (batch_id,drug_id,quantity_entered,quantity_unit,quantity_delta_base_units,quantity_before_base_units,quantity_after_base_units,reason,adjusted_by)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [req.params.id,batch.drug_id,adjustment,quantity_unit,delta,before,Number(updated.rows[0].quantity_remaining),reason.trim(),req.user.id]
    );

    await client.query('COMMIT');
    return res.json({ batch: updated.rows[0], adjustment_base_units: delta, reason: reason.trim() });
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    return next(error);
  } finally {
    client.release();
  }
});

module.exports = router;
