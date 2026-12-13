/**
 * W2a (ADR 0105): the shadow comparison. For every page the import brought in (canon, subject index, governance and,
 * W2a.2, guide and narrative pages), each of its documents' text as the wiki holds it against LegendKeeper's text as the newest snapshot holds it,
 * both as plain text and normalised (Unicode NFC, every run of white space one space). It reports the pages that match
 * exactly, the pages that differ with their first difference, and, from the last import's report, the mentions resolved
 * and unresolved, the facts mapped and unmapped, the unclassified pages and everything not imported with its reason.
 *
 * It reads the snapshots and the wiki; it writes nothing and makes no LegendKeeper request.
 */
import type { SnapshotSource } from '../../audits/reader.js';
import { isHiddenDocument } from '../../documents/hidden.js';
import { plainText, type BlockContent } from '../content.js';
import type { WikiService } from '../service.js';
import { viewHref } from '../views.js';
import { derivedUid, documentHref, rewriteImageAddresses, type LocalImageOf } from './blocks.js';
import { lkRefOf } from './images.js';
import { classifyName } from '../../tree/classify.js';
import { layWorld } from './source.js';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);

export const normaliseText = (s: string): string => s.normalize('NFC').replace(/\s+/gu, ' ').trim();

const runText = (runs: unknown): string =>
  Array.isArray(runs)
    ? runs
        .map((r) =>
          isObj(r)
            ? typeof r.text === 'string'
              ? r.text
              : isObj(r.mention)
                ? (str(r.mention.text) ?? str(r.mention.name) ?? '')
                : r.break === true
                  ? ' '
                  : ''
            : '',
        )
        .join('')
    : '';

/**
 * LegendKeeper blocks as plain text (each block's own text, then its children's; an image's alt and title). W2b (ADR
 * 0108, part 4 item 8): a collection has no text here (it is compared by the pages it lists, below); a link block to a
 * page reads as the words the wiki gives it, when `linkWords` knows the page.
 */
export function lkPlainText(
  blocks: readonly unknown[],
  linkWords: (resourceId: string, documentId: string | null) => string | null = () => null,
): string {
  const parts: string[] = [];
  const walk = (b: unknown) => {
    if (!isObj(b)) return;
    const kind = str(b.kind);
    if (kind === 'resourceLink') {
      const id = str(b.resourceId);
      const words = id ? linkWords(id, str(b.documentId)) : null;
      if (words) parts.push(words);
    } else if (kind === 'image') parts.push(...[str(b.alt), str(b.title)].filter((x): x is string => !!x));
    else if (kind === 'code') parts.push(str(b.text) ?? '');
    else if (kind === 'keyValue')
      for (const r of Array.isArray(b.rows) ? (b.rows as unknown[]) : [])
        if (isObj(r)) parts.push(str(r.key) ?? '', runText(r.content));
    if (Array.isArray(b.content)) parts.push(runText(b.content));
    if (Array.isArray(b.children)) for (const c of b.children as unknown[]) walk(c);
  };
  for (const b of blocks) walk(b);
  return normaliseText(parts.join(' '));
}

/** The wiki's blocks as plain text. W2b (part 4 item 8): a list converted from a collection is left out (compared by its pages). */
export function wikiPlainText(blocks: readonly BlockContent[]): string {
  return normaliseText(
    blocks
      .filter((b) => !(b.type === 'list' && b.collection))
      .map(plainText)
      .join(' '),
  );
}

/** What a run points at: `e:<entity uid>` for a mention, the address of a link, or null. */
const targetOfRun = (run: readonly unknown[]): string | null => {
  for (const i of run)
    if (isObj(i)) {
      if (i.type === 'mention' && typeof i.entity === 'string') return `e:${i.entity}`;
      if (i.type === 'text' && typeof i.href === 'string') return i.href;
    }
  return null;
};

