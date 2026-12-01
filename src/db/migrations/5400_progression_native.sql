CREATE TABLE progression_meter_styles (
  project_id TEXT NOT NULL,
  resource_id TEXT NOT NULL,
  property_id TEXT NOT NULL,
  item_id TEXT NOT NULL,
  style TEXT NOT NULL,
  PRIMARY KEY (project_id, resource_id, property_id, item_id)
);
