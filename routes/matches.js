// routes/matches.js — horoscope matching, shortlist, profile viewers and the daily page
// Everything here is for verified members only.
const express = require('express');
const pool = require('../config/db');
const { requireLogin, requireVerified } = require('../middleware/auth');
const { UserError, h, text, int, idParam } = require('../lib/util');
const { moonLongitude, describe, gunaMilan, today } = require('../lib/horoscope');
const router = express.Router();
router.use(['/matches', '/horoscope', '/today', '/viewers'], requireLogin, requireVerified);

const { AGE, LIVE, CARD, HIDDEN, myProfile } = require('../lib/live');
const { runDue } = require('../lib/jobs');
const has = (value, list) => String(list).toLowerCase().split(',').map((w) => w.trim()).filter(Boolean).some((w) => String(value || '').toLowerCase().includes(w));
const score = (me, lon) => (me.gender === 'Male' ? gunaMilan(me.moon_longitude, lon) : gunaMilan(lon, me.moon_longitude));

// Runs only when the member taps "Find my matches"
router.post('/matches', h(async (req, res) => {
  const me = await myProfile(req);
  if (!me || me.approval_status !== 'approved') throw new UserError('Your matrimony profile needs admin approval first.', 403);
  if (me.moon_longitude === null) throw new UserError('Please add your date and time of birth to your matrimony profile first.');
  const saved = req.body.list === 'shortlist';
  const params = [req.user.id, me.gender === 'Male' ? 'Female' : 'Male', me.id];
  const where = [LIVE, 'mp.user_id <> $1', 'mp.gender = $2', 'mp.moon_longitude IS NOT NULL',
    saved ? `c.choice = 'shortlist'`
      : `c.choice IS NULL AND NOT EXISTS (SELECT 1 FROM interests i WHERE (i.sender_profile_id = $3 AND i.receiver_profile_id = mp.id) OR (i.sender_profile_id = mp.id AND i.receiver_profile_id = $3))`];
  if (!saved && int(req.body.min_age)) { params.push(int(req.body.min_age)); where.push(`${AGE} >= $${params.length}`); }
  if (!saved && int(req.body.max_age)) { params.push(int(req.body.max_age)); where.push(`${AGE} <= $${params.length}`); }
  const { rows } = await pool.query(`SELECT ${CARD}, mp.moon_longitude, u.state_id, u.district_id, (SELECT d.name FROM districts d WHERE d.id = u.district_id) AS district_name,
      (SELECT COUNT(*)::int FROM daily_answers a JOIN daily_answers b ON b.question_id = a.question_id WHERE a.user_id = $1 AND b.user_id = mp.user_id) AS both_answered,
      (SELECT COUNT(*)::int FROM daily_answers a JOIN daily_answers b ON b.question_id = a.question_id AND b.choice = a.choice WHERE a.user_id = $1 AND b.user_id = mp.user_id) AS same_answers
    FROM matrimony_profiles mp JOIN users u ON u.id = mp.user_id LEFT JOIN match_choices c ON c.profile_id = mp.id AND c.my_profile_id = $3
    WHERE ${where.join(' AND ')}`, params);
  const min = saved ? 0 : Math.min(int(req.body.min_guna) || 18, 36);
  const all = rows.map((r) => {
    const guna = score(me, r.moon_longitude), horoscope = describe(r.moon_longitude);
    const wants = [];
    if (me.pref_min_age || me.pref_max_age) wants.push(r.age >= (me.pref_min_age || 0) && r.age <= (me.pref_max_age || 200));
    if (me.pref_education) wants.push(has(r.education, me.pref_education) || has(r.profession, me.pref_education));
    if (me.pref_place) wants.push([r.current_location, r.native_place, r.district_name].some((x) => has(x, me.pref_place)));
    const fit = wants.filter(Boolean).length;
    for (const k of ['moon_longitude', 'state_id', 'district_id', 'district_name']) delete r[k];
    return { ...r, guna, horoscope, fit, wants: wants.length };
  });
  const items = all.filter((r) => r.guna.total >= min).sort((a, b) => (b.guna.total + b.fit * 3) - (a.guna.total + a.fit * 3) || b.guna.total - a.guna.total || b.same_answers - a.same_answers || a.id - b.id);
  res.json({ checked: all.length, total: items.length, items: items.slice(0, 100), me: describe(me.moon_longitude) });
}));

