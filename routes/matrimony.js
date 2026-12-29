// routes/matrimony.js — profiles, search, interests, chat, birth chart, report and block
const express = require('express');
const pool = require('../config/db');
const { requireLogin, requireVerified } = require('../middleware/auth');
const { upload, store, storeBlurred, blurFromUrl, remove } = require('../middleware/upload');
const { UserError, h, text, required, int, idParam, truthy, paging, notify } = require('../lib/util');
const { AGE, LIVE, ACCEPTED, HIDDEN, CARD, NOT_BLOCKED, myProfile } = require('../lib/live');
const forms = require('../lib/forms');
const { describe, gunaMilan } = require('../lib/horoscope');
const { kundali, TOWNS } = require('../lib/kundali');
const router = express.Router();

const MAX_PROFILES = 4, MAX_PHOTOS = 5;
router.get('/towns', (req, res) => res.json(TOWNS));

// ---------- My matrimony profiles ----------
const files = upload.fields([{ name: 'photo', maxCount: 1 }, { name: 'photos', maxCount: MAX_PHOTOS - 1 }, { name: 'horoscope', maxCount: 1 }]);
const own = async (req) => {
  const { rows: [p] } = await pool.query('SELECT * FROM matrimony_profiles WHERE id = $1 AND user_id = $2', [idParam(req.params.id), req.user.id]);
  if (!p) throw new UserError('Profile not found.', 404);
  return p;
};
// Saves the pictures that came with a form; used by members and by the admin
async function savePhotos(req, old, values) {
  const photo = req.files?.photo?.[0], more = req.files?.photos || [], horoscope = req.files?.horoscope?.[0], stale = [];
  if (photo) {
    const [s, b] = [await store(photo, 'matrimony-photos'), await storeBlurred(photo)];
    Object.assign(values, { profile_photo_url: s.url, profile_photo_public_id: s.public_id, photo_blur_url: b.url, photo_blur_public_id: b.public_id });
    stale.push(old?.profile_photo_public_id, old?.photo_blur_public_id);
  } else if (values.blur_photos && old?.profile_photo_url && !old.photo_blur_url) {
    const b = await blurFromUrl(old.profile_photo_url);
    Object.assign(values, { photo_blur_url: b.url, photo_blur_public_id: b.public_id });
  }
  if (horoscope) {
    const s = await store(horoscope, 'horoscopes');
    Object.assign(values, { horoscope_url: s.url, horoscope_public_id: s.public_id }); stale.push(old?.horoscope_public_id);
  }
  const stored = [];
  for (const f of more) stored.push(await store(f, 'matrimony-photos'));
  return { stale, stored };
}
async function saveMorePhotos(profileId, stored) {
  if (!stored.length) return [];
  const gone = await pool.query('DELETE FROM matrimony_photos WHERE profile_id = $1 RETURNING public_id', [profileId]);
  for (const s of stored) await pool.query('INSERT INTO matrimony_photos (profile_id, url, public_id) VALUES ($1,$2,$3)', [profileId, s.url, s.public_id]);
  return gone.rows.map((r) => r.public_id);
}

const saveMine = h(async (req, res) => {
  if (!req.isMaster && !['pending', 'approved'].includes(req.user.approval_status)) throw new UserError('Please send your member form first.');
  const old = req.params.id ? await own(req) : null;
  if (!old) {
    const { rows: [c] } = await pool.query('SELECT COUNT(*)::int AS n FROM matrimony_profiles WHERE user_id = $1', [req.user.id]);
    if (c.n >= MAX_PROFILES) throw new UserError(`You can add up to ${MAX_PROFILES} matrimony profiles.`);
  }
  const values = await forms.matrimony(req.body, true);
  if (!truthy(req.body.consent)) throw new UserError('Please confirm that this person agrees to being listed.');
  if (!req.files?.photo?.[0] && !old?.profile_photo_url) throw new UserError('Please add a photo.');
  const { stale, stored } = await savePhotos(req, old, values);
  const cols = Object.keys(values), params = Object.values(values);
  let id = old?.id;
  if (old) {
    await pool.query(`UPDATE matrimony_profiles SET ${cols.map((c, i) => `${c}=$${i + 1}`).join(', ')},
      approval_status='pending', rejection_reason=NULL, updated_at=NOW() WHERE id=$${cols.length + 1}`, [...params, old.id]);
  } else {
    ({ rows: [{ id }] } = await pool.query(`INSERT INTO matrimony_profiles (${cols.join(', ')}, user_id) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')}, $${cols.length + 1}) RETURNING id`,
      [...params, req.user.id]));
  }
  stale.push(...await saveMorePhotos(id, stored));
  await pool.query('UPDATE users SET matrimony_opt_in = TRUE WHERE id = $1', [req.user.id]);
  await remove(stale);
  res.json({ message: 'Matrimony profile sent for admin approval.', id });
});
router.post('/me/matrimony', requireLogin, files, saveMine);
router.put('/me/matrimony/:id', requireLogin, files, saveMine);

