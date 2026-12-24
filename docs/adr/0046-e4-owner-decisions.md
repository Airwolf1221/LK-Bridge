# ADR 0046: Owner decisions from the second independent review (E4-2026-11)

- Status: **Proposed** (E4 session, 15 November 2026). Where a fix needed one of these decisions, the safe option is
  implemented and marked "implemented"; the owner confirms or changes each.
- Date: 15 November 2026
- Session: v2 E4 (PLAN-v2 phase E, the E4 row)
- The review: [docs/reviews/E4-2026-11.md](../reviews/E4-2026-11.md)
- Amended by: [ADR 0062](0062-dashboard-sessions-and-step-up.md) (proposed, 19 November 2026): decision 3's
  re-authentication of the off-site settings that weaken a protection now covers every change of them (the step-up: the
  authenticator code within 10 minutes, or the password without one).
- Builds on: [ADR 0031](0031-write-page.md) (write_page, `PAGE_NOT_WRITABLE`), [ADR 0035](0035-page-lifecycle.md)
  (decision 10: a Working character's index moves with its Core), [ADR 0036](0036-cr-2026-11-owner-decisions.md)
  (decision 4: re-authentication; decision 5: an approval covers only what it listed), [ADR 0042](0042-snapshots-restore-rehearsal.md)
  (decision 6: `RESTORE_NOT_WRITABLE`; change snapshots), [ADR 0043](0043-google-drive-offsite-copy.md) (the off-site copy)
- Migration: none.

## Context

The second independent review found the problems listed in the review document and fixed them. Most fixes only make the
existing rules hold on every route. A few go one step further than a rule as written, change a documented behaviour, or
leave a choice that belongs to the owner. They are listed here.

## Decision 1: block-by-block page writes (implemented; PLAN-v2 E4 row, backlog 1)

`write_page` on a page LegendKeeper's API cannot take back whole (a paragraph with an inline icon) was refused as
`PAGE_NOT_WRITABLE`; a restore of such a page as `RESTORE_NOT_WRITABLE`. **Implemented:**

- the page is written **block by block** (`insertBlock`, `replaceBlock`, `deleteBlock`), touching only the blocks the
  edit changes, as ONE job holding the document's lock: an in-lock check that the page is exactly as planned (by
  content), each write's If-Match chained from the one before (a delete's from its `ETag`, ADR 0039), journal pre-images,
  and a verify of the whole page; inserts first, then replaces, then deletes, so a stop never loses text; the plan is
  replayed on a copy and must give the result exactly before anything is sent (src/pages/blockwise.ts);
- an edit that would change, remove or re-send the icon paragraph itself **stays refused** (`PAGE_NOT_WRITABLE`, reason
  `unwritable`), and so does an edit that moves blocks or would delete an `unsupported` block;
- **the undo**: a block-by-block job that stops part-way is undone automatically by the system principal, but only when
  the page is exactly as the stopped job left it (an outside edit since is never reverted: the stop is then reported
  with the journal entries). An undo is never undone (src/pages/undo.ts);
- restores use the same route: the icon paragraphs stay as the page holds them now, listed under "couldn't be restored
  exactly" when the snapshot held them otherwise.

**Kept as it was (C1):** removing the icon paragraph on purpose with `dropRegions` writes the page whole without it (a
deliberate deletion the agent names, not an edit of the paragraph). The journal keeps the page as it was, but the icon
cannot be written back by the API. Alternative: refuse dropping a keep region that holds an inline icon. **Owner to
confirm.**

## Decision 2: promoting one Core while other pages are under its index (implemented; E4-02)

