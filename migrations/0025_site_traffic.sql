-- Aggregate dimensions separately. No account, path, IP or browser ID.
CREATE TABLE site_traffic (
  minute INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('source','country','previous','history_source','history_country')),
  bucket TEXT NOT NULL,
  views INTEGER NOT NULL CHECK (views > 0),
  PRIMARY KEY (minute,kind,bucket)
) WITHOUT ROWID;
CREATE INDEX site_traffic_by_kind ON site_traffic(kind,minute);
