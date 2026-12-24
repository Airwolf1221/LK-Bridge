/**
 * W5a.3 (ADR 0139): agents import art. `wiki_image`'s `import` brings images from a conversation (base64, a `data:` URI
 * accepted) or from the web (a public https address) into the wiki's gallery, through the same pipeline as the owner's
 * import (src/wiki/images/art-import.ts): WebP at quality 90 unless already WebP (kept byte for byte), fingerprinted and
 * deduplicated, one import batch per call recording the agent and each image's host and credit, and ONE revision by
 * the agent, on Review and revertible.
 *
 * - Outbound fetching is the upload tools' own, unchanged (`resolveImage`, src/mcp/tools/upload-source.ts, over
 *   `fetchImage`, src/mcp/tools/upload-http.ts): https only, public addresses checked inside the connection's DNS
 *   lookup, port 443 unless allowlisted, every redirect hop checked, UPLOAD_MAX_BYTES, no `fetch`. Of an address only
 *   its host is ever kept or said; the address itself is never stored, logged or returned.
 * - Per call: at most WIKI_ART_IMPORT_MAX_IMAGES images and WIKI_ART_IMPORT_MAX_BYTES bytes in all.
 * - Authority stays unreviewed unless the call cites the owner's ruling (`rulings`) whose scope names what the image
 *   depicts (W5a.2's rule): checked here first, and again by the revision.
 * - The work runs in the background (the gallery's import runner); the call waits for it a while (`waitSeconds`), and
 *   past that answers with the batch, which the agent follows with `bridge_job_status` (jobId: the batch, `ib_…`).
 * - The answer gives each image's uid (new or already held) and its 320 px thumbnail as image content, so the agent sees
 *   what it brought in.
 *
 * FB-072 (ADR 0149): two more ways in, for files an agent holds but cannot send as base64 or a public address (eight
 * ZIPs of art attached in ChatGPT could not be imported):
 *
 * - `file`, ChatGPT's conversation file (declared with `openai/fileParams`), downloaded through the guarded transport
 *   (`fetchToFile`) when the project's `fileSourceEnabled` allows;
 * - an `upload` id: a file sent to the single-use binary endpoint (`POST /uploads/<id>`, ADR 0041, its rules unchanged)
 *   after `prepare` (`prepareUpload`), which answers the link and ready-made scripts.
 *
 * Either may be one image or a ZIP of images, read with the safe reader the owner's Gallery import uses: each image is
 * named from its file name, and the report gives its folder and the outfit a folder's name suggests (never applied).
 */
import { copyFile, readFile, rename } from 'node:fs/promises';
import * as z from 'zod';
import { DEFAULT_IMAGE_SETTINGS } from '../../config/tools.js';
import type { ImageService } from '../../images/service.js';
import { CAPABILITY_SCHEME, ZIP_CONTENT_TYPE } from '../../images/slots.js';
import { uploadScripts } from '../../images/upload-script.js';
import type { ArtImports, AgentSource, ArtReport, BatchChoices } from '../../wiki/images/art-import.js';
import { ArtImportError } from '../../wiki/images/art-import.js';
import { artistInTitle, creditsOf, sourceProblem, type Credits } from '../../wiki/images/credits.js';
import type { Thumbnails } from '../../wiki/images/thumbs.js';
import { AUTHORITY_ORDER } from '../../wiki/gallery.js';
import type { WikiService } from '../../wiki/service.js';
import { WikiError } from '../../wiki/store.js';
import type { McpToolContext, McpToolResult } from '../server.js';
import { checkTargetUrl, fetchToFile, UploadHttpError } from './upload-http.js';
import { FILE_URL_EXPIRED_HINT, resolveImage, UploadSourceError } from './upload-source.js';
import { errorResult, render, type ProjectDeps, type ToolDeps } from './shape.js';
import { authorOf, authorshipOf } from './wiki-write.js';
import { periodFact } from '../../wiki/gallery-page.js';
import { isForm, LONG_PERIOD_NOTE } from '../../wiki/period-heading.js';

/** How long a call waits for its batch by default, and at most (as bridge_job_status's wait_seconds). */
export const ART_WAIT_DEFAULT_S = 15;
export const ART_WAIT_MAX_S = 25;

/** What the import needs from the running bridge: the gallery's import runner and the thumbnail maker. */
export interface WikiArtRuntime {
  readonly wiki: () => WikiService | null;
  readonly art: () => ArtImports | null;
  readonly thumbs: () => Thumbnails | null;
}

const uidOrName = z.string().min(1).max(300);

/** FB-148: the credits an import takes, for each image and for the batch. */
const artistArg = z.union([
  z.string().trim().min(1).max(200),
  z.array(z.string().trim().min(1).max(200)).min(1).max(10),
]);
const sourceArg = z.string().trim().min(1).max(500);
const creditNoteArg = z.string().trim().min(1).max(500);

