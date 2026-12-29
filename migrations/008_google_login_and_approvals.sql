-- migrations/008_google_login_and_approvals.sql
-- Google-only sign-in, admin approval for everything, business photos + donation
-- pledge, notifications and visit counter.
-- Safe to run more than once. It does not delete any existing data.

-- ---------- Members ----------
-- Status flow: draft (signed in, form not sent) > pending > approved / rejected
ALTER TABLE users ADD COLUMN IF NOT EXISTS google_sub VARCHAR(64);
ALTER TABLE users ADD COLUMN IF NOT EXISTS profile_photo_public_id TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS village VARCHAR(120);
ALTER TABLE users ADD COLUMN IF NOT EXISTS address TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS occupation VARCHAR(150);
ALTER TABLE users ADD COLUMN IF NOT EXISTS community_reference VARCHAR(200);
ALTER TABLE users ADD COLUMN IF NOT EXISTS rejection_reason TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS submitted_at TIMESTAMP;
ALTER TABLE users ALTER COLUMN mobile_number DROP NOT NULL; -- filled in on the form, after Google sign-in
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_google_sub ON users(google_sub);

-- ---------- Matrimony ----------
ALTER TABLE matrimony_profiles ADD COLUMN IF NOT EXISTS candidate_name VARCHAR(150);
ALTER TABLE matrimony_profiles ADD COLUMN IF NOT EXISTS profile_for VARCHAR(20);
ALTER TABLE matrimony_profiles ADD COLUMN IF NOT EXISTS date_of_birth DATE;
ALTER TABLE matrimony_profiles ADD COLUMN IF NOT EXISTS marital_status VARCHAR(30);
ALTER TABLE matrimony_profiles ADD COLUMN IF NOT EXISTS rejection_reason TEXT;

-- ---------- Business ----------
-- donation_amount is a pledge in rupees. Only the owner and Master Admin see it.
ALTER TABLE business_profiles ADD COLUMN IF NOT EXISTS donation_amount INTEGER;
ALTER TABLE business_profiles ADD COLUMN IF NOT EXISTS featured BOOLEAN DEFAULT FALSE;
ALTER TABLE business_profiles ADD COLUMN IF NOT EXISTS rejection_reason TEXT;

