-- Before the two branches merged, #125 used 5500 for the undated queue.
-- Move only its original ledger entry. Its SQL and stored decisions remain intact.
UPDATE schema_migrations SET version = '5510'
WHERE version = '5500' AND name = 'undated_events'
  AND checksum = 'a4bbfe7ad50bf91d77d99acb04e52a7aa67550bede4afe805eb2eaec8bb30555';
