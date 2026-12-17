/**
 * W5c.1 (ADR 0142): LegendKeeper's maps brought into the wiki, once, from the kept full snapshot (LegendKeeper is
 * frozen and never read: only the snapshot store is). Each map page becomes one wiki map, one revision by the import,
 * revertible on Review.
 *
 * - **The map.** A page's map tabs share its base image: the first Geography (or Regions) tab's image, else the first
 *   tab's. The map depicts the entity the page was imported as (its Subject resolved, `import_pages`).
 * - **The tabs.** `Geography` and `Regions` tabs are undated, their regions meaning geography (containment). A
 *   `Political - <date>` tab (or a tab whose whole name is a date) is dated by its moment, read by the calendar
 *   engine: its features are certain at that moment and "possibly" until the next political tab's moment (after the
 *   last, until the present: the owner's decision 1). A political name with no readable date is a question for the
 *   owner, naming the map and the tab; its features keep an unknown start (they read "possibly"), never a guessed one.
 *   Any other tab is thematic, its regions with no meaning. W5c.2 (ADR 0143): a thematic tab "named for its theme,
 *   with a date when it depicts one moment" (the owner's Source Formatting guide), as `<theme> - <date>` or with a date
 *   at the end, is dated as a political tab is, but each theme is its own chain: certain at its moment, "possibly"
 *   until the next tab of the same theme (after the last, until the present). A thematic name with no readable date
 *   stays undated and asks nothing. Every feature's group starts with its tab's name.
 * - **Tabs with an image of their own** (the owner's correction of 17 December 2026). A political tab whose image is
 *   another picture of the same area (the same proportions as the base image, within 1%) is a painted political image
 *   on the same map, valid for the tab's period; its features are scaled to the base image. A tab showing a different
 *   area (other proportions) becomes a map of its own, named "<page> — <tab>", of the place its tab name names exactly
 *   (else none). Each case is listed in the report.
 * - **Geometry** is converted exactly from LegendKeeper's `[lat, lng]` to the image's pixels (`posToPixel`, then scaled
 *   from the frame LegendKeeper gave the image to the stored file's size, normally 1).
 * - **Linking.** A feature's `uri` (a page, or a document of a page) links it to the entity that page became; else an
 *   exact name whose type fits (a place on a geography tab; a polity or place on a political tab; either elsewhere),
 *   when exactly one entity has it; else it is unlinked and listed. Never guessed.
 * - **Meaning.** A political region means control, unless its tab's name or its own name says claim or sovereignty.
 * - Names, styles (LegendKeeper's names; a pin's image and zoom range are not carried), folders (as groups) and hidden
 *   flags (a hidden folder hides what it holds) are brought across.
 *
 * Idempotent: every uid is derived from the page, document and feature ids, and each map is recorded in `map_sources`;
 * a map already there is left alone. The pass itself runs once (`wiki_upgrades`), started at attach in the background.
 */
import { createHash } from 'node:crypto';
import type { SnapshotSource } from '../../audits/reader.js';
import type { Manifest, PageEntry } from '../../snapshots/manifest.js';
import { frameFrom, posToPixel, type MapFrame } from '../../maps/geometry.js';
import { classifyName } from '../../tree/classify.js';
import { storedGeometry } from '../../maps/features.js';
import { derivedUid } from '../import/blocks.js';
import { writtenDateSpec } from '../import/dates.js';
import { MAP } from '../import/mapping.js';
import { DateProblem, rangeOf, type DateSpec } from '../dates.js';
import type { WikiService } from '../service.js';
import type { EntityRow } from '../store.js';
import {
  MAP_TYPE,
  roundGeometry,
  styleSchema,
  type FeatureType,
  type Geometry,
  type Meaning,
  type Painted,
  type Pixel,
  type Style,
} from './model.js';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const norm = (s: string) => s.normalize('NFKC').replace(/\s+/gu, ' ').trim().toLowerCase();

/** The once-only pass's name in `wiki_upgrades`. */
export const MAP_IMPORT = 'w5c1-lk-maps';
export const MAP_IMPORT_WORDS =
  'LegendKeeper’s map pages brought into the wiki from the kept full snapshot: one map each, its tabs dated, its features converted and linked';

/** Two images show the same area when their proportions agree this closely. */
export const SAME_AREA = 0.01;
/** At most this many lines in a listed part of the report (the rest counted). */
const LIST_MAX = 300;

export type TabKind = 'geography' | 'political' | 'thematic';

