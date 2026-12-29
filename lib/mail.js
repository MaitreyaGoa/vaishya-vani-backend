// lib/mail.js — weekly email through Brevo's web API (Render's free plan blocks normal SMTP email).
// Works once BREVO_API_KEY and EMAIL_FROM are set in Render. Without them, nothing is sent.
const crypto = require('crypto');
const API = process.env.PUBLIC_API_URL || 'https://vaishya-vani-backend.onrender.com';
const enabled = () => !!(process.env.BREVO_API_KEY && process.env.EMAIL_FROM);
const sign = (id) => crypto.createHmac('sha256', process.env.JWT_SECRET).update('unsubscribe:' + id).digest('hex').slice(0, 32);
const stopLink = (id) => `${API}/api/unsubscribe?u=${id}&s=${sign(id)}`;
const checkStop = (id, s) => { const a = Buffer.from(sign(id)), b = Buffer.from(String(s || '')); return a.length === b.length && crypto.timingSafeEqual(a, b); };
const esc = (v) => String(v).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

async function send(user, subject, lines) {
  const site = 'https://www.vaishyavaniparivar.com/';
  const html = `<div style="font:16px/1.6 Arial,sans-serif;max-width:520px;margin:auto;color:#22140f"><h2 style="color:#6d1a26">Vaishya Vani Parivar</h2>
<p>Namaskar ${esc(user.full_name.split(' ')[0])},</p>${lines.map((l) => `<p>${esc(l)}</p>`).join('')}
<p><a href="${site}" style="background:#6d1a26;color:#fff;padding:12px 24px;border-radius:99px;text-decoration:none;display:inline-block">Open the website</a></p>
<p style="font-size:13px;color:#6a564b">You get this once a week. <a href="${stopLink(user.id)}">Stop these emails</a></p></div>`;
  const r = await fetch('https://api.brevo.com/v3/smtp/email', { method: 'POST', signal: AbortSignal.timeout(10000),
    headers: { 'api-key': process.env.BREVO_API_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({ sender: { name: 'Vaishya Vani Parivar', email: process.env.EMAIL_FROM }, to: [{ email: user.email, name: user.full_name }], subject, htmlContent: html }) });
  if (!r.ok) throw new Error('Brevo ' + r.status);
}
module.exports = { enabled, send, checkStop };
