// lib/util.js — small helpers shared by all routes
const pool = require('../config/db');

// An error whose message is safe to show to the person
class UserError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

// Wrap async routes so a failure returns an error instead of crashing the server
const h = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

// Trimmed text or null
function text(value, max = 200) {
  if (value === undefined || value === null) return null;
  const s = String(value).trim().slice(0, max);
  return s || null;
}

function required(value, label, max) {
  const s = text(value, max);
  if (!s) throw new UserError(`${label} is required.`);
  return s;
}

// Positive whole number or null (used for ids and pages)
function int(value) {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 && n <= 2147483647 ? n : null;
}

function idParam(value) {
  const n = int(value);
  if (!n) throw new UserError('Not found.', 404);
  return n;
}

// 10-digit Indian mobile number; accepts +91, 0, spaces and dashes in front/between
function mobile(value, label = 'Mobile number', isRequired = true) {
  const raw = text(value, 25);
  if (!raw) {
    if (isRequired) throw new UserError(`${label} is required.`);
    return null;
  }
  const digits = raw.replace(/\D/g, '').replace(/^(91|0)(?=\d{10}$)/, '');
  if (!/^[6-9]\d{9}$/.test(digits)) throw new UserError(`${label} must be a valid 10-digit mobile number.`);
  return digits;
}

// Only http(s) links are stored, so a link can never run script
function webLink(value) {
  let s = text(value, 300);
  if (!s) return null;
  if (!/^[a-z][a-z0-9+.-]*:/i.test(s)) s = 'https://' + s;
  try {
    const u = new URL(s);
    if (u.protocol === 'http:' || u.protocol === 'https:') return u.href;
  } catch (e) { /* handled below */ }
  throw new UserError('Please enter a valid website link.');
}

const truthy = (v) => v === true || v === 'true' || v === 'on' || v === '1';

function paging(query, size = 12) {
  const page = Math.min(int(query.page) || 1, 100000);
  return { page, size, offset: (page - 1) * size };
}

// Check that state > district > taluka really belong together
async function location(body) {
  const state_id = int(body.state_id);
  const district_id = int(body.district_id);
  const taluka_id = int(body.taluka_id);
  if (!state_id || !district_id) throw new UserError('Please choose your state and district.');
  const d = await pool.query('SELECT 1 FROM districts WHERE id = $1 AND state_id = $2', [district_id, state_id]);
  if (!d.rows.length) throw new UserError('That district does not match the state.');
  const all = await pool.query('SELECT id FROM talukas WHERE district_id = $1', [district_id]);
  if (all.rows.length && !all.rows.some((t) => t.id === taluka_id)) throw new UserError('Please choose your taluka.');
  return { state_id, district_id, taluka_id: all.rows.length ? taluka_id : null };
}

async function notify(userId, message, link) {
  try {
    await pool.query('INSERT INTO notifications (user_id, message, link) VALUES ($1,$2,$3)', [userId, message, link || null]);
  } catch (e) { console.error('Notification failed:', e.message); }
  require('./push').push(userId, { body: message, link }).catch((e) => console.error('Push failed:', e.message)); // also to the phone, if switched on
}

module.exports = { UserError, h, text, required, int, idParam, mobile, webLink, truthy, paging, location, notify };
