# ADR 0149 — FB-072: art from a ChatGPT file or a prepared upload, ZIPs included

**Status** Proposed, 17 December 2026. The owner's change of verdict on FB-072 (17 December 2026). It amends W5a.3's
agent import ([ADR 0139](0139-w5a3-agents-import-art-and-the-last-lk-sweeps-stop.md)) and the verdicts of W7a
([ADR 0145](0145-w7a-retiring-the-legendkeeper-era-code.md)), and lands before W7a.2, the pull request that would have
removed what it keeps.

## Context

**FB-072.** An agent (ChatGPT) could not import eight ZIPs of art the owner had attached to the conversation:
`wiki_image import` took an image only as base64 or a public https url. ChatGPT cannot send megabytes as base64, its
attachments have no public address, and a local path (`/mnt/data/…`) given as the url was refused with an internal
failure rather than words.

The LegendKeeper era had both missing ways in:

- **ChatGPT's file**: `upload_image` and `upload_image_archive` took a `file` argument declared with
  `openai/fileParams` (ADR 0049 decision 11, ADR 0075), which ChatGPT fills in with an attachment's temporary download
  link; the bridge fetched it through the guarded transport, behind the project's `fileSourceEnabled` setting
  (ADR 0057 decision 7).
- **The single-use binary endpoint** (`POST /uploads/<id>`, ADR 0041): `prepare_image_upload` gave an upload id, a
  capability bound to the file's hash, length and type, and ready-made scripts; an agent with a shell sent the file, and
  the upload tools took the id.

ADR 0145 removed both with the LegendKeeper tools (W7a.2's tools and, in W7a.4, the endpoint).

## Decisions

### 1. Two more sources for `wiki_image import`

- **`file`**: ChatGPT's conversation file, a top-level argument of `wiki_image` declared with
  `openai/fileParams: ['file']` (a file parameter must be a top-level field). Given alone, or with `import`'s choices.
  Downloaded through the existing guarded transport (`fetchToFile`, src/mcp/tools/upload-http.ts: https only, public
  addresses, every redirect hop checked, size capped while streaming). The project's `fileSourceEnabled` is kept: off,
  the call is refused before anything is fetched. The link is a capability: never stored, logged or answered. An expired
  link (401, 403, 404 or 410) says so, with ChatGPT's way to a fresh one.
- **`upload`**: an upload id, as `import.images[].upload`, after the new action **`prepare`** (`sha256`, `bytes`,
  `type`, `name`), which answers the upload id, the endpoint, the header and ready-made Python and curl scripts
  (src/images/upload-script.ts, shared). The endpoint, its capability store and its rules are unchanged (ADR 0041:
  single use, five minutes for the capability and fifteen for the received file, bound to the hash, length, type,
  project and connection; rate limits per address and per connection). An upload is this connection's alone; one used,
  not received, or expired is refused in words before anything is imported.
- **`import.credit`**: the credit of every image without its own, so a ZIP's images and the file are credited.

### 2. Either may be one image or a ZIP

- The file is put in the import's own folder (beside the image store, never in it) and removed when its batch ends; a
  received upload is moved there and its slot consumed.
- **A ZIP is read with the safe reader the owner's Gallery import uses** (src/images/archive-zip.ts), with its limits:
  `IMAGE_ARCHIVE_MAX_ENTRIES`, `IMAGE_ARCHIVE_MAX_UNCOMPRESSED_BYTES` (also the most a file or a ZIP upload may be),
  each entry within `UPLOAD_MAX_BYTES`, compression ratio, unsafe and nested entries. An entry's name is information
  only, never a path. Anything that is not an image is skipped and listed.
- **Each image is named from its file name** (tidied as the Gallery does), and the report gives its **folder** (null at
  the top level).
- **Outfits are suggested, never applied.** Where the last part of a folder's name matches the name or an alias of an
  outfit worn by what the batch depicts (or its person or lives), the image's report carries `suggestedOutfit`, and the
  answer says it was not applied. Only `outfit`, given, is applied (to every image, as before), and then nothing is
  suggested. Without `depicts` nothing is suggested: an outfit is someone's. Two outfits answering to the same words
  suggest neither.
- `WIKI_ART_IMPORT_MAX_IMAGES` counts the sources a call gives (a ZIP is one); `WIKI_ART_IMPORT_MAX_BYTES` counts the
  loose images' bytes; a ZIP's contents are held to the archive limits above, as the owner's import holds them.

### 3. The same pipeline as today's import

Unchanged from ADR 0139: each image converted once (WebP at quality 90, a WebP kept byte for byte) and deduplicated by
its fingerprint; one batch and **one revision** by the agent, on Review and revertible; **Unreviewed** unless a cited
ruling says otherwise; the credit recorded; and a batch that takes longer than the call waits runs in the background,
answered with a `jobId` the agent follows with `bridge_job_status`.

### 4. A url that is not a public https address

Refused before anything is fetched or stored, with words that name the two ways in: "url must be a public https
address, and this one was refused (…). For a file in the conversation or your sandbox (a local path such as
/mnt/data/art.zip), use wiki_image's file (ChatGPT's attachment) or prepare, then import.images[].upload; a ZIP of images
is accepted either way."

### 5. What stays and what goes

- **Stay, with their tests:** the endpoint (src/images/http.ts), the capability store (src/images/slots.ts and the
  `image_upload_slots` table), the guarded file fetch (`fetchToFile`, `resolveImage`'s file path) and the
  `fileSourceEnabled` setting.
- **Still go**, in W7a.2: the LegendKeeper tools that used them, `prepare_image_upload`, `upload_image`,
  `upload_image_archive` and `bridge_archive_status`.
- ADR 0145 is amended to match (its `src/images` row, decision 8 and the split); the guide's topic `art` says how to use
  the new ways in.
- A new stage, `FB-072`, names the new options among the newest (src/mcp/tool-stages.ts).

## Consequences

- An agent in ChatGPT imports attached art, a ZIP of a character's wardrobe included, in one call each; an agent with a
  shell sends files of any size up to the archive limit without base64.
- The tests (test/wiki/fb072-art-sources.test.ts): a ChatGPT file (a mocked download), single and ZIP, its expired link
  and the switch; a prepared upload through the real endpoint, single and ZIP, a wrong hash and an expired link refused,
  an upload used twice or by another connection; a local path refused clearly; a folder's outfit suggested but not
  applied, and applied only when given.
- W7a.2 moves the endpoint's own tests off the LegendKeeper tools onto `wiki_image`.