ADR 0035 decision 10: promoting a Working character's Core moves its `[INDEX]` with it, and "other pages under the index
keep their state and are listed". Since C2d.1 a Working character's specialist pages are made under that index, so
promoting the Core alone took them into canon still Working (two levels down they were not even listed), and a page
added under the index after the proposal was taken along by the approval (ADR 0036 decision 5). **Implemented, the safe
option:** a single-Core `promote_page` whose index holds any other page, at any depth, is refused
(`SET_HAS_OTHER_PAGES`), naming them and the two routes: promote the set with `subtree: true` (one approval for every
page), or move the other pages out first; and the job checks inside the lock that the index still holds only the Core
(a `subtree` check), so a page added since makes the proposal `conflicted`. Alternative: keep the documented move, list
every page at every depth, and keep the in-lock subtree check. **Owner to decide.**

## Decision 3: re-authentication before a backup protection is switched off (implemented; E4-10)

ADR 0036 decision 4 asks for re-authentication before the canon rules or the lifecycle settings are saved; ADR 0043 asks
for it for the off-site copy's keys, client and folder deletes. A stolen dashboard session could still, with one click
each: switch the monthly verify off, lower its sample, push the "stale copy" warning out to 365 days, shorten how long
removed pieces stay on Drive to a day, change the folder, and disable the nightly full snapshot or the snapshot verify.
**Implemented:** each of those needs the dashboard's re-authentication within the last 5 minutes (`REAUTH_REQUIRED`);
the dashboard asks for the password. A change that strengthens a protection, the times, the bandwidth and the transfer
count, and enabling any job, stay one click. Alternative: leave them one click (audited only). **Owner to confirm.**

## Decision 4: a restore the bridge has no record of is judged as a crossing (implemented; E4-01)

`restoreResource` was not judged by the lifecycle guard at all, so restoring a deleted page could bring a `[BWRK]` page
back into canon (after its set was promoted) or an Authoritative one into the archive, with no approval, and an agent
could get a Working page to the top level and then move it into canon. **Implemented:** a restore is judged as a move
from the area the page belongs in by its own state (prefix, status tag) to the area it lands in (its old parent's, or
the top level when that parent is gone); a move of a page whose own state is Working or Archived to anywhere outside
that area is refused, whatever area it is moved from; and every `deleteResource` now keeps the page itself (name,
parent, tags) as its journal pre-image (one more read per delete), so its restore can be judged. **The consequence:** a
page the bridge has no record of deleting (deleted in the app, or before this release) cannot be restored through the
bridge while lifecycle indexes are confirmed; the owner restores it in the LegendKeeper app. Alternative: allow such a
restore unjudged (the old behaviour). **Owner to confirm.**

## Decision 5: a restored image keeps its stored bytes (implemented; E4-07)

ADR 0041 converts every image that comes in to WebP at quality 90. A restore of a deleted image went through the same
conversion, so a PNG or JPEG came back as a lossy WebP, not the image that was deleted. **Implemented:** a restore
uploads the snapshot store's bytes exactly, checked by SHA-256 (recorded as a passthrough). Alternative: convert as
before. **Owner to confirm.**

## Decision 6: timeline change snapshots (not implemented; backlog 6, proposal)

After every timeline write, the change snapshot reads the whole timeline again: 3 reads plus 1 per 100 events (about 7
on an Arkona age timeline of 430 events; a move between ages twice that). The job's own reads cannot be reused: they are
single-event reads, and a timeline piece is the settings, the lanes and every event. A correct cheaper change snapshot
needs a new piece kind (one event) in the manifest, an addition to the store's format, which is E1b's contract with the
off-site copy, the restores, the audits and the history. **Proposal:** keep the full re-read for the move to Arkona
(measured cost: about 7 reads per chronology write, against 60,000 a day) and add an `event` piece in a later session,
with its restore and audit support. Alternative: coalesce the re-reads of one timeline to at most one per 10 minutes.
**Owner to decide.** Nothing changed.

## Decision 7: footnotes are refused (implemented; E3b's open finding)