router.put('/matches/:id', h(async (req, res) => {
  const id = idParam(req.params.id), choice = req.body.choice, me = await myProfile(req);
  if (!me) throw new UserError('Please add a matrimony profile first.', 403);
  if (choice === null) await pool.query('DELETE FROM match_choices WHERE my_profile_id = $1 AND profile_id = $2', [me.id, id]);
  else if (['shortlist', 'skip'].includes(choice)) {
    const ok = await pool.query(`INSERT INTO match_choices (user_id, profile_id, choice, my_profile_id)
      SELECT $1, mp.id, $3, $4 FROM matrimony_profiles mp JOIN users u ON u.id = mp.user_id WHERE mp.id = $2 AND ${LIVE} AND mp.user_id <> $1
      ON CONFLICT (my_profile_id, profile_id) DO UPDATE SET choice = $3, created_at = NOW()`, [req.user.id, id, choice, me.id]);
    if (!ok.rowCount) throw new UserError('Profile not found.', 404);
  } else throw new UserError('Please choose shortlist or skip.');
  res.json({ message: choice === 'shortlist' ? 'Saved to your shortlist.' : 'Done.' });
}));
router.post('/matches/reset', h(async (req, res) => {
  const me = await myProfile(req);
  const r = await pool.query(`DELETE FROM match_choices WHERE my_profile_id = $1 AND choice = 'skip'`, [me?.id || 0]);
  res.json({ message: 'Skipped profiles are back.', count: r.rowCount });
}));

// Check any two horoscopes. Nothing entered here is stored.
router.post('/horoscope/check', h(async (req, res) => {
  const read = (p, who) => {
    const d = text(p?.date, 10), t = text(p?.time, 5);
    const lon = /^\d{4}-\d{2}-\d{2}$/.test(d || '') && /^([01]\d|2[0-3]):[0-5]\d$/.test(t || '') ? moonLongitude(d, t) : null;
    if (lon === null) throw new UserError(`Please enter the ${who}'s date and time of birth.`);
    return lon;
  };
  const g = read(req.body.groom, 'groom'), b = read(req.body.bride, 'bride');
  res.json({ groom: describe(g), bride: describe(b), guna: gunaMilan(g, b) });
}));

router.get('/viewers', h(async (req, res) => {
  const me = await myProfile(req);
  if (!me) return res.json({ total: 0, items: [] });
  const [count, list] = await Promise.all([
    pool.query('SELECT COUNT(*)::int AS n FROM profile_views WHERE profile_id = $1', [me.id]),
    pool.query(`SELECT ${CARD}, v.viewed_at FROM profile_views v JOIN matrimony_profiles mp ON mp.user_id = v.viewer_id JOIN users u ON u.id = mp.user_id
      WHERE v.profile_id = $2 AND ${LIVE} ORDER BY v.viewed_at DESC LIMIT 50`, [req.user.id, me.id]),
  ]);
  res.json({ total: count.rows[0].n, items: list.rows });
}));

// ---------- Daily page ----------
// One question a day; the last 7 days stay open so weekly visitors can catch up.
const DAY = `((NOW() AT TIME ZONE 'Asia/Kolkata')::date - DATE '2026-01-01')`;
const WEEK = `SELECT q.id, q.question, q.option_a, q.option_b, x.ago FROM
  (SELECT ago, (${DAY} - ago) % (SELECT GREATEST(COUNT(*),1) FROM daily_questions) AS pos FROM generate_series(0,6) ago) x
  JOIN (SELECT *, ROW_NUMBER() OVER (ORDER BY id) - 1 AS pos FROM daily_questions) q ON q.pos = x.pos`;
const RESULT = `(SELECT COUNT(*) FROM daily_answers a WHERE a.question_id = w.id AND a.choice = 'a')::int AS a_count,
  (SELECT COUNT(*) FROM daily_answers a WHERE a.question_id = w.id AND a.choice = 'b')::int AS b_count`;