/** An image's credits: its own, else the batch's (W5a.3's `credit` read into them, the image's before the batch's). */
const creditsFor = (
  img: {
    artist?: string | string[] | undefined;
    source?: string | undefined;
    creditNote?: string | undefined;
    credit?: string | undefined;
  },
  a: ImportArg,
): Credits => {
  const own = creditsOf({
    artist: img.artist,
    source: img.source,
    creditNote: img.creditNote,
    credit: img.credit,
  });
  const batch = creditsOf({ artist: a.artist, source: a.source, creditNote: a.creditNote, credit: a.credit });
  return {
    artists: own.artists.length ? own.artists : batch.artists,
    source: own.source ?? batch.source,
    creditNote: own.creditNote ?? batch.creditNote,
  };
};

export const importArg = z
  .object({
    images: z
      .array(
        z
          .object({
            base64: z
              .string()
              .min(1)
              .optional()
              .describe(
                'The image’s bytes as base64 (a data: URI is accepted): an image given in the conversation.',
              ),
            url: z.string().min(1).max(2048).optional().describe('Or a public https address of the image.'),
            upload: z
              .string()
              .min(1)
              .max(64)
              .optional()
              .describe('Or the upload id of a file sent after prepare: one image or a ZIP of images.'),
            name: z.string().trim().min(1).max(200).optional().describe('What to call the new image.'),
            credit: z
              .string()
              .trim()
              .min(1)
              .max(500)
              .optional()
              .describe(
                'Older form of the credits: a name or handle becomes the artist, anything more the note.',
              ),
            artist: artistArg.optional().describe('Who made it, as the artist gives it (never guessed).'),
            source: sourceArg.optional().describe('A public link to the work, or where it came from.'),
            creditNote: creditNoteArg.optional().describe('“Commissioned”, “recoloured from the original”…'),
          })
          .strict(),
      )
      .min(1)
      .max(100)
      .optional()
      .describe('The images; with file, may be left out.'),
    credit: z
      .string()
      .trim()
      .min(1)
      .max(500)
      .optional()
      .describe('The credit of every image without its own (a ZIP’s images and the file’s included).'),
    artist: artistArg.optional().describe('The artist of every image without its own.'),
    source: sourceArg.optional().describe('The source of every image without its own.'),
    creditNote: creditNoteArg.optional().describe('The credit note of every image without its own.'),
    depicts: z
      .array(uidOrName)
      .max(50)
      .optional()
      .describe('Entities every image depicts (uid or any name).'),
    outfit: uidOrName.optional().describe('An outfit entity every image shows.'),
    period: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .optional()
      .describe(
        'A date (it dates the images) or a form in a few words (vampiric). Leave it out when neither is known.',
      ),
    authority: z
      .enum(AUTHORITY_ORDER)
      .optional()
      .describe('Only with rulings: the owner’s ruling, its scope naming what the images depict.'),
    rulings: z.array(z.string().min(1).max(100)).max(10).optional(),
    alsoHeld: z.boolean().optional().describe('Apply these choices to images the wiki already holds too.'),
    name: z.string().trim().min(1).max(200).optional().describe('The batch’s name.'),
    waitSeconds: z.number().int().min(0).max(ART_WAIT_MAX_S).optional(),
  })
  .strict();
export type ImportArg = z.infer<typeof importArg>;

/** FB-072 (ADR 0149): ChatGPT's conversation file, as ChatGPT fills it in (OpenAI Apps SDK, "Define file inputs"). */
export const fileArg = z
  .object({
    download_url: z.string().min(1).max(8192),
    file_id: z.string().min(1).max(256),
    mime_type: z.string().max(200).optional(),
    file_name: z.string().max(500).optional(),
  })
  .strict();
export type FileArg = z.infer<typeof fileArg>;

/** FB-072 (ADR 0149): `prepare`: the file to be sent to the binary endpoint. */
export const prepareArg = z
  .object({
    sha256: z
      .string()
      .regex(/^[0-9a-fA-F]{64}$/, '64 hex characters')
      .describe('The file’s SHA-256, hex.'),
    bytes: z
      .number()
      .int()
      .min(1)
      .max(20 * 1024 ** 3)
      .describe('Its size in bytes.'),
    type: z
      .enum(['image/png', 'image/jpeg', 'image/jpg', 'image/gif', 'image/webp', ZIP_CONTENT_TYPE])
      .describe(
        'Its type, checked against its first bytes when it arrives. application/zip: a ZIP of images.',
      ),
    name: z.string().trim().min(1).max(200).describe('Its file name.'),
  })
  .strict();
export type PrepareArg = z.infer<typeof prepareArg>;

