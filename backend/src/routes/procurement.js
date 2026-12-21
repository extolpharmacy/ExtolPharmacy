const express = require('express');
const { pool, query } = require('../db');
const { requireAuth, allowRoles } = require('../middleware/auth');

const router = express.Router();
router.use(requireAuth);

// Suppliers
router.get('/suppliers', async (req, res, next) => {
  try {
    const result = await query(
      `SELECT id, name, contact_person, phone, email, address,
              lead_time_days, created_at
         FROM suppliers
        ORDER BY name ASC`
    );
    return res.json({ suppliers: result.rows });
  } catch (error) { return next(error); }
});

router.post('/suppliers', allowRoles('pharmacist', 'technologist'), async (req, res, next) => {
  try {
    const { name, contact_person = null, phone = null, email = null,
            address = null, lead_time_days = 0 } = req.body || {};
    const lead = Number(lead_time_days);
    if (!String(name || '').trim()) return res.status(400).json({ error: 'Supplier name is required' });
    if (!Number.isSafeInteger(lead) || lead < 0) return res.status(400).json({ error: 'Lead time must be a whole number of calendar days' });

    const result = await query(
      `INSERT INTO suppliers (name, contact_person, phone, email, address, lead_time_days)
       VALUES ($1,$2,$3,$4,$5,$6)
       RETURNING id, name, contact_person, phone, email, address, lead_time_days, created_at`,
      [String(name).trim(), contact_person, phone, email, address, lead]
    );
    return res.status(201).json({ supplier: result.rows[0] });
  } catch (error) {
    if (error.code === '23505') return res.status(409).json({ error: 'A supplier with these details already exists' });
    return next(error);
  }
});

router.patch('/suppliers/:id', allowRoles('pharmacist', 'technologist'), async (req, res, next) => {
  try {
    const { name, contact_person = null, phone = null, email = null,
            address = null, lead_time_days = 0 } = req.body || {};
    const lead = Number(lead_time_days);
    if (!String(name || '').trim()) return res.status(400).json({ error: 'Supplier name is required' });
    if (!Number.isSafeInteger(lead) || lead < 0) return res.status(400).json({ error: 'Lead time must be a whole number of calendar days' });

    const result = await query(
      `UPDATE suppliers
          SET name=$1, contact_person=$2, phone=$3, email=$4,
              address=$5, lead_time_days=$6
        WHERE id=$7
        RETURNING id, name, contact_person, phone, email, address, lead_time_days, created_at`,
      [String(name).trim(), contact_person, phone, email, address, lead, req.params.id]
    );
    if (!result.rowCount) return res.status(404).json({ error: 'Supplier not found' });
    return res.json({ supplier: result.rows[0] });
  } catch (error) { return next(error); }
});

router.delete('/suppliers/:id', allowRoles('pharmacist'), async (req, res, next) => {
  try {
    const result = await query('DELETE FROM suppliers WHERE id=$1 RETURNING id', [req.params.id]);
    if (!result.rowCount) return res.status(404).json({ error: 'Supplier not found' });
    return res.json({ success: true });
  } catch (error) {
    if (error.code === '23503') return res.status(409).json({ error: 'This supplier is linked to purchase orders or stock batches and cannot be deleted. You can edit the supplier instead.' });
    return next(error);
  }
});

// Purchase orders
router.get('/', async (req, res, next) => {
  try {
    const result = await query(
      `SELECT po.*, s.name AS supplier_name,
              COALESCE(json_agg(json_build_object(
                'id', poi.id, 'drug_id', poi.drug_id, 'generic_name', d.generic_name,
                'brand_name', d.brand_name, 'batch_number', poi.batch_number,
                'expiry_date', poi.expiry_date, 'quantity', poi.quantity,
                'quantity_unit', poi.quantity_unit,
                'quantity_in_base_units', poi.quantity_in_base_units,
                'unit_cost', poi.unit_cost
              )) FILTER (WHERE poi.id IS NOT NULL), '[]'::json) AS items
         FROM purchase_orders po
         JOIN suppliers s ON s.id = po.supplier_id
         LEFT JOIN purchase_order_items poi ON poi.po_id = po.id
         LEFT JOIN drugs d ON d.id = poi.drug_id
        GROUP BY po.id, s.name
        ORDER BY po.created_at DESC`
    );
    return res.json({ purchase_orders: result.rows });
  } catch (error) { return next(error); }
});

