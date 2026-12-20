# ADR 0159 - Separator dashes in the wiki

Owner’s decision, 20 December 2026. This carries [ADR 0050, decision 7](0050-setting-packs-and-the-arkona-character-tool.md#decision-7-names-and-text-the-owners-change-1) into the wiki.

The wiki had no equivalent of the LegendKeeper write rule. In particular, file names had been supplying image titles with em dashes.

Use an ASCII hyphen with a space on each side between words. Replace every em dash and each en dash with whitespace on either side. Keep ranges such as 1990–1995 and 4A 100–4A 130. Leave fenced code alone. A dialogue line stays a paragraph. The Markdown writer escapes its leading hyphen so that reading it back cannot turn it into a list.

Apply the same function to names and aliases, document titles and scopes, descriptions and prose, text facts and notes, points, questions and their context, image titles, captions and visual notes, workstream titles and decisions, map labels and fiction. Change only the written words of mentions. Preserve the owner’s answers and rulings, feedback reports, identifiers, link destinations and file provenance.

Check length limits before adding spaces. If a corrected document title would collide with another title, keep both documents and append the first free number in brackets, starting with (2).

Preview and apply count replacements by location. The applied revision keeps those counts for Review. Workstreams use their existing journal. Art import submits the original title to the revision so that replacements from file names and supplied titles both appear.

The once-only `wiki-dashes` upgrade logs replacement counts by kind. Each affected wiki gets one revision. It edits name facts in place, preserves their dates and keeps the current address. The derived display name costs no second replacement. Revert restores the previous words through the existing journals. It leaves the upgrade marker in place, so restarting honours the owner’s Revert.
