const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { query } = require('../db');
const { requireAuth, allowRoles } = require('../middleware/auth');
const { createRateLimiter } = require('../middleware/security');

const router = express.Router();

// Limits are per client IP. A generous login threshold avoids disrupting normal
// staff who share the pharmacy's internet connection.
const loginRateLimit = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 30,
  message: 'Too many login attempts from this network. Please wait 15 minutes and try again.'
});
const registrationRateLimit = createRateLimiter({
  windowMs: 60 * 60 * 1000,
  max: 10,
  message: 'Too many registration attempts from this network. Please try again later.'
});

// The ExtolPharmacy owner account is the immutable root authority.
const SUPER_ADMIN_EMAIL = 'extolpharmacy@gmail.com';
const isSuperAdmin = user => String(user?.email || '').toLowerCase() === SUPER_ADMIN_EMAIL;

function createToken(user) {
  if (!process.env.JWT_SECRET) throw new Error('JWT_SECRET is not configured');
  return jwt.sign(
    { full_name: user.full_name, email: user.email, role: user.role },
    process.env.JWT_SECRET,
    { subject: user.id, expiresIn: process.env.JWT_EXPIRES_IN || '12h' }
  );
}

function publicUser(user) {
  return {
    id: user.id, full_name: user.full_name, email: user.email,
    role: user.role, status: user.status,
    license_number: user.license_number, created_at: user.created_at
  };
}

router.post('/login', loginRateLimit, async (req, res, next) => {
  try {
    const { email, password } = req.body || {};
    if (typeof email !== 'string' || typeof password !== 'string' || !email.trim() || !password) {
      return res.status(400).json({ error: 'Email and password are required' });
    }
    const result = await query(
      `SELECT id, full_name, email, password_hash, role, status, license_number, created_at
         FROM users WHERE lower(email) = lower($1) LIMIT 1`,
      [email.trim()]
    );
    const user = result.rows[0];
    if (!user || !(await bcrypt.compare(password, user.password_hash))) {
      return res.status(401).json({ error: 'Invalid email or password' });
    }
    if (user.status !== 'approved') {
      const messages = {
        pending: 'Your account is awaiting administrator approval.',
        rejected: 'Your account registration was not approved. Contact an administrator.',
        suspended: 'Your account is suspended. Contact an administrator.'
      };
      return res.status(403).json({ error: messages[user.status] || 'This account is not approved for access.' });
    }
    return res.json({ token: createToken(user), user: publicUser(user) });
  } catch (error) { return next(error); }
});

// Public registration always creates a pending cashier account. Role and status
// supplied by the browser are deliberately ignored.
router.post('/register', registrationRateLimit, async (req, res, next) => {
  try {
    const { full_name, email, password, license_number = null } = req.body || {};
    if (!full_name || typeof full_name !== 'string' ||
        !email || typeof email !== 'string' ||
        typeof password !== 'string' || password.length < 8) {
      return res.status(400).json({
        error: 'full_name, email, and a password of at least 8 characters are required'
      });
    }
    const passwordHash = await bcrypt.hash(password, 12);
    const result = await query(
      `INSERT INTO users (full_name, email, password_hash, role, status, license_number)
       VALUES ($1, lower($2), $3, 'cashier', 'pending', $4)
       RETURNING id, full_name, email, role, status, license_number, created_at`,
      [full_name.trim(), email.trim(), passwordHash, license_number]
    );
    return res.status(201).json({
      message: 'Registration submitted. Your account is pending administrator approval.',
      user: publicUser(result.rows[0])
    });
  } catch (error) {
    if (error.code === '23505') return res.status(409).json({ error: 'An account with this email already exists' });
    return next(error);
  }
});

router.get('/me', requireAuth, async (req, res, next) => {
  try {
    const result = await query(
      `SELECT id, full_name, email, role, status, license_number, created_at
         FROM users WHERE id = $1`,
      [req.user.id]
    );
    if (!result.rowCount) return res.status(404).json({ error: 'User account not found' });
    return res.json({ user: result.rows[0] });
  } catch (error) { return next(error); }
});

router.get('/users', requireAuth, allowRoles('administrator'), async (req, res, next) => {
  try {
    const result = await query(
      `SELECT id, full_name, email, role, status, license_number, created_at, approved_at
         FROM users ORDER BY
         CASE status WHEN 'pending' THEN 0 WHEN 'approved' THEN 1 WHEN 'rejected' THEN 2 ELSE 3 END,
         created_at DESC`
    );
    return res.json({ users: result.rows });
  } catch (error) { return next(error); }
});

