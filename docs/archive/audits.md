# Audits

> **Archived.** This page describes a feature withdrawn in W7a ([ADR 0145](../adr/0145-w7a-retiring-the-legendkeeper-era-code.md)); it is kept as history. What the bridge is now: [now.md](../now.md).

Audits report what is inconsistent in a project's repository. They **never change anything**: they read the newest
complete full snapshot and the change snapshots after it, never LegendKeeper, so a run costs no API requests. The design
is [ADR 0044](../adr/0044-audits.md); the owner's later decisions are in [ADR 0046](../adr/0046-e4-owner-decisions.md)
decision 12. The findings are on the dashboard's **Audits** page and, read-only, through the `audit_findings` tool.

This page documents how three checks decide what to flag, because their rules are the owner's settings.

**Fixes (v3 F12, [ADR 0081](../adr/0081-v3-f12-direct-writes-review-safety-net.md)).** The dashboard's fix button, named
**Propose a fix** before F12, is **Apply fix…**: a dialog (**Apply this fix?**, **Apply fix**) says what the fix does,
and once confirmed it runs at once as ONE job, every guard judging it (no proposal to approve next). Below, "the fix"
is that job. The automation still makes ONE proposal per finding for a code at Propose, and an agent's handed-over fix
follows its connection's scope.

## The audit and the event loop (R4 B12)

A run never holds the bridge's event loop for long: it gives the loop a turn between its phases and, inside its long
checks (rules, taxonomy, reference types, governance, the consistency check and its facts index, the findings' rows),
every 20 ms, so a request made during an audit waits a slice at most (ADR 0076 amendment 2). The findings' commit stays
one transaction (all or nothing); at Arkona's scale it is the longest stretch left, about 0.15 s.

## Sibling order: what "in its place" means (`out_of_order`; R4 B27)

A page's place is where LegendKeeper shows it: its siblings by **rank**, compared code unit by code unit (digits, then
capitals, then lower case: `PT2` before `PTW`, `PTW` before `PTa`), equal ranks by id, a page without a rank last. The
audit judges that order (from the snapshot), and the ordering fix reads the same order live: a listing of a parent's
children comes in **id** order, so the fix sorts it by rank before it works out where the page is and where it goes.
Before R4 B27 it did not: under "[NAV] Mehranan Empire Institutions", "[BSRC] Governance Cultivation - Education" (rank
PT2) shows before "General Imperial Cultivation - Education" (rank PTW), and the audit said so, but **Apply fix…**
answered "The page is already in its [NAV]-first place" because the listing has gicult31 before govcul31, and a move
it did make could be read back as "written but not as planned" (the neighbours it expected were the listing's). One comparator
does this everywhere (`src/tree/rank.ts`; ADR 0044 amendment 1), and ranks are never compared by locale.

## Reference Types (`unknown_reference_type`, category Facts)

A Reference Type is **known** when it is a registry value (a character type's Core and Compact values, such as
"Character Core" and "Compact Character Reference"), a template's name stands for it ("[BSRC] AI Character Art
Template" is "Character Art"), an audit rule names it, or the owner lists it in the audit settings ("Reference Types
that are fine"). Case does not matter.

The setting **"Flag every Reference Type the registry and the templates do not know"** (`strictReferenceTypes`) decides
what happens to the rest:

- **On:** every unknown value is a finding.
- **Off (the default):** only an unknown value that **resembles** a registry value is a finding. Repositories such as
  Arkona use hundreds of free-form Reference Types ("Continent Reference", "Culture Reference") by design, and those are
  left alone.

A value resembles a registry value when **one** of these holds:

| Rule | Meaning                                                                                 | Example                                                                                          |
| ---- | --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| (a)  | It is a registry value in other letters, spacing or punctuation.                        | "CharacterCore" against "Character Core"                                                         |
| (b)  | The page's name carries a registry page-name pattern.                                   | "Historical Character Reference" on "Mehrana I al-Khalid - Character Core"                       |
| (c)  | Its distinctive words are a non-empty subset of one registry value's distinctive words. | "Character Reference" ({character}) against "Compact Character Reference" ({compact, character}) |

**Distinctive words** are a value's words without the generic ones. The generic words are a fixed list
(`GENERIC_REFERENCE_TYPE_WORDS` in `src/audits/checks/taxonomy.ts`):

> reference, references, the, and, of, a, an

So "Continent Reference" ({continent}), "Character Biography" ({character, biography}) and "Relationship" resemble
nothing, and a value made only of generic words ("Reference") resembles nothing either.

### The expected value and "Apply fix"

A finding names the right value, and offers a `set_facts` fix, **only when it is unambiguous**:

- the value is a registry value in other letters (rule (a)); or
- the page's name carries exactly one role's page-name pattern ("… - Character Core" expects "Character Core";
  "… - Character Reference" expects "Compact Character Reference").

Rule (c) on its own never gives one: "Character Reference" fits both "Character Core" and "Compact Character Reference".
Otherwise the evidence says `expected: null`, "no single right value can be told from the page".

## Race / Species (`race_not_in_taxonomy`, category Taxonomy)

A character page's Race / Species value is looked up among the taxonomy entries' plurals, singulars and aliases (case
ignored). Values the registry treats as unknown ("Unestablished" and the like) are skipped.

When the **whole** value matches no entry, its **anchor** is tried: the text before the first `(`, `;` or `-`, trimmed.
When that cut a hyphenated name ("Half-Elf (Northern)" gives "Half"), the text before the first `(` or `;` is tried as
well ("Half-Elf"). The page is never rewritten: this is how the audit reads the value, as the owner decided for qualified
chronology dates.

| Value                                                                  | Anchor                         | Result                               |
| ---------------------------------------------------------------------- | ------------------------------ | ------------------------------------ |
| Therian (Aggeloi)                                                      | Therian                        | matches Therians                     |
| High Human (Human subrace)                                             | High Human                     | matches High Humans                  |
| Sea Elf (contemporary classification; predates Sea Elves as a species) | Sea Elf                        | matches Sea Elves                    |
| Fire Genie (Elemental Genie; Genie race)                               | Fire Genie                     | a finding: no entry has "Fire Genie" |
| Unique draconic Heavenly Beast (Celestial Jade Dragon); …              | Unique draconic Heavenly Beast | a finding                            |

The audit never guesses from a word inside the anchor ("Fire Genie" is not taken to mean "Genies"). A finding names the
anchor it tried (in the message and as `evidence.anchor`); to accept the value, add the anchor as an alias of the right
entry in **Repository Mappings**, and the next audit matches it.

A match by anchor is checked for placement exactly as a full match is: a page whose race belongs to another index than
the one it sits under is `race_index_mismatch` (a subrace under its parent race's index is fine).

## A character with an index and several owners has a Core (`character_core_missing`, category Taxonomy; v3 F7.1)

A character index whose identity page is a Compact Character Reference beside one or more other owner pages (a `[BSRC]`
or `[BWRK]` page directly under the index: the counting the package and split planners share, `src/packs/engine/core.ts`).
"Apply fix" plans the upgrade with the character tool's own planner (`arkona_create_character` with `target` and
`upgradeToCore`): ONE job per character, its page read live first (`FIX_STALE` when it has been renamed since):
renamed “<Name> - Character Core”, Reference Type Character Core, the Core template recorded, its compact wording
replaced, the images its Art page also holds removed from it (those the Art page lacks moved there first); its id,
identity facts, links and prose kept. An Authoritative page's rename is canon: the owner's confirmed fix makes it
directly (F12), and as a proposal it is a canonical one. In the
automation the code defaults to **Propose** (each finding its own proposal); the owner may switch it to Apply, which
submits the same job with every guard judging it (ADR 0072).

## Identity copies out of step (`owner_identity_copy_drift`, category Taxonomy; v3 F7d)

A page of a character's set (every page under its index other than the identity page, its Core or Compact Reference;
a relationship page left out) whose copyable identity fields are empty or differ from the identity page's: Subject,
Canonical Display Name, Family / Surname, Personal / Given Name, Naming Culture and Aliases, only those the page's own
sidebar has (its template's rows), each reported with both values. Never Temporal Scope, Race / Species or Life State
(not copies). The motivating case: Iuno - Character Art, made by the bridge before F7d with every copy empty. "Apply
fix" is ONE governed `set_facts` per page copying the identity page's values, both pages read live first (`FIX_STALE`
when either changed since the audit). In the automation the code defaults to **Propose**; the owner may switch it to
Apply, which submits the same job with every guard judging it (ADR 0077). A page that differs on purpose (a second
incarnation that carries its own name, say) gets **Keeps its own identity…** on the Audits page, beside "Apply fix":
with a reason, it silences the finding until either page's identity rows change (R4 B8; migration `5100`, the ruling
keeps a hash of both pages' rows; audited `audits.keep_identity`).

