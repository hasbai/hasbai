DROP INDEX IF EXISTS bars_5m_symbol_ts_idx;
CREATE INDEX IF NOT EXISTS signals_pending_idx
  ON signals (symbol, id)
  WHERE delivery_status = 'pending' OR delivery_status LIKE 'retry:%';