router.patch('/users/:id', requireAuth, allowRoles('administrator'), async (req, res, next) => {
  try {
    const { role, status } = req.body || {};
    const validRoles = ['administrator', 'pharmacist', 'cashier', 'accountant'];
    const validStatuses = ['pending', 'approved', 'rejected', 'suspended'];
    if (!validRoles.includes(role) || !validStatuses.includes(status)) {
      return res.status(400).json({ error: 'A valid role and account status are required.' });
    }
    if (role === 'administrator' && !isSuperAdmin(req.user)) {
      return res.status(403).json({ error: 'Only the ExtolPharmacy super administrator can appoint or approve another administrator.' });
    }
    if (req.params.id === req.user.id && (status !== 'approved' || role !== 'administrator')) {
      return res.status(400).json({ error: 'You cannot remove your own administrator access or suspend your own account.' });
    }
    const current = await query('SELECT id, role, status FROM users WHERE id=$1', [req.params.id]);
    if (!current.rowCount) return res.status(404).json({ error: 'Staff account not found.' });
    if (current.rows[0].role === 'administrator' && !isSuperAdmin(req.user)) {
      return res.status(403).json({ error: 'Only the ExtolPharmacy super administrator can change another administrator account.' });
    }
    if (current.rows[0].role === 'administrator' &&
        (role !== 'administrator' || status !== 'approved')) {
      const count = await query(
        `SELECT COUNT(*)::int AS total FROM users
          WHERE role='administrator' AND status='approved' AND id<>$1`,
        [req.params.id]
      );
      if (count.rows[0].total < 1) {
        return res.status(409).json({ error: 'At least one approved administrator must remain.' });
      }
    }
    const result = await query(
      `UPDATE users SET role=$1, status=$2,
          approved_by=CASE WHEN $2='approved' THEN $3 ELSE approved_by END,
          approved_at=CASE WHEN $2='approved' THEN COALESCE(approved_at, now()) ELSE approved_at END,
          updated_at=now()
        WHERE id=$4
        RETURNING id, full_name, email, role, status, license_number, created_at, approved_at`,
      [role, status, req.user.id, req.params.id]
    );
    return res.json({ user: result.rows[0] });
  } catch (error) { return next(error); }
});


router.delete('/users/:id', requireAuth, allowRoles('administrator'), async (req, res, next) => {
  try {
    const superAdmin = isSuperAdmin(req.user);
    if (req.params.id === req.user.id) {
      return res.status(400).json({ error: 'The ExtolPharmacy owner account cannot delete itself. This safeguard prevents permanent loss of the root administrator.' });
    }
    const current = await query('SELECT id, full_name, email, role, status FROM users WHERE id = $1', [req.params.id]);
    if (!current.rowCount) return res.status(404).json({ error: 'Staff account not found.' });
    if (current.rows[0].role === 'administrator' && !superAdmin) {
      return res.status(403).json({ error: 'Only the ExtolPharmacy super administrator can delete another administrator.' });
    }
    if (current.rows[0].email.toLowerCase() === SUPER_ADMIN_EMAIL) {
      return res.status(403).json({ error: 'The ExtolPharmacy super administrator account is protected.' });
    }
    const deleted = await query('DELETE FROM users WHERE id = $1 RETURNING id, full_name, email, role', [req.params.id]);
    if (!deleted.rowCount) return res.status(404).json({ error: 'Staff account not found.' });
    return res.json({ success: true, deleted_user: deleted.rows[0], message: 'Account deleted. Historical transactions have been retained with the former staff reference cleared.' });
  } catch (error) {
    // Keep detailed PostgreSQL diagnostics in Render logs, never in the browser response.
    console.error('Staff account deletion failed:', {
      code: error.code,
      message: error.message,
      detail: error.detail,
      constraint: error.constraint,
      table: error.table,
      column: error.column,
      schema: error.schema,
      routine: error.routine
    });

    if (error.code === '23503' || error.code === '23502') {
      return res.status(409).json({
        error: 'The database prevented this account deletion to protect linked records. Please contact the system administrator.',
        database_error: error.code
      });
    }
    return next(error);
  }
});

module.exports = router;
