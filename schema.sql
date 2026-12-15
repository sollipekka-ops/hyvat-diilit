CREATE TABLE IF NOT EXISTS stores (
  id TEXT PRIMARY KEY,
  chain TEXT NOT NULL,
  name TEXT NOT NULL,
  city TEXT NOT NULL,
  lat REAL NOT NULL,
  lon REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_stores_location ON stores(lat, lon);
CREATE INDEX IF NOT EXISTS idx_stores_city ON stores(city);

CREATE TABLE IF NOT EXISTS deals (
  id TEXT PRIMARY KEY,
  chain TEXT NOT NULL,
  title TEXT NOT NULL,
  category TEXT NOT NULL,
  price REAL NOT NULL,
  regular_price REAL,
  discount_pct INTEGER DEFAULT 0,
  unit_price TEXT,
  condition_text TEXT,
  limit_text TEXT,
  valid_from TEXT NOT NULL,
  valid_until TEXT NOT NULL,
  score INTEGER DEFAULT 0,
  is_star_deal INTEGER DEFAULT 0,
  star_reason TEXT,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_deals_validity ON deals(valid_from, valid_until);
CREATE INDEX IF NOT EXISTS idx_deals_star ON deals(is_star_deal, score DESC);

CREATE TABLE IF NOT EXISTS sync_meta (
  chain TEXT PRIMARY KEY,
  last_success_at TEXT NOT NULL,
  deal_count INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS deal_reports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  deal_id TEXT NOT NULL,
  reason TEXT NOT NULL,
  created_at TEXT NOT NULL
);
