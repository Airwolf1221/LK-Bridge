/**
 * W4a (ADR 0119): documents as HTML for the reader, rendered on the server from their blocks through the wiki's schema
 * (`schema.ts`), once per document version, and cached.
 *
 * The cache holds the document's own HTML: what its blocks say. A document's version alone does not move when one of
 * its blocks is edited (blocks are versioned on their own), so the key is the document's version with every live
 * block's uid, version and position. It lives in memory beside its service (a wiki opened again gets a new service, and
 * so a new cache), bounded by size, least recently used first out.
 *
 * Four things in a document depend on records elsewhere: a mention's target (renamed, merged, folded or deleted since),
 * a fact reference's value (changed since), an image's name (its alt text) and a timeline block's saved timeline (W5b.2:
 * its title, lanes and range, or that it was deleted) with its range in words. The cache never holds them as they were:
 * they are filled in on every serve (`fill`), from the records as they stand, in a handful of queries however many there
 * are. This is the brief's second way (fill when serving, not invalidate): no write path has to know which documents
 * show a fact, and a serve is still well under its 20 ms budget (the perf job measures it).
 */
import { createHash } from 'node:crypto';
import { foldName } from './fold.js';
import { blocksToDoc, docToHtml, escapeAttr, escapeHtml } from './schema.js';
import type { BlockContent } from './content.js';
import type { WikiService } from './service.js';
import { tileInfo } from './maps/tiles.js';
import { deletedImageName } from './images/bin.js';
import { WikiError } from './store.js';
import { describer } from './asof.js';
import type { DateSpec } from './dates.js';
import { laneFromParam, laneParam, timelineSearch, type LaneSpec } from './timeline-lanes.js';
import { timelineStateOf, type TimelineRow } from './timeline-store.js';
import { artLine } from './images/credits.js';

/**
 * The rendered cache's built-in bound, in characters of HTML: about two copies of the world's prose
 * (the world's whole prose is about 12 million characters). Performance review, finding 8: the
 * bound is the owner's setting WIKI_RENDER_CACHE_CHARS where the bridge's runtime provides it,
 * read each time the cache trims itself; the old built-in held four copies.
 */
const CACHE_CHARS = 24_000_000;

interface Entry {
  key: string;
  html: string;
}

class RenderCache {
  private readonly map = new Map<string, Entry>();
  private chars = 0;
  hits = 0;
  misses = 0;
  constructor(private readonly bound: () => number = () => CACHE_CHARS) {}
  get(doc: string, key: string): string | null {
    this.trim(this.bound());
    const e = this.map.get(doc);
    if (!e || e.key !== key) return null;
    // Most recently used last.
    this.map.delete(doc);
    this.map.set(doc, e);
    return e.html;
  }
  set(doc: string, key: string, html: string): void {
    const old = this.map.get(doc);
    if (old) {
      this.chars -= old.html.length;
      this.map.delete(doc);
    }
    const bound = this.bound();
    if (html.length > bound) return;
    this.map.set(doc, { key, html });
    this.chars += html.length;
    this.trim(bound);
  }
  private trim(bound: number): void {
    for (const [k, v] of this.map) {
      if (this.chars <= bound) break;
      this.map.delete(k);
      this.chars -= v.html.length;
    }
  }
  get size(): number {
    return this.map.size;
  }
  /** The characters of HTML held (for tests). */
  get heldChars(): number {
    return this.chars;
  }
}

const caches = new WeakMap<WikiService, RenderCache>();
const cacheOf = (svc: WikiService): RenderCache => {
  let c = caches.get(svc);
  if (!c) caches.set(svc, (c = new RenderCache(() => svc.store.renderCacheChars?.() ?? CACHE_CHARS)));
  return c;
};

/** The render cache's counts (for tests and the perf job). */
export function renderCacheStats(svc: WikiService): {
  size: number;
  chars: number;
  hits: number;
  misses: number;
} {
  const c = cacheOf(svc);
  return { size: c.size, chars: c.heldChars, hits: c.hits, misses: c.misses };
}

/** Empties a service's render cache (the perf job's cold renders; nothing else needs it). */
export function clearRenderCache(svc: WikiService): void {
  caches.delete(svc);
}

