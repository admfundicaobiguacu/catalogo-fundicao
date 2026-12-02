-- Apply to the operational D1 after ledger.sql and sheet-delivery.sql.
CREATE TABLE b2b_executor_lock (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  owner TEXT,
  started_at TEXT,
  cursor TEXT
);
INSERT INTO b2b_executor_lock(singleton) VALUES (1);
