CREATE TABLE skills_operations (
  project TEXT NOT NULL,
  page TEXT NOT NULL,
  event_id TEXT NOT NULL,
  event_hash TEXT NOT NULL,
  intent TEXT NOT NULL,
  steps TEXT NOT NULL DEFAULT '{}',
  PRIMARY KEY (project, page, event_id, event_hash)
);
CREATE TABLE skills_ap_items (
  project TEXT NOT NULL, page TEXT NOT NULL, property TEXT NOT NULL,
  item TEXT NOT NULL, position INTEGER NOT NULL,
  PRIMARY KEY (project,page,property)
);