export interface MapImportReport {
  snapshot: string | null;
  pages: number;
  maps: number;
  /** `thematicDated`: thematic tabs dated by their name (W5c.2), each listed in `datedThemes`. */
  tabs: {
    total: number;
    geography: number;
    political: number;
    thematic: number;
    thematicDated: number;
    empty: number;
  };
  /** Thematic tabs dated by their name: "map › tab: theme “…”, from <date> until <date | the present>". */
  datedThemes: string[];
  /** Political tabs with an image of their own of the same area: painted images on their map. */
  painted: string[];
  /** Tabs showing a different area: maps of their own. */
  separate: string[];
  /** Thematic or geography tabs with an image of their own of the same area: features kept, image not shown. */
  imagesNotShown: string[];
  features: {
    total: number;
    pin: number;
    label: number;
    region: number;
    path: number;
    folders: number;
    hidden: number;
  };
  /** Features with no position LegendKeeper gave (not imported). */
  noPosition: number;
  /** Style values that could not be carried (a pin's image, a zoom range, a value the wiki does not take). */
  stylesDropped: number;
  links: { byUri: number; byName: number; unlinked: number; ambiguous: number };
  /** Features that could not be linked: "map › tab › feature". */
  unlinked: string[];
  moments: { read: number; questions: number };
  /** The questions asked: "map › tab". */
  questions: string[];
  /** Pages whose base image is not one the wiki holds (no map made). */
  missingImages: string[];
  /** Maps with no place (the page was not imported as an entity, or a separate map's tab names none). */
  noPlace: string[];
  /** Maps already imported (left alone). */
  already: number;
  revisions: number;
}

export function emptyMapImportReport(): MapImportReport {
  return {
    snapshot: null,
    pages: 0,
    maps: 0,
    tabs: { total: 0, geography: 0, political: 0, thematic: 0, thematicDated: 0, empty: 0 },
    datedThemes: [],
    painted: [],
    separate: [],
    imagesNotShown: [],
    features: { total: 0, pin: 0, label: 0, region: 0, path: 0, folders: 0, hidden: 0 },
    noPosition: 0,
    stylesDropped: 0,
    links: { byUri: 0, byName: 0, unlinked: 0, ambiguous: 0 },
    unlinked: [],
    moments: { read: 0, questions: 0 },
    questions: [],
    missingImages: [],
    noPlace: [],
    already: 0,
    revisions: 0,
  };
}

/** The report with each list cut to LIST_MAX lines (the rest counted), for the log and `wiki_upgrades`. */
export function listedReport(r: MapImportReport): MapImportReport {
  const cut = (l: string[]) =>
    l.length > LIST_MAX ? [...l.slice(0, LIST_MAX), `…and ${l.length - LIST_MAX} more`] : l;
  return {
    ...r,
    datedThemes: cut(r.datedThemes),
    painted: cut(r.painted),
    separate: cut(r.separate),
    imagesNotShown: cut(r.imagesNotShown),
    unlinked: cut(r.unlinked),
    questions: cut(r.questions),
    missingImages: cut(r.missingImages),
    noPlace: cut(r.noPlace),
  };
}

// ------------------------------------------------------------------------------------------------ reading the snapshot

/** A map tab as the snapshot holds it. */
export interface LkTab {
  readonly page: PageEntry;
  readonly id: string;
  readonly name: string;
  readonly rank: string | null;
  readonly order: number;
  readonly image: { readonly url: string; readonly assetId: string | null } | null;
  readonly frame: MapFrame | null;
  readonly features: readonly Obj[];
}

/** The newest full snapshot of a project, its map tabs by page (in page order). */
export async function readLkMaps(
  src: SnapshotSource,
  projectId: string,
): Promise<{ snapshot: string | null; manifest: Manifest | null; pages: Map<string, LkTab[]> }> {
  const fulls = [...src.fulls(projectId)].sort((a, b) => b.takenAt - a.takenAt);
  const pages = new Map<string, LkTab[]>();
  if (!fulls.length) return { snapshot: null, manifest: null, pages };
  const manifest = await src.manifest(fulls[0]!.id);
  if (!manifest) return { snapshot: fulls[0]!.id, manifest: null, pages };
  for (const p of manifest.pages) {
    if (p.deleted) continue;
    const docs = (p.documents ?? []).filter((d) => d.type === 'map');
    if (!docs.length) continue;
    const tabs: LkTab[] = [];
    for (const [order, d] of docs.entries()) {
      const piece = await src.piece(d.sha256);
      const settings = isObj(piece) && isObj(piece.settings) ? piece.settings : {};
      const mi = isObj(settings.mapImage) ? settings.mapImage : null;
      const url = mi ? str(mi.url) : null;
      tabs.push({
        page: p,
        id: d.id,
        name: (str(settings.name) ?? d.name ?? '').replace(/\s+/g, ' ').trim(),
        rank: str(settings.rank),
        order,
        image: url ? { url, assetId: mi ? str(mi.assetId) : null } : null,
        frame: mi ? frameFrom(mi) : null,
        features:
          isObj(piece) && Array.isArray(piece.features) ? (piece.features as unknown[]).filter(isObj) : [],
      });
    }
    tabs.sort((a, b) =>
      a.rank !== null && b.rank !== null && a.rank !== b.rank
        ? a.rank < b.rank
          ? -1
          : 1
        : a.order - b.order,
    );
    pages.set(p.id, tabs);
  }
  return { snapshot: manifest.id, manifest, pages };
}

