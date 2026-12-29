// routes/admin.js
// Master Admin: everything. Taluka Admin: only approvals for people in their own taluka/district.
const express = require('express');
const pool = require('../config/db');
const { requireLogin, requireAdmin, requireMaster } = require('../middleware/auth');
const { upload, store, remove } = require('../middleware/upload');
const { UserError, h, text, required, int, idParam, truthy, webLink, paging, notify } = require('../lib/util');
const { TYPES } = require('./community');
const forms = require('../lib/forms');
const { describe } = require('../lib/horoscope');
const { savePhotos, saveMorePhotos } = require('./matrimony');
const router = express.Router();
router.use(requireLogin, requireAdmin);

const KINDS = {
  member: { from: 'users x JOIN users u ON u.id = x.id', table: 'users', name: 'x.full_name', link: '#/account' },
  matrimony: { from: 'matrimony_profiles x JOIN users u ON u.id = x.user_id', table: 'matrimony_profiles', name: 'COALESCE(x.candidate_name, u.full_name)', link: '#/account' },
  business: { from: 'business_profiles x JOIN users u ON u.id = x.user_id', table: 'business_profiles', name: 'x.business_name', link: '#/account' },
  post: { from: 'community_listings x JOIN users u ON u.id = x.submitted_by', table: 'community_listings', name: 'x.title', link: '#/posts' },
};
const COLUMNS = {
  member: `x.id, x.full_name, x.email, x.mobile_number, x.state_id, x.district_id, x.taluka_id, x.last_visit_at, x.google_sub IS NOT NULL AS linked, x.blood_group, x.is_donor, SUBSTR(x.birth_md,1,2)::int AS birth_month, SUBSTR(x.birth_md,4,2)::int AS birth_day, x.profile_photo_url AS photo, x.village, x.address, x.occupation, x.community_reference,
    x.approval_status, x.rejection_reason, x.submitted_at, x.created_at, (SELECT name FROM roles WHERE id = x.role_id) AS role`,
  matrimony: `x.*, COALESCE(x.candidate_name, u.full_name) AS name, x.profile_photo_url AS photo, u.approval_status AS owner_status,
    COALESCE((SELECT json_agg(p.url ORDER BY p.id) FROM matrimony_photos p WHERE p.profile_id = x.id), '[]') AS photos`,
  post: `x.*, x.image_url AS photo, u.approval_status AS owner_status, (SELECT business_name FROM business_profiles WHERE id = x.business_id) AS business_name`,
  business: `x.*, x.logo_image_url AS photo, u.approval_status AS owner_status,
    COALESCE((SELECT json_agg(p.url ORDER BY p.id) FROM business_photos p WHERE p.business_id = x.id), '[]') AS photos`,
};
const getKind = (k) => { if (!Object.hasOwn(KINDS, k)) throw new UserError('Not found.', 404); return KINDS[k]; };

// Limits a Taluka Admin to their own area. Returns SQL to add to a WHERE on "u".
async function scope(req, params) {
  if (req.isMaster) return 'TRUE';
  const { rows: [a] } = await pool.query('SELECT taluka_id, district_id FROM admin_assignments WHERE user_id = $1', [req.user.id]);
  if (!a) return 'FALSE';
  params.push(a.taluka_id || a.district_id);
  return a.taluka_id ? `u.taluka_id = $${params.length}` : `u.district_id = $${params.length}`;
}
const tidy = (req, rows) => rows.map((r) => {
  if (!req.isMaster) delete r.donation_amount;
  if ('moon_longitude' in r) r.horoscope = describe(r.moon_longitude);
  return r;
});

