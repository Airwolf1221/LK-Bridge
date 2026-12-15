/**
 * W4b.2 (ADR 0121, amendment 1): `wiki_image`, read-only. An agent SEES the wiki's images, from its own image store
 * (WIKI_IMAGE_DIR), never LegendKeeper: the owner treats character art as literal canon for appearance, and
 * `arkona_get_art` is withdrawn in primary.
 *
 * - Given an entity (any name): the images that depict it or one of its lives, approved reference images first, then
 *   alternatives, then mood pieces; unreviewed and retired ones only when asked. Each with its name, authority, outfit,
 *   period and the notes pinned on it.
 * - Given an image entity: that image.
 *
 * Paged (a few images a call). Each image is returned as MCP image content after the JSON, scaled for the model (its
 * longest side at most 1,568 px, never enlarged; src/art/view/derive.ts), from the stored file, which is never altered.
 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import * as z from 'zod';
import { deriveInline, fitWithin, MAX_EDGE } from '../../art/view/derive.js';
import { relativePathOf } from '../../wiki/images/store.js';
import type { WikiService } from '../../wiki/service.js';
import { WikiError, type FactRow } from '../../wiki/store.js';
import type { McpToolProvider, McpToolResult } from '../server.js';
import { defineTool, READ_ANNOTATIONS } from './define.js';
import { projectArg, type ToolDeps } from './shape.js';
import { wikiArg, wikiCall } from './wiki.js';

/** The most images one call returns (each is image content the model reads). */
export const WIKI_IMAGE_MAX = 6;
const WIKI_IMAGE_DEFAULT = 4;

/** The order images are shown in, by authority; the last two only when asked. */
const AUTHORITY_ORDER = ['approved_reference', 'alternative', 'mood', 'unreviewed', 'retired'] as const;
type Authority = (typeof AUTHORITY_ORDER)[number];

const AUTHORITY_WORDS: Record<Authority, string> = {
  approved_reference:
    'Approved reference: the owner’s canon for appearance. Describe from it, literally; pinned notes say what in it is canon.',
  alternative: 'Alternative: an approved variant (another look, angle or moment), not the main reference.',
  mood: 'Mood: atmosphere only; it establishes nothing about appearance.',
  unreviewed: 'Unreviewed: the owner has not ruled on it; it establishes nothing until they do.',
  retired: 'Retired: no longer canon; shown only because it was asked for.',
};

interface Picked {
  readonly id: number;
  readonly uid: string;
  readonly name: string;
  readonly sha: string;
  readonly width: number;
  readonly height: number;
  readonly authority: Authority | null;
}

/** The images that depict `ids`, in the order shown (authority, then the entity itself before its lives, then age). */
function depicting(svc: WikiService, wikiId: number, ids: readonly number[]): Picked[] {
  const marks = ids.map(() => '?').join(', ');
  const rows = svc.db
    .prepare<number[], Omit<Picked, 'authority'> & { authority: string | null; own: number }>(
      `SELECT e.id, e.uid, e.display_name AS name, i.file_sha256 AS sha, f.width, f.height,
              (SELECT a.value_text FROM facts a WHERE a.subject_id = e.id AND a.property = 'authority' AND a.deleted = 0
                ORDER BY a.id DESC LIMIT 1) AS authority,
              MAX(d.value_entity = ?) AS own
         FROM facts d JOIN images i ON i.entity_id = d.subject_id JOIN entities e ON e.id = i.entity_id
         JOIN image_files f ON f.sha256 = i.file_sha256
        WHERE d.property = 'depicts' AND d.deleted = 0 AND d.value_entity IN (${marks})
          AND e.deleted = 0 AND e.wiki_id = ?
        GROUP BY e.id`,
    )
    .all(ids[0]!, ...ids, wikiId);
  const rank = (a: string | null) => {
    const i = AUTHORITY_ORDER.indexOf((a ?? 'unreviewed') as Authority);
    return i < 0 ? AUTHORITY_ORDER.indexOf('unreviewed') : i;
  };
  return rows
    .map((r) => ({
      id: r.id,
      uid: r.uid,
      name: r.name,
      sha: r.sha,
      width: r.width,
      height: r.height,
      authority: AUTHORITY_ORDER[rank(r.authority)]!,
      own: r.own,
    }))
    .sort((a, b) => rank(a.authority) - rank(b.authority) || b.own - a.own || a.id - b.id)
    .map(({ own: _own, ...p }) => p);
}

/** One image's record: what it depicts, its authority, outfit, period and pinned notes. */
function describe(svc: WikiService, p: Picked) {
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
        const value = typeof x.v.value === 'string' ? x.v.value : JSON.stringify(x.v.value);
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
  return {
    image: p.uid,
    name: p.name,
    authority: p.authority ?? 'unreviewed',
    authorityMeans: AUTHORITY_WORDS[p.authority ?? 'unreviewed'],
    ...(depicts.length ? { depicts } : {}),
    ...(texts('outfit').length ? { outfit: texts('outfit').join('; ') } : {}),
    ...(texts('period').length ? { period: texts('period').join('; ') } : {}),
    ...(notes.length ? { notes } : {}),
    stored: { width: p.width, height: p.height },
    shownAtMost: shown,
  };
}

