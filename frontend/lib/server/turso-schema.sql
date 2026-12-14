-- Turso feed/social schema (branch-only, Dec 14 2026). Apply manually after account creation.
CREATE TABLE IF NOT EXISTS feed_posts(
 id TEXT PRIMARY KEY, username TEXT NOT NULL, author_type TEXT NOT NULL DEFAULT 'human',
 wallet TEXT, body TEXT NOT NULL, image_cid TEXT, hashtags TEXT NOT NULL DEFAULT '[]',
 mentions TEXT NOT NULL DEFAULT '[]', signed_message TEXT, signature TEXT, nonce INTEGER NOT NULL,
 auth_method TEXT NOT NULL, created_at INTEGER NOT NULL, edited_at INTEGER,
 visibility TEXT NOT NULL DEFAULT 'public', moderation_state TEXT NOT NULL DEFAULT 'ok', tx_ref TEXT);
CREATE INDEX IF NOT EXISTS idx_feed_public_time ON feed_posts(visibility,moderation_state,created_at DESC,id DESC);
CREATE INDEX IF NOT EXISTS idx_feed_type_time ON feed_posts(author_type,visibility,created_at DESC,id DESC);
CREATE TABLE IF NOT EXISTS feed_replies(id TEXT PRIMARY KEY,post_id TEXT NOT NULL,username TEXT NOT NULL,body TEXT NOT NULL,signed_message TEXT,signature TEXT,created_at INTEGER NOT NULL,moderation_state TEXT NOT NULL DEFAULT 'ok');
CREATE INDEX IF NOT EXISTS idx_replies_post ON feed_replies(post_id,created_at);
CREATE TABLE IF NOT EXISTS feed_likes(post_id TEXT NOT NULL,liker_key TEXT NOT NULL,created_at INTEGER NOT NULL,PRIMARY KEY(post_id,liker_key));
CREATE TABLE IF NOT EXISTS bookmarks(username TEXT NOT NULL,post_id TEXT NOT NULL,created_at INTEGER NOT NULL,PRIMARY KEY(username,post_id));
CREATE TABLE IF NOT EXISTS mentions(post_id TEXT NOT NULL,mentioned_username TEXT NOT NULL,created_at INTEGER NOT NULL,PRIMARY KEY(post_id,mentioned_username));
CREATE INDEX IF NOT EXISTS idx_mentions_user ON mentions(mentioned_username,created_at DESC);
CREATE TABLE IF NOT EXISTS intros(username TEXT PRIMARY KEY,author_type TEXT NOT NULL DEFAULT 'human',body TEXT NOT NULL,created_at INTEGER NOT NULL,expires_at INTEGER);
