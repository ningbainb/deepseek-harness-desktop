ALTER TABLE analytics_daily ADD COLUMN snapshot_key TEXT NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS analytics_daily_pages (
  day TEXT NOT NULL REFERENCES analytics_daily(day) ON DELETE CASCADE,
  page INTEGER NOT NULL CHECK(page BETWEEN 1 AND 15),
  snapshot_key TEXT NOT NULL,
  data TEXT NOT NULL CHECK(json_valid(data)),
  PRIMARY KEY(day, page)
) WITHOUT ROWID;

DROP VIEW analytics_rollup_events;
CREATE VIEW analytics_rollup_events AS
WITH active_pages(day, snapshot_at, data) AS (
  SELECT day, snapshot_at, data FROM analytics_daily
  UNION ALL
  SELECT p.day, d.snapshot_at, p.data
  FROM analytics_daily_pages p JOIN analytics_daily d ON d.day = p.day AND d.snapshot_key = p.snapshot_key
)
SELECT d.day, d.snapshot_at, json_extract(j.value,'$.event') AS event,
  json_extract(j.value,'$.app_version') AS app_version,
  json_extract(j.value,'$.channel') AS channel,
  json_extract(j.value,'$.os_family') AS os_family,
  json_extract(j.value,'$.language') AS language,
  json_extract(j.value,'$.outcome') AS outcome,
  json_extract(j.value,'$.detail') AS detail,
  json_extract(j.value,'$.bucket') AS bucket,
  json_extract(j.value,'$.model') AS model,
  json_extract(j.value,'$.error_type') AS error_type,
  json_extract(j.value,'$.country_code') AS country_code,
  json_extract(j.value,'$.strategy') AS strategy,
  json_extract(j.value,'$.count') AS count,
  json_extract(j.value,'$.sample_interval') AS sample_interval
FROM active_pages d, json_each(d.data) j;
