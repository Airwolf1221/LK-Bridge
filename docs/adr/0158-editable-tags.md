# ADR 0158 — Editable entity tags (FB-103)

Accepted by the owner on 20 December 2026.

> Add `add_tag` and `remove_tag` revision operations, revertible and shown on Review ("tags Valdrath 'Continent'").

Tags group entities loosely where types and facts do not cover the grouping. Never substitute a
tag for a typed fact. The example is Valdrath’s Continent tag (`fi_cew98vxhmfaam8aw`).

Use the existing tags table from migration 0003. Trim whitespace and match case-insensitively
within the wiki, keeping an existing spelling. Count distinct live entities. A repeated addition
leaves the membership alone. Record each change and its inverse against the exact membership.
Review names the entity and tag. Revert restores the previous spelling.

The owner adds and removes tags in the entity sidebar. Agents can inspect the vocabulary with
`wiki_search` using `tags: true` or list members with `tag`. Use `wiki_edit` with `entity` and
`tags` containing `add` or `remove` lists, or the two operations with `entity` and `tag` in a draft.
Preview and application report `newTags` so the writer can check a new spelling.

No migration or start-up pass is needed.
