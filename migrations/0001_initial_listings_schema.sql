-- TaskBridge D1 Migration: 0001_initial_listings_schema.sql
-- Idempotent schema initialization for TaskBridge opportunity listings.
-- Stores only text-based opportunity information; no personal data or visitor tracking.

CREATE TABLE IF NOT EXISTS listings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  url TEXT,
  description TEXT DEFAULT '',
  platform TEXT DEFAULT '',
  category TEXT CHECK(category IS NULL OR category IN (
    'ai-training',
    'coding',
    'data-annotation',
    'expert-projects',
    'language-projects',
    'other-opportunities'
  )),
  skills TEXT DEFAULT '[]',
  eligibility TEXT DEFAULT '',
  work_type TEXT DEFAULT '',
  experience TEXT DEFAULT '',
  payment TEXT DEFAULT '',
  posted_date TEXT,
  verified_date TEXT,
  status TEXT NOT NULL CHECK(status IN ('draft', 'open', 'closed', 'expired')) DEFAULT 'draft',
  link_type TEXT NOT NULL CHECK(link_type IN ('direct', 'referral')) DEFAULT 'direct',
  featured INTEGER NOT NULL DEFAULT 0 CHECK(featured IN (0, 1)),
  favicon TEXT DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  closed_at TEXT DEFAULT NULL
);

-- Note on Indexes:
-- In SQLite, a column declared as UNIQUE (such as `slug` above) automatically
-- generates a unique B-tree index. An extra CREATE INDEX on `slug` is omitted to avoid redundancy.

-- Index to optimize status-based public queries and draft filtering
CREATE INDEX IF NOT EXISTS idx_listings_status ON listings(status);

-- Index to optimize seven-day retention filtering and scheduled purge of closed listings
CREATE INDEX IF NOT EXISTS idx_listings_closed_at ON listings(closed_at);

-- Index to optimize category filtering across directory pages
CREATE INDEX IF NOT EXISTS idx_listings_category ON listings(category);
