// routes/business.js — business directory and promotion form (verified members only)
const express = require('express');
const pool = require('../config/db');
const { requireLogin, requireVerified } = require('../middleware/auth');
const { upload, store, remove } = require('../middleware/upload');
const { UserError, h, text, required, int, idParam, paging, notify } = require('../lib/util');
const forms = require('../lib/forms');
const router = express.Router();
router.use(['/businesses', '/me/businesses'], requireLogin, requireVerified);

const MAX_PHOTOS = 5, MAX_BUSINESSES = 5;
const LIVE = `b.approval_status = 'approved' AND u.approval_status = 'approved'`;
const JOINS = `FROM business_profiles b JOIN users u ON u.id = b.user_id
  LEFT JOIN states s ON s.id = b.state_id LEFT JOIN districts d ON d.id = b.district_id LEFT JOIN talukas t ON t.id = b.taluka_id`;

const RATING = `(SELECT ROUND(AVG(stars), 1)::float FROM business_reviews r WHERE r.business_id = b.id) AS rating, (SELECT COUNT(*) FROM business_reviews r WHERE r.business_id = b.id)::int AS reviews`;
const hit = (id, kind) => pool.query(`INSERT INTO business_hits (business_id, day, kind, n) VALUES ($1, (NOW() AT TIME ZONE 'Asia/Kolkata')::date, $2, 1)
  ON CONFLICT (business_id, day, kind) DO UPDATE SET n = business_hits.n + 1`, [id, kind]);
const live = async (id) => { const { rows: [b] } = await pool.query(`SELECT b.id, b.user_id, b.business_name ${JOINS} WHERE b.id = $1 AND ${LIVE}`, [id]); if (!b) throw new UserError('Business not found.', 404); return b; };

router.get('/businesses', h(async (req, res) => {
  const q = req.query, { page, size, offset } = paging(q);
  const where = [LIVE], params = [];
  const add = (sql, v) => { params.push(v); where.push(sql.replace(/\?/g, `$${params.length}`)); };
  if (text(q.q)) add('(b.business_name ILIKE ? OR b.description ILIKE ? OR b.category ILIKE ? OR b.city ILIKE ?)', `%${text(q.q, 60)}%`);
  if (text(q.category)) add('b.category = ?', text(q.category, 100));
  if (int(q.state_id)) add('b.state_id = ?', int(q.state_id));
  if (int(q.district_id)) add('b.district_id = ?', int(q.district_id));
  const w = 'WHERE ' + where.join(' AND ');
  const [list, count, cats] = await Promise.all([
    pool.query(`SELECT b.id, b.business_name, b.category, b.city, b.description, b.logo_image_url, b.featured, COALESCE(b.spotlight_until >= CURRENT_DATE, FALSE) AS spotlight, d.name AS district_name, s.name AS state_name, ${RATING}
      ${JOINS} ${w} ORDER BY COALESCE(b.spotlight_until >= CURRENT_DATE, FALSE) DESC, b.featured DESC NULLS LAST, b.approved_at DESC NULLS LAST, b.id DESC LIMIT ${size} OFFSET ${offset}`, params),
    pool.query(`SELECT COUNT(*)::int AS n ${JOINS} ${w}`, params),
    pool.query(`SELECT DISTINCT b.category ${JOINS} WHERE ${LIVE} AND b.category IS NOT NULL ORDER BY 1`),
  ]);
  res.json({ items: list.rows, total: count.rows[0].n, page, pages: Math.ceil(count.rows[0].n / size), categories: cats.rows.map((r) => r.category) });
}));

