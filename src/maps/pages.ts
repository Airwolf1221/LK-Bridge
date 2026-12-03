/**
 * Map pages (M1, ADR 0093; Source Formatting's "Maps" under Nation-Centred Territorial Navigation). Pure: the rules of
 * a map page's name, its place beside its area's World or Continent Reference, its tab names and their order. Nothing
 * here reads or writes anything.
 *
 * - **The page.** Each mapped area (the world, each continent) has ONE map page, `<Area> - Map` (`Ranalore - Map`), its
 *   Reference Type `Map Reference`, in the area's own index directly after the area's World or Continent Reference.
 * - **The tabs.** The page's first document is its Main tab (coverage and conventions). Its map tabs are `Geography`
 *   (optionally `Regions`), `Political - <chronology date expression>` snapshots and thematic tabs, every one on the
 *   area's one base image. Their order: Main (and any other page document before the first map tab), Geography,
 *   Regions, the political snapshots by date, then the thematic tabs.
 */
import type { MapPagesRules } from '../packs/types.js';
import type { SiblingCompare, OrderKey } from '../registry/ordering.js';

type Obj = Record<string, unknown>;

/** Names compared as the tree compares them: whitespace collapsed, case ignored. */
const key = (s: string): string => s.replace(/\s+/g, ' ').trim().toLowerCase();

// ============================================================================================ the page

/** The map page's display name for an area: `<Area> - Map`. */
export const mapPageName = (rules: MapPagesRules, area: string): string => `${area.trim()} - ${rules.role}`;

/** Whether a page is a map page: its Reference Type is the map one, or (no type read yet) its name is `<x> - Map`. */
export function isMapPage(
  rules: MapPagesRules,
  page: { readonly displayName: string; readonly referenceType?: string | null },
): boolean {
  if (page.referenceType) return key(page.referenceType) === key(rules.referenceType);
  return key(page.displayName).endsWith(` - ${key(rules.role)}`);
}

/** A source directly in an area's index whose Reference Type is one of the area Reference Types. */
export interface AreaReference {
  readonly id: string;
  readonly displayName: string;
}

export type AreaReferenceChoice =
  | { readonly ok: true; readonly reference: AreaReference; readonly why: string }
  | {
      readonly ok: false;
      readonly code: 'AREA_REFERENCE_MISSING' | 'AREA_REFERENCE_AMBIGUOUS';
      readonly message: string;
      readonly candidates: readonly AreaReference[];
    };

/**
 * Which of an index's area References its map page stands beside: the owner's by-name anchor for this index, else the
 * only one, else the one whose Subject is the area's name. Several with nothing to choose between them is refused.
 */
export function chooseAreaReference(
  rules: MapPagesRules,
  area: string,
  references: readonly AreaReference[],
): AreaReferenceChoice {
  const anchor = rules.anchors.find((a) => key(a.home) === key(area));
  if (anchor) {
    const hit = references.find((r) => key(r.displayName) === key(anchor.page));
    if (hit) return { ok: true, reference: hit, why: `the owner’s choice for ${area} (${anchor.page})` };
  }
  if (references.length === 1)
    return { ok: true, reference: references[0]!, why: `${area}’s only World or Continent Reference` };
  if (references.length === 0)
    return {
      ok: false,
      code: 'AREA_REFERENCE_MISSING',
      message: `${area} holds no ${rules.areaReferenceTypes.join(' or ')}: a map page stands beside its area’s own Reference.`,
      candidates: [],
    };
  const own = references.filter((r) => key(subjectOf(r.displayName)) === key(area));
  if (own.length === 1)
    return { ok: true, reference: own[0]!, why: `the Reference whose Subject is ${area}` };
  return {
    ok: false,
    code: 'AREA_REFERENCE_AMBIGUOUS',
    message: `${area} holds ${references.length} pages of type ${rules.areaReferenceTypes.join(' or ')}, and nothing says which one its map stands beside. Name it in dependencies, or ask the owner to add it to the pack’s map anchors.`,
    candidates: references,
  };
}

/** The Subject of a templated name: `Ranalore - Continent` → `Ranalore`. */
export function subjectOf(displayName: string): string {
  const i = displayName.search(/\s[-–—]\s/);
  return (i < 0 ? displayName : displayName.slice(0, i)).trim();
}

