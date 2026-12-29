// routes/public.js — the only data visible without signing in
const express = require('express');
const pool = require('../config/db');
const { h, idParam } = require('../lib/util');
const router = express.Router();

router.get('/health', h(async (req, res) => { await pool.query('SELECT 1'); res.json({ status: 'ok' }); }));
router.get('/states', h(async (req, res) => {
  res.json((await pool.query('SELECT id, name FROM states ORDER BY is_priority_state DESC, name')).rows);
}));
router.get('/districts/:id', h(async (req, res) => {
  res.json((await pool.query('SELECT id, name FROM districts WHERE state_id = $1 ORDER BY name', [idParam(req.params.id)])).rows);
}));
router.get('/talukas/:id', h(async (req, res) => {
  res.json((await pool.query('SELECT id, name FROM talukas WHERE district_id = $1 ORDER BY name', [idParam(req.params.id)])).rows);
}));

// Home page: business names only (no phone, address or owner) and the visit counter
router.get('/home', h(async (req, res) => {
  const [biz, visits] = await Promise.all([
    pool.query(`SELECT b.id, b.business_name, b.category, b.city, b.logo_image_url, b.featured, COALESCE(b.spotlight_until >= CURRENT_DATE, FALSE) AS spotlight
                FROM business_profiles b JOIN users u ON u.id = b.user_id
                WHERE b.approval_status = 'approved' AND u.approval_status = 'approved'
                ORDER BY COALESCE(b.spotlight_until >= CURRENT_DATE, FALSE) DESC, b.featured DESC NULLS LAST, b.approved_at DESC NULLS LAST, b.id DESC LIMIT 8`),
    pool.query(`SELECT COALESCE(SUM(visits) FILTER (WHERE visit_date = d.t),0)::int AS today,
                       COALESCE(SUM(visits) FILTER (WHERE visit_date > d.t - 7),0)::int AS week,
                       COALESCE(SUM(visits) FILTER (WHERE visit_date > d.t - 30),0)::int AS month,
                       COALESCE(SUM(visits),0)::int AS total
                FROM site_visits, (SELECT (NOW() AT TIME ZONE 'Asia/Kolkata')::date AS t) d`),
  ]);
  res.json({ businesses: biz.rows, visits: visits.rows[0] });
}));
router.post('/visit', h(async (req, res) => {
  await pool.query(`INSERT INTO site_visits (visit_date, visits) VALUES ((NOW() AT TIME ZONE 'Asia/Kolkata')::date, 1)
                    ON CONFLICT (visit_date) DO UPDATE SET visits = site_visits.visits + 1`);
  res.status(204).end();
}));

module.exports = router;
