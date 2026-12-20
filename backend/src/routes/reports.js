const express = require('express');
const { query } = require('../db');
const { requireAuth, allowRoles } = require('../middleware/auth');

const router = express.Router();
router.use(requireAuth);

router.get('/summary', async (req, res, next) => {
  try {
    const [
      salesToday, salesMonth, salesWeek, stock, alerts,
      hourly, daily, topDrugs, procurementMonth, prescriptions
    ] = await Promise.all([
      query(
        `SELECT COUNT(*)::INT AS transactions,
                COALESCE(SUM(total_amount),0)::NUMERIC(12,2) AS revenue
           FROM sales WHERE created_at >= CURRENT_DATE`
      ),
      query(
        `SELECT COUNT(*)::INT AS transactions,
                COALESCE(SUM(total_amount),0)::NUMERIC(12,2) AS revenue
           FROM sales
          WHERE created_at >= date_trunc('month', CURRENT_DATE)`
      ),
      query(
        `SELECT COUNT(*)::INT AS transactions,
                COALESCE(SUM(total_amount),0)::NUMERIC(12,2) AS revenue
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
      query(
        `SELECT status, COUNT(*)::INT AS count
           FROM prescriptions
          GROUP BY status
          ORDER BY status`
      )
    ]);

    return res.json({
      summary: {
        today: salesToday.rows[0],
        this_week: salesWeek.rows[0],
        this_month: salesMonth.rows[0],
        inventory: stock.rows[0],
        alerts: alerts.rows[0],
        procurement_this_month: procurementMonth.rows[0],
        prescriptions: prescriptions.rows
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

router.get('/settings', async (req, res, next) => {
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

