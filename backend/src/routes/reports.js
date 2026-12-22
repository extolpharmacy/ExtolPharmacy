const express = require('express');
const { query } = require('../db');
const { requireAuth, allowRoles } = require('../middleware/auth');

const router = express.Router();
router.use(requireAuth);

router.get('/summary', allowRoles('pharmacist', 'accountant'), async (req, res, next) => {
  try {
    const [
      salesToday, salesMonth, salesWeek, stock, alerts,
      hourly, daily, topDrugs, procurementMonth, otherFinancialMonth, procurementPaymentsMonth, grossProfitMonth
    ] = await Promise.all([
      query(
        `SELECT COUNT(*)::INT AS transactions,
                GREATEST(COALESCE(SUM(total_amount),0) - (SELECT COALESCE(SUM(amount),0) FROM sale_refunds WHERE created_at >= CURRENT_DATE),0)::NUMERIC(12,2) AS revenue
           FROM sales WHERE created_at >= CURRENT_DATE`
      ),
      query(
        `SELECT COUNT(*)::INT AS transactions,
                GREATEST(COALESCE(SUM(total_amount),0) - (SELECT COALESCE(SUM(amount),0) FROM sale_refunds WHERE created_at >= date_trunc('month', CURRENT_DATE)),0)::NUMERIC(12,2) AS revenue
           FROM sales
          WHERE created_at >= date_trunc('month', CURRENT_DATE)`
      ),
      query(
        `SELECT COUNT(*)::INT AS transactions,
                GREATEST(COALESCE(SUM(total_amount),0) - (SELECT COALESCE(SUM(amount),0) FROM sale_refunds WHERE created_at >= date_trunc('week', CURRENT_DATE)),0)::NUMERIC(12,2) AS revenue
           FROM sales
          WHERE created_at >= date_trunc('week', CURRENT_DATE)`
      ),
      query(
        `SELECT COUNT(*)::INT AS drug_count,
                COALESCE(SUM(stock.total_base_units),0)::BIGINT AS total_base_units
           FROM (
             SELECT d.id, COALESCE(SUM(b.quantity_remaining)
               FILTER (WHERE b.expiry_date >= CURRENT_DATE),0)::BIGINT AS total_base_units
               FROM drugs d LEFT JOIN drug_batches b ON b.drug_id = d.id
              GROUP BY d.id
           ) stock`
      ),
      query(
        `SELECT
          COUNT(*) FILTER (WHERE stock.available <= d.reorder_threshold)::INT AS low_stock_drugs,
          COUNT(*) FILTER (WHERE stock.expiring_soon > 0)::INT AS drugs_with_expiring_batches,
          COALESCE(SUM(stock.expired_units),0)::BIGINT AS expired_base_units
         FROM drugs d
         CROSS JOIN LATERAL (
           SELECT
             COALESCE(SUM(quantity_remaining) FILTER (WHERE expiry_date >= CURRENT_DATE),0)::BIGINT AS available,
             COALESCE(SUM(quantity_remaining) FILTER (
               WHERE expiry_date >= CURRENT_DATE
                 AND expiry_date <= CURRENT_DATE + COALESCE(
                   (SELECT expiry_alert_days FROM pharmacy_settings WHERE id = 1), 90
                 )
             ),0)::BIGINT AS expiring_soon,
             COALESCE(SUM(quantity_remaining) FILTER (WHERE expiry_date < CURRENT_DATE),0)::BIGINT AS expired_units
           FROM drug_batches WHERE drug_id = d.id
         ) stock`
      ),
      query(
        `SELECT EXTRACT(HOUR FROM created_at)::INT AS hour,
                COUNT(*)::INT AS transactions,
                COALESCE(SUM(total_amount),0)::NUMERIC(12,2) AS revenue
           FROM sales
          WHERE created_at >= CURRENT_DATE - INTERVAL '30 days'
          GROUP BY EXTRACT(HOUR FROM created_at)
          ORDER BY hour`
      ),
      query(
        `SELECT created_at::date AS date, COUNT(*)::INT AS transactions,
                COALESCE(SUM(total_amount),0)::NUMERIC(12,2) AS revenue
           FROM sales
          WHERE created_at >= CURRENT_DATE - INTERVAL '6 days'
          GROUP BY created_at::date
          ORDER BY date`
      ),
      query(
        `SELECT d.id AS drug_id, d.generic_name, d.brand_name,
                SUM(si.quantity_in_base_units)::BIGINT AS units_sold,
                SUM(si.subtotal)::NUMERIC(12,2) AS revenue
           FROM sale_items si
           JOIN drugs d ON d.id = si.drug_id
           JOIN sales s ON s.id = si.sale_id
          WHERE s.created_at >= date_trunc('month', CURRENT_DATE)
          GROUP BY d.id
          ORDER BY units_sold DESC
          LIMIT 10`
      ),
      query(
        `SELECT COUNT(*)::INT AS purchase_orders,
                COALESCE(SUM(total_amount),0)::NUMERIC(12,2) AS spend
           FROM purchase_orders
          WHERE created_at >= date_trunc('month', CURRENT_DATE)
            AND status = 'received'`
      ),
      query(`SELECT COALESCE(SUM(net_amount) FILTER(WHERE transaction_type='income'),0)::NUMERIC(14,2) AS other_income, COALESCE(SUM(net_amount) FILTER(WHERE transaction_type='expense'),0)::NUMERIC(14,2) AS other_expenses, COALESCE(SUM(tax_amount) FILTER(WHERE transaction_type='income'),0)::NUMERIC(14,2) AS other_income_tax_recorded, COALESCE(SUM(tax_amount) FILTER(WHERE transaction_type='expense'),0)::NUMERIC(14,2) AS other_expense_tax_recorded, COALESCE(SUM(net_amount) FILTER(WHERE transaction_type='expense' AND expense_class='operating'),0)::NUMERIC(14,2) AS operating_expenses FROM other_financial_transactions WHERE transaction_date >= date_trunc('month', CURRENT_DATE)`),
      query(`SELECT COALESCE(SUM(amount),0)::NUMERIC(14,2) AS cash_paid FROM purchase_order_payments WHERE payment_date >= date_trunc('month', CURRENT_DATE)`),
      query(`SELECT COUNT(*)::INT AS lines,COUNT(cost_price_at_sale)::INT AS costed_lines,COALESCE(SUM(subtotal-cost_price_at_sale*quantity_in_base_units),0)::NUMERIC(14,2) AS known_gross_profit FROM sale_items si JOIN sales s ON s.id=si.sale_id WHERE s.created_at >= date_trunc('month', CURRENT_DATE)`)

    ]);

    return res.json({
      summary: {
        today: salesToday.rows[0],
        this_week: salesWeek.rows[0],
        this_month: salesMonth.rows[0],
        inventory: stock.rows[0],
        alerts: alerts.rows[0],
        procurement_this_month: procurementMonth.rows[0],
        other_financials_this_month: otherFinancialMonth.rows[0],
        supplier_payments_this_month: procurementPaymentsMonth.rows[0],
        known_gross_profit_this_month: grossProfitMonth.rows[0]
      },
      analytics: {
        sales_by_hour_last_30_days: hourly.rows,
        daily_sales_last_7_days: daily.rows,
        top_drugs_this_month: topDrugs.rows
      }
    });
  } catch (error) {
    return next(error);
  }
});