## A Character Core still called compact (`core_compact_wording`, category Taxonomy; v3 F7.1)

A Character Core whose text still says it is a compact reference (a Core upgraded before F7.1, or by hand), by exactly
the upgrade's own deterministic rules (`src/packs/engine/core.ts`): “Compact Main CANON reference” → “Main CANON
Character Core”; “Compact Character Reference”, “compact character reference”, “compact reference” → “Character Core”;
the old page name “<Name> - Character Reference” → “<Name> - Character Core”; and on the character's Art page
“character reference” where it means the identity page (after “<Name>'s”, or after “her”, “his”, “their” or “its” when
the paragraph names nobody else; not followed by “images”, “sheet”, “art”, “pages” or “folder”). Since amendment 1 to
ADR 0072 (24 November 2026) a compact phrasing on the Core is replaced only when it means the page itself: after “this”,
or as its Purpose paragraph's opener naming the page's own character (“Compact Main CANON reference for <Subject>…”);
never in a sentence that names or mentions another character. Everything else is listed, never edited, and the
fix shows each sentence before and after with the replaced words highlighted. One finding per character, only where a rule would replace
something; every other sentence still saying “compact” is listed in the finding, never edited. "Apply fix" reads
both pages live (`FIX_STALE` when the phrases to replace are not the ones the audit found), then runs ONE job:
the Art page first, then the Core, each changed inside the lock on the named blocks only. In the automation: default
**Propose**; Apply only when the owner switches it (ADR 0072).

