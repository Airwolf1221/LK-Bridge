/**
 * `read_document` (v2 B2, ADR 0029): a page's document as Markdown (B1's converter), its outline, one section, or the
 * raw blocks. Maps, timelines and boards are shown with B1's read-only renderers. Works only inside the AI REPOSITORY.
 */
import { hiddenDocument } from '../../documents/hidden.js';
import { bothFormsNote, regionsWithBothForms } from '../../maps/features.js';
import * as z from 'zod';
import {
  getSection,
  MarkdownError,
  outline,
  sectionBlocks,
  renderBoard,
  renderMap,
  renderTimeline,
  toMarkdown,
} from '../../markdown/index.js';
import { frameState } from '../../maps/index.js';
import type { TreeDocument, TreeNode } from '../../tree/index.js';
import type { McpToolContext, McpToolProvider, McpToolResult } from '../server.js';
import { defineTool, READ_ANNOTATIONS } from './define.js';
import { clip, finish, liveRead, repoContext, resolvePage, treeInfo, type RepoCtx } from './repo.js';
import { errorResult, projectArg, render, withProject, type ToolDeps } from './shape.js';

/** Timelines are read page by page (100 events per read); this many pages at most. */
const EVENT_PAGES_MAX = 10;

const KEEP_ID = /<!-- lk:keep id="([^"]*)"/g;

export function pickDocument(
  ctx: RepoCtx,
  node: TreeNode,
  wanted: string | undefined,
):
  | { readonly ok: true; readonly doc: TreeDocument; readonly note?: string }
  | { readonly ok: false; readonly result: McpToolResult } {
  const docs = node.documents;
  const list = docs.map((d) => ({
    id: d.id,
    name: d.name,
    type: d.type,
    ...(hiddenDocument(ctx.pd.settings, d.name) ? { hidden: true } : {}),
  }));
  const fail = (code: string, message: string): { ok: false; result: McpToolResult } => ({
    ok: false,
    result: errorResult(
      { code, message, documents: list, page: { id: node.id, name: node.displayName } },
      ctx.pd,
    ),
  });
  if (docs.length === 0) return fail('DOCUMENT_NOT_FOUND', `“${node.displayName}” has no documents.`);
  if (wanted !== undefined) {
    const byId = docs.find((d) => d.id === wanted);
    if (byId) return { ok: true, doc: byId };
    const k = wanted.trim().toLowerCase();
    const named = docs.filter((d) => (d.name ?? '').toLowerCase() === k);
    if (named.length === 1) return { ok: true, doc: named[0]! };
    if (named.length > 1) {
      return fail(
        'AMBIGUOUS',
        `“${node.displayName}” has ${named.length} documents named “${wanted}”. Pass the id of the one you mean.`,
      );
    }
    return fail('DOCUMENT_NOT_FOUND', `“${node.displayName}” has no document named or numbered “${wanted}”.`);
  }
  const main = docs.filter((d) => (d.name ?? '').toLowerCase() === 'main');
  if (main.length === 1) return { ok: true, doc: main[0]! };
  if (main.length > 1)
    return fail('AMBIGUOUS', `“${node.displayName}” has several documents named “Main”. Pass an id.`);
  if (docs.length === 1) {
    return {
      ok: true,
      doc: docs[0]!,
      note: `The page has no document named “Main”; this is its only document.`,
    };
  }
  return fail(
    'DOCUMENT_NOT_FOUND',
    `“${node.displayName}” has no document named “Main”. Name one of its documents.`,
  );
}

interface Loaded {
  readonly markdown: string;
  readonly regions: readonly { id: string; kind: string; reason: string }[];
  readonly warnings: readonly { code: string; message: string; at?: string | undefined }[];
  readonly version?: string;
  readonly blockCount?: number;
  readonly raw: unknown;
  readonly note?: string;
  /** v2 D2: a map's image frame (width, height, bounds), or why it has none. */
  readonly map?: Record<string, unknown>;
}

async function load(
  ctx: RepoCtx,
  mctx: McpToolContext,
  node: TreeNode,
  doc: TreeDocument,
  detail?: 'summary' | 'full',
  metadata?: { mapImage?: unknown },
): Promise<
  { readonly ok: true; readonly loaded: Loaded } | { readonly ok: false; readonly result: McpToolResult }
