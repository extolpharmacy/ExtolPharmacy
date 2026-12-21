const express = require('express');

function isValidDateOnly(value) {
  if (typeof value !== 'string') return false;
  const parts = value.split('-');
  if (parts.length !== 3 || parts[0].length !== 4 || parts[1].length !== 2 || parts[2].length !== 2) return false;
  const year = Number(parts[0]), month = Number(parts[1]), day = Number(parts[2]);
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return false;
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}


const { pool, query } = require('../db');
const { requireAuth, allowRoles } = require('../middleware/auth');
const router = express.Router();
router.use(requireAuth);

router.get('/suppliers',allowRoles('pharmacist','technologist','accountant'), async (req,res,next)=>{try{
 const r=await query(`SELECT id,name,contact_person,phone,email,address,lead_time_days,created_at FROM suppliers ORDER BY name ASC`);
 res.json({suppliers:r.rows});
}catch(e){next(e)}});
router.post('/suppliers',allowRoles('pharmacist','technologist'),async(req,res,next)=>{try{
 const {name,contact_person=null,phone=null,email=null,address=null,lead_time_days=0}=req.body||{},lead=Number(lead_time_days);
 if(!String(name||'').trim())return res.status(400).json({error:'Supplier name is required'});
 if(!Number.isSafeInteger(lead)||lead<0)return res.status(400).json({error:'Lead time must be a whole number of calendar days'});
 const r=await query(`INSERT INTO suppliers(name,contact_person,phone,email,address,lead_time_days) VALUES($1,$2,$3,$4,$5,$6) RETURNING *`,[String(name).trim(),contact_person,phone,email,address,lead]);
 res.status(201).json({supplier:r.rows[0]});
}catch(e){if(e.code==='23505')return res.status(409).json({error:'A supplier with these details already exists'});next(e)}});
router.patch('/suppliers/:id',allowRoles('pharmacist','technologist'),async(req,res,next)=>{try{
 const {name,contact_person=null,phone=null,email=null,address=null,lead_time_days=0}=req.body||{},lead=Number(lead_time_days);
 if(!String(name||'').trim())return res.status(400).json({error:'Supplier name is required'});
 if(!Number.isSafeInteger(lead)||lead<0)return res.status(400).json({error:'Lead time must be a whole number of calendar days'});
 const r=await query(`UPDATE suppliers SET name=$1,contact_person=$2,phone=$3,email=$4,address=$5,lead_time_days=$6 WHERE id=$7 RETURNING *`,[String(name).trim(),contact_person,phone,email,address,lead,req.params.id]);
 if(!r.rowCount)return res.status(404).json({error:'Supplier not found'});res.json({supplier:r.rows[0]});
}catch(e){next(e)}});
router.delete('/suppliers/:id',allowRoles('pharmacist'),async(req,res,next)=>{try{
 const r=await query('DELETE FROM suppliers WHERE id=$1 RETURNING id',[req.params.id]);if(!r.rowCount)return res.status(404).json({error:'Supplier not found'});res.json({success:true});
}catch(e){if(e.code==='23503')return res.status(409).json({error:'This supplier is linked to purchase orders or stock batches and cannot be deleted. You can edit the supplier instead.'});next(e)}});

// Cost is stored and entered per individual base unit throughout procurement.
router.get('/',allowRoles('pharmacist','technologist','accountant'),async(req,res,next)=>{try{
 const r=await query(`SELECT po.*,s.name AS supplier_name,
 COALESCE((SELECT SUM(pp.amount) FROM purchase_order_payments pp WHERE pp.po_id=po.id),0)::NUMERIC(14,2) AS amount_paid,
 COALESCE((SELECT json_agg(json_build_object('amount',pp.amount,'payment_date',pp.payment_date,'payment_method',pp.payment_method,'reference_number',pp.reference_number,'notes',pp.notes) ORDER BY pp.payment_date DESC,pp.created_at DESC) FROM purchase_order_payments pp WHERE pp.po_id=po.id),'[]'::json) AS payments,
 COALESCE(json_agg(json_build_object(
 'id',poi.id,'drug_id',poi.drug_id,'generic_name',d.generic_name,'brand_name',d.brand_name,
 'batch_number',poi.batch_number,'expiry_date',poi.expiry_date,'quantity',poi.quantity,
 'quantity_unit',poi.quantity_unit,
 'quantity_in_base_units',poi.quantity*(CASE WHEN poi.quantity_unit='pack' THEN d.units_per_sachet*d.sachets_per_pack WHEN poi.quantity_unit='sachet' THEN d.units_per_sachet ELSE 1 END),
 'unit_cost',poi.unit_cost,
 'line_total',poi.quantity_in_base_units*poi.unit_cost
 )) FILTER(WHERE poi.id IS NOT NULL),'[]'::json) AS items
 FROM purchase_orders po JOIN suppliers s ON s.id=po.supplier_id
 LEFT JOIN purchase_order_items poi ON poi.po_id=po.id LEFT JOIN drugs d ON d.id=poi.drug_id
 GROUP BY po.id,s.name ORDER BY po.created_at DESC`);
 res.json({purchase_orders:r.rows});
}catch(e){next(e)}});

