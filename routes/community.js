// routes/community.js — member directory, events, news, gallery, committee, jobs, etc.
const express = require('express');
const pool = require('../config/db');
const { requireLogin, requireVerified } = require('../middleware/auth');
const { UserError, h, text, int, idParam, paging } = require('../lib/util');
const router = express.Router();
router.use(['/members', '/community'], requireLogin, requireVerified);

const TYPES = ['event', 'news', 'story', 'gallery', 'committee', 'job', 'education', 'temple', 'directory'];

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

// Which sections have something in them (empty ones stay hidden on the site)
router.get('/community', h(async (req, res) => {
  const { rows } = await pool.query(`SELECT type, COUNT(*)::int AS n FROM community_listings WHERE approval_status='approved' GROUP BY type`);
  res.json(Object.fromEntries(rows.map((r) => [r.type, r.n])));
}));
router.get('/community/item/:id', h(async (req, res) => {
  const { rows } = await pool.query(`SELECT id, type, title, description, image_url, meta_line, event_date, location, external_link, created_at
    FROM community_listings WHERE id = $1 AND approval_status = 'approved'`, [idParam(req.params.id)]);
  if (!rows.length) throw new UserError('Not found.', 404);
  res.json(rows[0]);
}));
router.get('/community/:type', h(async (req, res) => {
  if (!TYPES.includes(req.params.type)) throw new UserError('Not found.', 404);
  const { page, size, offset } = paging(req.query);
  // Upcoming events first (soonest at the top), then past ones (newest first)
  const order = req.params.type === 'event'
    ? `(event_date >= CURRENT_DATE) DESC NULLS LAST, CASE WHEN event_date >= CURRENT_DATE THEN event_date END ASC, event_date DESC, id DESC`
    : req.params.type === 'committee' ? 'featured DESC NULLS LAST, id ASC' : 'featured DESC NULLS LAST, id DESC';
  const [list, count] = await Promise.all([
    pool.query(`SELECT id, type, title, description, image_url, meta_line, event_date, location, created_at FROM community_listings
      WHERE type=$1 AND approval_status='approved' ORDER BY ${order} LIMIT ${size} OFFSET ${offset}`, [req.params.type]),
    pool.query(`SELECT COUNT(*)::int AS n FROM community_listings WHERE type=$1 AND approval_status='approved'`, [req.params.type]),
  ]);
  res.json({ items: list.rows, total: count.rows[0].n, page, pages: Math.ceil(count.rows[0].n / size) });
}));

module.exports = router;
module.exports.TYPES = TYPES;