> {
  const path = { resourceId: node.id, documentId: doc.id };
  const read = (opId: string, query?: Record<string, unknown>) =>
    liveRead(ctx.pd, mctx, 'read_document', opId, { path, ...(query ? { query } : {}) });
  switch (doc.type) {
    case 'map': {
      // v2 D2: the map's settings too (its image frame), so each position can be given in pixels as well.
      const d = metadata;
      const r = await read('listFeatures');
      if (!r.ok) return r;
      const features = (r.value as { data?: unknown[] })?.data ?? [];
      const fs = frameState(d?.mapImage);
      const image =
        fs.kind === 'image'
          ? ({ kind: 'image', frame: fs.frame, assetId: fs.assetId } as const)
          : fs.kind === 'legacy'
            ? ({ kind: 'legacy' } as const)
            : ({ kind: 'none' } as const);
      return {
        ok: true,
        loaded: {
          markdown: renderMap({
            ...(doc.name ? { name: doc.name } : {}),
            features,
            image,
            ...(detail ? { detail } : {}),
          }),
          regions: [],
          warnings: [],
          raw: r.value,
          map:
            fs.kind === 'image'
              ? {
                  ...bothForms(features),
                  image: 'single',
                  width: fs.frame.width,
                  height: fs.frame.height,
                  bounds: fs.frame.bounds,
                  ...(fs.assetId ? { assetId: fs.assetId } : {}),
                }
              : {
                  ...bothForms(features),
                  image:
                    fs.kind === 'legacy' ? 'legacy tiled map (no single image: no pixel positions)' : 'none',
                },
        },
      };
    }
    case 'time': {
      const lanes = await read('listLanes');
      if (!lanes.ok) return lanes;
      const events: unknown[] = [];
      let cursor: string | undefined;
      let more = false;
      for (let page = 0; page < EVENT_PAGES_MAX; page++) {
        const r = await read('listEvents', { limit: 100, ...(cursor ? { cursor } : {}) });
        if (!r.ok) return r;
        const v = r.value as { data?: unknown[]; hasMore?: boolean; nextCursor?: string | null };
        events.push(...(v.data ?? []));
        more = v.hasMore === true && !!v.nextCursor;
        if (!more) break;
        cursor = v.nextCursor!;
      }
      return {
        ok: true,
        loaded: {
          markdown: renderTimeline({
            ...(doc.name ? { name: doc.name } : {}),
            lanes: (lanes.value as { data?: unknown[] })?.data ?? [],
            events,
          }),
          regions: [],
          warnings: [],
          raw: { lanes: lanes.value, events },
          ...(more
            ? {
                note: `Only the first ${events.length} events were read (${EVENT_PAGES_MAX} reads); the timeline has more.`,
              }
            : {}),
        },
      };
    }
    case 'board': {
      const r = await read('getBoardContent');
      if (!r.ok) return r;
      return {
        ok: true,
        loaded: {
          markdown: renderBoard(r.value, doc.name ?? undefined),
          regions: [],
          warnings: [],
          raw: r.value,
        },
      };
    }
    default: {
      const r = await read('getDocumentBlocks');
      if (!r.ok) return r;
      const v = r.value as { version?: string; blocks?: unknown[] };
      const md = toMarkdown({ blocks: (v.blocks ?? []) as never });
      return {
        ok: true,
        loaded: {
          markdown: md.markdown,
          regions: md.regions.map((x) => ({ id: x.id, kind: x.kind, reason: x.reason })),
          warnings: md.warnings.map((w) => ({ code: w.code, message: w.message, at: w.at })),
          ...(typeof v.version === 'string' ? { version: v.version } : {}),
          blockCount: countBlocks(v.blocks),
          raw: r.value,
        },
      };
    }
  }
}

function countBlocks(blocks: unknown): number {
  if (!Array.isArray(blocks)) return 0;
  return (blocks as { children?: unknown }[]).reduce((n, b) => n + 1 + countBlocks(b.children), 0);
}

