// routes/community.js — members, posts, event passes, calendar, donors, birthdays, invites
const express = require('express');
const crypto = require('crypto');
const pool = require('../config/db');
const { requireLogin, requireVerified } = require('../middleware/auth');
const { upload, store } = require('../middleware/upload');
const { UserError, h, text, required, int, idParam, paging, notify, webLink } = require('../lib/util');
const { tithiAt } = require('../lib/horoscope');
const router = express.Router();
router.use(['/members', '/community', '/donors', '/calendar', '/birthdays', '/leaderboard', '/me/posts', '/events'], requireLogin, requireVerified);

const TYPES = ['event', 'news', 'offer', 'job', 'scholarship', 'topper', 'mentor', 'education', 'birthday', 'obituary', 'festival', 'story', 'gallery', 'committee', 'temple', 'directory'];
const MEMBER_POSTS = ['offer', 'job', 'story', 'topper', 'mentor', 'birthday', 'obituary']; // members may send these for approval

// Names and places only. Phone numbers and emails are never listed.
router.get('/members', h(async (req, res) => {
  const q = req.query, { page, size, offset } = paging(q, 24);
  const where = [`u.approval_status = 'approved'`, 'u.state_id IS NOT NULL'], params = [];
  const add = (sql, v) => { params.push(v); where.push(sql.replace(/\?/g, `$${params.length}`)); };
  if (text(q.q)) add('(u.full_name ILIKE ? OR u.village ILIKE ? OR u.occupation ILIKE ?)', `%${text(q.q, 60)}%`);
  if (int(q.state_id)) add('u.state_id = ?', int(q.state_id));
  if (int(q.district_id)) add('u.district_id = ?', int(q.district_id));
  const from = `FROM users u LEFT JOIN states s ON s.id=u.state_id LEFT JOIN districts d ON d.id=u.district_id LEFT JOIN talukas t ON t.id=u.taluka_id
    WHERE ${where.join(' AND ')}`;
  const [list, count] = await Promise.all([
    pool.query(`SELECT u.id, u.full_name, u.occupation, u.village, u.profile_photo_url AS photo, t.name AS taluka_name, d.name AS district_name, s.name AS state_name
      ${from} ORDER BY u.full_name, u.id LIMIT ${size} OFFSET ${offset}`, params),
    pool.query(`SELECT COUNT(*)::int AS n ${from}`, params),
  ]);
  res.json({ items: list.rows, total: count.rows[0].n, page, pages: Math.ceil(count.rows[0].n / size) });
}));

// ---------- Posts ----------
const SHOWN = `l.approval_status = 'approved' AND (l.type <> 'offer' OR l.event_date IS NULL OR l.event_date >= CURRENT_DATE)
  AND (l.submitted_by IS NULL OR EXISTS (SELECT 1 FROM users u WHERE u.id = l.submitted_by AND u.approval_status = 'approved'))
  AND (l.business_id IS NULL OR EXISTS (SELECT 1 FROM business_profiles b WHERE b.id = l.business_id AND b.approval_status = 'approved'))`;
const POST = `l.id, l.type, l.title, l.description, l.image_url, l.meta_line, l.event_date, l.location, l.external_link, l.created_at, l.rsvp_open, l.is_meet, l.seats, l.business_id,
  (SELECT business_name FROM business_profiles WHERE id = l.business_id) AS business_name, (SELECT full_name FROM users WHERE id = l.submitted_by) AS by_name`;

