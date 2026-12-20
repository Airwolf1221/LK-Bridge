-- The ordered uids live in the whole state. Index membership for reverse lookups.
CREATE TABLE map_places (
  map_id INTEGER NOT NULL REFERENCES maps (entity_id),
  place_id INTEGER NOT NULL REFERENCES entities (id),
  PRIMARY KEY (map_id, place_id)
);
CREATE INDEX map_places_by_place ON map_places (place_id, map_id);
INSERT INTO map_places SELECT entity_id, place_id FROM maps WHERE place_id IS NOT NULL;
DROP INDEX maps_place;
ALTER TABLE maps DROP COLUMN place_id;

-- Revert compares the current state with the recorded after-image, then restores
-- the before-image. Convert both, including deleted maps, preserving SQL NULL.
UPDATE maps SET state = json_remove(json_set(state, '$.places',
  CASE WHEN json_extract(state, '$.place') IS NULL THEN json_array()
       ELSE json_array(json_extract(state, '$.place')) END), '$.place');

UPDATE map_changes SET
  before = json_remove(json_set(before, '$.places',
    CASE WHEN json_extract(before, '$.place') IS NULL THEN json_array()
         ELSE json_array(json_extract(before, '$.place')) END), '$.place'),
  after = json_remove(json_set(after, '$.places',
    CASE WHEN json_extract(after, '$.place') IS NULL THEN json_array()
         ELSE json_array(json_extract(after, '$.place')) END), '$.place')
WHERE kind = 'map';
