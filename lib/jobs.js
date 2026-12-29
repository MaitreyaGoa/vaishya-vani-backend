// lib/jobs.js — weekly alerts and event reminders.
// Started by the daily GitHub Action (.github/workflows/daily.yml) and by normal visits.
// Each job is claimed in the database first, so it can never run twice for the same period.
const pool = require('../config/db');
const { push } = require('./push');
const mail = require('./mail');
const { gunaMilan } = require('./horoscope');

const claim = async (name, period) => (await pool.query('INSERT INTO job_runs (name, period) VALUES ($1,$2) ON CONFLICT DO NOTHING RETURNING 1', [name, period])).rows.length > 0;
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

async function newsFor(user, week) {
  let matches = 0;
  for (const me of week.mine.filter((m) => m.user_id === user.id)) {
    matches += week.fresh.filter((p) => p.gender !== me.gender && p.user_id !== user.id && !week.blocks.has(`${user.id}-${p.user_id}`) && !week.blocks.has(`${p.user_id}-${user.id}`)
      && (me.gender === 'Male' ? gunaMilan(me.moon_longitude, p.moon_longitude) : gunaMilan(p.moon_longitude, me.moon_longitude)).total >= 18).length;
  }
  return [matches && plural(matches, 'new match', 'new matches') + ' this week', week.businesses && plural(week.businesses, 'new business', 'new businesses'),
    week.offers && plural(week.offers, 'new offer', 'new offers'), week.events && plural(week.events, 'event', 'events') + ' coming up'].filter(Boolean);
}
async function loadWeek() {
  const live = `mp.approval_status='approved' AND u.approval_status='approved' AND mp.engaged_at IS NULL AND mp.moon_longitude IS NOT NULL`;
  const [mine, blocks, c] = await Promise.all([
    pool.query(`SELECT mp.user_id, mp.gender, mp.moon_longitude, mp.approved_at > NOW() - INTERVAL '7 days' AS fresh FROM matrimony_profiles mp JOIN users u ON u.id = mp.user_id WHERE ${live}`),
    pool.query('SELECT user_id, blocked_id FROM blocks'),
    pool.query(`SELECT (SELECT COUNT(*) FROM business_profiles WHERE approval_status='approved' AND approved_at > NOW() - INTERVAL '7 days')::int AS businesses,
      (SELECT COUNT(*) FROM community_listings WHERE type='offer' AND approval_status='approved' AND created_at > NOW() - INTERVAL '7 days' AND (event_date IS NULL OR event_date >= CURRENT_DATE))::int AS offers,
      (SELECT COUNT(*) FROM community_listings WHERE type='event' AND approval_status='approved' AND event_date BETWEEN CURRENT_DATE AND CURRENT_DATE + 10)::int AS events`),
  ]);
  return { mine: mine.rows, fresh: mine.rows.filter((r) => r.fresh), blocks: new Set(blocks.rows.map((b) => `${b.user_id}-${b.blocked_id}`)), ...c.rows[0] };
}
async function weekly(period) {
  const week = await loadWeek();
  if (await claim('weekly-push', period)) {
    const { rows } = await pool.query(`SELECT DISTINCT u.id, u.full_name FROM users u JOIN push_subscriptions p ON p.user_id = u.id WHERE u.approval_status='approved' AND u.weekly_push`);
    for (const u of rows) { const n = await newsFor(u, week); if (n.length) await push(u.id, { title: n[0], body: n.slice(1).join(', ') || 'Tap to see who matches your horoscope.', link: '#/today' }); }
  }
  if (mail.enabled()) { // Brevo's free plan has a daily limit, so the rest go out on the next day's run
    const { rows } = await pool.query(`SELECT id, full_name, email FROM users WHERE approval_status='approved' AND weekly_email AND email IS NOT NULL AND google_sub IS NOT NULL
      AND (weekly_email_at IS NULL OR weekly_email_at < NOW() - INTERVAL '5 days') ORDER BY weekly_email_at NULLS FIRST LIMIT 250`);
    for (const u of rows) {
      const n = await newsFor(u, week);
      try { if (n.length) await mail.send(u, n[0], n); } catch (e) { console.error('Weekly email stopped:', e.message); break; }
      await pool.query('UPDATE users SET weekly_email_at = NOW() WHERE id = $1', [u.id]);
    }
  }
}
async function reminders() {
  const { rows } = await pool.query(`SELECT r.user_id, l.id, l.title, l.location FROM event_rsvps r JOIN community_listings l ON l.id = r.listing_id
    WHERE l.event_date = (NOW() AT TIME ZONE 'Asia/Kolkata')::date + 1 AND l.approval_status='approved'`);
  for (const r of rows) await push(r.user_id, { title: `Tomorrow: ${r.title}`, body: [r.location, 'Your entry pass is ready.'].filter(Boolean).join('. '), link: `#/item/${r.id}` });
}
let busy = false;
async function runDue(now = new Date()) {
  if (busy) return;
  busy = true;
  try {
    const ist = new Date(now.getTime() + 5.5 * 3600e3), day = ist.getUTCDay(), h = ist.getUTCHours(), date = ist.toISOString().slice(0, 10);
    if (h >= 9 && await claim('reminders', date)) await reminders();
    // Weekend digest: Saturday and Sunday from 9 am
    if ((day === 6 || day === 0) && h >= 9 && await claim('weekly-day', date)) {
      await weekly(new Date(ist.getTime() - (day === 0 ? 864e5 : 0)).toISOString().slice(0, 10));
    }
  } finally { busy = false; }
}
module.exports = { runDue };
