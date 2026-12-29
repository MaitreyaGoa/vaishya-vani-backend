// lib/forms.js — one place that checks member, matrimony and business forms.
// "strict" is the member's own form. An admin edit may leave optional details blank.
const pool = require('../config/db');
const { UserError, text, required, mobile, webLink, truthy, location } = require('./util');
const { moonLongitude } = require('./horoscope');
const { TOWNS } = require('./kundali');
const { int } = require('./util');

const PROFILE_FOR = ['Self', 'Son', 'Daughter', 'Brother', 'Sister', 'Relative'];
const MARITAL = ['Never married', 'Divorced', 'Widowed'];
const MANGLIK = ['No', 'Yes', 'Partial', "Don't know"];
const BLOOD = ['A+', 'A-', 'B+', 'B-', 'O+', 'O-', 'AB+', 'AB-'];
const maybe = (strict, v, label, max) => (strict ? required(v, label, max) : text(v, max));
const oneOf = (list, v, msg, strict) => {
  if (list.includes(v)) return v;
  if (!strict && !text(v)) return null;
  throw new UserError(msg);
};

// Day and month only
function birthday(b) {
  const m = int(b.birth_month), d = int(b.birth_day);
  if (!m && !d) return null;
  if (!m || !d || m > 12 || d > new Date(Date.UTC(2024, m, 0)).getUTCDate()) throw new UserError('Please check the birthday.');
  return `${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

async function member(b, strict, userId) {
  const phone = mobile(b.mobile_number, 'Mobile number', strict);
  if (phone) {
    const taken = await pool.query('SELECT 1 FROM users WHERE mobile_number = $1 AND id <> $2', [phone, userId]);
    if (taken.rows.length) throw new UserError('This mobile number is already registered. Please contact the admin.', 409);
  }
  const loc = strict || b.state_id ? await location(b) : { state_id: null, district_id: null, taluka_id: null };
  return { full_name: required(b.full_name, 'Full name', 150), mobile_number: phone, ...loc,
    village: maybe(strict, b.village, 'Village / town', 120), address: text(b.address, 300), occupation: text(b.occupation, 150),
    community_reference: text(b.community_reference, 200), birth_md: birthday(b), blood_group: oneOf(BLOOD, b.blood_group, 'Please choose the blood group.', false),
    is_donor: truthy(b.is_donor) && BLOOD.includes(b.blood_group) };
}

const prefAge = (v) => { const n = int(v); return n && n >= 18 && n <= 100 ? n : null; };

async function matrimony(b, strict) {
  const gender = oneOf(['Male', 'Female'], b.gender, 'Please choose bride or groom.', true);
  const dob = text(b.date_of_birth, 10);
  let age = null;
  if (dob || strict) {
    const d = /^\d{4}-\d{2}-\d{2}$/.test(dob || '') ? new Date(dob + 'T00:00:00Z') : null;
    if (!d || isNaN(d) || d.toISOString().slice(0, 10) !== dob) throw new UserError('Please enter the date of birth.');
    age = (await pool.query(`SELECT DATE_PART('year', AGE($1::date))::int AS age`, [dob])).rows[0].age;
    // Legal marriage age in India: 21 for men, 18 for women. This applies to admin edits too.
    const min = gender === 'Male' ? 21 : 18;
    if (age < min) throw new UserError(`The ${gender === 'Male' ? 'groom' : 'bride'} must be at least ${min} years old.`);
    if (age > 100) throw new UserError('Please check the date of birth.');
  }
  const time = truthy(b.time_unknown) ? null : text(b.birth_time, 5);
  if (time && !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) throw new UserError('Please check the time of birth.');
  if (strict && !time && !truthy(b.time_unknown)) throw new UserError('Please enter the time of birth, or tick that it is not known.');
  const out = {
    candidate_name: required(b.candidate_name, 'Name', 150), profile_for: oneOf(PROFILE_FOR, b.profile_for, 'Please choose who this profile is for.', strict),
    gender, marital_status: oneOf(MARITAL, b.marital_status, 'Please choose the marital status.', strict), date_of_birth: dob,
    birth_time: time, birth_place: maybe(strict, b.birth_place, 'Place of birth', 150), manglik: oneOf(MANGLIK, b.manglik, 'Please choose Manglik status.', false),
    moon_longitude: moonLongitude(dob, time), height: text(b.height, 20), education: maybe(strict, b.education, 'Education', 150),
    profession: maybe(strict, b.profession, 'Profession', 150), native_place: maybe(strict, b.native_place, 'Native place', 150),
    current_location: text(b.current_location, 150), gotra: text(b.gotra, 100), language_preference: text(b.language_preference, 100),
    family_introduction: text(b.family_introduction, 1500), family_contact: mobile(b.family_contact, 'Family contact number', strict),
    phone_visible: truthy(b.phone_visible), blur_photos: truthy(b.blur_photos), birth_town: oneOf(TOWNS, b.birth_town, 'Please choose the nearest town.', false),
    pref_min_age: prefAge(b.pref_min_age), pref_max_age: prefAge(b.pref_max_age), pref_education: text(b.pref_education, 100), pref_place: text(b.pref_place, 100),
  };
  if (age !== null) out.age = age;
  return out;
}

async function business(b, strict) {
  const donation = String(b.donation_amount ?? '').replace(/[,\s₹]/g, '');
  if (donation && !/^\d{1,8}$/.test(donation)) throw new UserError('Please enter the donation amount in whole rupees.');
  const loc = strict || b.state_id ? await location(b) : {};
  return { business_name: required(b.business_name, 'Business name', 200), category: maybe(strict, b.category, 'Category', 100),
    description: maybe(strict, b.description, 'Business details', 2000), contact_number: mobile(b.contact_number, 'Business contact number', strict),
    address: text(b.address, 300), city: maybe(strict, b.city, 'City / village', 100), ...loc,
    website_url: webLink(b.website_url), social_links: webLink(b.social_links), donation_amount: donation ? Number(donation) : null };
}

module.exports = { member, matrimony, business };
