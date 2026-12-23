/**
 * W4b.2 (ADR 0121, amendment 1): `wiki_image`, read-only. An agent SEES the wiki's images, from its own image store
 * (WIKI_IMAGE_DIR), never LegendKeeper: the owner treats character art as literal canon for appearance, and
 * `arkona_get_art` is withdrawn in primary.
 *
 * - Given an entity (any name): the images that depict it or one of its lives, approved reference images first, then
 *   alternatives, then mood pieces; unreviewed and retired ones only when asked. Each with its name, authority, outfit,
 *   period and the notes pinned on it.
 * - Given an image entity: that image.
 * - W5a (ADR 0133): a queue agents work through, oldest first: `unidentified` (depicting nothing) or `unreviewed` (no
 *   ruling on its authority), narrowed to one import batch on request; each image with its facts, batch and file name.
 * - W5a: `asOf` on every form: an image whose period is dated applies only within those dates (src/wiki/gallery.ts).
 *
 * - W5a.3 (ADR 0139): `import` brings images in from the conversation (base64) or the web (a public https address),
 *   through the owner's import pipeline, as one revision by the agent (src/mcp/tools/wiki-art.ts). So the tool is a
 *   write tool now (as wiki_feedback and wiki_collection, its reads run at read access); it reaches the open web.
 * - FB-072 (ADR 0149): `file`, ChatGPT's conversation file (declared in `openai/fileParams`), and `prepare`, a link and
 *   script for the binary endpoint whose upload id `import` then takes. Either may be one image or a ZIP of images.
 *
 * Paged (a few images a call). Each image is returned as MCP image content after the JSON, scaled for the model (its
 * longest side at most 1,568 px, never enlarged; src/wiki/images/derive.ts), from the stored file, which is never altered.
 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import * as z from 'zod';
import { deriveInline, fitWithin, MAX_EDGE } from '../../wiki/images/derive.js';
import { relativePathOf } from '../../wiki/images/store.js';
import {
  AUTHORITY_WORDS,
  galleryImage,
  imageQueue,
  imagesDepicting,
  selfAndLives,
  type GalleryImage,
  type Moment,
} from '../../wiki/gallery.js';
import type { WikiService } from '../../wiki/service.js';
import { WikiError, type FactRow } from '../../wiki/store.js';
import type { McpToolProvider, McpToolResult } from '../server.js';
import { defineTool } from './define.js';
import { errorResult, projectArg, withProject, type ToolDeps } from './shape.js';
import { dateOf, wikiCall } from './wiki.js';
import { fileArg, importArg, importArt, prepareArg, prepareUpload, type WikiArtRuntime } from './wiki-art.js';
import { SHADOW_REFUSAL } from './wiki-write.js';

/** The most images one call returns (each is image content the model reads). */
export const WIKI_IMAGE_MAX = 6;
const WIKI_IMAGE_DEFAULT = 4;

type Picked = GalleryImage;