router.delete('/me/matrimony/:id', requireLogin, h(async (req, res) => {
  const p = await own(req);
  const { rows: photos } = await pool.query('SELECT public_id FROM matrimony_photos WHERE profile_id = $1', [p.id]);
  await pool.query('DELETE FROM matrimony_profiles WHERE id = $1', [p.id]);
  await pool.query('UPDATE users SET matrimony_opt_in = EXISTS (SELECT 1 FROM matrimony_profiles WHERE user_id = $1) WHERE id = $1', [req.user.id]);
  await remove([p.profile_photo_public_id, p.photo_blur_public_id, p.horoscope_public_id, ...photos.map((x) => x.public_id)]);
  res.json({ message: 'Matrimony profile removed.' });
}));
router.post('/me/matrimony/:id/engaged', requireLogin, h(async (req, res) => {
  const p = await own(req), on = truthy(req.body.engaged);
  await pool.query('UPDATE matrimony_profiles SET engaged_at = $1 WHERE id = $2', [on ? new Date() : null, p.id]);
  res.json({ message: on ? 'Congratulations! The profile is now hidden.' : 'The profile is visible again.' });
}));
router.get('/me/kundali/:id', requireLogin, h(async (req, res) => {
  const p = await own(req);
  res.json({ name: p.candidate_name, date_of_birth: p.date_of_birth, birth_time: p.birth_time, birth_place: p.birth_place, horoscope: describe(p.moon_longitude), chart: chartOf(p) });
}));
const chartOf = (p) => { const k = kundali(p.date_of_birth, p.birth_time, p.birth_town); if (k) { delete k.lons; delete k.asc; } return k; };

// ---------- Browse ----------
router.get('/matrimony', requireLogin, requireVerified, h(async (req, res) => {
  const q = req.query, { page, size, offset } = paging(q);
  const where = [LIVE, 'mp.user_id <> $1'], params = [req.user.id];
  const add = (sql, v) => { params.push(v); where.push(sql.replace(/\?/g, `$${params.length}`)); };
  if (['Male', 'Female'].includes(q.gender)) add('mp.gender = ?', q.gender);
  if (int(q.min_age)) add(`${AGE} >= ?`, int(q.min_age));
  if (int(q.max_age)) add(`${AGE} <= ?`, int(q.max_age));
  if (text(q.q)) add('(mp.education ILIKE ? OR mp.profession ILIKE ? OR mp.native_place ILIKE ? OR mp.current_location ILIKE ? OR mp.gotra ILIKE ?)', `%${text(q.q, 60)}%`);
  const from = `FROM matrimony_profiles mp JOIN users u ON u.id = mp.user_id WHERE ${where.join(' AND ')}`;
  const [list, count] = await Promise.all([
    pool.query(`SELECT ${CARD} ${from} ORDER BY mp.approved_at DESC NULLS LAST, mp.id DESC LIMIT ${size} OFFSET ${offset}`, params),
    pool.query(`SELECT COUNT(*)::int AS n ${from}`, params),
  ]);
  res.json({ items: list.rows, total: count.rows[0].n, page, pages: Math.ceil(count.rows[0].n / size) });
}));

// Interest between two profiles, in either direction
const between = async (mine, other) => (await pool.query(
  `SELECT id, sender_id, status FROM interests WHERE (sender_profile_id=$1 AND receiver_profile_id=$2) OR (sender_profile_id=$2 AND receiver_profile_id=$1)
   ORDER BY (status='accepted') DESC, id LIMIT 1`, [mine, other])).rows[0] || null;