/** The wiki's lists converted from collections, in order: each item's target and words. */
export function wikiCollections(
  blocks: readonly BlockContent[],
): { target: string | null; words: string }[][] {
  const out: { target: string | null; words: string }[][] = [];
  for (const b of blocks)
    if (b.type === 'list' && b.collection)
      out.push(
        b.items.map((it) => ({
          target: targetOfRun(it.content),
          words: normaliseText(plainText({ type: 'paragraph', content: it.content })),
        })),
      );
  return out;
}

/** LegendKeeper's collection blocks in document order (at any depth), with their items and filter. */
export function lkCollections(
  blocks: readonly unknown[],
): { items: { resourceId: string; documentId: string | null }[]; filter: unknown }[] {
  const out: { items: { resourceId: string; documentId: string | null }[]; filter: unknown }[] = [];
  const walk = (b: unknown) => {
    if (!isObj(b)) return;
    if (str(b.kind) === 'resourceCollection')
      out.push({
        items: (Array.isArray(b.items) ? (b.items as unknown[]) : [])
          .filter(isObj)
          .map((i) => ({ resourceId: str(i.resourceId), documentId: str(i.documentId) }))
          .filter((i): i is { resourceId: string; documentId: string | null } => i.resourceId !== null),
        filter: b.filter ?? null,
      });
    if (Array.isArray(b.children)) for (const c of b.children as unknown[]) walk(c);
  };
  for (const b of blocks) walk(b);
  return out;
}

export interface CollectionDifference {
  readonly page: string;
  readonly document: string;
  /** Which converted collection of the document (from 1), in document order. */
  readonly collection: number;
  /** The pages LegendKeeper's collection lists that the wiki holds, by the words the wiki gives them. */
  readonly legendKeeper: string[];
  /** The pages the wiki's converted list holds. */
  readonly wiki: string[];
}

export interface FirstDifference {
  readonly at: number;
  readonly legendKeeper: string;
  readonly wiki: string;
}

/** Where two texts first differ, with a little of each from just before that point. */
export function firstDifference(a: string, b: string, context = 40): FirstDifference | null {
  if (a === b) return null;
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  const from = Math.max(0, i - 10);
  return { at: i, legendKeeper: a.slice(from, i + context), wiki: b.slice(from, i + context) };
}

export interface ShadowReport {
  readonly wiki: string;
  readonly snapshot: string;
  readonly comparedAt: string;
  readonly pages: {
    readonly compared: number;
    readonly matching: number;
    readonly differing: number;
    /**
     * W2b.2 (ADR 0110): pages that match only once the import's own address rewrite (W2b.1, amendment C) is applied to
     * LegendKeeper's side: a LegendKeeper image address in the words, for an asset the wiki holds, read as the wiki's.
     */
    readonly matchedByAddressRewrite?: number;
  };
  readonly differing: { page: string; document: string; difference: FirstDifference | null; why?: string }[];
  /**
   * W2b (ADR 0108, part 4 item 8): converted collections, compared by the pages listed: each LegendKeeper collection
   * that is not navigation, its items the wiki holds (others were not imported, and the import report says so), against
   * the wiki's converted list. A clean import reads no differences.
   */
  readonly collections: {
    readonly compared: number;
    readonly matching: number;
    readonly differing: CollectionDifference[];
  };
  readonly mentions: { resolved: number; unresolved: number; unresolvedList: unknown[] };
  readonly facts: { mapped: number; unmapped: number; unmappedList: unknown[]; unknownFields: unknown };
  readonly unclassified: unknown[];
  readonly notImported: unknown[];
  readonly contentNotImported: unknown[];
  readonly lastImport: { kind: string; finishedAt: number | null; snapshot: string | null } | null;
}