/** One image's record: what it depicts, its authority, outfit, period and pinned notes. */
function describe(svc: WikiService, p: Picked, asOf: boolean) {
  const facts = svc.db
    .prepare<[number], FactRow>(
      "SELECT * FROM facts WHERE subject_id = ? AND deleted = 0 AND property IN ('depicts', 'outfit', 'period') ORDER BY property, start_lo, id",
    )
    .all(p.id);
  const views = facts.map((f) => ({ f, v: svc.factView(f) }));
  const texts = (prop: string) =>
    views
      .filter((x) => x.f.property === prop)
      .map((x) => {
        // W5a: an outfit is an entity, named by its name.
        const v = x.v.value as unknown;
        const value =
          typeof v === 'string'
            ? v
            : v && typeof v === 'object' && 'name' in v && typeof v.name === 'string'
              ? v.name
              : JSON.stringify(v);
        return x.v.start ? `${value} (${x.v.start})` : value;
      });
  const depicts = views
    .filter((x) => x.f.property === 'depicts' && x.f.value_entity !== null)
    .map((x) => {
      const e = svc.store.entity(x.f.value_entity!);
      return { entity: e.uid, name: e.display_name };
    });
  const notes = svc.db
    .prepare<[number], { uid: string; region: string; text: string; canon: number | null }>(
      'SELECT uid, region, text, canon FROM image_notes WHERE image_id = ? AND deleted = 0 ORDER BY id',
    )
    .all(p.id)
    .map((n) => ({
      note: n.uid,
      text: n.text,
      ...(n.canon === 1 ? { canon: 'what this region shows is canon' } : {}),
      ...(n.canon === 0 ? { canon: 'what this region shows is not canon' } : {}),
      region: JSON.parse(n.region) as unknown,
    }));
  const shown = fitWithin(p.width, p.height, MAX_EDGE);
  // W5a: the batches it arrived in, with the file's name as it arrived.
  const batches = svc.db
    .prepare<[number], { uid: string; name: string; file_name: string | null }>(
      `SELECT b.uid, b.name, i.file_name FROM image_batch_items i JOIN image_batches b ON b.id = i.batch_id
        WHERE i.image_id = ? ORDER BY b.id`,
    )
    .all(p.id)
    .map((b) => ({ batch: b.uid, name: b.name, ...(b.file_name ? { file: b.file_name } : {}) }));
  return {
    image: p.uid,
    name: p.name,
    authority: p.authority,
    authorityMeans: AUTHORITY_WORDS[p.authority],
    ...(asOf && !p.applies
      ? { appliesThen: false, appliesNote: 'Its dated period does not reach the date asked.' }
      : {}),
    ...(batches.length ? { batches } : {}),
    ...(depicts.length ? { depicts } : {}),
    ...(texts('outfit').length ? { outfit: texts('outfit').join('; ') } : {}),
    ...(texts('period').length ? { period: texts('period').join('; ') } : {}),
    // FB-148: who made it, as its credits say (never in its title; never an entity).
    credits: {
      artists: p.artists,
      ...(p.source ? { source: p.source } : {}),
      ...(p.creditNote ? { note: p.creditNote } : {}),
      ...(p.artists.length ? {} : { none: 'No artist recorded: never guess one.' }),
    },
    ...(notes.length ? { notes } : {}),
    stored: { width: p.width, height: p.height },
    shownAtMost: shown,
  };
}

