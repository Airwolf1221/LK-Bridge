# ADR 0100 — C1.2: list settings layered over their defaults

**Status** Proposed, 10 December 2026. Builds on [ADR 0073](0073-v3-f8-every-setting-on-the-dashboard.md) (every
setting on the dashboard) and [ADR 0097](0097-i12-deciding-sweeps-legacy-dates-cleanup.md) (the current-canon settings).

## Context

Customising a list setting on the Settings page stored a **full copy** of the list. The owner's
`CLEANUP_PHRASE_PATTERNS` (the defaults plus two System patterns) was such a copy. From then on, every change to the
built-in defaults stopped at the copy: C1.1's five new phrases never reached it, and its retired `pre-rewrite` stayed
in it. Nothing said so, and remembering to check after every upgrade is not feasible.

## Decisions

### Layered lists

1. **What is stored.** A list setting with defaults in code is stored as the owner's changes to them:

   ```json
   { "add": [{ "value": "…", "note": "…" }], "remove": ["…"] }
   ```

   The **effective list** is the defaults less those removed, then the additions, de-duplicated: in default order,
   then in the order added. A note is optional free text, shown on the Settings page. Patterns compare exactly;
   stoplist terms compare without case and are kept lower-cased. The schema's default is the empty layer.

2. **The settings.** A sweep of the registry found three list settings with defaults in code, all now layered:
   `CLEANUP_PHRASE_PATTERNS`, `CLEANUP_HEADING_PATTERNS` and `RETIRED_TERM_STOPLIST` (`src/config/layered-lists.ts`,
   `LAYERED_LISTS`). Left as plain values, deliberately:
   - the bootstrap allow-lists (`LK_ASSET_HOSTS`, `AUTH_MCP_ALLOWED_ORIGINS`, `TRUST_PROXY`,
     `OUTBOUND_EXTRA_PORTS_ALLOWLIST`, `OAUTH_EXTRA_REDIRECT_URIS`) and `LK_PROJECTS`. The dashboard never stores
     them (ADR 0073), and an allow-list must never widen because the code changed: each stays exactly what the env
     file says;
   - `LEGACY_ERA_MAP`, a mapping (era → age), not a list: an entry's meaning is its pair, and a changed default pair
     is a different mapping, not an addition;
   - `LK_TIER_LIMITS`, an object of overrides (each key already falls back to its own default);
   - the per-project `lmrHousekeepingKeys`, which is edited on the Projects page, one value per project, not on the
     Settings page.
3. **Generations of the defaults.** Each layered list records its earlier default lists (`canon-defaults.ts`,
   `CLEANUP_DEFAULTS_GENERATIONS`, `RETIRED_TERM_STOPLIST_GENERATIONS`; the I1.2 lists are those of commit `d82e812`,
   checked by test), and which new default replaces an old one in code (`replaces`; C1.1's two provenance headings
   replace I1.2's bare `\bprovenance\b`). A removal of a former default carries to the defaults that replace it. When
   a default list changes in future, the list as it was is added as a generation first.
4. **Plain lists are still read.** A plain list (a JSON array; for the stoplist also the old comma-separated line) is
   accepted from the environment, an API caller or an old backup, and read as the full list it is. When the Settings
   page or the API saves one, it is converted: an entry also in the defaults is implied, one not in them becomes an
   addition, a default missing from it becomes a removal. The defaults compared with are those of **the generation it
   matches best** (most of its defaults present, less those missing; on a tie, the newer):
   - a default added in code after the list was saved is **not** a removal: the owner never refused it. It is new to
     them (decision 7);
   - an entry that was a default of that generation and has been retired in code since is **not** an addition: it was
     never the owner's choice. It is dropped and named in the audit (`retiredDefaultsDropped`).

   Without this, the owner's copy (saved against I1.2's defaults) would have come out as three additions (the two
   System patterns and `pre-rewrite`) and five removals (C1.1's new phrases). With it, the result is exactly the two
   additions and nothing removed, whether the copy holds I1.2's defaults or C1.1's (both tested literally).

5. **The conversion at the start.** Before the configuration is loaded (`src/server.ts`),
   `convertStoredListSettings` converts every stored plain list the same way and writes one audit row each
   (`settings.list_converted`, actor `system`: matched generation, additions, removals, retired defaults dropped).
   It is idempotent: a layered value is left as it is, and a second start changes and audits nothing. A plain list set
   in the **environment** is not rewritten (the env file is the server's); the Settings page says that defaults added
   later do not reach it, and that saving it here layers it.
6. **Validation as before**, and naming the entry: every pattern must compile (`CLEANUP_PHRASE_PATTERNS: addition 2
(“\b(open”) is not a regular expression: …`), a term holds no comma, a removal must be a built-in default (or a former
   one, decision 3), at most 200 patterns (500 terms) in the effective list. The loader's schema runs the same check, so
   a value that would not load is refused at save.

### What the owner sees

7. **New since you last looked.** Beside each layered setting the bridge keeps the defaults the owner has seen
   (`runtime_settings` key `dash.settingmeta.<KEY>`): this version's at a save, a reset or Acknowledge; the matched
   generation's for a converted list; this version's for a setting with no record yet, at the start (so nothing is
   invented on upgrade). A default not among them (added, or changed: a new value, shown with what it replaced) is
   **new since you last looked**: highlighted on the Settings page with **Acknowledge** (audited
   `settings.acknowledged`). The Settings navigation entry carries a badge while any setting has news
   (`GET /settings/attention`). New defaults apply at once whatever the owner does; Acknowledge only records the look.
8. **The page.** A layered setting has three parts: the built-in defaults, each with Remove / Restore; the owner's
   additions, each with its note, editable and removable, and a form to add one; and _New since you last looked_.
   Save sends only additions and removals (`PUT /settings/config/:key/list`), with confirmation. The effective list is
   shown in full, read-only, for checking. `PUT /settings/config/:key` still takes a plain list as text, converted.
9. **Scalars.** When the owner saves a scalar setting on the dashboard, the default at that moment is recorded. If the
   code's default later differs, the setting shows "the default changed from X to Y since you set this" until
   acknowledged, and counts towards the badge. Nothing else changes: the owner's value still applies. A value stored
   before C1.2 gets this version's default as its record at the start, so no notice is invented. The settings that
   existed before v3 F8 (ADR 0073 decision 4: their own stored keys) are not covered: their defaults are the published
   rate limits and the engine's controls, and have their own pages.

### Consumers

10. **One helper.** The clean-up scan, the write-time lint and the retired-term checks read
    `effectiveList(key, raw)` (`src/config/layered-lists.ts`), wired in `src/runtime.ts`. Their dependencies take
    effective lists (`readonly string[]`), not raw text. A source scan (`test/c12/consumers.test.ts`) fails a build in
    which anything outside the configuration's own modules reads the raw value.

## Consequences

- A default added or changed in code reaches the owner at once and is announced on the Settings page until
  acknowledged. A removal or addition of theirs survives every upgrade.
- Changing a default list now has one extra step: record the list as it was (decision 3).
- `dash.settingmeta.*` rows are the dashboard's own records. They are not settings, and nothing loads them as
  configuration.
- No SQL migration. The conversion is code that runs at the start, recorded in the audit log.