## Authoritative without CANON (`lifecycle_inconsistent`, category Lifecycle)

A `[BSRC]` page normally needs Status Authoritative, the `CANON` tag and a place outside the Working and Archived areas.
The lifecycle setting **"Indexes whose pages are Authoritative without CANON"** (Projects page, Lifecycle; empty by
default) lists indexes, such as Arkona's `[INDEX] Design References`, beneath which a `[BSRC]` page is consistent with
Status Authoritative and **without** `CANON`, at any depth. Pages inside the Working and Archived areas keep their own
rules.

There, `CANON` is itself a problem: the finding's tag signal expects "no CANON (Design References area)", and the
evidence names the area (`canonExemptArea`: its id and name). Status and the other status tags are checked as
everywhere. A page outside a listed index still needs `CANON`.

## The lifecycle tag leads (`lifecycle_tag_not_leading`, category Lifecycle; v3 F3d)

[ADR 0053](../adr/0053-v3-f3d-lifecycle-tag-leads-au-in-the-lifecycle-routing-lines.md). Only on a project whose approved
setting pack says the lifecycle tag leads (`lifecycleTagPosition`: Arkona). A `[BWRK]` or `[BARC]` page is reported when
its lifecycle tag (`Working` or `Archived`) is not its first tag, or when it still carries a status tag (`CANON`, or `AU`
under the AU ruling). The evidence gives its tags, whether the lifecycle tag is first, and the status tags found.

**Apply fix** (`reorder_tags`, ONE ordinary job) reorders the tags and nothing else: the lifecycle tag first,
every other tag in its order (a leftover status tag included). The page is read live first and must still hold exactly
the tags the audit saw, in any order (`FIX_STALE` otherwise); the job checks them again in the lock and verifies the
order. Nothing is added, removed or renamed, so it needs no canonical approval. A page whose lifecycle tag already leads
but which still carries a status tag is reported with **no fix**: removing a status tag is the lifecycle tools' (the
guard refuses it on any other route), and the page's `lifecycle_inconsistent` finding names it as well.

After the pack version carrying the rule is approved, each finding is a page the bridge archived or moved to Working
before v3 F3d (`Culture, Language, Archived`).

## The AU status tag (`au_status_tag_mismatch`, category Lifecycle; v3 F3d)

Only on a project whose approved setting pack carries the owner's AU ruling (`tags.au`: Arkona). An Authoritative page
whose Continuity Type is AU carries `AU` as its status tag; any other Authoritative page carries `CANON`. `AU` on a
non-AU page, or `CANON` on an AU page, is this finding (evidence: the Continuity Type, the tag expected and the one found).
No fix: a status tag is changed only by the lifecycle tools. A page with neither is `lifecycle_inconsistent`, naming the
one it expects; `AU` on a Working or Archived page is a `lifecycle_inconsistent` tag problem, as `CANON` is.

## Duplicate asset folders (`duplicate_asset_folders`, category Asset library; v3 F2)

[ADR 0049](../adr/0049-v3-f2-last-major-revision-default-project-and-staging.md) decision 9. Read-only, from the bridge's
asset tree (no request): two or more sibling folders with exactly the same name (byte for byte, as LegendKeeper stores
names). The finding gives each set's path and, for each folder, how many assets it holds (and which is the earliest the
bridge saw). Before v3 F2, two placements planned while a folder chain was missing could each create it.

**Apply fix** (`merge_asset_folders`, ONE job):

1. the assets of the later duplicates move into the earliest one, matched folder by folder down the chain (a subfolder the
   earliest also has, by exact name, is merged the same way);
2. each duplicate the moves empty is deleted, deepest first; each delete checks the folder again when the job runs and
   skips one that is not empty then (never deleted with what is in it).