export function wikiImageTool(
  deps: ToolDeps,
  wiki: () => WikiService | null,
  imageDir: () => string | null,
  o: { mode?: 'shadow' | 'primary'; art?: WikiArtRuntime['art']; thumbs?: WikiArtRuntime['thumbs'] } = {},
): McpToolProvider {
  const rt: WikiArtRuntime = { wiki, art: o.art ?? (() => null), thumbs: o.thumbs ?? (() => null) };
  return defineTool({
    name: 'wiki_image',
    title: 'See the wiki’s images, or import art',
    access: 'write',
    description:
      'SEE images from the wiki’s store, as image content after the JSON. Call it before describing appearance: approved reference art is literal canon. entity (any name): images depicting it or its lives, approved first; unreviewed and retired only when asked. An image entity: that image. queue unidentified or unreviewed, oldest first, optionally one batch. asOf: dated periods apply only then. nextCursor for more. import: art from base64, a public https url, file (ChatGPT’s attachment) or an upload (prepare gives a link and script for a file in your sandbox); a file or upload may be a ZIP. With artist, source, creditNote (never in the name), depicts, outfit, period; one revision, revertible; unreviewed unless rulings; each image’s uid and thumbnail, or a jobId for bridge_job_status. Never a local path as url. Topics gallery, art. Never describe an image you could not see. Cost: none.',
    inputSchema: z.object({
      entity: z
        .string()
        .min(1)
        .max(300)
        .optional()
        .describe('An entity (uid, address or any name), or an image entity for that image alone.'),
      queue: z
        .enum(['unidentified', 'unreviewed'])
        .optional()
        .describe(
          'A queue instead of an entity: images depicting nothing, or with no ruling on their authority.',
        ),
      batch: z
        .string()
        .regex(/^ib_[0-9a-z]{16}$/)
        .optional()
        .describe('With queue: only this import batch (ib_…).'),
      asOf: z
        .string()
        .min(1)
        .max(200)
        .optional()
        .describe('A date: only images that apply then (a dated period).'),
      unreviewed: z.boolean().optional().describe('Also the unreviewed images (they establish nothing).'),
      retired: z.boolean().optional().describe('Also the retired images (no longer canon).'),
      limit: z
        .number()
        .int()
        .min(1)
        .max(WIKI_IMAGE_MAX)
        .optional()
        .describe(`Images this call (default ${WIKI_IMAGE_DEFAULT}, at most ${WIKI_IMAGE_MAX}).`),
      cursor: z
        .string()
        .regex(/^\d{1,9}$/)
        .optional()
        .describe('The previous answer’s nextCursor.'),
      import: importArg
        .optional()
        .describe(
          'Import instead of reading: {images: [{base64 | url | upload, name, artist, source, creditNote}], artist, source, creditNote, depicts, outfit, period, alsoHeld, waitSeconds}.',
        ),
      file: fileArg
        .optional()
        .describe(
          'In ChatGPT: an attached image or ZIP of images to import (ChatGPT fills it in); with import’s choices, or alone.',
        ),
      prepare: prepareArg
        .optional()
        .describe(
          'For a file in your sandbox: its sha256, bytes, type and name; answers an upload id, a link and a script. Run it, then import { images: [{ upload }] }.',
        ),
      project: projectArg,
    }),
    // W5a.3 (ADR 0139): import writes the wiki and fetches from the open web.
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    // FB-072 (ADR 0149): ChatGPT fills `file` in with the conversation's attachment.
    meta: { 'openai/fileParams': ['file'] },
    handler: async (a, ctx) => {
      if (a.prepare !== undefined) {
        const p = a.prepare;
        if (a.entity !== undefined || a.queue !== undefined || a.import !== undefined || a.file !== undefined)
          return withProject(deps, a.project, 'read', (pd) =>
            errorResult(
              {
                code: 'INVALID',
                message: 'prepare stands alone: send the file with its script, then import its upload.',
              },
              pd,
            ),
          );
        return withProject(deps, a.project, 'write', (pd) =>
          o.mode === 'primary'
            ? prepareUpload(deps, pd, p, ctx)
            : errorResult({ code: 'WIKI_SHADOW', message: SHADOW_REFUSAL }, pd),
        );
      }
      if (a.import !== undefined || a.file !== undefined) {
        const imp = a.import ?? {};
        const file = a.file;
        if (a.entity !== undefined || a.queue !== undefined)
          return withProject(deps, a.project, 'read', (pd) =>
            errorResult(
              { code: 'INVALID', message: 'import stands alone: give it without entity or queue.' },
              pd,
            ),
          );
        return withProject(deps, a.project, 'write', (pd) =>
          o.mode === 'primary'
            ? importArt(deps, pd, rt, imp, ctx, file)
            : errorResult({ code: 'WIKI_SHADOW', message: SHADOW_REFUSAL }, pd),
        );
      }
      // The selection is read in the wiki call (its errors and footer as every wiki tool's); the files after it.
      let files: { sha: string; name: string }[] = [];
      const result = await wikiCall(
        deps,
        wiki,
        a.project,
        ({ svc, slug }) => {
          if ((a.entity === undefined) === (a.queue === undefined))
            throw new WikiError(
              'INVALID',
              'Give an entity, or a queue (unidentified or unreviewed), not both.',
            );
          if (a.batch !== undefined && a.queue === undefined)
            throw new WikiError('INVALID', 'batch narrows a queue: give queue with it.');
          const w = svc.wiki(slug);
          // W5a (ADR 0133): the date asked, as the reader judges it.
          const q: Moment | null =
            a.asOf !== undefined ? svc.asOfRange(slug, dateOf(svc, slug, a.asOf)) : null;
          const limit = a.limit ?? WIKI_IMAGE_DEFAULT;
          if (a.queue !== undefined) {
            let r: ReturnType<typeof imageQueue>;
            try {
              r = imageQueue(svc, w.id, a.queue, {
                ...(a.batch ? { batch: a.batch } : {}),
                ...(a.cursor ? { after: Number(a.cursor) } : {}),
                limit,
                q,
              });
            } catch (e) {
              if (e instanceof Error && e.message.startsWith('NO_BATCH:'))
                throw new WikiError('NOT_FOUND', `No import batch ${a.batch} in this wiki.`);
              throw e;
            }
            files = r.images.map((p) => ({ sha: p.sha, name: p.name }));
            return {
              queue: a.queue,
              ...(r.batch ? { batch: r.batch } : {}),
              ...(q ? { asOf: a.asOf } : {}),
              total: r.total,
              images: r.images.map((p, i) => ({ n: i + 1, ...describe(svc, p, q !== null) })),
              ...(r.next !== null ? { nextCursor: String(r.next) } : {}),
              ...(r.total === 0
                ? { note: `The ${a.queue} queue is empty${r.batch ? ' for this batch' : ''}.` }
                : {
                    look: 'The images follow this JSON, in the same order. Suggest what each shows as facts (wiki_guide topic gallery); never set authority without the owner’s ruling.',
                  }),
            };
          }
          // W4d.2 (ADR 0129): images are asked for here, so an image whose title only begins with the name answers
          // when nothing bears the name itself.
          const asked = a.entity!;
          const found = svc.matches(slug, asked);
          const named = found.filter((m) => m.how !== 'also');
          const all = named.length ? named : found.filter((m) => m.type === 'image');
          if (all.length > 1)
            return {
              matches: all.map((m) => ({ entity: m.uid, type: m.type, name: m.name, address: m.address })),
              note: `“${asked}” names ${all.length} entities; ask again by uid or address for one of them.`,
            };
          const e = svc.store.follow(svc.store.entity(svc.resolveMention(slug, all[0]?.uid ?? asked)));
          let picked: Picked[];
          let hidden: Record<string, number> = {};
          if (e.type_key === 'image') {
            const one = galleryImage(svc, e.id, q);
            if (!one) throw new WikiError('NOT_FOUND', `${e.display_name} has no stored image file.`);
            picked = [one];
          } else {
            const every = imagesDepicting(svc, w.id, selfAndLives(svc.db, e.id), q);
            const wanted = (p: Picked) =>
              (p.authority !== 'unreviewed' || a.unreviewed === true) &&
              (p.authority !== 'retired' || a.retired === true);
            picked = every.filter((p) => wanted(p) && p.applies);
            for (const p of every.filter((x) => !wanted(x)))
              hidden = { ...hidden, [p.authority]: (hidden[p.authority] ?? 0) + 1 };
            const otherTimes = every.filter((p) => wanted(p) && !p.applies).length;
            if (otherTimes) hidden = { ...hidden, otherPeriods: otherTimes };
          }
          const from = a.cursor ? Number(a.cursor) : 0;
          const page = picked.slice(from, from + limit);
          files = page.map((p) => ({ sha: p.sha, name: p.name }));
          const next = from + page.length < picked.length ? String(from + page.length) : null;
          return {
            entity: e.uid,
            name: e.display_name,
            type: e.type_key,
            total: picked.length,
            ...(Object.keys(hidden).length
              ? {
                  notShown: hidden,
                  notShownNote:
                    'Left out unless asked: unreviewed (unreviewed: true) and retired (retired: true) images establish nothing; otherPeriods: images whose dated period does not reach the date asked.',
                }
              : {}),
            ...(q ? { asOf: a.asOf } : {}),
            images: page.map((p, i) => ({ n: from + i + 1, ...describe(svc, p, q !== null) })),
            ...(next ? { nextCursor: next } : {}),
            ...(picked.length === 0
              ? {
                  note: `No image depicts ${e.display_name}${Object.keys(hidden).length ? ' (but see notShown)' : ''}: do not invent an appearance; ask the owner.`,
                }
              : {
                  look: 'The images follow this JSON, in the same order. Approved reference art governs appearance.',
                }),
          };
        },
        { access: 'read' },
      );
      if (result.isError === true || files.length === 0) return result;
      return withImages(result, files, imageDir(), deps);
    },
  });
}