const UPLOAD_ID = /^upl_[A-Za-z0-9_-]{22}$/;

/** FB-072 (ADR 0149): what a refused address says, naming the two ways in for a file the agent holds. */
export const LOCAL_FILE_WAYS =
  'For a file in the conversation or your sandbox (a local path such as /mnt/data/art.zip), use wiki_image’s file (ChatGPT’s attachment) or prepare, then import.images[].upload; a ZIP of images is accepted either way.';

/** What the call needs besides the wiki: the image pipeline (slots, the file switch), the caller and the limits. */
interface CallSources {
  readonly file?: FileArg | undefined;
  readonly images: ImageService | null;
  readonly projectId: string;
  readonly principal: string | null;
}

/** A source that could not be brought in (its image is skipped, with the code and words). */
class LoadRefusal extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

class Refusal extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly extra: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

/** The host of an address checked by the upload guard's own rules (shape, https, port, a literal public address). */
function checkedHost(raw: string, deps: ToolDeps, n: number): string {
  try {
    return checkTargetUrl(raw, deps.uploadGuard ?? {}).hostname.replace(/^\[|\]$/g, '');
  } catch (e) {
    const why = e instanceof UploadHttpError ? e.message : 'the address is not usable';
    throw new Refusal(
      'UPLOAD_URL_REFUSED',
      `Image ${n}: url must be a public https address, and this one was refused (${why}). ${LOCAL_FILE_WAYS} Nothing was imported.`,
    );
  }
}

/**
 * The owner's rulings an agent cites for an authority other than unreviewed must each have, in their scope, an entity
 * the images depict (or its person or lives): W5a.2's rule, said before anything is fetched. The revision checks again.
 */
function checkRulings(
  svc: WikiService,
  slug: string,
  depicts: readonly string[],
  rulings: readonly string[],
) {
  const w = svc.wiki(slug);
  const family = new Set<number>();
  for (const u of depicts) {
    const d = svc.store.follow(svc.store.entity(u));
    family.add(d.id);
    if (d.person_id !== null) family.add(d.person_id);
    for (const l of svc.db
      .prepare<[number], { id: number }>('SELECT id FROM entities WHERE person_id = ? AND deleted = 0')
      .all(d.person_id ?? d.id))
      family.add(l.id);
  }
  for (const r of rulings) {
    const id = svc.store.rulingId(r);
    const row = svc.db
      .prepare<[number], { wiki_id: number; summary: string }>(
        'SELECT wiki_id, summary FROM rulings WHERE id = ?',
      )
      .get(id);
    if (!row || row.wiki_id !== w.id) throw new WikiError('NOT_FOUND', `No ruling ${r}.`);
    const scope = svc.db
      .prepare<[number], { item_id: number }>(
        "SELECT item_id FROM ruling_scope WHERE ruling_id = ? AND item_kind = 'entity'",
      )
      .all(id);
    if (!scope.some((x) => family.has(x.item_id)))
      throw new Refusal(
        'RULING_REQUIRED',
        `Nothing was imported: the ruling ${r} (“${row.summary}”) is not about what these images depict. Set authority only citing a ruling of the owner’s, in this conversation, whose scope names what they depict (wiki_ruling); otherwise leave it out: the images stay unreviewed for the owner’s Gallery queue.`,
      );
  }
}

/** FB-148: the batch's own credits as the import's choices (each image's are on its source). */
function batchCreditChoices(a: ImportArg): { artist?: string[]; source?: string; creditNote?: string } {
  const c = creditsOf({
    artist: a.artist ?? null,
    source: a.source ?? null,
    creditNote: a.creditNote ?? null,
    credit: a.credit ?? null,
  });
  return {
    ...(c.artists.length ? { artist: [...c.artists] } : {}),
    ...(c.source ? { source: c.source } : {}),
    ...(c.creditNote ? { creditNote: c.creditNote } : {}),
  };
}