export function wikiImageTool(
  deps: ToolDeps,
  wiki: () => WikiService | null,
  trial: () => WikiService | null,
  imageDir: () => string | null,
): McpToolProvider {
  return defineTool({
    name: 'wiki_image',
    title: 'See the wiki’s images: an entity’s art, or one image (read-only)',
    access: 'read',
    description:
      'SEE images from the wiki’s own image store, as image content after the JSON (scaled to at most 1,568 px; the stored file is never changed). Call it before describing anyone’s or anything’s appearance: approved reference art is literal canon for appearance. Given an entity (any name): the images that depict it or one of its lives, approved reference images first, then alternatives, then mood pieces; unreviewed (and retired) ones only with unreviewed (retired): true. Given an image entity: that image. Each comes with its name, authority (and what it means), outfit, period and the notes pinned on it (a note marked canon says what in that region is canon). A few a call: pass nextCursor for more. If you cannot see an image, say so: never describe one you could not see. Cost: none (the wiki only).',
    inputSchema: z.object({
      entity: z
        .string()
        .min(1)
        .max(300)
        .describe('An entity (uid, address or any name), or an image entity for that image alone.'),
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
        .regex(/^\d{1,5}$/)
        .optional()
        .describe('The previous answer’s nextCursor.'),
      wiki: wikiArg,
      project: projectArg,
    }),
    annotations: READ_ANNOTATIONS,
    handler: async (a) => {
      // The selection is read in the wiki call (its errors and footer as every wiki tool's); the files after it.
      let files: { sha: string; name: string }[] = [];
      const result = await wikiCall(
        deps,
        a.wiki === 'trial' ? trial : wiki,
        a.project,
        ({ svc, slug }) => {
          // W4d.2 (ADR 0129): images are asked for here, so an image whose title only begins with the name answers
          // when nothing bears the name itself.
          const found = svc.matches(slug, a.entity);
          const named = found.filter((m) => m.how !== 'also');
          const all = named.length ? named : found.filter((m) => m.type === 'image');
          if (all.length > 1)
            return {
              matches: all.map((m) => ({ entity: m.uid, type: m.type, name: m.name, address: m.address })),
              note: `“${a.entity}” names ${all.length} entities; ask again by uid or address for one of them.`,
            };
          const e = svc.store.follow(svc.store.entity(svc.resolveMention(slug, all[0]?.uid ?? a.entity)));
          const w = svc.wiki(slug);
          let picked: Picked[];
          let hidden: Record<string, number> = {};
          if (e.type_key === 'image') {
            picked = depictingSelf(svc, e.id);
            if (!picked.length)
              throw new WikiError('NOT_FOUND', `${e.display_name} has no stored image file.`);
          } else {
            const lives = svc.db
              .prepare<[number], { id: number }>(
                'SELECT id FROM entities WHERE person_id = ? AND deleted = 0',
              )
              .all(e.id)
              .map((r) => r.id);
            const every = depicting(svc, w.id, [e.id, ...lives]);
            const wanted = (p: Picked) =>
              (p.authority !== 'unreviewed' || a.unreviewed === true) &&
              (p.authority !== 'retired' || a.retired === true);
            picked = every.filter(wanted);
            for (const p of every.filter((x) => !wanted(x)))
              hidden = { ...hidden, [p.authority!]: (hidden[p.authority!] ?? 0) + 1 };
          }
          const from = a.cursor ? Number(a.cursor) : 0;
          const limit = a.limit ?? WIKI_IMAGE_DEFAULT;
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
                    'Left out unless asked: unreviewed (unreviewed: true) and retired (retired: true) images establish nothing.',
                }
              : {}),
            images: page.map((p, i) => ({ n: from + i + 1, ...describe(svc, p) })),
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
        { which: a.wiki ?? 'live', access: 'read' },
      );
      if (result.isError === true || files.length === 0) return result;
      return withImages(result, files, imageDir(), deps);
    },
  });
}

/** An image entity's own file, as a one-item selection. */
function depictingSelf(svc: WikiService, id: number): Picked[] {
  const r = svc.db
    .prepare<[number], Omit<Picked, 'authority'> & { authority: string | null }>(
      `SELECT e.id, e.uid, e.display_name AS name, i.file_sha256 AS sha, f.width, f.height,
              (SELECT a.value_text FROM facts a WHERE a.subject_id = e.id AND a.property = 'authority' AND a.deleted = 0
                ORDER BY a.id DESC LIMIT 1) AS authority
         FROM entities e JOIN images i ON i.entity_id = e.id JOIN image_files f ON f.sha256 = i.file_sha256
        WHERE e.id = ?`,
    )
    .get(id);
  if (!r) return [];
  const authority = (AUTHORITY_ORDER as readonly string[]).includes(r.authority ?? '')
    ? (r.authority as Authority)
    : 'unreviewed';
  return [{ ...r, authority }];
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
