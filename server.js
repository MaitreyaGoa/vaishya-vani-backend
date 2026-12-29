// server.js
require('dotenv').config();
const express = require('express');
const cors = require('cors');
const { MulterError } = require('multer');

if (!process.env.JWT_SECRET) {
  console.error('JWT_SECRET is missing. Add it in Render > Environment.');
  process.exit(1);
}

const app = express();
app.disable('x-powered-by');
app.use(cors());
app.use(express.json({ limit: '100kb' }));
app.use(express.urlencoded({ extended: false, limit: '10kb' }));

app.use('/api', require('./routes/public'));    // no sign-in needed
app.use('/api', require('./routes/auth'));      // Google sign-in, my account
app.use('/api', require('./routes/matrimony')); // verified members
app.use('/api', require('./routes/matches'));   // horoscope matching, shortlist, daily page
app.use('/api', require('./routes/business'));  // verified members
app.use('/api', require('./routes/community')); // verified members
app.use('/api/admin', require('./routes/admin'));

// Parked for later: Razorpay membership payments. Set PAYMENTS_ENABLED=true to switch on.
if (process.env.PAYMENTS_ENABLED === 'true') app.use('/api', require('./routes/payments'));

app.use((req, res) => res.status(404).json({ error: 'Not found.' }));

app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  if (err instanceof MulterError) {
    const msg = err.code === 'LIMIT_FILE_SIZE' ? 'Each image must be under 5 MB.' : 'Too many images. Please choose fewer.';
    return res.status(400).json({ error: msg });
  }
  if (err.code === '23505') return res.status(409).json({ error: 'This is already registered.' });
  if (err.status && err.status < 500 || err.name === 'UserError' || err.constructor.name === 'UserError') {
    return res.status(err.status).json({ error: err.message });
  }
  console.error(req.method, req.path, err);
  res.status(500).json({ error: 'Something went wrong. Please try again.' });
});

const PORT = process.env.PORT || 5000;
app.listen(PORT, () => console.log(`Server running on port ${PORT}`));