/** Reads the call into the batch's sources and choices, refusing (before anything is fetched or stored) what it can. */
function prepare(
  svc: WikiService,
  slug: string,
  a: ImportArg,
  deps: ToolDeps,
  call: CallSources,
  held: string[],
): { sources: AgentSource[]; choices: BatchChoices } {
  const maxImages = deps.settings.wikiArtImportMaxImages ?? 20;
  const maxBytes = deps.settings.wikiArtImportMaxBytes ?? 64 * 1024 * 1024;
  const images = a.images ?? [];
  const count = images.length + (call.file ? 1 : 0);
  if (count === 0)
    throw new Refusal(
      'UPLOAD_SOURCE_INVALID',
      'Nothing to import: give import.images (each base64, url or upload) or a file. Nothing was imported.',
    );
  if (count > maxImages)
    throw new Refusal(
      'TOO_MANY_IMAGES',
      `A call imports at most ${maxImages} images or files (WIKI_ART_IMPORT_MAX_IMAGES); this one gives ${count}. Nothing was imported: send the rest in another call.`,
    );
  // Data given in the conversation is sized before anything is decoded.
  const given = images.reduce(
    (n, i) =>
      n + (i.base64 !== undefined ? Math.floor((i.base64.replace(/^data:[^,]*,/, '').length * 3) / 4) : 0),
    0,
  );
  if (given > maxBytes)
    throw new Refusal(
      'TOO_LARGE',
      `The images come to more than ${maxBytes} bytes in all (WIKI_ART_IMPORT_MAX_BYTES). Nothing was imported: send them in smaller calls.`,
    );
  const sources: AgentSource[] = images.map((img, i) => {
    const n = i + 1;
    if ([img.base64, img.url, img.upload].filter((x) => x !== undefined).length !== 1)
      throw new Refusal(
        'UPLOAD_SOURCE_INVALID',
        `Image ${n}: give exactly one of base64, url or upload. Nothing was imported.`,
      );
    if (img.upload !== undefined) return uploadSource(img.upload, n, img, a, call, held);
    const host = img.url !== undefined ? checkedHost(img.url, deps, n) : null;
    if (img.url !== undefined && !deps.settings.upload.allowUrlSource)
      throw new Refusal(
        'UPLOAD_URL_SOURCE_DISABLED',
        'Fetching images from addresses is switched off on this bridge (UPLOAD_ALLOW_URL_SOURCE=false): send the image as base64. Nothing was imported.',
      );
    const input = img.base64 !== undefined ? { base64: img.base64 } : { url: img.url };
    return {
      name: img.name ?? null,
      host,
      credit: img.credit ?? a.credit ?? null,
      credits: creditsFor(img, a),
      load: async () => {
        try {
          // Fetched in the background, after the call may have answered: never tied to the call's own signal.
          const r = await resolveImage(input, deps.settings.upload, deps.uploadGuard);
          return Buffer.from(r.dataBase64, 'base64');
        } catch (e) {
          if (e instanceof UploadSourceError) throw new LoadRefusal(e.code, e.message);
          throw e;
        }
      },
    };
  });
  if (call.file) sources.push(fileSource(call.file, a, call, deps));
  const entity = (x: string) => svc.store.follow(svc.store.entity(svc.resolveMention(slug, x))).uid;
  const depicts = (a.depicts ?? []).map(entity);
  const outfit = a.outfit !== undefined ? entity(a.outfit) : undefined;
  // FB-148: a name that holds the artist, or a source that holds a sign-in, is refused before anything is fetched.
  const wikiArtists = svc.db
    .prepare<[string], { t: string }>(
      `SELECT DISTINCT f.value_text AS t FROM facts f JOIN entities e ON e.id = f.subject_id JOIN wikis w ON w.id = f.wiki_id
        WHERE w.slug = ? AND f.property = 'artist' AND f.deleted = 0 AND e.deleted = 0 AND f.value_text IS NOT NULL`,
    )
    .all(slug)
    .map((r) => r.t);
  const depictedNames = depicts.flatMap((d) =>
    svc.db
      .prepare<[string], { t: string }>(
        `SELECT f.value_text AS t FROM facts f JOIN entities e ON e.id = f.subject_id
          WHERE e.uid = ? AND f.property IN ('name', 'alias') AND f.deleted = 0 AND f.value_text IS NOT NULL`,
      )
      .all(d)
      .map((r) => r.t),
  );
  sources.forEach((src, i) => {
    const c = src.credits;
    const problem = c?.source ? sourceProblem(c.source) : null;
    if (problem) throw new Refusal('SOURCE_REFUSED', `Image ${i + 1}: ${problem} Nothing was imported.`);
    if (!src.name) return;
    const r = artistInTitle(src.name, { own: c?.artists ?? [], wiki: wikiArtists, depicted: depictedNames });
    if (r)
      throw new Refusal(
        'ARTIST_IN_TITLE',
        `Image ${i + 1}: not titled “${src.name}”: ${r.message} Nothing was imported.`,
      );
  });
  const rulings = a.rulings ?? [];
  if (a.authority !== undefined && a.authority !== 'unreviewed') {
    if (!rulings.length)
      throw new Refusal(
        'RULING_REQUIRED',
        `Nothing was imported: authority ${a.authority} is the owner’s to rule on. Leave it out (the images arrive unreviewed, for the owner’s Gallery queue), or record the owner’s own words in this conversation with wiki_ruling, its scope naming what the images depict, and cite it (rulings).`,
      );
    if (!depicts.length)
      throw new Refusal(
        'RULING_REQUIRED',
        'Nothing was imported: a ruling on authority must be about what the images depict, so give depicts with it.',
      );
    checkRulings(svc, slug, depicts, rulings);
  }
  return {
    sources,
    choices: {
      ...(depicts.length ? { depicts } : {}),
      ...(outfit ? { outfit } : {}),
      ...(a.period ? { period: a.period } : {}),
      ...(a.authority ? { authority: a.authority } : {}),
      ...(a.alsoHeld ? { alsoHeld: true } : {}),
      ...(rulings.length && a.authority && a.authority !== 'unreviewed' ? { rulings } : {}),
      // FB-148: the batch's credits, for files the wiki already holds (applied only with alsoHeld).
      ...batchCreditChoices(a),
    },
  };
}

