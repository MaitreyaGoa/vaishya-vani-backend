// middleware/auth.js
// Everyone signs in with Google. We then give them our own session token, and on every
// request we re-read the user from the database, so an approval, rejection or removal
// takes effect immediately.
const jwt = require('jsonwebtoken');
const pool = require('../config/db');
const { h, UserError } = require('../lib/util');

function createSession(userId) {
  return jwt.sign({ id: userId, typ: 'session' }, process.env.JWT_SECRET, { expiresIn: '7d' });
}

const requireLogin = h(async (req, res, next) => {
  const header = req.headers.authorization || '';
  let decoded;
  try {
    decoded = jwt.verify(header.replace(/^Bearer /, ''), process.env.JWT_SECRET, { algorithms: ['HS256'] });
  } catch (e) { throw new UserError('Please sign in with Google.', 401); }
  if (decoded.typ !== 'session') throw new UserError('Please sign in with Google.', 401);
  const { rows } = await pool.query(
    `SELECT u.*, r.name AS role FROM users u JOIN roles r ON r.id = u.role_id WHERE u.id = $1`, [decoded.id]);
  if (!rows.length) throw new UserError('Please sign in with Google.', 401);
  req.user = rows[0];
  req.isMaster = rows[0].role === 'master_admin';
  req.isAdmin = req.isMaster || (rows[0].role === 'taluka_admin' && rows[0].approval_status === 'approved');
  next();
});

function requireVerified(req, res, next) {
  if (req.isMaster || req.user.approval_status === 'approved') return next();
  next(new UserError('This opens once an admin has approved your account.', 403));
}
function requireAdmin(req, res, next) {
  next(req.isAdmin ? undefined : new UserError('Admin access only.', 403));
}
function requireMaster(req, res, next) {
  next(req.isMaster ? undefined : new UserError('Master Admin access only.', 403));
}

module.exports = { createSession, requireLogin, requireVerified, requireAdmin, requireMaster };
