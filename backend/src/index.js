require('dotenv').config();

const express = require('express');
const cors = require('cors');

const authRoutes = require('./routes/auth');
const inventoryRoutes = require('./routes/inventory');
const salesRoutes = require('./routes/sales');
const dispensaryRoutes = require('./routes/dispensary');
const procurementRoutes = require('./routes/procurement');
const customersRoutes = require('./routes/customers');
const reportsRoutes = require('./routes/reports');

const app = express();

const allowedOrigins = (process.env.FRONTEND_URL || '')
  .split(',')
  .map((origin) => origin.trim())
  .filter(Boolean);

app.use(cors({
  origin(origin, callback) {
    // Permit non-browser clients (curl, server-to-server) and configured frontends.
    if (!origin || allowedOrigins.length === 0 || allowedOrigins.includes('*') || allowedOrigins.includes(origin)) {
      return callback(null, true);
    }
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
app.use('/api/dispensary', dispensaryRoutes);
app.use('/api/procurement', procurementRoutes);
app.use('/api/customers', customersRoutes);
app.use('/api/reports', reportsRoutes);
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