// ------------------------------------------------------------------------------------------------ the pieces

/**
 * What a tab is, from its name: geography, political (with the date text, when it names one) or thematic. A thematic
 * tab is "named for its theme, with a date when it depicts one moment" (the owner's Source Formatting guide): W5c.2
 * (ADR 0143) reads that date as a political tab's is read, from `<theme> - <date>` (any dash, or a colon) or else from
 * a date at the end of the name (`Civilisation Band 4A 300`; a bare number there is part of the theme, as in
 * `Trade Routes 2`). Its `theme` is the rest of the name, which chains its dated tabs. With no date read it stays
 * undated (`dateText` null): a theme is not a question.
 */
export function tabKindOf(
  name: string,
  readsWhole: (text: string) => boolean,
): { kind: TabKind; dateText: string | null; theme?: string } {
  const n = name.replace(/\s+/g, ' ').trim();
  if (/^(geograph|physical|terrain|topograph|regions?\b)/iu.test(n))
    return { kind: 'geography', dateText: null };
  const p = /^political\b\s*(?:[-–—:]\s*)?(.*)$/iu.exec(n);
  if (p) return { kind: 'political', dateText: p[1]!.trim() || null };
  if (n && readsWhole(n)) return { kind: 'political', dateText: n };
  const themed = (theme: string, dateText: string) => {
    const th = theme.replace(/[\s,;:–—-]+$/u, '').trim();
    return th ? { kind: 'thematic' as const, dateText, theme: th } : null;
  };
  // `<theme> - <date>`: the longest text after a separator (a spaced hyphen, a dash or a colon) that reads whole.
  for (const sep of n.matchAll(/\s+-\s+|\s*[–—:]\s*/gu)) {
    const tail = n.slice(sep.index + sep[0].length);
    if (!tail || !readsWhole(tail)) continue;
    const r = themed(n.slice(0, sep.index), tail);
    if (r) return r;
  }
  // A date at the end: the longest run of the name's last words that reads, leaving a theme before it.
  const words = n.split(' ');
  for (let i = 1; i < words.length; i++) {
    const tail = words.slice(i).join(' ');
    if (/^\d+$/u.test(tail) || !readsWhole(tail)) continue;
    const r = themed(words.slice(0, i).join(' '), tail);
    if (r) return r;
  }
  return { kind: 'thematic', dateText: null, theme: n };
}

/** The key that chains a theme's dated tabs: its words, case and spacing aside. */
export const themeKey = (theme: string): string =>
  theme.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();

/** A political region's meaning: control, unless its tab's or its own name says claim or sovereignty. */
export function politicalMeaning(tabName: string, featureName: string): Meaning {
  for (const t of [featureName, tabName]) {
    if (/\bclaim/iu.test(t)) return 'claim';
    if (/\bsovereign/iu.test(t)) return 'sovereignty';
  }
  return 'control';
}

const LABEL_SIZE: Readonly<Record<string, Style['labelSize']>> = {
  xs: 'small',
  sm: 'small',
  small: 'small',
  md: 'medium',
  medium: 'medium',
  lg: 'large',
  xl: 'large',
  '2xl': 'large',
  '3xl': 'large',
  large: 'large',
};

/** LegendKeeper's style fields the wiki keeps, each checked (a value it does not take is dropped and counted). */
export function styleOf(f: Obj): { style: Style; dropped: number } {
  const shape = styleSchema.shape;
  const out: Record<string, unknown> = {};
  let dropped = 0;
  for (const k of Object.keys(shape) as (keyof typeof shape)[]) {
    let v = f[k];
    if (v === undefined || v === null || v === '') continue;
    if (k === 'labelSize') v = typeof v === 'string' ? LABEL_SIZE[v] : undefined;
    if (k === 'iconGlyph' && typeof v === 'string') v = v.trim();
    const ok = shape[k].safeParse(v);
    if (ok.success && ok.data !== undefined) out[k] = ok.data;
    else dropped++;
  }
  for (const k of ['pinImage', 'visibilityRange']) if (f[k] !== undefined && f[k] !== null) dropped++;
  return { style: out, dropped };
}

