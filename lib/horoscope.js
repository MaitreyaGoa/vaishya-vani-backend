// lib/horoscope.js — Ashtakoot guna milan (36 points)
// The Moon's position is calculated astronomically (astronomy-engine) and converted to
// the sidereal zodiac with the Lahiri ayanamsa. Nakshatra, rashi and all eight kootas
// follow from it. Birth times are read as Indian Standard Time.
const Astronomy = require('astronomy-engine');

const NAKSHATRAS = ['Ashwini', 'Bharani', 'Krittika', 'Rohini', 'Mrigashira', 'Ardra', 'Punarvasu', 'Pushya', 'Ashlesha', 'Magha', 'Purva Phalguni',
  'Uttara Phalguni', 'Hasta', 'Chitra', 'Swati', 'Vishakha', 'Anuradha', 'Jyeshtha', 'Mula', 'Purva Ashadha', 'Uttara Ashadha', 'Shravana',
  'Dhanishta', 'Shatabhisha', 'Purva Bhadrapada', 'Uttara Bhadrapada', 'Revati'];
const RASHIS = ['Mesha (Aries)', 'Vrishabha (Taurus)', 'Mithuna (Gemini)', 'Karka (Cancer)', 'Simha (Leo)', 'Kanya (Virgo)', 'Tula (Libra)',
  'Vrishchika (Scorpio)', 'Dhanu (Sagittarius)', 'Makara (Capricorn)', 'Kumbha (Aquarius)', 'Meena (Pisces)'];
const TITHIS = ['Pratipada', 'Dwitiya', 'Tritiya', 'Chaturthi', 'Panchami', 'Shashthi', 'Saptami', 'Ashtami', 'Navami', 'Dashami', 'Ekadashi', 'Dwadashi',
  'Trayodashi', 'Chaturdashi'];

const mod = (n, m) => ((n % m) + m) % m;

function ayanamsa(date) { // Lahiri
  const centuries = (date.getTime() - Date.UTC(2000, 0, 1, 12)) / 86400000 / 36525;
  return 23.857092 + 1.396971 * centuries + 0.000309 * centuries * centuries;
}
const moonAt = (date) => mod(Astronomy.EclipticGeoMoon(date).lon - ayanamsa(date), 360);

// '1995-08-14' + '10:35' (IST) > Moon longitude, or null when the time is unknown
function moonLongitude(dob, time) {
  if (!dob || !time) return null;
  const d = new Date(`${dob}T${time.slice(0, 5)}:00+05:30`);
  return isNaN(d) ? null : moonAt(d);
}

const nakOf = (lon) => Math.floor(lon / (360 / 27)) % 27;
const rashiOf = (lon) => Math.floor(lon / 30) % 12;
const describe = (lon) => (lon === null || lon === undefined ? null
  : { nakshatra: NAKSHATRAS[nakOf(lon)], pada: Math.floor((lon % (360 / 27)) / (360 / 108)) + 1, rashi: RASHIS[rashiOf(lon)] });

// ---------- Koota tables ----------
const VARNA = [3, 2, 1, 4, 3, 2, 1, 4, 3, 2, 1, 4]; // by rashi, higher = higher
// Vashya groups: 0 quadruped, 1 human, 2 water, 3 wild, 4 insect. [bride][groom]
const VASHYA_POINTS = [[2, 1, 1, 0.5, 1], [1, 2, 0.5, 0, 1], [1, 0.5, 2, 1, 1], [0, 0, 0, 2, 0], [1, 1, 1, 0, 2]];
function vashya(lon) {
  const r = rashiOf(lon), late = lon % 30 >= 15;
  if (r === 8) return late ? 0 : 1;  // Sagittarius: human then quadruped
  if (r === 9) return late ? 2 : 0;  // Capricorn: quadruped then water
  return [0, 0, 1, 2, 3, 1, 1, 4, null, null, 1, 2][r];
}
// 0 horse 1 elephant 2 sheep 3 snake 4 dog 5 cat 6 rat 7 cow 8 buffalo 9 tiger 10 deer 11 monkey 12 mongoose 13 lion
const YONI = [0, 1, 2, 3, 3, 4, 5, 2, 5, 6, 6, 7, 8, 9, 8, 9, 10, 10, 4, 11, 12, 11, 13, 0, 13, 7, 1];
const pairSet = (s) => new Set(s.split(' '));
const YONI_0 = pairSet('0-8 1-13 2-11 3-12 4-10 5-6 7-9');
const YONI_1 = pairSet('0-7 0-9 0-10 0-13 1-9 2-4 2-6 2-9 2-13 3-5 3-6 3-7 3-8 4-6 4-9 4-12 4-13 5-9 5-13 6-12 7-13 8-9 8-13 9-10 9-11 9-13 10-13');
const YONI_3 = pairSet('0-3 0-11 1-2 1-3 1-8 1-11 2-7 2-8 2-12 5-10 5-11 7-8 7-10 11-12');
function yoniPoints(a, b) {
  if (a === b) return 4;
  const k = a < b ? `${a}-${b}` : `${b}-${a}`;
  return YONI_0.has(k) ? 0 : YONI_1.has(k) ? 1 : YONI_3.has(k) ? 3 : 2;
}
// Rashi lords: 0 Sun 1 Moon 2 Mars 3 Mercury 4 Jupiter 5 Venus 6 Saturn
const LORD = [2, 5, 3, 1, 0, 3, 5, 2, 4, 6, 6, 4];
const FRIENDS = [[1, 2, 4], [0, 3], [0, 1, 4], [0, 5], [0, 1, 2], [3, 6], [3, 5]];
const ENEMIES = [[5, 6], [], [3], [1], [3, 5], [0, 1], [0, 1, 2]];
function maitriPoints(a, b) {
  if (a === b) return 5;
  const view = (x, y) => (FRIENDS[x].includes(y) ? 'f' : ENEMIES[x].includes(y) ? 'e' : 'n');
  return { ff: 5, fn: 4, nn: 3, ef: 1, en: 0.5, ee: 0 }[[view(a, b), view(b, a)].sort().join('')];
}
const GANA = [0, 1, 2, 1, 0, 1, 0, 0, 2, 2, 1, 1, 0, 2, 0, 2, 0, 2, 2, 1, 1, 0, 2, 2, 1, 1, 0]; // 0 deva 1 manushya 2 rakshasa
const GANA_POINTS = [[6, 5, 1], [6, 6, 0], [0, 0, 6]]; // [bride][groom]
const NADI = [0, 1, 2, 2, 1, 0];

