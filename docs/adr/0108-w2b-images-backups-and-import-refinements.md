# ADR 0108 — W2b: images, the wiki's backups and the import's refinements

**Status** Proposed, 12 December 2026 (stage W2b, with the owner's amendment of the same day, parts A to E). Amends
[ADR 0105](0105-w2a-structural-import-and-read-tools.md) (images awaiting download, the shadow comparison, `wiki_impact`
and `wiki_as_of`), [ADR 0107](0107-w2a2-links-tags-and-material-for-agents.md) (subject grouping, converted
collections in the shadow comparison) and the backups of [ADR 0042](0042-snapshots-restore-rehearsal.md) and
[ADR 0043](0043-google-drive-offsite-copy.md). Specification: [W-wiki](../design/W-wiki.md), "Images", "Maps,
timelines and art", "Migration" C and "Performance".

## Context

W2a left every image as an image block awaiting download. The design's migration C wants every image proven local (the
asset library, the images in documents and the base images of maps), downloaded and converted once, fingerprinted, with
a completeness report that blocks the switch-over (W3) until it is clean; images are entities (what they depict, their
authority, outfit and period). The wiki's own database was in no backup. The first real W2a.2 import left eight smaller
faults (part 4 of the brief), and the owner's amendment asked for subject resolution, owner rulings for identity and
incarnations, a fuller `wiki_impact`, open questions from "Unresolved Material" and events in `wiki_as_of`.

All of it was built and tested on fixtures and the mock only. No live bridge, LegendKeeper or other live system was
called.

## Decisions

### 1. The image store

- **Layout.** Each image is one file under `WIKI_IMAGE_DIR` (bootstrap; default `wiki-images` next to the database,
  so `/var/lib/lk-bridge/wiki-images` on the server), named by the SHA-256 of the stored bytes and fanned out by the
  first two pairs of hex digits: `<aa>/<bb>/<sha256>.webp`. Two levels of 256 keep every folder small at any size the
  wiki will reach (3× Arkona is about 2,100 files: some 0.03 per folder). Files are written to a temporary name and
  renamed into place, so a file under its fingerprint is always whole; files are 0640 and folders 0750 (each level
  created explicitly, so a restrictive umask cannot leave a parent unreadable), group `lkbridge`.
- **The source fingerprint.** `image_sources` records the SHA-256 of the bytes each file was made from. Bytes seen
  before are never converted again, and an image already held is never read again: on a re-run the pass compares the
  snapshot store's object name (the SHA-256 of the bytes it holds) with the recorded source fingerprint and reads
  nothing. This is the "never downloaded or converted twice" rule, and the reason a no-op re-run takes about a second.
- **Compression, once.** `src/images/convert.ts` is reused unchanged: WebP at quality 90 (metadata dropped,
  orientation applied, transparency and every frame kept); anything already WebP is stored byte for byte
  (`webp_passthrough`, still decoded once to refuse a bomb or a corrupt file); the converter's pixel, frame and time
  limits apply. `image_files.mode` records which. An image the wiki holds is never recompressed: the file is named by
  its own bytes and nothing writes it twice.
- **Images are entities** of type `image`, one per file per wiki (two LegendKeeper assets with the same bytes are one
  image, shown wherever either was). Facts: `depicts` (one or more entities), `authority` (approved reference,
  alternative, mood, retired, or the default **Unreviewed**), `outfit`, `period` (text, with a date only where the text
  parses cleanly). `image_links` (variant, same outfit, sequence) and `image_notes` (regions in fractions of the image,
  canon or not) are in the schema for W5's gallery and editor; nothing fills them yet. `image_lk` records where each
  LegendKeeper image came from by asset id, or a fingerprint of its address (`url:<sha256>`), never the address itself.
- Migration `0004_w2b_images.sql`; three settings in the registry: `WIKI_IMAGE_DIR` and `WIKI_IMAGE_SERVING`
  (bootstrap) and `WIKI_IMAGE_CONCURRENCY` (default 2).

### 2. Where the bytes come from

In this order, per image: **the snapshot store** (`SnapshotSource.bytes`, the objects `capture.ts` already saved);
then, only in the running bridge, **a governed fetch**: the snapshot service's image fetcher, which downloads with the
project's governed client (`src/lk/governor`; operation `snapshot.image` at priority P4, paced like every other read,
never a raw request; asset hosts limited to `LK_ASSET_HOSTS`), saves the bytes in the snapshot store and the pass reads
them from there; otherwise the image is
**missing**, listed with its pages and why. The command-line import holds no LegendKeeper client, so it never fetches;
the shadow sync does, and in a change run only for images on the changed pages (an image on another page waits for the
next run over its page, and says so). Nothing is dropped silently: every listed image ends local, missing or refused,
each with its reason.