/** A feature's geometry in the target image's pixels, or null when LegendKeeper gave it no position. */
export function pixelGeometry(
  type: FeatureType,
  f: Obj,
  frame: MapFrame,
  target: { width: number; height: number },
): Geometry | null {
  const sx = target.width / frame.width;
  const sy = target.height / frame.height;
  const px = (p: readonly [number, number]): Pixel => {
    const q = posToPixel(frame, p);
    return [q.x * sx, q.y * sy];
  };
  const g = storedGeometry(f);
  let out: Geometry | null;
  if (type === 'pin' || type === 'label') out = g.pos ? { point: px(g.pos) } : null;
  else if (type === 'region') {
    const polys = (g.polygons ?? []).filter((p) => p.length >= 3);
    out = polys.length ? { polygons: polys.map((p) => p.map(px)) } : null;
  } else {
    const line = g.polyline ?? [];
    out = line.length >= 2 ? { line: line.map(px) } : null;
  }
  return out ? roundGeometry(out) : null;
}

/** The page an `lk://` link names: a page, a document of a page, or a document alone (the page that holds it). */
export function pageOfUri(uri: string | null, docPage: ReadonlyMap<string, string>): string | null {
  if (!uri) return null;
  const r = /^lk:\/\/resources?\/([A-Za-z0-9_-]+)/i.exec(uri);
  if (r) return r[1]!;
  const d = /^lk:\/\/documents?\/([A-Za-z0-9_-]+)/i.exec(uri);
  if (d) return docPage.get(d[1]!) ?? null;
  return /^lk:\/\/([A-Za-z0-9_-]+)$/i.exec(uri)?.[1] ?? null;
}

const typeUid = (prefix: string, key: string) => `${prefix}_${derivedUid('e', key).slice(2)}`;

// ------------------------------------------------------------------------------------------------ the import

interface Ctx {
  readonly svc: WikiService;
  readonly slug: string;
  readonly wikiId: number;
  readonly report: MapImportReport;
  readonly docPage: Map<string, string>;
  readonly names: Map<string, { uid: string; type: string }[]>;
  readonly read: (text: string) => DateSpec | null;
  readonly order: (d: DateSpec) => number | null;
}

/**
 * Imports the maps of the newest full snapshot of `projectId` into wiki `slug`, one revision per map. Async only while
 * reading the snapshot; every write is synchronous (one transaction per map).
 */
export async function importLkMaps(
  svc: WikiService,
  slug: string,
  src: SnapshotSource,
  projectId: string,
): Promise<MapImportReport> {
  const report = emptyMapImportReport();
  const w = svc.wiki(slug);
  const { snapshot, manifest, pages } = await readLkMaps(src, projectId);
  // No manifest read: the snapshot is reported as not found (null), so the pass waits for a start that can read it.
  report.snapshot = manifest ? snapshot : null;
  if (!manifest) return report;
  ensureMapType(svc, w.id);
  const cal = svc.calendar(slug);
  const docPage = new Map<string, string>();
  for (const p of manifest.pages) for (const d of p.documents ?? []) docPage.set(d.id, p.id);
  const read = (text: string): DateSpec | null => {
    const r = writtenDateSpec(cal, text, null, { world: w.name });
    if ('why' in r) return null;
    try {
      rangeOf(cal, r.date, () => null);
    } catch (e) {
      if (e instanceof DateProblem) return null;
      throw e;
    }
    return r.date;
  };
  const order = (d: DateSpec): number | null => {
    try {
      return rangeOf(cal, d, () => null).lo;
    } catch {
      return null;
    }
  };
  const ctx: Ctx = { svc, slug, wikiId: w.id, report, docPage, names: new Map(), read, order };
  for (const tabs of pages.values()) {
    report.pages++;
    importPage(ctx, tabs);
  }
  return report;
}

/** The `map` type, approved, in a wiki that does not have it yet. */
export function ensureMapType(svc: WikiService, wikiId: number): boolean {
  if (svc.store.typeDef(wikiId, MAP_TYPE)) return false;
  svc.store.defineType(wikiId, MAP_TYPE, MAP, true);
  return true;
}

