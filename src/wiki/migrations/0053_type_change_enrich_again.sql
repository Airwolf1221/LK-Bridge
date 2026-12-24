-- FB-145 (ADR 0160, amendment of 24 December 2026): whether a type change asks for every page of the type to be
-- enriched again, kept with the change so that a rebuilt due index gives the same answer.
-- NULL: a change made before FB-145. It keeps the meaning it had: any change to the checklist, fields, lifecycle stages
-- or lives (reverse labels aside) makes the type's pages due.
-- 0: a change made since. Only the checklist's own words make pages due.
-- 1: whoever made the change asked for every page of the type to be enriched again (wiki_type enrichAgain, or the
--    Types page's tick box).
ALTER TABLE type_changes ADD COLUMN enrich_again INTEGER;