An asset whose name the earliest folder already holds is moved anyway, never deleted, and the fix says so. A
duplicate that would still hold something (a subfolder with no match) is never deleted. Pre-images are journalled as for
any move and delete (a deleted folder's bytes are kept).

## The art layout (`art_layout`: six codes, category Asset library; v3 F7)

[ADR 0070](../adr/0070-v3-f7-guided-character-art.md) decision 7 (design G7). Read-only, from the bridge's asset tree and
the snapshots (no request), per character folder (a folder under the library's top-level Characters folder that holds a
Wardrobe, a Forms, Outfits or Details folder, or an asset named after it), against the layout: design pieces in the
character's folder (`<Character> - <Label>`), single-piece outfits loose in `Wardrobe`, outfits of two or more pieces in
`Wardrobe / <Outfit>` (`<Character> - <Outfit> - <Label>`).

| Code                             | Finding                                                                                                                                                                                                                                     | Apply fix (`art_layout`, ONE job)                                                                                                                                                      |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `art_outfit_folder_single`       | an outfit folder with one piece                                                                                                                                                                                                             | move the piece into Wardrobe, then delete the folder (only if empty then)                                                                                                              |
| `art_loose_outfit_pieces`        | two or more loose Wardrobe pieces of one outfit (the outfit record, else names)                                                                                                                                                             | find or make `Wardrobe / <Outfit>`, move them in                                                                                                                                       |
| `art_legacy_folder_empty`        | an empty Forms, Outfits or Details folder                                                                                                                                                                                                   | delete it, its empty folders first (each only if empty when the job runs)                                                                                                              |
| `art_legacy_folder_holds_assets` | such a folder that still holds assets                                                                                                                                                                                                       | none: where each image belongs is the owner's call                                                                                                                                     |
| `art_asset_name`                 | a name that breaks the naming rule (a loose `<Character> - <Outfit>` is valid)                                                                                                                                                              | the rename, when certain (an extension dropped; an outfit folder's piece given its outfit); else listed                                                                                |
| `art_stale_folder_ref`           | a line on ANY of the character's pages (every page under its repository index) naming a folder path under the character's folder that no longer exists, or the id of a folder that is no longer the character's (deleted, or now elsewhere) | a path: the line updated (`replaceBlock` at the version read live) where it matches exactly and the folder's new place is certain; an id: listed, its current name and place suggested |

Every fix reads its targets live first (`FIX_STALE` when they changed) and runs only when the owner confirms it (or, in
the automation, as a proposal): the bridge never moves, renames or deletes an asset on its own initiative. The five codes with a fix are proposal-only in the automation (Off or
Propose, never Apply; Propose by default): see [ADR 0070](../adr/0070-v3-f7-guided-character-art.md) and the Automation
section of [dashboard.md](../dashboard.md).

## Chronology: an event in a tie (`chronology_event_in_tie`; v3 F2.1)

ADR 0048's F2.1 amendments. An unpaired timeline event that unpaired rows of its age's table could own (the same date, the
same start, or its name). It is never reported as `chronology_event_without_row` and never offered for deletion. Its fix
(`chronology_pair`) lists the candidate rows (date and opening words) with **Pair with this row** for each: one
`sync_timeline_event` job for that row with the event's id, once confirmed (**Apply this choice?**, **Apply**; before
F12, a proposal; `POST /audits/findings/:id/propose-fix` with `rowId`).
A chronology fix refused because several events could be a row's own shows them with **Use this event** (`eventId`) and
**Make a new event** (`createNew: true`).

## Chronology: an event's date tail out of step (`chronology_name_drift`; v3 F2)

ADR 0049 decision 1. A linked qualified event whose name ends with a date tail the bridge wrote, which no longer says what
its row's Date cell says although the date agrees (the cell's wording changed). **Apply fix** goes through
`sync_timeline_event` and makes a name-only update.

## The appraisal reuses the audits (v3 F3c)

