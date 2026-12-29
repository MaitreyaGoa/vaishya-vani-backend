-- migrations/009_engagement_and_community.sql
-- Phone alerts, weekly email, several matrimony profiles per account, photos, chat, report/block,
-- offers, reviews, enquiries, event passes, donors, birthdays and member posts.
-- Safe to run more than once. It does not delete any member data.

-- ---------- Members ----------
ALTER TABLE users ADD COLUMN IF NOT EXISTS birth_md CHAR(5);            -- 'MM-DD', optional, no year
ALTER TABLE users ADD COLUMN IF NOT EXISTS blood_group VARCHAR(5);
ALTER TABLE users ADD COLUMN IF NOT EXISTS is_donor BOOLEAN DEFAULT FALSE; -- shows name, group and phone in the donor list
ALTER TABLE users ADD COLUMN IF NOT EXISTS weekly_push BOOLEAN DEFAULT TRUE;
ALTER TABLE users ADD COLUMN IF NOT EXISTS weekly_email BOOLEAN DEFAULT TRUE;
ALTER TABLE users ADD COLUMN IF NOT EXISTS weekly_email_at TIMESTAMP;
ALTER TABLE users ADD COLUMN IF NOT EXISTS added_by INTEGER REFERENCES users(id) ON DELETE SET NULL;