router.get('/advanced', allowRoles('pharmacist', 'accountant'), async (req, res, next) => {
  try {
    const from = req.query.from || new Date(new Date().getFullYear(), new Date().getMonth(), 1).toISOString().slice(0,10);
    const to = req.query.to || new Date().toISOString().slice(0,10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || from > to)
      return res.status(400).json({ error: 'A valid date range is required' });
    const cashierId = req.query.cashier_id || null;
    const paymentMethod = req.query.payment_method || null;
    if (cashierId && !/^[0-9a-f-]{36}$/i.test(cashierId))
      return res.status(400).json({ error: 'Select a valid cashier.' });
    const p=[from,to,cashierId,paymentMethod], dateParams=[from,to];
    const salesFilter = " AND ($3::uuid IS NULL OR s.cashier_id=$3) AND ($4::text IS NULL OR s.payment_method=$4)";
    const [daily,spendDaily,summary,cashiers,payments,top,profit,suppliers,orders,procurementSummary,valuation,low,expiry,balances,otherFinancials,salesCashReceived,filterCashiers,filterMethods,supplierPayments]=await Promise.all([
      query(`SELECT created_at::date AS date,COALESCE(SUM(total_amount),0)::NUMERIC(14,2) AS revenue FROM sales s WHERE s.created_at >= $1::date AND s.created_at < $2::date+INTERVAL '1 day' ${salesFilter} GROUP BY 1 ORDER BY 1`,p),
      query(`SELECT payment_date AS date,COALESCE(SUM(amount),0)::NUMERIC(14,2) AS spend FROM purchase_order_payments WHERE payment_date >= $1::date AND payment_date <= $2::date GROUP BY 1 ORDER BY 1`,dateParams),
      query(`SELECT COUNT(*)::INT AS transactions,COALESCE(SUM(s.total_amount),0)::NUMERIC(14,2) AS revenue,COALESCE((SELECT SUM(si.quantity_in_base_units) FROM sale_items si JOIN sales sx ON sx.id=si.sale_id WHERE sx.created_at >= $1::date AND sx.created_at < $2::date+INTERVAL '1 day' AND ($3::uuid IS NULL OR sx.cashier_id=$3) AND ($4::text IS NULL OR sx.payment_method=$4)),0)::BIGINT AS units_sold FROM sales s WHERE s.created_at >= $1::date AND s.created_at < $2::date+INTERVAL '1 day' ${salesFilter}`,p),
      query(`SELECT u.full_name AS cashier,COUNT(*)::INT AS transactions,COALESCE(SUM(s.total_amount),0)::NUMERIC(14,2) AS revenue FROM sales s JOIN users u ON u.id=s.cashier_id WHERE s.created_at >= $1::date AND s.created_at < $2::date+INTERVAL '1 day' ${salesFilter} GROUP BY u.id ORDER BY revenue DESC`,p),
      query(`SELECT payment_method,COUNT(*)::INT AS transactions,COALESCE(SUM(total_amount),0)::NUMERIC(14,2) AS revenue FROM sales s WHERE s.created_at >= $1::date AND s.created_at < $2::date+INTERVAL '1 day' ${salesFilter} GROUP BY payment_method ORDER BY revenue DESC`,p),
      query(`SELECT COALESCE(d.brand_name,d.generic_name) AS drug,d.sku,SUM(si.quantity_in_base_units)::BIGINT AS units_sold,SUM(si.subtotal)::NUMERIC(14,2) AS sales_value FROM sale_items si JOIN sales s ON s.id=si.sale_id JOIN drugs d ON d.id=si.drug_id WHERE s.created_at >= $1::date AND s.created_at < $2::date+INTERVAL '1 day' ${salesFilter} GROUP BY d.id ORDER BY units_sold DESC LIMIT 20`,p),
      query(`SELECT COUNT(*)::INT AS lines,COUNT(cost_price_at_sale)::INT AS costed_lines,COALESCE(SUM(subtotal) FILTER(WHERE cost_price_at_sale IS NOT NULL),0)::NUMERIC(14,2) AS sales_value,COALESCE(SUM(cost_price_at_sale*quantity_in_base_units),0)::NUMERIC(14,2) AS known_cost,COALESCE(SUM(subtotal-cost_price_at_sale*quantity_in_base_units),0)::NUMERIC(14,2) AS known_gross_profit FROM sale_items si JOIN sales s ON s.id=si.sale_id WHERE s.created_at >= $1::date AND s.created_at < $2::date+INTERVAL '1 day' ${salesFilter}`,p),
      query(`SELECT sp.name AS supplier,COUNT(po.id)::INT AS purchase_orders,COALESCE(SUM(po.total_amount),0)::NUMERIC(14,2) AS spend FROM suppliers sp LEFT JOIN purchase_orders po ON po.supplier_id=sp.id AND po.status='received' AND po.created_at >= $1::date AND po.created_at < $2::date+INTERVAL '1 day' GROUP BY sp.id ORDER BY spend DESC`,dateParams),
      query(`SELECT po.po_number,sp.name AS supplier,po.status,po.total_amount,po.created_at FROM purchase_orders po JOIN suppliers sp ON sp.id=po.supplier_id WHERE po.created_at >= $1::date AND po.created_at < $2::date+INTERVAL '1 day' ORDER BY po.created_at DESC LIMIT 100`,dateParams),
      query(`SELECT COUNT(*) FILTER(WHERE po.status='received')::INT AS received_orders,COALESCE(SUM(po.total_amount) FILTER(WHERE po.status='received'),0)::NUMERIC(14,2) AS spend,COALESCE((SELECT SUM(pp.amount) FROM purchase_order_payments pp WHERE pp.payment_date BETWEEN $1::date AND $2::date),0)::NUMERIC(14,2) AS cash_paid FROM purchase_orders po WHERE po.created_at >= $1::date AND po.created_at < $2::date+INTERVAL '1 day'`,dateParams),
      query(`SELECT COALESCE(SUM(b.quantity_remaining*b.cost_price),0)::NUMERIC(14,2) AS cost_value,COALESCE(SUM(b.quantity_remaining*d.unit_price),0)::NUMERIC(14,2) AS retail_value,COALESCE(SUM(b.quantity_remaining),0)::BIGINT AS units FROM drug_batches b JOIN drugs d ON d.id=b.drug_id WHERE b.expiry_date >= CURRENT_DATE AND b.quantity_remaining>0`),
      query(`SELECT d.sku,COALESCE(d.brand_name,d.generic_name) AS drug,d.reorder_threshold,COALESCE(SUM(b.quantity_remaining) FILTER(WHERE b.expiry_date>=CURRENT_DATE),0)::BIGINT AS available FROM drugs d LEFT JOIN drug_batches b ON b.drug_id=d.id GROUP BY d.id HAVING COALESCE(SUM(b.quantity_remaining) FILTER(WHERE b.expiry_date>=CURRENT_DATE),0)<=d.reorder_threshold ORDER BY available`),
      query(`SELECT d.sku,COALESCE(d.brand_name,d.generic_name) AS drug,b.batch_number,b.expiry_date,b.quantity_remaining,CASE WHEN b.expiry_date<CURRENT_DATE THEN 'Expired' ELSE 'Expiring soon' END AS status FROM drug_batches b JOIN drugs d ON d.id=b.drug_id WHERE b.quantity_remaining>0 AND b.expiry_date<=CURRENT_DATE+INTERVAL '90 days' ORDER BY b.expiry_date`),
      query(`SELECT p.full_name AS patient,p.phone,COUNT(s.id)::INT AS unpaid_sales,COALESCE(SUM(s.total_amount-COALESCE(pay.paid,0)),0)::NUMERIC(14,2) AS balance_due FROM patients p JOIN sales s ON s.patient_id=p.id LEFT JOIN LATERAL(SELECT SUM(amount) AS paid FROM sale_payments WHERE sale_id=s.id) pay ON TRUE GROUP BY p.id HAVING SUM(s.total_amount-COALESCE(pay.paid,0))>0.009 ORDER BY balance_due DESC`),
      query(`SELECT COALESCE(SUM(net_amount) FILTER(WHERE transaction_type='income'),0)::NUMERIC(14,2) AS other_income, COALESCE(SUM(net_amount) FILTER(WHERE transaction_type='expense'),0)::NUMERIC(14,2) AS other_expenses, COALESCE(SUM(tax_amount) FILTER(WHERE transaction_type='income'),0)::NUMERIC(14,2) AS other_income_tax_recorded, COALESCE(SUM(tax_amount) FILTER(WHERE transaction_type='expense'),0)::NUMERIC(14,2) AS other_expense_tax_recorded, COALESCE(SUM(net_amount) FILTER(WHERE transaction_type='expense' AND expense_class='operating'),0)::NUMERIC(14,2) AS operating_expenses, COALESCE(SUM(net_amount) FILTER(WHERE transaction_type='expense' AND expense_class='capital'),0)::NUMERIC(14,2) AS capital_expenditure, COALESCE((SELECT SUM(amount_paid) FROM other_financial_transactions WHERE transaction_type='income' AND payment_date BETWEEN $1::date AND $2::date),0)::NUMERIC(14,2) AS income_cash_received, COALESCE((SELECT SUM(amount_paid) FROM other_financial_transactions WHERE transaction_type='expense' AND payment_date BETWEEN $1::date AND $2::date),0)::NUMERIC(14,2) AS expense_cash_paid, COUNT(*)::INT AS transaction_count FROM other_financial_transactions WHERE transaction_date >= $1::date AND transaction_date <= $2::date`,dateParams),
      query(`SELECT GREATEST(COALESCE((SELECT SUM(sp.amount) FROM sale_payments sp JOIN sales s ON s.id=sp.sale_id WHERE sp.created_at >= $1::date AND sp.created_at < $2::date+INTERVAL '1 day'`+salesFilter+`),0)-COALESCE((SELECT SUM(sr.amount) FROM sale_refunds sr JOIN sales s ON s.id=sr.sale_id WHERE sr.created_at >= $1::date AND sr.created_at < $2::date+INTERVAL '1 day'`+salesFilter+`),0),0)::NUMERIC(14,2) AS sales_cash_received`,p),
      query(`SELECT id,full_name FROM users WHERE status='approved' ORDER BY full_name`),
      query(`SELECT DISTINCT payment_method FROM sales WHERE payment_method IS NOT NULL AND payment_method<>'' ORDER BY payment_method`),
      query(`SELECT pp.payment_date,po.po_number,sp.name AS supplier,pp.amount,pp.payment_method,pp.reference_number,u.full_name AS recorded_by FROM purchase_order_payments pp JOIN purchase_orders po ON po.id=pp.po_id JOIN suppliers sp ON sp.id=po.supplier_id LEFT JOIN users u ON u.id=pp.recorded_by WHERE pp.payment_date >= $1::date AND pp.payment_date <= $2::date ORDER BY pp.payment_date DESC,pp.created_at DESC`,dateParams)
    ]);
    const other = otherFinancials.rows[0];
    const knownGrossProfit = Number(profit.rows[0].known_gross_profit || 0);
    const otherIncome = Number(other.other_income || 0);
    const operatingExpenses = Number(other.operating_expenses || 0);
    const fullyCosted = Number(profit.rows[0].lines || 0) === Number(profit.rows[0].costed_lines || 0);
    const financialSummary = {
      sales_revenue: Number(summary.rows[0].revenue || 0),
      other_income: otherIncome,
      total_income: Number(summary.rows[0].revenue || 0) + otherIncome,
      drug_procurement: Number(procurementSummary.rows[0].spend || 0),
      total_expenditure_recorded: Number(procurementSummary.rows[0].spend || 0) + Number(other.other_expenses || 0),
      cost_of_goods_sold_known: Number(profit.rows[0].known_cost || 0),
      procurement_cash_paid: Number(procurementSummary.rows[0].cash_paid || 0),
      other_expenses: Number(other.other_expenses || 0),
      unclassified_other_expenses: Math.max(0, Number(other.other_expenses || 0) - Number(other.operating_expenses || 0) - Number(other.capital_expenditure || 0)),
      other_income_tax_recorded: Number(other.other_income_tax_recorded || 0),
      other_expense_tax_recorded: Number(other.other_expense_tax_recorded || 0),
      operating_expenses: operatingExpenses,
      capital_expenditure: Number(other.capital_expenditure || 0),
      known_gross_profit: knownGrossProfit,
      other_income_cash_received: Number(other.income_cash_received || 0),
      other_expense_cash_paid: Number(other.expense_cash_paid || 0),
      sales_cash_received: Number(salesCashReceived.rows[0].sales_cash_received || 0),
      tracked_net_cash_movement: Number(salesCashReceived.rows[0].sales_cash_received || 0) + Number(other.income_cash_received || 0) - Number(procurementSummary.rows[0].cash_paid || 0) - Number(other.expense_cash_paid || 0),
      total_cash_received: Number(salesCashReceived.rows[0].sales_cash_received || 0) + Number(other.income_cash_received || 0),
      total_cash_paid: Number(procurementSummary.rows[0].cash_paid || 0) + Number(other.expense_cash_paid || 0),
      estimated_operating_result: fullyCosted ? knownGrossProfit + otherIncome - operatingExpenses : null,
      gross_profit_cost_coverage: { lines: Number(profit.rows[0].lines || 0), costed_lines: Number(profit.rows[0].costed_lines || 0), complete: fullyCosted }
    };
    res.json({range:{from,to},filters:{cashiers:filterCashiers.rows,payment_methods:filterMethods.rows,selected:{cashier_id:cashierId,payment_method:paymentMethod}},sales:{daily:daily.rows,summary:summary.rows[0],by_cashier:cashiers.rows,by_payment_method:payments.rows,top_drugs:top.rows},profit:profit.rows[0],procurement:{daily:spendDaily.rows,summary:procurementSummary.rows[0],by_supplier:suppliers.rows,orders:orders.rows,payments:supplierPayments.rows},other_financials:other,financial_summary:financialSummary,inventory:{valuation:valuation.rows[0],low_stock:low.rows,expiry:expiry.rows},patient_balances:balances.rows});
  } catch(e){next(e);}
});