[ADR 0054](../adr/0054-arkona-appraisal-tools-and-full-text-search.md). The Arkona pack's owner appraisal
(`arkona_appraise_owner`, A2) **gathers** a page's open audit findings from the audits' store and adds only the checks
the audits do not cover; it never runs an audit check again, and a finding is never reported twice (a missing sidebar
row the template audit reports is the audit's, not a second appraisal finding).

- **What is gathered**: every open finding of the page, from the latest audit run, except the audits' own configuration
  notices (categories Rules and Audit) and the notices about what the bridge's tools can write back (`collection_blocks`,
  `unsupported_blocks`, `inline_icon_page`: about the tooling, not the page's quality). Ordering findings appear as
  `sibling_order` and tag findings as `tag_grammar` (required defects), template findings as `template_field_missing`,
  and the rest as `audit_finding` (by severity: `info` is optional polish, the rest required defects). Each keeps its audit code,
  category, severity and evidence, and names the run it came from; the report says when the audit ran on an older
  snapshot than the appraisal's, and when no audit has run yet.
- **The fix is handed over** for sibling order and the tags (the fix kinds `move_resource`, `add_tags`, and
  F3d's `reorder_tags`, the lifecycle tag put first; ADR 0053): the appraisal's follow-up is the audit's own fix, and
  `arkona_appraisal_fix` (or the Appraisal page's button) calls it, so there is one repair for one finding. Any other
  audit fix stays on the Audits page; the appraisal shows that finding as a judgement, naming the tool and what has to be
  decided.
- **Who asked is recorded**: the audits' fix now takes the caller's origin, so a fix an agent hands over through
  `arkona_appraisal_fix` is the agent's (its connection and tool; since F12 direct at scope `write`, a proposal at
  `propose`), and one from the Appraisal page the owner's confirmed action, as one from the Audits page is.

## Tags from the retag engine (v3 F3f)

[ADR 0060](../adr/0060-v3-f3f-retag-audit-and-apply.md). On a project whose approved pack has retag rules (Arkona with
`arkona-2026-11-19-f3f`), the tags audit asks the same engine as `arkona_retag_audit`, so the two cannot disagree; the
tag-definition document is not consulted there (a project without retag rules keeps it exactly as before). For every
current Authoritative page (Main CANON, or AU) the engine's verdict becomes:

- `missing_required_tags` (Tags, warning): a tag the proposed array holds that the page lacks, with the slot's rationale.
  No "Apply fix" here: the guarded apply is `arkona_retag_apply`.
- `tags_outside_definition` (Tags, warning): a tag outside the grammar (an Excluded Routine Tag the apply removes, or an
  owner exception the apply keeps), each with its reason.
- `duplicate_tags` (Tags, info): the same tag twice.
- `tags_out_of_order` (Tags, warning; new): the same tags in another order than the grammar's (the status tag first).
- `tags_held` (Tags, info; new): the engine holds the page (an uncertain category, a specialist, an identity value, a
  status tag), with each reason. The owner classifies on the Tagging page.
- `identity_token_outdated` (Tags, warning; R4 B9, ADR 0069's queued answer 1): a Character Core's (or Compact
  Reference's) race or culture tag the page's facts no longer give: the previous value's own token, after a rename of
  the race or culture or a changed Race / Species or Naming Culture. The engine removes it, the token the facts now give
  in its place (a deterministic correction, no longer an owner exception), and the finding's **Apply fix** sets the
  tags to that correction through the retag engine's own write path (the page read live first, `FIX_STALE` when its
  tags changed; in the job its facts, place and classification checked again, the write judged inside the lock, the
  array read back). Its tags are not repeated in `tags_outside_definition` or `missing_required_tags`. A held page (or
  one with an exception) is reported without a fix. In the automation the code is eligible (Off, Propose or Apply) and
  **Off** by default; `retag_correction` leaves such pages to it, so nothing removes an identity token until the owner
  has switched it on. A race or culture token on a page that is no identity page stays an owner exception, and an
  Approved Supplementary Tag or a "Keep this tag here" ruling still keeps it.

Each finding's evidence names the disposition, the current and proposed arrays and the policy (version and digest).
Working and Archived pages stay the lifecycle check's (`lifecycle_tag_not_leading`); excluded pages (indexes, the Legacy
Canon Archive, Design References, repository governance) get no tag finding. The appraisal gathers these as
`tag_grammar`, a judgement naming the retag tools.

## Routing lines use plain mentions (`routing_labelled_mention`, appraisal; v3 F3f)

A mention with a custom label in an index's routing section ("How to Use This Index") keeps that label when the page is
renamed; a plain mention always shows the page's current name. The bridge's own routing-line writers emit plain mentions
since v3 F3f. `arkona_appraise_owner` reports a labelled one as **optional polish** with follow-up `none`: "change it in
the app". LegendKeeper's API cannot change a mention's custom label (ADR 0058 amendment, D), so no fix is offered.

## Governance drift (category Governance; v3 F4a)

[ADR 0063](../adr/0063-v3-f4a-governance-drift-names-and-briefs.md). On a project whose pack has drift rules (Arkona with
`arkona-2026-11-19-f4a`, once approved), every run also reads the **governance documents**: every tab of the page the
pack's governance sources sit on (Arkona's AI REPOSITORY root), the pinned sections included, from the snapshots like
every other page, and compares them with the bridge. Report only: no finding offers "Apply fix"; governance edits are
the owner's, made by hand. Each finding names the tab and the sections, and suggests a replacement to copy into a
`write_page` edit: the pack's equivalence map's (or a retired tool's successor), in the evidence as
`suggestedReplacement`; for a near miss, the closest known name, also in the evidence; for an unknown tool with no
equivalent, the bridge tool nearest in spelling, in the message only (so a bridge upgrade never re-opens a finding); or
what to do when nothing is near.

- `governance_unknown_tool` (warning): a name in tool form the bridge's tool registry does not have. Tool form is a
  snake_case identifier in code formatting, or right after "call", "invoke" or "use". The old bridge's call shapes
  (`write_lk`, `read_lk`, `job_action`) are flagged wherever they appear; an old call's argument is read and folded into
  the call (`write_lk {"job_action":"guide"}` is one finding, with `get_bridge_guide` suggested). A retired tool name is
  flagged with the tool that took over. The bridge's own argument names, finding codes and statuses are not tools and
  are never flagged.
- `governance_external_name` (info): a kebab-case skill name of three words or more in tool form (`format-baisheng-owners`),
  or any name the equivalence map lists, with its equivalent where there is one (a partial one is said so). These may be
  real skills used elsewhere: **Allow this name** on the finding (after a confirmation; audited `audits.allow_name`)
  adds it to the audit settings' allowed names, and it is never reported again. The allowed names are listed, and can be
  removed, in the audit settings.
- `governance_missing_reference` (info): a capitalised name of two words or more, in a section whose heading holds
  Startup, Related Guidance, Source Boundaries or Dependencies (pack data; elsewhere a capitalised phrase is too often
  not a name), that resolves to nothing however generously it is read (the owner's review). A short name resolves if it
  matches a page's subject with its lifecycle prefix, a leading "Arkona -" (any dash) and a trailing generic word
  (Reference, Standard, Workflow, Index) removed, a tab's name, an alias or a tag, of any page in any area: "Fiction
  Writing" is the Design References page "Arkona – Fiction Writing Reference" and is never reported. Page names,
  subjects, Canonical Display Names, templates and the governance headings resolve too (also without a leading "The"),
  and a name in the text is also tried without its own generic word. Only whole names resolve: a name that is only a
  run inside a longer one ("the Tagging Standard" in the tab "Controlled Native Tagging Standard") is a **near miss**
  naming the name and page it partially matched (`nearMiss.partial`; the owner's decision), and so is a name close to
  a known one in spelling ("LK Bootstrap" → the root's tab "AI Bootstrap"); the closest match is in the evidence as
  `nearMiss` and `suggestedReplacement`. Acknowledge it when it is right as it is; its evidence is the tab, section and
  name (and a near miss's closest match), so the acknowledgement survives a reworded sentence.

"Re-check now" is not offered for these: a governance finding depends on the whole repository and the bridge's tools, so
the next run (after the edited page reaches the snapshots) checks it again. A run with and without the drift rules
leaves every other category's findings exactly as they were.

## Consistency (category Consistency; v3 F4b)

[ADR 0064](../adr/0064-v3-f4b-consistency-and-as-of.md). Only **Contradictory** pairs become findings: a birth, a death, an
identity fact or a chronology row's date that two Authoritative pages state differently (spans that cannot both be true;
values compared normalised). Stable codes: `consistency_birth`, `consistency_death`, `consistency_identity`,
`consistency_chronology` (all `warning`), each keyed by its consistency id (`cf_…`, the same in `arkona_consistency`), on
the character's identity page; its evidence holds the identity page's value and each disagreeing restatement (page,
lifecycle, section, excerpt). Working proposals, gaps, historical material and unreadable dates stay in the tool. A
finding clears when the pages agree (the next run over the snapshots that hold the edit). It is computed by the
consistency service from the same snapshots (its facts index over the appraisal's overlay), and handed to the check,
which stays a pure function of its context. No "Apply fix" and no "Re-check now": the owner's **Pick the right
value** on the Audits page shows both values side by side, the agents' suggestions and earlier picks, and, once
confirmed, runs ONE job editing every page that disagrees (v3 F12; before, ONE proposal; docs/tools.md).

## Retired descriptions

Category `retired_descriptions` (I1, [ADR 0094](../adr/0094-i1-inconsistencies.md)). The owner declares, on the
Inconsistencies page, that some terms no longer describe a subject ("blonde", "blue-violet" for Mehrana I al-Khalid),
naming the authority pages that say so and, optionally, what replaced them. Each nightly audit then reports every
sentence about that subject that still uses a term:

- `retired_description` (warning): a plain mention ("Mehrana is blonde").
- `retired_description_negated` (info): a negated mention ("copper-auburn, not blonde"), or a sentence off the
  authority pages that says the term is retired. Still reported, and marked: the owner decides.

How a mention is read:

- **Attribution** is arkona_consistency's rule A: only a sentence whose governing name is the subject's counts. A
  pronoun's sentence ("She is blonde") never counts, and neither does one about another named person ("Rashad
  al-Khalid is blonde") or an ungoverned mention ("Mehrana met a blonde rider").
- **Names:** a character's full names and aliases count everywhere. Its given name alone counts everywhere unless
  another character of the continuity shares it; then it counts only on its own pages. The declaration's own names
  count everywhere, shared or not.
- **Sidebar fields** count on the subject's own pages only. Table rows are skipped.
- **The authority pages' own statements** that a term is retired are skipped.

**Scope:** archived pages, the Legacy Canon Archive, the Design References, other continuities and pre-rewrite
sections are left out. Working pages are in, labelled.

**What a finding carries:** the page, section or field, lifecycle, excerpt, authority pages, replacement and a
`passageId`.

**Fixing and deciding.** There is no "Apply fix" on the Audits page: the owner fixes a finding, or marks it intentional
or dismisses it, on the Inconsistencies page. An intentional or dismissed finding is never reported again. It is
acknowledged here at once and skipped by the next run. A finding clears when its sentence no longer uses the term.
Computed from the full-text index of the snapshots: no LegendKeeper request.

## Stale page-name citations (`stale_page_name`, category References)

I1.4 ([ADR 0103](../adr/0103-i14-lessons-of-the-first-full-sweep.md), part 6). A page's text names another page by a title
it no longer has: "founded under the charter in Azar-Shahr - Founding Polity & Succession Reform" after that page was
renamed "Azar-Shahr - Polity Reference".

- **Former titles** come from the bridge's records: renames in the tree log, lifecycle renames (`previous_name`) and
  pack renames of owner pages. Prefixes are set aside. A former title that any page has now (raw, display, stripped, or
  its Subject part), a title of one word, and a page no longer in the tree are skipped.
- **Matches** are whole phrases in current-canon text (body blocks and sidebar fields), outside non-current sections. A
  mention that starts the page's own current title, or that follows "formerly", "previously" or "renamed from" within
  60 characters, is the old title named as such and is left alone.
- **Fix** (`page_name`): "Apply fix" replaces that occurrence with the current title, as the chronology prose fix does
  (one job, the block read live, If-Match, read back), journalled as "Page names". The finding carries `from`, `to`,
  `occurrence`, the block or field and the evidence.
- **Re-check**: the check `stale-page-names` (Run this check now). Computed from the full-text index: no LegendKeeper
  request.

## Narratives (category Narratives; v3 F4c)

[ADR 0065](../adr/0065-v3-f4c-fiction.md), design E4 and E8: the Narrative Integrity audit, Repository Automation's
diagnostic that had no tool. Read-only, from the snapshots, while the project's APPROVED pack version has narrative rules.
Narrative pages (everything under the one Narratives index) are left out of the rules, tags, lifecycle and unclassified
checks; the ordering check uses the narrative order there (the Story Map first, acts and chapters by number), and a Story
Map not first is this category's own finding. Stable codes:

| Code                                                                                                                                                            | Severity      | Fix                                                    |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- | ------------------------------------------------------ |
| `narrative_root_missing` (no single Narratives index found by name)                                                                                             | info          | none                                                   |
| `narrative_main_index_missing`, `narrative_au_index_missing` (an AU under Continuities with no index)                                                           | warning       | the index, tagged `Narrative` (+ `AU`)                 |
| `narrative_unknown_continuity`, `narrative_reserved_word` ("CANON" outside Main CANON)                                                                          | warning       | none                                                   |
| `narrative_story_map_missing`                                                                                                                                   | warning       | none                                                   |
| `narrative_story_map_not_first`                                                                                                                                 | warning       | the Story Map moved first                              |
| `narrative_empty_act` (no chapter, and no plan in its Act Map), `narrative_unnamed`                                                                             | info          | none                                                   |
| `narrative_wrong_act` (the Act field against the parent), `narrative_continuity_mismatch`                                                                       | warning       | none                                                   |
| `narrative_tags` (`Narrative`, the kind, `AU` in an AU story)                                                                                                   | info          | the tags set (others kept)                             |
| `narrative_number_gap` (no chapter and no plan), `narrative_number_duplicate`                                                                                   | info, warning | none                                                   |
| `narrative_number_mismatch` (Chapter Number against the name)                                                                                                   | warning       | the field set to the name's number                     |
| `narrative_chapter_without_plan`                                                                                                                                | info          | none                                                   |
| `narrative_plan_drafted_without_chapter`, `narrative_gate_open` (a chapter exists, its gate Open)                                                               | warning       | none                                                   |
| `narrative_link_broken` (the chapter's Chapter Plan or the plan's Chapter)                                                                                      | warning       | the field pointed at the page                          |
| `narrative_dateline_mismatch`                                                                                                                                   | warning       | the first line made the dateline (the prose untouched) |
| `narrative_date_unreadable`                                                                                                                                     | warning       | none                                                   |
| `narrative_date_backwards` (earlier than the chapter before, no `Flashback` tag), `narrative_date_outside_span` (Act Span or Story Span, when the field exists) | info          | none                                                   |
| `narrative_placeholder` (a field still holding template placeholder text: pack data's patterns, or its template's default, R4.1)                                | info          | none                                                   |
| `narrative_lifecycle_page` (a page in Narratives with a lifecycle prefix, a CANON, Working or Archived tag, or Status Authoritative or Archived)                | warning       | none                                                   |

**Apply fix** is offered only where the fix is mechanical, and is always ONE job the owner confirms (in the automation,
ONE proposal at Propose and ONE direct job at Apply, ADR 0081 amendment 2): re-read live and
compared with what the audit saw (`FIX_STALE` otherwise). A dateline fix replaces the chapter's first block only when its
text before the separator reads whole as a calendar date, and otherwise puts the dateline before it (an epigraph is
kept), echoing every other block exactly as read. Never the prose. The tags fix only adds the narrative tags: every tag
the page holds is kept, a status tag included (CR-2026-11-R4, [ADR 0065 amendment 2](../adr/0065-v3-f4c-fiction.md)). A page
carrying a lifecycle signal is reported (`narrative_lifecycle_page`) and is never read as a story's map, act, plan or
chapter.

## Writes with an unknown outcome (`write_outcome_unknown`, category Writes; v3 F5a)

[ADR 0067](../adr/0067-v3-f5a-supplementary-tags-rulings-bulk-actions-and-unknown-outcomes.md) (H10). Every write whose
outcome the journal records as unknown is reconciled by the bridge: settled as applied, not applied or superseded (later
writes to the same target were applied), by reading the target back with back-off for about five minutes and comparing
it with what the job sent. One that still cannot be told is this finding (error): the journal entry, the operation, the
version it was based on, the high-level operation, the intended change and the pre-image. Report only, from the bridge's
own journal (no LegendKeeper read, no fix): compare the page with both, and restore from the pre-image by hand if
needed. It goes when the entry is settled (the job's own recovery, a Resume, or the reconciler's next start-up sweep).

## Reference Types (v3 F6a)

Category `taxonomy`, from the snapshots ([ADR 0076](../adr/0076-v3-f6a-reference-type-vocabulary.md)); the Legacy Canon
Archive, Design References, Working, Archived and Narratives pages are out of scope.

- `reference_type_noncanonical` (info): the Reference Type is not in the vocabulary in force. With the owner's mapping
  (the Reference Types page) the fix `reference_type` sets that one field through set_facts' path (stale when the
  mapping, the value or the page's primary category tag changed since the audit; the page's tags are checked again
  inside the lock, so a mapping is never written onto another category's page); without one it is a judgement linked to
  the value's row; rejected values and approved specialist types give no finding. Automation: proposal-only with Apply
  allowed, default Off.
- `reference_type_category_mismatch` (info): the value is another primary category's type; no fix.
- v3 F6b ([ADR 0079](../adr/0079-v3-f6b-navigation-and-subject-indexes.md)), only for indexes the owner approved on the
  Index Classification page (each fix is stale once the owner's decision on the page no longer gives the role, or the
  subject, it acted on): `index_prefix` (warning): the prefix disagrees with the approved role; the fix renames the
  prefix only (`[INDEX] X` ↔ `[NAV] X`; display name, id and links kept). `index_tags` (warning): the tags differ from
  T11 (a `[NAV]` exactly Navigation; an `[INDEX]` exactly its subject's primary category; never CANON), once the Tagging
  Standard's "Navigation and Subject Index Tags" is published and approved; not under Narratives (the narrative tag grammar
  governs story, continuity and act indexes there, the owner's ruling); the fix goes through the retag engine's write path, and taking CANON off is canon: the owner's confirmed fix makes it
  directly (F12), and so does the automation at Apply (the owner's ruling, F6d follow-up: the Apply setting is the approval; at Propose, a canonical proposal). Automation: proposal-first, Apply allowed, default Propose. `out_of_order` applies T11's order ([NAV], then
  [INDEX], then sources) once the approved pack carries it.
- v3 F6c ([ADR 0080](../adr/0080-v3-f6c-territories-nations-and-subindexes.md)), under the approved pack's nation roles,
  never under Working, Archive, the Legacy Canon Archive, the Design References or Narratives, each switchable per project
  on the Projects page: `nation_subindex_nonstandard` (warning): a nation subindex you accepted or mapped on the Nation
  Subindexes page whose name is not `<Nation> <Role>` (never a collision, never into a sibling's name); the fix renames
  the display name only (stale when the decision or the name changed). `territory_category_missing` (warning): a
  Territory entry with one of the governance's REQUIRED categories (Cultures; Historical Events with Conflicts inside;
  Institutions; Polities; Regions; Settlements & Locations; Unique Magic & Technologies: never Religions) unbound and no index of the expected name (Conflicts inside the bound Historical
  Events); the fix makes the empty `[NAV] <Territory> <Category>` through create_index's role form and binds the role
  once the job succeeds. Both: automation proposal-first, Apply allowed, default Off. `category_home_mismatch` (info,
  judgement): a source whose primary category's owner homes, resolved by role, do not include its home (a role-less
  subindex or subject index counts as the nearest home above it; a subject in its own index is judged by the index;
  see docs/packs.md); the fix is a move to the nearest allowed home; **Keep it here…** (with a reason) silences it until the page's
  tags or parent change.
- v3 F6d ([ADR 0082](../adr/0082-v3-f6d-templated-names.md)), under the approved pack's templated names, switchable per
  project on the Projects page (`checkTemplatedNames`, default on): `name_nontemplated` (info): a source ([BSRC],
  [BWRK], [BARC]) whose name is not `<Subject> - <Role>` (its Subject as written, the role word of its canonical
  Reference Type in the published vocabulary), when the rename is known and free. Only `rename` rows of the Templated
  Names page are findings; held rows (no Subject, a type not canonical, a collision) are on that page only. Never
  indexes, Narratives, the Legacy Canon Archive, the Design References, a [BSRC] page directly in Working or Archive, or a
  character's pages; an approved specialist type and your "Keep this name" are exempt. The fix is a rename through the
  rename engine (arkona_rename's path, its page mode): the page re-placed, routing lines naming the old name following,
  other text naming it listed for review; refused as stale when the name, Subject or Reference Type changed. Automation:
  default Off; Propose makes ONE proposal per run (an item per page), Apply ONE job per page, read back (an
  Authoritative page's rename included: the owner's ruling of the F6d follow-up makes the automation's Apply direct, canon included, on the Review page with Revert).

## Map pages (category Maps; M1)

[ADR 0093](../adr/0093-m1-map-pages.md). From the snapshots (the reader keeps the map documents of map pages: their
settings and features), under the **approved** pack's map rules (Source Formatting, "Maps"); nothing runs until the
owner approves the pack version that carries them. Report only: no fix is offered, and none is automated.

- `map_page_name_nonstandard` (warning): a map page (Reference Type Map Reference, or a `- Map` name) in an area's index
  not named `<Area> - Map`.
- `map_tab_name_nonstandard` (warning): a map tab whose name is not `Geography`, `Regions`, `Political - <date>` or a
  thematic name: a reserved word written another way, a political tab in another form, or `Map`.
- `map_tab_date_unreadable` (warning): a `Political - <date>` tab whose date the chronology's calendar does not read
  whole (no calendar set up: political dates are not checked).
- `map_tabs_mixed_images` (warning): a page's map tabs show more than one image; every tab is on the area's one base
  image.
- `map_political_region_unlinked` (info): a region of a political tab with no link, or a link to a page that is not
  tagged with the polity category (Polity).

The ordering check (`out_of_order`) places a map page directly after its area's World or Continent Reference (the
owner's anchor for Arkona: `Arkona Geography - World`), and its fix carries that anchor. M2's chronology cross-check
(political dates against eras, regions against their polities' dated facts) is recorded in the ADR, not built.