router.get('/summary', h(async (req, res) => {
  const out = { pending: {}, approved: {}, is_master: req.isMaster };
  for (const [kind, k] of Object.entries(KINDS)) {
    const params = [], s = await scope(req, params);
    const { rows: [c] } = await pool.query(`SELECT COUNT(*) FILTER (WHERE x.approval_status='pending')::int AS p,
      COUNT(*) FILTER (WHERE x.approval_status='approved')::int AS a FROM ${k.from} WHERE ${s}`, params);
    out.pending[kind] = c.p; out.approved[kind] = c.a;
  }
  if (req.isMaster) {
    const { rows: [d] } = await pool.query(`SELECT COALESCE(SUM(donation_amount),0)::bigint::text AS total, COUNT(donation_amount)::int AS n
      FROM business_profiles WHERE approval_status = 'approved'`);
    const { rows: [a] } = await pool.query(`SELECT COUNT(*) FILTER (WHERE last_visit_at > NOW() - INTERVAL '1 day')::int AS day,
      COUNT(*) FILTER (WHERE last_visit_at > NOW() - INTERVAL '7 days')::int AS week,
      COUNT(*) FILTER (WHERE created_at > NOW() - INTERVAL '7 days')::int AS joined, COUNT(invited_by)::int AS invited FROM users`);
    out.activity = a;
    out.reports = (await pool.query(`SELECT COUNT(*)::int AS n FROM reports WHERE status = 'open'`)).rows[0].n;
    out.donations = { total: Number(d.total), count: d.n };
  }
  res.json(out);
}));

router.get('/list/:kind', h(async (req, res) => {
  const k = getKind(req.params.kind), { page, size, offset } = paging(req.query, 20);
  const params = [], where = [await scope(req, params)];
  if (['draft', 'pending', 'approved', 'rejected'].includes(req.query.status)) { params.push(req.query.status); where.push(`x.approval_status = $${params.length}`); }
  if (text(req.query.q)) { params.push(`%${text(req.query.q, 60)}%`); where.push(`(${k.name} ILIKE $${params.length} OR u.full_name ILIKE $${params.length} OR u.mobile_number ILIKE $${params.length})`); }
  const from = `FROM ${k.from} LEFT JOIN states s ON s.id=u.state_id LEFT JOIN districts d ON d.id=u.district_id LEFT JOIN talukas t ON t.id=u.taluka_id WHERE ${where.join(' AND ')}`;
  const [list, count] = await Promise.all([
    pool.query(`SELECT ${COLUMNS[req.params.kind]}, u.full_name AS owner_name, u.mobile_number AS owner_mobile, u.email AS owner_email,
      s.name AS state_name, d.name AS district_name, t.name AS taluka_name ${from}
      ORDER BY x.${req.params.kind === 'member' ? 'submitted_at' : 'updated_at'} DESC NULLS LAST, x.id DESC LIMIT ${size} OFFSET ${offset}`, params),
    pool.query(`SELECT COUNT(*)::int AS n ${from}`, params),
  ]);
  res.json({ items: tidy(req, list.rows), total: count.rows[0].n, page, pages: Math.ceil(count.rows[0].n / size) });
}));

// Approve or reject a member, matrimony profile or business
router.post('/review/:kind/:id', h(async (req, res) => {
  const kind = req.params.kind, k = getKind(kind), id = idParam(req.params.id), action = req.body.action;
  if (!['approved', 'rejected'].includes(action)) throw new UserError('Please approve or reject.');
  const reason = action === 'rejected' ? required(req.body.reason, 'A reason', 300) : null;
  const params = [id], s = await scope(req, params);
  const { rows: [item] } = await pool.query(
    `SELECT u.id AS user_id, u.approval_status AS owner_status, x.approval_status, ${k.name} AS name,
       (SELECT name FROM roles WHERE id = u.role_id) AS role FROM ${k.from} WHERE x.id = $1 AND ${s}`, params);
  if (!item) throw new UserError('Not found, or outside your area.', 404);
  if (item.approval_status === 'draft') throw new UserError('This person has not sent the form yet.');
  if (!req.isMaster && item.user_id === req.user.id) throw new UserError('Another admin must review your own entry.', 403);
  if (kind === 'member' && item.role !== 'member' && !req.isMaster) throw new UserError('Only the Master Admin can review an admin.', 403);
  if (kind === 'member' && item.role === 'master_admin') throw new UserError('A Master Admin account cannot be changed here.', 403);
  if (kind !== 'member' && action === 'approved' && item.owner_status !== 'approved') throw new UserError('Approve the member first, then this entry.');
  await pool.query(`UPDATE ${k.table} SET approval_status=$1::varchar, rejection_reason=$2, approved_by=$3,
    approved_at = CASE WHEN $1::varchar = 'approved' THEN NOW() ELSE approved_at END WHERE id=$4`, [action, reason, req.user.id, id]);
  const what = { member: 'Your account', matrimony: 'Your matrimony profile', business: `Your business "${item.name}"`, post: `Your post "${item.name}"` }[kind];
  await notify(item.user_id, action === 'approved'
    ? `${what} is approved${kind === 'member' ? '. You can now use the whole site.' : ' and live for verified members.'}`
    : `${what} was not approved: ${reason}`, k.link);
  res.json({ message: action === 'approved' ? 'Approved.' : 'Rejected.' });
}));

