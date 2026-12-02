-- Local fixture only. Inspect the real Preview schema before configuring the API.
CREATE TABLE b2b_attributions (
  id INTEGER PRIMARY KEY,
  reference_code TEXT NOT NULL UNIQUE,
  gclid TEXT NOT NULL,
  landing_page TEXT NOT NULL,
  cta_source TEXT NOT NULL,
  utm_source TEXT,
  utm_medium TEXT,
  utm_campaign TEXT,
  utm_term TEXT,
  utm_content TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX b2b_attributions_gclid ON b2b_attributions (gclid);
CREATE INDEX b2b_attributions_created_at ON b2b_attributions (created_at);