router.get('/community', h(async (req, res) => {
  const { rows } = await pool.query(`SELECT l.type, COUNT(*)::int AS n FROM community_listings l WHERE ${SHOWN} GROUP BY l.type`);
  const { rows: [d] } = await pool.query(`SELECT COUNT(*)::int AS n FROM users WHERE is_donor AND approval_status='approved'`);
  res.json({ ...Object.fromEntries(rows.map((r) => [r.type, r.n])), donors: d.n });
}));
router.get('/community/item/:id', h(async (req, res) => {
  const { rows: [l] } = await pool.query(`SELECT ${POST}, COALESCE(l.event_date >= (NOW() AT TIME ZONE 'Asia/Kolkata')::date, TRUE) AS upcoming, (SELECT COALESCE(SUM(people),0)::int FROM event_rsvps WHERE listing_id = l.id) AS going
    FROM community_listings l WHERE l.id = $1 AND ${SHOWN}`, [idParam(req.params.id)]);
  if (!l) throw new UserError('Not found.', 404);
  if (l.rsvp_open) l.my_pass = (await pool.query('SELECT code, people, profile_ids, checked_in_at FROM event_rsvps WHERE listing_id = $1 AND user_id = $2', [l.id, req.user.id])).rows[0] || null;
  res.json(l);
}));
router.get('/community/:type', h(async (req, res) => {
  if (!TYPES.includes(req.params.type)) throw new UserError('Not found.', 404);
  const { page, size, offset } = paging(req.query);
  // Upcoming events first (soonest at the top), then past ones (newest first)
  const order = ['event', 'festival'].includes(req.params.type)
    ? `(l.event_date >= CURRENT_DATE) DESC NULLS LAST, CASE WHEN l.event_date >= CURRENT_DATE THEN l.event_date END ASC, l.event_date DESC, l.id DESC`
    : req.params.type === 'committee' ? 'l.featured DESC NULLS LAST, l.id ASC' : 'l.featured DESC NULLS LAST, l.id DESC';
  const [list, count] = await Promise.all([
    pool.query(`SELECT ${POST} FROM community_listings l WHERE l.type=$1 AND ${SHOWN} ORDER BY ${order} LIMIT ${size} OFFSET ${offset}`, [req.params.type]),
    pool.query(`SELECT COUNT(*)::int AS n FROM community_listings l WHERE l.type=$1 AND ${SHOWN}`, [req.params.type]),
  ]);
  res.json({ items: list.rows, total: count.rows[0].n, page, pages: Math.ceil(count.rows[0].n / size) });
}));

router.get('/me/posts', h(async (req, res) => {
  res.json((await pool.query('SELECT id, type, title, approval_status, rejection_reason, created_at FROM community_listings WHERE submitted_by = $1 ORDER BY id DESC LIMIT 100', [req.user.id])).rows);
}));
router.post('/me/posts', upload.single('image'), h(async (req, res) => {
  const b = req.body, type = b.type;
  if (!MEMBER_POSTS.includes(type)) throw new UserError('Please choose what you want to post.');
  const { rows: [c] } = await pool.query(`SELECT COUNT(*)::int AS n FROM community_listings WHERE submitted_by = $1 AND created_at > NOW() - INTERVAL '1 day'`, [req.user.id]);
  if (c.n >= 10) throw new UserError('You have sent many posts today. Please try tomorrow.', 429);
  const date = text(b.event_date, 10);
  if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new UserError('Please check the date.');
  let business = null;
  if (type === 'offer') {
    business = int(b.business_id);
    const own = await pool.query(`SELECT 1 FROM business_profiles WHERE id = $1 AND user_id = $2 AND approval_status = 'approved'`, [business, req.user.id]);
    if (!own.rows.length) throw new UserError('Please choose one of your approved businesses.');
  }
  const values = [type, required(b.title, 'Title', 200), required(b.description, 'Details', 3000), text(b.meta_line, 200), date, text(b.location, 200), webLink(b.external_link), business, req.user.id];
  const img = req.file ? (await store(req.file, `posts/${type}`)).url : null;
  await pool.query(`INSERT INTO community_listings (type, title, description, meta_line, event_date, location, external_link, business_id, submitted_by, created_by, image_url, approval_status)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$9,$10,'pending')`, [...values, img]);
  res.status(201).json({ message: 'Sent for admin approval.' });
}));
router.delete('/me/posts/:id', h(async (req, res) => {
  await pool.query('DELETE FROM community_listings WHERE id = $1 AND submitted_by = $2', [idParam(req.params.id), req.user.id]);
  res.json({ message: 'Removed.' });
}));

