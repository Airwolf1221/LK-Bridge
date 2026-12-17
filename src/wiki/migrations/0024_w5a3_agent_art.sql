-- W5a.3 (ADR 0139): agents import art. An import batch records who brought it in, and each of its images where it came
-- from, as the agent was given it.
--
-- `image_batches.author`: null for the owner's own imports and the LegendKeeper import (every batch already held); an
-- agent's revision author (`mcp:<connection>/<profile>`) for a batch an agent imported with wiki_image's `import`.
-- `image_batch_items.source_host`: the host of the https address the image was fetched from (never the address
-- itself); null for an image given as data (base64) or a file the owner uploaded.
-- `image_batch_items.credit`: the artist and source as the agent was given them; null when none was known.
--
-- Columns are only added; every row already held is carried forward unchanged (the new columns null). Nothing needs a
-- re-import.
ALTER TABLE image_batches ADD COLUMN author TEXT;
ALTER TABLE image_batch_items ADD COLUMN source_host TEXT;
ALTER TABLE image_batch_items ADD COLUMN credit TEXT;