/** The comparison (see the module comment). `projectId`: the bridge project the wiki was imported from. */
export async function shadowCompare(
  svc: WikiService,
  source: SnapshotSource,
  projectId: string,
  wiki: string,
): Promise<ShadowReport> {
  const w = svc.wiki(wiki);
  const world = await layWorld(source, projectId);
  if (!world) throw new Error('The bridge has no complete full snapshot yet.');
  const rows = svc.db
    .prepare(
      "SELECT page_id, name, disposition FROM import_pages WHERE wiki_id = ? AND disposition IN ('canon', 'index', 'governance', 'guide', 'narrative') ORDER BY name",
    )
    .all(w.id) as { page_id: string; name: string; disposition: string }[];
  const blocksOf = svc.db.prepare(
    'SELECT b.content FROM blocks b JOIN documents d ON d.id = b.document_id WHERE d.uid = ? AND b.deleted = 0 ORDER BY b.position',
  );
  const fullRun = svc.db
    .prepare("SELECT report FROM import_runs WHERE wiki_id = ? AND kind = 'full' ORDER BY id DESC LIMIT 1")
    .get(w.id) as { report: string | null } | undefined;
  const fullReport = (fullRun?.report ? JSON.parse(fullRun.report) : {}) as Obj;
  // W2b (part 4 item 8): what each LegendKeeper page or document is in the wiki, as the import's resolver made it.
  const pageEntity = new Map(
    (
      svc.db
        .prepare(
          'SELECT p.page_id, e.uid FROM import_pages p JOIN entities e ON e.id = p.entity_id WHERE p.wiki_id = ?',
        )
        .all(w.id) as { page_id: string; uid: string }[]
    ).map((x) => [x.page_id, x.uid]),
  );
  const disposition = new Map(
    (
      svc.db.prepare('SELECT page_id, disposition FROM import_pages WHERE wiki_id = ?').all(w.id) as {
        page_id: string;
        disposition: string;
      }[]
    ).map((x) => [x.page_id, x.disposition]),
  );
  const docKeys = new Map(
    (
      svc.db
        .prepare(
          "SELECT key, item_uid FROM import_keys WHERE wiki_id = ? AND item_kind = 'document' AND (key LIKE 'gov:%' OR key LIKE 'wdoc:%')",
        )
        .all(w.id) as { key: string; item_uid: string }[]
    ).map((x) => [x.key.slice(x.key.indexOf(':') + 1), x.item_uid]),
  );
  const children = new Map<string, Set<string>>();
  for (const p of world.pages.values())
    if (p.parentId) children.set(p.parentId, (children.get(p.parentId) ?? new Set()).add(p.id));
  /** The targets the import may have given a page (a page split into several wiki documents may stand for any). */
  const targetsOf = (resourceId: string, documentId: string | null): string[] => {
    const named = documentId ? docKeys.get(documentId) : undefined;
    if (named) return [documentHref(named)];
    const e = pageEntity.get(resourceId);
    if (e) return [`e:${e}`];
    if (disposition.get(resourceId) === 'generated') return [viewHref('chronology')];
    if (resourceId === world.rootId) return [];
    return [...(world.pages.get(resourceId)?.docs.values() ?? [])]
      .map((d) => docKeys.get(d.id))
      .filter((u): u is string => !!u)
      .map(documentHref);
  };
  const entityName = svc.db.prepare('SELECT display_name AS name FROM entities WHERE uid = ?');
  const documentName = svc.db.prepare('SELECT name FROM documents WHERE uid = ?');
  const wordsOf = (target: string): string | null => {
    if (target.startsWith('e:'))
      return (entityName.get(target.slice(2)) as { name: string } | undefined)?.name ?? null;
    if (target.startsWith('wiki:document/'))
      return (
        (documentName.get(target.slice('wiki:document/'.length)) as { name: string } | undefined)?.name ??
        null
      );
    return null;
  };
  const linkWords = (resourceId: string, documentId: string | null): string | null => {
    const t = targetsOf(resourceId, documentId)[0];
    if (!t) return null;
    if (t === viewHref('chronology')) {
      const page = world.pages.get(resourceId);
      return page ? classifyName(page.name).displayName : null;
    }
    return wordsOf(t);
  };
  /** LegendKeeper's automatic list of a page's children (the importer's test): navigation, not converted. */
  const isNavigation = (pageId: string, c: { items: { resourceId: string }[]; filter: unknown }): boolean => {
    const kids = children.get(pageId) ?? new Set<string>();
    const ids = c.items.map((i) => i.resourceId);
    if (ids.length === 0) return c.filter !== null && /parent/i.test(JSON.stringify(c.filter));
    return kids.size === ids.length && new Set(ids).size === ids.length && ids.every((i) => kids.has(i));
  };
  // W2b.2 (ADR 0110): the wiki's own address for each LegendKeeper image it holds (as the import rewrote the words).
  const heldFile = svc.db.prepare(
    `SELECT i.file_sha256 AS file FROM image_lk l JOIN images i ON i.entity_id = l.entity_id
      WHERE l.wiki_id = ? AND l.lk_ref = ? AND l.state = 'local'`,
  );
  const localOf: LocalImageOf = (url) => {
    const img = world.images.get(url);
    const row = heldFile.get(w.id, lkRefOf(url, img?.assetId ?? world.assets.get(url) ?? null)) as
      { file: string } | undefined;
    return row ? { file: row.file, image: '' } : null;
  };
  let matchedByAddressRewrite = 0;
  const collections = { compared: 0, matching: 0, differing: [] as CollectionDifference[] };
  const differing: ShadowReport['differing'] = [];
  let matching = 0;
  for (const r of rows) {
    const page = world.pages.get(r.page_id);
    if (!page) {
      differing.push({ page: r.name, document: '', difference: null, why: 'no longer in the snapshots' });
      continue;
    }
    let same = true;
    let byRewrite = false;
    // W2a.2: every tab of a governance page is imported (the root's unlisted tabs as guides), so all are compared.
    for (const d of page.docs.values()) {
      if (d.type !== 'page' || isHiddenDocument(d.name)) continue;
      const piece = await source.piece(d.sha256);
      const lkBlocks = isObj(piece) && Array.isArray(piece.blocks) ? (piece.blocks as unknown[]) : [];
      const lkRaw = lkPlainText(lkBlocks, linkWords);
      const lk = rewriteImageAddresses(lkRaw, localOf);
      // A tab of a governance, guide or narrative page became a wiki-level document; any other, its entity's document.
      const uid = docKeys.get(d.id) ?? derivedUid('d', `${wiki}|doc:${d.id}`);
      if (svc.store.versionOf('document', uid) === null) {
        same = false;
        differing.push({
          page: r.name,
          document: d.name ?? d.id,
          difference: null,
          why: 'the document is not in the wiki',
        });
        continue;
      }
      const wikiBlocks = (blocksOf.all(uid) as { content: string }[]).map(
        (x) => JSON.parse(x.content) as BlockContent,
      );
      const text = wikiPlainText(wikiBlocks);
      const diff = firstDifference(lk, text);
      if (!diff && lk !== lkRaw) byRewrite = true;
      if (diff) {
        same = false;
        differing.push({ page: r.name, document: d.name ?? d.id, difference: diff });
      }
      // The collections: LegendKeeper's that the import converted (not navigation, with an item the wiki holds),
      // paired in order with the wiki's converted lists, item by item.
      const expected = lkCollections(lkBlocks)
        .filter((c) => !isNavigation(r.page_id, c))
        .map((c) => c.items.map((i) => targetsOf(i.resourceId, i.documentId)).filter((t) => t.length > 0))
        .filter((c) => c.length > 0);
      const held = wikiCollections(wikiBlocks);
      for (let i = 0; i < Math.max(expected.length, held.length); i++) {
        const want = expected[i] ?? [];
        const got = held[i] ?? [];
        collections.compared++;
        const ok =
          want.length === got.length &&
          want.every((t, j) => got[j]!.target !== null && t.includes(got[j]!.target));
        if (ok) {
          collections.matching++;
          continue;
        }
        same = false;
        collections.differing.push({
          page: r.name,
          document: d.name ?? d.id,
          collection: i + 1,
          legendKeeper: want.map((t) => wordsOf(t[0]!) ?? t[0]!),
          wiki: got.map((g) => g.words),
        });
      }
    }
    if (same) {
      matching++;
      if (byRewrite) matchedByAddressRewrite++;
    }
  }
  const last = svc.db
    .prepare(
      "SELECT kind, finished_at, last_snapshot, report FROM import_runs WHERE wiki_id = ? AND kind != 'check' ORDER BY id DESC LIMIT 1",
    )
    .get(w.id) as
    | { kind: string; finished_at: number | null; last_snapshot: string | null; report: string | null }
    | undefined;
  const rep = fullReport;
  const mentions = (rep.mentions ?? {}) as Obj;
  const facts = (rep.facts ?? {}) as Obj;
  const content = (rep.content ?? {}) as Obj;
  const unresolved = Array.isArray(mentions.unresolved) ? mentions.unresolved : [];
  const unmapped = Array.isArray(facts.unmapped) ? facts.unmapped : [];
  return {
    wiki,
    snapshot: world.newest.id,
    comparedAt: new Date().toISOString(),
    pages: { compared: rows.length, matching, differing: rows.length - matching, matchedByAddressRewrite },
    differing,
    collections,
    mentions: {
      resolved: Number(mentions.resolved ?? 0),
      unresolved: unresolved.length,
      unresolvedList: unresolved,
    },
    facts: {
      mapped: Number(facts.mapped ?? 0),
      unmapped: unmapped.length,
      unmappedList: unmapped,
      unknownFields: facts.unknownFields ?? {},
    },
    unclassified: Array.isArray(rep.unclassified) ? rep.unclassified : [],
    notImported: Array.isArray(rep.notImported) ? rep.notImported : [],
    contentNotImported: Array.isArray(content.notImported) ? content.notImported : [],
    lastImport: last ? { kind: last.kind, finishedAt: last.finished_at, snapshot: last.last_snapshot } : null,
  };
}