// With several profiles on one account: use the one already in touch, else the chosen one, else one that can match
async function pairFor(req, p) {
  const chosen = await myProfile(req), { rows } = await pool.query('SELECT * FROM matrimony_profiles WHERE user_id = $1 ORDER BY id', [req.user.id]);
  const list = [chosen, ...rows.filter((r) => r.id !== chosen?.id)].filter(Boolean);
  for (const me of list) { const link = await between(me.id, p.id); if (link) return { me, link }; }
  return { me: list.find((m) => m.gender !== p.gender && m.approval_status === 'approved' && !m.engaged_at) || chosen, link: null };
}
router.get('/matrimony/:id', requireLogin, requireVerified, h(async (req, res) => {
  const { rows: [p] } = await pool.query(
    `SELECT ${CARD}, ${ACCEPTED} AS accepted, mp.user_id, mp.marital_status, mp.profile_for, mp.gotra, mp.language_preference, mp.family_background, mp.family_introduction,
            mp.horoscope_url, mp.family_contact, mp.phone_visible, mp.moon_longitude, mp.date_of_birth, mp.birth_time, mp.birth_place, mp.birth_town, s.name AS state_name, d.name AS district_name,
            CASE WHEN ${HIDDEN} THEN '[]' ELSE COALESCE((SELECT json_agg(x.url ORDER BY x.id) FROM matrimony_photos x WHERE x.profile_id = mp.id), '[]') END AS photos
     FROM matrimony_profiles mp JOIN users u ON u.id = mp.user_id
     LEFT JOIN states s ON s.id = u.state_id LEFT JOIN districts d ON d.id = u.district_id
     WHERE mp.id = $2 AND ((${LIVE}) OR mp.user_id = $1)`, [req.user.id, idParam(req.params.id)]);
  if (!p) throw new UserError('Profile not found.', 404);
  const mine = p.user_id === req.user.id, { me, link } = mine ? { me: null, link: null } : await pairFor(req, p);
  const open = mine || p.accepted;
  if (!open && !p.phone_visible) p.family_contact = null;
  const chart = open ? chartOf(p) : null;
  // Exact birth details, chart and horoscope file are shared only after an interest is accepted
  if (!open) p.horoscope_url = p.date_of_birth = p.birth_time = p.birth_place = null;
  let guna = null, choice = null, mangal = null;
  if (!mine) {
    await pool.query(`INSERT INTO profile_views (profile_id, viewer_id) VALUES ($1,$2) ON CONFLICT (profile_id, viewer_id) DO UPDATE SET viewed_at = NOW()`, [p.id, req.user.id]);
    if (me) {
      choice = (await pool.query('SELECT choice FROM match_choices WHERE my_profile_id = $1 AND profile_id = $2', [me.id, p.id])).rows[0]?.choice || null;
      if (me.gender !== p.gender && me.moon_longitude !== null && p.moon_longitude !== null) {
        guna = me.gender === 'Male' ? gunaMilan(me.moon_longitude, p.moon_longitude) : gunaMilan(p.moon_longitude, me.moon_longitude);
      }
      if (chart && chartOf(me)) mangal = { mine: chartOf(me).mangal.dosha, theirs: chart.mangal.dosha };
    }
  }
  p.horoscope = describe(p.moon_longitude);
  for (const k of ['user_id', 'moon_longitude', 'birth_town', 'accepted']) delete p[k];
  res.json({ ...p, mine, my_profile: me && { id: me.id, name: me.candidate_name }, can_send: !!me && me.gender !== p.gender && me.approval_status === 'approved' && !me.engaged_at, chart, mangal, guna, choice, interest: link && { id: link.id, status: link.status, sent_by_me: link.sender_id === req.user.id } });
}));