### 3. The image pass in the import

- Lists every image from the asset library, documents, map base images (and a map's other images), sidebars and the
  page entries; converts with at most `WIKI_IMAGE_CONCURRENCY` at once; writes image entities and their facts; then the
  documents' image blocks are filled in as local (`{state: 'local', file}`), their other content untouched.
- **Depicts.** Art on a Character Art page depicts the page's entity (the person, for an incarnated character);
  art on a relationship page depicts the relationship and both participants. Others depict nothing yet (counted).
- **Period.** The page's "Visual State / Period" row becomes the image's period text, with a date only where it parses
  cleanly (otherwise listed as undated); the row is no longer an unmapped fact.
- **Authority.** Everything is Unreviewed unless an explicit approval record exists. **Approval records used: none.**
  The bridge's database holds no record of a collection the owner approved (no table, setting or pack rule records one;
  the bridge's own upload pipeline records files, not authority). The only source the import reads is an
  `image_authority` ruling in the owner's rulings file (decision 7); `docs/rulings/wiki-rulings.json` holds none. So
  every image of the first import is Unreviewed, and the report says how many were ruled (zero) and which rulings were
  used.
- With `WIKI_SHADOW_SYNC` on, a change snapshot's pages bring their new images in the same way.
- `IMPORT_VERSION` is `w2b-1`, so every page is written again; import into a fresh scratch file.

### 4. The completeness report

`wiki:images` (command line; exit 0 clean, 1 not) and `GET /api/admin/wiki/images` (owner session; `quick=1` skips the
hashing). Clean means: every LegendKeeper image listed is held locally; every image block in the current content and
every image entity opens a local file whose bytes hash to its name; no LegendKeeper image address remains in current
content or records. History is counted apart and does not block. It says plainly "Clean" or "Not clean: …", and is never
clean by having nothing to check (no image pass yet reads not clean). **W3 is blocked until it is clean.**

### 5. Serving, private to the signed-in owner

`/wiki-images/<aa>/<bb>/<sha256>.webp`: only a live owner session (`peekSession`, so serving does not count as use); a
request from another site (`Sec-Fetch-Site: cross-site` or `same-site`) is 403; anything but an exact fingerprint path
is 404 before the disk is touched. `Cache-Control: private, max-age=31536000, immutable`, the fingerprint as ETag, 304
when it matches.

Caddy cannot check the bridge's session by itself, and `forward_auth` is barred from the site block (the Claude
connector must reach `/mcp` unchallenged; the base block's test forbids it). So the choice is
`WIKI_IMAGE_SERVING` (bootstrap):

- `bridge` (the default): the bridge checks and sends the file.
- `caddy`: the bridge checks every request and answers an empty 200 with `X-Wiki-Image: granted`; Caddy's
  `reverse_proxy … handle_response` then sends the file from disk (`deploy/Caddyfile.wiki-images`, an optional addition
  to the block above its general `reverse_proxy`). A client cannot forge the grant: it is a header on the bridge's
  response. This is the closest clean fit to the design's "served straight from disk by the web server, not through
  Node": Node never reads or sends the bytes, but still sees each request (headers only). The steps are in the runbook,
  "Wiki images".

### 6. Backups

- `deploy/backup.sh` copies the wiki's database too (`WIKI_DB_PATH`, default `wiki.db` next to the bridge's): the same
  `.backup`, integrity check and per-label retention, as `wiki-<label>-<time>.db.gz`, refused unless the copy carries
  the wiki's `application_id`.
- Images are never copied into `backups/` (they never change). The off-site run copies `WIKI_IMAGE_DIR` to the
  encrypted remote's `wiki-images/` with `--ignore-existing` and only `*.webp`: **each image goes off-site once**. The
  wiki database copies travel with the bridge's.
- `restore.sh --wiki <copy>` checks the copy (integrity, application id) and that every image it refers to is present
  and hashes to its name **before** touching anything; then the wiki file and its `-wal` and `-shm` move aside.
  `offsite-restore.sh` pulls `wiki-images/` and the newest wiki copy with the rest and runs the same checks
  (`src/wiki/images/verify.ts` in the runner); it reuses the existing finding kinds, so no bridge migration.