router.get('/settings', allowRoles('pharmacist'), async (req, res, next) => {
  try {
    const result = await query(`SELECT * FROM pharmacy_settings WHERE id = 1`);
    return res.json({ settings: result.rows[0] || null });
  } catch (error) {
    return next(error);
  }
});

router.put('/settings', allowRoles('pharmacist'), async (req, res, next) => {
  try {
    const {
      facility_name, license_number = null, superintendent_name = null,
      currency_symbol = '₦', low_stock_threshold = 10, expiry_alert_days = 90
    } = req.body || {};

    if (!facility_name || typeof facility_name !== 'string') {
      return res.status(400).json({ error: 'facility_name is required' });
    }
    const low = Number(low_stock_threshold);
    const expiry = Number(expiry_alert_days);
    if (!Number.isInteger(low) || low < 0 || !Number.isInteger(expiry) || expiry < 0) {
      return res.status(400).json({ error: 'low_stock_threshold and expiry_alert_days must be non-negative integers' });
    }

    const result = await query(
      `INSERT INTO pharmacy_settings
        (id, facility_name, license_number, superintendent_name, currency_symbol,
         low_stock_threshold, expiry_alert_days)
       VALUES (1,$1,$2,$3,$4,$5,$6)
       ON CONFLICT (id) DO UPDATE SET
         facility_name = EXCLUDED.facility_name,
         license_number = EXCLUDED.license_number,
         superintendent_name = EXCLUDED.superintendent_name,
         currency_symbol = EXCLUDED.currency_symbol,
         low_stock_threshold = EXCLUDED.low_stock_threshold,
         expiry_alert_days = EXCLUDED.expiry_alert_days
       RETURNING *`,
      [facility_name.trim(), license_number, superintendent_name, currency_symbol, low, expiry]
    );

    return res.json({ settings: result.rows[0] });
  } catch (error) {
    return next(error);
  }
});

module.exports = router;