// ================= Master Admin only =================
router.use(requireMaster);

router.post('/feature/:id', h(async (req, res) => {
  await pool.query('UPDATE business_profiles SET featured=$1 WHERE id=$2', [truthy(req.body.featured), idParam(req.params.id)]);
  res.json({ message: 'Saved.' });
}));

async function freeEmail(value, id) {
  const email = text(value, 150)?.toLowerCase() || null;
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new UserError('Please check the email address.');
  if (email && (await pool.query('SELECT 1 FROM users WHERE LOWER(email) = $1 AND id <> $2', [email, id])).rows.length) throw new UserError('This email is already used by another member.', 409);
  return email;
}

// ---------- Add a member for a family that cannot do it themselves ----------
const addFiles = upload.fields([{ name: 'photo', maxCount: 1 }, { name: 'photos', maxCount: 4 }, { name: 'horoscope', maxCount: 1 }]);
router.post('/members', addFiles, h(async (req, res) => {
  if (!truthy(req.body.consent)) throw new UserError('Please confirm that the person agrees to being added.');
  const v = await forms.member(req.body, true, 0);
  v.email = await freeEmail(req.body.email, 0);
  if (req.files?.photo?.[0]) { const s = await store(req.files.photo[0], 'members'); v.profile_photo_url = s.url; v.profile_photo_public_id = s.public_id; }
  Object.assign(v, { approval_status: 'approved', approved_by: req.user.id, approved_at: new Date(), submitted_at: new Date(), added_by: req.user.id });
  const cols = Object.keys(v);
  const { rows: [u] } = await pool.query(`INSERT INTO users (${cols.join(', ')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING id`, Object.values(v));
  res.status(201).json({ message: 'Member added and approved.', id: u.id });
}));
router.post('/members/:id/matrimony', addFiles, h(async (req, res) => {
  const id = idParam(req.params.id);
  if (!truthy(req.body.consent)) throw new UserError('Please confirm that the person agrees to being listed.');
  const { rows: [u] } = await pool.query(`SELECT approval_status, (SELECT COUNT(*) FROM matrimony_profiles WHERE user_id = users.id)::int AS n FROM users WHERE id = $1`, [id]);
  if (!u || u.approval_status !== 'approved') throw new UserError('Please approve the member first.');
  if (u.n >= 4) throw new UserError('This member already has 4 matrimony profiles.');
  const v = await forms.matrimony(req.body, false), { stored } = await savePhotos(req, null, v);
  Object.assign(v, { user_id: id, approval_status: 'approved', approved_by: req.user.id, approved_at: new Date() });
  const cols = Object.keys(v);
  const { rows: [m] } = await pool.query(`INSERT INTO matrimony_profiles (${cols.join(', ')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING id`, Object.values(v));
  await saveMorePhotos(m.id, stored);
  await pool.query('UPDATE users SET matrimony_opt_in = TRUE WHERE id = $1', [id]);
  res.status(201).json({ message: 'Matrimony profile added and approved.' });
}));

// ---------- Reports ----------
router.get('/reports', h(async (req, res) => {
  res.json((await pool.query(`SELECT r.*, a.full_name AS reporter, b.full_name AS about, b.mobile_number AS about_mobile,
      CASE r.kind WHEN 'profile' THEN (SELECT COALESCE(candidate_name, '') FROM matrimony_profiles WHERE id = r.target_id) WHEN 'business' THEN (SELECT business_name FROM business_profiles WHERE id = r.target_id)
        WHEN 'review' THEN (SELECT body FROM business_reviews WHERE id = r.target_id) END AS what
    FROM reports r LEFT JOIN users a ON a.id = r.reporter_id LEFT JOIN users b ON b.id = r.about_user_id ORDER BY (r.status = 'open') DESC, r.id DESC LIMIT 200`)).rows);
}));
router.post('/reports/:id/close', h(async (req, res) => {
  const { rows: [r] } = await pool.query(`UPDATE reports SET status='closed', closed_at=NOW(), admin_note=$1 WHERE id=$2 AND status='open' RETURNING *`, [text(req.body.note, 300), idParam(req.params.id)]);
  if (!r) throw new UserError('Already closed.', 404);
  if (truthy(req.body.delete_review) && r.kind === 'review') await pool.query('DELETE FROM business_reviews WHERE id = $1', [r.target_id]);
  if (r.reporter_id) await notify(r.reporter_id, 'The admin has looked at your report. Thank you.', '#/notifications');
  res.json({ message: 'Report closed.' });
}));