export interface RenderedDocument {
  readonly uid: string;
  readonly name: string;
  /** The entity it belongs to; null for a wiki-level document. */
  readonly entity: string | null;
  readonly kind: string;
  readonly folder: string;
  readonly scope: readonly string[];
  readonly blocks: number;
  readonly html: string;
  /** Whether the document's own HTML came from the cache (its references are filled in either way). */
  readonly cached: boolean;
}

/** A document as HTML: its own content from the cache (rendered on a miss), its references filled in as they stand. */
export function renderDocument(svc: WikiService, wiki: string, uid: string): RenderedDocument {
  const w = svc.wiki(wiki);
  const d = svc.store.document(uid);
  if (d.wiki_id !== w.id) throw new WikiError('NOT_FOUND', `No document ${uid}.`);
  if (d.deleted) throw new WikiError('NOT_FOUND', `Document ${uid} has been deleted.`);
  const marks = svc.db
    .prepare<[number], { uid: string; version: number; position: string }>(
      'SELECT uid, version, position FROM blocks WHERE document_id = ? AND deleted = 0 ORDER BY position, id',
    )
    .all(d.id);
  const h = createHash('sha1');
  for (const m of marks) h.update(`${m.uid}:${m.version}:${m.position}\n`);
  const key = `${d.version}:${marks.length}:${h.digest('base64url')}`;
  const cache = cacheOf(svc);
  let html = cache.get(d.uid, key);
  const cached = html !== null;
  if (html === null) {
    cache.misses++;
    html = renderBlocks(
      svc.db
        .prepare<[number], { uid: string; content: string }>(
          'SELECT uid, content FROM blocks WHERE document_id = ? AND deleted = 0 ORDER BY position, id',
        )
        .all(d.id)
        .map((b) => ({ uid: b.uid, content: JSON.parse(b.content) as BlockContent })),
    );
    cache.set(d.uid, key, html);
  } else cache.hits++;
  return {
    uid: d.uid,
    name: d.name,
    entity: d.entity_id !== null ? svc.store.uidOf('entity', d.entity_id) : null,
    kind: d.kind,
    folder: d.folder,
    scope: JSON.parse(d.scope) as string[],
    blocks: marks.length,
    html: fill(svc, w.id, html),
    cached,
  };
}

/** Blocks as the document's own HTML (no references filled in). */
export function renderBlocks(blocks: readonly { uid: string; content: BlockContent }[]): string {
  return docToHtml(blocksToDoc(blocks));
}

// ------------------------------------------------------------------------------------------------ filling in

const MENTION =
  /<a class="wiki-mention" data-entity="(e_[0-9a-z]+)"( data-follow="1")? href="[^"]*">([^<]*)<\/a>/g;
const FACT = /<span class="wiki-fact" data-fact="(f_[0-9a-z]+)">[^<]*<\/span>/g;
const TIMELINE =
  /<div class="wiki-timeline-view"(?: data-timeline="(tl_[0-9a-z]+)")?(?: data-lanes="([^"]*)")?(?: data-from="([^"]*)")?(?: data-to="([^"]*)")?>Timeline<\/div>/g;
