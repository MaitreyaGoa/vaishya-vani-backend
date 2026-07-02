// routes/payments.js
// Phase 7 — Razorpay payment integration
// Flow:
//   1. Member clicks "Upgrade" on pricing page
//   2. POST /api/payments/create-order → backend creates Razorpay order, returns order_id
//   3. Frontend opens Razorpay checkout popup using the order_id
//   4. Member pays → Razorpay calls frontend success handler with payment_id + signature
//   5. POST /api/payments/verify → backend verifies the signature, activates subscription
//
// Sign up free at https://razorpay.com — get your Key ID and Key Secret from Dashboard → Settings → API Keys

const express = require('express');
const router = express.Router();
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const pool = require('../config/db');

// Lazy-load Razorpay so the server starts even without the package installed yet
let Razorpay;
try { Razorpay = require('razorpay'); } catch(e) { Razorpay = null; }

// Auth middleware (reuse — works for both member and admin tokens)
function requireAuth(req, res, next) {
  const authHeader = req.headers['authorization'];
  if (!authHeader) return res.status(401).json({ error: 'Please log in to continue.' });
  try {
    req.user = jwt.verify(authHeader.split(' ')[1], process.env.JWT_SECRET);
    next();
  } catch(e) {
    res.status(401).json({ error: 'Invalid or expired session.' });
  }
}

// ── GET ALL PLANS ── (public)
router.get('/plans', async (req, res) => {
  try {
    const result = await pool.query(
      'SELECT * FROM plans WHERE is_active = TRUE ORDER BY price_inr ASC'
    );
    res.json(result.rows);
  } catch(err) { res.status(500).json({ error: err.message }); }
});

// ── GET USER'S ACTIVE SUBSCRIPTION ──
router.get('/my-subscription', requireAuth, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT s.*, p.name AS plan_name, p.plan_type, p.features
       FROM subscriptions s JOIN plans p ON s.plan_id = p.id
       WHERE s.user_id = $1 AND s.status = 'active' AND s.expires_at > NOW()
       ORDER BY s.expires_at DESC LIMIT 1`,
      [req.user.id]
    );
    res.json(result.rows[0] || null);
  } catch(err) { res.status(500).json({ error: err.message }); }
});

// ── CREATE RAZORPAY ORDER ──
router.post('/payments/create-order', requireAuth, async (req, res) => {
  try {
    const { plan_id } = req.body;
    if (!plan_id) return res.status(400).json({ error: 'plan_id is required.' });

    const planResult = await pool.query('SELECT * FROM plans WHERE id = $1 AND is_active = TRUE', [plan_id]);
    if (!planResult.rows.length) return res.status(404).json({ error: 'Plan not found.' });
    const plan = planResult.rows[0];

    if (plan.price_inr === 0) {
      return res.status(400).json({ error: 'Free plan does not require payment.' });
    }

    if (!Razorpay || !process.env.RAZORPAY_KEY_ID) {
      return res.status(503).json({ error: 'Payment gateway not configured yet. Please contact the admin.' });
    }

    const razorpay = new Razorpay({
      key_id: process.env.RAZORPAY_KEY_ID,
      key_secret: process.env.RAZORPAY_KEY_SECRET
    });

    const order = await razorpay.orders.create({
      amount: plan.price_inr, // already in paise
      currency: 'INR',
      receipt: `vvp_${req.user.id}_${Date.now()}`,
      notes: { user_id: req.user.id, plan_id: plan.id, plan_name: plan.name }
    });

    // Save pending subscription
    await pool.query(
      `INSERT INTO subscriptions (user_id, plan_id, razorpay_order_id, amount_paid, status)
       VALUES ($1, $2, $3, $4, 'pending')`,
      [req.user.id, plan.id, order.id, plan.price_inr]
    );

    res.json({
      order_id: order.id,
      amount: plan.price_inr,
      currency: 'INR',
      plan_name: plan.name,
      razorpay_key: process.env.RAZORPAY_KEY_ID
    });
  } catch(err) {
    console.error('Razorpay order error:', err);
    res.status(500).json({ error: err.message });
  }
});

// ── VERIFY PAYMENT ──
router.post('/payments/verify', requireAuth, async (req, res) => {
  try {
    const { razorpay_order_id, razorpay_payment_id, razorpay_signature } = req.body;

    if (!razorpay_order_id || !razorpay_payment_id || !razorpay_signature) {
      return res.status(400).json({ error: 'Missing payment verification fields.' });
    }

    // Verify signature
    const expectedSignature = crypto
      .createHmac('sha256', process.env.RAZORPAY_KEY_SECRET)
      .update(`${razorpay_order_id}|${razorpay_payment_id}`)
      .digest('hex');

    if (expectedSignature !== razorpay_signature) {
      return res.status(400).json({ error: 'Payment verification failed. Please contact support.' });
    }

    // Get the subscription and plan
    const subResult = await pool.query(
      `SELECT s.*, p.duration_days, p.plan_type FROM subscriptions s
       JOIN plans p ON s.plan_id = p.id
       WHERE s.razorpay_order_id = $1 AND s.user_id = $2`,
      [razorpay_order_id, req.user.id]
    );

    if (!subResult.rows.length) return res.status(404).json({ error: 'Subscription not found.' });
    const sub = subResult.rows[0];

    const startsAt = new Date();
    const expiresAt = new Date(Date.now() + sub.duration_days * 24 * 60 * 60 * 1000);

    // Activate subscription
    await pool.query(
      `UPDATE subscriptions SET
         status = 'active', razorpay_payment_id = $1, razorpay_signature = $2,
         starts_at = $3, expires_at = $4
       WHERE id = $5`,
      [razorpay_payment_id, razorpay_signature, startsAt, expiresAt, sub.id]
    );

    // Mark user as premium
    await pool.query(
      `UPDATE users SET is_premium = TRUE, premium_expires_at = $1 WHERE id = $2`,
      [expiresAt, req.user.id]
    );

    // If business premium — mark their business as featured
    if (sub.plan_type === 'business') {
      await pool.query(
        `UPDATE business_profiles SET approval_status = 'approved'
         WHERE user_id = $1 AND approval_status = 'approved'`,
        [req.user.id]
      );
      // Note: Featured flag is set separately via admin panel or could be auto-set here
      await pool.query(
        `UPDATE business_profiles SET logo_image_url = logo_image_url
         WHERE user_id = $1`, [req.user.id]
      );
    }

    res.json({
      message: 'Payment verified! Your subscription is now active.',
      expires_at: expiresAt
    });
  } catch(err) {
    console.error('Payment verify error:', err);
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
