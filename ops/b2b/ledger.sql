-- Fixture/proposal for a separate private operational database. Apply only after approval.
CREATE TABLE b2b_export_ledger (
  order_id TEXT PRIMARY KEY NOT NULL,
  action_id TEXT NOT NULL,
  customer_id TEXT NOT NULL,
  lead_id TEXT NOT NULL,
  reference_code TEXT NOT NULL,
  conversion_time TEXT NOT NULL,
  click_fingerprint TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('prepared','submitted','accepted','rejected','uncertain')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (action_id, lead_id),
  UNIQUE (action_id, reference_code),
  UNIQUE (action_id, click_fingerprint)
);
CREATE TABLE b2b_export_audit (
  id INTEGER PRIMARY KEY,
  order_id TEXT NOT NULL,
  state TEXT NOT NULL,
  recorded_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TRIGGER b2b_export_audit_insert AFTER INSERT ON b2b_export_ledger
BEGIN
  INSERT INTO b2b_export_audit (order_id, state) VALUES (NEW.order_id, NEW.state);
END;
CREATE TRIGGER b2b_export_audit_update AFTER UPDATE OF state ON b2b_export_ledger
BEGIN
  INSERT INTO b2b_export_audit (order_id, state) VALUES (NEW.order_id, NEW.state);
END;
