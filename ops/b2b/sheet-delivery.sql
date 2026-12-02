-- Apply only to the approved private ledger, never to the attribution database.
CREATE TABLE b2b_sheet_delivery (
  slot INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id TEXT NOT NULL UNIQUE REFERENCES b2b_export_ledger(order_id),
  destination_hash TEXT NOT NULL,
  payload_hash TEXT NOT NULL,
  publication TEXT NOT NULL DEFAULT 'prepared'
    CHECK (publication IN ('prepared','publishing','published','publication_uncertain',
      'withdrawing','withdrawn','withdrawal_uncertain')),
  ads TEXT NOT NULL DEFAULT 'not_observed'
    CHECK (ads IN ('not_observed','imported','accepted','rejected','uncertain'))
);
CREATE TABLE b2b_sheet_delivery_audit (
  id INTEGER PRIMARY KEY,
  order_id TEXT NOT NULL,
  publication TEXT NOT NULL,
  ads TEXT NOT NULL,
  recorded_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TRIGGER b2b_sheet_delivery_insert AFTER INSERT ON b2b_sheet_delivery
BEGIN
  INSERT INTO b2b_sheet_delivery_audit (order_id, publication, ads)
  VALUES (NEW.order_id, NEW.publication, NEW.ads);
END;
CREATE TRIGGER b2b_sheet_delivery_update AFTER UPDATE OF publication, ads ON b2b_sheet_delivery
BEGIN
  INSERT INTO b2b_sheet_delivery_audit (order_id, publication, ads)
  VALUES (NEW.order_id, NEW.publication, NEW.ads);
END;