CREATE TABLE IF NOT EXISTS app_settings (key VARCHAR(50) PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS job_runs (name VARCHAR(40) NOT NULL, period VARCHAR(20) NOT NULL, ran_at TIMESTAMP DEFAULT NOW(), PRIMARY KEY (name, period));
CREATE TABLE IF NOT EXISTS push_subscriptions (
  id SERIAL PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  endpoint TEXT NOT NULL UNIQUE, p256dh TEXT NOT NULL, auth TEXT NOT NULL, created_at TIMESTAMP DEFAULT NOW());
CREATE INDEX IF NOT EXISTS idx_push_user ON push_subscriptions(user_id);

-- ---------- Matrimony ----------
ALTER TABLE matrimony_profiles ADD COLUMN IF NOT EXISTS birth_town VARCHAR(60);  -- nearest town, for the birth chart
ALTER TABLE matrimony_profiles ADD COLUMN IF NOT EXISTS blur_photos BOOLEAN DEFAULT FALSE;
ALTER TABLE matrimony_profiles ADD COLUMN IF NOT EXISTS photo_blur_url TEXT;
ALTER TABLE matrimony_profiles ADD COLUMN IF NOT EXISTS photo_blur_public_id TEXT;
ALTER TABLE matrimony_profiles ADD COLUMN IF NOT EXISTS pref_min_age INTEGER;
ALTER TABLE matrimony_profiles ADD COLUMN IF NOT EXISTS pref_max_age INTEGER;
ALTER TABLE matrimony_profiles ADD COLUMN IF NOT EXISTS pref_education VARCHAR(100);
ALTER TABLE matrimony_profiles ADD COLUMN IF NOT EXISTS pref_place VARCHAR(100);
ALTER TABLE matrimony_profiles ADD COLUMN IF NOT EXISTS engaged_at TIMESTAMP;
CREATE TABLE IF NOT EXISTS matrimony_photos (
  id SERIAL PRIMARY KEY, profile_id INTEGER NOT NULL REFERENCES matrimony_profiles(id) ON DELETE CASCADE,
  url TEXT NOT NULL, public_id TEXT, created_at TIMESTAMP DEFAULT NOW());
CREATE INDEX IF NOT EXISTS idx_matrimony_photos_profile ON matrimony_photos(profile_id);

-- One interest per pair of PROFILES (was: per pair of accounts)
UPDATE interests i SET sender_profile_id = (SELECT id FROM matrimony_profiles WHERE user_id = i.sender_id ORDER BY id LIMIT 1) WHERE sender_profile_id IS NULL;
ALTER TABLE interests DROP CONSTRAINT IF EXISTS interests_sender_id_receiver_id_key;
CREATE UNIQUE INDEX IF NOT EXISTS idx_interests_pair ON interests(sender_profile_id, receiver_profile_id);

-- Skips and shortlists belong to one of my profiles
ALTER TABLE match_choices ADD COLUMN IF NOT EXISTS my_profile_id INTEGER REFERENCES matrimony_profiles(id) ON DELETE CASCADE;
UPDATE match_choices c SET my_profile_id = (SELECT id FROM matrimony_profiles WHERE user_id = c.user_id ORDER BY id LIMIT 1) WHERE my_profile_id IS NULL;
DELETE FROM match_choices WHERE my_profile_id IS NULL; -- choices whose own profile no longer exists
ALTER TABLE match_choices DROP CONSTRAINT IF EXISTS match_choices_pkey;
CREATE UNIQUE INDEX IF NOT EXISTS idx_match_choice ON match_choices(my_profile_id, profile_id);

CREATE TABLE IF NOT EXISTS messages (
  id SERIAL PRIMARY KEY, interest_id INTEGER NOT NULL REFERENCES interests(id) ON DELETE CASCADE,
  sender_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, body VARCHAR(1000) NOT NULL,
  read_at TIMESTAMP, created_at TIMESTAMP DEFAULT NOW());
CREATE INDEX IF NOT EXISTS idx_messages_interest ON messages(interest_id, id);

CREATE TABLE IF NOT EXISTS blocks (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, blocked_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMP DEFAULT NOW(), PRIMARY KEY (user_id, blocked_id));
CREATE TABLE IF NOT EXISTS reports (
  id SERIAL PRIMARY KEY, reporter_id INTEGER REFERENCES users(id) ON DELETE SET NULL, kind VARCHAR(20) NOT NULL, target_id INTEGER NOT NULL,
  about_user_id INTEGER REFERENCES users(id) ON DELETE CASCADE, reason VARCHAR(60) NOT NULL, details VARCHAR(1000),
  status VARCHAR(10) NOT NULL DEFAULT 'open', admin_note VARCHAR(300), created_at TIMESTAMP DEFAULT NOW(), closed_at TIMESTAMP);

-- ---------- Business ----------
ALTER TABLE business_profiles ADD COLUMN IF NOT EXISTS spotlight_until DATE; -- business of the week
CREATE TABLE IF NOT EXISTS business_reviews (
  id SERIAL PRIMARY KEY, business_id INTEGER NOT NULL REFERENCES business_profiles(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, stars INTEGER NOT NULL CHECK (stars BETWEEN 1 AND 5),
  body VARCHAR(600), created_at TIMESTAMP DEFAULT NOW(), UNIQUE (business_id, user_id));
CREATE TABLE IF NOT EXISTS business_enquiries (
  id SERIAL PRIMARY KEY, business_id INTEGER NOT NULL REFERENCES business_profiles(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, message VARCHAR(1000) NOT NULL, is_read BOOLEAN DEFAULT FALSE, created_at TIMESTAMP DEFAULT NOW());
CREATE INDEX IF NOT EXISTS idx_enquiries_business ON business_enquiries(business_id);
CREATE TABLE IF NOT EXISTS business_hits (
  business_id INTEGER NOT NULL REFERENCES business_profiles(id) ON DELETE CASCADE, day DATE NOT NULL, kind VARCHAR(10) NOT NULL,
  n INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (business_id, day, kind));

-- ---------- Community: member posts, event passes, birthdays ----------
ALTER TABLE community_listings ADD COLUMN IF NOT EXISTS submitted_by INTEGER REFERENCES users(id) ON DELETE CASCADE;
ALTER TABLE community_listings ADD COLUMN IF NOT EXISTS approved_by INTEGER REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE community_listings ADD COLUMN IF NOT EXISTS approved_at TIMESTAMP;
ALTER TABLE community_listings ADD COLUMN IF NOT EXISTS rejection_reason TEXT;
ALTER TABLE community_listings ADD COLUMN IF NOT EXISTS business_id INTEGER REFERENCES business_profiles(id) ON DELETE CASCADE;
ALTER TABLE community_listings ADD COLUMN IF NOT EXISTS rsvp_open BOOLEAN DEFAULT FALSE;
ALTER TABLE community_listings ADD COLUMN IF NOT EXISTS is_meet BOOLEAN DEFAULT FALSE; -- bride and groom meet
ALTER TABLE community_listings ADD COLUMN IF NOT EXISTS seats INTEGER;
CREATE TABLE IF NOT EXISTS event_rsvps (
  id SERIAL PRIMARY KEY, listing_id INTEGER NOT NULL REFERENCES community_listings(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, people INTEGER NOT NULL DEFAULT 1, profile_ids INTEGER[] NOT NULL DEFAULT '{}',
  code VARCHAR(16) NOT NULL UNIQUE, checked_in_at TIMESTAMP, created_at TIMESTAMP DEFAULT NOW(), UNIQUE (listing_id, user_id));
CREATE TABLE IF NOT EXISTS birthday_wishes (
  from_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, to_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, year INTEGER NOT NULL,
  PRIMARY KEY (from_id, to_id, year));

-- Festival dates for 2027 (dates can differ by a day between panchangs; edit them in Admin > Publish > Festivals)
INSERT INTO community_listings (type, title, event_date, approval_status)
SELECT 'festival', f.t, f.d::date, 'approved' FROM (VALUES
 ('Makar Sankranti','2027-01-15'),('Maha Shivaratri','2027-03-06'),('Holika Dahan','2027-03-21'),('Holi','2027-03-22'),('Gudi Padwa','2027-04-07'),
 ('Ram Navami','2027-04-15'),('Akshaya Tritiya','2027-05-09'),('Raksha Bandhan','2027-08-17'),('Ganesh Chaturthi (3 Sept in some panchangs)','2027-09-04'),('Dasara','2027-10-09'),('Diwali','2027-10-29')) f(t,d)
WHERE NOT EXISTS (SELECT 1 FROM community_listings WHERE type = 'festival');
