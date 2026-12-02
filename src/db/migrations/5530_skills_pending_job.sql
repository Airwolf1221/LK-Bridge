ALTER TABLE skills_operations ADD COLUMN pending_job TEXT;
CREATE UNIQUE INDEX skills_one_pending_job ON skills_operations(project, page) WHERE pending_job IS NOT NULL;