router.get('/today', h(async (req, res) => {
  const u = req.user;
  // A new "visit" starts after 6 hours away; "new for you" is counted from the visit before it
  await pool.query(`UPDATE users SET previous_visit_at = last_visit_at, last_visit_at = NOW()
    WHERE id = $1 AND (last_visit_at IS NULL OR last_visit_at < NOW() - INTERVAL '6 hours')`, [u.id]);
  const me = await myProfile(req), other = me ? (me.gender === 'Male' ? 'Female' : 'Male') : null;
  const since = `COALESCE((SELECT previous_visit_at FROM users WHERE id = $1), NOW() - INTERVAL '7 days')`;
  const [qs, fresh, waiting, places, invites] = await Promise.all([
    pool.query(`SELECT DISTINCT ON (w.id) w.*, (SELECT choice FROM daily_answers WHERE user_id = $1 AND question_id = w.id) AS mine, ${RESULT} FROM (${WEEK}) w ORDER BY w.id, w.ago`, [u.id]),
    pool.query(`SELECT
      (SELECT COUNT(*) FROM matrimony_profiles mp JOIN users u ON u.id = mp.user_id WHERE ${LIVE} AND mp.user_id <> $1 AND mp.approved_at > ${since} AND ($2::text IS NULL OR mp.gender = $2))::int AS profiles,
      (SELECT COUNT(*) FROM business_profiles b JOIN users u ON u.id = b.user_id WHERE b.approval_status='approved' AND u.approval_status='approved' AND b.approved_at > ${since})::int AS businesses,
      (SELECT COUNT(*) FROM community_listings WHERE approval_status='approved' AND created_at > ${since})::int AS updates,
      (SELECT COUNT(*) FROM users WHERE approval_status='approved' AND approved_at > ${since} AND id <> $1)::int AS members`, [u.id, other]),
    pool.query(`SELECT (SELECT COUNT(*) FROM interests i JOIN matrimony_profiles mp ON mp.id = i.sender_profile_id JOIN users u ON u.id = mp.user_id
        WHERE i.receiver_id = $1 AND i.status='pending' AND ${LIVE})::int AS interests,
      (SELECT COUNT(*) FROM profile_views v WHERE v.profile_id = $2)::int AS views,
      (SELECT COUNT(*) FROM match_choices WHERE user_id = $1 AND choice='shortlist')::int AS shortlist,
      (SELECT COUNT(*) FROM messages m JOIN interests i ON i.id = m.interest_id WHERE m.read_at IS NULL AND m.sender_id <> $1 AND (i.sender_id = $1 OR i.receiver_id = $1) AND i.status='accepted')::int AS chats`, [u.id, me?.id || null]),
    pool.query(`SELECT t.id, t.name, COUNT(*)::int AS members FROM users u JOIN talukas t ON t.id = u.taluka_id WHERE u.approval_status='approved'
      GROUP BY t.id, t.name ORDER BY members DESC, t.name LIMIT 5`),
    pool.query(`SELECT COUNT(*)::int AS joined, COUNT(*) FILTER (WHERE approval_status='approved')::int AS approved FROM users WHERE invited_by = $1`, [u.id]),
  ]);
  const questions = qs.rows.sort((a, b) => a.ago - b.ago).map((q) => { if (!q.mine) { delete q.a_count; delete q.b_count; } return q; });
  runDue().catch((e) => console.error('Jobs:', e.message));
  const { rows: birthdays } = await pool.query(`SELECT id, full_name, id = $1 AS me, EXISTS (SELECT 1 FROM birthday_wishes w WHERE w.from_id = $1 AND w.to_id = users.id AND w.year = EXTRACT(YEAR FROM NOW())::int) AS wished
    FROM users WHERE approval_status='approved' AND birth_md = TO_CHAR(NOW() AT TIME ZONE 'Asia/Kolkata', 'MM-DD') ORDER BY full_name LIMIT 20`, [u.id]);
  const { rows: [star] } = await pool.query(`SELECT b.id, b.business_name, b.category, b.city, b.logo_image_url FROM business_profiles b JOIN users u ON u.id = b.user_id
    WHERE b.spotlight_until >= CURRENT_DATE AND b.approval_status='approved' AND u.approval_status='approved' ORDER BY b.spotlight_until DESC LIMIT 1`);
  res.json({ birthdays, star: star || null, sky: today(me?.moon_longitude ?? null), questions, fresh: fresh.rows[0], waiting: waiting.rows[0], talukas: places.rows, invites: invites.rows[0] });
}));

router.post('/today/answer', h(async (req, res) => {
  const id = idParam(req.body.question_id), choice = req.body.choice;
  if (!['a', 'b'].includes(choice)) throw new UserError('Please choose an answer.');
  const open = await pool.query(`SELECT 1 FROM (${WEEK}) w WHERE w.id = $1`, [id]);
  if (!open.rows.length) throw new UserError('This question has closed.');
  await pool.query('INSERT INTO daily_answers (user_id, question_id, choice) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING', [req.user.id, id, choice]);
  const { rows: [r] } = await pool.query(`SELECT ${RESULT}, (SELECT choice FROM daily_answers WHERE user_id = $2 AND question_id = $1) AS mine FROM (SELECT $1::int AS id) w`, [id, req.user.id]);
  res.json(r);
}));

module.exports = router;