- The restore rehearsal is documented in the runbook ("Wiki images", "The restore rehearsal"): a pull from Drive into a
  scratch folder, the checks, a comparison with the live wiki and the completeness report on the restored copy.

### 7. The owner's rulings (amendment B)

A JSON rulings file (`wiki:import -- --rulings <file>`; the shipped one is `docs/rulings/wiki-rulings.json`) holds
`identity` and `image_authority` rulings. The import records each as a ruling (what was decided, when, the owner's
words) with its instruction (`ruling_instructions`); later runs, the sync's included, read them from the wiki. A new
ruling supersedes the old when its words or instruction change. The import **never infers incarnations**, from regnal
numerals or anything else.

The **Mehrana ruling** (12 December 2026): one person, Mehrana al-Khalid; first incarnation Mehrana al-Ulkun, the
Founder al-Khalid (the "Mehrana I al-Khalid - …" pages and the First Incarnation Historical Reference); second
incarnation Mehrana al-Azraq, born 4A 492 (the "Mehrana II al-Khalid - …" pages). The Core, Personality & Lifestyle,
Reincarnational Continuity and Character Art pages belong to the person. Characters with a similar shape (pages whose
names differ by a regnal numeral, or a subject that names an earlier or later life) are only **reported as candidates**
for the owner to rule on.

### 8. Subjects resolved, never merged (amendment A; part 4 item 6)

A page's Subject is resolved by dropping a descriptor after a dash, colon or bracket ("Mehrana al-Khalid — the
Founder") and matching what is left against the index names, aliases, canonical names and former names. Aliases are
split on top-level separators only; a bracketed note stays a note on its name. **Why the characters rose from 316 to
366:** W2a.2 (commit `29dace6`) added a literal Subject check to the test of whether a page belongs to its index, so
every page whose Subject carried a descriptor or an alias stopped belonging and became a character of its own. Resolving
the Subject puts those pages back; `grouping.rejoined` lists each page with the subject it rejoined and how, and
`grouping.likelySplits` lists the remaining pairs of the same type that look like one subject (a shared name core,
one name containing the other, an alias match). **Nothing is ever merged**: both lists are for the owner. The names on
Arkona come only from the owner's run on the server (the fixtures reproduce the cases, not Arkona's list).

### 9. Reads (amendment C, E)

- `wiki_impact` on an entity covers its mentions, typed links, value facts and event participation, for the entity, its
  documents and its incarnations, plus the unlinked text that full-text search finds for its names (in a section of its
  own). Every answer states what it covered (`covered.statement`); blocks and facts say what they cover too.
- `wiki_as_of` lists the dated events within the date's precision window, labelled as events.

### 10. Open questions (amendment D)

Each item of a page's "Unresolved Material" section becomes an open question on the page's entity, worded as written.

### 11. The import's refinements (part 4)

1. **Navigation Context** rows are dropped (navigation, not facts).
2. **Identity copies on relationship pages** (Naming Culture, Family / Surname, Given Name: 163 on Arkona) are dropped as
   duplicates of the participants' own facts and counted; those that agree with neither participant are listed with
   both participants' values.
3. **The Universal Chronology.** Its 51 mentions and 598 links point at a wiki-level generated view, `wiki:view/chronology`
   (`src/wiki/views.ts`): mentions keep their words as a link to it, typed links point at it (`links.to_view`, migration
   `0005_w2b_views.sql`), `wiki_read` reads it (every dated event in date order, paged, undated events apart) and the
   links show it.
4. **[NAV] mentions** (46) resolve to the subject's entity where the page plainly belongs to one subject (every imported
   page under it is that subject's, or it is named for exactly one subject); otherwise the words stay text, with the
   reason ("… named for no one subject", "… grouping N subjects, not one").
5. **Targets missing from the snapshots** (11 mentions, 2 links on Arkona) are listed with their pages
   (`missingTargets`, and a section of the report); their words are kept as text.