// ---------- Interests ----------
router.post('/interests', requireLogin, requireVerified, h(async (req, res) => {
  const mine = await myProfile(req);
  if (!mine || mine.approval_status !== 'approved' || mine.engaged_at) throw new UserError('You need an approved matrimony profile before you can send interest.', 403);
  const { rows: [target] } = await pool.query(
    `SELECT mp.id, mp.user_id, mp.gender FROM matrimony_profiles mp JOIN users u ON u.id = mp.user_id WHERE mp.id = $2 AND ${LIVE}`, [req.user.id, idParam(req.body.profile_id)]);
  if (!target) throw new UserError('Profile not found.', 404);
  if (target.user_id === req.user.id) throw new UserError('This is your own profile.');
  if (target.gender === mine.gender) throw new UserError('Please choose the right profile of yours first.');
  if (await between(mine.id, target.id)) throw new UserError('There is already an interest between you. See My interests.', 409);
  const added = await pool.query(
    `INSERT INTO interests (sender_id, receiver_id, sender_profile_id, receiver_profile_id, message) VALUES ($1,$2,$3,$4,$5)
     ON CONFLICT (sender_profile_id, receiver_profile_id) DO NOTHING RETURNING id`,
    [req.user.id, target.user_id, mine.id, target.id, text(req.body.message, 300)]);
  if (added.rows.length) await notify(target.user_id, `${mine.candidate_name || req.user.full_name} sent you an interest.`, '#/interests');
  res.status(201).json({ message: 'Interest sent.' });
}));
router.post('/interests/:id/respond', requireLogin, requireVerified, h(async (req, res) => {
  const action = req.body.action;
  if (!['accepted', 'declined'].includes(action)) throw new UserError('Please accept or decline.');
  const { rows: [i] } = await pool.query(
    `UPDATE interests SET status=$1, updated_at=NOW() WHERE id=$2 AND receiver_id=$3 AND status='pending' RETURNING id, sender_id`, [action, idParam(req.params.id), req.user.id]);
  if (!i) throw new UserError('This interest was already answered.', 404);
  if (action === 'accepted') await notify(i.sender_id, 'Your interest was accepted. You can now chat and see the family contact number.', `#/chat/${i.id}`);
  res.json({ message: action === 'accepted' ? 'Accepted. Contact details are now shared.' : 'Declined.' });
}));
router.get('/interests', requireLogin, requireVerified, h(async (req, res) => {
  const list = (mineCol, otherCol, myProfileCol) => pool.query(
    `SELECT i.id AS interest_id, i.status, i.message, i.created_at, ${CARD}, (SELECT candidate_name FROM matrimony_profiles WHERE id = i.${myProfileCol}) AS for_name,
            CASE WHEN i.status = 'accepted' THEN mp.family_contact END AS family_contact
     FROM interests i JOIN matrimony_profiles mp ON mp.id = i.${otherCol} JOIN users u ON u.id = mp.user_id
     WHERE i.${mineCol} = $1 AND ${LIVE} ORDER BY i.id DESC LIMIT 200`, [req.user.id]);
  const [received, sent] = await Promise.all([list('receiver_id', 'sender_profile_id', 'receiver_profile_id'), list('sender_id', 'receiver_profile_id', 'sender_profile_id')]);
  res.json({ received: received.rows, sent: sent.rows });
}));

// ---------- Chat: opens only after an interest is accepted ----------
const chatSql = `FROM interests i JOIN matrimony_profiles mp ON mp.id = CASE WHEN i.sender_id = $1 THEN i.receiver_profile_id ELSE i.sender_profile_id END JOIN users u ON u.id = mp.user_id
  WHERE i.status = 'accepted' AND (i.sender_id = $1 OR i.receiver_id = $1) AND u.approval_status = 'approved' AND ${NOT_BLOCKED}`;
async function chatWith(req) {
  const { rows: [c] } = await pool.query(`SELECT i.id AS chat_id, u.id AS other_id, ${CARD} ${chatSql} AND i.id = $2`, [req.user.id, idParam(req.params.id)]);
  if (!c) throw new UserError('Chat opens after both sides accept.', 404);
  return c;
}
router.get('/chats', requireLogin, requireVerified, h(async (req, res) => {
  res.json((await pool.query(`SELECT i.id AS chat_id, ${CARD}, m.body AS last, COALESCE(m.created_at, i.updated_at) AS at, m.sender_id = $1 AS last_mine,
      (SELECT COUNT(*) FROM messages z WHERE z.interest_id = i.id AND z.sender_id <> $1 AND z.read_at IS NULL)::int AS unread
    ${chatSql.replace('WHERE', 'LEFT JOIN LATERAL (SELECT * FROM messages WHERE interest_id = i.id ORDER BY id DESC LIMIT 1) m ON TRUE WHERE')}
    ORDER BY COALESCE(m.created_at, i.updated_at) DESC LIMIT 200`, [req.user.id])).rows);
}));
router.get('/chats/:id', requireLogin, requireVerified, h(async (req, res) => {
  const c = await chatWith(req);
  await pool.query('UPDATE messages SET read_at = NOW() WHERE interest_id = $1 AND sender_id <> $2 AND read_at IS NULL', [c.chat_id, req.user.id]);
  const { rows } = await pool.query(`SELECT * FROM (SELECT id, body, created_at, read_at IS NOT NULL AS seen, sender_id = $2 AS mine FROM messages WHERE interest_id = $1 AND id > $3 ORDER BY id DESC LIMIT 200) x ORDER BY id`,
    [c.chat_id, req.user.id, int(req.query.after) || 0]);
  delete c.other_id;
  res.json({ with: c, messages: rows });
}));
router.post('/chats/:id', requireLogin, requireVerified, h(async (req, res) => {
  const c = await chatWith(req), body = required(req.body.body, 'A message', 1000);
  const { rows: [r] } = await pool.query(`SELECT COUNT(*)::int AS n FROM messages WHERE sender_id = $1 AND created_at > NOW() - INTERVAL '1 minute'`, [req.user.id]);
  if (r.n >= 20) throw new UserError('Please slow down a little.', 429);
  const { rows: [m] } = await pool.query('INSERT INTO messages (interest_id, sender_id, body) VALUES ($1,$2,$3) RETURNING id, body, created_at', [c.chat_id, req.user.id, body]);
  // The alert does not show the message itself, because phones are often shared in a family
  const { rows: [q] } = await pool.query('SELECT COUNT(*)::int AS n FROM messages WHERE interest_id = $1 AND sender_id = $2 AND read_at IS NULL', [c.chat_id, req.user.id]);
  if (q.n === 1) await notify(c.other_id, 'You have a new chat message.', `#/chat/${c.chat_id}`);
  res.status(201).json({ ...m, mine: true, seen: false });
}));

