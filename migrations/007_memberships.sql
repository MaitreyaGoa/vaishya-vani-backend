-- migrations/007_memberships.sql
-- Phase 7: Monetization
-- Plans table (static — admin edits via SQL or later via admin panel)
-- Subscriptions table — tracks which user has paid for what

CREATE TABLE plans (
  id SERIAL PRIMARY KEY,
  name VARCHAR(100) NOT NULL,           -- 'Free', 'Premium Member', 'Business Premium'
  plan_type VARCHAR(30) NOT NULL,        -- 'member' | 'business'
  price_inr INTEGER NOT NULL DEFAULT 0,  -- in paise (₹999 = 99900)
  duration_days INTEGER NOT NULL DEFAULT 365,
  features JSONB,                        -- array of feature strings
  is_active BOOLEAN DEFAULT TRUE,
  created_at TIMESTAMP DEFAULT NOW()
);

CREATE TABLE subscriptions (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  plan_id INTEGER NOT NULL REFERENCES plans(id),
  razorpay_order_id VARCHAR(100),
  razorpay_payment_id VARCHAR(100),
  razorpay_signature VARCHAR(255),
  amount_paid INTEGER NOT NULL,          -- in paise
  status VARCHAR(20) NOT NULL DEFAULT 'pending', -- pending | active | expired | failed
  starts_at TIMESTAMP,
  expires_at TIMESTAMP,
  created_at TIMESTAMP DEFAULT NOW()
);

CREATE INDEX idx_sub_user ON subscriptions(user_id);
CREATE INDEX idx_sub_status ON subscriptions(status);

-- Add premium flag to users table
ALTER TABLE users ADD COLUMN IF NOT EXISTS is_premium BOOLEAN DEFAULT FALSE;
ALTER TABLE users ADD COLUMN IF NOT EXISTS premium_expires_at TIMESTAMP;

-- Seed the 3 plans
INSERT INTO plans (name, plan_type, price_inr, duration_days, features) VALUES
(
  'Free Member',
  'member',
  0,
  36500,
  '["Basic community profile", "Browse matrimony profiles", "Browse business directory", "Send up to 5 interests/month", "View community events and news"]'
),
(
  'Premium Member',
  'member',
  99900,
  365,
  '["Everything in Free", "Verified ✓ badge on your profile", "Featured in matrimony search results", "Unlimited interest requests", "Family contact visible to all matches", "Priority admin support"]'
),
(
  'Business Premium',
  'business',
  199900,
  365,
  '["Featured business listing (appears first in Business Hub)", "Highlighted gold card in search results", "Business profile verified badge", "Featured on homepage Business Hub section", "Priority listing in your category"]'
);
