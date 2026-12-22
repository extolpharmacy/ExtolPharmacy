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
        WHERE ($3::uuid IS NULL OR s.cashier_id = $3)
        GROUP BY s.id, p.full_name, u.full_name, pay.amount_paid
        ORDER BY s.created_at DESC
        LIMIT $1 OFFSET $2`,
      [limit, offset, req.user.role === 'cashier' ? req.user.id : null]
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


function isExtolSuperAdmin(user) {
  return String(user?.email || '').toLowerCase() === 'extolpharmacy@gmail.com';
}

// A sale can be edited by its original cashier or by the ExtolPharmacy owner.
router.patch('/:id', async (req, res, next) => {
  const client = await pool.connect();
  try {
    const { items, returned_items = [], reason } = req.body || {};
    if (!Array.isArray(items) || !items.length) {
      return res.status(400).json({ error: 'Provide the complete replacement sale items.' });
    }
    if (!String(reason || '').trim()) {
      return res.status(400).json({ error: 'Enter a reason for editing this completed sale.' });
    }
    if (!Array.isArray(returned_items)) {
      return res.status(400).json({ error: 'returned_items must be an array.' });
    }

    await client.query('BEGIN');
    const saleResult = await client.query(
      'SELECT * FROM sales WHERE id = $1 FOR UPDATE',
      [req.params.id]
    );
    if (!saleResult.rowCount) throw Object.assign(new Error('Sale not found.'), { status: 404 });
    const sale = saleResult.rows[0];
    const superAdmin = isExtolSuperAdmin(req.user);
    if (!superAdmin && sale.cashier_id !== req.user.id) {
      throw Object.assign(new Error('Only the staff member who recorded this sale or the ExtolPharmacy Super Administrator can edit it.'), { status: 403 });
    }

    const oldItemsResult = await client.query(
      `SELECT si.*, d.generic_name, d.brand_name, b.batch_number
         FROM sale_items si
         JOIN drugs d ON d.id = si.drug_id
         JOIN drug_batches b ON b.id = si.batch_id
        WHERE si.sale_id = $1
        ORDER BY si.id FOR UPDATE OF si`,
      [sale.id]
    );
    const oldItems = oldItemsResult.rows;
    const oldSnapshot = {
      sale: { id: sale.id, receipt_number: sale.receipt_number, total_amount: sale.total_amount, payment_method: sale.payment_method },
      items: oldItems
    };
    const oldById = new Map(oldItems.map(x => [String(x.id), x]));
    const normalizedReturns = [];
    const seenReturns = new Set();
    for (const entry of returned_items) {
      const original = oldById.get(String(entry.sale_item_id));
      const quantity = Number(entry.quantity_in_base_units);
      const returnReason = String(entry.reason || reason).trim();
      if (!original || seenReturns.has(String(entry.sale_item_id)) ||
          !Number.isSafeInteger(quantity) || quantity <= 0 ||
          quantity > Number(original.quantity_in_base_units) || !returnReason) {
        throw Object.assign(new Error('Each returned item must reference a sale line and have a valid returned quantity and reason.'), { status: 400 });
      }
      seenReturns.add(String(entry.sale_item_id));
      normalizedReturns.push({ original, quantity, reason: returnReason });
    }

    const paidResult = await client.query(
      'SELECT COALESCE(SUM(amount),0) AS amount_paid FROM sale_payments WHERE sale_id = $1',
      [sale.id]
    );
    const amountPaid = Number(paidResult.rows[0].amount_paid);

    // Create the return audit rows while their original sale-line references still exist.
    for (const returned of normalizedReturns) {
      const { original, quantity, reason: returnReason } = returned;
      await client.query(
        `INSERT INTO sale_return_items
          (sale_id, original_sale_item_id, drug_id, batch_id, drug_name, batch_number,
           quantity_in_base_units, unit_price, reason, created_by, created_by_name)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [sale.id, original.id, original.drug_id, original.batch_id,
          original.brand_name || original.generic_name, original.batch_number,
          quantity, original.unit_price, returnReason, req.user.id, req.user.full_name]
      );
    }

    // Deleting old lines invokes the existing trigger, restoring their sold quantities.
    await client.query('DELETE FROM sale_items WHERE sale_id = $1', [sale.id]);

    // Transfer returned units out of sellable stock into quarantine.
    for (const returned of normalizedReturns) {
      const stock = await client.query(
        `UPDATE drug_batches
            SET quantity_remaining = quantity_remaining - $1
          WHERE id = $2 AND quantity_remaining >= $1
          RETURNING id`,
        [returned.quantity, returned.original.batch_id]
      );
      if (!stock.rowCount) throw Object.assign(new Error('Unable to place returned quantity into quarantine because the original batch stock could not be reconciled.'), { status: 409 });
    }

    let newTotal = 0;
    const newSnapshotItems = [];
    for (const item of items) {
      if (!item || !item.drug_id) throw Object.assign(new Error('Every replacement sale line must include a medicine.'), { status: 400 });
      const drugResult = await client.query(
        'SELECT id, generic_name, brand_name, unit_price, units_per_sachet, sachets_per_pack FROM drugs WHERE id = $1 FOR SHARE',
        [item.drug_id]
      );
      if (!drugResult.rowCount) throw Object.assign(new Error('A selected medicine no longer exists.'), { status: 404 });
      const drug = drugResult.rows[0];
      const unit = item.quantity_unit || 'unit';
      const baseUnits = convertQuantity(item.quantity, unit, drug.units_per_sachet, drug.sachets_per_pack);
      const unitPrice = item.unit_price === undefined ? Number(drug.unit_price) : Number(item.unit_price);
      if (!Number.isFinite(unitPrice) || unitPrice < 0) throw Object.assign(new Error('A sale item has an invalid unit price.'), { status: 400 });

      let remaining = baseUnits;
      const batches = await client.query(
        `SELECT id, batch_number, expiry_date, quantity_remaining, cost_price
           FROM drug_batches
          WHERE drug_id = $1 AND expiry_date >= CURRENT_DATE AND quantity_remaining > 0
          ORDER BY expiry_date ASC, created_at ASC FOR UPDATE`,
        [drug.id]
      );
      for (const batch of batches.rows) {
        if (remaining <= 0) break;
        const allocated = Math.min(remaining, Number(batch.quantity_remaining));
        const subtotal = Number((allocated * unitPrice).toFixed(2));
        const inserted = await client.query(
          `INSERT INTO sale_items
            (sale_id, drug_id, batch_id, quantity, quantity_unit, quantity_in_base_units, unit_price, subtotal, cost_price_at_sale)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
          [sale.id, drug.id, batch.id, allocated, 'unit', allocated, unitPrice, subtotal, Number(batch.cost_price)]
        );
        newTotal += subtotal;
        remaining -= allocated;
        newSnapshotItems.push({ ...inserted.rows[0], drug_name: drug.brand_name || drug.generic_name, batch_number: batch.batch_number });
      }
      if (remaining > 0) throw Object.assign(new Error('Insufficient non-expired stock for ' + (drug.brand_name || drug.generic_name) + '; short by ' + remaining + ' base units.'), { status: 409 });
    }

    newTotal = Number(newTotal.toFixed(2));
    if (amountPaid > newTotal + 0.001) {
      throw Object.assign(new Error('The revised sale total is below the amount already collected. Record or reconcile the customer refund before reducing the sale total.'), { status: 409 });
    }
    const updated = await client.query(
      `UPDATE sales
          SET total_amount = $1, last_edited_at = now(), last_edited_by = $2
        WHERE id = $3 RETURNING *`,
      [newTotal, req.user.id, sale.id]
    );
    const newSnapshot = { sale: updated.rows[0], items: newSnapshotItems, returned_items: normalizedReturns.map(x => ({ sale_item_id: x.original.id, quantity_in_base_units: x.quantity, reason: x.reason })) };
    await client.query(
      `INSERT INTO sale_edit_audit (sale_id, edited_by, editor_name, reason, before_snapshot, after_snapshot)
       VALUES ($1,$2,$3,$4,$5::jsonb,$6::jsonb)`,
      [sale.id, req.user.id, req.user.full_name, String(reason).trim(), JSON.stringify(oldSnapshot), JSON.stringify(newSnapshot)]
    );
    await client.query('COMMIT');
    return res.json({
      success: true,
      sale: updated.rows[0],
      amount_paid: amountPaid,
      balance_due: Number((newTotal - amountPaid).toFixed(2)),
      returned_items_quarantined: normalizedReturns.length,
      message: 'Sale updated. Returned medicines are quarantined and are not available for resale until inspected.'
    });
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    return next(error);
  } finally {
    client.release();
  }
});


router.post('/:id/refunds', async (req, res, next) => {
 const client=await pool.connect();
 try {
  const {returned_items,reason,payment_method}=req.body||{};
  if(!Array.isArray(returned_items)||!returned_items.length) return res.status(400).json({error:'Select at least one returned medicine and quantity.'});
  if(!String(reason||'').trim()) return res.status(400).json({error:'A return reason is required.'});
  if(!String(payment_method||'').trim()) return res.status(400).json({error:'Choose the refund payment method.'});
  await client.query('BEGIN');
  const sr=await client.query('SELECT * FROM sales WHERE id=$1 FOR UPDATE',[req.params.id]);
  if(!sr.rowCount) throw Object.assign(new Error('Sale not found.'),{status:404});
  const sale=sr.rows[0], owner=String(req.user?.email||'').toLowerCase()==='extolpharmacy@gmail.com';
  if(!owner&&sale.cashier_id!==req.user.id) throw Object.assign(new Error('Only the original cashier or ExtolPharmacy Super Administrator can process this return.'),{status:403});
  const paid=await client.query('SELECT COALESCE(SUM(amount),0) AS amount FROM sale_payments WHERE sale_id=$1',[sale.id]);
  const refunded=await client.query('SELECT COALESCE(SUM(amount),0) AS amount FROM sale_refunds WHERE sale_id=$1',[sale.id]);
  const refundable=Number((Number(paid.rows[0].amount)-Number(refunded.rows[0].amount)).toFixed(2));
  const returned=[],seen=new Set(); let total=0;
  for(const entry of returned_items){
   const ir=await client.query('SELECT si.*,d.generic_name,d.brand_name,b.batch_number FROM sale_items si JOIN drugs d ON d.id=si.drug_id JOIN drug_batches b ON b.id=si.batch_id WHERE si.id=$1 AND si.sale_id=$2 FOR UPDATE OF si',[entry.sale_item_id,sale.id]);
   if(!ir.rowCount||seen.has(String(entry.sale_item_id))) throw Object.assign(new Error('A selected sale item is invalid or duplicated.'),{status:400});
   seen.add(String(entry.sale_item_id)); const item=ir.rows[0],qty=Number(entry.quantity_in_base_units);
   if(!Number.isSafeInteger(qty)||qty<=0) throw Object.assign(new Error('Returned quantities must be positive whole base units.'),{status:400});
   const prior=await client.query('SELECT COALESCE(SUM(quantity_in_base_units),0)::INT AS qty FROM sale_return_items WHERE original_sale_item_id=$1',[item.id]);
   if(qty+Number(prior.rows[0].qty)>Number(item.quantity_in_base_units)) throw Object.assign(new Error('Returned quantity exceeds the quantity originally sold, after previous returns.'),{status:409});
   total+=qty*Number(item.unit_price); returned.push({item,qty});
  }
  total=Number(total.toFixed(2));
  if(total>refundable+0.001) throw Object.assign(new Error('Refund exceeds the amount actually collected and not previously refunded (₦'+refundable.toFixed(2)+').'),{status:409});
  if(total<=0) throw Object.assign(new Error('Refund amount must be greater than zero.'),{status:400});
  for(const x of returned){
   await client.query('INSERT INTO sale_return_items (sale_id,original_sale_item_id,drug_id,batch_id,drug_name,batch_number,quantity_in_base_units,unit_price,reason,created_by,created_by_name) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)',
    [sale.id,x.item.id,x.item.drug_id,x.item.batch_id,x.item.brand_name||x.item.generic_name,x.item.batch_number,x.qty,x.item.unit_price,String(reason).trim(),req.user.id,req.user.full_name]);
  }
  const refund=await client.query('INSERT INTO sale_refunds (sale_id,amount,payment_method,reason,processed_by,processed_by_name) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *',[sale.id,total,String(payment_method).trim(),String(reason).trim(),req.user.id,req.user.full_name]);
  await client.query('COMMIT');
  return res.status(201).json({success:true,refund:refund.rows[0],refund_amount:total,returned_items_quarantined:returned.length,message:'Refund recorded. Returned medicines are quarantined pending inspection.'});
 } catch(error){await client.query('ROLLBACK').catch(()=>{});return next(error)}
 finally{client.release()}
});

router.get('/returns/quarantine', allowRoles('pharmacist', 'accountant'), async (req, res, next) => {
  try {
    const result = await query(
      `SELECT r.*, s.receipt_number
         FROM sale_return_items r
         JOIN sales s ON s.id = r.sale_id
        ORDER BY CASE r.inspection_status WHEN 'pending' THEN 0 ELSE 1 END, r.created_at DESC
        LIMIT 300`
    );
    return res.json({ returns: result.rows });
  } catch (error) { return next(error); }
});

router.patch('/returns/:id/inspect', allowRoles('pharmacist'), async (req, res, next) => {
  const client = await pool.connect();
  try {
    const { inspection_status, inspection_note = '' } = req.body || {};
    if (!['approved', 'damaged', 'expired', 'disposed'].includes(inspection_status)) {
      return res.status(400).json({ error: 'Choose approved, damaged, expired, or disposed.' });
    }
    await client.query('BEGIN');
    const current = await client.query('SELECT * FROM sale_return_items WHERE id = $1 FOR UPDATE', [req.params.id]);
    if (!current.rowCount) throw Object.assign(new Error('Quarantined return not found.'), { status: 404 });
    const item = current.rows[0];
    if (item.inspection_status !== 'pending') throw Object.assign(new Error('This returned item has already been inspected.'), { status: 409 });
    if (inspection_status === 'approved') {
      if (!item.batch_id) throw Object.assign(new Error('Original batch is unavailable; create a separately traceable batch after physical inspection.'), { status: 409 });
      const batch = await client.query(
        `UPDATE drug_batches SET quantity_remaining = quantity_remaining + $1
          WHERE id = $2 AND expiry_date >= CURRENT_DATE RETURNING id`,
        [item.quantity_in_base_units, item.batch_id]
      );
      if (!batch.rowCount) throw Object.assign(new Error('The original batch has expired or no longer exists. It cannot be returned to sellable stock.'), { status: 409 });
    }
    const updated = await client.query(
      `UPDATE sale_return_items
          SET inspection_status = $1, inspected_by = $2, inspected_by_name = $3,
              inspection_note = $4, inspected_at = now()
        WHERE id = $5 RETURNING *`,
      [inspection_status, req.user.id, req.user.full_name, String(inspection_note).trim(), req.params.id]
    );
    await client.query('COMMIT');
    return res.json({ success: true, return_item: updated.rows[0], message: inspection_status === 'approved' ? 'Inspection passed; quantity returned to its original unexpired batch.' : 'Inspection outcome recorded; item remains excluded from sellable stock.' });
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    return next(error);
  } finally { client.release(); }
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
