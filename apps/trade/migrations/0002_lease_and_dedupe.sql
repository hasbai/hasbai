ALTER TABLE ticker_state ADD COLUMN lease_owner TEXT;
ALTER TABLE ticker_state ADD COLUMN lease_until INTEGER NOT NULL DEFAULT 0;
CREATE UNIQUE INDEX IF NOT EXISTS signals_symbol_ts_kind_uidx ON signals (symbol, ts, kind);
