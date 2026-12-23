CREATE TABLE IF NOT EXISTS tickers (
  symbol TEXT PRIMARY KEY,
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL
);

INSERT OR IGNORE INTO tickers (symbol, enabled, created_at) VALUES ('QQQ', 1, 0);

CREATE TABLE IF NOT EXISTS bars_5m (
  symbol TEXT NOT NULL,
  ts INTEGER NOT NULL,
  open REAL NOT NULL,
  high REAL NOT NULL,
  low REAL NOT NULL,
  close REAL NOT NULL,
  volume REAL NOT NULL,
  PRIMARY KEY (symbol, ts)
);

CREATE INDEX IF NOT EXISTS bars_5m_symbol_ts_idx ON bars_5m (symbol, ts DESC);

CREATE TABLE IF NOT EXISTS bars_1d (
  symbol TEXT NOT NULL,
  date TEXT NOT NULL,
  open REAL NOT NULL,
  high REAL NOT NULL,
  low REAL NOT NULL,
  close REAL NOT NULL,
  volume REAL NOT NULL,
  PRIMARY KEY (symbol, date)
);

CREATE TABLE IF NOT EXISTS ticker_state (
  symbol TEXT PRIMARY KEY,
  last_5m_ts INTEGER NOT NULL DEFAULT 0,
  last_15m_ts INTEGER NOT NULL DEFAULT 0,
  last_1h_ts INTEGER NOT NULL DEFAULT 0,
  last_1h_dir INTEGER NOT NULL DEFAULT 0,
  last_daily_fetch_date TEXT,
  last_poll_at INTEGER,
  last_error TEXT,
  cooldowns_json TEXT NOT NULL DEFAULT '{}',
  snapshot_json TEXT,
  metrics_json TEXT
);

CREATE TABLE IF NOT EXISTS signals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  symbol TEXT NOT NULL,
  ts INTEGER NOT NULL,
  kind TEXT NOT NULL,
  direction INTEGER NOT NULL,
  session TEXT NOT NULL,
  price REAL NOT NULL,
  reason TEXT NOT NULL,
  details_json TEXT NOT NULL,
  delivery_status TEXT NOT NULL,
  price_1h REAL,
  ret_1h_pct REAL,
  price_4h REAL,
  ret_4h_pct REAL,
  price_12h REAL,
  ret_12h_pct REAL,
  price_24h REAL,
  ret_24h_pct REAL,
  evaluated_24h INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS signals_ts_idx ON signals (ts DESC, id DESC);
CREATE INDEX IF NOT EXISTS signals_eval_idx ON signals (symbol, evaluated_24h, ts);
