const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const crypto = require('crypto');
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


const passwordResetRateLimit = createRateLimiter({
  windowMs: 60 * 60 * 1000,
  max: 5,
  message: 'Too many password reset requests. Please try again later.'
});
const passwordResetSubmitRateLimit = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 10,
  message: 'Too many password reset attempts. Please wait and try again.'
});

async function sendPasswordResetEmail({ to, fullName, resetUrl }) {
  const apiKey = process.env.RESEND_API_KEY;
  const from = process.env.RESEND_FROM_EMAIL;
  const replyTo = process.env.RESEND_REPLY_TO || undefined;

  if (!apiKey) throw new Error('RESEND_API_KEY is not configured');
  if (!from || !/^.+<[^<>]+>$|^[^<>\\s]+@[^<>\\s]+$/.test(from)) {
    throw new Error('RESEND_FROM_EMAIL is missing or invalid');
  }

  const safeName = String(fullName || 'there').replace(/[&<>"]/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'
  }[c]));

  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + apiKey,
      'Content-Type': 'application/json'
    },
    signal: AbortSignal.timeout(15000),
    body: JSON.stringify({
      from,
      to: [to],
      ...(replyTo ? { reply_to: replyTo } : {}),
      subject: 'Reset your ExtolPharmacy password',
      text: `Hello ${fullName || 'there'},\n\nWe received a request to reset your ExtolPharmacy password. Use this link within 30 minutes:\n${resetUrl}\n\nIf you did not request this, you can ignore this email. Your password will remain unchanged.\n\nExtolPharmacy`,
      html: `<div style="font-family:Arial,sans-serif;max-width:560px;margin:auto;color:#0f172a"><h2 style="color:#0f766e">ExtolPharmacy</h2><p>Hello ${safeName},</p><p>We received a request to reset your password. This link expires in <strong>30 minutes</strong>.</p><p><a href="${resetUrl}" style="display:inline-block;background:#0f766e;color:white;padding:12px 18px;border-radius:8px;text-decoration:none">Reset password</a></p><p>If you did not request this, ignore this email. Your password will remain unchanged.</p><p>ExtolPharmacy</p></div>`
    })
  });

  const result = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(result.message || result.error || 'Resend rejected the email request');
    error.status = response.status;
    error.name = result.name || 'ResendApiError';
    throw error;
  }
  if (!result.id) throw new Error('Resend did not return an email ID');
  return result.id;
}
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


router.post('/forgot-password', passwordResetRateLimit, async (req, res) => {
  try {
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    if (!email) return res.status(400).json({ error: 'Please enter your email address.' });

    const userResult = await query(
      "SELECT id, full_name, email FROM users WHERE lower(email) = $1 AND status = 'approved' LIMIT 1",
      [email]
    );

    // Always return the same response so account existence cannot be discovered.
    const responseMessage = 'If an approved account exists for that email, a password reset link will be sent shortly.';
    if (!userResult.rowCount) return res.json({ message: responseMessage });

    const user = userResult.rows[0];
    const token = crypto.randomBytes(32).toString('hex');
    const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
    await query(
      'DELETE FROM password_reset_tokens WHERE user_id = $1 OR expires_at <= now()',
      [user.id]
    );
    await query(
      'INSERT INTO password_reset_tokens (user_id, token_hash, expires_at) VALUES ($1, $2, now() + interval \'30 minutes\')',
      [user.id, tokenHash]
    );

    const frontendUrl = (process.env.FRONTEND_URL || '').split(',')[0].trim().replace(/\/$/, '');
    if (!frontendUrl || !/^https:\/\//i.test(frontendUrl)) {
      throw new Error('FRONTEND_URL must contain the public HTTPS frontend URL');
    }
    const resetUrl = frontendUrl + '/reset-password.html?token=' + encodeURIComponent(token);
    const emailId = await sendPasswordResetEmail({
      to: user.email,
      fullName: user.full_name,
      resetUrl
    });
    console.info('Password reset email accepted by Resend:', { emailId });

    return res.json({ message: responseMessage });
  } catch (error) {
    // Log provider diagnostics without exposing credentials or reset tokens.
    console.error('Password reset email failed:', {
      provider: 'Resend',
      status: error.status || null,
      name: error.name || null,
      message: error.message
    });
    return res.status(503).json({
      error: 'The email service is temporarily unavailable. Please try again shortly or contact the administrator.'
    });
  }
});

router.post('/reset-password', passwordResetSubmitRateLimit, async (req, res) => {
  try {
    const { token, password } = req.body || {};
    if (typeof token !== 'string' || !/^[a-f0-9]{64}$/i.test(token)) {
      return res.status(400).json({ error: 'This password reset link is invalid or has expired.' });
    }
    if (typeof password !== 'string' || password.length < 8) {
      return res.status(400).json({ error: 'Your new password must contain at least 8 characters.' });
    }

    const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
    const passwordHash = await bcrypt.hash(password, 12);
    const result = await query(
      `WITH valid_token AS (
         UPDATE password_reset_tokens
            SET used_at = now()
          WHERE token_hash = $1 AND used_at IS NULL AND expires_at > now()
          RETURNING user_id
       )
       UPDATE users
          SET password_hash = $2
        WHERE id = (SELECT user_id FROM valid_token)
       RETURNING id`,
      [tokenHash, passwordHash]
    );
    if (!result.rowCount) {
      return res.status(400).json({ error: 'This password reset link is invalid, expired, or has already been used. Please request a new one.' });
    }
    await query('DELETE FROM password_reset_tokens WHERE user_id = $1', [result.rows[0].id]);
    return res.json({ message: 'Your password has been changed successfully. You can now sign in.' });
  } catch (error) {
    console.error('Password reset failed:', error.message);
    return res.status(500).json({ error: 'We could not reset your password. Please try again.' });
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
