require('dotenv').config();

const express = require('express');
const cors = require('cors');
const { securityHeaders } = require('./middleware/security');

const authRoutes = require('./routes/auth');
const inventoryRoutes = require('./routes/inventory');
const salesRoutes = require('./routes/sales');
const procurementRoutes = require('./routes/procurement');
const customersRoutes = require('./routes/customers');
const reportsRoutes = require('./routes/reports');
const financeRoutes = require('./routes/finance');

const app = express();

// Render terminates HTTPS at its proxy. Trust only the nearest proxy so
// Express can identify client IPs correctly for authentication rate limits.
if (process.env.NODE_ENV === 'production') app.set('trust proxy', 1);

app.use(securityHeaders);

const allowedOrigins = (process.env.FRONTEND_URL || '')
  .split(',')
  .map((origin) => origin.trim())
  .filter(Boolean);

app.use(cors({
  origin(origin, callback) {
    // Requests without an Origin header (for example, server-to-server clients) are allowed.
    if (!origin) return callback(null, true);

    // Browser requests must match an explicitly configured frontend origin.
    // Local development origins are allowed only outside production.
    let isLocalDevelopmentOrigin = false;
    if (process.env.NODE_ENV !== 'production') {
      try {
        const parsedOrigin = new URL(origin);
        isLocalDevelopmentOrigin = ['localhost', '127.0.0.1'].includes(parsedOrigin.hostname);
      } catch (_) {
        // Invalid Origin values are rejected below.
      }
    }

    if (allowedOrigins.includes(origin) || isLocalDevelopmentOrigin) {
      return callback(null, true);
    }

    // Fail closed if FRONTEND_URL is missing, incorrect, or set to a wildcard.
    return callback(new Error('Origin is not allowed by CORS'));
  },
  credentials: true
}));

app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: false, limit: '1mb' }));

app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', service: 'PharmCare Rx API', timestamp: new Date().toISOString() });
});

app.use('/api/auth', authRoutes);
app.use('/api/inventory', inventoryRoutes);
app.use('/api/sales', salesRoutes);
app.use('/api/procurement', procurementRoutes);
app.use('/api/customers', customersRoutes);
app.use('/api/reports', reportsRoutes);
app.use('/api/finance', financeRoutes);
app.use('/api', reportsRoutes); // exposes GET /api/settings and PUT /api/settings

app.use((req, res) => {
  res.status(404).json({ error: 'API route not found' });
});

app.use((error, req, res, next) => {
  console.error(error);

  if (res.headersSent) return next(error);

  const status = error.status || (
    error.code === '23503' ? 400 :
    error.code === '23514' ? 400 :
    error.code === '22P02' ? 400 :
    error.code === '23502' ? 400 :
    500
  );

  const message = status >= 500
    ? 'An unexpected server error occurred'
    : error.message;

  return res.status(status).json({ error: message });
});

if (require.main === module) {
  const port = Number.parseInt(process.env.PORT || '3000', 10);
  app.listen(port, () => {
    console.log(`PharmCare Rx API listening on port ${port}`);
  });
}

module.exports = app;