/** The base image entity of an LegendKeeper map image (`image_lk`), with the stored file's size. */
function imageOf(
  ctx: Ctx,
  image: { url: string; assetId: string | null },
): { uid: string; width: number; height: number; key: string } | null {
  const keys = [...(image.assetId ? [`asset:${image.assetId}`] : []), `url:${sha(image.url)}`];
  for (const key of keys) {
    const r = ctx.svc.db
      .prepare<[number, string], { uid: string; deleted: number; width: number; height: number }>(
        `SELECT e.uid, e.deleted, f.width, f.height FROM image_lk l
           JOIN entities e ON e.id = l.entity_id JOIN images i ON i.entity_id = e.id
           JOIN image_files f ON f.sha256 = i.file_sha256
          WHERE l.wiki_id = ? AND l.lk_ref = ? AND l.state = 'local'`,
      )
      .get(ctx.wikiId, key);
    if (r && !r.deleted) return { uid: r.uid, width: r.width, height: r.height, key: r.uid };
  }
  return null;
}

/** The live entity an imported page became, or null. */
function entityOfPage(ctx: Ctx, pageId: string): EntityRow | null {
  const r = ctx.svc.db
    .prepare<[number, string], { entity_id: number | null }>(
      'SELECT entity_id FROM import_pages WHERE wiki_id = ? AND page_id = ?',
    )
    .get(ctx.wikiId, pageId);
  if (!r?.entity_id) return null;
  const e = ctx.svc.store.follow(ctx.svc.store.entity(r.entity_id));
  return e.deleted || e.wiki_id !== ctx.wikiId ? null : e;
}

/** Entities bearing exactly this name (`matches`' exact tier), cached. */
function exactlyNamed(ctx: Ctx, name: string): { uid: string; type: string }[] {
  const k = norm(name);
  let hit = ctx.names.get(k);
  if (!hit) {
    try {
      hit = ctx.svc
        .matches(ctx.slug, name)
        .filter((m) => m.how === 'exact')
        .map((m) => ({ uid: m.uid, type: m.type }));
    } catch {
      hit = [];
    }
    ctx.names.set(k, hit);
  }
  return hit;
}

const FITS: Readonly<Record<TabKind, readonly string[]>> = {
  geography: ['place'],
  political: ['polity', 'place'],
  thematic: ['place', 'polity'],
};

/** One map of a page: a base image, the tabs on it (with their kinds and moments), and its painted images. */
interface Plan {
  readonly key: string;
  readonly name: string;
  readonly place: string | null;
  readonly image: { uid: string; width: number; height: number };
  readonly tabs: { tab: LkTab; kind: TabKind; dateText: string | null; theme?: string }[];
  readonly paintedTabs: Set<string>;
}

function importPage(ctx: Ctx, tabs: readonly LkTab[]): void {
  const { report } = ctx;
  const page = tabs[0]!.page;
  const readsWhole = (t: string) => ctx.read(t) !== null;
  const kinds = tabs.map((t) => ({ tab: t, ...tabKindOf(t.name, readsWhole) }));
  // The base tab: the first geography tab with an image, else the first with one.
  const base =
    kinds.find((k) => k.kind === 'geography' && k.tab.image && k.tab.frame) ??
    kinds.find((k) => k.tab.image && k.tab.frame);
  if (!base) {
    report.tabs.total += tabs.length;
    report.tabs.empty += tabs.length;
    report.missingImages.push(`${page.name}: no tab has an image`);
    return;
  }
  const baseImage = imageOf(ctx, base.tab.image!);
  if (!baseImage) {
    report.tabs.total += tabs.length;
    report.missingImages.push(`${page.name}: its image is not one the wiki holds (${base.tab.image!.url})`);
    return;
  }
  const subject = entityOfPage(ctx, page.id);
  // The page's display name, its tree tag taken off (“Ranalore - Map”).
  const pageName = classifyName(page.name).displayName.trim() || page.name;
  const main: Plan = {
    key: `map:${page.id}`,
    name: pageName,
    place: subject && subject.type_key !== MAP_TYPE && subject.type_key !== 'image' ? subject.uid : null,
    image: baseImage,
    tabs: [],
    paintedTabs: new Set(),
  };
  const plans: Plan[] = [main];
  const ratio = (f: MapFrame) => f.width / f.height;
  const baseRatio = ratio(base.tab.frame!);
  for (const k of kinds) {
    report.tabs.total++;
    report.tabs[k.kind]++;
    const t = k.tab;
    if (!t.image || !t.frame) {
      if (!t.features.length) report.tabs.empty++;
      // A tab with no image of its own (LegendKeeper keeps none, or a legacy frame): its features are on the base.
      if (t.frame && Math.abs(ratio(t.frame) / baseRatio - 1) > SAME_AREA) {
        report.imagesNotShown.push(
          `${pageName} › ${t.name}: no image, and another area's frame (not imported)`,
        );
        continue;
      }
      main.tabs.push(k);
      continue;
    }
    const img = imageOf(ctx, t.image);
    if (img && img.uid === baseImage.uid) {
      main.tabs.push(k);
      continue;
    }
    const sameArea = Math.abs(ratio(t.frame) / baseRatio - 1) <= SAME_AREA;
    if (sameArea) {
      main.tabs.push(k);
      if (k.kind === 'political' && img) {
        main.paintedTabs.add(t.id);
        report.painted.push(`${pageName} › ${t.name}: a painted political image on the map “${pageName}”`);
      } else
        report.imagesNotShown.push(
          img
            ? `${pageName} › ${t.name}: a ${k.kind} tab with its own image of the same area; its features are on the map “${pageName}”, its image is not shown`
            : `${pageName} › ${t.name}: its image is not one the wiki holds; its features are on the map “${pageName}”`,
        );
      continue;
    }
    if (!img) {
      report.missingImages.push(
        `${pageName} › ${t.name}: another area, and its image is not one the wiki holds (${t.image.url})`,
      );
      continue;
    }
    const named = exactlyNamed(ctx, t.name).filter((m) => m.type === 'place' || m.type === 'polity');
    const name = `${pageName} — ${t.name}`;
    plans.push({
      key: `map:${page.id}:${t.id}`,
      name,
      place: named.length === 1 ? named[0]!.uid : null,
      image: img,
      tabs: [k],
      paintedTabs: new Set(),
    });
    report.separate.push(
      `${pageName} › ${t.name}: another area (${t.frame.width}×${t.frame.height} against ${base.tab.frame!.width}×${base.tab.frame!.height}), a map of its own “${name}”${named.length === 1 ? '' : ', with no place (its tab name names none exactly)'}`,
    );
  }
  for (const p of plans) writePlan(ctx, p);
}