6. See decision 8.
7. **A year-only Age-year** ("4A 312") is clipped to the part of its KCY year inside the Age (4A begins on Azah 18th of
   KCY 1250308, so "4A 1" runs from that day to the year's end, and the last year of 3A ends the day before). Tested on
   both sides of a mid-year boundary.
8. **Converted collections in the shadow comparison** are compared by the pages listed against LegendKeeper's collection
   items (navigation collections and pages not imported left out, as the import leaves them), paired in document order,
   so a clean import reads no differences; a link block reads as the words the wiki gives it. Differences name both
   lists.

## Performance

Measured on the LegendKeeper-shaped world (`test/wiki/perf/images.perf.ts`, each import in its own process, two
conversions at once) with every image's bytes in the snapshot store: distinct generated images, half JPEG, three in ten
already WebP, two in ten PNG (about 1200 × 900; the PNGs 640 × 480). Figures from `npm run test:perf` on a 4-core
container, 12 December 2026 (the page import alone in the same run: 1× 9.7 s and 253 MB, 3× 30.6 s and 372 MB).

| World | Images in       | Stored | Import, first run (image pass) | Peak memory | Unchanged re-run      |
| ----- | --------------- | ------ | ------------------------------ | ----------- | --------------------- |
| 1×    | 700, 356 MB     | 260 MB | 66.3 s (57 s)                  | 343 MB      | 1.0 s (images 0.07 s) |
| 3×    | 2,100, 1,041 MB | 812 MB | 207.6 s (178 s)                | 570 MB      | 3.3 s (images 0.2 s)  |

Budgets checked by `npm run test:perf`: peak memory under 1 GB at 1× and 3×; an unchanged re-run under 30 s that writes
nothing, reads no image's bytes and converts nothing; every image held. The first run's time is reported, not budgeted
(it is CPU-bound conversion: about 0.18 s of converting per image, two at a time, on the test machine; the rest of
the 1× import is the W2a page import). W1's and W2a's budgets are
unchanged and still pass.

## What the design left open, and what was chosen

- **Fingerprint layout:** `<aa>/<bb>/<sha256>.webp`, the SHA-256 of the stored WebP bytes; source fingerprints in
  `image_sources` (decision 1).
- **Serving and access control:** the bridge checks the owner's session for every image; the bytes come from the
  bridge by default or from Caddy with the optional block (decision 5).
- **Approval records:** none exist; only the rulings file's `image_authority` rulings count, and there are none yet
  (decision 3).
- **Rulings input:** a JSON file the owner writes, recorded as rulings in the wiki (decision 7).

## Differences from the design (reported, not resolved)

- **Images through Node.** The design serves images "straight from disk by the web server, not through Node". The
  default (`bridge`) sends them from Node; `caddy` sends the bytes from disk but Node still sees every request, because
  the images are private and only the bridge knows the session. Fully Node-free serving would need a credential Caddy can
  check by itself (a signed, expiring path, or Caddy's own auth), which is a design decision for the owner.
- **Map base images are stored whole**, as one WebP each. The design tiles them "once, at upload, into WebP tiles at
  several zoom levels"; tiling belongs to W5's viewer and is not done here.
- **Downloaded "whether or not the bridge already holds a copy".** The design downloads every image; the brief takes
  the snapshot store's bytes first (which are LegendKeeper's bytes, saved by an earlier governed read) and fetches only
  what is missing. Read as "every image goes through the wiki's own conversion and fingerprint, whatever the bridge's
  upload store holds", the two agree; read literally, they do not.
- **"No originals are kept."** The wiki keeps none, but the bridge's snapshot store still holds LegendKeeper's original
  bytes until the old code is removed (W7).
- **Approved collections.** The design has "collections the owner has explicitly approved arrive as approved
  references"; there is no such record anywhere today, so none do.

## Consequences and limitations

- Three settings, all in the registry. Two bootstrap (`WIKI_IMAGE_DIR`, `WIKI_IMAGE_SERVING`); `WIKI_IMAGE_SERVING=caddy`
  must change together with the Caddy block and the folder's permissions.
- **Regrouping an existing wiki** (decision 8) leaves the documents of the old split-off entities where they were; a
  fresh scratch import is the clean path (and `IMPORT_VERSION` rewrites every page anyway).
- Pages under a `[NAV]` page **inside** a subject index are not regrouped (only resolved by name).
- The off-site monthly verify does not yet sample wiki images (the restore and `offsite-restore.sh` check them all).
- The nightly backup unit reads no env file: a non-default `WIKI_DB_PATH` needs `Environment=` on
  `lk-bridge-backup.service` (runbook).
- Everything was tested on fixtures and the mock; the real counts (the 430 awaiting blocks, 384 library assets, the 50
  extra characters by name) come from the owner's import on the server.