// ---------- Events: who is coming, check-in, and the bride and groom booklet ----------
router.get('/events/:id/rsvps', h(async (req, res) => {
  const id = idParam(req.params.id);
  const [e, list] = await Promise.all([
    pool.query('SELECT id, title, event_date, location, seats, is_meet FROM community_listings WHERE id = $1', [id]),
    pool.query(`SELECT r.id, r.people, r.code, r.checked_in_at, u.full_name, u.mobile_number, u.village, t.name AS taluka_name FROM event_rsvps r JOIN users u ON u.id = r.user_id LEFT JOIN talukas t ON t.id = u.taluka_id
      WHERE r.listing_id = $1 ORDER BY u.full_name`, [id])]);
  if (!e.rows.length) throw new UserError('Not found.', 404);
  res.json({ event: e.rows[0], items: list.rows });
}));
router.post('/checkin', h(async (req, res) => {
  const code = text(req.body.code, 16)?.toUpperCase();
  const { rows: [r] } = await pool.query(`SELECT r.id, r.people, r.checked_in_at, u.full_name, l.title, l.event_date FROM event_rsvps r JOIN users u ON u.id = r.user_id JOIN community_listings l ON l.id = r.listing_id WHERE r.code = $1`, [code]);
  if (!r) throw new UserError('This pass was not found.', 404);
  const again = !!r.checked_in_at;
  if (!again) await pool.query('UPDATE event_rsvps SET checked_in_at = NOW() WHERE id = $1 AND checked_in_at IS NULL', [r.id]);
  res.json({ ...r, already: again });
}));
router.get('/events/:id/booklet', h(async (req, res) => {
  const { rows } = await pool.query(`SELECT mp.id, COALESCE(mp.candidate_name, u.full_name) AS name, mp.gender, mp.date_of_birth, mp.birth_time, mp.birth_place, mp.height, mp.education, mp.profession, mp.native_place,
      mp.current_location, mp.gotra, mp.manglik, mp.marital_status, mp.family_contact, mp.moon_longitude, CASE WHEN mp.blur_photos THEN NULL ELSE mp.profile_photo_url END AS photo
    FROM event_rsvps r JOIN matrimony_profiles mp ON mp.id = ANY(r.profile_ids) JOIN users u ON u.id = mp.user_id
    WHERE r.listing_id = $1 AND mp.approval_status = 'approved' AND mp.engaged_at IS NULL ORDER BY mp.gender, name`, [idParam(req.params.id)]);
  const { rows: [e] } = await pool.query('SELECT title, event_date, location FROM community_listings WHERE id = $1', [idParam(req.params.id)]);
  res.json({ event: e, items: rows.map((r) => { r.horoscope = describe(r.moon_longitude); delete r.moon_longitude; return r; }) });
}));

// Business of the week: one at a time, for 7 days
router.post('/spotlight/:id', h(async (req, res) => {
  const id = idParam(req.params.id), on = truthy(req.body.on);
  const { rows: [b] } = await pool.query('SELECT user_id, business_name, approval_status FROM business_profiles WHERE id = $1', [id]);
  if (!b || (on && b.approval_status !== 'approved')) throw new UserError('Please approve this business first.');
  await pool.query(on ? `UPDATE business_profiles SET spotlight_until = CASE WHEN id = $1 THEN CURRENT_DATE + 7 END WHERE spotlight_until IS NOT NULL OR id = $1` : 'UPDATE business_profiles SET spotlight_until = NULL WHERE id = $1', [id]);
  if (on) await notify(b.user_id, `${b.business_name} is the business of the week!`, '#/business');
  res.json({ message: on ? 'Business of the week is set for 7 days.' : 'Removed.' });
}));