// ---------- Event registration and entry pass ----------
router.post('/events/:id/rsvp', h(async (req, res) => {
  const people = int(req.body.people) || 1, id = idParam(req.params.id);
  if (people > 20) throw new UserError('Please enter up to 20 people.');
  const client = await pool.connect();
  let pass;
  try {
    await client.query('BEGIN');
    const { rows: [l] } = await client.query(`SELECT * FROM community_listings WHERE id = $1 AND type = 'event' AND approval_status = 'approved' FOR UPDATE`, [id]);
    if (!l || !l.rsvp_open) throw new UserError('Registration is not open for this event.');
    if (l.event_date && l.event_date < new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10)) throw new UserError('This event is over.');
    let profiles = [];
    if (l.is_meet) { // bride and groom meet: the chosen profiles are printed in the booklet
      const ask = [].concat(req.body.profile_ids || []).map(int).filter(Boolean);
      profiles = (await client.query(`SELECT id FROM matrimony_profiles WHERE user_id = $1 AND id = ANY($2) AND approval_status = 'approved'`, [req.user.id, ask])).rows.map((r) => r.id);
      if (!profiles.length) throw new UserError('Please choose at least one approved matrimony profile.');
    }
    if (l.seats) {
      const { rows: [c] } = await client.query('SELECT COALESCE(SUM(people),0)::int AS n FROM event_rsvps WHERE listing_id = $1 AND user_id <> $2', [id, req.user.id]);
      if (c.n + people > l.seats) throw new UserError(c.n >= l.seats ? 'All seats are taken.' : `Only ${l.seats - c.n} seats are left.`);
    }
    ({ rows: [pass] } = await client.query(`INSERT INTO event_rsvps (listing_id, user_id, people, profile_ids, code) VALUES ($1,$2,$3,$4,$5)
      ON CONFLICT (listing_id, user_id) DO UPDATE SET people = $3, profile_ids = $4 RETURNING code, people`, [id, req.user.id, people, profiles, crypto.randomBytes(5).toString('hex').toUpperCase()]));
    await client.query('COMMIT');
  } catch (e) { await client.query('ROLLBACK'); throw e; } finally { client.release(); }
  res.json({ message: 'You are registered. Show the pass at the entrance.', ...pass });
}));
router.delete('/events/:id/rsvp', h(async (req, res) => {
  await pool.query('DELETE FROM event_rsvps WHERE listing_id = $1 AND user_id = $2 AND checked_in_at IS NULL', [idParam(req.params.id), req.user.id]);
  res.json({ message: 'Registration cancelled.' });
}));

// ---------- Calendar: tithi for each day, festivals and events ----------
router.get('/calendar', h(async (req, res) => {
  const m = /^(20\d\d)-(0[1-9]|1[0-2])$/.exec(req.query.month || '');
  if (!m) throw new UserError('Please choose a month.');
  const days = new Date(Date.UTC(m[1], m[2], 0)).getUTCDate(), out = [];
  for (let d = 1; d <= days; d++) { const date = `${m[0]}-${String(d).padStart(2, '0')}`; out.push({ date, ...tithiAt(new Date(`${date}T06:30:00+05:30`)) }); } // about sunrise
  const { rows } = await pool.query(`SELECT l.id, l.type, l.title, l.event_date FROM community_listings l WHERE l.type IN ('festival','event') AND ${SHOWN} AND TO_CHAR(l.event_date, 'YYYY-MM') = $1 ORDER BY l.event_date`, [m[0]]);
  res.json({ days: out, items: rows });
}));

