# LK-Bridge v2: Development Plan

**Status:** v1.0.2 is deployed at `https://lk.ottomoons.co.uk`, serving the test world. Claude and ChatGPT are connected, the propose → approve → execute loop works, and the hardening review is done.
**Goal of v2:** an agent-facing layer that lets Claude and ChatGPT work across the Arkona repository through simple, safe, Markdown-based tools. It is backed by the bridge's own model of the repository, so most questions cost no LegendKeeper requests at all.
**Source:** the "Bridge Requirements" Google Doc, our discussion on 8 and 9 November 2026, and the behaviour of the old bridge (`Airwolf1221/legendkeeper-bridge`, Linux 0.15.0).
**Plan date:** 9 November 2026

How claims are marked in this plan:

- **Decided:** the owner has agreed it.
- **Verified:** checked against LegendKeeper's API or the test world.
- **Proposal:** my recommendation, not yet agreed.
- **To verify:** must be tested on the test world before it is relied on.

---

## 1. Decisions already made

| Topic              | Decision                                                                                                                                                                                                                                               |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Setting name       | Arkona (formerly Baisheng)                                                                                                                                                                                                                             |
| Repository scope   | Only content under the **AI REPOSITORY** page. Everything else is completely ignored by the high-level tools.                                                                                                                                          |
| Page kinds         | `[INDEX]` = index, `[BSRC]` = article (Baisheng Source). Anything else under AI REPOSITORY is _unclassified_ and reported.                                                                                                                             |
| Projects           | Several projects, each with a unique name and key, plus a default project. Agent scopes are **global**, not per project. The test world becomes a registered project, which replaces the sandbox settings.                                             |
| Tree freshness     | No reliance on `updatedAt`, which LegendKeeper doesn't maintain properly. The tree updates after each of the bridge's own writes, and a **daily** consistency check catches everything else.                                                           |
| Taxonomy           | Seeded once from the race indexes. After that it belongs to the owner, who edits it on the dashboard. Each entry holds plural, singular, parent, aliases and asset folder.                                                                             |
| Markdown           | The owner's schema (section 6). Styling on edited blocks may be lost, because AI pages don't use styling.                                                                                                                                              |
| Low-level tools    | Hidden from agents by default once the high-level tools exist. Which ones stay visible is decided in a review at the end (phase E).                                                                                                                    |
| Test fixtures      | Sample pages from the test world may be committed to the private repo.                                                                                                                                                                                 |
| `update_document`  | Changes a document's own settings (name, hidden, full width, calendar, map image), never its content.                                                                                                                                                  |
| New facts          | Template facts follow the template's order. Any other new fact goes at the bottom.                                                                                                                                                                     |
| Dates              | Forms used: `Kumikas 1st, 1A 159` · `4A 881` · `Kumikas 19th, 4A 100 - Meshaph 10th, 4A 102` · `Kumikas - Azaakh, 4A 180` · `Unknown, 4A 101` (stored as year-only) · a year range such as `4A 881 - 4A 900` · `Unknown` (**refused**).                |
| Chronology         | Each timeline event also gets a row in its age's table, in the right place, and the age's event count on the Main page goes up. One table per age page. Each event has a short **name** (for the timeline) and a full **description** (for the table). |
| Old bridge         | Every behaviour of the old bridge is kept (section 9).                                                                                                                                                                                                 |
| Links              | Relationship links (link collections such as Dependencies and Related Sources) are edited through `set_facts`, as optional `links`.                                                                                                                    |
| Images             | Three ways in: inline base64, a single-use binary upload endpoint, and a URL. Images are converted to WebP at quality 90, as the old bridge does.                                                                                                      |
| Backups            | Snapshots in the bridge, **including images**, with an encrypted off-server copy on **Google Drive** and restore tools. Retention: 8 weekly snapshots plus 30 days of change snapshots.                                                                |
| Character creation | Kept from the old bridge (Core / Compact / unknown race). Filling pages with content automatically ("automatic page work") is **later**, not v2.                                                                                                       |

---

## 2. Verified facts that shape the design

- **What a cheap tree pass returns:** `listResources` gives `id, name, parentId, rank, tags, aliases, documents, updatedAt`. The structure of a project the size of Arkona (about 3,500 resources) costs **about 35 reads**.
- **Where the catalogue fields live:** Scope, Index Scope and Reference Type are **sidebar properties**, so they need `getResource`: **1 read per resource** (about 3,500 for a full pass).
- **Placing pages costs nothing extra:** `createResource`, `createResourceFromTemplate` (with `parentId`, `after`, `before`, `name` and `id`) and `moveResource` all accept `after` or `before`, so alphabetical placement happens inside the same write.
- **Templates:** LegendKeeper does not record which template a page came from. The bridge works it out from **Reference Type** and records the template itself for pages it creates.
- **Search (verified by the phase 0 spike):** LegendKeeper's search returns one page (up to 100 results), with no operators and no hidden cap. But it is **ranked and incomplete**: for "the", 15 of the 62 pages with it in their name were missing from the top 100. Results at limit 50 are not the first 50 of limit 100, and a resource appears once per matching document. Tree-based search is the default; LegendKeeper's search is only an add-on for page text.
- **Nested batch creation (verified):** `createManyResources` accepts a parent created **in the same batch**. A, then B under A, then C under B works in one call.
- **Images (verified):** asset images download from `assets.legendkeeper.com` **without authentication**, through the bridge's existing address and port checks.
- **Timeline events (verified):**
  - each event stores `start` and `end` in minutes, `detail` (1 = year, 2 = month, 3 = day) and LegendKeeper's own `formattedStart`/`formattedEnd`;
  - a month range ends at the first minute of its end month;
  - `createEvent` also accepts `formattedStart`, which LegendKeeper parses loosely. The bridge sends exact minutes instead;
  - each age timeline has **one lane** ("Historical Events"), and every event's `uri` links to its age's **table page** (for example `lk://resources/h0gczxh7/docs/bt0bm3pc`).
- **The date engine is proven possible:** a prototype built only from the calendar definition reproduced LegendKeeper's formatted dates for **all 330 sampled events, start and end, with 0 mismatches**. KCY (the year count with no era resets) matches the tables. The spike's oracle file of the calendar and those events is kept as test data for D1.
- **The test world's tree (verified):**
  - 1,452 resources under AI REPOSITORY: 376 `[INDEX]`, 1,076 `[BSRC]`, **0 unclassified**, up to 9 levels deep;
  - outside the root are only the 14 templates;
  - sampled sibling order already follows the `[INDEX]` first, then `[BSRC]`, alphabetical rule;
  - every sampled `[BSRC]` sidebar has the same layout: `PROPERTIES` (key-value), `Dependencies` and `Related Sources` (link collections), and `TAGS` (unsupported).
- **Characters (verified):**
  - nine groups under `[INDEX] Characters`;
  - **both** layouts occur: `Beastkin / Foxians` (group, then race) and `Dwarves` (race directly under Characters, with characters beneath it);
  - Humans mixes character indexes, subraces (`High Humans`) and compact references directly beneath it;
  - exactly one `[INDEX] Undetermined / Unknown` exists.
- **Templates (verified):** 14, including `[INDEX] AI Index`, `[BSRC] AI Character Core`, `[BSRC] AI Compact Character Reference`, `[BSRC] AI Character Art`, `[BSRC] AI Relationship` and `[BSRC] AI General Source`.
- **Asset folders (verified):** `Characters / Group / Race / Character` (for example `Characters / Beastkin / Qishen / Mehrana al-Khalid`). LegendKeeper's asset listing returns one folder level at a time, so folders must be walked.
- **Maps:** the test world has **no maps** under AI REPOSITORY, so D2 could not read a real one. Its test map is a sandbox test the
  owner runs (`deploy/sandbox-test.sh --project test -- maps`), which makes a throwaway map, checks pixels, links, folders and a
  cascade against the real API and deletes it again; the session itself ran nothing live (ADR 0040).
- **The calendar (`Kumikan Epochal`, test world id `rp86pkdr`):**
  - 21 months in this order: Kumikas, Isar, Selaphos, Azah, Selyros, Sarias, Highsun, Surion, Azaakh, Malakh, Zahras, Camue, Pahan, Redfall, Meshaph, Kusha, Jehet, Attina, Umbaeos, Zarzakh, Frostmoot.
  - 716 days a year, 30-hour days, no leap days.
  - Eras: AA (before the epoch), 1A, then 2A to 5A, which restart their year numbering.
  - Formats: day `MMMM D^, E YYYY`, year `E YYYY`.