// Change any detail of any entry, at any time. The entry keeps its approval status.
const EDIT_IMAGES = { member: [['photo', 'profile_photo', 'members']], business: [['logo', 'logo_image', 'business-logos']], matrimony: [] };
router.put('/entry/:kind/:id', upload.fields([{ name: 'photo', maxCount: 1 }, { name: 'horoscope', maxCount: 1 }, { name: 'logo', maxCount: 1 }, { name: 'photos', maxCount: 5 }]),
  h(async (req, res) => {
    const kind = req.params.kind, { table } = getKind(kind), id = idParam(req.params.id);
    if (!forms[kind]) throw new UserError('Edit this under Publish.', 400);
    const { rows: [old] } = await pool.query(`SELECT * FROM ${table} WHERE id = $1`, [id]);
    if (!old) throw new UserError('Not found.', 404);
    const v = await forms[kind](req.body, false, id), stale = [];
    if (kind === 'member' && !old.google_sub && req.body.email !== undefined) v.email = await freeEmail(req.body.email, id); // lets an old account be joined to a Google login
    let more = null;
    if (kind === 'matrimony') { more = await savePhotos(req, old, v); stale.push(...more.stale); }
    for (const [field, col, folder] of EDIT_IMAGES[kind]) {
      const file = req.files?.[field]?.[0];
      if (!file) continue;
      const s = await store(file, folder);
      v[`${col}_url`] = s.url; v[`${col}_public_id`] = s.public_id; stale.push(old[`${col}_public_id`]);
    }
    const cols = Object.keys(v);
    await pool.query(`UPDATE ${table} SET ${cols.map((c, i) => `${c}=$${i + 1}`).join(', ')}, updated_at=NOW() WHERE id=$${cols.length + 1}`, [...Object.values(v), id]);
    if (more) stale.push(...await saveMorePhotos(id, more.stored));
    if (kind === 'business' && req.files?.photos?.length) {
      const stored = [];
      for (const f of req.files.photos) stored.push(await store(f, 'business-photos'));
      stale.push(...(await pool.query('DELETE FROM business_photos WHERE business_id = $1 RETURNING public_id', [id])).rows.map((r) => r.public_id));
      for (const s of stored) await pool.query('INSERT INTO business_photos (business_id, url, public_id) VALUES ($1,$2,$3)', [id, s.url, s.public_id]);
    }
    const same = (a, b) => String(a ?? '').slice(0, 5000) === String(b ?? '') || (typeof a === 'string' && typeof b === 'string' && a.startsWith(b) && /^\d\d:\d\d/.test(b));
    const changes = Object.fromEntries(cols.filter((c) => !same(old[c], v[c])).map((c) => [c, [old[c], v[c]]]));
    if (Object.keys(changes).length) {
      await pool.query('INSERT INTO admin_changes (admin_id, kind, entry_id, changes) VALUES ($1,$2,$3,$4)', [req.user.id, kind, id, JSON.stringify(changes)]);
      const owner = kind === 'member' ? id : old.user_id;
      if (owner !== req.user.id) await notify(owner, `An admin updated your ${{ member: 'account', matrimony: 'matrimony profile', business: 'business' }[kind]} details.`, '#/account');
    }
    await remove(stale);
    res.json({ message: 'Saved.' });
  }));

router.delete('/entry/:kind/:id', h(async (req, res) => {
  const kind = req.params.kind; getKind(kind);
  const id = idParam(req.params.id);
  if (kind === 'post') { await pool.query('DELETE FROM community_listings WHERE id = $1 AND submitted_by IS NOT NULL', [id]); return res.json({ message: 'Deleted.' }); }
  const cond = { member: 'u.id', matrimony: 'm.id', business: 'b.id' }[kind];
  if (kind === 'member') {
    const { rows: [r] } = await pool.query('SELECT r.name FROM users u JOIN roles r ON r.id = u.role_id WHERE u.id = $1', [id]);
    if (r?.name === 'master_admin') throw new UserError('A Master Admin account cannot be deleted.', 403);
  }
  const { rows: imgs } = await pool.query(`SELECT ${kind === 'member' ? 'u.profile_photo_public_id' : 'NULL'} AS a, m.profile_photo_public_id AS b, m.horoscope_public_id AS c, m.photo_blur_public_id AS f, mx.public_id AS g,
      b.logo_image_public_id AS d, p.public_id AS e
    FROM users u LEFT JOIN matrimony_profiles m ON m.user_id = u.id ${kind === 'business' ? 'AND FALSE' : ''}
    LEFT JOIN matrimony_photos mx ON mx.profile_id = m.id
    LEFT JOIN business_profiles b ON b.user_id = u.id ${kind === 'matrimony' ? 'AND FALSE' : ''}
    LEFT JOIN business_photos p ON p.business_id = b.id WHERE ${cond} = $1`, [id]);
  const client = await pool.connect();
  let gone;
  try {
    await client.query('BEGIN');
    if (kind === 'member') { // clear "approved by" style references first
      for (const [t, c] of [['users', 'approved_by'], ['business_profiles', 'approved_by'], ['matrimony_profiles', 'approved_by'],
        ['admin_assignments', 'assigned_by'], ['community_listings', 'created_by']]) {
        await client.query(`UPDATE ${t} SET ${c} = NULL WHERE ${c} = $1`, [id]);
      }
    }
    gone = await client.query(`DELETE FROM ${KINDS[kind].table} WHERE id = $1`, [id]);
    await client.query('COMMIT');
  } catch (e) { await client.query('ROLLBACK'); throw e; } finally { client.release(); }
  if (!gone.rowCount) throw new UserError('Not found.', 404);
  await remove([...new Set(imgs.flatMap((r) => Object.values(r)))]);
  res.json({ message: 'Deleted.' });
}));