/**
 * FB-072 (ADR 0149): a file sent to the binary endpoint, checked now (this connection prepared it in this project, and it
 * has arrived and not expired), held for this call, and moved to the import's own folder when the batch fetches it.
 */
function uploadSource(
  id: string,
  n: number,
  img: {
    name?: string | undefined;
    credit?: string | undefined;
    artist?: string | string[] | undefined;
    source?: string | undefined;
    creditNote?: string | undefined;
  },
  a: ImportArg,
  call: CallSources,
  held: string[],
): AgentSource {
  const imgs = call.images;
  if (!imgs)
    throw new Refusal(
      'IMAGES_UNAVAILABLE',
      `Image ${n}: uploads are not available on this bridge; send the image as base64. Nothing was imported.`,
    );
  const slot =
    UPLOAD_ID.test(id) && call.principal !== null
      ? imgs.slots.slotFor(id, call.projectId, call.principal)
      : null;
  if (!slot)
    throw new Refusal(
      'UPLOAD_ID_UNKNOWN',
      `Image ${n}: no upload ${id} was prepared by this connection in this project. Call wiki_image with prepare first. Nothing was imported.`,
    );
  if (slot.state === 'prepared' || slot.state === 'receiving')
    throw new Refusal(
      'UPLOAD_NOT_RECEIVED',
      `Image ${n}: upload ${id} has not been received: run the script prepare gave (it answers “received”), then import again. Nothing was imported.`,
    );
  if (slot.state === 'consumed')
    throw new Refusal(
      'UPLOAD_ID_USED',
      `Image ${n}: upload ${id} was already imported; each upload works once. Nothing was imported.`,
    );
  if (imgs.slots.receivedPath(slot) === null)
    throw new Refusal(
      'UPLOAD_EXPIRED',
      `Image ${n}: upload ${id} expired (a received file waits 15 minutes): prepare and send it again. Nothing was imported.`,
    );
  if (!imgs.slots.hold(id))
    throw new Refusal(
      'UPLOAD_ID_USED',
      `Image ${n}: upload ${id} is being used by another call at this moment. Nothing was imported.`,
    );
  held.push(id);
  return {
    name: img.name ?? null,
    host: null,
    credit: img.credit ?? a.credit ?? null,
    credits: creditsFor(img, a),
    label: slot.name,
    toFile: async (path) => {
      try {
        const from = imgs.slots.receivedPath(slot);
        if (!from)
          throw new LoadRefusal(
            'UPLOAD_EXPIRED',
            `Upload ${id} expired before it was imported: send it again.`,
          );
        try {
          await rename(from, path);
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code !== 'EXDEV') throw e;
          await copyFile(from, path);
        }
        await imgs.slots.consume(slot);
      } finally {
        imgs.slots.release(id);
      }
    },
  };
}

/** FB-072 (ADR 0149): ChatGPT's conversation file, downloaded when the batch runs (its link is never kept or said). */
function fileSource(f: FileArg, a: ImportArg, call: CallSources, deps: ToolDeps): AgentSource {
  if (call.images && !call.images.fileSourceEnabled(call.projectId))
    throw new Refusal(
      'UPLOAD_FILE_SOURCE_DISABLED',
      'ChatGPT’s file source is switched off for this project (the owner’s setting fileSourceEnabled): use prepare, then import.images[].upload, or ask the owner. Nothing was imported.',
    );
  const max = (deps.settings.images ?? DEFAULT_IMAGE_SETTINGS).archiveMaxUncompressedBytes;
  const up = deps.settings.upload;
  return {
    name: null,
    host: null,
    credit: a.credit ?? null,
    credits: creditsFor({}, a),
    label: f.file_name?.trim().slice(0, 200) || 'the conversation file',
    toFile: async (path) => {
      try {
        await fetchToFile(f.download_url, path, {
          ...(deps.uploadGuard ?? {}),
          maxBytes: max,
          timeoutMs: Math.max(up.fetchTimeoutMs, up.putTimeoutMs ?? 120_000),
          maxRedirects: 3,
        });
      } catch (e) {
        if (!(e instanceof UploadHttpError)) throw e;
        if (e.reason === 'bad_status' && [401, 403, 404, 410].includes(e.status ?? 0))
          throw new LoadRefusal(
            'FILE_URL_EXPIRED',
            `The file's link no longer works (HTTP ${String(e.status)}): ChatGPT's file links are temporary. ${FILE_URL_EXPIRED_HINT}`,
          );
        if (e.reason === 'too_large')
          throw new LoadRefusal(
            'UPLOAD_TOO_LARGE',
            `The file is larger than IMAGE_ARCHIVE_MAX_UNCOMPRESSED_BYTES (${max} bytes): split it.`,
          );
        if (['blocked_address', 'blocked_port', 'invalid_url', 'redirect'].includes(e.reason))
          throw new LoadRefusal('UPLOAD_URL_REFUSED', `The file's link was refused: ${e.message}`);
        throw new LoadRefusal('UPLOAD_URL_FAILED', `The file could not be downloaded: ${e.message}`);
      }
    },
  };
}

