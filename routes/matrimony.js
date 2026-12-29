// routes/matrimony.js — profiles, search and interests (verified members only)
const express = require('express');
const pool = require('../config/db');
const { requireLogin, requireVerified } = require('../middleware/auth');
const { upload, store, remove } = require('../middleware/upload');
const { UserError, h, text, int, idParam, truthy, paging, notify } = require('../lib/util');
const forms = require('../lib/forms');
const { describe, gunaMilan } = require('../lib/horoscope');
const router = express.Router();

const AGE = `COALESCE(DATE_PART('year', AGE(mp.date_of_birth))::int, mp.age)`;
const LIVE = `mp.approval_status = 'approved' AND u.approval_status = 'approved'`;
const CARD = `mp.id, COALESCE(mp.candidate_name, u.full_name) AS name, ${AGE} AS age, mp.gender, mp.height, mp.education, mp.profession,
  mp.native_place, mp.current_location, mp.profile_photo_url AS photo`;

// ---------- My matrimony profile ----------
const files = upload.fields([{ name: 'photo', maxCount: 1 }, { name: 'horoscope', maxCount: 1 }]);

router.post('/me/matrimony', requireLogin, files, h(async (req, res) => {
  if (!req.isMaster && !['pending', 'approved'].includes(req.user.approval_status)) throw new UserError('Please send your member form first.');
  const b = req.body;
  const values = await forms.matrimony(b, true);
  if (!truthy(b.consent)) throw new UserError('Please confirm that this person agrees to being listed.');

  const { rows: [old] } = await pool.query('SELECT * FROM matrimony_profiles WHERE user_id = $1 ORDER BY id LIMIT 1', [req.user.id]);
  const photo = req.files?.photo?.[0], horoscope = req.files?.horoscope?.[0];
  if (!photo && !old?.profile_photo_url) throw new UserError('Please add a photo.');
  const stale = [];
  if (photo) {
    const s = await store(photo, 'matrimony-photos');
    values.profile_photo_url = s.url; values.profile_photo_public_id = s.public_id; stale.push(old?.profile_photo_public_id);
  }
  if (horoscope) {
    const s = await store(horoscope, 'horoscopes');
    values.horoscope_url = s.url; values.horoscope_public_id = s.public_id; stale.push(old?.horoscope_public_id);
  }
  const cols = Object.keys(values), params = Object.values(values);
  if (old) {
    await pool.query(`UPDATE matrimony_profiles SET ${cols.map((c, i) => `${c}=$${i + 1}`).join(', ')},
      approval_status='pending', rejection_reason=NULL, updated_at=NOW() WHERE id=$${cols.length + 1}`, [...params, old.id]);
  } else {
    await pool.query(`INSERT INTO matrimony_profiles (${cols.join(', ')}, user_id) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')}, $${cols.length + 1})`,
      [...params, req.user.id]);
  }
  await pool.query('UPDATE users SET matrimony_opt_in = TRUE WHERE id = $1', [req.user.id]);
  await remove(stale);
  res.json({ message: 'Matrimony profile sent for admin approval.' });
}));

router.delete('/me/matrimony', requireLogin, h(async (req, res) => {
  const { rows } = await pool.query('DELETE FROM matrimony_profiles WHERE user_id = $1 RETURNING profile_photo_public_id, horoscope_public_id', [req.user.id]);
  await pool.query('UPDATE users SET matrimony_opt_in = FALSE WHERE id = $1', [req.user.id]);
  await remove(rows.flatMap((r) => [r.profile_photo_public_id, r.horoscope_public_id]));
  res.json({ message: 'Matrimony profile removed.' });
}));

// ---------- Browse ----------
router.get('/matrimony', requireLogin, requireVerified, h(async (req, res) => {
  const q = req.query, { page, size, offset } = paging(q);
  const where = [LIVE, 'mp.user_id <> $1'], params = [req.user.id];
  const add = (sql, v) => { params.push(v); where.push(sql.replace(/\?/g, `$${params.length}`)); };
  if (['Male', 'Female'].includes(q.gender)) add('mp.gender = ?', q.gender);
  if (int(q.min_age)) add(`${AGE} >= ?`, int(q.min_age));
  if (int(q.max_age)) add(`${AGE} <= ?`, int(q.max_age));
  if (int(q.state_id)) add('u.state_id = ?', int(q.state_id));
  if (int(q.district_id)) add('u.district_id = ?', int(q.district_id));
  if (text(q.q)) add('(mp.education ILIKE ? OR mp.profession ILIKE ? OR mp.native_place ILIKE ? OR mp.current_location ILIKE ? OR mp.gotra ILIKE ?)', `%${text(q.q, 60)}%`);
  const from = `FROM matrimony_profiles mp JOIN users u ON u.id = mp.user_id WHERE ${where.join(' AND ')}`;
  const [list, count] = await Promise.all([
    pool.query(`SELECT ${CARD} ${from} ORDER BY mp.approved_at DESC NULLS LAST, mp.id DESC LIMIT ${size} OFFSET ${offset}`, params),
    pool.query(`SELECT COUNT(*)::int AS n ${from}`, params),
  ]);
  res.json({ items: list.rows, total: count.rows[0].n, page, pages: Math.ceil(count.rows[0].n / size) });
}));

// Interest between me and the owner of a profile, in either direction
const between = async (me, other) => (await pool.query(
  `SELECT id, sender_id, status FROM interests WHERE (sender_id=$1 AND receiver_id=$2) OR (sender_id=$2 AND receiver_id=$1)
   ORDER BY (status='accepted') DESC, id LIMIT 1`, [me, other])).rows[0] || null;

