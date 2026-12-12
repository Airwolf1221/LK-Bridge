# ADR 0109 — W2b.1: an image ruling by page type, and image budgets only when image code changes

**Status** Proposed, 12 December 2026 (stage W2b.1, with the owner's rulings on W2b of the same day, and the owner's
amendment from the W2b scratch import of the same day, parts A to E). Amends
[ADR 0108](0108-w2b-images-backups-and-import-refinements.md) (the owner's image-authority rulings, the `perf` job and
image serving) and [ADR 0104](0104-the-bridge-becomes-the-wiki.md) (the CI's performance job). Specification:
[W-wiki](../design/W-wiki.md), "Migration" C and "Rulings on W2b (12 December 2026)".

## Context

W2b's rulings file named an image collection by the one entity it depicts (`depicts`). The owner has ruled for a whole
class of pages instead: every image on an Authoritative Character Art page is an approved reference (34 pages,
including Nesrin Karahan's, whose Scope never says "approved"), and every other image arrives as Unreviewed. Writing
34 per-entity rulings would be brittle (a new Character Art page would arrive Unreviewed until someone remembered to
add one) and would not say what the owner said.

W2b also put the image pass's budgets (about 2,800 images generated and converted) into the `perf` job, which then ran
them on every pull request and needed 60 minutes. Most pull requests do not touch the image code.

The owner also settled two W2b questions: images are served by the bridge from disk (the default), not by Caddy, and
migration C takes an image's bytes from the snapshot store first.

The W2b scratch import of 12 December 2026 then showed five faults (the amendment, parts A to E): Subjects written with
a spaced hyphen before their descriptor split one character into several (most of the 81 likely splits); three
subjects failed with "No entity e_y3xk372fkt5czd4a", leaving their documents out of the wiki (all 21 shadow
differences); a block kept a LegendKeeper image address in its words; the identity-copy check reported 162
"disagreements", nearly all placeholders; and 59 images added after the full snapshot stayed missing, with a CLI message
that promised the running bridge would fetch them.

All of it was built and tested on fixtures and the mock only. No live bridge, LegendKeeper or other live system was
called.

## Decisions

### 1. The page-type form of an image ruling

- An `image_authority` ruling names **either** `depicts` (the per-entity form, unchanged) **or** `pageType`
  (`{ referenceType, lifecycle }`), never both and never neither; the schema refuses anything else.
- A page-type ruling covers every image on a page whose Reference Type is `referenceType` (case ignored; a type the
  pack gives that role counts, as Character Art pages are recognised elsewhere) and whose lifecycle is `lifecycle`
  (Authoritative, Working or Archived: the page's prefix, else the Working or Archived area it sits in; the same labels
  the appraisal and search use).
- The depicted entity is the page's own, as W2b already records it: a Character Art page's character; a relationship
  page's art, the relationship and its participants. The ruling changes the images' authority, not what they depict.
- `within` and `assets` still narrow either form.
- **Precedence.** A per-entity ruling beats a page-type one wherever both cover an image, whatever their dates; within
  one form the latest decided wins, as before. The owner's general ruling therefore never overrides a specific one.
- **Scope.** A page-type ruling's recorded scope is the entities of the pages it covers.
- **The report** lists every ruling with the images it covers, the images whose authority it decided, and for a
  page-type ruling the number of pages of its class (`imagePass.authority.byRuling`; one line each in the summary). A
  page-type ruling whose class has no page is a warning.
- The owner's ruling is in `docs/rulings/wiki-rulings.json` (`authoritative-character-art`: Reference Type "Character
  Art", lifecycle Authoritative, authority `approved_reference`), in the owner's exact words.
- Images no ruling covers stay Unreviewed: authority is still never inferred from where an image sits without the
  owner's ruling.

### 2. Image budgets only when the image code changes

- The `perf` job runs the W1 and W2a budgets every time (`npm run test:perf -- --exclude test/wiki/perf/images.perf.ts`),
  and its limit returns to **30 minutes**, its value before W2b.
- A new `changes` job decides whether the run touches the image code (`scripts/ci-image-changes.ts`, unit-tested): the
  image pass (`src/wiki/import/images*`), the wiki's image store (`src/wiki/images/**`), the bridge's image pipeline
  (`src/images/**`), the image perf world and budgets (`images.perf.ts`, `image-probe.ts`, `imagegen.ts`, `lkworld.ts`,
  `vitest.perf.config.ts`), and the workflow (`.github/workflows/**`, the script itself). For a pull request it compares
  the merge result with the base; for a push, the commits the push brought.
- It errs towards running: a manual run, an event it does not know, a base it cannot read (a new branch, a shallow
  history) or a diff git cannot make all run the image budgets.
- A new `perf-images` job runs the image budgets (60 minutes, as before) only when `changes` says so.
- **`check` stays the single required status.** It needs every job, and passes only if each succeeded, with one
  exception: `perf-images` may be skipped, and only when `changes` itself succeeded and reported no image code. A
  skipped image job therefore counts as passing, never as missing; a failed or cancelled `changes`, or a skipped
  `perf-images` that should have run, fails `check`.
- The workflow still runs on pull requests to `main` and by hand only (the owner's Actions minutes cap of 17 November
  2026); the script also handles pushes, should a push trigger return.

### 3. Image serving and migration C

- Images are served from disk by the bridge, which checks access: W2b's default arrangement. The optional Caddy
  arrangement is not used: it would mean adding Caddy to the `lkbridge` group and loosening the permissions on
  `/var/lib/lk-bridge`. This replaces the design's "not through Node". The Caddy code path stays (off unless
  `WIKI_IMAGE_SERVING` asks for it) and nothing changes in the deployment.
- Migration C now reads: an image's bytes are taken from the snapshot store, which already holds LegendKeeper's own
  bytes, wherever they are there; anything missing is fetched through the governor. This is what W2b built.

### 4. Subjects with a spaced-hyphen descriptor (amendment A)

- A hyphen with a space on each side (`-`) is a descriptor separator in a Subject, beside the em and en dash, the
  colon and the opening bracket: "Yue Bailu - Magic & Martial Practice" names Yue Bailu. An unspaced hyphen is part
  of the name (Devlet-i Aliyye-i Mehraniye, Ak-Orda, Raiko-no-Ichibane, al-Khalid).
- **A page joins its subject only when the page's mapped type is the subject's.** The subject index's type is its
  registry type, else the type most of the pages that plainly belong to it share (a whole Subject, Canonical Display
  Name or Subject mention naming it). So "Falkenreich - Imperial Constitution & Institutions" (a Polity Constitution
  Reference, a polity page) joins Falkenreich as a document, and "Falkenreich - Imperial Diet - Institution" (an
  Institution Reference) stays an institution of its own. The rule holds for every way of joining (a Subject mention,
  the resolved Subject, a name with a role after it). Each page kept apart this way is listed for enrichment with the
  two types.
- **What remains of the likely splits.** The fixture world's Bailu and Falkenreich cases leave none. The real list
  can only be rerun on the server (no live system is touched here): `npm run wiki:import` into a scratch file, then
  the report's "Likely splits" section. Expected: Bailu's four pages gone from it; what is left is pairs the rule
  rightly does not join (different types, or names that only begin alike).

### 5. A failing subject: the cause, redirected references, and never silent (amendment B)

- **What `e_y3xk372fkt5czd4a` was.** Not something regrouping made and lost: an identity ruling's later incarnation
  (by every sign Mehrana al-Azraq, Mehrana's second, whose pages are the "Mehrana II al-Khalid" ones). W2b created
  a ruling's later incarnations only inside the person's own subject write, while every other page's mention of an
  incarnation's page already pointed at the incarnation. A subject written before Mehrana's (Akasha, Kawasaki Kumiko,
  Naeri Abd al-Khalid) whose text mentions a Mehrana II page therefore failed as a whole. The fixture reproduces it
  exactly; with the fix off, the failure reads "No entity e_… (Mehrana al-Azraq (incarnation 2 of Mehrana al-Khalid,
  by the owner's ruling “mehrana-al-khalid”))". To confirm the id on the server: after any import into that scratch
  file, `SELECT display_name, type_key FROM entities WHERE uid = 'e_y3xk372fkt5czd4a'`.
- **The fix.** Every entity a run refers to exists before any subject is written: the ruling's later incarnations
  are made with the other entities, up front.
- **A merge redirects every reference.** A subject an identity ruling merges into the person leaves a redirect
  (its entity id to the person's); every entity id in a subject's edit is passed through the redirects before it is
  sent, and the number redirected is in the report.
- **Never silent.** An edit that names an entity that does not exist fails with each such id and what it stands for
  (the subject and page it was derived from, an incarnation and its ruling, a merge, or "not an id this import
  derives"). A subject that fails is tried once more after all the others; one that fails again is listed with every
  page it leaves out of the wiki, the CLI exits 1 as before, and the summary says "Not in the wiki: its N pages (…)".
  Subjects written on the second try are listed too.

### 6. LegendKeeper image addresses in the words (amendment C)

- A LegendKeeper image address written in a block's words (pasted into text, a link's target, a caption) becomes the
  wiki's own address for the image (`/wiki-images/<aa>/<bb>/<sha>.webp`) when the wiki holds the asset; the words
  around it, and a full stop or comma after it, are kept. An image block's own `source` (an image still awaiting
  download) is state, not words, and is left alone.
- The report counts the addresses rewritten; one left (the asset not held) is counted, by table, column and row, by
  the completeness report, which stays unclean until it is gone.

### 7. Identity copies on relationship pages (amendment D)

- A copy that is a placeholder ("Not applicable …", "N/A", "shared relationship", "jointly owned" or held, "see the
  participants", "various") agrees with everyone; the report counts the placeholders.
- A copy agrees when it gives each participant's own value: one value every compared participant has, or a value
  listing each participant's own ("Khalidi (Mehrana); Vossic (Tarek)"), matched as whole words. A participant with
  no value of their own is not compared.
- Everything else is a genuine conflict, reported as a canon inconsistency for the sweep: Emine al-Noor's
  relationship page "Both adopted Menkheti" against her own "Khayali"; Zayn al-Mulk's "Menkheti" against his own
  "Khayali" (which W2b missed whenever the other participant's value matched). A copy no participant can be compared
  with is still listed, as before.

### 8. Missing images: what the running bridge does, and the owner's trigger (amendment E)

- **Confirmed:** the shadow sync's image pass fetches through the governor: `snapshots.imageFetcher(project, 'P4')`
  calls `downloadAsset` with the project's LegendKeeper client (operation `snapshot.image`, run by its governor), and
  stores the bytes in the snapshot store. But only for the pages a change snapshot takes after the first import; a
  full snapshot's sync is a dry check that fetches nothing. The 59 Bailu and Chengyuan images (their pages changed
  before the scratch import) would have waited for those pages to change again.
- **The owner's trigger:** `POST /api/admin/wiki/images/fetch?project=` (owner session, CSRF as every admin write;
  needs `WIKI_SHADOW_SYNC`). The running bridge imports the wiki again from the snapshots it has (unchanged subjects
  skipped by fingerprint) and fetches every missing image through the governor; the run appears in `GET
/api/admin/wiki/sync`. The runbook ("Wiki images", "Images no snapshot holds yet") gives the two console lines. No
  dashboard page yet; no new setting.
- The CLI's message now says exactly that: "this run cannot fetch it: the running bridge fetches it through the
  governor when a change snapshot takes its page, or at once with POST /api/admin/wiki/images/fetch".

### 9. Import version

`IMPORT_VERSION` is `w2b-2`, so the next import writes every page and image again and applies the new ruling.

## Consequences

- The owner's general ruling applies to Character Art pages created later, without another ruling.
- A specific ruling (say, one image of a character marked retired) still wins over the general one.
- A Subject's spaced-hyphen descriptor no longer splits a character; a page of another type named for a subject stays
  its own entity, listed for enrichment.
- No reference to an incarnation or a merged subject can fail a subject, and any failure names its entity ids and the
  pages it leaves out.
- Most pull requests skip about 2,800 image generations and conversions; the image budgets still guard every change to
  the image code. A change elsewhere that slows the image pass indirectly (in the importer, say) is caught only by the
  next run that touches the image code or a manual run (Actions, CI, Run workflow); run one by hand before W3.