/**
 * The sibling order with map pages placed directly after their area's Reference: a page named `anchorOf(name)` sorts
 * as if it had that name, just after it. Everything else is `base`'s order, unchanged.
 */
export function withMapAnchors(
  base: SiblingCompare,
  anchorOf: (displayName: string) => string | null,
): SiblingCompare {
  const eff = (x: OrderKey): { k: OrderKey; after: number } => {
    const a = anchorOf(x.displayName);
    return a === null ? { k: x, after: 0 } : { k: { ...x, displayName: a }, after: 1 };
  };
  return (a, b) => {
    const ea = eff(a);
    const eb = eff(b);
    return base(ea.k, eb.k) || ea.after - eb.after;
  };
}

/**
 * The anchor function for one parent: its map page (`<parent> - Map`, the parent being the area's index) sorts after
 * the area Reference the rules choose among `children`. `children` is read only when a map page's name is asked about.
 */
export function mapAnchorsFor(
  rules: MapPagesRules,
  parent: { readonly displayName: string; readonly kind: string },
  children: () => readonly {
    readonly id: string;
    readonly displayName: string;
    readonly kind: string;
    readonly referenceType?: string | null;
  }[],
): (displayName: string) => string | null {
  if (parent.kind !== 'index') return () => null;
  const own = key(mapPageName(rules, parent.displayName));
  let anchor: string | null | undefined;
  return (displayName) => {
    if (key(displayName) !== own) return null;
    if (anchor === undefined) {
      const want = new Set(rules.areaReferenceTypes.map(key));
      const refs = children().filter(
        (c) => (c.kind === 'bsrc' || c.kind === 'bwrk') && want.has(key(c.referenceType ?? '')),
      );
      const c = chooseAreaReference(rules, parent.displayName, refs);
      anchor = c.ok ? c.reference.displayName : null;
    }
    return anchor;
  };
}

// ============================================================================================ the tabs

export type TabKind = 'main' | 'geography' | 'regions' | 'political' | 'thematic';

/** A date read for a political tab: its text and where it sorts in the calendar. */
export interface TabDate {
  readonly text: string;
  readonly order: readonly number[];
}

/** Reads a chronology date expression WHOLE (the calendar's parser), or null. */
export type TabDateReader = (text: string) => TabDate | null;

export interface Tab {
  readonly kind: TabKind;
  readonly name: string;
  /** A political tab's date, when it was read. */
  readonly date?: TabDate;
}

export type TabName =
  | { readonly ok: true; readonly tab: Tab }
  | { readonly ok: false; readonly code: string; readonly message: string; readonly tab?: Tab };

const POLITICAL = (rules: MapPagesRules) =>
  new RegExp(`^${escape(rules.tabs.political)}(\\s*)([-–—])(\\s*)(.*)$`, 'i');
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The accepted tab names, in words (for refusals and the guide). */
export const tabForms = (rules: MapPagesRules): string =>
  `“${rules.tabs.geography}”, “${rules.tabs.regions}”, “${rules.tabs.political} - <date>” (a chronology date expression the calendar reads, such as “${rules.tabs.political} - 4A 300”), or a thematic name (“Trade Routes”)`;

/**
 * What a tab's name says, against the governance: Geography, Regions, `Political - <date>` (the date read whole by the
 * calendar, when a reader is given; null: not checked) or a thematic name. A name that is a reserved one in another
 * case or spacing, a political name in another form, or a political date the calendar cannot read is refused, saying why.
 */