/**
 * FB-072 (ADR 0149): `wiki_image`'s `prepare`: a single-use capability for the binary endpoint, bound to the file's hash,
 * length and type, this project and this connection (src/images/slots.ts, unchanged), with ready-made scripts.
 */
export function prepareUpload(
  deps: ToolDeps,
  pd: ProjectDeps,
  p: PrepareArg,
  ctx: McpToolContext | undefined,
): McpToolResult {
  const imgs = pd.services?.images ?? null;
  if (!imgs || !pd.publicUrl)
    return errorResult(
      {
        code: 'IMAGES_UNAVAILABLE',
        message:
          'Uploads are not available on this bridge (no image pipeline or public address): send base64.',
      },
      pd,
    );
  const principal = ctx?.principal?.principalId ?? null;
  if (principal === null || ctx?.scope === 'read')
    return errorResult({ code: 'POLICY_DENIED', message: 'prepare needs a connection that may write.' }, pd);
  const wait = imgs.rate.prepare.retryAfterMs(principal);
  if (wait > 0)
    return errorResult(
      {
        code: 'RATE_LIMITED',
        message: `Too many uploads prepared by this connection in the last hour (IMAGE_UPLOAD_RATE_PER_PRINCIPAL). Try again in ${Math.ceil(wait / 60_000)} minute(s).`,
        retryAfterSeconds: Math.ceil(wait / 1000),
      },
      pd,
    );
  const zip = p.type === ZIP_CONTENT_TYPE;
  const cap = zip
    ? (deps.settings.images ?? DEFAULT_IMAGE_SETTINGS).archiveMaxUncompressedBytes
    : deps.settings.upload.maxBytes;
  if (p.bytes > cap)
    return errorResult(
      {
        code: 'UPLOAD_TOO_LARGE',
        message: zip
          ? `The ZIP is larger than IMAGE_ARCHIVE_MAX_UNCOMPRESSED_BYTES (${cap} bytes): split it.`
          : `The image is larger than UPLOAD_MAX_BYTES (${cap} bytes).`,
      },
      pd,
    );
  imgs.rate.prepare.hit(principal);
  const contentType = p.type === 'image/jpg' ? 'image/jpeg' : p.type;
  const sha256 = p.sha256.toLowerCase();
  const prepared = imgs.slots.prepare({
    projectId: pd.project.id,
    principalId: principal,
    sha256,
    byteLength: p.bytes,
    contentType,
    name: p.name,
  });
  const url = `${pd.publicUrl.replace(/\/+$/, '')}/uploads/${prepared.uploadId}`;
  return render(
    {
      upload: prepared.uploadId,
      endpoint: { method: 'POST', url },
      header: `Authorization: ${CAPABILITY_SCHEME} ${prepared.token}`,
      capabilityExpiresAt: new Date(prepared.tokenExpiresAt).toISOString(),
      fileExpiresAt: new Date(prepared.expiresAt).toISOString(),
      bound: { sha256, bytes: p.bytes, type: contentType },
      scripts: uploadScripts({ url, token: prepared.token, sha256, length: p.bytes }),
      next: `Run a script with the file's path (python3 upload.py ./${zip ? 'art.zip' : 'image.png'}); it answers "received". Then, within 15 minutes: wiki_image { import: { images: [{ upload: "${prepared.uploadId}" }], credit, depicts } }.`,
      note: 'The link works once, for 5 minutes, for this file only, in this project and this connection. Keep the header out of URLs and logs.',
    },
    pd,
  );
}

/** Waits for `p` at most `seconds`; true when it settled. */
async function settledWithin(p: Promise<unknown>, seconds: number): Promise<boolean> {
  if (seconds <= 0) return false;
  let timer: NodeJS.Timeout | undefined;
  const r = await Promise.race([
    p.then(
      () => true,
      () => true,
    ),
    new Promise<boolean>((res) => (timer = setTimeout(() => res(false), seconds * 1000))),
  ]);
  if (timer) clearTimeout(timer);
  return r;
}