function writePlan(ctx: Ctx, plan: Plan): void {
  const { svc, report } = ctx;
  const entityUid = derivedUid('e', `${ctx.slug}|${plan.key}`);
  const done = svc.db
    .prepare<[number, string], { item_uid: string }>(
      'SELECT item_uid FROM map_sources WHERE wiki_id = ? AND key = ?',
    )
    .get(ctx.wikiId, plan.key);
  const exists = svc.db
    .prepare<[string], { id: number }>('SELECT id FROM entities WHERE uid = ?')
    .get(entityUid);
  if (done || exists) {
    report.already++;
    if (!done)
      svc.db
        .prepare('INSERT OR IGNORE INTO map_sources (wiki_id, key, item_uid) VALUES (?, ?, ?)')
        .run(ctx.wikiId, plan.key, entityUid);
    return;
  }
  if (!plan.place) report.noPlace.push(plan.name);
  // The moments of its dated tabs, in the calendar's order. Its political tabs are one chain and each theme's dated
  // tabs another (W5c.2): a tab's moment lasts until the next one's in its chain, the last until the present.
  const moments = new Map<string, DateSpec | null>();
  const chainOf = new Map<string, string>();
  const questions: { tab: LkTab; uid: string; features: number }[] = [];
  const themed: (typeof plan.tabs)[number][] = [];
  for (const k of plan.tabs) {
    if (k.kind === 'political') {
      const d = k.dateText ? ctx.read(k.dateText) : null;
      moments.set(k.tab.id, d);
      chainOf.set(k.tab.id, 'political');
      if (d) report.moments.read++;
    } else if (k.kind === 'thematic' && k.dateText && k.theme) {
      // A theme's date must be a moment the calendar places; else the tab stays undated (never a question).
      const d = ctx.read(k.dateText);
      if (!d || d.kind === 'unknown' || ctx.order(d) === null) continue;
      moments.set(k.tab.id, d);
      chainOf.set(k.tab.id, `theme:${themeKey(k.theme)}`);
      themed.push(k);
    }
  }
  const dated = [...moments.entries()]
    .filter((e): e is [string, DateSpec] => e[1] !== null && ctx.order(e[1]) !== null)
    .sort((a, b) => ctx.order(a[1])! - ctx.order(b[1])!);
  const endOf = (tabId: string): DateSpec | null => {
    const chain = dated.filter(([id]) => chainOf.get(id) === chainOf.get(tabId));
    const i = chain.findIndex(([id]) => id === tabId);
    return i >= 0 && i + 1 < chain.length ? chain[i + 1]![1] : null;
  };
  for (const k of themed) {
    const end = endOf(k.tab.id);
    report.tabs.thematicDated++;
    report.datedThemes.push(
      `${plan.name} › ${k.tab.name}: theme “${k.theme}”, from ${k.dateText} until ${end ? (plan.tabs.find((x) => moments.get(x.tab.id) === end)?.dateText ?? 'its next tab') : 'the present'}`,
    );
  }
  const period = (tabId: string): { start: DateSpec | null; end: DateSpec | null } => {
    if (!moments.has(tabId)) return { start: null, end: null };
    const d = moments.get(tabId)!;
    return d ? { start: d, end: endOf(tabId) } : { start: { kind: 'unknown' }, end: null };
  };

  const ops: unknown[] = [
    {
      op: 'create_entity',
      ref: '$map',
      type: MAP_TYPE,
      name: plan.name,
      uid: entityUid,
      nameUid: derivedUid('f', `${ctx.slug}|${plan.key}|name`),
      nameNote: 'Imported from LegendKeeper’s map page (W5c.1).',
      distinct: true,
    },
  ];
  const painted: Painted[] = [];
  const features: unknown[] = [];
  const counts = { total: 0, pin: 0, label: 0, region: 0, path: 0, folders: 0, hidden: 0 };
  const links = { byUri: 0, byName: 0, unlinked: 0, ambiguous: 0 };
  const unlinked: string[] = [];
  let noPosition = 0;
  let stylesDropped = 0;
  for (const k of plan.tabs) {
    const t = k.tab;
    const p = period(t.id);
    if (plan.paintedTabs.has(t.id)) {
      const img = imageOf(ctx, t.image!)!;
      painted.push({ image: img.uid, name: t.name, start: p.start, end: p.end, certainty: 'at_start' });
    }
    if (k.kind === 'political' && !moments.get(t.id))
      questions.push({ tab: t, uid: typeUid('q', `${ctx.slug}|${plan.key}|question:${t.id}`), features: 0 });
    if (!t.frame) continue;
    const frame = t.frame;
    // Folders: each feature's group is its tab's name then its folders' names; a hidden folder hides what it holds.
    const byId = new Map<string, Obj>();
    for (const f of t.features) if (typeof f.id === 'string') byId.set(f.id, f);
    const folderPath = (f: Obj): { path: string[]; hidden: boolean } => {
      const path: string[] = [];
      let hidden = false;
      let parent = str(f.parentId);
      for (let n = 0; parent && n < 64; n++) {
        const p2 = byId.get(parent);
        if (!p2 || p2.type !== 'folder') break;
        path.unshift((str(p2.name) ?? '').trim() || 'Folder');
        if (p2.isHidden === true) hidden = true;
        parent = str(p2.parentId);
      }
      return { path, hidden };
    };
    const sorted = [...t.features].sort((a, b) => {
      const ra = str(a.rank);
      const rb = str(b.rank);
      return ra !== null && rb !== null && ra !== rb ? (ra < rb ? -1 : 1) : 0;
    });
    for (const f of sorted) {
      const type = str(f.type);
      if (type === 'folder') {
        counts.folders++;
        continue;
      }
      if (type !== 'pin' && type !== 'label' && type !== 'region' && type !== 'path') continue;
      const geometry = pixelGeometry(type, f, frame, plan.image);
      if (!geometry) {
        noPosition++;
        continue;
      }
      const fid = str(f.id) ?? `${features.length}`;
      const name = (str(f.name) ?? '').replace(/\s+/g, ' ').trim();
      const { path, hidden: folderHidden } = folderPath(f);
      const hidden = f.isHidden === true || folderHidden;
      const s = styleOf(f);
      stylesDropped += s.dropped;
      // Linking: the uri's page, else exactly one entity of that name whose type fits.
      let entity: string | null = null;
      const pageId = pageOfUri(str(f.uri), ctx.docPage);
      const byPage = pageId ? entityOfPage(ctx, pageId) : null;
      if (byPage) {
        entity = byPage.uid;
        links.byUri++;
      } else if (name) {
        const fits = exactlyNamed(ctx, name).filter((m) => FITS[k.kind].includes(m.type));
        if (fits.length === 1) {
          entity = fits[0]!.uid;
          links.byName++;
        } else if (fits.length > 1) links.ambiguous++;
      }
      if (!entity && (name || f.uri)) {
        links.unlinked++;
        unlinked.push(
          `${plan.name} › ${t.name} › ${name || '(unnamed)'}${pageId ? ' (its link names a page that is not an entity)' : ''}`,
        );
      }
      const meaning: Meaning | null =
        type !== 'region'
          ? null
          : k.kind === 'geography'
            ? 'geography'
            : k.kind === 'political'
              ? politicalMeaning(t.name, name)
              : null;
      const q = questions.find((x) => x.tab.id === t.id);
      if (q) q.features++;
      counts.total++;
      counts[type]++;
      if (hidden) counts.hidden++;
      features.push({
        op: 'add_feature',
        uid: typeUid('mf', `${ctx.slug}|${plan.key}|feature:${t.id}:${fid}`),
        map: '$map',
        type,
        name,
        geometry,
        style: s.style,
        group: [t.name, ...path].join(' / '),
        entity,
        meaning,
        ...(chainOf.has(t.id) ? { ...p, certainty: 'at_start' } : {}),
        hidden,
      });
    }
  }
  ops.push({
    op: 'create_map',
    map: '$map',
    image: plan.image.uid,
    place: plan.place,
    painted,
  });
  ops.push(...features);
  for (const q of questions) {
    ops.push({
      op: 'open_question',
      uid: q.uid,
      text: `When does the tab “${q.tab.name}” of the map “${plan.name}” show? Its name has no date the calendar reads, so its ${q.features} feature${q.features === 1 ? '' : 's'}${plan.paintedTabs.has(q.tab.id) ? ' and its painted image' : ''} read “possibly” at every date until it is dated.`,
      items: ['$map'],
      context: `Imported from LegendKeeper’s map page “${q.tab.page.name}”. Date the tab’s features (and painted image) on the map, from the tab’s moment until the next tab’s.`,
    });
    report.questions.push(`${plan.name} › ${q.tab.name}`);
  }
  svc.db.transaction(() => {
    svc.edit(
      ctx.slug,
      {
        author: 'importer',
        tool: 'import',
        summary: `W5c.1: the map “${plan.name}” imported from LegendKeeper (${counts.total} feature${counts.total === 1 ? '' : 's'})`,
      },
      ops,
    );
    svc.db
      .prepare('INSERT OR IGNORE INTO map_sources (wiki_id, key, item_uid) VALUES (?, ?, ?)')
      .run(ctx.wikiId, plan.key, entityUid);
    for (const t of plan.paintedTabs)
      svc.db
        .prepare('INSERT OR IGNORE INTO map_sources (wiki_id, key, item_uid) VALUES (?, ?, ?)')
        .run(ctx.wikiId, `painted:${t}`, entityUid);
  })();
  report.maps++;
  report.revisions++;
  report.moments.questions += questions.length;
  report.features.total += counts.total;
  report.features.pin += counts.pin;
  report.features.label += counts.label;
  report.features.region += counts.region;
  report.features.path += counts.path;
  report.features.folders += counts.folders;
  report.features.hidden += counts.hidden;
  report.links.byUri += links.byUri;
  report.links.byName += links.byName;
  report.links.unlinked += links.unlinked;
  report.links.ambiguous += links.ambiguous;
  report.unlinked.push(...unlinked);
  report.noPosition += noPosition;
  report.stylesDropped += stylesDropped;
}

