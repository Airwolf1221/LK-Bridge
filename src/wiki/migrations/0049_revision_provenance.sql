-- Verified connection identities (PAT id or OAuth family), never credentials.
-- Earlier revisions remain unattributed. Display authors cannot identify a grant.
ALTER TABLE revisions ADD COLUMN creator_principal TEXT;
ALTER TABLE revisions ADD COLUMN applying_principal TEXT;
ALTER TABLE revisions ADD COLUMN mixed_authorship INTEGER NOT NULL DEFAULT 0;

CREATE TRIGGER immutable_revision_creator BEFORE UPDATE OF creator_principal ON revisions
WHEN NEW.creator_principal IS NOT OLD.creator_principal
BEGIN
  SELECT RAISE(ABORT, 'A revision retains its original creator');
END;
CREATE TRIGGER immutable_revision_application BEFORE UPDATE OF applying_principal ON revisions
WHEN NEW.applying_principal IS NOT OLD.applying_principal
 AND (OLD.state <> 'draft' OR NEW.state NOT IN ('applied','verified'))
BEGIN
  SELECT RAISE(ABORT, 'A revision records its applying connection on application');
END;
CREATE TRIGGER immutable_revision_contributors BEFORE UPDATE OF mixed_authorship ON revisions
WHEN NEW.mixed_authorship <> OLD.mixed_authorship AND (OLD.state <> 'draft' OR OLD.mixed_authorship <> 0)
BEGIN
  SELECT RAISE(ABORT, 'A revision retains its recorded contributions');
END;
