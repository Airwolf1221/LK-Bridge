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
 */
import { readFile } from 'node:fs/promises';
import * as z from 'zod';
import type { ArtImports, AgentSource, ArtReport, BatchChoices } from '../../wiki/images/art-import.js';
import { ArtImportError } from '../../wiki/images/art-import.js';
import type { Thumbnails } from '../../wiki/images/thumbs.js';
import { AUTHORITY_ORDER } from '../../wiki/gallery.js';
import type { WikiService } from '../../wiki/service.js';
import { WikiError } from '../../wiki/store.js';
import type { McpToolContext, McpToolResult } from '../server.js';
import { checkTargetUrl, UploadHttpError } from './upload-http.js';
import { resolveImage, UploadSourceError } from './upload-source.js';
import { errorResult, render, type ProjectDeps, type ToolDeps } from './shape.js';
import { authorOf } from './wiki-write.js';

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
            name: z.string().trim().min(1).max(200).optional().describe('What to call the new image.'),
            credit: z
              .string()
              .trim()
              .min(1)
              .max(500)
              .optional()
              .describe('The artist and source, as you were given them (never guessed).'),
          })
          .strict(),
      )
      .min(1)
      .max(100),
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
      .describe('The period or form shown (a date dates it).'),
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
      `Image ${n}: the address was refused: ${why}. Nothing was imported.`,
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

/** Reads the call into the batch's sources and choices, refusing (before anything is fetched or stored) what it can. */
function prepare(
  svc: WikiService,
  slug: string,
  a: ImportArg,
  deps: ToolDeps,
): { sources: AgentSource[]; choices: BatchChoices } {
  const maxImages = deps.settings.wikiArtImportMaxImages ?? 20;
  const maxBytes = deps.settings.wikiArtImportMaxBytes ?? 64 * 1024 * 1024;
  if (a.images.length > maxImages)
    throw new Refusal(
      'TOO_MANY_IMAGES',
      `A call imports at most ${maxImages} images (WIKI_ART_IMPORT_MAX_IMAGES); this one gives ${a.images.length}. Nothing was imported: send the rest in another call.`,
    );
  // Data given in the conversation is sized before anything is decoded.
  const given = a.images.reduce(
    (n, i) =>
      n + (i.base64 !== undefined ? Math.floor((i.base64.replace(/^data:[^,]*,/, '').length * 3) / 4) : 0),
    0,
  );
  if (given > maxBytes)
    throw new Refusal(
      'TOO_LARGE',
      `The images come to more than ${maxBytes} bytes in all (WIKI_ART_IMPORT_MAX_BYTES). Nothing was imported: send them in smaller calls.`,
    );
  const sources: AgentSource[] = a.images.map((img, i) => {
    const n = i + 1;
    if ((img.base64 === undefined) === (img.url === undefined))
      throw new Refusal(
        'UPLOAD_SOURCE_INVALID',
        `Image ${n}: give exactly one of base64 or url. Nothing was imported.`,
      );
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
      credit: img.credit ?? null,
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
  const entity = (x: string) => svc.store.follow(svc.store.entity(svc.resolveMention(slug, x))).uid;
  const depicts = (a.depicts ?? []).map(entity);
  const outfit = a.outfit !== undefined ? entity(a.outfit) : undefined;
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
    },
  };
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
  try {
    const { sources, choices } = prepare(svc, slug, a, deps);
    batch = art.startAgent(svc, slug, sources, choices, {
      author: authorOf(ctx),
      ...(ctx?.tool ? { tool: ctx.tool } : {}),
      maxBytes: deps.settings.wikiArtImportMaxBytes ?? 64 * 1024 * 1024,
      ...(a.name ? { name: a.name } : {}),
    });
  } catch (e) {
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
        code: first?.code ?? (r.removed.length ? 'IMAGE_REMOVED' : 'NOTHING_IMPORTED'),
        message: first
          ? `Nothing was imported: ${first.file}: ${first.reason}`
          : r.removed.length
            ? 'Nothing was imported: these images were imported once and since removed (a revert); they are not made again.'
            : 'Nothing was imported.',
        jobId: b.uid,
        batch: b.uid,
        done: true,
        ...(r.skipped.length ? { skipped: r.skipped } : {}),
        ...(r.removed.length ? { removed: r.removed } : {}),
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
    })),
    ...(r.duplicates.length ? { duplicates: r.duplicates } : {}),
    ...(r.skipped.length ? { skipped: r.skipped } : {}),
    ...(r.removed.length ? { removed: r.removed } : {}),
    authority:
      'Imported images are unreviewed unless a cited ruling set otherwise: they establish nothing until the owner rules (the Gallery’s Unreviewed queue).',
    next: 'Their thumbnails follow, in order. Identify what each shows (depicts, outfit, period: wiki_guide topic gallery); place one in a document with ![words](its uid) in wiki_edit.',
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
