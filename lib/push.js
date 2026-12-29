// lib/push.js — phone and desktop alerts (Web Push). Keys are created once and kept in the database.
const webpush = require('web-push');
const pool = require('../config/db');
let ready;

function keys() {
  ready ||= (async () => {
    await pool.query(`INSERT INTO app_settings (key, value) VALUES ('vapid', $1) ON CONFLICT (key) DO NOTHING`, [JSON.stringify(webpush.generateVAPIDKeys())]);
    const k = JSON.parse((await pool.query(`SELECT value FROM app_settings WHERE key = 'vapid'`)).rows[0].value);
    webpush.setVapidDetails('https://www.vaishyavaniparivar.com', k.publicKey, k.privateKey);
    return k;
  })();
  ready.catch(() => { ready = null; });
  return ready;
}
// Only the browsers' own push services are allowed, so this can never be pointed at another server
const HOSTS = [/^fcm\.googleapis\.com$/, /^updates\.push\.services\.mozilla\.com$/, /(^|\.)push\.apple\.com$/, /(^|\.)notify\.windows\.com$/];
function allowed(endpoint) {
  try { const u = new URL(endpoint); return u.protocol === 'https:' && !u.port && HOSTS.some((h) => h.test(u.hostname)); } catch (e) { return false; }
}
async function push(userId, { title = 'Vaishya Vani Parivar', body, link }) {
  const { rows } = await pool.query('SELECT * FROM push_subscriptions WHERE user_id = $1', [userId]);
  if (!rows.length) return 0;
  await keys();
  let sent = 0;
  await Promise.all(rows.map(async (s) => {
    try {
      await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, JSON.stringify({ title, body, link }), { TTL: 86400, timeout: 8000 });
      sent++;
    } catch (e) {
      if (e.statusCode === 404 || e.statusCode === 410) await pool.query('DELETE FROM push_subscriptions WHERE id = $1', [s.id]);
      else console.error('Push failed:', e.statusCode || e.message);
    }
  }));
  return sent;
}
module.exports = { keys, allowed, push };