router.get('/matrimony/:id', requireLogin, requireVerified, h(async (req, res) => {
  const { rows: [p] } = await pool.query(
    `SELECT ${CARD}, mp.user_id, mp.marital_status, mp.profile_for, mp.gotra, mp.language_preference, mp.family_background, mp.family_introduction,
            mp.horoscope_url, mp.family_contact, mp.phone_visible, mp.manglik, mp.moon_longitude, mp.date_of_birth, mp.birth_time, mp.birth_place, s.name AS state_name, d.name AS district_name
     FROM matrimony_profiles mp JOIN users u ON u.id = mp.user_id
     LEFT JOIN states s ON s.id = u.state_id LEFT JOIN districts d ON d.id = u.district_id
     WHERE mp.id = $1 AND (${LIVE} OR mp.user_id = $2)`, [idParam(req.params.id), req.user.id]);
  if (!p) throw new UserError('Profile not found.', 404);
  const mine = p.user_id === req.user.id;
  const link = mine ? null : await between(req.user.id, p.user_id);
  const matched = link?.status === 'accepted';
  if (!mine && !matched && !p.phone_visible) p.family_contact = null;
  // Exact birth details and the horoscope file are shared only after an interest is accepted
  if (!mine && !matched) p.horoscope_url = p.date_of_birth = p.birth_time = p.birth_place = null;
  let guna = null, choice = null;
  if (!mine) {
    const [{ rows: [me] }, { rows: [c] }] = await Promise.all([
      pool.query('SELECT gender, moon_longitude FROM matrimony_profiles WHERE user_id = $1 ORDER BY id LIMIT 1', [req.user.id]),
      pool.query('SELECT choice FROM match_choices WHERE user_id = $1 AND profile_id = $2', [req.user.id, p.id]),
      pool.query(`INSERT INTO profile_views (profile_id, viewer_id) VALUES ($1,$2) ON CONFLICT (profile_id, viewer_id) DO UPDATE SET viewed_at = NOW()`, [p.id, req.user.id]),
    ]);
    choice = c?.choice || null;
    if (me && me.gender !== p.gender && me.moon_longitude !== null && p.moon_longitude !== null) {
      guna = me.gender === 'Male' ? gunaMilan(me.moon_longitude, p.moon_longitude) : gunaMilan(p.moon_longitude, me.moon_longitude);
    }
  }
  p.horoscope = describe(p.moon_longitude);
  delete p.user_id; delete p.moon_longitude;
  res.json({ ...p, mine, guna, choice, interest: link && { id: link.id, status: link.status, sent_by_me: link.sender_id === req.user.id } });
}));

// ---------- Interests ----------
router.post('/interests', requireLogin, requireVerified, h(async (req, res) => {
  const { rows: [mine] } = await pool.query(
    `SELECT id, candidate_name FROM matrimony_profiles WHERE user_id = $1 AND approval_status = 'approved'`, [req.user.id]);
  if (!mine) throw new UserError('You need an approved matrimony profile before you can send interest.', 403);
  const { rows: [target] } = await pool.query(
    `SELECT mp.id, mp.user_id FROM matrimony_profiles mp JOIN users u ON u.id = mp.user_id WHERE mp.id = $1 AND ${LIVE}`, [idParam(req.body.profile_id)]);
  if (!target) throw new UserError('Profile not found.', 404);
  if (target.user_id === req.user.id) throw new UserError('This is your own profile.');
  if (await between(req.user.id, target.user_id)) throw new UserError('There is already an interest between you. See My interests.', 409);
  const added = await pool.query(
    `INSERT INTO interests (sender_id, receiver_id, sender_profile_id, receiver_profile_id, message) VALUES ($1,$2,$3,$4,$5)
     ON CONFLICT (sender_id, receiver_id) DO NOTHING RETURNING id`,
    [req.user.id, target.user_id, mine.id, target.id, text(req.body.message, 300)]);
  if (added.rows.length) await notify(target.user_id, `${mine.candidate_name || req.user.full_name} sent you an interest.`, '#/interests');
  res.status(201).json({ message: 'Interest sent.' });
}));

router.post('/interests/:id/respond', requireLogin, requireVerified, h(async (req, res) => {
  const action = req.body.action;
  if (!['accepted', 'declined'].includes(action)) throw new UserError('Please accept or decline.');
  const { rows: [i] } = await pool.query(
    `UPDATE interests SET status=$1, updated_at=NOW() WHERE id=$2 AND receiver_id=$3 AND status='pending' RETURNING sender_id, receiver_profile_id`,
    [action, idParam(req.params.id), req.user.id]);
  if (!i) throw new UserError('This interest was already answered.', 404);
  if (action === 'accepted') await notify(i.sender_id, 'Your interest was accepted. You can now see the family contact number.', `#/matrimony/${i.receiver_profile_id}`);
  res.json({ message: action === 'accepted' ? 'Accepted. Contact details are now shared.' : 'Declined.' });
}));

router.get('/interests', requireLogin, requireVerified, h(async (req, res) => {
  const list = (mineCol, otherCol) => pool.query(
    `SELECT i.id AS interest_id, i.status, i.message, i.created_at, ${CARD},
            CASE WHEN i.status = 'accepted' THEN mp.family_contact END AS family_contact
     FROM interests i JOIN matrimony_profiles mp ON mp.id = i.${otherCol} JOIN users u ON u.id = mp.user_id
     WHERE i.${mineCol} = $1 AND ${LIVE} ORDER BY i.id DESC LIMIT 200`, [req.user.id]);
  const [received, sent] = await Promise.all([list('receiver_id', 'sender_profile_id'), list('sender_id', 'receiver_profile_id')]);
  res.json({ received: received.rows, sent: sent.rows });
}));

module.exports = router;