// ---------- Events, news, gallery, committee and other content ----------
router.get('/content/:type', h(async (req, res) => {
  if (!TYPES.includes(req.params.type)) throw new UserError('Not found.', 404);
  res.json((await pool.query(`SELECT * FROM community_listings WHERE type = $1 AND approval_status = 'approved' ORDER BY id DESC LIMIT 500`, [req.params.type])).rows);
}));
const contentValues = (b) => {
  const date = text(b.event_date, 10);
  if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new UserError('Please check the date.');
  return [required(b.title, 'Title', 200), text(b.description, 5000), text(b.meta_line, 200), date, text(b.location, 200), webLink(b.external_link), truthy(b.featured), truthy(b.rsvp_open), truthy(b.is_meet), int(b.seats)];
};
router.post('/content/:type', upload.single('image'), h(async (req, res) => {
  if (!TYPES.includes(req.params.type)) throw new UserError('Not found.', 404);
  const v = contentValues(req.body);
  if (req.params.type === 'gallery' && !req.file) throw new UserError('Please choose a photo.');
  const img = req.file ? (await store(req.file, `listings/${req.params.type}`)).url : null;
  await pool.query(`INSERT INTO community_listings (title, description, meta_line, event_date, location, external_link, featured, rsvp_open, is_meet, seats, image_url, type, created_by, approval_status)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,'approved')`, [...v, img, req.params.type, req.user.id]);
  res.status(201).json({ message: 'Published.' });
}));
router.put('/content/:id', upload.single('image'), h(async (req, res) => {
  const v = contentValues(req.body), id = idParam(req.params.id);
  const img = req.file ? (await store(req.file, 'listings/updated')).url : null;
  const r = await pool.query(`UPDATE community_listings SET title=$1, description=$2, meta_line=$3, event_date=$4, location=$5, external_link=$6, featured=$7,
    rsvp_open=$8, is_meet=$9, seats=$10, image_url=COALESCE($11, image_url), updated_at=NOW() WHERE id=$12`, [...v, img, id]);
  if (!r.rowCount) throw new UserError('Not found.', 404);
  res.json({ message: 'Saved.' });
}));
router.delete('/content/:id', h(async (req, res) => {
  await pool.query('DELETE FROM community_listings WHERE id = $1', [idParam(req.params.id)]);
  res.json({ message: 'Deleted.' });
}));

// ---------- Daily questions ----------
router.get('/questions', h(async (req, res) => {
  res.json((await pool.query(`SELECT q.*, COUNT(a.user_id)::int AS answers FROM daily_questions q LEFT JOIN daily_answers a ON a.question_id = q.id
    GROUP BY q.id ORDER BY q.id DESC`)).rows);
}));
router.post('/questions', h(async (req, res) => {
  await pool.query('INSERT INTO daily_questions (question, option_a, option_b) VALUES ($1,$2,$3)',
    [required(req.body.question, 'Question', 200), required(req.body.option_a, 'First answer', 80), required(req.body.option_b, 'Second answer', 80)]);
  res.status(201).json({ message: 'Added.' });
}));
router.delete('/questions/:id', h(async (req, res) => {
  await pool.query('DELETE FROM daily_questions WHERE id = $1', [idParam(req.params.id)]);
  res.json({ message: 'Deleted.' });
}));