export function readDocumentTool(deps: ToolDeps): McpToolProvider {
  return defineTool({
    name: 'read_document',
    title: 'Read a page’s document',
    access: 'read',
    description:
      'Reads one document of a page as Markdown, ready to edit and write back with write_page (for a question about a subject on an Arkona project, arkona_brief first: free, and it says which sections to read): the text (keep regions for what Markdown cannot show), the document `version` (pass it as baseVersion) and the keep regions. `resource` is a page name or id; `document` defaults to Main. outline: true returns only the headings with their section paths; section: "Biography > Early Life" just that section (use these for long pages); format: "json" the raw blocks (with section, just that section’s blocks). Read get_markdown_guide before writing Markdown back. Maps, timelines and boards come back as read-only Markdown (a map with its image size, bounds and each position in pixels; change them with their own tools). Example: { "resource": "Asagiri Miyabi", "section": "Biography" }. Cost: 2 reads including the visibility check (a timeline 2 plus 1 per 100 events). A long page comes as a handle for bridge_result_page.',
    inputSchema: z.object({
      resource: z.string().min(1).max(500).describe('Page name or id.'),
      document: z.string().min(1).max(500).optional().describe('Document name or id. Default "Main".'),
      outline: z.boolean().optional().describe('Only the headings, with their section paths.'),
      section: z
        .string()
        .min(1)
        .max(500)
        .optional()
        .describe('One section, by heading path such as "Biography > Early Life".'),
      format: z
        .enum(['markdown', 'json'])
        .optional()
        .describe('markdown (default) or json (the raw blocks; with section, that section’s blocks).'),
      detail: z
        .enum(['summary', 'full'])
        .optional()
        .describe('Maps only: "full" lists every point of a long region or path (default: summarised).'),
      reveal: z
        .boolean()
        .optional()
        .describe('Explicitly reveal a hidden document. Recorded in the audit log.'),
      project: projectArg,
    }),
    annotations: READ_ANNOTATIONS,
    handler: ({ resource, document, outline: wantOutline, section, format, detail, reveal, project }, mctx) =>
      withProject(deps, project, 'read', async (pd) => {
        if (wantOutline === true && section !== undefined) {
          return errorResult(
            { code: 'INVALID_PARAMS', message: 'Ask for an outline or for one section, not both.' },
            pd,
          );
        }
        if (format === 'json' && wantOutline === true) {
          return errorResult(
            {
              code: 'INVALID_PARAMS',
              message: 'An outline is a list of headings: leave format out, or ask for one section in json.',
            },
            pd,
          );
        }
        const rc = repoContext(pd);
        if (!rc.ok) return rc.result;
        const ctx = rc.ctx;
        const r = resolvePage(ctx, resource);
        if (!r.ok) return r.result;
        const picked = pickDocument(ctx, r.node, document);
        if (!picked.ok) return picked.result;
        const cached = picked.doc;
        const hide = (name: unknown) => hiddenDocument(pd.settings, name);
        if (hide(cached.name) && reveal !== true)
          return render(
            {
              page: { id: r.node.id, name: r.node.displayName },
              document: { id: cached.id, name: cached.name, type: cached.type, hidden: true },
            },
            pd,
          );
        const metadata = await liveRead(pd, mctx, 'read_document', 'getDocument', {
          path: { resourceId: r.node.id, documentId: cached.id },
        });
        if (!metadata.ok) return metadata.result;
        const current = metadata.value as { name?: string; type?: TreeDocument['type']; mapImage?: unknown };
        const doc = { ...cached, name: current.name ?? cached.name, type: current.type ?? cached.type };
        const hidden = hide(doc.name);
        if (hidden && reveal !== true)
          return render(
            {
              page: { id: r.node.id, name: r.node.displayName },
              document: { id: doc.id, name: doc.name, type: doc.type, hidden: true },
            },
            pd,
          );
        if (hidden && !pd.services?.auditReveal)
          return errorResult(
            { code: 'REVEAL_UNAVAILABLE', message: 'The reveal audit log is unavailable.' },
            pd,
          );
        const l = await load(ctx, mctx, r.node, doc, detail, current);
        if (!l.ok) return l.result;
        if (hidden)
          pd.services?.auditReveal?.(
            mctx.principal?.principalId ?? mctx.caller?.principalId ?? 'system',
            pd.project.id,
            r.node.id,
            doc.id,
          );
        const loaded = l.loaded;
        // v2 C1: remember this version's Markdown, so a section edit made from it can be checked later.
        if (!hidden && loaded.version && (doc.type === 'page' || doc.type === 'blank' || doc.type === null)) {
          pd.services?.versions?.remember(ctx.projectId, doc.id, loaded.version, loaded.markdown);
        }
        const head = {
          tree: treeInfo(ctx.meta, ctx.now),
          page: { id: r.node.id, name: r.node.displayName, path: r.node.path.names.join(' / ') },
          document: { id: doc.id, name: doc.name, type: doc.type, ...(hidden ? { hidden: true } : {}) },
          ...(loaded.version ? { version: loaded.version } : {}),
          ...(loaded.map ? { map: loaded.map } : {}),
          ...(picked.note || loaded.note
            ? { note: [picked.note, loaded.note].filter(Boolean).join(' ') }
            : {}),
        };
        const previewOf = () => ({
          page: head.page,
          document: head.document,
          ...(loaded.version ? { version: loaded.version } : {}),
          outline: outline(loaded.markdown)
            .map((h) => h.path)
            .slice(0, 40),
          start: clip(loaded.markdown, 1000),
        });
        if (format === 'json' && section !== undefined) {
          // I1.4 (ADR 0103, part 8): one section's raw blocks (a page document only: maps, timelines and boards have
          // no sections).
          const raw = loaded.raw as { version?: unknown; blocks?: unknown } | null;
          if (loaded.blockCount === undefined || !raw || !Array.isArray(raw.blocks))
            return errorResult(
              {
                code: 'INVALID_PARAMS',
                message: `A ${doc.type ?? 'non-page'} document has no sections: leave section out to read its raw content.`,
              },
              pd,
            );
          try {
            const s = sectionBlocks(raw.blocks as never, section);
            return finish(
              pd,
              mctx,
              'read_document',
              {
                ...head,
                format: 'json',
                section: s.heading.path.join(' > '),
                level: s.heading.level,
                content: { ...(raw.version !== undefined ? { version: raw.version } : {}), blocks: s.blocks },
              },
              previewOf,
            );
          } catch (e) {
            if (e instanceof MarkdownError) {
              return errorResult({ code: e.code, message: e.message, ...e.details }, pd);
            }
            throw e;
          }
        }
        if (format === 'json') {
          return finish(
            pd,
            mctx,
            'read_document',
            { ...head, format: 'json', content: loaded.raw },
            previewOf,
          );
        }
        if (wantOutline === true) {
          const headings = outline(loaded.markdown);
          return finish(
            pd,
            mctx,
            'read_document',
            {
              ...head,
              format: 'outline',
              headings: headings.map((h) => ({ level: h.level, text: h.text, path: h.path })),
              ...(loaded.blockCount !== undefined ? { blockCount: loaded.blockCount } : {}),
              keepRegions: loaded.regions.length,
              hint: 'Pass section with one of these paths to read just that section.',
            },
            previewOf,
          );
        }
        if (section !== undefined) {
          try {
            const s = getSection(loaded.markdown, section);
            const inside = new Set([...s.markdown.matchAll(KEEP_ID)].map((m) => m[1]!));
            return finish(
              pd,
              mctx,
              'read_document',
              {
                ...head,
                format: 'markdown',
                section: s.heading.path,
                level: s.heading.level,
                markdown: s.markdown,
                regions: loaded.regions.filter((x) => inside.has(x.id)),
              },
              previewOf,
            );
          } catch (e) {
            if (e instanceof MarkdownError) {
              return errorResult({ code: e.code, message: e.message, ...e.details }, pd);
            }
            throw e;
          }
        }
        return finish(
          pd,
          mctx,
          'read_document',
          {
            ...head,
            format: 'markdown',
            markdown: loaded.markdown,
            regions: loaded.regions,
            ...(loaded.warnings.length > 0 ? { warnings: loaded.warnings } : {}),
            ...(loaded.blockCount !== undefined ? { blockCount: loaded.blockCount } : {}),
          },
          previewOf,
        );
      }),
  });
}

/** v2 E4 (backlog 4): regions with both geometry fields, named in the answer (see `bothFormsNote`). */
function bothForms(features: readonly unknown[]): Record<string, unknown> {
  const note = bothFormsNote(features);
  return note ? { regionsWithBothForms: regionsWithBothForms(features), note } : {};
}