/** The result with each image's scaled copy after the JSON; one that cannot be shown is said so, in its place. */
async function withImages(
  result: McpToolResult,
  files: readonly { sha: string; name: string }[],
  dir: string | null,
  deps: ToolDeps,
): Promise<McpToolResult> {
  const content = [...result.content];
  for (const [i, f] of files.entries()) {
    if (!dir) {
      content.push({
        type: 'text',
        text: `Image ${i + 1} (${f.name}) cannot be shown: the image store is not set up here.`,
      });
      continue;
    }
    try {
      const bytes = await readFile(join(dir, relativePathOf(f.sha)));
      const d = await deriveInline(bytes, {
        maxPixels: deps.settings.images.maxPixels,
        timeoutMs: deps.settings.images.convertTimeoutMs,
      });
      content.push({ type: 'image', data: d.bytes.toString('base64'), mimeType: d.mimeType });
    } catch (e) {
      const why =
        (e as NodeJS.ErrnoException).code === 'ENOENT'
          ? 'its file is missing from the image store'
          : e instanceof Error
            ? e.message
            : String(e);
      content.push({
        type: 'text',
        text: `Image ${i + 1} (${f.name}) cannot be shown: ${why}. Do not describe it.`,
      });
    }
  }
  return { ...result, content };
}
