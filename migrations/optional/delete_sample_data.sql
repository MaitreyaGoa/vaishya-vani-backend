-- OPTIONAL. Run once in Neon before launch to remove the "[SAMPLE]" demo entries.
-- This permanently deletes them. Real entries are not touched.
DELETE FROM community_listings WHERE title LIKE '[SAMPLE]%';
DELETE FROM users WHERE full_name LIKE '[SAMPLE]%'; -- also removes their demo business + matrimony profiles