// ---------- Blood donors: only people who chose to be listed ----------
router.get('/donors', h(async (req, res) => {
  const q = req.query, where = [`u.is_donor`, `u.approval_status = 'approved'`], params = [];
  const add = (sql, v) => { params.push(v); where.push(sql.replace('?', `$${params.length}`)); };
  if (text(q.group, 5)) add('u.blood_group = ?', text(q.group, 5));
  if (int(q.state_id)) add('u.state_id = ?', int(q.state_id));
  if (int(q.district_id)) add('u.district_id = ?', int(q.district_id));
  if (int(q.taluka_id)) add('u.taluka_id = ?', int(q.taluka_id));
  res.json({ items: (await pool.query(`SELECT u.id, u.full_name, u.blood_group, u.mobile_number, u.village, t.name AS taluka_name, d.name AS district_name FROM users u
    LEFT JOIN talukas t ON t.id=u.taluka_id LEFT JOIN districts d ON d.id=u.district_id WHERE ${where.join(' AND ')} ORDER BY t.name, u.full_name LIMIT 200`, params)).rows });
}));

// ---------- Birthdays ----------
router.get('/birthdays', h(async (req, res) => {
  const now = Date.now() + 5.5 * 3600e3, days = Array.from({ length: 15 }, (_, i) => new Date(now + i * 864e5).toISOString().slice(5, 10));
  const { rows } = await pool.query(`SELECT id, full_name, profile_photo_url AS photo, village, birth_md, id = $1 AS me,
      EXISTS (SELECT 1 FROM birthday_wishes w WHERE w.from_id = $1 AND w.to_id = users.id AND w.year = EXTRACT(YEAR FROM NOW())::int) AS wished
    FROM users WHERE approval_status='approved' AND birth_md = ANY($2)`, [req.user.id, days]);
  res.json(rows.map((r) => ({ ...r, in_days: days.indexOf(r.birth_md) })).sort((a, b) => a.in_days - b.in_days));
}));
router.post('/birthdays/:id/wish', h(async (req, res) => {
  const { rows: [t] } = await pool.query(`SELECT id FROM users WHERE id = $1 AND id <> $2 AND approval_status='approved' AND birth_md = TO_CHAR(NOW() AT TIME ZONE 'Asia/Kolkata', 'MM-DD')`, [idParam(req.params.id), req.user.id]);
  if (!t) throw new UserError('It is not their birthday today.');
  const r = await pool.query('INSERT INTO birthday_wishes (from_id, to_id, year) VALUES ($1,$2,EXTRACT(YEAR FROM NOW())::int) ON CONFLICT DO NOTHING RETURNING 1', [req.user.id, t.id]);
  if (r.rowCount) await notify(t.id, `${req.user.full_name} wished you a happy birthday!`, '#/birthdays');
  res.json({ message: 'Your wish was sent.' });
}));

// ---------- Invite leaderboard, this month ----------
router.get('/leaderboard', h(async (req, res) => {
  const month = `u.approval_status='approved' AND u.approved_at >= DATE_TRUNC('month', NOW() AT TIME ZONE 'Asia/Kolkata')`;
  const [people, talukas, mine] = await Promise.all([
    pool.query(`SELECT i.full_name AS name, t.name AS taluka_name, COUNT(*)::int AS n, i.id = $1 AS me FROM users u JOIN users i ON i.id = u.invited_by LEFT JOIN talukas t ON t.id = i.taluka_id
      WHERE ${month} AND i.approval_status='approved' GROUP BY i.id, i.full_name, t.name ORDER BY n DESC, i.full_name LIMIT 10`, [req.user.id]),
    pool.query(`SELECT t.name, COUNT(*)::int AS n FROM users u JOIN talukas t ON t.id = u.taluka_id WHERE ${month} GROUP BY t.name ORDER BY n DESC, t.name LIMIT 10`),
    pool.query(`SELECT COUNT(*)::int AS joined, COUNT(*) FILTER (WHERE approval_status='approved')::int AS approved FROM users WHERE invited_by = $1`, [req.user.id]),
  ]);
  res.json({ people: people.rows, talukas: talukas.rows, mine: mine.rows[0] });
}));

module.exports = router;
module.exports.TYPES = TYPES;