`text[^1]` with a `[^1]: note` line became a link to "note" (a one-word note) or stray text (a longer one). LegendKeeper
has no footnotes. **Implemented:** the converter refuses any footnote definition (`UNSUPPORTED_MARKDOWN`, naming each),
saying to write the note in the text or under a "Notes" heading, or to escape the bracket. A bare `[^1]` with no
definition stays text. Why refuse rather than warn: a warning leaves the wrong link or text on the page, and agents act
on refusals reliably (E3's evaluation). **Owner to confirm.**

## Decision 8: evaluation scenarios 4 and 21 (implemented; the owner's run of 15 November 2026)

- **Scenario 4:** the repository holds no copy of Asagiri Miyabi's Character Core's real headings (its Markdown fixtures
  are modelled by hand, and no snapshot or tree dump of the test world is committed), so the prompt now asks for "the
  first section (the first heading below the page's title)". **Owner to confirm**, or give the real heading to name.
- **Scenario 21:** `deduplicated: true` on a repeat run is recorded as an expected, correct outcome (the grading notes),
  rather than generating a new image each run, because an assistant producing valid PNG bytes in chat is unreliable and
  deduplication is a behaviour PLAN-v2 4.10 wants. To exercise the upload again, delete the earlier asset first.

## Decision 9: the Markdown round trip's read-only target (implemented; hotfix of 15 November 2026, during E5)

The E4 checklist (item 16) and PLAN-v2 section 7 step 4 require the round trip over every Arkona page before writes go on,
but the script resolved its project with `resolveSandboxTarget`, which refuses any project not marked as a sandbox, and
Arkona must never be marked: the soak's runtime is built with `LK_READ_ONLY: 'false'` and a temporary database of its
own, so it would not see Arkona's own read-only flag, and while Arkona was marked the sandbox, soak and spike scripts could
write to it. **Implemented:**

- `resolveReadOnlyTarget` (test/sandbox/target.ts) accepts any registered project that has not been removed, sandbox or
  not, and says which (`isSandbox`). The key handling, the database opened read-only, the key's own-project check and
  every refusal are `resolveSandboxTarget`'s, which is unchanged; only a missing `--project` is worded without asking for a
  sandbox. Only `scripts/markdown-roundtrip.ts` uses it (a unit test checks that the spike, the soak and every
  `test/sandbox/*.test.ts` keep `resolveSandboxTarget`).
- The round trip's runtime is read-only by construction (`createReadOnlyRuntime` in test/sandbox/soak.ts), belt and
  braces: `LK_READ_ONLY=true` (applied last, so no extra environment lifts it) and one writer; an operation allow-list in
  the governor (`GovernorOptions.allowedOperations`, through `createLkClient`, the project registry and
  `RuntimeOptions.lkAllowedOperations`): only `listProjects`, `listResources` and `getDocumentBlocks`, the round trip's
  `ROUNDTRIP_OPS`; any other operation is refused with `OPERATION_NOT_ALLOWED` before it is queued, counted or sent; and a
  transport that refuses any method but GET and HEAD. No other read is needed (the runtime's own key check is
  `listProjects`). The soak's own `createSoakRuntime` default is unchanged; the bridge never sets an allow-list.
- The report's header says whether the project is a sandbox and that the run was read-only, with the allow-list ("Project:
  not a sandbox, read-only."). It shares the project's hourly budget with the bridge, at P3.

Alternative: mark Arkona as a sandbox for the run. Rejected (above). **Owner to confirm.**

## Decision 10: a page's documents are compared as a set and stored in tab order (implemented; E5.1, 15 November 2026)

Arkona's first consistency check reported "4 corrected" with eight rows: for the root, a chronology page, a geography
page and a language page, each pair swapped the same documents between name order and tab order. `listResources` lists
a page's documents by name (the spec's `ListedDocument`: id, name, type; "ordered by name"); `getResource` gives them in
tab order, each with a `rank` (`Document.rank`). `documentsOf` kept the response's order, `TreeStore.updateNode` stored
it, and the comparison was order-sensitive, so the structure pass and the properties pass "corrected" each other, every
night, as sidebar rows did before C2a.1. **Implemented:**

- The documents are compared as a set of `{ id, name, type }`: the same set in another order is no change and logs no
  correction. A document added, removed, renamed or retyped is still one correction (logged as stored, in its order).
- One order is stored, LegendKeeper's tab order. The rule used: **sort by `rank` where the response has it** (a
  `getResource` read, every document ranked; equal ranks keep the response's order); a listing has no rank, so **the
  same set keeps the stored order**, and **a changed set keeps the stored order for the documents still there and adds
  the new ones after them** (in the listing's order) until the next `getResource` read sorts them.
- Checked, and unaffected by order alone: `factsVersion` hashes only the sidebar; snapshots read `getResource` every time
  (one source, one order); the audits key documents by id; the chronology's readiness finds documents by name and type.
  Nothing else compares the tree's document lists.

No migration: the stored lists settle on tab order at the next check (a getResource read of every page), with no
correction logged; earlier rows stay in the log.

## Decision 11: Arkona's first snapshot and rehearsal: `assets2`, and old label sizes on map features (implemented; E5.2, 15 November 2026)

Two findings of the owner's first full snapshot and first rehearsal of Arkona. No new ADR and no migration.

**The map image served from `assets2`.** The snapshot came out partial: the map's background image answers `302` from
`assets` to `assets2`, and the guarded transport refused every redirect. `assets2.legendkeeper.com` is now a default
asset host, and an asset download (only) follows up to 3 redirects between asset hosts, each hop checked and governed as
the first, with no credential on any. The detail is in ADR 0041's note of 15 November. A set `LK_ASSET_HOSTS` is kept as
it is, so the owner adds `assets2` to it.

**Old label sizes.** Rehearsing Arkona's snapshot failed: `Invalid params for createFeature: steps[1].body.labelSize:
Invalid option`. The spec says so itself: `Feature.labelSize` is written as `xs` to `3xl`, but "features drawn in the app
may hold `small`, `medium` or `large`", which `FeatureCreateParams` and `FeatureUpdateParams` refuse. Arkona's map
(`bwrldgeo`, document "Arkona Map") has app-drawn features with the old values; the test world's features were all made
through the API, so the sandbox never saw it. **Implemented:**

- One normaliser for a feature body sent to LegendKeeper that was built from a stored or read feature,
  `normaliseFeatureBody` (`src/maps/features.ts`): `small` → `sm`, `medium` → `md`, `large` → `lg`; a value that is
  neither old nor new is left out of the body (its default applies), with a note in the run's detail (a restore's
  `notRestored`, a rehearsal's `cannotRestore`, naming the feature by name and id), rather than failing the whole write.
  Valid values pass unchanged; `iconSize`, which legitimately takes `small` and `medium`, is untouched.
- Used where a stored feature is written back: a restore's create and update bodies, a recreated page's features
  (`src/snapshots/restore.ts`) and the rehearsal's (`rehearsal.ts`). The map tools send only what the caller gave (a
  create's whole feature, an update's changed fields), never a field they read, so nothing there needed it; a caller's
  own `labelSize` keeps the strict enum, and `small` is refused with the hint to use `sm` (and `md`, `lg`).
- Old and new compare as equal: the restore plan's "same" check and `featureState` (the check and verify inside the
  lock), the rehearsal's comparison, and the map tools' `holds` (asking for `sm` on a feature holding `small` is no
  change). A restored `sm` where the snapshot holds `small` is no difference, so the plan does not keep "updating" it.
  The audits do not compare features (checked), so nothing changed there.
- **A refused write is named.** A step planned by bridge code that the engine refuses now names what it writes from its
  journal operation: `… (step 2: page “Arkona” (bwrldgeo), document “Arkona Map” (…), feature “…” (…))`. The rehearsal
  names its feature writes the same way, also when LegendKeeper refuses one.

Tests: `test/snapshots/e5-2.test.ts` (restore, recreate, unknown value, plan, rehearsal; `iconSize`),
`test/maps/update.test.ts` (a caller's `small` refused; a stored `small` holds `sm`), `test/jobs/named-step.test.ts`.

**Superseded in part by decision 14 (E5.4, 15 November 2026).** The mapping of old label sizes was wrong: a written `md`
makes `listFeatures` refuse the whole map. The label size is now never sent. The named refused write stands.

## Decision 12: Arkona's first audit: "resembles" for Reference Types, and race values read by their anchor (implemented; E5.3, 15 November 2026)

Arkona's first audit gave 1,609 findings. Two checks of ADR 0044 decision 17 and 18 were too loose or too strict for a
real repository. No new ADR and no migration; the detail is in ADR 0044's note of 15 November and in
[docs/archive/audits.md](../archive/audits.md).

**`unknown_reference_type` flagged 588 of 589 Facts warnings with strict mode off.** A value counted as resembling a
registry value when it shared any word of three or more letters, so the generic "reference" made every "… Reference"
value resemble "Compact Character Reference" ("Continent Reference", "Culture Reference", "Creature Reference", …), each
with `expected: null`. Arkona uses hundreds of free-form Reference Types by design. **Implemented:** with strict mode off,
a value the registry, the templates, the rules and the owner's list do not know is flagged only when one of these holds:

- (a) it is a registry value in other letters or spacing (`CharacterCore` against `Character Core`);
- (b) the page's name carries a registry page-name pattern (`{name} - Character Core`, `{name} - Character Reference`);
- (c) its **distinctive words** (its words without the generic ones: `reference`, `references`, `the`, `and`, `of`,
  `a`, `an`, the constant `GENERIC_REFERENCE_TYPE_WORDS`) are a non-empty subset of one registry value's.

So "Character Reference" ({character}) resembles "Compact Character Reference"; "Historical Character Reference" on
"Mehrana I al-Khalid - Character Core" resembles by (b), and expects "Character Core" with a `set_facts` fix (the owner
confirmed it is a slip); "Continent Reference", "Character Biography" and "Relationship" resemble nothing. Unchanged:
strict mode flags every unknown value; the expected value and the fix are offered only when unambiguous (rule (c) alone
never gives one: "Character Reference" fits both registry values).

**`race_not_in_taxonomy` on qualified values (11 warnings).** "Therian (Aggeloi)", "High Human (Human subrace)", "Sea Elf
(contemporary classification; …)" and the like matched no entry. The owner's rule for qualified values (decided for
chronology dates the same day) is to read the value by its **anchor**, never rewriting the page. **Implemented:** when
the whole value matches no entry's plural, singular or alias, its anchor does: the text before the first `(`, `;` or `-`,
trimmed (and, when that cut a hyphenated name such as "Half-Elf (Northern)", the text before the first `(` or `;`). A
match by anchor is checked for placement (`race_index_mismatch`) as a full match is. The last word is never guessed:
"Fire Genie" and "Wishmaker Genie" stay findings, and the message and the evidence (`anchor`) name the anchor tried, so
the owner can add it as an alias in Repository Mappings. "Unique draconic Heavenly Beast" stays a finding.

Tests: `test/audits/checks.test.ts` (the two "Arkona, 15 Nov" blocks), `test/audits/world.test.ts` (twenty free-form
"… Reference" values through a full snapshot of the mock world: none flagged, all flagged in strict mode).

## Decision 13: areas that are Authoritative without CANON (implemented; E5.3 addendum, 15 November 2026)

Arkona's first audit reported `lifecycle_inconsistent` ("tag should be CANON") on `[BSRC] Arkona – Fiction Writing
Reference` and `[BSRC] Arkona – Narrative Story Planning & Drafting Workflow`, both under `[INDEX] Design References`
(`b034ef351290dfba28e292b0`). The owner's rule (15 November): anything under the Design References index is excluded
from CANON; the pages stay `[BSRC]` and Authoritative but must not carry the CANON tag. (The third such finding, Taraji
al-Mizan, is a real mistake the owner is fixing.) No migration: the setting lives in the project's lifecycle settings.
**Implemented:**

- **A lifecycle setting, `canonExemptIndexes`**: "Indexes whose pages are Authoritative without CANON", a list of index
  ids, empty by default, edited on the dashboard's lifecycle settings with the same confirmation and re-authentication
  (ADR 0036 decision 4) and audited as `project.set_lifecycle`. Each id must be an index in the tree and not a lifecycle
  index. It applies to every page beneath a listed index at any depth, except pages inside the Working and Archived areas,
  which keep their own rules (`canonExemptionOf`, `src/lifecycle/settings.ts`).
- **The audit** (`checks/lifecycle.ts`): beneath such an index a `[BSRC]` page is consistent with Status Authoritative and
  no CANON; carrying CANON there is a `lifecycle_inconsistent` problem expecting "no CANON (<area> area)", with the area
  in the evidence (`canonExemptArea`).
- **The lifecycle tools**: `promote_page` (one page or a set), `unarchive_page` (one page or a set) and a create with
  `status: "authoritative"` (`create_resource`, `create_bare_resource`, `create_many_resources`, through a chain of new
  items to the existing page they are made beneath, and `create_character`) landing beneath such an index add no CANON;
  they still set the prefix and Status, and the Continuity Type rules are unchanged. `archive_page` from there removes
  only the tags it finds (its record already listed only those) and adds Archived as usual.
- **Moves do not touch tags**; only the lifecycle tools and creates do. Checked: no guard assumes `[BSRC]` means CANON.
  `LIFECYCLE_INCONSISTENT` (`stateOf`) compares only the prefix with the Status; the status-tag guard (ADR 0036 decision 7) judges status tags being added or removed and moves into or out of the Working and Archived areas, never a missing
  CANON, so it needed no change: an exempt page is not refused, and adding CANON by hand is still refused as before.
- Not changed: snapshot restores never write a status tag (a recreated page's are listed as not restored), so an
  exempt page comes back consistent.

Tests: `test/lifecycle/canon-exempt.test.ts`, `test/audits/checks.test.ts` (the Design References block),
`test/secrets/canon-lifecycle-reauth.test.ts`, `test/ui/lifecycle.test.tsx`.

## Decision 14: LegendKeeper's label sizes cannot be round-tripped: never send `labelSize` (implemented; E5.4, 15 November 2026)

**The finding** (the owner's second rehearsal of Arkona). With decision 11's mapping, the rehearsal wrote all 1,066 writes
without an error, and then failed at the comparison. The bridge's error log has `listFeatures 400 VALIDATION_ERROR
"Validation error"`, `issues: [{"path":"labelSize","message":"Invalid enum value. Expected 'small' | 'medium' | 'large',
received 'md'"}]`. LegendKeeper's API contradicts itself:

- `createFeature` and `updateFeature` take only `xs` to `3xl`, and refuse `small`, `medium` and `large` (the first
  rehearsal's failure);
- `listFeatures` validates what it RETURNS against `small | medium | large` only. Once any feature of a map holds a
  new-style value, LegendKeeper refuses to list any of that map's features.

So writing any label size through the API makes the map unreadable through the API. Every feature write in the test
world's sandbox and D2 tests left `labelSize` out, so this never showed. Arkona itself was never written to. The bug report
for LegendKeeper is [docs/reviews/lk-bug-labelsize.md](../reviews/lk-bug-labelsize.md).

**Decided and implemented:**

- **One switch,** `LABEL_SIZE_WRITABLE = false` in `src/maps/features.ts`, to be set to true when LegendKeeper fixes
  `listFeatures` (the sandbox assumption LS1 reports it as NOTED then).
- **Never sent.** `normaliseFeatureBody` now leaves `labelSize` out of every feature body built from a stored or read
  feature: a restore's creates and updates, a recreated page's features and the rehearsal's. Such a feature takes
  LegendKeeper's default. The restore plan (`notRestored`) and the rehearsal (`cannotRestore`) list it once per map, with a
  count: "label size not restorable: LegendKeeper's API can't write the app's values (small/medium/large) and can't read
  its own (xs–3xl)". That is neither a failure nor a difference. `iconSize` is untouched.
- **The backstop:** the engine refuses any `createFeature` or `updateFeature` that carries a `labelSize`, whoever built it
  (`lk_api_write` included), before anything is sent.
- **The map tools** refuse a caller's `labelSize`, whatever the value, with `LABEL_SIZE_UNSUPPORTED`. The message says why,
  and that the size can be set in the app. Nothing is read or written.
- **Comparisons ignore it:** the restore plan's same-check and `featureState` (the checks and verify inside the lock), the
  rehearsal's comparison, and the map tools' `holds` and compare-and-swap hash (`featureHash`). Decision 11's equivalence
  (`small` = `sm`) is removed: with nothing written, it is needed nowhere.
- **A map whose features cannot be listed.** The 400 (`listFeatures`, issue path `labelSize`, an invalid enum value) is
  recognised by `isLabelSizeListError`:
  - In a snapshot, that map document is the missing piece, with the reason "its features: LegendKeeper can't list this
    map's features: a feature holds a label size its API refuses to return (set its label size in the app)". The page and
    the snapshot carry on, and the snapshot is partial. The document stays the missing piece (not "features" beside a
    stored document) so that the index records the gap, and a restore from that snapshot refuses the map rather than read
    it as having no features.
  - In a rehearsal's comparison it is a difference for that map. **A rehearsal never fails as a whole on one read:** any
    read error in the comparison is a difference naming the page and the piece, and the run finishes and deletes its root
    as usual.
  - In the map tools, `read_document` and `update_document` it is `MAP_FEATURES_UNREADABLE`, with the same advice. A
    restore planned against such a map is refused with the same code.
- **Faster sampled rehearsals.** A sample copies at most 25 events of each timeline (with every lane they use, and no
  other) and at most 40 features of each map (a kept feature brings its folders; a region and a path are kept first if
  there are any). The plan's `cuts` say what was left out. Full mode is unchanged. The owner's sampled run took over two
  hours against an estimate of about 20 minutes, because every chronology event (about 730 writes) and every map feature
  went in at P3.
- **A realistic estimate.** The time shown is the governor's P3 estimate, and at least the writes one after another at
  P3's write rate (the spacing, or the P3 share of a write tier once the work needs more than one window's share) plus the
  reads at P3's share of the request tiers. The rehearsal's jobs run one at a time. The plan shows the rates it assumed.
- **The newest complete full snapshot by default.** The dashboard preselects it, and a partial one is marked "(partial)".
  The owner's second run used an older partial snapshot by mistake.

Tests: `test/snapshots/e5-4.test.ts`, `test/maps/update.test.ts`, `test/tools/assumptions-dryrun.test.ts` (LS1),
`test/ui/snapshots.test.tsx`. The mock LegendKeeper reproduces the bug (`test/maps/label-size-bug.ts`), in the maps and
snapshot worlds and in the assumptions dry run.

## Consequences

- No migration. Two documented behaviours change: `write_page` and restores on icon pages (decision 1), and promoting a
  single Core with pages under its index (decision 2). Both are in the bridge guide, tools.md and the CHANGELOG.
- Every delete reads the page once more (decision 4). Every block-by-block write costs its in-lock read, one read per
  replace or delete, and its verify read.
- The owner's sandbox commands gain the concurrency probe and the maps M6e probe (the review, section 6).
- Decision 12: an Arkona audit should drop from 589 Facts warnings to about 2 and from 11 Taxonomy warnings to about 3;
  no request is needed to see it (the audit reads the newest snapshot).
- Decision 14: no label size can be set or restored through the bridge until LegendKeeper fixes `listFeatures`. A map
  that already holds a new-style size (only one written outside the bridge) is unreadable through the API until its label
  size is set again in the app.
- Decision 13: until the owner lists `[INDEX] Design References`, its two pages stay `lifecycle_inconsistent`; listing it
  is a dashboard change (with re-authentication), not a deploy.