export function summariseShadow(r: ShadowReport): string {
  const lines = [
    `Shadow comparison of the wiki “${r.wiki}” with snapshot ${r.snapshot}: ${r.pages.compared} pages compared, ${r.pages.matching} match exactly, ${r.pages.differing} differ${r.pages.matchedByAddressRewrite ? ` (${r.pages.matchedByAddressRewrite} of the matching pages match once LegendKeeper's image addresses for images the wiki holds are read as the wiki's own, as the import rewrote them)` : ''}.`,
    `Converted collections, by the pages listed: ${r.collections.compared} compared, ${r.collections.matching} match, ${r.collections.differing.length} differ.`,
    `Mentions: ${r.mentions.resolved} resolved, ${r.mentions.unresolved} unresolved. Facts: ${r.facts.mapped} mapped, ${r.facts.unmapped} unmapped. Unclassified pages: ${r.unclassified.length}.`,
  ];
  for (const d of r.differing.slice(0, 50))
    lines.push(
      `- ${d.page} / ${d.document}: ${d.why ?? `first difference at character ${d.difference!.at}: LegendKeeper “${d.difference!.legendKeeper}” — wiki “${d.difference!.wiki}”`}`,
    );
  if (r.differing.length > 50) lines.push(`… and ${r.differing.length - 50} more (in the JSON).`);
  for (const c of r.collections.differing.slice(0, 20))
    lines.push(
      `- ${c.page} / ${c.document}, collection ${c.collection}: LegendKeeper lists ${c.legendKeeper.length} (${c.legendKeeper.join(', ') || 'none'}), the wiki ${c.wiki.length} (${c.wiki.join(', ') || 'none'})`,
    );
  return lines.join('\n');
}