// ---------- Report and block ----------
const REASONS = ['Fake or wrong details', 'Already married or engaged', 'Rude or improper behaviour', 'Asking for money', 'Someone else\'s photo', 'Something else'];
const TARGETS = {
  profile: 'SELECT user_id AS uid FROM matrimony_profiles WHERE id = $1', business: 'SELECT user_id AS uid FROM business_profiles WHERE id = $1',
  review: 'SELECT user_id AS uid FROM business_reviews WHERE id = $1', chat: 'SELECT CASE WHEN sender_id = $2 THEN receiver_id ELSE sender_id END AS uid FROM interests WHERE id = $1 AND $2 IN (sender_id, receiver_id)',
};
router.post('/reports', requireLogin, requireVerified, h(async (req, res) => {
  const kind = req.body.kind, id = idParam(req.body.id);
  if (!Object.hasOwn(TARGETS, kind) || !REASONS.includes(req.body.reason)) throw new UserError('Please choose a reason.');
  const { rows: [t] } = await pool.query(TARGETS[kind], kind === 'chat' ? [id, req.user.id] : [id]);
  if (!t) throw new UserError('Not found.', 404);
  if (t.uid === req.user.id) throw new UserError('This is your own entry.');
  const { rows: [c] } = await pool.query(`SELECT COUNT(*)::int AS n FROM reports WHERE reporter_id = $1 AND created_at > NOW() - INTERVAL '1 day'`, [req.user.id]);
  if (c.n >= 10) throw new UserError('You have sent many reports today. Please contact the admin on WhatsApp.', 429);
  await pool.query('INSERT INTO reports (reporter_id, kind, target_id, about_user_id, reason, details) VALUES ($1,$2,$3,$4,$5,$6)', [req.user.id, kind, id, t.uid, req.body.reason, text(req.body.details, 1000)]);
  const { rows: admins } = await pool.query(`SELECT u.id FROM users u JOIN roles r ON r.id = u.role_id WHERE r.name = 'master_admin'`);
  for (const a of admins) await notify(a.id, `New report: ${req.body.reason}.`, '#/notifications');
  res.status(201).json({ message: 'Thank you. The admin will check this. The other person is not told who reported.' });
}));
router.post('/blocks', requireLogin, requireVerified, h(async (req, res) => {
  const { rows: [t] } = await pool.query('SELECT user_id FROM matrimony_profiles WHERE id = $1', [idParam(req.body.profile_id)]);
  if (!t) throw new UserError('Profile not found.', 404);
  if (t.user_id === req.user.id) throw new UserError('This is your own profile.');
  await pool.query('INSERT INTO blocks (user_id, blocked_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [req.user.id, t.user_id]);
  res.json({ message: 'Blocked. You will not see each other any more.' });
}));
router.get('/blocks', requireLogin, h(async (req, res) => {
  res.json((await pool.query('SELECT u.id, u.full_name FROM blocks b JOIN users u ON u.id = b.blocked_id WHERE b.user_id = $1 ORDER BY b.created_at DESC', [req.user.id])).rows);
}));
router.delete('/blocks/:id', requireLogin, h(async (req, res) => {
  await pool.query('DELETE FROM blocks WHERE user_id = $1 AND blocked_id = $2', [req.user.id, idParam(req.params.id)]);
  res.json({ message: 'Unblocked.' });
}));

module.exports = router;
module.exports.savePhotos = savePhotos;
module.exports.saveMorePhotos = saveMorePhotos;