/** `wiki_image import`: validates, starts the batch, waits a while, answers. Refused unless the wiki takes writes. */
export async function importArt(
  deps: ToolDeps,
  pd: ProjectDeps,
  rt: WikiArtRuntime,
  a: ImportArg,
  ctx: McpToolContext | undefined,
  file?: FileArg,
): Promise<McpToolResult> {
  const svc = rt.wiki();
  const art = rt.art();
  if (!svc)
    return errorResult(
      {
        code: 'WIKI_UNAVAILABLE',
        message: 'The wiki is not open here (WIKI_ENABLED is off, or it failed to open).',
      },
      pd,
    );
  if (!art)
    return errorResult(
      {
        code: 'WIKI_IMAGES_UNAVAILABLE',
        message: 'The wiki’s image store is not set up here: nothing can be imported.',
      },
      pd,
    );
  const slug = pd.project.name;
  let batch: { batch: string; done: Promise<void> };
  // FB-072: the uploads this call holds, let go if it is refused before its batch starts (the batch lets go of each).
  const held: string[] = [];
  const call: CallSources = {
    file,
    images: pd.services?.images ?? null,
    projectId: pd.project.id,
    principal: ctx?.principal?.principalId ?? null,
  };
  try {
    const { sources, choices } = prepare(svc, slug, a, deps, call, held);
    batch = art.startAgent(svc, slug, sources, choices, {
      ...authorshipOf(ctx),
      maxBytes: deps.settings.wikiArtImportMaxBytes ?? 64 * 1024 * 1024,
      ...(a.name ? { name: a.name } : {}),
    });
  } catch (e) {
    for (const id of held) call.images?.slots.release(id);
    if (e instanceof Refusal) return errorResult({ code: e.code, message: e.message, ...e.extra }, pd);
    if (e instanceof WikiError || e instanceof ArtImportError)
      return errorResult({ code: e.code, message: e.message }, pd);
    throw e;
  }
  await settledWithin(batch.done, a.waitSeconds ?? ART_WAIT_DEFAULT_S);
  return batchAnswer(svc, art, rt.thumbs(), pd, batch.batch);
}

/** A batch the caller started, or null (another's, or none: answered exactly like an unknown job). */
export function ownBatch(rt: WikiArtRuntime, slug: string, batch: string, ctx: McpToolContext | undefined) {
  const svc = rt.wiki();
  const art = rt.art();
  if (!svc || !art || !/^ib_[0-9a-z]{16}$/.test(batch)) return null;
  try {
    const b = art.status(svc, slug, batch);
    return b.author !== null && b.author === authorOf(ctx) ? { svc, art } : null;
  } catch {
    return null;
  }
}

/** bridge_job_status for a batch an agent started (`ib_…`): waits as asked, then the same answer as the import's. */
export async function followBatch(
  rt: WikiArtRuntime,
  pd: ProjectDeps,
  batch: string,
  wait: number | undefined,
  ctx: McpToolContext | undefined,
): Promise<McpToolResult | null> {
  const own = ownBatch(rt, pd.project.name, batch, ctx);
  if (!own) return null;
  if (wait !== undefined) {
    const until = Date.now() + Math.min(ART_WAIT_MAX_S, wait) * 1000;
    while (Date.now() < until && own.art.status(own.svc, pd.project.name, batch).state === 'running')
      await new Promise((r) => setTimeout(r, 200));
  }
  return batchAnswer(own.svc, own.art, rt.thumbs(), pd, batch);
}