CREATE TABLE IF NOT EXISTS business_photos (
  id SERIAL PRIMARY KEY,
  business_id INTEGER NOT NULL REFERENCES business_profiles(id) ON DELETE CASCADE,
  url TEXT NOT NULL,
  public_id TEXT,
  created_at TIMESTAMP DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_business_photos_business ON business_photos(business_id);

-- ---------- Notifications ----------
CREATE TABLE IF NOT EXISTS notifications (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  message TEXT NOT NULL,
  link VARCHAR(100),
  is_read BOOLEAN DEFAULT FALSE,
  created_at TIMESTAMP DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id, is_read);

-- ---------- Site visits ----------
CREATE TABLE IF NOT EXISTS site_visits (
  visit_date DATE PRIMARY KEY,
  visits INTEGER NOT NULL DEFAULT 0
);

-- ---------- Horoscope ----------
-- moon_longitude is worked out by the server from birth date + time; matching uses it.
ALTER TABLE matrimony_profiles ADD COLUMN IF NOT EXISTS birth_time TIME;
ALTER TABLE matrimony_profiles ADD COLUMN IF NOT EXISTS birth_place VARCHAR(150);
ALTER TABLE matrimony_profiles ADD COLUMN IF NOT EXISTS manglik VARCHAR(20);
ALTER TABLE matrimony_profiles ADD COLUMN IF NOT EXISTS moon_longitude DOUBLE PRECISION;

-- Shortlisted or skipped profiles
CREATE TABLE IF NOT EXISTS match_choices (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  profile_id INTEGER NOT NULL REFERENCES matrimony_profiles(id) ON DELETE CASCADE,
  choice VARCHAR(10) NOT NULL, -- shortlist | skip
  created_at TIMESTAMP DEFAULT NOW(),
  PRIMARY KEY (user_id, profile_id)
);

-- Who viewed my profile (one row per viewer)
CREATE TABLE IF NOT EXISTS profile_views (
  profile_id INTEGER NOT NULL REFERENCES matrimony_profiles(id) ON DELETE CASCADE,
  viewer_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  viewed_at TIMESTAMP DEFAULT NOW(),
  PRIMARY KEY (profile_id, viewer_id)
);

-- ---------- Daily question ----------
CREATE TABLE IF NOT EXISTS daily_questions (
  id SERIAL PRIMARY KEY,
  question VARCHAR(200) NOT NULL UNIQUE,
  option_a VARCHAR(80) NOT NULL,
  option_b VARCHAR(80) NOT NULL,
  created_at TIMESTAMP DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS daily_answers (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  question_id INTEGER NOT NULL REFERENCES daily_questions(id) ON DELETE CASCADE,
  choice CHAR(1) NOT NULL, -- a | b
  created_at TIMESTAMP DEFAULT NOW(),
  PRIMARY KEY (user_id, question_id)
);

-- ---------- Invites and visits ----------
ALTER TABLE users ADD COLUMN IF NOT EXISTS invite_code VARCHAR(12);
ALTER TABLE users ADD COLUMN IF NOT EXISTS invited_by INTEGER REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE users ADD COLUMN IF NOT EXISTS last_visit_at TIMESTAMP;
ALTER TABLE users ADD COLUMN IF NOT EXISTS previous_visit_at TIMESTAMP;
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_invite_code ON users(invite_code);

-- ---------- Record of admin edits (old and new values) ----------
CREATE TABLE IF NOT EXISTS admin_changes (
  id SERIAL PRIMARY KEY,
  admin_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  kind VARCHAR(20) NOT NULL,
  entry_id INTEGER NOT NULL,
  changes JSONB NOT NULL,
  created_at TIMESTAMP DEFAULT NOW()
);

INSERT INTO daily_questions (question, option_a, option_b) VALUES
('The perfect Sunday morning is…', 'Sleeping in', 'Up early for a walk'),
('After marriage, where would you rather live?', 'With the family', 'Our own place nearby'),
('Your kind of wedding?', 'Big, everyone invited', 'Small and close family'),
('Weekend dinner?', 'Home-cooked together', 'Out at a new place'),
('A holiday together should be…', 'Mountains', 'Beach'),
('Who should manage the money at home?', 'Both together', 'Whoever is better at it'),
('When you disagree, you…', 'Talk right away', 'Cool down first'),
('Better gift?', 'Something useful', 'A surprise'),
('Festivals are best…', 'In the native village', 'At home in the city'),
('Your phone at dinner?', 'Away from the table', 'It''s fine'),
('Tea or coffee?', 'Tea', 'Coffee'),
('Cooking at home should be…', 'Shared by both', 'Done by the one who enjoys it'),
('Saving or enjoying?', 'Save first', 'Enjoy a little now'),
('A long drive needs…', 'Old songs', 'Good conversation'),
('Working partner?', 'Both should work', 'Each couple decides'),
('Your ideal home?', 'House with a garden', 'Flat in the middle of town'),
('Best way to celebrate a birthday?', 'With the whole family', 'Just the two of us'),
('Spicy or mild food?', 'Spicy', 'Mild'),
('Business or job?', 'Own business', 'Steady job'),
('Planning a trip?', 'Every hour planned', 'Decide on the way'),
('Pets at home?', 'Yes, please', 'No, thank you'),
('Movie night?', 'Cinema hall', 'Sofa and blanket'),
('Horoscope matching is…', 'Very important', 'Good to know'),
('Would you move to another city for your partner?', 'Yes', 'I would rather stay'),
('You are more of a…', 'Talker', 'Listener'),
('Household work should be…', 'Split equally', 'Split by who has time'),
('Morning person or night owl?', 'Morning', 'Night'),
('A good first meeting is…', 'With both families', 'Just the two, over tea'),
('Social media after marriage?', 'Share the moments', 'Keep it private'),
('Which matters more?', 'Shared values', 'Shared interests'),
('Fitness together?', 'Yes, every day', 'Now and then'),
('Traditional or modern home decor?', 'Traditional', 'Modern'),
('Which would you pick for a free evening?', 'Friends over', 'Quiet time'),
('Learning something new together?', 'Cooking', 'Dancing'),
('Sweet or savoury?', 'Sweet', 'Savoury'),
('Large decisions need…', 'Advice from elders', 'Only the two of us'),
('Your style of travel?', 'Pilgrimage and temples', 'Adventure'),
('A surprise visit from relatives?', 'Always welcome', 'Please call first'),
('Best season?', 'Monsoon', 'Winter'),
('Gold or experiences?', 'Gold', 'Experiences'),
('Keeping fasts and rituals?', 'Regularly', 'On special days'),
('Which language should children learn first?', 'Mother tongue', 'English'),
('How soon to marry after the match is fixed?', 'Within six months', 'Take a year'),
('You relax with…', 'Music', 'Books or shows'),
('Fish curry or paneer?', 'Fish curry', 'Paneer'),
('Which comes first when buying?', 'Quality', 'Price'),
('Community events?', 'I love helping out', 'I love attending'),
('Being on time is…', 'Very important', 'A little late is fine'),
('A partner who is…', 'Calm', 'Full of energy'),
('Your ideal evening walk?', 'By the river or sea', 'Through the market'),
('Family WhatsApp group?', 'Always active', 'Muted'),
('Should couples share passwords?', 'Yes, nothing to hide', 'Trust means not needing to'),
('Which would you rather fix first?', 'A small worry today', 'The big plan for next year'),
('Best compliment?', 'You are kind', 'You are smart'),
('Outfit for a family function?', 'Traditional', 'Comfortable'),
('Would you start a business with your partner?', 'Yes', 'Keep work separate'),
('What makes a home?', 'Laughter', 'Peace'),
('Street food or restaurant?', 'Street food', 'Restaurant'),
('Old photos?', 'Printed album', 'On the phone'),
('In a new place you first look for…', 'Good food', 'A good view')
ON CONFLICT (question) DO NOTHING;