- **Ages start mid-year.** For example, 4A begins on **Azah 18th** (the era's first minute), so "Kumikas 1st, 4A 1" doesn't exist. The Fourth Age table's first row is Azah 18th, 4A 1.
- **KCY** is the continuous year count: for the Fourth Age, KCY = year + 1,250,307. It can be calculated from the calendar.
- **The chronology's layout:**
  - **Universal Chronology** has a Main page (an index table: Age | Event count | Complete dated table | Interactive timeline), then a "– Table" page and a "– Timeline" document for each age.
  - Table columns: **Historical Event | Date | KCY**.
  - Rows are sorted in calendar order, and year-only rows come after the dated rows of their year.
  - The table is the authority; the timeline events are secondary views.
- **Ids differ between projects** (a copied project gets new ids). Everything the bridge knows by id is configured and seeded **per project**.
- **Example sidebar (Asagiri Miyabi):** a key-value property `PROPERTIES` (facts), the link collections `Dependencies` and `Related Sources`, and `TAGS`, which the API can't represent (`unsupported`).

---

## 3. Architecture: the building blocks

```
Agent tools (Discover · Read · Pages · Resources · Documents · Facts · Maps · Timelines · Assets · api_read/api_write)
        │
        ▼
┌──────────────── Bridge services ────────────────────────────────────────────┐
│ Project registry ─ Name resolution ─ Ordering ─ Type registry and taxonomy   │
│ Repository tree ─ Asset tree ─ Markdown converter ─ Calendar engine          │
│ Chronology sync ─ Image pipeline ─ Snapshots, backup and restore ─ Audits    │
└──────────────────────────────────────────────────────────────────────────────┘
        │  (existing, unchanged in spirit)
        ▼
Policy gate and proposals → Job engine, writers and locks → Journal → Governor (one per project) → LegendKeeper
```

Every high-level write runs as a **job**, through the same guards as v1: policy, version checks, the unsupported-block guard, the journal and proposals. High-level tools never call LegendKeeper directly.

---

## 4. Component specifications

### 4.1 Project registry (multiple projects)

- **Projects:** each has a `name` (for example `arkona`, `test`), an API key, a project id (checked against the key at start-up), a role, and these settings:
  - the AI REPOSITORY root id;
  - the Characters root;
  - the chronology resource;
  - template ids.
    Keys live in the env file; everything else lives in the database and is edited on the dashboard. (OPS2, ADR 0028:
    keys now live in an encrypted store in the database too, and projects are added, re-keyed and removed on the
    dashboard; env keys are imported once.)
- **One governor per project.** Each project has its own key budget and per-project tier, and the dashboard shows each project's budgets.
- **The `project` argument.** Every tool takes an optional `project` (a name, or an id the bridge maps back). Every result names the project it used.
- **Decided: explicit project for writes** (`REQUIRE_PROJECT_FOR_WRITES=true`). A write with no `project` is refused when more than one project is registered, so a forgotten argument can't land in Arkona by accident. Reads may use the default project.
- **Data:** every stored row (jobs, journal, proposals, tree, assets, snapshots, mappings) carries a `project_id`, added by migration. Existing rows belong to the test world.
- **Sandbox:** the sandbox settings are retired. The sandbox and soak scripts target a registered project marked `sandbox: true`, and refuse any project not marked that way.

### 4.2 Repository tree

- **Each node holds:**
  - id, raw name, display name (prefix removed), kind (`index`, `bsrc` or `unclassified`);
  - parentId, rank, path (ids and display names), depth;
  - tags, aliases;
  - Scope / Index Scope, Reference Type, Canonical Display Name;
  - documents (id, name, type);
  - the recorded template (if the bridge created the page);
  - hidden and locked flags;
  - when it was last read, and how.
- **Root:** the project's AI REPOSITORY page. Only its descendants are included, and the high-level tools refuse anything outside it.
- **First build:** a background job lists every resource (about 35 reads), then reads each resource in the subtree (about 3,500 reads) at P3, so it never blocks agents. Expect roughly 30 to 60 minutes per large project.
- **Updates after the bridge's own writes:** after any successful write that can change what the tree holds (creates, moves, renames, tags, deletes, restores, fact changes), the bridge **re-reads that one resource** and updates the tree. It never guesses the result from the request. Page-text edits don't touch the tree.
- **Structural sweep (decided: hourly by default, can be switched off):** about 35 reads. It catches new pages, moves, renames, tag changes and deletions made in the app, without re-reading properties.
- **Daily consistency check:** a full pass at night at P3. It corrects the tree and records **what it corrected**, shown on the dashboard. It also feeds the audits (4.12) and the taxonomy drift report (4.3).
- **Estimated standing cost on Arkona:** hourly sweeps about 840 reads a day, the daily check about 3,550, snapshots about 500 a day averaged (4.11). Roughly **5,000 a day against 60,000** allowed.

### 4.3 Type registry and taxonomy

- **Index types:** for each type (for example `Character`, `Equipment`):
  - its singular and plural names;
  - its root index (`[INDEX] Characters`);
  - its index template;
  - its asset root folder (`Characters`);
  - its placement rules (for characters, the old bridge's rules in section 9).
- **The taxonomy:** for each category (for example races):
  - plural (the index's name, such as `Foxians`) and singular (`Foxian`);
  - parent (`Beastkin`) and aliases;
  - the source index id;
  - the asset folder name.
- **Seeding:** done once, from the tree plus the old bridge's `race-mappings.json` (Elf → Elves and so on). The bridge only **guesses** singular forms; the owner corrects them on the dashboard (an extension of chunk 6's Repository Mappings page).
- **Drift:** reported by the daily check, never fixed automatically:
  - an index with no entry;
  - an entry whose source has been renamed, moved or deleted;
  - an entry whose parent no longer matches the tree.
    An "add missing" action creates entries for new indexes without touching existing ones.
- **Facts are never rewritten by placement.** `race: "Human"` stays `Human` in the facts and places the page under `[INDEX] Humans`.

### 4.4 Name resolution

- **One shared resolver**, used by every tool that accepts "name or id":
  - ids are always accepted;
  - names match the display name, the raw name (with prefix), aliases or the Canonical Display Name;
  - the search can be scoped (within a type root, under an index, or by kind).
- **Exactly one match** is used. **Several matches** are refused, with the candidates and their paths. **No fuzzy matching.**
- **Prefixes:** a name passed with a stray `[INDEX]` or `[BSRC]` is cleaned up (the doc's "escapes … in case an agent decides to be funny").

### 4.5 Ordering

- **Siblings:** `[INDEX]` pages come first, then `[BSRC]` pages, then unclassified ones. Each group is alphabetical, comparing display names in a case-insensitive, locale-aware way.
- **Placement:** the bridge works out the right `after` or `before` neighbour from the tree and passes it in the create or move call, so ordering costs no extra writes. Renames are re-placed the same way.
- **Existing pages that are out of order are reported, not moved** (audits).

### 4.6 Asset tree

- **Building it:** walk every folder with `listAssets` (paged). Store folders and assets: id, name, folderId, type, size and SHA-256 once known.
- **Keeping it current:** updates after the bridge's own uploads and folder creation, a regular refresh (as the old bridge did: every 6 hours, paced and giving way to other work), and the daily check.
- **Placement:** follows the old bridge's rules (section 9), plus the type registry for other types (for example `Equipment / Sacred Blades`).

### 4.7 Markdown converter

**The owner's schema:**

| Markdown                                                                                                    | LegendKeeper                                                                                                                      |
| ----------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `#`–`######`, paragraphs, `-` lists, `1.` lists, `>` quotes, fenced code, `---`, GFM tables                 | The matching blocks                                                                                                               |
| `- [ ]` / `- [x]`                                                                                           | Task list                                                                                                                         |
| `> [!info]`, `[!note]`, `[!success]`/`[!tip]`, `[!warning]`, `[!error]`/`[!caution]`                        | Callout                                                                                                                           |
| `> [!secret]`                                                                                               | Secret block                                                                                                                      |
| `> [!expand] Title`                                                                                         | Collapsible section                                                                                                               |
| `**b**`, `*i*`, `~~s~~`, `` `c` ``, `<u>`, `<sub>`, `<sup>`, `<span style="color:#…; background-color:#…">` | Text marks and colours                                                                                                            |
| `[[Name]]`, `[[Name\|label]]`, `[label](lk://resources/<id>)`, `[label](lk://resources/<id>/docs/<docId>)`  | Mention of a page, or of one document on it (the Main chronology table links to each age's table and timeline documents this way) |
| `![alt](asset-url)`                                                                                         | Image (same-project asset only)                                                                                                   |
| fenced `lk-block` + JSON                                                                                    | Any raw block                                                                                                                     |
| `<!-- lk:keep id="…" kind="…" --> … <!-- /lk:keep -->`                                                      | A block Markdown can't express, preserved exactly                                                                                 |

**Additions (decided):**

- **Line breaks:** written as `<br>`.
- **Inline icons:** become keep regions. There's no Markdown syntax for them in v2.
- **Tables:** tables with merged cells, or with lists or several paragraphs inside a cell, become keep regions.
  **Rules the converter must keep:**

1. **Round trip:** converting blocks to Markdown and back gives the original tree exactly. Block ids are kept for every block that didn't change.
2. **Writing back an unchanged page sends nothing.** The diff is empty, so no write is made.
3. **A missing keep region in replace mode is refused** (with the block ids listed), unless the call names those blocks to drop. Unsupported blocks also keep their existing guard.
4. **Mentions** are always rendered as `[label](lk://resources/<id>)`. `[[Name]]` on a write must resolve to exactly one page.
5. **Editor limits** (for example a list inside an expand inside a table cell) are checked **before** sending, with a clear error rather than LegendKeeper's `INVALID_CONTENT`.
6. **Sections** run from a heading to the next heading of the same or a higher level. They are addressed by heading path (`Biography > Early Life`), and a duplicate heading is refused with the options listed.
   **Reading maps, timelines and boards:**

- **Maps:** features listed with their type, name, position and link.
- **Timelines:** lanes, then events in calendar order, with formatted dates.
- **Boards:** shape text and connections.
  **Tests:** fuzz and property-based tests (punctuation, nested marks, escaping), a fixture corpus of real test-world pages, and a **server script** that round-trips **every page** in a project and reports any page that doesn't come back identical.

### 4.8 Calendar engine

- **Built from the project's LegendKeeper calendar definition:** months, lengths, leap days, eras and their numbering rules, and format templates. Nothing is hard-coded for Arkona.
- **Parsing:** the five decided forms (section 1), using the calendar's own month names and era abbreviations. It also accepts a **year range** (for example `4A 881 - 4A 900`), which appears once in the Fourth Age table. It refuses unknown months, dates outside an era (for example before Azah 18th in 4A 1), and impossible days. `Unknown, <year>` becomes a year-only event. `Unknown` alone is refused.
- **Output:** LegendKeeper's minute values for events, formatted text in the calendar's own format, and **KCY** (single or a range).
- **Two independent tests:**
  - every row of every age table in the test world (date ↔ KCY);
  - LegendKeeper's own formatted start text on real events.

### 4.9 Chronology sync

- **Per-project settings:** the chronology resource, plus the mapping from era to its table page and timeline document. These are found by naming convention ("<Era name> - Table" / "- Timeline") and confirmed by the owner.
- **`create_timeline_event`, as one job:**
  1. parse the date;
  2. pick the age;
  3. calculate the KCY;
  4. insert the table row in calendar order (ties go after existing rows with the same date; year-only rows after the dated rows of their year; ranges by their start);
  5. create the timeline event, with exact minutes and `detail`, in the age timeline's lane (each has one, "Historical Events"), and with its `uri` linking to the age's table page, as every existing event does;
  6. increase the Main page's event count for that age.
     The job is journalled and recoverable, and never applies anything twice.
- **Update and delete** keep the table, the timeline and the count in step.
- **The timeline-only tools** (lanes) touch only the timeline.
- **Audits** report table rows without an event, events without a row, rows out of order, and wrong KCY values.

### 4.10 Image pipeline

- **Three ways in:**
  1. **Inline `data_base64`**, up to the configured cap.
  2. **A single-use binary endpoint:** it lasts 5 minutes and is tied to one upload, one project, the file's SHA-256, its length and its type. The capability goes in a header, never a URL. The bridge supplies a ready-made script for agents with a sandbox or shell.
  3. **A URL source**, which goes through the existing address and port checks.
- **Processing:** WebP at quality 90, keeping dimensions, orientation and transparency; already-WebP files left byte for byte; display names without extensions; the stored bytes checked; and the same original sent again returns the existing asset.
- **Destination:** from the asset tree and the type registry, creating missing folders with the old bridge's rules (section 9).

### 4.11 Snapshots, backup and restore

- **Snapshots:** everything under AI REPOSITORY (resources, sidebars, all documents' content, maps, timelines, boards), plus **images**.
  - **Full content:** weekly, at night, at P3.
  - **Change snapshots:** after any write the bridge makes, of the page it changed.
  - **Storage:** each piece of content is stored once (by its hash), so unchanged pages and images take no extra space.
  - **Retention:** 8 weekly snapshots, plus 30 days of change snapshots.
- **Off-server copy:** a **separate** systemd timer runs **rclone with encryption** to **Google Drive**. It's independent of the bridge process. ~~The encryption password goes in the env file~~ (E1b, ADR 0043: the encryption password and salt, the Google client and its sign-in are kept in the encrypted secret store, set on the dashboard), and you keep a copy somewhere other than the server.
- **Restore tools** (owner and agent, made as **proposals**): restore a page, a sidebar or a document to a chosen snapshot, or restore a deleted resource with its content.
- **Rehearsal:** restoring a whole project's snapshot into the **test** project, to prove the backups work.
- **Dashboard:** a snapshot list, sizes, the last off-server copy, and restore rehearsal results.

### 4.12 Audits

- **Kept from the old bridge:** rules by Reference Type, name prefix and ancestry; sidebar-structure checks; a tag-definition document; internal-reference checks.
- **New checks:** unclassified pages, ordering, taxonomy drift, chronology consistency, and keep-region health.
- **Findings only.** Proposed fixes are shown but never applied automatically.
- **Built in E2 (13 November 2026, [ADR 0044](adr/0044-audits.md), migration 2300).** Audits read the newest complete full
  snapshot plus later change snapshots and never LegendKeeper (0 requests per run); a run follows each nightly full snapshot
  and can be started from the dashboard; findings are tracked across runs (new, still present, gone), acknowledged with a
  reason (hidden while the evidence persists), and each records its source snapshot and age. The full snapshot now also takes
  the project's templates (an additive manifest field) so templates can be compared without a live read.

### 4.13 Request coordination

- **Optional `operation_id` on every create.** A repeat returns the earlier result rather than duplicating.
- **Two requests for the same character at once** (exact name, case-insensitive) are recognised as duplicates.
- **Never replay failed work.** Look at its journal, then submit only what's left.

---

## 5. Tool surface (v2)

`access` R = read, W = write. Every tool takes `project`. Every W tool works under `propose` scope by producing a proposal, which the dashboard shows as a **Markdown diff**.

| Category  | Tool                                                                                                                                                                                                                                     | Access | Notes                                                                                                                                                               |
| --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Discover  | `list_projects`                                                                                                                                                                                                                          | R      | Name, id, default flag                                                                                                                                              |
|           | `browse_repository_tree`                                                                                                                                                                                                                 | R      | Subtree by path or id, depth limit, kinds, with Scope / Reference Type / tags                                                                                       |
|           | `browse_asset_tree`                                                                                                                                                                                                                      | R      | Folders and assets                                                                                                                                                  |
|           | `search`                                                                                                                                                                                                                                 | R      | `AND`/`OR`/`NOT`, quoted phrases, `tag:`, `type:` (Reference Type), `kind:`, `under:`. Runs on the tree by default; `content: true` also uses LegendKeeper's search |
|           | `get_resource` / `get_resources`                                                                                                                                                                                                         | R      | By name or id. Unchanged data is served from the tree                                                                                                               |
|           | `list_tags`, `list_templates`, `list_calendars`, `list_assets`                                                                                                                                                                           | R      |                                                                                                                                                                     |
| Read      | `read_document`                                                                                                                                                                                                                          | R      | Markdown by default; `format: "json"`; `outline`; `section`                                                                                                         |
| Pages     | `write_page`                                                                                                                                                                                                                             | W      | `append`, `prepend`, `replace`, `replace_section`, `append_to_section`                                                                                              |
| Resources | `create_index`                                                                                                                                                                                                                           | W      | Type plus category, using the type registry and taxonomy, alphabetical placement                                                                                    |
|           | `create_resource`                                                                                                                                                                                                                        | W      | `[BSRC]`, required template, under an index                                                                                                                         |
|           | `create_bare_resource`                                                                                                                                                                                                                   | W      | No template                                                                                                                                                         |
|           | `create_many_resources`                                                                                                                                                                                                                  | W      | ≤100, nested with `key`/`parent_key`, in **one call** (verified: a parent created in the same batch works)                                                          |
|           | `create_character`                                                                                                                                                                                                                       | W      | `core` or `compact`, with the old bridge's rules (section 9)                                                                                                        |
|           | `update_resource`                                                                                                                                                                                                                        | W      | Name (keeps the prefix and re-places the page), tags add/remove, aliases, icon, banner, hidden, locked                                                              |
|           | `move_resource`                                                                                                                                                                                                                          | W      | Re-placed alphabetically                                                                                                                                            |
|           | `delete_resource`                                                                                                                                                                                                                        | W      | `confirm: true`, plus a separate `cascade: true` for children                                                                                                       |
|           | `restore_resource`                                                                                                                                                                                                                       | W      | Adds it back to the tree                                                                                                                                            |
| Documents | `create_document`                                                                                                                                                                                                                        | W      | Map, timeline or board                                                                                                                                              |
|           | `update_document`                                                                                                                                                                                                                        | W      | Settings only; blank documents and pages are refused (use `write_page`)                                                                                             |
|           | `delete_document`                                                                                                                                                                                                                        | W      |                                                                                                                                                                     |
| Facts     | `set_facts`                                                                                                                                                                                                                              | W      | `facts` (`null` removes; template order) plus optional `links` (add/remove per collection)                                                                          |
| Maps      | `create_map_feature`, `update_map_feature`, `delete_map_feature`                                                                                                                                                                         | W      | Pin, label, region, path or folder; lat/lng **or pixel** coordinates (converted using the map image bounds); link by name or id                                     |
| Timelines | `create_timeline_event`, `update_timeline_event`, `delete_timeline_event`                                                                                                                                                                | W      | The calendar engine and chronology sync                                                                                                                             |
|           | `create_timeline_lane`                                                                                                                                                                                                                   | W      |                                                                                                                                                                     |
| Assets    | `upload_image`                                                                                                                                                                                                                           | W      | Three ways in, the WebP pipeline, destination from the trees                                                                                                        |
| Restore   | `restore_snapshot`                                                                                                                                                                                                                       | W      | Page, sidebar or document                                                                                                                                           |
| Audits    | `audit_findings`  | R      | The audits' findings (v2 E2, ADR 0044): filters, paging, evidence on request; free. No agent tool runs, edits or acknowledges an audit |
| Bridge    | `bridge_info`, `bridge_budget`, `bridge_estimate`, `bridge_job_status`, `bridge_job_wait`, `bridge_job_cancel`, `bridge_errors_recent`, `bridge_journal_lookup`, `bridge_proposal_status`, `bridge_proposals_mine`, `bridge_result_page` | R/W    | Kept from v1                                                                                                                                                        |
| Guides    | `get_markdown_guide`, `get_bridge_guide`                                                                                                                                                                                                 | R      | Also published as MCP resources, with a summary in the server instructions                                                                                          |
| Fallback  | `api_read`, `api_write`                                                                                                                                                                                                                  | R / W  | The doc's `api_request`, kept split so reads can be auto-approved                                                                                                   |
| Low-level | `lk_api_*`, `lk_op_*`                                                                                                                                                                                                                    |        | **Hidden by default** (a per-profile `showLowLevelTools` setting). Final list decided in phase E                                                                    |

**B2 notes (what built differs from the table):** the asset tools (`browse_asset_tree`, `list_assets`) cover the whole asset
library, which has no AI REPOSITORY root; `get_resource` shows a sidebar property's `version` only where LegendKeeper's
`getResource` gives one (it does not; `set_facts` reads the version itself); the final visible list stays E3's decision
([ADR 0029](adr/0029-discover-and-read-tools.md)).

**C1 notes (what built differs from the table):** `write_page` has no `allowUnsupportedLoss` (unsupported blocks are
always kept; the low-level tools remain for a deliberate deletion); a page holding content LegendKeeper's write schema
has no form for is refused as `PAGE_NOT_WRITABLE`; a page-write proposal whose version changes between the approval's
check and the write becomes `conflicted` ([ADR 0031](adr/0031-write-page.md)).

**C2a notes (what built differs from the table):** `set_facts` takes a value as plain text, or `{ "markdown": "…" }` for
inline Markdown (so text with an asterisk is never read as Markdown by accident); a key that occurs twice in the
property, or a link collection title that occurs twice, is refused rather than guessed; a link removal matches every
item of the page unless a document is named; the job holds the page's lock from its first step to its last (a
job-level lock), with the bridge's own check and verify steps; the If-Match token is the one `listPropertyRows` gives,
whatever `listProperties` carries ([ADR 0032](adr/0032-set-facts-and-canon.md)).

**C2b notes (what built differs from the table):** a rename re-places the page with a `moveResource` in the same job,
not the same write (`updateResource` takes no place); `create_resource` refuses a character type's Core or Compact
template (use `create_character`) and an Index template (use `create_index`); `create_many_resources` sends pages
without a template in `createManyResources` calls and each page from a template as its own write (`createManyResources`
takes no template), parents first; facts on a page the same job creates are bound to the copy's ids inside the job (a
`copy` check, `bindIds`); `restore_resource` takes the deleted page's id; `update_document` refuses page and blank
documents; `delete_document` refuses a page's last document and its only page document; deleting an Authoritative page
is a `delete` canon rule; the character page names default to `{name} - Character Core` and
`{name} - Character Reference` ([ADR 0034](adr/0034-resources-documents-characters.md)).

**C2c notes (decided by the owner on 10 November 2026; built in C2c, [ADR 0035](adr/0035-page-lifecycle.md)):** three
lifecycle states, each a prefix, a Status, a status tag and a place; new pages Working by default (a change from C2b);
four lifecycle tools, always canonical; every other route to a lifecycle change refused by an engine guard; a permanent
lifecycle record that `unarchive_page` and `promote_page` read; related pages from a link index refreshed by a paced
`link-sweep` maintenance job; two recommended, switchable canon rules (deleting a `[BARC]` page; deleting a map,
timeline or board of an Authoritative page). An index has no lifecycle state and gets no Status any more; the
`agentDefaultStatus` setting is superseded by the lifecycle settings.

**Owner decisions of 11 November 2026** (decided; built in C2d, [ADR 0037](adr/0037-whole-set-lifecycle-and-page-scoped-ids.md)):

- **Subtree archiving is wanted.** Archiving a whole character (its index, its Core and its specialist pages) needs **one
  canonical approval for the set**, with the index archived too. C2c refuses a page with pages under it, and that
  refusal stands until session **C2d, "Subtree lifecycle"**, is built (row below; it closes the open question in
  [ADR 0035](adr/0035-page-lifecycle.md)).
- **Related pages stay listed only by `archive_page` and `move_to_working`**, the two tools that take a page out of
  canon. `unarchive_page` and `promote_page` do not list them.
- **No legacy lifecycle-inconsistent pages exist on Arkona.** The owner fixed them by hand before C2c, so no "adopt" tool
  is needed. The lifecycle-consistency audit (E2) stays as a safety net and still never fixes; the earlier worry about
  legacy pages with no tool path does not arise on Arkona.
- **Bulk "Accept selected as canon"** on the Proposals page: each canonical proposal is still accepted on its own, in
  order, with its own audit row ([ADR 0032](adr/0032-set-facts-and-canon.md), the note on bulk). C2d's one approval for
  a set is a different thing: a single proposal that covers the whole subtree.

**CR notes (the mid-point review, 11 November 2026; [CR-2026-11](reviews/CR-2026-11.md)):** the guards now hold on every
route the review found (no rule changed); one addition is proposed to the owner and implemented as the safe option: a
page made `[BSRC]` by a raw create or rename is a canonical proposal, as an Authoritative create through the tools is
([ADR 0036](adr/0036-cr-2026-11-owner-decisions.md) decision 1). A Status is plain text (a page mention is refused), and
`[INDEX] Working` and `[INDEX] Archived` are changed only by hand. **Before D1 and D2:** decide whether emptying a map,
timeline or board of an Authoritative page (feature, event, lane and shape deletes) is canon (ADR 0036 decision 6;
**decided by the owner on 11 November 2026: option (a)**: adding, changing or deleting timeline events, lanes, map
features and board shapes on an Authoritative page are ordinary edits, not canon-gated, just as `write_page` content is
not; only deleting a whole map, timeline or board document of an Authoritative page is canonical); D1's timeline tools
should read a lane's events before deleting it (its journal pre-image has the lane only; **done in D1, on every
route**). **Before E5:**
the owner runs the sandbox assumptions check and sends back any FAIL.

**C2d notes (built 11 November 2026; [ADR 0037](adr/0037-whole-set-lifecycle-and-page-scoped-ids.md), ADR 0036
decisions 1 to 5 and 7 accepted, migration 1750):** the four lifecycle tools take `subtree: true` (a page and every page
beneath it, at most 100, as one canonical proposal; the set stays together, its root moving as a group; content pages by
their own previous state, indexes with their status tag and a note but no Status); `archive_page` takes a set that is
wholly Authoritative or wholly Working (the owner's live check archives a set just moved to Working), and a mixed set is
refused; an approval covers only the pages it listed (cascades, copies with children and sets are listed at capture and
again at approval and in the lock); the status tags are guarded (a per-project canon rule); the canon rules and the
lifecycle settings need re-authentication to save; ids below a page are keyed by the page (LegendKeeper reuses a
template's ids in its copies); row values are trimmed of leading and trailing breaks as LegendKeeper trims them; the
sandbox command runs as `lkbridge` without the workaround.

**D1 notes (what built differs from the table; [ADR 0038](adr/0038-calendar-engine-and-chronology-sync.md)):**
`calendar_date` (R) is added: a date in any form, minutes or a KCY, answered by the calendar engine with no request while
the calendar is cached. The chronology's documents, calendar and each age's lane and Main row are found by naming
convention and confirmed by the owner on the dashboard (as C2c confirms the lifecycle indexes), with how the tables
write dates and KCY values learned from the real rows; until then the timeline tools refuse. `create_timeline_event`,
`update_timeline_event` and `delete_timeline_event` take `date`, `name` (timeline) and `description` (table); update and
delete name the event by its date with its description or name, or by its row or event id, and refuse a row and event
that have drifted apart. Each is ONE job holding the locks of every document it touches (`holdDocuments`, sorted), whose
in-lock check decides the row's place and the new count (`bindBody`); chronology proposals are judged by that check, not
by document versions (`judgedInLock`). `create_timeline_lane` refuses the chronology's age timelines. A `chronology-check`
maintenance job (weekly, P3) and a dashboard button report drift; they never repair. Migration 1800.

**D1.1 notes (built 11 November 2026; [ADR 0039](adr/0039-date-styles-timeline-repair-and-etag-versions.md); no
migration), after the owner's full sandbox run:** two date styles (LegendKeeper writes a year with no thousands
separator on events, the tables with one; D1's open guess is settled and corrected); `sync_timeline_event` (W), the
repair of timeline drift with the table as the authority (never the table, never the Main count); the check's own
`date_mismatch` finding and four-pass pairing; the dashboard's **Propose a fix** (one proposal per finding, approved as
normal); and a row write's **ETag** as its new version for the next chained If-Match (B12, B13, D25), behind the project
setting `useEtagVersions` (default on) until the owner's next sandbox run confirms it. **Before E5:** run
`chronology-check` on Arkona and propose fixes for what it finds, before the move is called done.

**E6 "Chronology II" notes (built 16 November 2026; [ADR 0048](adr/0048-chronology-ii.md); migration `2700`), after
Arkona's first checks; also called v3 F1:** qualified dates (`c. 4A 563; exact date unresolved`, `After X and before Y, …`) read by their
anchor for pairing, events and the KCY check, never rewritten and never used for ordering (25 of the owner's 26 example
forms read; relative offsets stay unreadable with the reason); an unreadable row reported once; scored pairing with the
Divan Heirage guard and `pairedBy` shown; a fix that turns a range into a single date needs a confirmation; the
table-only mark (per row, audited, holds while the row is unchanged); "Propose a fix" for an event without a row
(deleted, only the event, naming the nearest rows) and `delete_timeline_event` with `orphan: true`; low-level proposals
named (page, document, entity). The forms: [chronology.md](archive/chronology.md).

**D2 notes (built 12 November 2026; [ADR 0040](adr/0040-map-feature-tools.md); no migration; what built differs from the table):**
`create_map_feature`, `update_map_feature` and `delete_map_feature` take `page` plus `document` (optional when the page has one
map) and coordinates as `latlng` **or** `pixel` (never both; a region takes `points` or `polygons`, a path `points`; pixels
count from the image's top-left corner and are converted with the map's live image, read inside the job, by the schema's own
formula, checked against the SDK's and the app's frame at 10,000 random sizes); pixels are refused on a legacy tiled map and on
a map with no image, and outside the image unless `allowOutside`. LegendKeeper does not version features, so the compare-and-swap
inside the lock is a content check (`bridge.expect` kind `map`, registered map checkers, `bridge.verify` kind `mapChecked`) that
judges the plan's resolved request against the map as it is then and works out the body to send from it (the converted
coordinates, the rank between the real neighbours: `bindBody`). Features go at the end of their parent or `after` / `before` a
named sibling (never sorted alphabetically); `link` is a page by name or id (optionally a document), checked live, with an
ambiguous name refused with each candidate and `link: null` clearing it; `folder` by name or id, ambiguity refused;
`folder: null` moves to the top level (sent as `parentId: ""`: LegendKeeper refuses `null`, ADR 0040 notes, 12 November 2026). Deleting a folder does not delete its features in LegendKeeper, so a folder
that holds features needs `cascade: true`, which deletes them deepest first as one job, lists everything removed and keeps every
removed feature in full in the journal; a stopped cascade is resumed by asking again, never replayed (no record table: one
document, atomic writes). Feature edits are ordinary edits on an Authoritative page (ADR 0036 decision 6, option (a)); only
deleting the whole map document is canonical. `update_document` now sets a map's image from an asset by id or name (blank
documents become maps; a replacement with a different pixel size warns how many features will sit over different pixels and
moves nothing, and **needs `confirm: true` when features would shift**: refused without it, the proposal's approval counts as the confirmation under `propose`); `read_document` on a map adds the image's width, height and bounds and each position in pixels (long point
lists summarised unless `detail: "full"`; a map costs 2 reads). Measured: a create or update 5 reads and 1 write, a delete of
one feature 6 and 1, a cascade of 6 features 11 and 6, setting an image 7 and 1.

**E3 notes (built 14 November 2026; [ADR 0045](adr/0045-tool-review-and-the-tool-call-log.md), migration 2400; what built differs from the table):**
no tool was added, renamed, merged or hidden: the final visible list stays as B2 left it (61 tools in a `propose` or `write`
profile, 28 in a `read` profile) until the owner answers the proposals in [reviews/E3-tools.md](reviews/E3-tools.md) section 3.2
(merge `get_resources`, `bridge_proposals_mine` and `bridge_job_wait` into their siblings; hide `lk_upload_image` and
`create_bare_resource`, which is cosmetic as ADR 0029 says; relabel the checkbox). The descriptions, the guides, the server
instructions and the refusals' wording changed; the dashboard gained the **Tool calls** page (the one new thing an agent
cannot see or reach).

**E3b notes (built 15 November 2026; [ADR 0045](adr/0045-tool-review-and-the-tool-call-log.md) "E3b"; what built differs from the E3 notes above):** the proposals in the review were answered and applied (the list above is now 56 tools in a `propose` or `write` profile and 25 in a `read` profile, 61 and 28 with "Show low-level and rarely used tools"); three tool names were retired for one release (`get_resources`, `bridge_proposals_mine`, `bridge_job_wait` answer `TOOL_RENAMED`); the guides match a section loosely; the Tool calls page gained the write-without-a-base-version flag and the Evaluation panel. **E5 reruns the core evaluation on Arkona's read-only tasks after the move.**

**E4 notes (15 November 2026; [E4-2026-11](reviews/E4-2026-11.md), [ADR 0046](adr/0046-e4-owner-decisions.md); what changed for agents):**
`write_page` writes a page with an inline icon block by block (`blockwise` in the answer; only an edit of the icon paragraph
itself is `PAGE_NOT_WRITABLE`), and a restore of such a page does too; promoting one Core while other pages are under its
index is refused (`SET_HAS_OTHER_PAGES`: use `subtree: true`); a restore of a page the bridge has no record of deleting is
refused by the lifecycle guard while lifecycle indexes are confirmed; footnotes are refused (`UNSUPPORTED_MARKDOWN`);
`update_resource` and the lifecycle tools report a tag or name edited meanwhile as a conflict instead of overwriting it.
**Before E5:** the review's section 8 checklist.

**Note for ChatGPT:** after the tools change, open ChatGPT's **Plugins** page, open the bridge, and use **Refresh**. ChatGPT keeps its own copy of the tool list.

---

## 6. Phases and sessions

```
Phase 0 ── spike (verify assumptions on the test world)
Phase A ── A1 multi-project ──► A2 repository tree ──► A3 registry, resolution, ordering
                                        └───────────► A4 asset tree
Phase B ── B1 Markdown converter (library; starts alongside A1) ──► B2 Discover and Read tools (after A3)
Phase C ── C1 write_page ──► C2a facts, links and canon ──► C2b resources, documents, characters ──► C2c page lifecycle ──► CR mid-point review ──► C2d subtree lifecycle (alongside D1)
Phase D ── D1 calendar and chronology   D2 maps   D3 image pipeline   (in parallel, after CR)
Phase E ── E1a snapshots and restore ─► E1b Drive copy ─► E2 audits ─► E3 tool review and guides ─► E3b owner's evaluation results ─► E4 independent hardening ─► E5 Arkona go-live
```

| #      | Session                                                                                                                                                                                                                                                                                                                                                                  | Model · effort       | Depends on              | Why this level                                                                                                                             |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------- | ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| **0**  | **Spike:** a server script that checks on the test world: whether a `createMany` parent created in the same batch works; LegendKeeper's search cap; whether assets can be downloaded (for backups); formatted start text on events; whether pixel and lat/lng map coordinates match the map bounds; and a dump of one age table's blocks and the Main page's index table | Sonnet 5.5 · medium  | —                       | Small and exploratory; its results settle the "to verify" items                                                                            |
| **A1** | **Multiple projects:** registry, a governor per project, the `project` argument on all tools, `project_id` migrations, dashboard project switcher, sandbox retirement, the explicit-project rule for writes                                                                                                                                                              | **Opus 5.5 · xhigh** | 0                       | Touches every layer and every table; a mistake here mixes up projects (raised to xhigh on Max)                                             |
| **A2** | **Repository tree:** build, updates after writes, hourly sweep, daily check and its report, dashboard page                                                                                                                                                                                                                                                               | Opus 5.5 · high      | A1                      | The foundation every tool trusts; correctness under concurrent writes matters                                                              |
| **A3** | **Type registry, taxonomy seeding, name resolution and ordering**, extending the Repository Mappings page                                                                                                                                                                                                                                                                | Opus 5.5 · high      | A2                      | Every write tool trusts its name resolution and placement; it must also grow into recipes (raised to Opus on Max)                          |
| **A4** | **Asset tree:** inventory, refresh, placement rules                                                                                                                                                                                                                                                                                                                      | Sonnet 5.5 · medium  | A2 (alongside A3)       | A smaller version of A2                                                                                                                    |
| **B1** | **Markdown converter library:** both directions, keep regions, block matching, sections, editor-limit checks, fuzz tests, real-page fixtures, round-trip server script                                                                                                                                                                                                   | **Opus 5.5 · xhigh** | — (starts alongside A1) | The riskiest piece for your data; exact round trips are hard                                                                               |
| **B2** | **Discover and Read tools,** guides, hiding low-level tools by default                                                                                                                                                                                                                                                                                                   | Sonnet 5.5 · high    | A3, A4, B1              | Mostly assembly on top of the services                                                                                                     |
| **C1** | **`write_page`:** modes, sections, keep-region refusals, version conflicts with retry when the section is unchanged, Markdown-diff proposals                                                                                                                                                                                                                             | **Opus 5.5 · xhigh** | B2                      | The main way agents will change your pages                                                                                                 |
| **C2a** | **`set_facts` and the protected canonical facts,** plus the proposal and job groundwork for multi-page operations: high-level operation lists, ids minted at capture, the page-level summary, the generic verify step (ADR 0032)                                                                                                                                         | **Opus 5.5 · xhigh** | C1                      | The first multi-write tool, and the guard that keeps canon in the owner's hands on every write path                                        |
| **C2b** | **Resource, document and character tools,** including `operation_id` and duplicate detection, built on C2a's groundwork and calling its canonical guard. **Built (10 November 2026, ADR 0034, migration 1500):** the twelve tools; one job or one proposal each, ids minted at capture, the page-level summary first; placement in the same write; Status `Working`; the template recorded in the tree at once; every write verified (pages by their parent's listing); `operation_id` and `DUPLICATE_REQUEST`; failed work reported, never replayed; deleting Authoritative pages as protected canon; `factsVersion` and `baseFactsVersion`; mentions of a character's pages to its Core, Reference, then index | **Opus 5.5 · xhigh** | C2a                     | Many writes with placement, taxonomy and guards; multi-page proposals with ids minted at capture                                           |
| **C2c** | **The page lifecycle** (added and decided by the owner on 10 November 2026): Authoritative `[BSRC]`, Working `[BWRK]` and Archived `[BARC]` pages; `status` on the creation tools (Working by default); `archive_page`, `unarchive_page`, `move_to_working` and `promote_page`, always with the owner's canonical approval; the lifecycle guard on every write path; the lifecycle record; related pages from a link index and its paced sweep. **Built (10 November 2026, ADR 0035, migration 1600)** | **Opus 5.5 · xhigh** | C2b | Moves canon in and out of the owner's hands; every side route must be closed |
| **CR** | **Mid-point independent review of the write layer** (C1, C2a, C2b and C2c): a fresh session that trusts no earlier report, reviews `write_page`, the proposal path, the version checks inside the lock, protected facts, the lifecycle guard and tools, and the verify step, then fixes what it finds, before phase D builds on them. **Done (11 November 2026, [CR-2026-11](reviews/CR-2026-11.md)):** 18 findings, all fixed with failing-first tests: 8 critical (side routes past the canon and lifecycle guards: a caller's If-Match skipping the in-lock check, `continue` batches blinding the entry check, cascade deletes judged from a stale tree, template copies with children, a Status written as a page mention, moves judged from the tree, the lifecycle indexes themselves unprotected, template copies half judged; and `unsupported` sidebar properties deletable), 6 high, 3 medium, 1 low. Lifecycle jobs 4 reads cheaper. 28 mock-only assumptions listed, each with an opt-in sandbox check for the owner to run (`npm run test:sandbox -- assumptions`). Owner decisions in [ADR 0036](adr/0036-cr-2026-11-owner-decisions.md) (proposed) | **Opus 5.5 · xhigh** | C2b, C2c                | The write layer is where data could be lost; catching problems before D, E and the setting packs build on it is far cheaper (added on Max) |
| **C2d** | **Subtree lifecycle** (decided by the owner on 11 November 2026): archive a whole character as one operation, its index, Core and specialist pages together with the index archived too, under **one canonical approval for the set** (one proposal listing every page; every check runs again at execution; a part-way stop is resumed, never replayed, as in C2c); the matching `unarchive_page` and `move_to_working` for the set, if the owner wants them (to be settled at the start of the session, with an ADR); related pages stay listed only by `archive_page` and `move_to_working`. **Built (11 November 2026, ADR 0037, migration 1750):** `subtree: true` on all four tools (the owner wanted all four); the set stays together (its root moves as a group, alphabetically; nothing beneath it moves); content pages by their own previous state, indexes keep `[INDEX]` with no Status, change their status tag and get a note on archiving (a proposed default wording, a lifecycle setting); at most 100 pages, mixed, inconsistent or unclassified sets refused page by page; one job holding every page's lock in sorted order; a set record plus each page's own record; resume by calling the same tool on the root; related pages for every page without the set's own links. With it: ADR 0036 decisions 4 (re-authentication for the canon rules and lifecycle settings), 5 (an approval covers only the pages it listed, every tool) and 7 (the status tags guarded, a per-project rule); the sandbox run's A1 (ids keyed by page, `factsVersion` `fv2_`) and B16 (row values trimmed of leading and trailing breaks); the sandbox harness runs as `lkbridge` (`--configLoader runner`, no file caches, no master-key warnings). Measured: a 4-page set 20 reads to plan, 50 reads and 19 writes to run; a 10-page set 56 reads, then 134 reads and 61 writes. 2,739 tests | Opus 5.5 · high | C2c, CR | Builds on the lifecycle guard and record; a set must move as one or not at all, but the design is settled by C2c. **Can run alongside D1** (it touches the lifecycle tools and the guard; D1 touches the calendar and timelines) |
| **C2d.1** | **Working sets built one page at a time, and moves within a lifecycle area** (decided by the owner on 12 November 2026, after the live test of a Working character with a Core and two specialist pages). **Built (12 November 2026, notes in [ADR 0035](adr/0035-page-lifecycle.md) and [ADR 0037](adr/0037-whole-set-lifecycle-and-page-scoped-ids.md), no migration, no ADR of its own: no decision is changed):** single creates follow the batch rule: `create_resource` and `create_bare_resource` with `status: "working"` take a `parent` that is `[INDEX] Working` (the default) or an `[INDEX]` page inside a Working set (a character's own index, or any index within a Working set kept together), placed alphabetically among its children, any other parent `WORKING_PARENT` naming the allowed ones, nothing under a `[BWRK]` page (`create_many_resources` and `create_character` agree); `move_resource` within the Working area and within the Archived area is an ordinary move (no lifecycle change, no canonical approval; prefix, Status and tags unchanged; an archived set's `[INDEX]` moves with its pages), the lifecycle guard still refusing a move into or out of either area and between the two; each page's record keeps its original previous place, so `unarchive_page` still returns it to where it came from (and a Working page returns to the Working set's index it came from, else `[INDEX] Working`); the set promotion's plan and dry run list `outsiders` (same subject, flat under `[INDEX] Working`) and suggest `move_resource` first; the bridge guide, tool descriptions and tools.md explain how to build a Working character (`create_character` Working, then `create_resource` Working with `parent` = its index). The status-tag, canon and decision-5 guards are unchanged | Opus 5.5 · high | C2d | A placement rule that two tool families disagreed on, and a promotion that must not be approved part-way by accident |
| **D1** | **Calendar engine and chronology sync,** plus the timeline tools. **Built (11 November 2026, ADR 0038, migration 1800):** the engine from the calendar definition alone (months every N years, leap rules, year 0, the negative era, all three reset modes, the format templates) matches LegendKeeper on all 330 oracle events (start, end, detail, shape, formatted text, parsed date) and round-trips 10,000 random dates per calendar in every form and era; `calendar_date`; the chronology found by name and confirmed by the owner, with the tables' writing style learned from the rows; `create_timeline_event`, `update_timeline_event` (moves between ages) and `delete_timeline_event` as one job over three documents (five for a move), place and count decided inside the lock, block-level writes, resume never replay; `create_timeline_lane`; the lane-delete pre-image with its events on every route; the `chronology-check` job and dashboard page; owner decision 6 recorded (option (a)); an opt-in read-only sandbox test over every age for the owner to run (`deploy/sandbox-test.sh --project test -- chronology`) | Opus 5.5 · high      | C2b                     | Date arithmetic, plus a three-part write that must stay consistent                                                                         |
| **D1.1** | **Chronology follow-up after the owner's sandbox run** (11 November 2026). **Built (11 November 2026, ADR 0039, no migration):** two date styles named wherever text is produced or compared (LegendKeeper's, with no thousands separator in a year, for events; the table's, with the separators, for table Date and KCY cells; `calendar_date` returns `formatted` and `tableFormatted` and reads either); `sync_timeline_event` (W): creates a row's missing event or corrects the paired event's minutes, `detail`, shape and `uri`, the table being the authority, one job or one proposal with the compare-and-swap inside the lock (including a row assertion), `dryRun`, verify, the journal and resume; the check's `date_mismatch` finding and four-pass pairing; the dashboard's "Propose a fix"; a row write's `ETag` as the next chained If-Match behind `useEtagVersions` (default on), with B12 extended to assert both that the ETag equals the next read's version and that LegendKeeper accepts it as If-Match. Measured: `set_facts` two facts 4 reads (6 without the ETag), `archive_page` 4 reads fewer, `unarchive_page` 3, `promote_page` 2 | Opus 5.5 · high | D1 | A repair that must never touch the authority, and a version taken from a header |
| **D2** | **Map tools,** including pixel coordinates. **Built (12 November 2026, ADR 0040, no migration):** `create_map_feature`, `update_map_feature`, `delete_map_feature` (latlng or pixel, never both, converted with the live image inside the job; pixels refused on a legacy tiled map and outside the image unless `allowOutside`; link by name or id with ambiguity refused and `link: null` to clear; folders by name or id; placement at the end or `after` / `before`, the rank worked out between the real neighbours; styles checked against the schema; `cascade` deletes a folder's features deepest first and journals every one in full), one job or one proposal each with the compare-and-swap inside the lock (features carry no version), verify, `operation_id`, resume by asking again; `update_document` sets a map's image by asset id or name (blanks become maps; a different pixel size with features needs `confirm: true` and warns, never moves anything); `read_document` shows the frame and pixel positions. Feature edits ordinary (decision 6 (a)). 127 map tests against a mock map world, including the 10,000-run conversion property; an opt-in sandbox test for the owner (`deploy/sandbox-test.sh --project test -- maps`), written and dry-run against the mock, not run | Sonnet 5.5 · medium  | C2b                     | Straightforward                                                                                                                            |
| **D3** | **Image pipeline:** three ways in, the single-use endpoint, WebP, destinations. **Built (12 November 2026, [ADR 0041](adr/0041-image-pipeline.md), migration 1950):** four ways in (`data_base64`, `url`, `upload_id` from `prepare_image_upload` and `POST /uploads/<id>`, `staged_id`); sharp 0.35.5 (WebP q90, orientation applied, metadata dropped, alpha and animation kept, WebP byte for byte; magic bytes, byte, pixel and frame caps; one conversion at a time); the stored bytes verified by SHA-256; deduplication by the original's hash; destinations by section 9's rules with the taxonomy's asset folder names; **staging** (hidden in a staging folder; at scope `propose` uploads are staged and the placement is the proposal, so a proposal holds no bytes); the dashboard's Staging page; **asset deletes keep their bytes** on every route (E1 reuses the store) | Opus 5.5 · high      | C2b, A4                 | A new public endpoint that must be secure                                                                                                  |
| **E1a** | **Snapshots, restore tools, rehearsal** (E1 split, 12 November 2026). **Built (12 November 2026, [ADR 0042](adr/0042-snapshots-restore-rehearsal.md), migration 2000):** a content-addressed store (`/var/lib/lk-bridge/snapshots`: `objects/<sha256>.gz`, `manifests/<project>/<id>.json.gz`, write-once; **its layout is E1b's contract**), D3's kept bytes merged into it; manifests on disk, indexed in the database; full snapshots (weekly as first built; **nightly since 13 November 2026**, ADR 0042 decision 4: P3, resumable, the asset library with every image's bytes; 2.24 reads a page against the mock), change snapshots after every bridge write (0 to 4 reads, reusing the verify read), a daily changed-pages pass **built, then removed on 13 November 2026 because LegendKeeper's `updatedAt` does not track content (the owner's sandbox run)**; retention (every full for 30 days, then one a week for 8 weeks; 30 days of change snapshots) and a collector; verify with findings and partial snapshots; a disk check against `SNAPSHOT_MIN_FREE_GB` (10 GB); `list_snapshots`, `snapshot_diff`, `restore_snapshot` (**always a proposal**, every scope; undelete or recreate with original or new ids; images back as new assets with references updated when the owner ticks it; the canon, lifecycle and decision-5 guards; what cannot be restored is listed); the rehearsal into a sandbox project's throwaway root (sampled or full, compared exactly, never into its source); the Snapshots page with the database copies' age; the opt-in sandbox check | Opus 5.5 · high      | C2b, D3                 | Backups only matter if restores are right (raised to Opus on Max)                                                                          |
| **E1b** | **The encrypted Google Drive copy** of the snapshot store (as it is: `objects/` before `manifests/`, ADR 0042) and of the nightly database copies, with rclone; the Google Drive connection made **through the dashboard** (Google's sign-in flow), with its token kept in the encrypted secret store (OPS2, ADR 0028), rather than by configuring rclone by hand; a **download-and-verify drill** (every object checked against its name). **Built (13 November 2026, [ADR 0043](adr/0043-google-drive-offsite-copy.md), migration 2200):** the owner's own Google app (Audience External and **published**, scope `drive.file` only, a Web application client; [drive-setup.md](drive-setup.md)); the sign-in on the dashboard's **Off-site copy** page (PKCE S256, a `state` bound to the session, 10 minutes, once; `access_type=offline`, `prompt=consent`; the account named by `about.get`); the client, refresh token and rclone crypt keys (generated and shown once, confirmed by their last characters, or the owner's own; names encrypted) in the secret store; re-authentication for every sensitive action; a broken sign-in or a last good copy older than 2 days red on the Overview; a **separate runner** (`lk-bridge-offsite.service`, `.timer` every quarter hour with the schedule in the database, `.path` for Copy now, Verify now and after each nightly full snapshot; idle priority, 768 MB ceiling; installed by `deploy.sh --update-self`): objects, then manifests (older than the run), then removed objects, then the database copies, `--backup-dir` into `deleted/<date>` purged after 30 days, a 0600 temporary config always removed; rclone's current release (1.60 minimum, refused otherwise); a **verify** (every manifest, 1% of objects or at least 50 re-hashed, the newest database copy through `integrity_check`) monthly and on demand; `offsite-restore.sh` for the disaster recovery's pull-and-check; a key or folder change starts a new folder, the old kept until deleted | Opus 5.5 · high      | E1a                     | An off-server copy nobody has restored is not a backup                                                                                     |
| **E2** | **Audits:** rules, the new checks, findings view. **Added by C2b (10 November 2026):** a check for paragraphs with embedded line breaks (32 on the test world, kept as keep regions, ADR 0031 decision 12) and one for pages holding inline icons (which `write_page` cannot write back). **Added by C2c (10 November 2026):** a **lifecycle-consistency audit**: every page's prefix, Status, status tag and location agree (`[BSRC]` / Authoritative / CANON / normal place; `[BWRK]` / Working / Working / directly under `[INDEX] Working`; `[BARC]` / Archived / Archived / directly under `[INDEX] Archived`), and an incomplete lifecycle record is reported; **added by C2d (11 November 2026), the one exception to "directly under", a whole set kept together: under an archived set's index (any `[INDEX]` page under `[INDEX] Archived`) every content page is `[BARC]`; under a Working set's index (any `[INDEX]` under `[INDEX] Working`) every content page is `[BWRK]`; a set's indexes carry the set's status tag and no Status; an incomplete set record is reported with its pages;** it reports and never fixes (the lifecycle tools refuse an inconsistent page with `LIFECYCLE_INCONSISTENT`, and legacy pages such as a `[BSRC]` page with Status Working have no tool path until the owner makes them agree; **on Arkona there are none: the owner confirmed on 11 November 2026 that they fixed them by hand before C2c, so no "adopt" tool is needed**). **Built (13 November 2026, [ADR 0044](adr/0044-audits.md), migration 2300; nothing run against a live system, the sandbox test written and dry-run against the mock, not run):** audits read the newest complete full snapshot plus later change snapshots and **never LegendKeeper** (0 requests per run, tested); they run after each nightly full snapshot, from the dashboard and from the off-by-default `audit-run` job; every finding records its source snapshot and age, a stale snapshot is flagged, and findings are tracked across runs (new, still present with "first seen", gone with when) and can be acknowledged with a reason (hidden while the evidence persists, back when it changes; nothing pre-acknowledged). **Rules** per project on the dashboard (re-authentication, audited; selectors Reference Type, registry type and role, name prefix, ancestor name, kind; seeded from the registry), the old bridge's codes with their meanings, the tag-definition source chosen on the dashboard. **Checks:** template and tag rules; internal references (`missing_target`, `deleted_target`, `inaccessible_target` kept distinct from the bridge's own knowledge, `canon_refers_to_archived`); unclassified pages; ordering (reported, never moved); taxonomy drift on the snapshot with the registry's own drift walk; fact consistency (Kamigawa Miyuki and Mehrana al-Khalid, Founder are found); lifecycle consistency with C2d's set exception, incomplete lifecycle and set records with their pages (never fixed); keep-region health (line-break paragraphs, inline-icon pages, `unsupported` counts, collection blocks); D1's chronology findings folded in as their own category. **"Propose a fix"** (re-read live, one ordinary proposal through the existing machinery with every guard, the owner approves): a paragraph split block by block (`insertBlock` first, then `replaceBlock`, so a refused write loses nothing; compare-and-swap inside the lock; works beside inline icons), `set_facts` only when the value is unambiguous, `move_resource` under the same parent, an additive tag fix, and D1.1's `sync_timeline_event`; an optional **Re-check now**. The full snapshot now also takes the templates (an additive manifest field, about 35 reads a night). MCP: `audit_findings` (R). On the mock world (59 pages): 95 findings, none of them from a request; by category: rules 15 info, templates 55 info, unclassified 1, ordering 2, facts 1, lifecycle 19 errors (the mock's pages carry no Status or status tag), keep regions 2 info. 3,437 tests | Sonnet 5.5 · medium  | A3, D1                  | Read-only, rule-driven                                                                                                                     |
| **E3** | **Tool review (with you):** final visible tool list, descriptions, both guides, the server instructions, a check that ChatGPT and Claude each pick the right tool. **Built (14 November 2026, [ADR 0045](adr/0045-tool-review-and-the-tool-call-log.md), migration 2400; nothing run against a live system, the owner's bridge connector never called):** the surface measured as each client receives it (`scripts/tool-surface.ts`: a `propose` or `write` profile 61 tools, about 36,500 tokens at the start and 31,000 now; a `read` profile 28 tools, about 9,100); every tool description rewritten in one shape (what it does, when to use it and what instead, scope behaviour, cost line, the mistake to avoid) and the repeated argument texts shortened; the bridge guide restructured around tasks with "How to decide" first (read by `section`); the Markdown guide corrected against the converter; the server instructions made the ten-line version of the guide; refusals that named no next step now name one (no code or behaviour changed); the dashboard's **Tool calls** page (which tools each connection called, arguments as names and sizes, outcome, duration, budget used; 7 days by default, a setting; owner only; recorded at the SDK's `tools/call` handler so invented arguments and unknown tools are in it); [reviews/E3-tools.md](reviews/E3-tools.md) with the inventory and a table of **proposed** changes for the owner (merge `get_resources`, `bridge_proposals_mine`, `bridge_job_wait` into their siblings; hide `lk_upload_image` and `create_bare_resource`; relabel the checkbox; decide on requiring `baseVersion` / `baseFactsVersion` after the evaluation), none applied; [reviews/E3-evaluation.md](reviews/E3-evaluation.md), 30 scenarios on test-world pages only, for the owner to run in both assistants | Sonnet 5.5 · high | All of the above | Mostly wording and judgement; you take part |
| **E3b** | **Apply the owner's evaluation results.** **Built (15 November 2026, [ADR 0045](adr/0045-tool-review-and-the-tool-call-log.md) section "E3b", migration `2500`; nothing run against a live system, the owner's bridge connector never called).** The owner ran scenarios 1 to 8 in both assistants and then a shortlist; **every run ended right** ([reviews/E3-results.md](reviews/E3-results.md)). **The owner's answers on the review's proposals** ([reviews/E3-tools.md](reviews/E3-tools.md) section 3.2): P1 to P6 applied (`get_resources`, `bridge_proposals_mine` and `bridge_job_wait` merged into `get_resource` (`resources`), `bridge_proposal_status` (no `proposalId` lists yours) and `bridge_job_status` (`wait_seconds`), the old names answering `TOOL_RENAMED` "renamed to …" for one release and never listed; `lk_upload_image` and `create_bare_resource` hidden by default; the checkbox now "Show low-level and rarely used tools"); P7, P8, P10 and P11 not applied; P9 not applied (agents passed `baseVersion` and `baseFactsVersion` every time, and conflict recovery worked): **instead** the Tool calls page flags and filters "write without a base version" so the owner can see whether it ever happens. A `propose` or `write` profile now sees 56 tools (61 before), a `read` profile 25 (28). **Fixes for the patterns:** both guides match a section loosely (case, punctuation, key words, synonyms, the which-tool table's labels; one clear match, several candidates, or every exact name), and "How to decide" lists the exact names; `AMBIGUOUS` for one character's pages lists the roles and says where the facts live, and `get_resource` on a character's `[INDEX]` names the Core with its id (Claude read the index first in scenarios 5, 9 and 11); `upload_image` with `for_page` now works for a Working, Archived or specialist page (the race read from the character's Race / Species fact, from the tree or one live read) and otherwise says exactly what to pass (scenario 21). **The evaluation helper:** the scenarios are data ([reviews/scenarios.json](reviews/scenarios.json)), and the Tool calls page has an Evaluation panel (choose core or all and ChatGPT or Claude, copy each prompt, Start, paste into a fresh chat, Done; the bridge attributes that assistant's tool calls between Start and Done; an auto-grade hint; the owner's one-click Right, Partly or Wrong; saved runs; a results table to copy in the owner's format; compare two runs), owner only. The one finding left for E4: the converter reads `[^1]` with a definition as a link, with no warning. **E5 reruns the core evaluation on Arkona's read-only tasks after the move** (the helper makes it a one-sitting job) | Sonnet 5.5 · medium | E3, the owner's run | Small, driven by the data the Tool calls page and the results give |
| **E4** | **Independent hardening review:** a fresh session that trusts no earlier report. **Added by C2b (10 November 2026):** a block-by-block fallback for `write_page` on pages holding content the API cannot write back, such as inline icons (`PAGE_NOT_WRITABLE` today). Tested on 10 November: `insertBlock`, `replaceBlock` and `deleteBlock` work beside an icon paragraph; `deleteBlock` returns no new version; the fallback is not atomic, so it needs journal-based undo. **Done (15 November 2026, [E4-2026-11](reviews/E4-2026-11.md), [ADR 0046](adr/0046-e4-owner-decisions.md) proposed, no migration; nothing run against a live system):** four independent reviewers (public surface, guards, data and restores, failure and budgets) and the session's own concurrency tests: **27 findings, 26 fixed** with failing-first tests (3 critical: `restoreResource` never judged by the lifecycle guard; promoting one Core dragging unlisted Working pages into canon; verify and retention deleting every full snapshot after one repaired object; 14 high, 6 medium, 4 low), one open (finishing a stopped recreate); CR's fixes re-checked and holding. Built: block-by-block `write_page` and restores beside inline icons (in-lock content check, chained If-Match from the ETag, verify, automatic undo only when the page is exactly as a stopped job left it; the icon paragraph itself still refused); PLAN-v2 10.6's acceptance tests (mixed tools on one page, an outside write for every family; the same-version probe as a sandbox test); a fresh `offsite` database copy each off-site run; one consistent region form and the M6e probe; footnotes refused; Node 24.22.2 pinned in CI; realistic test timeouts; the guide matching and scenarios 4 and 21 from the owner's run. The E5 checklist is in the review, section 8 | **Opus 5.5 · xhigh** | E3                      | Same reasoning as v1's chunk 8                                                                                                             |
| **E5** | **Moving to Arkona:** a runbook and a Claude Code session on the server (section 7); **run `chronology-check` on Arkona and propose fixes before the move is called done** (D1.1); **rerun the core evaluation** (Tool calls, Evaluation: the core set, in Claude at least, ChatGPT too if it is in use) **on Arkona's read-only tasks after the move**, and compare it with the E3b run on the test world (E3b)                                                                                                                                                                                                                                                                                      | Sonnet 5.5 · medium  | E4                      | Operational                                                                                                                                |
| **HF-0033** | **Hotfix: removing connections, replace on reconnect, consent clarity, dates, operation discovery** (10 November 2026; operations, outside the phases): revoked and expired connections removed from the dashboard (tombstones keep history readable; automatic removal after 30 days by default; stale badge and "Revoke stale"); the consent page offers to replace the application's existing connections (revoked only when the new code is exchanged), shows the new-profile fields only for "New profile…", and keeps the chosen profile's scope (`keep`); dates carry the year; `UNKNOWN_OPERATION` suggests close operations and the bridge guide gains a generated Operations section; tool-list caching documented; conflicted proposals can be rejected. Migration 1400. ADR 0033. **For E3:** with the low-level tools hidden (B2, ADR 0029) callers lost operation discovery (`lk_api_list_operations`, `lk_api_describe_operation`); this hotfix covers it through the guide and the error hints, but E3 still makes the final visibility decision | (hotfix session) | B2, C1 | Touches credentials (deletion with tombstones) and the consent page (revoking other grants at token issue) |
| **OPS1** | **Env file sync and deploy self-check** (operations, outside the phases): `env-sync.sh` keeps `/etc/lk-bridge/lk-bridge.env` in step with markers in `deploy/env.template` (adds defaults, generates secrets, placeholders and ACTION NEEDED for owner-only secrets, comments out removed settings, never changes or prints a value), migrates the single-project form with `--migrate-projects`, and checks every edit with `npm run config:check` (restoring the backup on failure); `deploy.sh` checks the env file and its own installed copies against the release first (`--sync-env`, `--update-self`). ADR 0024 | (operations session) | A1 | Runs as root next to every secret; a mistake could leak or lose a key or stop the bridge |
| **OPS2** | **Projects, keys and the owner's sign-in on the dashboard** (operations, outside the phases): an encrypted secret store in the database (AES-256-GCM under `SECRETS_MASTER_KEY`, generated by env-sync; the project and purpose as associated data; a missing or wrong key affects only its secrets), projects added (key checked with LegendKeeper first), re-keyed (same project only, atomic) and removed (archived, after pause and drain) at runtime without a restart, env keys and the owner's credentials imported once with the stored value winning, re-authentication for sensitive actions, the password and the authenticator app (QR drawn locally, recovery codes) on the dashboard, `env-sync.sh --retire-imported-keys` and `--rotate-master-key`. ADR 0028 | (operations session) | A1, OPS1 | Handles secrets over the web: a mistake could leak or lose a key, or lock the owner out |

**Parallel sessions:** A1 and B1; A3 and A4; D1, D2 and D3; and C2d alongside D1. Each pair or group has its own branch and a clear split of which files it owns, as in v1. **Ground rules carried over from v1:** never force-push; merge `main` in rather than rebasing; squash merge; I write each handoff when its turn comes, from the previous session's report.

**Rough effort:** 21 sessions, 14 of them on Opus (8 at xhigh), sized for the Max plan: the sessions that protect your data (A1, B1, C1, C2a, C2b, C2c, the mid-point review and E4) get the most depth. That's a few weeks of steady work at your pace; there's no deadline. The four parallel groups (A1 with B1, A3 with A4, D1 with D2 and D3) are where Max's extra quota saves the most time.

---

## 7. Moving to Arkona (E5)

1. Register `arkona` with its own key and **read-only** settings: its own Read-only flag on the Projects page
   (`setReadOnly`), not the bridge-wide `LK_READ_ONLY`, which is already `false` because the test world takes writes
   (hotfix of 15 November 2026).
2. Build its tree and asset tree, and review the daily check's first report (unclassified pages, ordering, taxonomy drift).
3. Seed and review its taxonomy and type registry on the dashboard.
4. Run the Markdown **round-trip script on every Arkona page** (read-only: `deploy/markdown-roundtrip.sh --project arkona`, which accepts a registered project that is not a sandbox and is read-only by construction, ADR 0046). Any page that doesn't come back identical blocks the move until it's fixed.
5. Run the date engine against **every Arkona age table**, then **run `chronology-check` on Arkona and propose fixes** (the dashboard's "Propose a fix", approved as normal) for everything it finds, until it reports no findings: the move is not called done before that.
6. Take the first full snapshot and the first Google Drive copy, and do a restore rehearsal into `test`.
7. Move ChatGPT's work from the old bridge to this one, and **retire the old bridge and revoke its key**. Anything that edits Arkona outside this bridge is only picked up by the daily check.
8. Lift read-only on Arkona (switch its own Read-only flag off on the Projects page) with `WRITERS_MAX=1`, and agents at `propose`, for the first weeks.
9. Raise scopes when you're confident.

---

## 8. Settled items (decided 9 November 2026)

| #   | Item                                    | Decision                                                                                                                                 |
| --- | --------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Require an explicit `project` on writes | **Yes.** `REQUIRE_PROJECT_FOR_WRITES=true` by default; a write with no `project` is refused when more than one project is registered     |
| 2   | Hourly structural sweep                 | **On** by default (about 840 reads a day on Arkona), and it can be switched off                                                          |
| 3   | Syntax for inline icons                 | **None for now.** Inline icons are preserved in keep regions                                                                             |
| 4   | The Drive backup's encryption password  | Set up in **E1** and kept somewhere other than the server (for example a password manager). Without it, the Drive copy can't be restored. **E1b (ADR 0043):** a password and a salt, generated on the dashboard's Off-site copy page (shown once, confirmed by their last characters) or the owner's own, kept in the encrypted secret store (never the env file); keep them with `SECRETS_MASTER_KEY`, the recovery codes and the Google client |

---

## 9. Old-bridge behaviours carried into v2 (checklist for C2a, C2b, D3 and E2)

- **Character Core:** `[INDEX] <Character>` from the Index template under the race index, then the Core template beneath it. An existing unique index is reused, and an existing core is returned rather than duplicated.
- **Compact Character Reference:** created directly under the race index, with no index of its own.
- **Reference Type** is set to exactly `Character Core` or `Compact Character Reference`.
- **The race search** looks only at the Characters root's children and grandchildren (`Characters / Group / Race`). There may be one `[INDEX] <Character>` between the race and the core.
- **Unknown or omitted race** (`null`, blank, `Unknown`, `Undetermined`, `Unestablished`, `Undetermined / Unknown`) goes to `[INDEX] Undetermined / Unknown` directly under Characters, with Race / Species set to `Unestablished`.
- **A declared race that doesn't resolve fails.** It never falls back silently.
- **Never automatic:** classification indexes are never created, existing pages are never moved or reclassified, and tags are never inferred.
- **The species value is kept as given**, even though placement uses the index label.
- **Asset folders:**
  - an existing folder named after the character is reused wherever it is;
  - otherwise the path is `Characters/Group/Race/Character` (or `Characters/Race/Character`), plus literal subfolders passed as a list;
  - `Undetermined / Unknown` is used for unknown races;
  - folders are never moved, and a non-folder with the same name is a conflict.
- **Images:** WebP at quality 90, keeping dimensions, orientation and transparency; display names without extensions; the stored bytes checked; uploads deduplicated by the original's hash.
- **Link collections:** edits keep the collection type, each item's id and order, the filter, and any items the filter adds.
- **Duplicate requests** for the same character are recognised. Failed work is never replayed.
- **Audits** produce findings only, never automatic repairs.
- **Inventory refresh** is paced and gives way to agents' work.

---

## 10. Design constraints for future setting packs (not v2 scope)

**Why this section exists:** after v2, the plan is a **setting-aware layer** above the general bridge. For Arkona that means tools such as `arkona_create_character`, `arkona_create_outfit`, `arkona_create_species`, `arkona_create_institution`, `arkona_create_magic_tradition` and `arkona_create_nation`. Each takes a whole package (a name, a race, several Markdown owners, art) and builds the complete set of linked pages, through preview, then execute, then verify. Nothing in this section is built in v2. These are constraints on **how** v2 is built, so the setting packs can sit on top of it without rework. The source is the "Further Goals" tab of the Bridge Requirements doc.

### 10.1 The two layers

- **The general bridge** (v1 and v2) handles everything technical: reading, writing, resources, templates, hierarchy, assets, references, version checks, recovery and verification.
- **A setting pack** holds one setting's rules: its taxonomy, page types, owner rules, required facts, canonical rules, naming and templates.
  - A pack is attached to one or more projects (Arkona and the test world share the Arkona pack).
  - Its rules are **data** where possible (recipes and rules on the dashboard), with small code hooks only where data can't express a rule.
  - Pack tools carry the pack's prefix (for example `arkona_`).
  - Another setting gets its own pack without changes to the general bridge.

### 10.2 Constraints on v2 sessions

| Session                                                       | Constraint                                                                                                                                                                                                                                                                                                                                             |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **A3** (type registry and taxonomy)                           | Store the registry so it can grow into **recipes**: page types with their template, required facts, default facts and child pages. It should be keyed by project, and able to belong to a pack later. Don't hard-code Arkona's types in code.                                                                                                          |
| **C1** (`write_page`) and **C2** (resources, facts and links) | A proposal must be able to store **high-level operations** (for example "write this Markdown to this page section", "create this resource from this template under this index", "set these facts and links"). Not only raw API calls. Proposals keep both the high-level operation (for display and later re-validation) and its expansion into steps. |
| **C2**                                                        | Proposals that create several linked pages use **ids minted at proposal time**, so a child "under" a new index and links "to" a new page are fixed in the proposal. The diff can then show the final structure.                                                                                                                                        |
| **C2**                                                        | Add a **page-level summary** of each proposal (for example "Character Core: Create · Biography: Create · Racial index: navigation updated"), alongside the existing per-operation diff. The dashboard groups operations by the page they affect.                                                                                                       |
| **C2**                                                        | Add an optional **verify** step to multi-page jobs. After execution, re-read what was created or changed and compare it with the plan. Record any difference on the job (and, for proposals, on the proposal).                                                                                                                                         |
| **D3** (images)                                               | Uploads can go to a **staging area**: the image is uploaded and verified, but not yet placed in its final folder. A later package or proposal can then **refer to staged uploads by id**, and they're placed on approval. Image bytes never travel inside a package. **Built in D3** ([ADR 0041](adr/0041-image-pipeline.md)): `stage: true` or any upload at scope `propose`; `staged_id` places it, on approval for a proposal.                                                                                   |

### 10.3 Protected canonical facts (a guard; built in C2a)

Arkona records each page's standing in its sidebar facts:

- `Status` is the page's working state (for example `Authoritative`, `Working`, `Archived`).
- `Continuity Type` is `CANON` (with `Continuity` = `Main`) or `AU` (with `Continuity` = the name of that alternate universe).
  **The rule (decided in principle):** an agent can never make something canonical on its own authority. Setting `Continuity Type` to `CANON`, `Continuity` to `Main`, or `Status` to `Authoritative`, through any tool, always needs the owner's **explicit canonical approval**. That's a separate choice on a proposal ("accept as canon"), distinct from approving the write itself. Without it, the bridge refuses those values, or turns the write into a proposal even at `write` scope.

- The protected facts and values are **configuration** (per project, later per pack), not hard-coded.
- The rule covers `set_facts`, template defaults copied into new pages, and every future pack tool.
- **Candidate for C2:** C2 builds `set_facts`, so the guard can be built there in its general form ("protected fact values"). That protects canon from v2 onwards, before any setting pack exists. The owner confirms when C2's handoff is written.

**The rule as refined by the owner (decided 10 November 2026; built in C2a, [ADR 0032](adr/0032-set-facts-and-canon.md)):**

- **`Status` = `Authoritative`** is protected in **both** directions: setting a page's Status TO Authoritative, or
  changing it FROM Authoritative to anything else (removing it too), needs canonical approval.
- **`Continuity Type` and `Continuity`:** CHANGING an existing non-empty value needs canonical approval (for example
  CANON ↔ AU, or one AU to another). Setting them where they are empty, new pages included, is allowed.
- The default Status of pages agents create is **`Working`** (since C2c by the page lifecycle: new pages are `[BWRK]`
  under `[INDEX] Working` unless created as `status: "authoritative"`, ADR 0035). **Templates carry no fact defaults**
  (the owner confirmed), so nothing is inherited.
- The rules are a list per project (dashboard, audited), seeded with these defaults.
- **Every write path** is guarded, not only `set_facts`: the low-level `lk_api_write`, `lk_api_batch` and every
  `lk_op_*` for the property and property-row operations, a template copy, and C2b's tools (the guard is in the job
  engine, with `assessFactChange` as the shared function). A protected change becomes a proposal flagged
  `requiresCanonicalApproval` whatever the caller's scope (`write` or `propose`), with the reason in the agent's
  result; a `read` caller is refused as before.
- The only approval of such a proposal is **"Approve and accept as canon"**, a separate audited action that records
  `canonicalApprovedBy`; the ordinary Approve is disabled for it; Reject works as normal. At execution the guard checks
  again: an expansion carrying a protected change without canonical approval is refused and nothing is written.
- **Deleting** (decided by the owner on 10 November 2026; built in C2b, [ADR 0034](adr/0034-resources-documents-characters.md)):
  deleting a page whose Status is `Authoritative` needs canonical approval; with a cascade, if any page of the subtree
  is. It is a per-project canon rule (kind `delete`), on every path, and at `write` scope it becomes a canonical
  proposal listing the protected pages. **Restoring** needs none: it brings back what was approved, and is how a
  mistaken delete is undone.
- Deleting a map, timeline or board of an Authoritative page, and deleting an Archived `[BARC]` page, need canonical
  approval since C2c (two recommended rules, on by default, which the owner can switch off per project; flagged by C2b,
  settled in C2c, ADR 0035).
- **Lifecycle changes** (C2c, ADR 0035): Status to or from Working or Archived, a `[BWRK]` / `[BARC]` prefix change, and
  a move into, out of or between the lifecycle indexes happen only through `archive_page`, `unarchive_page`,
  `move_to_working` and `promote_page` (always the owner's canonical approval) and the creation tools' `status`; the
  lifecycle guard refuses every other route, naming the tool.

### 10.4 Owner planning is explicit

Which pages a package creates ("intelligent owner planning") follows **rules the owner sets**, never the agent's or the bridge's own inference. Examples:

- a minor character becomes one Compact Character Reference with no index;
- a developed character gets an index, a Core page and only the specialist pages that have content.
  The rules are applied the same way every time and shown in the preview. An agent may request a specific structure, but it's checked against the rules. Existing characters are detected first (name resolution), so a package **extends** an existing set of pages rather than duplicating it.

### 10.5 Later, after the first setting tools

- **Selective approval:** approve parts of a package and reject others. The bridge removes what depends on the rejected parts (for example links to a rejected page) and produces a revised diff for approval.
- **Continuing a part-built package** after an interruption, without duplicate creations. The v1 job engine's ids and recovery already provide the basis.

### 10.6 Concurrency: don't rely on LegendKeeper's version check alone (applies to v2)

**From real testing (reported via ChatGPT, 9 November 2026):** LegendKeeper can accept **overlapping** writes that carry the same expected version. Its `If-Match` check works for writes that happen one after another, but it is **not a guaranteed atomic compare-and-swap**. Consequences for v2:

- **The bridge's own per-document and per-resource locks stay mandatory** (they already exist: chunk 2). Two writes from the bridge to the same target never overlap.
- **The bridge checks versions itself (C1, C2).** Inside the lock, just before a versioned write, the bridge re-reads the current version and compares it with the expected one. A mismatch is a conflict, whatever LegendKeeper would do. The high-level tools usually read anyway, so the cost is rarely an extra request.
- **One bridge process per project** is a rule, recorded in an ADR by A1. The locks are in-process. Running two bridge processes against the same project would bypass them, so that would need database-held locks first.
- **The verify step (10.2) reads back writes** and compares them with the plan. That catches a write lost to an overlapping outside edit (the LegendKeeper app, another tool) straight away. The journal's previous state then allows recovery.
- **E4 adds a concurrency acceptance test:**
  1. many simultaneous bridge writes to the same page, which must be fully serialised, with nothing lost and every conflict reported;
  2. simultaneous same-version writes sent straight to LegendKeeper on the test world, to record its real behaviour;
  3. an outside write landing between the bridge's read and its write, which the verify step must catch.
