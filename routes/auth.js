// routes/auth.js — Google sign-in (the only way in) and the member's own account
const express = require('express');
const { OAuth2Client } = require('google-auth-library');
const pool = require('../config/db');
const { createSession, requireLogin } = require('../middleware/auth');
const { upload, store, remove } = require('../middleware/upload');
const crypto = require('crypto');
const { UserError, h, text, truthy } = require('../lib/util');
const forms = require('../lib/forms');
const { describe } = require('../lib/horoscope');

const router = express.Router();
const google = new OAuth2Client();

const adminEmails = () => (process.env.ADMIN_EMAILS || '').toLowerCase().split(',').map((s) => s.trim()).filter(Boolean);

router.get('/config', (req, res) => res.json({ google_client_id: process.env.GOOGLE_CLIENT_ID || null }));

router.post('/auth/google', h(async (req, res) => {
  if (!process.env.GOOGLE_CLIENT_ID) throw new UserError('Google sign-in is not set up yet.', 503);
  let g;
  try {
    const ticket = await google.verifyIdToken({ idToken: String(req.body.credential || ''), audience: process.env.GOOGLE_CLIENT_ID });
    g = ticket.getPayload();
  } catch (e) { throw new UserError('Google sign-in failed. Please try again.', 401); }
  if (!g.email || !g.email_verified) throw new UserError('Please use a Google account with a verified email.', 401);

  const email = g.email.toLowerCase();
  const isMaster = adminEmails().includes(email);

  // 1. Returning Google user  2. older account with the same email  3. new account
  let { rows: [user] } = await pool.query('SELECT id FROM users WHERE google_sub = $1', [g.sub]);
  if (!user) {
    ({ rows: [user] } = await pool.query(
      `UPDATE users SET google_sub = $1 WHERE id = (
         SELECT id FROM users WHERE LOWER(email) = $2 AND google_sub IS NULL ORDER BY id LIMIT 1) RETURNING id`, [g.sub, email]));
  }
  if (!user && isMaster) {
    // Carry over the Master Admin account made with the old password system
    ({ rows: [user] } = await pool.query(
      `UPDATE users SET google_sub = $1, email = $2 WHERE id = (
         SELECT u.id FROM users u JOIN roles r ON r.id = u.role_id
         WHERE r.name = 'master_admin' AND u.google_sub IS NULL AND u.email IS NULL ORDER BY u.id LIMIT 1) RETURNING id`, [g.sub, email]));
  }
  if (!user) {
    ({ rows: [user] } = await pool.query(
      `INSERT INTO users (full_name, email, google_sub, approval_status, invited_by)
       VALUES ($1,$2,$3,'draft',(SELECT id FROM users WHERE invite_code = $4 AND approval_status = 'approved')) RETURNING id`,
      [text(g.name, 150) || email.split('@')[0], email, g.sub, text(req.body.invite, 12)]));
  }
  if (isMaster) {
    await pool.query(
      `UPDATE users SET role_id = (SELECT id FROM roles WHERE name = 'master_admin'), approval_status = 'approved' WHERE id = $1`, [user.id]);
  }
  res.json({ token: createSession(user.id) });
}));

// Everything the website needs to know about the signed-in person
router.get('/me', requireLogin, h(async (req, res) => {
  const u = req.user;
  if (!u.invite_code && u.approval_status === 'approved') {
    u.invite_code = crypto.randomBytes(4).toString('hex');
    await pool.query('UPDATE users SET invite_code = $1 WHERE id = $2', [u.invite_code, u.id]);
  }
  const [loc, matrimony, businesses, unread] = await Promise.all([
    pool.query(`SELECT (SELECT name FROM states WHERE id=$1) AS state_name, (SELECT name FROM districts WHERE id=$2) AS district_name,
                (SELECT name FROM talukas WHERE id=$3) AS taluka_name`, [u.state_id, u.district_id, u.taluka_id]),
    pool.query('SELECT * FROM matrimony_profiles WHERE user_id = $1 ORDER BY id LIMIT 1', [u.id]),
    pool.query(`SELECT b.*, COALESCE((SELECT json_agg(p.url ORDER BY p.id) FROM business_photos p WHERE p.business_id = b.id), '[]') AS photos
                FROM business_profiles b WHERE b.user_id = $1 ORDER BY b.id`, [u.id]),
    pool.query('SELECT COUNT(*)::int AS n FROM notifications WHERE user_id = $1 AND NOT is_read', [u.id]),
  ]);
  res.json({
    id: u.id, full_name: u.full_name, email: u.email, mobile_number: u.mobile_number, photo: u.profile_photo_url,
    state_id: u.state_id, district_id: u.district_id, taluka_id: u.taluka_id, ...loc.rows[0],
    village: u.village, address: u.address, occupation: u.occupation, community_reference: u.community_reference,
    status: u.approval_status, rejection_reason: u.rejection_reason, role: u.role,
    is_admin: req.isAdmin, is_master: req.isMaster, verified: req.isMaster || u.approval_status === 'approved',
    invite_code: u.invite_code,
    matrimony: matrimony.rows[0] ? { ...matrimony.rows[0], horoscope: describe(matrimony.rows[0].moon_longitude) } : null, businesses: businesses.rows, unread: unread.rows[0].n,
  });
}));

// Send (or update) the member form. New and rejected members go to the admin queue.
router.post('/me', requireLogin, upload.single('photo'), h(async (req, res) => {
  const u = req.user, b = req.body;
  const approved = u.approval_status === 'approved';
  // After approval the verified name and photo stay fixed; contact details can still change
  const fixed = approved && u.role === 'member';
  const v = await forms.member(fixed ? { ...b, full_name: u.full_name } : b, true, u.id);
  if (!approved && !truthy(b.agree)) throw new UserError('Please confirm you are 18 or older and accept the Terms and Privacy Policy.');
  if (!u.profile_photo_url && !req.file) throw new UserError('Please add a clear photo of your face.');

  let photo = { url: u.profile_photo_url, public_id: u.profile_photo_public_id };
  if (req.file && (!fixed || !u.profile_photo_url)) photo = await store(req.file, 'members');

  Object.assign(v, { profile_photo_url: photo.url, profile_photo_public_id: photo.public_id });
  const cols = Object.keys(v);
  await pool.query(
    `UPDATE users SET ${cols.map((c, i) => `${c}=$${i + 1}`).join(', ')},
       approval_status = CASE WHEN approval_status = 'approved' THEN 'approved' ELSE 'pending' END,
       rejection_reason = NULL, submitted_at = NOW(), updated_at = NOW() WHERE id = $${cols.length + 1}`, [...Object.values(v), u.id]);
  if (photo.public_id !== u.profile_photo_public_id) await remove([u.profile_photo_public_id]);
  res.json({ message: approved ? 'Saved.' : 'Sent for admin approval.' });
}));

router.get('/notifications', requireLogin, h(async (req, res) => {
  const { rows } = await pool.query(
    'SELECT id, message, link, is_read, created_at FROM notifications WHERE user_id = $1 ORDER BY id DESC LIMIT 50', [req.user.id]);
  await pool.query('UPDATE notifications SET is_read = TRUE WHERE user_id = $1 AND NOT is_read', [req.user.id]);
  res.json(rows);
}));

module.exports = router;