// ---------- Taluka Admins ----------
router.get('/taluka-admins', h(async (req, res) => {
  res.json((await pool.query(`SELECT u.id, u.full_name, u.mobile_number, u.email, t.name AS taluka_name, d.name AS district_name, s.name AS state_name
    FROM users u JOIN roles r ON r.id = u.role_id LEFT JOIN admin_assignments a ON a.user_id = u.id LEFT JOIN talukas t ON t.id = a.taluka_id
    LEFT JOIN districts d ON d.id = COALESCE(t.district_id, a.district_id) LEFT JOIN states s ON s.id = d.state_id
    WHERE r.name = 'taluka_admin' ORDER BY u.full_name`)).rows);
}));
router.post('/taluka-admins', h(async (req, res) => {
  const user = int(req.body.user_id), taluka = int(req.body.taluka_id), district = int(req.body.district_id);
  if (!user || (!taluka && !district)) throw new UserError('Please choose a member and an area.');
  const { rows: [m] } = await pool.query(`SELECT r.name AS role, u.approval_status FROM users u JOIN roles r ON r.id = u.role_id WHERE u.id = $1`, [user]);
  if (!m || m.approval_status !== 'approved' || m.role === 'master_admin') throw new UserError('Please choose an approved member.');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('DELETE FROM admin_assignments WHERE user_id = $1', [user]);
    await client.query('INSERT INTO admin_assignments (user_id, taluka_id, district_id, assigned_by) VALUES ($1,$2,$3,$4)', [user, taluka, taluka ? null : district, req.user.id]);
    await client.query(`UPDATE users SET role_id = (SELECT id FROM roles WHERE name = 'taluka_admin') WHERE id = $1`, [user]);
    await client.query('COMMIT');
  } catch (e) { await client.query('ROLLBACK'); throw e; } finally { client.release(); }
  await notify(user, 'You are now a Taluka Admin. The Admin link is in the menu.', '#/account');
  res.json({ message: 'Taluka Admin added.' });
}));
router.delete('/taluka-admins/:id', h(async (req, res) => {
  const id = idParam(req.params.id);
  await pool.query('DELETE FROM admin_assignments WHERE user_id = $1', [id]);
  await pool.query(`UPDATE users SET role_id = (SELECT id FROM roles WHERE name='member') WHERE id = $1 AND role_id = (SELECT id FROM roles WHERE name='taluka_admin')`, [id]);
  res.json({ message: 'Removed as Taluka Admin.' });
}));

// ---------- Registrations by area ----------
router.get('/areas', h(async (req, res) => {
  const state = int(req.query.state_id), district = int(req.query.district_id);
  const [table, col, parent, val] = district ? ['talukas', 'taluka_id', 'district_id', district] : state ? ['districts', 'district_id', 'state_id', state] : ['states', 'state_id', null, null];
  res.json((await pool.query(`SELECT a.id, a.name, COUNT(u.id)::int AS members FROM ${table} a
    LEFT JOIN users u ON u.${col} = a.id AND u.approval_status = 'approved' ${parent ? `WHERE a.${parent} = $1` : ''}
    GROUP BY a.id, a.name ORDER BY members DESC, a.name`, parent ? [val] : [])).rows);
}));

// ---------- Correct place names ----------
const PLACES = { district: ['districts', 'state_id'], taluka: ['talukas', 'district_id'] };
const place = (k) => { if (!Object.hasOwn(PLACES, k)) throw new UserError('Not found.', 404); return PLACES[k]; };
router.post('/places/:kind', h(async (req, res) => {
  const [table, parent] = place(req.params.kind);
  await pool.query(`INSERT INTO ${table} (${parent}, name) VALUES ($1,$2)`, [idParam(req.body.parent_id), required(req.body.name, 'Name', 100)]);
  res.status(201).json({ message: 'Added.' });
}));
router.put('/places/:kind/:id', h(async (req, res) => {
  const [table] = place(req.params.kind);
  await pool.query(`UPDATE ${table} SET name = $1 WHERE id = $2`, [required(req.body.name, 'Name', 100), idParam(req.params.id)]);
  res.json({ message: 'Saved.' });
}));

module.exports = router;
