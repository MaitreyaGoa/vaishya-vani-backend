// routes/business.js — business directory and promotion form (verified members only)
const express = require('express');
const pool = require('../config/db');
const { requireLogin, requireVerified } = require('../middleware/auth');
const { upload, store, remove } = require('../middleware/upload');
const { UserError, h, text, int, idParam, paging } = require('../lib/util');
const forms = require('../lib/forms');
const router = express.Router();
router.use(['/businesses', '/me/businesses'], requireLogin, requireVerified);

const MAX_PHOTOS = 5, MAX_BUSINESSES = 5;
const LIVE = `b.approval_status = 'approved' AND u.approval_status = 'approved'`;
const JOINS = `FROM business_profiles b JOIN users u ON u.id = b.user_id
  LEFT JOIN states s ON s.id = b.state_id LEFT JOIN districts d ON d.id = b.district_id LEFT JOIN talukas t ON t.id = b.taluka_id`;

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
    pool.query(`SELECT b.id, b.business_name, b.category, b.city, b.description, b.logo_image_url, b.featured, d.name AS district_name, s.name AS state_name
      ${JOINS} ${w} ORDER BY b.featured DESC NULLS LAST, b.approved_at DESC NULLS LAST, b.id DESC LIMIT ${size} OFFSET ${offset}`, params),
    pool.query(`SELECT COUNT(*)::int AS n ${JOINS} ${w}`, params),
    pool.query(`SELECT DISTINCT b.category ${JOINS} WHERE ${LIVE} AND b.category IS NOT NULL ORDER BY 1`),
  ]);
  res.json({ items: list.rows, total: count.rows[0].n, page, pages: Math.ceil(count.rows[0].n / size), categories: cats.rows.map((r) => r.category) });
}));

router.get('/businesses/:id', h(async (req, res) => {
  const { rows: [b] } = await pool.query(
    `SELECT b.id, b.business_name, b.category, b.description, b.contact_number, b.address, b.city, b.website_url, b.social_links, b.logo_image_url,
       b.featured, b.approval_status, u.full_name AS owner_name, s.name AS state_name, d.name AS district_name, t.name AS taluka_name, b.user_id = $2 AS mine,
       COALESCE((SELECT json_agg(p.url ORDER BY p.id) FROM business_photos p WHERE p.business_id = b.id), '[]') AS photos
     ${JOINS} WHERE b.id = $1 AND (${LIVE} OR b.user_id = $2)`, [idParam(req.params.id), req.user.id]);
  if (!b) throw new UserError('Business not found.', 404);
  res.json(b);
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
