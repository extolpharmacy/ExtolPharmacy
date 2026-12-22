const jwt = require('jsonwebtoken');
const { query } = require('../db');

async function requireAuth(req, res, next) {
  const header = req.get('authorization') || '';
  const match = header.match(/^Bearer\s+(.+)$/i);

  if (!match) return res.status(401).json({ error: 'Authorization Bearer token required' });
  if (!process.env.JWT_SECRET) return res.status(500).json({ error: 'JWT_SECRET is not configured' });

  try {
    const payload = jwt.verify(match[1], process.env.JWT_SECRET);
    const result = await query(
      `SELECT id, full_name, email, role, status
         FROM users WHERE id = $1 LIMIT 1`,
      [payload.sub]
    );
    const user = result.rows[0];
    if (!user) return res.status(401).json({ error: 'User account not found' });
    if (user.status !== 'approved') {
      return res.status(403).json({ error: 'Your account is not approved for access. Contact an administrator.' });
    }
    req.user = {
      id: user.id,
      full_name: user.full_name,
      email: user.email,
      role: user.role,
      status: user.status
    };
    return next();
  } catch (error) {
    if (error.name === 'JsonWebTokenError' || error.name === 'TokenExpiredError') {
      return res.status(401).json({ error: 'Invalid or expired token' });
    }
    return next(error);
  }
}

function allowRoles(...roles) {
  return (req, res, next) => {
    const isExtolOwner = String(req.user?.email || '').toLowerCase() === 'extolpharmacy@gmail.com';
    if (!req.user || (!isExtolOwner && !roles.includes(req.user.role) && req.user.role !== 'administrator')) {
      return res.status(403).json({ error: 'You do not have permission to perform this action' });
    }
    return next();
  };
}

module.exports = { requireAuth, allowRoles };