router.get('/businesses/:id', h(async (req, res) => {
  const { rows: [b] } = await pool.query(
    `SELECT b.id, b.business_name, b.category, b.description, b.contact_number, b.address, b.city, b.website_url, b.social_links, b.logo_image_url,
       b.featured, COALESCE(b.spotlight_until >= CURRENT_DATE, FALSE) AS spotlight, b.approval_status, u.full_name AS owner_name, s.name AS state_name, d.name AS district_name, t.name AS taluka_name, b.user_id = $2 AS mine, ${RATING},
       COALESCE((SELECT json_agg(p.url ORDER BY p.id) FROM business_photos p WHERE p.business_id = b.id), '[]') AS photos
     ${JOINS} WHERE b.id = $1 AND (${LIVE} OR b.user_id = $2)`, [idParam(req.params.id), req.user.id]);
  if (!b) throw new UserError('Business not found.', 404);
  const [list, offers] = await Promise.all([
    pool.query(`SELECT r.id, r.stars, r.body, r.created_at, u.full_name AS name, r.user_id = $2 AS mine FROM business_reviews r JOIN users u ON u.id = r.user_id
      WHERE r.business_id = $1 AND u.approval_status='approved' ORDER BY r.id DESC LIMIT 50`, [b.id, req.user.id]),
    pool.query(`SELECT id, title, description, meta_line, event_date FROM community_listings WHERE type='offer' AND business_id = $1 AND approval_status='approved' AND (event_date IS NULL OR event_date >= CURRENT_DATE) ORDER BY id DESC`, [b.id]),
    b.mine ? null : hit(b.id, 'view'),
  ]);
  res.json({ ...b, review_list: list.rows, offers: offers.rows });
}));
router.post('/businesses/:id/hit', h(async (req, res) => {
  if (!['call', 'whatsapp'].includes(req.body.kind)) throw new UserError('Not found.', 404);
  const b = await live(idParam(req.params.id));
  if (b.user_id !== req.user.id) await hit(b.id, req.body.kind);
  res.status(204).end();
}));
router.post('/businesses/:id/reviews', h(async (req, res) => {
  const b = await live(idParam(req.params.id)), stars = int(req.body.stars);
  if (!stars || stars > 5) throw new UserError('Please choose 1 to 5 stars.');
  if (b.user_id === req.user.id) throw new UserError('You cannot review your own business.');
  const r = await pool.query(`INSERT INTO business_reviews (business_id, user_id, stars, body) VALUES ($1,$2,$3,$4)
    ON CONFLICT (business_id, user_id) DO UPDATE SET stars = $3, body = $4, created_at = NOW() RETURNING (xmax = 0) AS added`, [b.id, req.user.id, stars, text(req.body.body, 600)]);
  if (r.rows[0].added) await notify(b.user_id, `${req.user.full_name} gave ${b.business_name} ${stars} star${stars > 1 ? 's' : ''}.`, `#/business/${b.id}`);
  res.json({ message: 'Thank you for your review.' });
}));
router.delete('/businesses/:id/reviews', h(async (req, res) => {
  await pool.query('DELETE FROM business_reviews WHERE business_id = $1 AND user_id = $2', [idParam(req.params.id), req.user.id]);
  res.json({ message: 'Review removed.' });
}));
router.post('/businesses/:id/enquiries', h(async (req, res) => {
  const b = await live(idParam(req.params.id)), message = required(req.body.message, 'A message', 1000);
  if (b.user_id === req.user.id) throw new UserError('This is your own business.');
  const { rows: [c] } = await pool.query(`SELECT COUNT(*)::int AS n FROM business_enquiries WHERE user_id = $1 AND created_at > NOW() - INTERVAL '1 day'`, [req.user.id]);
  if (c.n >= 15) throw new UserError('You have sent many enquiries today. Please try tomorrow.', 429);
  await pool.query('INSERT INTO business_enquiries (business_id, user_id, message) VALUES ($1,$2,$3)', [b.id, req.user.id, message]);
  await notify(b.user_id, `New enquiry for ${b.business_name} from ${req.user.full_name}.`, '#/business/desk');
  res.status(201).json({ message: 'Sent. The owner can now call you back.' });
}));