/** The answer for a batch: still running (follow it), failed (why), or done (each image, with its thumbnail). */
async function batchAnswer(
  svc: WikiService,
  art: ArtImports,
  thumbs: Thumbnails | null,
  pd: ProjectDeps,
  batch: string,
): Promise<McpToolResult> {
  const b = art.status(svc, pd.project.name, batch);
  if (b.state === 'running')
    return render(
      {
        jobId: b.uid,
        batch: b.uid,
        status: 'running',
        done: false,
        progress: b.progress,
        next: 'bridge_job_status {jobId: this batch, wait_seconds: 25} until done; never import the same images again meanwhile.',
      },
      pd,
    );
  const r = b.report;
  if (b.state !== 'done' || !r)
    return errorResult(
      {
        code: r?.errorCode ?? 'IMPORT_FAILED',
        message: r?.error ?? 'The import did not finish.',
        jobId: b.uid,
        batch: b.uid,
        done: true,
      },
      pd,
    );
  const images = [
    ...r.created.map((c) => ({ ...c, new: true as const })),
    ...r.held.map((h) => ({ ...h, new: false as const })),
  ];
  if (!images.length) {
    const first = r.skipped[0] ?? null;
    return errorResult(
      {
        code:
          first?.code ??
          (r.binned?.length ? 'IMAGE_IN_BIN' : r.removed.length ? 'IMAGE_REMOVED' : 'NOTHING_IMPORTED'),
        message: first
          ? `Nothing was imported: ${first.file}: ${first.reason}`
          : r.binned?.length
            ? `Nothing was imported: ${r.binned.map((b) => b.name).join(', ')} ${r.binned.length === 1 ? 'is' : 'are'} in the bin, waiting to be deleted for good; no second image is made. Only the owner takes an image out of the bin.`
            : r.removed.length
              ? 'Nothing was imported: these images were imported once and since removed (a revert); they are not made again.'
              : 'Nothing was imported.',
        jobId: b.uid,
        batch: b.uid,
        done: true,
        ...(r.skipped.length ? { skipped: r.skipped } : {}),
        ...(r.removed.length ? { removed: r.removed } : {}),
        ...(r.binned?.length ? { inBin: r.binned } : {}),
      },
      pd,
    );
  }
  const body = {
    jobId: b.uid,
    batch: b.uid,
    status: 'done',
    done: true,
    ...(r.revision
      ? { revision: r.revision, revert: `wiki_revert ${r.revision} undoes the whole batch` }
      : {}),
    images: images.map((x, i) => ({
      n: i + 1,
      image: x.image,
      name: x.name,
      new: x.new,
      ...(x.new ? {} : { alreadyHeld: true, choicesApplied: (x as { applied?: boolean }).applied === true }),
      ...(x.host ? { from: x.host } : {}),
      ...(x.credit ? { credit: x.credit } : {}),
      ...('artists' in x && x.artists?.length ? { artists: x.artists } : {}),
      ...('artistFromFileName' in x && x.artistFromFileName
        ? {
            fromFileName: `The file’s name gave the artist “${x.artistFromFileName}”: recorded in its credits and left out of the title.`,
          }
        : 'fileTitle' in x && x.fileTitle
          ? {
              fromFileName: `Titled from the file’s name “${x.fileTitle}”, without what a title may not hold.`,
            }
          : {}),
      ...(x.folder !== undefined ? { folder: x.folder } : {}),
      ...(x.suggestedOutfit ? { suggestedOutfit: x.suggestedOutfit } : {}),
    })),
    ...(images.some((x) => x.suggestedOutfit)
      ? {
          outfits:
            'suggestedOutfit: a ZIP folder’s name matches that outfit of what the images depict. It was NOT applied: look at each image, then set the outfit where it fits (wiki_revision on the image).',
        }
      : {}),
    ...(r.duplicates.length ? { duplicates: r.duplicates } : {}),
    ...(r.skipped.length ? { skipped: r.skipped } : {}),
    ...(r.removed.length ? { removed: r.removed } : {}),
    ...(r.binned?.length ? { inBin: r.binned } : {}),
    authority:
      'Imported images are unreviewed unless a cited ruling set otherwise: they establish nothing until the owner rules (the Gallery’s Unreviewed queue).',
    next: 'Their thumbnails follow, in order. Identify what each shows (depicts, outfit, period: wiki_guide topic gallery); place one in a document with ![words](its uid) in wiki_edit.',
    // UI-4, part 5: a nudge, never a refusal.
    ...(b.choices.period &&
    !isForm(b.choices.period) &&
    !periodFact(svc, svc.wiki(pd.project.name).id, b.choices.period).start
      ? { periodNote: LONG_PERIOD_NOTE }
      : {}),
  };
  const result = render(body, pd);
  return withThumbnails(result, images, thumbs);
}

/** The result with each image's 320 px thumbnail after the JSON (or why it cannot be shown, in its place). */
async function withThumbnails(
  result: McpToolResult,
  images: readonly (ArtReport['created'][number] | ArtReport['held'][number])[],
  thumbs: Thumbnails | null,
): Promise<McpToolResult> {
  const content = [...result.content];
  for (const [i, x] of images.entries()) {
    const why = (w: string) =>
      content.push({
        type: 'text',
        text: `Image ${i + 1} (${x.name}) cannot be shown: ${w}. Do not describe it.`,
      });
    if (!thumbs || !x.sha) {
      why('the image store is not set up here');
      continue;
    }
    try {
      await thumbs.ensure(x.sha, 320);
      const bytes = await readFile(thumbs.pathOf(x.sha, 320));
      content.push({ type: 'image', data: bytes.toString('base64'), mimeType: 'image/webp' });
    } catch (e) {
      why(e instanceof Error ? e.message : String(e));
    }
  }
  return { ...result, content };
}