const IMAGE = /<img src="([^"]*)" alt="[^"]*"( loading="lazy" decoding="async") data-image="(e_[0-9a-z]+)">/g;
/** FB-148: a placed image's figure, its caption (if any) and its end, for the credit line under the caption. */
const IMAGE_FIGURE =
  /(<img [^>]*? data-image="(e_[0-9a-z]+)">)((?:<figcaption>[^<]*<\/figcaption>)?)<\/figure>/g;
/** FB-140 (ADR 0162): any stored image's element, by its file's fingerprint. */
const ANY_IMAGE = /<img src="\/wiki-images\/[0-9a-f]{2}\/[0-9a-f]{2}\/([0-9a-f]{64})\.webp"[^>]*>/g;
const MAP =
  /<figure( id="[^"]*")? class="wiki-map" data-map="(e_[0-9a-z]+)"(?: data-view="([^"]*)")?><figcaption>([^<]*)<\/figcaption><\/figure>/g;

const unescape = (s: string): string =>
  s.replace(/&(amp|lt|gt|quot|#39);/g, (_, e: string) =>
    e === 'amp' ? '&' : e === 'lt' ? '<' : e === 'gt' ? '>' : e === 'quot' ? '"' : "'",
  );
/** DASH-10: names compared by the one fold. */
const norm = foldName;

/** The reader's address of an entity. */
export const readerHref = (slug: string): string => `/ui/w/${encodeURIComponent(slug).replace(/%2F/g, '/')}`;

/** Fills a document's references in from the records as they stand (never cached). */
export function fill(svc: WikiService, wikiId: number, html: string): string {
  const store = svc.store;
  const typeLabel = (key: string) => store.typeDef(wikiId, key)?.label ?? key;
  const nameFacts = svc.db.prepare<
    [number],
    { value_text: string | null; end_date: string | null; role: string | null }
  >(
    "SELECT value_text, end_date, role FROM facts WHERE subject_id = ? AND property = 'name' AND deleted = 0",
  );
  const entities = new Map<string, ReturnType<typeof store.entity> | null>();
  const entityOf = (uid: string) => {
    if (!entities.has(uid)) {
      try {
        entities.set(uid, store.entity(uid));
      } catch {
        entities.set(uid, null);
      }
    }
    return entities.get(uid) ?? null;
  };

  let out = html.replace(MENTION, (_all, uid: string, follow: string | undefined, written: string) => {
    const e = entityOf(uid);
    if (!e || e.wiki_id !== wikiId)
      return `<span class="wiki-mention wiki-mention-gone" title="An entity no longer in the wiki">${written}</span>`;
    const target = store.follow(e);
    const words = follow ? escapeHtml(target.display_name) : written;
    if (target.deleted)
      return `<span class="wiki-mention wiki-mention-gone" data-entity="${uid}" title="${escapeAttr(`${typeLabel(e.type_key)} · ${e.display_name} (deleted)`)}">${words}</span>`;
    const plain = unescape(written);
    let title = `${typeLabel(target.type_key)} · ${target.display_name}`;
    if (target.id !== e.id) title += ` (${e.display_name} was ${foldedOrMerged(svc, wikiId, e.uid)} into it)`;
    else if (!follow && norm(plain) !== norm(target.display_name)) {
      const had = nameFacts
        .all(target.id)
        .filter((f) => norm(f.value_text ?? '') === norm(plain) && f.value_text !== target.display_name);
      // W5a (ADR 0133, FB-001): a retrospective name was never lived under: “later known as”, never “formerly”.
      if (had.length && had.every((f) => f.role === 'retrospective')) title += ` (later known as “${plain}”)`;
      else if (had.length) title += ` (formerly “${plain}”)`;
    }
    return `<a class="wiki-mention" data-entity="${target.uid}" href="${escapeAttr(readerHref(target.slug))}" title="${escapeAttr(title)}">${words}</a>`;
  });

  out = out.replace(FACT, (_all, uid: string) => factHtml(svc, wikiId, uid));

  // FB-140 (ADR 0162): an image deleted for good is said by its name where it was; nothing asks for its file.
  out = out.replace(ANY_IMAGE, (all, sha: string) => {
    const name = deletedImageName(svc.db, sha);
    return name === null
      ? all
      : `<span class="wiki-image-deleted" data-deleted-image="${sha}">Deleted image: ${escapeHtml(name)}</span>`;
  });

  out = out.replace(IMAGE, (all, src: string, rest: string, uid: string) => {
    const e = entityOf(uid);
    if (!e || e.deleted) return all;
    return `<img src="${src}" alt="${escapeAttr(e.display_name)}"${rest} data-image="${uid}">`;
  });

  // FB-148: under a placed image's caption, who made it, small and muted; only when an artist is recorded.
  const artistsOf = svc.db.prepare<[number], { t: string }>(
    "SELECT value_text AS t FROM facts WHERE subject_id = ? AND property = 'artist' AND deleted = 0 AND value_text IS NOT NULL ORDER BY id",
  );
  out = out.replace(IMAGE_FIGURE, (all, img: string, uid: string, caption: string) => {
    const e = entityOf(uid);
    if (!e || e.deleted) return all;
    const line = artLine(artistsOf.all(e.id).map((r) => r.t));
    return line
      ? `${img}${caption}<small class="wiki-image-credit">${escapeHtml(line)}</small></figure>`
      : all;
  });

  // W5c.2 (ADR 0143): a map in a document: its picture (the map's smallest tile, once tiled), its caption and "Open
  // map" at the view the block keeps; or, once the map is deleted, that it is no longer in the wiki.
  out = out.replace(
    MAP,
    (_all, id: string | undefined, uid: string, viewAttr: string | undefined, caption: string) => {
      const e = entityOf(uid);
      const target = e && e.wiki_id === wikiId ? store.follow(e) : null;
      const row = target
        ? svc.db
            .prepare<[number], { state: string }>(
              'SELECT state FROM maps WHERE entity_id = ? AND deleted = 0',
            )
            .get(target.id)
        : undefined;
      const cap = caption ? `<figcaption>${caption}</figcaption>` : '';
      if (!target || target.deleted || !row)
        return `<figure${id ?? ''} class="wiki-map wiki-map-gone" data-map="${uid}"><p class="wiki-map-note">This map is no longer in the wiki.</p>${cap}</figure>`;
      let view: { date?: string; centre?: [number, number]; zoom?: number; layers?: string[] } = {};
      try {
        view = viewAttr ? (JSON.parse(unescape(viewAttr)) as typeof view) : {};
      } catch {
        view = {};
      }
      const q = new URLSearchParams();
      if (view.date) q.set('asOf', view.date);
      if (view.centre) q.set('at', view.centre.join(','));
      if (view.zoom) q.set('zoom', String(view.zoom));
      if (view.layers) q.set('layers', view.layers.join(','));
      const href = `/ui/w/map/${target.uid}${q.size ? `?${q.toString()}` : ''}`;
      const { image, places } = JSON.parse(row.state) as { image: string; places: string[] };
      const names = places
        .map(entityOf)
        .filter((p) => p !== null)
        .map((p) => store.follow(p))
        .filter((p) => !p.deleted)
        .map((p) => escapeHtml(p.display_name));
      const file = svc.db
        .prepare<[string], { sha: string; width: number; height: number }>(
          `SELECT f.sha256 AS sha, f.width, f.height FROM entities e JOIN images i ON i.entity_id = e.id
           JOIN image_files f ON f.sha256 = i.file_sha256 WHERE e.uid = ?`,
        )
        .get(image);
      const tiles = file ? tileInfo(svc.db, file.sha, file.width, file.height) : null;
      const picture =
        tiles?.state === 'done'
          ? `<img class="wiki-map-picture" src="${escapeAttr(tiles.url.replace('{z}', '0').replace('{y}', '0').replace('{x}', '0'))}" alt="${escapeAttr(target.display_name)}" loading="lazy" decoding="async">`
          : `<span class="wiki-map-picture wiki-map-picture-none">${escapeHtml(target.display_name)}</span>`;
      const when = view.date ? ` as of ${escapeHtml(view.date)}` : '';
      return `<figure${id ?? ''} class="wiki-map" data-map="${target.uid}"><a class="wiki-map-link" href="${escapeAttr(href)}">${picture}</a>${cap}<p class="wiki-map-open"><a href="${escapeAttr(href)}">Open map</a> · ${escapeHtml(target.display_name)}${when}${names.length ? ' · ' + names.join(', ') : ''}</p></figure>`;
    },
  );
  out = out.replace(
    TIMELINE,
    (
      _all,
      uid: string | undefined,
      lanes: string | undefined,
      from: string | undefined,
      to: string | undefined,
    ) => timelineHtml(svc, wikiId, { uid, lanes, from, to }),
  );
  return out;
}

/**
 * W5b.2 (ADR 0141): a timeline block as it stands: a saved timeline's title, lanes and range (or that it is no longer
 * in the wiki), or the block's own lanes; the range in words, from the calendar; and where Timelines opens it.
 */
function timelineHtml(
  svc: WikiService,
  wikiId: number,
  b: {
    uid?: string | undefined;
    lanes?: string | undefined;
    from?: string | undefined;
    to?: string | undefined;
  },
): string {
  const say = describer(svc.store, wikiId);
  const words = (json: string | undefined): string | undefined => {
    if (!json) return undefined;
    try {
      return say.date(JSON.parse(unescape(json)) as DateSpec);
    } catch {
      return undefined;
    }
  };
  const attrs = (o: Record<string, string | undefined>) =>
    Object.entries(o)
      .filter((e): e is [string, string] => e[1] !== undefined)
      .map(([k, v]) => ` ${k}="${escapeAttr(v)}"`)
      .join('');
  if (b.uid) {
    const r = svc.db.prepare<[string], TimelineRow>('SELECT * FROM timelines WHERE uid = ?').get(b.uid);
    if (!r || r.wiki_id !== wikiId || r.deleted)
      return `<div class="wiki-timeline-view wiki-timeline-gone"${attrs({ 'data-timeline': b.uid })}>This timeline is no longer in the wiki</div>`;
    const s = timelineStateOf(r);
    return `<div class="wiki-timeline-view"${attrs({
      'data-timeline': r.uid,
      'data-title': r.title,
      'data-href': `/ui/w/timelines/${encodeURIComponent(r.slug)}`,
      'data-lanes': JSON.stringify(s.lanes.map(laneParam)),
      'data-from-text': s.from ? say.date(s.from) : undefined,
      'data-to-text': s.to ? say.date(s.to) : undefined,
    })}>${escapeHtml(r.title)}</div>`;
  }
  let lanes: LaneSpec[];
  try {
    lanes = (JSON.parse(unescape(b.lanes ?? '[]')) as string[])
      .map(laneFromParam)
      .filter((l): l is LaneSpec => l !== null);
  } catch {
    lanes = [];
  }
  const fromText = words(b.from);
  const toText = words(b.to);
  return `<div class="wiki-timeline-view"${attrs({
    'data-lanes': JSON.stringify(lanes.map(laneParam)),
    'data-href': `/ui/w/timeline?${timelineSearch({ lanes, from: fromText, to: toText })}`,
    'data-from-text': fromText,
    'data-to-text': toText,
  })}>Timeline</div>`;
}

const foldedOrMerged = (svc: WikiService, wiki: number, uid: string): string => {
  const w = svc.store.wikiById(wiki);
  return svc.whereabouts(w.slug, uid)?.how ?? 'merged';
};

/**
 * A fact reference as it stands (W4c.1: shared by the reader's HTML and the editor): its value with its precision, its
 * status where it is not plain canon, and a title saying whose fact it is and when; `gone` when it is no longer there.
 */
export function factRef(
  svc: WikiService,
  wikiId: number,
  uid: string,
): { fact: string; value: string; status: string; title: string; gone?: 'missing' | 'retracted' } {
  let f: ReturnType<typeof svc.store.fact>;
  try {
    f = svc.store.fact(uid);
  } catch {
    return { fact: uid, value: '(a fact no longer in the wiki)', status: '', title: '', gone: 'missing' };
  }
  if (f.wiki_id !== wikiId || f.deleted)
    return {
      fact: uid,
      value: '(a retracted fact)',
      status: '',
      title: 'This fact has been retracted',
      gone: 'retracted',
    };
  const v = svc.factView(f);
  const value =
    typeof v.value === 'string' || typeof v.value === 'number'
      ? String(v.value)
      : 'name' in v.value
        ? v.value.name
        : v.value.text;
  const status = factStatus(v);
  const subject = svc.store.entity(f.subject_id).display_name;
  const when =
    v.start || v.end
      ? ` · ${[v.start ? `from ${v.start}` : '', v.end ? `until ${v.end}` : ''].filter(Boolean).join(' ')}`
      : '';
  const title = `${v.property.replace(/_/g, ' ')} of ${subject}${when}${status ? ` · ${status}` : ''}`;
  return { fact: uid, value, status, title };
}

/** A fact reference as it stands, as HTML. */
function factHtml(svc: WikiService, wikiId: number, uid: string): string {
  const r = factRef(svc, wikiId, uid);
  if (r.gone === 'missing')
    return `<span class="wiki-fact wiki-fact-gone" data-fact="${escapeAttr(uid)}">${escapeHtml(r.value)}</span>`;
  if (r.gone === 'retracted')
    return `<span class="wiki-fact wiki-fact-gone" data-fact="${uid}" title="${escapeAttr(r.title)}">${escapeHtml(r.value)}</span>`;
  const cls = r.status ? ` wiki-fact-${r.status.split(' ')[0]}` : '';
  return `<span class="wiki-fact${cls}" data-fact="${uid}" title="${escapeAttr(r.title)}">${escapeHtml(r.value)}${r.status ? `<span class="wiki-fact-status">${escapeHtml(r.status)}</span>` : ''}</span>`;
}

/** A fact's standing in words, when it is anything other than plain established canon. */
export function factStatus(v: { canon: string; stale?: true; contest?: string; question?: string }): string {
  if (v.contest) return 'contested';
  if (v.canon === 'unresolved') return 'unresolved';
  if (v.canon === 'deduction') return v.stale ? 'deduction (sources changed)' : 'deduction';
  if (v.stale) return 'sources changed';
  return '';
}
