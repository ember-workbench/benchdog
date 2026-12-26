-- Benchdog Observe schema 008: a text index on the log body, for the log search. `{db}` is the
-- database name. Each statement is idempotent. The text index needs ClickHouse 26.2 or later.
--
-- The log search finds text in the body in any letter case. The token bloom filter of schema
-- 001 cannot skip a granule for that, so each search read all the rows of its range. A text
-- index can: `lowerUTF8(Body) LIKE '%word%'` reads the tokens of the index that contain the word.
-- With 5 million records, a search for a rare word reads 49,152 rows, not 5 million, and takes
-- 9 ms, not 91 ms.
--
-- The upstream exporter makes a text index on lower(Body). This index is on lowerUTF8(Body),
-- the value that the search reads: lower() does not change the letters that are not ASCII.
--
-- The text index replaces the token bloom filter, because no query of Benchdog uses it.
-- shortcut: the parts on disk get the index only when they merge, and the TTL drops them after
-- 14 days. To index them now, run this one time (it rewrites the index of each part):
--   ALTER TABLE benchdog.otel_logs MATERIALIZE INDEX idx_body_text
ALTER TABLE {db}.otel_logs DROP INDEX IF EXISTS idx_lower_body;
ALTER TABLE {db}.otel_logs
    ADD INDEX IF NOT EXISTS idx_body_text lowerUTF8(Body) TYPE text(tokenizer = 'splitByNonAlpha');