// Owner's page: counts for 30 days and all enquiries
router.get('/me/businesses/desk', h(async (req, res) => {
  const [list, enquiries] = await Promise.all([
    pool.query(`SELECT b.id, b.business_name, b.approval_status, b.logo_image_url, ${RATING}, ${['view', 'call', 'whatsapp'].map((k) => `COALESCE((SELECT SUM(n) FROM business_hits h WHERE h.business_id = b.id AND h.kind = '${k}' AND h.day > CURRENT_DATE - 30), 0)::int AS ${k}s`).join(', ')}
      FROM business_profiles b WHERE b.user_id = $1 ORDER BY b.id`, [req.user.id]),
    pool.query(`SELECT e.id, e.message, e.created_at, e.is_read, u.full_name, u.mobile_number, b.business_name FROM business_enquiries e JOIN business_profiles b ON b.id = e.business_id JOIN users u ON u.id = e.user_id
      WHERE b.user_id = $1 ORDER BY e.id DESC LIMIT 200`, [req.user.id]),
  ]);
  await pool.query('UPDATE business_enquiries e SET is_read = TRUE FROM business_profiles b WHERE b.id = e.business_id AND b.user_id = $1 AND NOT e.is_read', [req.user.id]);
  res.json({ businesses: list.rows, enquiries: enquiries.rows });
}));

// ---------- My businesses ----------
const files = upload.fields([{ name: 'logo', maxCount: 1 }, { name: 'photos', maxCount: MAX_PHOTOS }]);

async function save(req, res) {
  const b = req.body, id = req.params.id ? idParam(req.params.id) : null;
  let old = null;
  if (id) {
    ({ rows: [old] } = await pool.query('SELECT * FROM business_profiles WHERE id = $1 AND user_id = $2', [id, req.user.id]));
    if (!old) throw new UserError('Business not found.', 404);
  } else {
    const { rows: [c] } = await pool.query('SELECT COUNT(*)::int AS n FROM business_profiles WHERE user_id = $1', [req.user.id]);
    if (c.n >= MAX_BUSINESSES) throw new UserError(`You can list up to ${MAX_BUSINESSES} businesses.`);
  }
  const values = await forms.business(b, true);
  const logo = req.files?.logo?.[0], photos = req.files?.photos || [];
  if (!old && !logo && !photos.length) throw new UserError('Please add a logo or at least one picture.');

  const stale = [];
  if (logo) {
    const s = await store(logo, 'business-logos');
    values.logo_image_url = s.url; values.logo_image_public_id = s.public_id; stale.push(old?.logo_image_public_id);
  }
  const stored = [];
  for (const p of photos) stored.push(await store(p, 'business-photos'));

  const cols = Object.keys(values), params = Object.values(values);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    let bid = id;
    if (old) {
      await client.query(`UPDATE business_profiles SET ${cols.map((c, i) => `${c}=$${i + 1}`).join(', ')},
        approval_status='pending', rejection_reason=NULL, updated_at=NOW() WHERE id=$${cols.length + 1}`, [...params, id]);
    } else {
      ({ rows: [{ id: bid }] } = await client.query(`INSERT INTO business_profiles (${cols.join(', ')}, user_id)
        VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')}, $${cols.length + 1}) RETURNING id`, [...params, req.user.id]));
    }
    if (stored.length) { // new pictures replace the earlier set
      const gone = await client.query('DELETE FROM business_photos WHERE business_id = $1 RETURNING public_id', [bid]);
      stale.push(...gone.rows.map((r) => r.public_id));
      for (const s of stored) await client.query('INSERT INTO business_photos (business_id, url, public_id) VALUES ($1,$2,$3)', [bid, s.url, s.public_id]);
    }
    await client.query('UPDATE users SET business_opt_in = TRUE WHERE id = $1', [req.user.id]);
    await client.query('COMMIT');
  } catch (e) { await client.query('ROLLBACK'); throw e; } finally { client.release(); }
  await remove(stale);
  res.json({ message: 'Business sent for admin approval.' });
}
router.post('/me/businesses', files, h(save));
router.put('/me/businesses/:id', files, h(save));

router.delete('/me/businesses/:id', h(async (req, res) => {
  const id = idParam(req.params.id);
  const { rows: photos } = await pool.query(
    `SELECT p.public_id FROM business_photos p JOIN business_profiles b ON b.id = p.business_id WHERE b.id = $1 AND b.user_id = $2`, [id, req.user.id]);
  const { rows } = await pool.query('DELETE FROM business_profiles WHERE id = $1 AND user_id = $2 RETURNING logo_image_public_id', [id, req.user.id]);
  if (!rows.length) throw new UserError('Business not found.', 404);
  await remove([rows[0].logo_image_public_id, ...photos.map((p) => p.public_id)]);
  res.json({ message: 'Business removed.' });
}));

module.exports = router;
