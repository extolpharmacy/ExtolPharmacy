const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { query } = require('../db');
const { requireAuth } = require('../middleware/auth');

const router = express.Router();

function createToken(user) {
  if (!process.env.JWT_SECRET) {
    throw new Error('JWT_SECRET is not configured');
  }

  return jwt.sign(
    {
      full_name: user.full_name,
      email: user.email,
      role: user.role
    },
    process.env.JWT_SECRET,
    {
      subject: user.id,
      expiresIn: process.env.JWT_EXPIRES_IN || '12h'
    }
  );
}

function publicUser(user) {
  return {
    id: user.id,
    full_name: user.full_name,
    email: user.email,
    role: user.role,
    license_number: user.license_number,
    created_at: user.created_at
  };
}

router.post('/login', async (req, res, next) => {
  try {
    const { email, password } = req.body || {};
    if (typeof email !== 'string' || typeof password !== 'string' || !email.trim() || !password) {
      return res.status(400).json({ error: 'Email and password are required' });
    }

    const result = await query(
      `SELECT id, full_name, email, password_hash, role, license_number, created_at
         FROM users
        WHERE lower(email) = lower($1)
        LIMIT 1`,
      [email.trim()]
    );

    const user = result.rows[0];
    if (!user || !(await bcrypt.compare(password, user.password_hash))) {
      return res.status(401).json({ error: 'Invalid email or password' });
    }

    return res.json({ token: createToken(user), user: publicUser(user) });
  } catch (error) {
    return next(error);
  }
});

// Public self-registration can create cashier or technologist accounts only.
// Pharmacist accounts must be provisioned by an existing administrator outside this endpoint.
router.post('/register', async (req, res, next) => {
  try {
    const { full_name, email, password, role = 'cashier', license_number = null } = req.body || {};

    if (!full_name || typeof full_name !== 'string' ||
        !email || typeof email !== 'string' ||
        typeof password !== 'string' || password.length < 8) {
      return res.status(400).json({
        error: 'full_name, email, and a password of at least 8 characters are required'
      });
    }

    if (!['cashier', 'technologist'].includes(role)) {
      return res.status(400).json({ error: 'Self-registration role must be cashier or technologist' });
    }

    const passwordHash = await bcrypt.hash(password, 12);
    const result = await query(
      `INSERT INTO users (full_name, email, password_hash, role, license_number)
       VALUES ($1, lower($2), $3, $4, $5)
       RETURNING id, full_name, email, role, license_number, created_at`,
      [full_name.trim(), email.trim(), passwordHash, role, license_number]
    );

    const user = result.rows[0];
    return res.status(201).json({ token: createToken(user), user: publicUser(user) });
  } catch (error) {
    if (error.code === '23505') {
      return res.status(409).json({ error: 'An account with this email already exists' });
    }
    return next(error);
  }
});

router.get('/me', requireAuth, async (req, res, next) => {
  try {
    const result = await query(
      `SELECT id, full_name, email, role, license_number, created_at
         FROM users
        WHERE id = $1`,
      [req.user.id]
    );

    if (!result.rowCount) return res.status(404).json({ error: 'User account not found' });
    return res.json({ user: result.rows[0] });
  } catch (error) {
    return next(error);
  }
});

module.exports = router;