function gunaMilan(groomLon, brideLon) {
  const g = { n: nakOf(groomLon), r: rashiOf(groomLon) }, b = { n: nakOf(brideLon), r: rashiOf(brideLon) };
  const taraOk = (from, to) => ![3, 5, 7].includes((mod(to - from, 27) + 1) % 9);
  const gap = mod(b.r - g.r, 12) + 1;
  const kootas = [
    { name: 'Varna', about: 'Outlook on work and duty', max: 1, points: VARNA[g.r] >= VARNA[b.r] ? 1 : 0 },
    { name: 'Vashya', about: 'Mutual pull and influence', max: 2, points: VASHYA_POINTS[vashya(brideLon)][vashya(groomLon)] },
    { name: 'Tara', about: 'Luck and wellbeing together', max: 3, points: (taraOk(g.n, b.n) ? 1.5 : 0) + (taraOk(b.n, g.n) ? 1.5 : 0) },
    { name: 'Yoni', about: 'Closeness and comfort', max: 4, points: yoniPoints(YONI[g.n], YONI[b.n]) },
    { name: 'Graha Maitri', about: 'Friendship and thinking alike', max: 5, points: maitriPoints(LORD[g.r], LORD[b.r]) },
    { name: 'Gana', about: 'Temperament', max: 6, points: GANA_POINTS[GANA[b.n]][GANA[g.n]] },
    { name: 'Bhakoot', about: 'Love and family life', max: 7, points: [2, 12, 5, 9, 6, 8].includes(gap) ? 0 : 7 },
    { name: 'Nadi', about: 'Health and family line', max: 8, points: NADI[g.n % 6] === NADI[b.n % 6] ? 0 : 8 },
  ];
  const total = kootas.reduce((s, k) => s + k.points, 0);
  const verdict = total >= 32 ? 'Excellent' : total >= 24 ? 'Very good' : total >= 18 ? 'Good' : 'Below 18';
  const notes = [];
  if (kootas[7].points === 0) notes.push('Nadi dosha is shown (same Nadi).');
  if (kootas[6].points === 0) notes.push('Bhakoot dosha is shown.');
  return { total, verdict, kootas, notes };
}

// Today's sky, plus the traditional "tara" of the day for a birth nakshatra
const TARA = [['Janma', 'A quiet day. Take it slowly.'], ['Sampat', 'Good for money and new work.'], ['Vipat', 'Keep plans simple today.'],
  ['Kshema', 'A comfortable, settled day.'], ['Pratyari', 'Be patient in conversations.'], ['Sadhaka', 'Good for finishing what you started.'],
  ['Vadha', 'Rest, and leave big decisions for later.'], ['Mitra', 'Good for meeting people.'], ['Ati Mitra', 'A very friendly day. Reach out to someone.']];
function tithiAt(date) {
  const t = Math.floor(Astronomy.MoonPhase(date) / 12) % 30;
  return { paksha: t < 15 ? 'Shukla' : 'Krishna', tithi: t === 14 ? 'Purnima' : t === 29 ? 'Amavasya' : TITHIS[t % 15], n: t + 1 };
}
function today(birthLon, now = new Date()) {
  const lon = moonAt(now), t = tithiAt(now);
  const out = { nakshatra: NAKSHATRAS[nakOf(lon)], rashi: RASHIS[rashiOf(lon)], paksha: t.paksha, tithi: t.tithi };
  if (birthLon !== null && birthLon !== undefined) {
    const [name, text] = TARA[mod(nakOf(lon) - nakOf(birthLon), 27) % 9];
    out.tara = { name, text };
  }
  return out;
}

module.exports = { ayanamsa, tithiAt, RASHIS, moonLongitude, describe, gunaMilan, today, NAKSHATRAS };
