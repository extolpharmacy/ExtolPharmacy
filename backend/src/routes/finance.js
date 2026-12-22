function isValidDateOnly(value) {
  if (typeof value !== 'string') return false;
  const parts = value.split('-');
  if (parts.length !== 3 || parts[0].length !== 4 || parts[1].length !== 2 || parts[2].length !== 2) return false;
  const year = Number(parts[0]), month = Number(parts[1]), day = Number(parts[2]);
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return false;
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

const express = require('express');
const { query } = require('../db');
const { requireAuth, allowRoles } = require('../middleware/auth');

const router = express.Router();
router.use(requireAuth);

const TYPES = ['income', 'expense'];
const TAX_TREATMENTS = ['not_applicable', 'vatable', 'vat_exempt', 'zero_rated', 'withholding'];
const PAYMENT_STATUSES = ['paid', 'unpaid', 'part_paid'];
const EXPENSE_CLASSES = ['operating', 'capital'];

function validate(body) {
  const type = String(body.transaction_type || '');
  const category = String(body.category || '').trim();
  const description = String(body.description || '').trim();
  const gross = Number(body.gross_amount);
  const tax = Number(body.tax_amount || 0);
  const inclusive = !(body.tax_inclusive === false || body.tax_inclusive === 'false');
  const calculatedNet = inclusive ? gross - tax : gross;
  const net = Number(body.net_amount ?? calculatedNet);
  if (!TYPES.includes(type)) return 'Select income or expense.';
  if (!category || !description) return 'Category and description are required.';
  if (!Number.isFinite(gross) || gross <= 0 || !Number.isFinite(tax) || tax < 0 ||
      !Number.isFinite(net) || net < 0 || tax > gross) return 'Enter valid gross, tax and net amounts.';
  if (body.tax_treatment && !TAX_TREATMENTS.includes(body.tax_treatment)) return 'Invalid tax treatment.';
  if (body.payment_status && !PAYMENT_STATUSES.includes(body.payment_status)) return 'Invalid payment status.';
  const status = body.payment_status || 'paid';
  const amountDue = inclusive ? gross : gross + tax;
  const paid = Number(body.amount_paid ?? (status === 'paid' ? amountDue : 0));
  if (!Number.isFinite(paid) || paid < 0) return 'Enter a valid amount paid.';
  if (Math.abs(net - calculatedNet) > 0.01) return 'Net amount does not match the gross amount and tax treatment.';
  if (paid > amountDue) return 'Amount paid cannot exceed the total amount due.';
  if (status === 'paid' && Math.abs(paid - amountDue) > 0.01) return 'For a paid transaction, amount paid must equal the total amount due.';
  if (status === 'unpaid' && paid !== 0) return 'For an unpaid transaction, amount paid must be zero.';
  if (status === 'part_paid' && (paid <= 0 || paid >= amountDue)) return 'For a part-paid transaction, enter an amount greater than zero and less than the total due.';
  if (type === 'expense' && body.expense_class && !EXPENSE_CLASSES.includes(body.expense_class)) return 'Invalid expense classification.';
  return null;
}

function values(body) {
  const gross = Number(body.gross_amount);
  const tax = Number(body.tax_amount || 0);
  const inclusive = !(body.tax_inclusive === false || body.tax_inclusive === 'false');
  const net = inclusive ? gross - tax : gross;
  const due = inclusive ? gross : gross + tax;
  return [
    body.transaction_date || new Date().toISOString().slice(0, 10),
    body.transaction_type, String(body.category).trim(), String(body.description).trim(),
    gross, tax, net,
    body.tax_treatment || 'not_applicable', !(body.tax_inclusive === false || body.tax_inclusive === 'false'),
    body.transaction_type === 'expense' ? (body.expense_class || 'operating') : null,
    Number(body.amount_paid ?? ((body.payment_status || 'paid') === 'paid' ? due : 0)),
    (body.amount_paid ?? ((body.payment_status || 'paid') === 'paid' ? due : 0)) > 0 ? (body.payment_date || body.transaction_date || new Date().toISOString().slice(0,10)) : null,
    body.payment_status || 'paid', body.payment_method || null,
    body.counterparty || null, body.reference_number || null,
    body.receipt_reference || null, body.notes || null
  ];
}

const SELECT = `SELECT t.*, u.full_name AS recorded_by_name, editor.full_name AS updated_by_name
  FROM other_financial_transactions t
  LEFT JOIN users u ON u.id=t.recorded_by
  LEFT JOIN users editor ON editor.id=t.updated_by`;

router.get('/', allowRoles('pharmacist', 'accountant'), async (req, res, next) => {
  try {
    const from = req.query.from || '1900-01-01';
    const to = req.query.to || '2999-12-31';
    if (!isValidDateOnly(from) || !isValidDateOnly(to) || from > to)
      return res.status(400).json({ error: 'A valid date range is required.' });
    const [rows, totals] = await Promise.all([
      query(`${SELECT} WHERE t.transaction_date BETWEEN $1::date AND $2::date ORDER BY t.transaction_date DESC,t.created_at DESC LIMIT 10000`, [from, to]),
      query(`SELECT
        COALESCE(SUM(net_amount) FILTER(WHERE transaction_type='income'),0)::NUMERIC(14,2) AS other_income,
        COALESCE(SUM(net_amount) FILTER(WHERE transaction_type='expense'),0)::NUMERIC(14,2) AS other_expenses,
        COALESCE(SUM(net_amount) FILTER(WHERE transaction_type='expense' AND expense_class='operating'),0)::NUMERIC(14,2) AS operating_expenses,
        COALESCE(SUM(net_amount) FILTER(WHERE transaction_type='expense' AND expense_class='capital'),0)::NUMERIC(14,2) AS capital_expenditure,
        COALESCE(SUM(net_amount) FILTER(WHERE payment_status<>'paid' AND transaction_type='income'),0)::NUMERIC(14,2) AS unpaid_income,
        COALESCE(SUM(net_amount) FILTER(WHERE payment_status<>'paid' AND transaction_type='expense'),0)::NUMERIC(14,2) AS unpaid_expenses,
        COALESCE(SUM(amount_paid) FILTER(WHERE transaction_type='income'),0)::NUMERIC(14,2) AS income_cash_received,
        COALESCE(SUM(amount_paid) FILTER(WHERE transaction_type='expense'),0)::NUMERIC(14,2) AS expense_cash_paid
        FROM other_financial_transactions WHERE transaction_date BETWEEN $1::date AND $2::date`, [from, to])
    ]);
    res.json({ transactions: rows.rows, totals: totals.rows[0], range: { from, to } });
  } catch (error) { next(error); }
});

router.get('/audit', allowRoles('pharmacist', 'accountant'), async (req,res,next)=>{
  try {
    const result = await query(`SELECT a.transaction_id,a.action,a.old_values,a.new_values,a.changed_at,u.full_name AS changed_by_name
      FROM other_financial_transaction_audit a LEFT JOIN users u ON u.id=a.changed_by
      ORDER BY a.changed_at DESC LIMIT 10000`);
    res.json({ audit: result.rows });
  } catch(error) { next(error); }
});

router.get('/:id/history', allowRoles('pharmacist', 'accountant'), async (req,res,next)=>{
  try {
    const result = await query(`SELECT a.id,a.action,a.old_values,a.new_values,a.changed_at,u.full_name AS changed_by_name
      FROM other_financial_transaction_audit a LEFT JOIN users u ON u.id=a.changed_by
      WHERE a.transaction_id=$1 ORDER BY a.changed_at DESC`, [req.params.id]);
    res.json({ history: result.rows });
  } catch(error) { next(error); }
});

router.post('/', allowRoles('pharmacist', 'accountant'), async (req, res, next) => {
  try {
    const error = validate(req.body || {});
    if (error) return res.status(400).json({ error });
    const v = values(req.body);
    const result = await query(`INSERT INTO other_financial_transactions
      (transaction_date,transaction_type,category,description,gross_amount,tax_amount,net_amount,
       tax_treatment,tax_inclusive,expense_class,amount_paid,payment_date,payment_status,payment_method,counterparty,
       reference_number,receipt_reference,notes,recorded_by)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)
      RETURNING *`, [...v, req.user.id]);
    res.status(201).json({ transaction: result.rows[0] });
  } catch (error) { next(error); }
});

router.patch('/:id', allowRoles('pharmacist', 'accountant'), async (req, res, next) => {
  try {
    const error = validate(req.body || {});
    if (error) return res.status(400).json({ error });
    const v = values(req.body);
    const result = await query(`UPDATE other_financial_transactions SET
      transaction_date=$1,transaction_type=$2,category=$3,description=$4,gross_amount=$5,
      tax_amount=$6,net_amount=$7,tax_treatment=$8,tax_inclusive=$9,expense_class=$10,amount_paid=$11,payment_date=$12,
      payment_status=$13,payment_method=$14,counterparty=$15,reference_number=$16,
      receipt_reference=$17,notes=$18,updated_by=$19,updated_at=now()
      WHERE id=$20 RETURNING *`, [...v, req.user.id, req.params.id]);
    if (!result.rowCount) return res.status(404).json({ error: 'Transaction not found.' });
    res.json({ transaction: result.rows[0] });
  } catch (error) { next(error); }
});

module.exports = router;
