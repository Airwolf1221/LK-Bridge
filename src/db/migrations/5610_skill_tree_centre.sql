-- T1.1 (ADR 0091): a node or root can be anchored to the centre of its group (`group_id` set, no orbit or slot), so it
-- belongs to the group and is its handle. Layout only: it never enters the definition or its digest. Drafts saved before
-- this have 0 (not anchored), so none needs migrating.
ALTER TABLE skill_tree_layout ADD COLUMN centre INTEGER NOT NULL DEFAULT 0;
