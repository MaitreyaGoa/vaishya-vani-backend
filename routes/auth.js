// routes/auth.js — Google sign-in (the only way in) and the member's own account
const express = require('express');
const { OAuth2Client } = require('google-auth-library');
const pool = require('../config/db');
const { createSession, requireLogin } = require('../middleware/auth');
const { upload, store, remove } = require('../middleware/upload');
const crypto = require('crypto');
const { UserError, h, text, truthy } = require('../lib/util');
const { keys, allowed, push } = require('../lib/push');
const mail = require('../lib/mail');
const { runDue } = require('../lib/jobs');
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
    pool.query(`SELECT mp.*, COALESCE((SELECT json_agg(x.url ORDER BY x.id) FROM matrimony_photos x WHERE x.profile_id = mp.id), '[]') AS photos FROM matrimony_profiles mp WHERE mp.user_id = $1 ORDER BY mp.id`, [u.id]),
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
    businesses: businesses.rows, unread: unread.rows[0].n,
    profiles: matrimony.rows.map((m) => ({ ...m, horoscope: describe(m.moon_longitude) })),
    birth_month: u.birth_md ? Number(u.birth_md.slice(0, 2)) : null, birth_day: u.birth_md ? Number(u.birth_md.slice(3)) : null, blood_group: u.blood_group, is_donor: u.is_donor,
    weekly_push: u.weekly_push, weekly_email: u.weekly_email, email_on: mail.enabled(),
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

// ---------- Alerts ----------
router.get('/push-key', requireLogin, h(async (req, res) => res.json({ key: (await keys()).publicKey })));
router.post('/me/push', requireLogin, h(async (req, res) => {
  const s = req.body.subscription || {}, k = s.keys || {};
  if (!allowed(s.endpoint) || !/^[\w-]{60,120}=*$/.test(k.p256dh || '') || !/^[\w-]{16,40}=*$/.test(k.auth || '')) throw new UserError('Alerts are not supported on this browser.');
  await pool.query(`INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth) VALUES ($1,$2,$3,$4)
    ON CONFLICT (endpoint) DO UPDATE SET user_id = $1, p256dh = $3, auth = $4`, [req.user.id, s.endpoint, k.p256dh, k.auth]);
  await pool.query('DELETE FROM push_subscriptions WHERE user_id = $1 AND id NOT IN (SELECT id FROM push_subscriptions WHERE user_id = $1 ORDER BY id DESC LIMIT 5)', [req.user.id]);
  push(req.user.id, { title: 'Alerts are on', body: 'We will tell you about new matches and replies.', link: '#/today' }).catch(() => {});
  res.status(201).json({ message: 'Alerts are on.' });
}));
router.delete('/me/push', requireLogin, h(async (req, res) => {
  await pool.query('DELETE FROM push_subscriptions WHERE user_id = $1 AND endpoint = $2', [req.user.id, text(req.body.endpoint, 1000)]);
  res.json({ message: 'Alerts are off on this device.' });
}));
router.post('/me/settings', requireLogin, h(async (req, res) => {
  await pool.query('UPDATE users SET weekly_push = $1, weekly_email = $2 WHERE id = $3', [truthy(req.body.weekly_push), truthy(req.body.weekly_email), req.user.id]);
  res.json({ message: 'Saved.' });
}));
// Link in the weekly email. Opening it asks first, because mail apps open links by themselves.
const stopPage = (body) => `<!DOCTYPE html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Vaishya Vani Parivar</title><body style="font:18px/1.6 Arial;max-width:480px;margin:12vh auto;padding:20px;text-align:center">${body}</body>`;
router.get('/unsubscribe', h(async (req, res) => {
  const id = Number(req.query.u);
  if (!Number.isInteger(id) || !mail.checkStop(id, req.query.s)) return res.status(400).send(stopPage('<p>This link is not valid.</p>'));
  res.send(stopPage(`<p>Stop the weekly email?</p><form method="post" action="/api/unsubscribe?u=${id}&s=${mail.checkStop(id, req.query.s) ? String(req.query.s).replace(/[^a-f0-9]/g, '') : ''}"><button style="font:inherit;padding:10px 24px">Yes, stop</button></form>`));
}));
router.post('/unsubscribe', h(async (req, res) => {
  const id = Number(req.query.u);
  if (!Number.isInteger(id) || !mail.checkStop(id, req.query.s)) return res.status(400).send(stopPage('<p>This link is not valid.</p>'));
  await pool.query('UPDATE users SET weekly_email = FALSE WHERE id = $1', [id]);
  res.send(stopPage('<p>Done. You will not get the weekly email any more.</p>'));
}));
// Safe to call by anyone: every job is limited to once per period in the database
router.post('/jobs/run', h(async (req, res) => { await runDue(); res.json({ status: 'ok' }); }));

router.get('/notifications', requireLogin, h(async (req, res) => {
  const { rows } = await pool.query(
    'SELECT id, message, link, is_read, created_at FROM notifications WHERE user_id = $1 ORDER BY id DESC LIMIT 50', [req.user.id]);
  await pool.query('UPDATE notifications SET is_read = TRUE WHERE user_id = $1 AND NOT is_read', [req.user.id]);
  res.json(rows);
}));

module.exports = router;
