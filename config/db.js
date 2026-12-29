// config/db.js — PostgreSQL connection pool (values come from environment variables)
require('dotenv').config();
const { Pool, types } = require('pg');

// Return DATE columns as plain 'YYYY-MM-DD' text so dates never shift by a day
types.setTypeParser(1082, (v) => v);

const pool = new Pool({
  host: process.env.DB_HOST || 'localhost',
  port: process.env.DB_PORT || 5432,
  user: process.env.DB_USER || 'postgres',
  password: process.env.DB_PASSWORD || '',
  database: process.env.DB_NAME || 'vaishya_vani_connect',
  // Neon needs SSL. Set DB_SSL=false only for a database on your own computer.
  ssl: process.env.DB_SSL === 'false' ? false : { rejectUnauthorized: false },
});

pool.on('error', (err) => console.error('Unexpected PostgreSQL error:', err.message));

module.exports = pool;
