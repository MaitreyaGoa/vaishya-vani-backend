// lib/live.js — shared SQL pieces for matrimony. In every query here $1 is the signed-in user's id.
const pool = require('../config/db');
const { int, UserError } = require('./util');

const AGE = `COALESCE(DATE_PART('year', AGE(mp.date_of_birth))::int, mp.age)`;
const NOT_BLOCKED = `NOT EXISTS (SELECT 1 FROM blocks k WHERE (k.user_id = $1 AND k.blocked_id = u.id) OR (k.user_id = u.id AND k.blocked_id = $1))`;
// Approved profile of an approved member, not engaged, nobody blocked
const LIVE = `mp.approval_status = 'approved' AND u.approval_status = 'approved' AND mp.engaged_at IS NULL AND ${NOT_BLOCKED}`;
const ACCEPTED = `EXISTS (SELECT 1 FROM interests ai WHERE ai.status = 'accepted' AND ((ai.sender_id = $1 AND ai.receiver_profile_id = mp.id) OR (ai.receiver_id = $1 AND ai.sender_profile_id = mp.id)))`;
// With "blur my photos" on, only an already blurred copy ever leaves the server
const HIDDEN = `(COALESCE(mp.blur_photos, FALSE) AND mp.user_id <> $1 AND NOT ${ACCEPTED})`;
const PHOTO = `CASE WHEN ${HIDDEN} THEN mp.photo_blur_url ELSE mp.profile_photo_url END AS photo, ${HIDDEN} AS photo_hidden`;
const CARD = `mp.id, COALESCE(mp.candidate_name, u.full_name) AS name, ${AGE} AS age, mp.gender, mp.height, mp.education, mp.profession,
  mp.native_place, mp.current_location, mp.manglik, ${PHOTO}`;

// Which of my profiles is in use: the one asked for ("as"), else the first live one, else the first
async function myProfile(req) {
  const { rows } = await pool.query(`SELECT * FROM matrimony_profiles WHERE user_id = $1 ORDER BY (approval_status = 'approved' AND engaged_at IS NULL) DESC, id`, [req.user.id]);
  const as = int(req.query.as) || int(req.body?.as);
  if (!as) return rows[0] || null;
  const mine = rows.find((r) => r.id === as);
  if (!mine) throw new UserError('Profile not found.', 404);
  return mine;
}
module.exports = { AGE, LIVE, NOT_BLOCKED, ACCEPTED, HIDDEN, PHOTO, CARD, myProfile };