export function classifyTab(rules: MapPagesRules, name: string, readDate: TabDateReader | null): TabName {
  const n = name.replace(/\s+/g, ' ').trim();
  const t = rules.tabs;
  if (n === '') return { ok: false, code: 'TAB_NAME_INVALID', message: 'A tab needs a name.' };
  if (n.length > 200)
    return { ok: false, code: 'TAB_NAME_INVALID', message: 'A tab name is at most 200 characters.' };
  for (const [kind, word] of [
    ['main', t.main],
    ['geography', t.geography],
    ['regions', t.regions],
  ] as const) {
    if (n === word) return { ok: true, tab: { kind, name: n } };
    if (key(n) === key(word))
      return {
        ok: false,
        code: 'TAB_NAME_NONSTANDARD',
        message: `“${n}” is the reserved tab “${word}” written another way: name it exactly “${word}”.`,
        tab: { kind, name: n },
      };
  }
  const m = POLITICAL(rules).exec(n);
  if (m) {
    const [, before, dash, after, rest] = m;
    const date = (rest ?? '').trim();
    const exact = n.startsWith(t.political) && before === ' ' && dash === '-' && after === ' ' && date !== '';
    if (!exact)
      return {
        ok: false,
        code: 'TAB_NAME_NONSTANDARD',
        message: `A political snapshot is named “${t.political} - <date>” exactly (a spaced hyphen, then a chronology date expression); “${n}” is not.`,
        tab: { kind: 'political', name: n },
      };
    if (readDate === null) return { ok: true, tab: { kind: 'political', name: n } };
    const d = readDate(date);
    if (!d)
      return {
        ok: false,
        code: 'TAB_DATE_UNREADABLE',
        message: `“${date}” in “${n}” is not a date the calendar reads whole (calendar_date shows the accepted forms).`,
        tab: { kind: 'political', name: n },
      };
    return { ok: true, tab: { kind: 'political', name: n, date: d } };
  }
  if (key(n).startsWith(key(t.political)))
    return {
      ok: false,
      code: 'TAB_NAME_NONSTANDARD',
      message: `A tab starting “${t.political}” is a political snapshot: name it “${t.political} - <date>”.`,
      tab: { kind: 'political', name: n },
    };
  if (key(n) === key(rules.role) || key(n) === key(`${rules.role}s`))
    return {
      ok: false,
      code: 'TAB_NAME_NONSTANDARD',
      message: `“${n}” says nothing a map page’s tab name does not: use “${t.geography}”, or a thematic name.`,
      tab: { kind: 'thematic', name: n },
    };
  return { ok: true, tab: { kind: 'thematic', name: n } };
}

const GROUP: Readonly<Record<TabKind, number>> = {
  main: 0,
  geography: 1,
  regions: 2,
  political: 3,
  thematic: 4,
};

/** Compares two dates' orders (lexicographic over the numbers). */
export function compareOrders(a: readonly number[], b: readonly number[]): number {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (a[i] ?? -Infinity) - (b[i] ?? -Infinity);
    if (d !== 0) return d < 0 ? -1 : 1;
  }
  return 0;
}

/** Negative when tab `a` belongs before tab `b` (a political tab with no date read sorts after the dated ones). */
export function compareTabs(a: Tab, b: Tab): number {
  const g = GROUP[a.kind] - GROUP[b.kind];
  if (g !== 0) return g;
  if (a.kind === 'political') {
    if (a.date && b.date) return compareOrders(a.date.order, b.date.order);
    if (a.date) return -1;
    if (b.date) return 1;
  }
  return 0;
}

/** A document of the page, in tab order, as the placement reads it. */
export interface PageTab {
  readonly id: string;
  readonly name: string;
  readonly type: string | null;
  readonly rank: string | null;
}

/**
 * Where a new map tab goes among the page's documents (in tab order): directly after the last document that belongs
 * at or before it. A page document (the Main tab and any other text tab) counts as Main while it stands before the
 * first map tab; a thematic tab goes last. Null: the page has no document (never, as a page has its Main tab).
 */
export function tabAnchor(
  rules: MapPagesRules,
  docs: readonly PageTab[],
  tab: Tab,
  readDate: TabDateReader | null,
): string | null {
  let seenMap = false;
  let anchor: string | null = null;
  for (const d of docs) {
    let t: Tab;
    if (d.type === 'map') {
      seenMap = true;
      const c = classifyTab(rules, d.name, readDate);
      t = c.ok ? c.tab : (c.tab ?? { kind: 'thematic', name: d.name });
    } else t = { kind: seenMap ? 'thematic' : 'main', name: d.name };
    if (tab.kind === 'thematic' || compareTabs(t, tab) <= 0) anchor = d.id;
  }
  return anchor;
}

// ============================================================================================ features

/** The image a map document shows, as compared: its asset id, else its url; null for none. */
export function imageKeyOf(mapImage: unknown): string | null {
  if (!mapImage || typeof mapImage !== 'object') return null;
  const m = mapImage as Obj;
  if (typeof m.assetId === 'string' && m.assetId !== '') return `asset:${m.assetId}`;
  if (typeof m.url === 'string' && m.url !== '') return `url:${m.url}`;
  return null;
}