router.post('/',allowRoles('pharmacist','technologist'),async(req,res,next)=>{
 const client=await pool.connect();
 try{
  const {supplier_id,status='draft',items}=req.body||{},po_number=String(req.body?.po_number||`PO-${Date.now()}`).trim();
  if(!supplier_id||!Array.isArray(items)||!items.length)return res.status(400).json({error:'supplier_id and a non-empty items array are required'});
  if(!['draft','ordered'].includes(status))return res.status(400).json({error:'New purchase orders may be draft or ordered'});
  await client.query('BEGIN');
  const sr=await client.query('SELECT lead_time_days FROM suppliers WHERE id=$1',[supplier_id]);
  if(!sr.rowCount)throw Object.assign(new Error('Selected supplier was not found'),{status:400});
  const expected=new Date();expected.setUTCHours(0,0,0,0);expected.setUTCDate(expected.getUTCDate()+Number(sr.rows[0].lead_time_days||0));
  const pr=await client.query(`INSERT INTO purchase_orders(po_number,supplier_id,status,total_amount,expected_delivery_date) VALUES($1,$2,$3,0,$4) RETURNING *`,[po_number,supplier_id,status,expected.toISOString().slice(0,10)]);
  const po=pr.rows[0];let total=0;const saved=[];
  for(const item of items){
   const qty=Number(item.quantity),cost=Number(item.unit_cost),unit=item.quantity_unit||'unit';
   if(!item.drug_id||!item.batch_number||!item.expiry_date||!Number.isSafeInteger(qty)||qty<=0||!Number.isFinite(cost)||cost<0)throw Object.assign(new Error('Each item requires a drug, batch number, expiry date, positive whole quantity, and non-negative cost per base unit'),{status:400});
   if(!['pack','sachet','unit'].includes(unit))throw Object.assign(new Error('quantity_unit must be pack, sachet, or unit'),{status:400});
   const dr=await client.query('SELECT units_per_sachet,sachets_per_pack FROM drugs WHERE id=$1',[item.drug_id]);
   if(!dr.rowCount)throw Object.assign(new Error('A selected medicine was not found'),{status:400});
   const ups=Number(dr.rows[0].units_per_sachet||1),spp=Number(dr.rows[0].sachets_per_pack||1);
   const factor=unit==='pack'?ups*spp:unit==='sachet'?ups:1,baseQty=qty*factor;
   if(!Number.isSafeInteger(baseQty)||baseQty<=0||baseQty>2147483647)throw Object.assign(new Error('Converted purchase quantity exceeds supported stock range'),{status:400});
   const ir=await client.query(`INSERT INTO purchase_order_items(po_id,drug_id,batch_number,expiry_date,quantity,unit_cost,quantity_unit) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING *`,[po.id,item.drug_id,item.batch_number,item.expiry_date,qty,cost,unit]);
   total+=baseQty*cost;saved.push(ir.rows[0]);
  }
  const updated=await client.query('UPDATE purchase_orders SET total_amount=$1 WHERE id=$2 RETURNING *',[Number(total.toFixed(2)),po.id]);
  await client.query('COMMIT');res.status(201).json({purchase_order:updated.rows[0],items:saved});
 }catch(e){await client.query('ROLLBACK').catch(()=>{});if(e.code==='23505')return res.status(409).json({error:'Purchase order number already exists'});next(e)}
 finally{client.release()}
});


