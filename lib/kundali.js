// lib/kundali.js — birth chart (D1, whole-sign houses, Lahiri) and Mangal dosha
const A = require('astronomy-engine');
const { ayanamsa, NAKSHATRAS, RASHIS } = require('./horoscope');
const mod = (n, m) => ((n % m) + m) % m;
// Nearest town gives latitude and longitude for the ascendant
const TOWNS = Object.fromEntries(`Panaji 15.50 73.83|Mapusa 15.59 73.81|Margao 15.27 73.96|Vasco da Gama 15.40 73.81|Ponda 15.40 74.01|Bicholim 15.59 73.95|Pernem 15.72 73.80|Valpoi 15.53 74.14|Quepem 15.21 74.08|Sanguem 15.23 74.15|Canacona 15.01 74.05|Sawantwadi 15.91 73.82|Vengurla 15.86 73.63|Kudal 16.01 73.69|Malvan 16.06 73.46|Kankavli 16.27 73.71|Ratnagiri 16.99 73.30|Chiplun 17.53 73.51|Kolhapur 16.70 74.24|Sangli 16.85 74.58|Satara 17.68 74.00|Pune 18.52 73.86|Mumbai 19.08 72.88|Thane 19.22 72.98|Nashik 20.00 73.79|Solapur 17.66 75.91|Chhatrapati Sambhajinagar 19.88 75.34|Nagpur 21.15 79.09|Belagavi 15.85 74.50|Khanapur 15.64 74.51|Karwar 14.80 74.13|Ankola 14.66 74.30|Kumta 14.43 74.42|Sirsi 14.62 74.84|Hubballi 15.36 75.12|Dharwad 15.46 75.01|Udupi 13.34 74.75|Mangaluru 12.91 74.86|Shivamogga 13.93 75.57|Mysuru 12.30 76.64|Bengaluru 12.97 77.59|Kasaragod 12.50 74.99|Kannur 11.87 75.37|Kozhikode 11.26 75.78|Kochi 9.93 76.27|Thiruvananthapuram 8.52 76.94|Hyderabad 17.39 78.49|Chennai 13.08 80.27|Delhi 28.61 77.21|Ahmedabad 23.02 72.57|Surat 21.17 72.83|Vadodara 22.31 73.18|Indore 22.72 75.86|Kolkata 22.57 88.36`
  .split('|').map((t) => { const m = t.match(/^(.*) ([\d.]+) ([\d.]+)$/); return [m[1], [Number(m[2]), Number(m[3])]]; }));
const HOUSES = [1, 2, 4, 7, 8, 12]; // Mars in these houses is read as Mangal dosha

function kundali(dob, time, town) {
  if (!dob || !time || !Object.hasOwn(TOWNS, town || '')) return null;
  const date = new Date(`${dob}T${time.slice(0, 5)}:00+05:30`), [lat, lon] = TOWNS[town], ay = ayanamsa(date);
  if (isNaN(date)) return null;
  const T = (date.getTime() - Date.UTC(2000, 0, 1, 12)) / 86400000 / 36525, rad = Math.PI / 180;
  const at = (body, d = date) => (body === 'Sun' ? A.SunPosition(d).elon : body === 'Moon' ? A.EclipticGeoMoon(d).lon : A.Ecliptic(A.GeoVector(body, d, true)).elon);
  const list = [['Sun', 'Surya', 'Su'], ['Moon', 'Chandra', 'Mo'], ['Mars', 'Mangal', 'Ma'], ['Mercury', 'Budh', 'Me'], ['Jupiter', 'Guru', 'Ju'], ['Venus', 'Shukra', 'Ve'], ['Saturn', 'Shani', 'Sa']]
    .map(([b, name, short]) => { const l = at(b), later = at(b, new Date(date.getTime() + 6 * 3600e3)); return { name, short, lon: mod(l - ay, 360), retro: b !== 'Sun' && b !== 'Moon' && mod(later - l + 180, 360) - 180 < 0 }; });
  const node = 125.04452 - 1934.136261 * T + 0.0020708 * T * T; // mean node
  list.push({ name: 'Rahu', short: 'Ra', lon: mod(node - ay, 360) }, { name: 'Ketu', short: 'Ke', lon: mod(node + 180 - ay, 360) });
  const th = (A.SiderealTime(date) * 15 + lon) * rad, eps = (23.4393 - 0.0130 * T) * rad;
  const asc = mod(Math.atan2(Math.cos(th), -(Math.sin(th) * Math.cos(eps) + Math.tan(lat * rad) * Math.sin(eps))) / rad - ay, 360);
  const lagna = Math.floor(asc / 30), moonSign = Math.floor(list[1].lon / 30), mars = Math.floor(list[2].lon / 30);
  const planets = list.map((p) => { const r = Math.floor(p.lon / 30), n = Math.floor(p.lon / (360 / 27)); return { name: p.name, short: p.short, retro: !!p.retro, degree: Math.floor(p.lon % 30), rashi: RASHIS[r], rashi_no: r + 1, house: mod(r - lagna, 12) + 1, nakshatra: NAKSHATRAS[n] }; });
  const fromLagna = mod(mars - lagna, 12) + 1, fromMoon = mod(mars - moonSign, 12) + 1;
  return { town, lagna: { rashi: RASHIS[lagna], rashi_no: lagna + 1, degree: Math.floor(asc % 30) }, planets, lons: list.map((p) => p.lon), asc,
    mangal: { from_lagna: fromLagna, from_moon: fromMoon, dosha: HOUSES.includes(fromLagna) || HOUSES.includes(fromMoon), both: HOUSES.includes(fromLagna) && HOUSES.includes(fromMoon) } };
}
module.exports = { kundali, TOWNS: Object.keys(TOWNS) };