router.post('/', allowRoles('pharmacist', 'technologist'), async (req, res, next) => {
  const client = await pool.connect();
  try {
    const { supplier_id, status = 'draft', items } = req.body || {};
    const po_number = String(req.body?.po_number || `PO-${Date.now()}`).trim();
    if (!supplier_id || !Array.isArray(items) || !items.length) {
      return res.status(400).json({ error: 'supplier_id and a non-empty items array are required' });
    }
    if (!['draft', 'ordered'].includes(status)) return res.status(400).json({ error: 'New purchase orders may be draft or ordered' });

    await client.query('BEGIN');
    const supplierResult = await client.query('SELECT lead_time_days FROM suppliers WHERE id=$1', [supplier_id]);
    if (!supplierResult.rowCount) throw Object.assign(new Error('Selected supplier was not found'), { status: 400 });
    const leadDays = Number(supplierResult.rows[0].lead_time_days || 0);
    const expected = new Date();
    expected.setUTCHours(0,0,0,0);
    expected.setUTCDate(expected.getUTCDate() + leadDays);
    const expectedDate = expected.toISOString().slice(0,10);

    const poResult = await client.query(
      `INSERT INTO purchase_orders (po_number, supplier_id, status, total_amount, expected_delivery_date)
       VALUES ($1,$2,$3,0,$4) RETURNING *`,
      [po_number, supplier_id, status, expectedDate]
    );
    const po = poResult.rows[0];
    let total = 0;
    const savedItems = [];

    for (const item of items) {
      const quantity = Number(item.quantity);
      const unitCost = Number(item.unit_cost);
      if (!item.drug_id || !item.batch_number || !item.expiry_date ||
          !Number.isSafeInteger(quantity) || quantity <= 0 ||
          !Number.isFinite(unitCost) || unitCost < 0) {
        throw Object.assign(new Error('Each item requires a drug, batch number, expiry date, positive whole quantity, and non-negative unit cost'), { status: 400 });
      }
      const unit = item.quantity_unit || 'unit';
      if (!['pack', 'sachet', 'unit'].includes(unit)) throw Object.assign(new Error('quantity_unit must be pack, sachet, or unit'), { status: 400 });

      const inserted = await client.query(
        `INSERT INTO purchase_order_items
          (po_id, drug_id, batch_number, expiry_date, quantity, unit_cost, quantity_unit)
         VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
        [po.id, item.drug_id, item.batch_number, item.expiry_date, quantity, unitCost, unit]
      );
      total += quantity * unitCost;
      savedItems.push(inserted.rows[0]);
    }

    const updated = await client.query(
      `UPDATE purchase_orders SET total_amount=$1 WHERE id=$2 RETURNING *`,
      [Number(total.toFixed(2)), po.id]
    );
    await client.query('COMMIT');
    return res.status(201).json({ purchase_order: updated.rows[0], items: savedItems });
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    if (error.code === '23505') return res.status(409).json({ error: 'Purchase order number already exists' });
    return next(error);
  } finally { client.release(); }
});

router.patch('/:id/receive', allowRoles('pharmacist', 'technologist'), async (req, res, next) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const poResult = await client.query('SELECT * FROM purchase_orders WHERE id=$1 FOR UPDATE', [req.params.id]);
    if (!poResult.rowCount) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Purchase order not found' });
    }
    const po = poResult.rows[0];
    if (po.status === 'received') {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Purchase order has already been received' });
    }

    const itemResult = await client.query(
      `SELECT poi.*, d.units_per_sachet, d.sachets_per_pack
         FROM purchase_order_items poi JOIN drugs d ON d.id=poi.drug_id
        WHERE poi.po_id=$1 ORDER BY poi.id`, [po.id]
    );
    if (!itemResult.rowCount) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Purchase order has no items' });
    }

    const batches = [];
    for (const item of itemResult.rows) {
      if (new Date(item.expiry_date) < new Date(new Date().toISOString().slice(0,10))) {
        throw Object.assign(new Error(`Cannot receive expired batch ${item.batch_number}`), { status: 400 });
      }
      const factor = item.quantity_unit === 'pack'
        ? item.units_per_sachet * item.sachets_per_pack
        : item.quantity_unit === 'sachet' ? item.units_per_sachet : 1;
      const baseUnits = Number(item.quantity_in_base_units || item.quantity * factor);
      const baseUnitCost = Number((Number(item.unit_cost) / factor).toFixed(2));
      const inserted = await client.query(
        `INSERT INTO drug_batches (drug_id, batch_number, expiry_date, quantity_remaining, cost_price, supplier_id)
         VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
        [item.drug_id, item.batch_number, item.expiry_date, baseUnits, baseUnitCost, po.supplier_id]
      );
      batches.push(inserted.rows[0]);
    }
    const updated = await client.query(`UPDATE purchase_orders SET status='received' WHERE id=$1 RETURNING *`, [po.id]);
    await client.query('COMMIT');
    return res.json({ purchase_order: updated.rows[0], received_batches: batches });
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    if (error.code === '23505') return res.status(409).json({ error: 'A batch with this drug and batch number already exists' });
    return next(error);
  } finally { client.release(); }
});

module.exports = router;