/**
 * The pass at start: imports each wiki's maps from its project's newest full snapshot, once (recorded in
 * `wiki_upgrades`, with the report). It waits, unrecorded, while no wiki has been imported or a wiki's project has no
 * full snapshot it can read (each start tries again; maps already made are left alone).
 */
export async function runMapImport(
  svc: WikiService,
  source: (projectId: string) => SnapshotSource,
  log?: { info(o: object, m: string): void; warn(o: object, m: string): void },
): Promise<MapImportReport[] | null> {
  if (svc.db.prepare('SELECT 1 FROM wiki_upgrades WHERE name = ?').get(MAP_IMPORT)) return null;
  const out: MapImportReport[] = [];
  let missing = 0;
  const wikis = svc.db
    .prepare<[], { id: number; slug: string }>('SELECT id, slug FROM wikis ORDER BY id')
    .all();
  for (const w of wikis) {
    const run = svc.db
      .prepare<[number], { project_id: string }>(
        "SELECT project_id FROM import_runs WHERE wiki_id = ? AND kind = 'full' ORDER BY id DESC LIMIT 1",
      )
      .get(w.id);
    if (!run) continue;
    const r = await importLkMaps(svc, w.slug, source(run.project_id), run.project_id);
    out.push(r);
    if (r.snapshot === null) {
      missing++;
      log?.warn(
        { wiki: w.slug, project: run.project_id },
        'wiki: no full snapshot of the project could be read: the map import waits for a start that can read one',
      );
    } else log?.info({ wiki: w.slug, ...listedReport(r) }, 'wiki: LegendKeeper maps imported (W5c.1)');
  }
  // A file with no imported wiki yet, or whose snapshot could not be read, waits (unrecorded) for a start that has it.
  if (!out.length || missing) return out.length ? out : null;
  svc.db
    .prepare('INSERT OR IGNORE INTO wiki_upgrades (name, applied_at, report) VALUES (?, ?, ?)')
    .run(MAP_IMPORT, svc.store.now(), JSON.stringify(out.map(listedReport)));
  return out;
}