router.get('/:id/payments', allowRoles('pharmacist','technologist','accountant'), async (req,res,next)=>{try{
 const r=await query(`SELECT pp.*,u.full_name AS recorded_by_name FROM purchase_order_payments pp LEFT JOIN users u ON u.id=pp.recorded_by WHERE pp.po_id=$1 ORDER BY pp.payment_date DESC,pp.created_at DESC`,[req.params.id]);
 res.json({payments:r.rows});
}catch(e){next(e)}});
router.post('/:id/payments',allowRoles('pharmacist','technologist','accountant'),async(req,res,next)=>{
 const client=await pool.connect();
 try{
  const amount=Number(req.body?.amount),method=String(req.body?.payment_method||'').trim(),date=req.body?.payment_date||new Date().toISOString().slice(0,10);
  if(!Number.isFinite(amount)||amount<=0||!method)return res.status(400).json({error:'A positive payment amount and payment method are required.'});
  if(!isValidDateOnly(date))return res.status(400).json({error:'Enter a valid payment date.'});
  await client.query('BEGIN');
  const po=await client.query('SELECT id,total_amount FROM purchase_orders WHERE id=$1 FOR UPDATE',[req.params.id]);
  if(!po.rowCount){await client.query('ROLLBACK');return res.status(404).json({error:'Purchase order not found.'})}
  const paid=await client.query('SELECT COALESCE(SUM(amount),0)::NUMERIC(14,2) AS paid FROM purchase_order_payments WHERE po_id=$1',[req.params.id]);
  const outstanding=Number(po.rows[0].total_amount)-Number(paid.rows[0].paid);
  if(amount>outstanding+0.005){await client.query('ROLLBACK');return res.status(400).json({error:`Payment exceeds the outstanding purchase-order balance of ₦${outstanding.toFixed(2)}.`})}
  const saved=await client.query(`INSERT INTO purchase_order_payments(po_id,amount,payment_date,payment_method,reference_number,notes,recorded_by)
   VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING *`,[req.params.id,amount,date,method,req.body?.reference_number||null,req.body?.notes||null,req.user.id]);
  await client.query('COMMIT');res.status(201).json({payment:saved.rows[0],amount_paid:Number(paid.rows[0].paid)+amount,balance_due:Math.max(0,outstanding-amount)});
 }catch(e){await client.query('ROLLBACK').catch(()=>{});next(e)}
 finally{client.release()}
});

router.patch('/:id/receive',allowRoles('pharmacist','technologist'),async(req,res,next)=>{
 const client=await pool.connect();
 try{
  await client.query('BEGIN');
  const pr=await client.query('SELECT * FROM purchase_orders WHERE id=$1 FOR UPDATE',[req.params.id]);
  if(!pr.rowCount){await client.query('ROLLBACK');return res.status(404).json({error:'Purchase order not found'})}
  const po=pr.rows[0];if(po.status==='received'){await client.query('ROLLBACK');return res.status(409).json({error:'Purchase order has already been received'})}
  const ir=await client.query(`SELECT poi.*,d.units_per_sachet,d.sachets_per_pack FROM purchase_order_items poi JOIN drugs d ON d.id=poi.drug_id WHERE poi.po_id=$1 ORDER BY poi.id`,[po.id]);
  if(!ir.rowCount){await client.query('ROLLBACK');return res.status(400).json({error:'Purchase order has no items'})}
  const batches=[];
  for(const item of ir.rows){
   if(new Date(item.expiry_date)<new Date(new Date().toISOString().slice(0,10)))throw Object.assign(new Error(`Cannot receive expired batch ${item.batch_number}`),{status:400});
   const factor=item.quantity_unit==='pack'?Number(item.units_per_sachet)*Number(item.sachets_per_pack):item.quantity_unit==='sachet'?Number(item.units_per_sachet):1;
   const baseUnits=Number(item.quantity_in_base_units||Number(item.quantity)*factor);
   // unit_cost is already the price of one base unit; do not divide it again.
   const baseUnitCost=Number(Number(item.unit_cost).toFixed(2));
   const br=await client.query(`INSERT INTO drug_batches(drug_id,batch_number,expiry_date,quantity_remaining,cost_price,supplier_id) VALUES($1,$2,$3,$4,$5,$6) RETURNING *`,[item.drug_id,item.batch_number,item.expiry_date,baseUnits,baseUnitCost,po.supplier_id]);
   batches.push(br.rows[0]);
  }
  const updated=await client.query(`UPDATE purchase_orders SET status='received' WHERE id=$1 RETURNING *`,[po.id]);
  await client.query('COMMIT');res.json({purchase_order:updated.rows[0],received_batches:batches});
 }catch(e){await client.query('ROLLBACK').catch(()=>{});if(e.code==='23505')return res.status(409).json({error:'A batch with this drug and batch number already exists'});next(e)}
 finally{client.release()}
});
module.exports=router;
