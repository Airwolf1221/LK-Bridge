/**
 * W5c.2 (ADR 0143): the `map` finding: where a map disagrees with the facts (design topic 7: "facts are canon; the map
 * shows them. A check flags a feature that disagrees with the facts"). Each is judged at the feature's own moment (its
 * start: a political tab's date), never at the reader's date, and only where the facts are certain then:
 *
 * - **a. A political region of a polity that did not exist then:** a region of control, sovereignty or a claim, linked
 *   to an entity whose existence (its founding and dissolution, as the life-span check reads them) is certainly over or
 *   not begun at the region's start.
 * - **b. A place's pin inside a polity's control region when the place's own facts name another:** at the region's
 *   start, the place's `controlled_by` or `sovereign` facts certainly hold naming other polities, and none names the
 *   region's. Raised on the pin, once per region.
 * - **c. A control region when the polity's own facts give that control to another:** at the region's start, the
 *   polity's own `controlled_by` fact certainly holds naming another (it was itself under that one's effective control).
 *
 * Imported facts without dates read "possibly" at any date, so they never raise one: only dated facts do. Hidden and
 * deleted features are not checked (their open findings resolve). The finding is on the feature (`item_kind`
 * `feature`), shown on the linked entity; its key is stable, so a dismissed one is never raised again.
 *
 * What an agent does with one (wiki_guide topic maps): fix a plainly wrong link, period or meaning (`wiki_map` link or
 * date), else ask the owner (`wiki_ask`). Never change facts to match the map, never move geometry.
 */
import { describer, judge, type Describer } from '../asof.js';
import { DateProblem, POS_MAX, POS_MIN, rangeOf, type DateSpec, type Range } from '../dates.js';
import { LifeSpans } from '../checks/live.js';
import { Findings, type Found } from '../checks/findings.js';
import type { FactRow, WikiStore } from '../store.js';
import { insidePolygons } from './period.js';
import { mapRow, mapStateOf, featureStateOf, type FeatureRow, type FeatureState } from './model.js';

/** The meanings whose regions say who held the area. */
const POLITICAL = new Set(['control', 'sovereignty', 'claim']);

export interface MapCheck {
  readonly found: Found[];
  /** `feature:<id>` or `entity:<id>` for each item examined (its open map findings not found again resolve). */
  readonly examined: string[];
}

/** FB-107. Reconcile only map entities touched by this revision, or all on upgrade. */
export function missingMaps(store: WikiStore, wiki: number, ids?: number[]): MapCheck {
  const found: Found[] = [];
  const examined: string[] = [];
  const rows = store.db.prepare<[number, string], { id: number; display_name: string }>(
    `SELECT e.id,e.display_name FROM entities e
     WHERE e.wiki_id=? AND e.type_key='map' AND e.deleted=0 AND e.redirect_id IS NULL
     AND e.id IN (SELECT value FROM json_each(?))
     AND NOT EXISTS (SELECT 1 FROM maps m WHERE m.entity_id=e.id AND m.deleted=0)`,
  );
  const targets =
    ids ??
    store.db
      .prepare<[number], { id: number }>("SELECT id FROM entities WHERE wiki_id=? AND type_key='map'")
      .all(wiki)
      .map((e) => e.id);
  for (const id of targets) examined.push(`entity:${id}`);
  for (const e of rows.all(wiki, JSON.stringify(targets)))
    found.push({
      kind: 'map',
      key: `map:missing:${e.id}`,
      entity: e.id,
      item: null,
      text: `${e.display_name} has no map yet: start it from its approved image.`,
    });
  return { found, examined };
}

class Context {
  private readonly depicted = new Map<number, readonly string[]>();

  mapPlaces(id: number) {
    const cached = this.depicted.get(id);
    if (cached) return cached;
    const places = mapStateOf(mapRow(this.store, id)!).places;
    this.depicted.set(id, places);
    return places;
  }

  readonly say: Describer;
  readonly spans: LifeSpans;
  private readonly ranges = new Map<string, Range | null>();
  private readonly cal;

  constructor(
    readonly store: WikiStore,
    readonly wikiId: number,
  ) {
    this.cal = store.calendar(wikiId);
    this.say = describer(store, wikiId);
    this.spans = new LifeSpans(store, wikiId);
  }

  /** The moment a date denotes (null when unknown or not in the calendar). */
  range(d: DateSpec | null): Range | null {
    if (!d) return null;
    const k = JSON.stringify(d);
    if (this.ranges.has(k)) return this.ranges.get(k)!;
    let r: Range | null;
    try {
      r = rangeOf(this.cal, d, (uid) => {
        try {
          return this.store.eventRange(this.store.entity(uid).id);
        } catch {
          return null;
        }
      });
    } catch (e) {
      if (!(e instanceof DateProblem)) throw e;
      r = null;
    }
    if (r && (r.lo <= POS_MIN || r.hi >= POS_MAX)) r = null;
    this.ranges.set(k, r);
    return r;
  }

  name(id: number): string {
    return this.store.entity(id).display_name;
  }

  /**
   * Facts of a property about a subject that certainly hold at a moment. Only a fact with a date of its own counts: an
   * undated fact (most of the import's) says nothing about a particular moment, so it never contradicts a map.
   */
  holding(subject: number, property: string, at: Range): FactRow[] {
    return this.store.db
      .prepare<[number, string], FactRow>(
        "SELECT * FROM facts WHERE subject_id = ? AND property = ? AND deleted = 0 AND value_kind = 'entity' AND value_entity IS NOT NULL ORDER BY id",
      )
      .all(subject, property)
      .filter((f) => dated(f.start_date) || dated(f.end_date))
      .filter((f) => judge(this.store, f, at, this.say).truth === 'true');
  }

  follow(id: number): number {
    return this.store.follow(this.store.entity(id)).id;
  }
}

/** Whether a stored date says when (not absent, not `unknown`). */
const dated = (d: string | null) => d !== null && (JSON.parse(d) as DateSpec).kind !== 'unknown';

const mapName = (c: Context, r: FeatureRow) => c.name(r.map_id);
const label = (s: FeatureState) => (s.name ? `“${s.name}”` : 'an unnamed region');

/** a and c, for one political region. */
function regionFindings(c: Context, r: FeatureRow, s: FeatureState, out: Found[]): void {
  if (r.entity_id === null || !s.meaning || !POLITICAL.has(s.meaning)) return;
  const at = c.range(s.start);
  if (!at) return;
  const polity = c.follow(r.entity_id);
  const when = s.start ? c.say.date(s.start) : '';
  const ex = c.spans.existence(polity);
  if (ex) {
    const j = LifeSpans.judge(at, ex);
    if (j && j.truth === 'false')
      out.push({
        kind: 'map',
        key: `map:a:${r.uid}`,
        entity: polity,
        item: { kind: 'feature', id: r.id },
        text: `On the map “${mapName(c, r)}”, the region ${label(s)} shows ${c.name(polity)}’s ${s.meaning} at ${when}, but ${c.name(polity)} did not exist then (${j.side === 'before' ? ex.words.begin : ex.words.end}: ${j.bound.date}).`,
        details: {
          map: c.store.entity(r.map_id).uid,
          places: c.mapPlaces(r.map_id),
          feature: r.uid,
          case: 'a',
          polity: c.store.entity(polity).uid,
        },
      });
  }
  if (s.meaning !== 'control') return;
  const over = c.holding(polity, 'controlled_by', at).filter((f) => c.follow(f.value_entity!) !== polity);
  if (over.length) {
    const others = [...new Set(over.map((f) => c.name(c.follow(f.value_entity!))))].join(' and ');
    out.push({
      kind: 'map',
      key: `map:c:${r.uid}`,
      entity: polity,
      item: { kind: 'feature', id: r.id },
      text: `On the map “${mapName(c, r)}”, the region ${label(s)} shows ${c.name(polity)} in control at ${when}, but ${c.name(polity)}’s own facts put it under the effective control of ${others} then.`,
      details: {
        map: c.store.entity(r.map_id).uid,
        places: c.mapPlaces(r.map_id),
        feature: r.uid,
        case: 'c',
        polity: c.store.entity(polity).uid,
        facts: over.map((f) => f.uid),
      },
    });
  }
}

/** b, for one pin against the control regions of its map that contain it. */
function pinFindings(c: Context, r: FeatureRow, regions: readonly FeatureRow[], out: Found[]): void {
  if (r.entity_id === null || (r.type !== 'pin' && r.type !== 'label')) return;
  const place = c.follow(r.entity_id);
  const x = r.min_x;
  const y = r.min_y;
  for (const g of regions) {
    if (g.entity_id === null || x < g.min_x || x > g.max_x || y < g.min_y || y > g.max_y) continue;
    const s = featureStateOf(g);
    if (s.meaning !== 'control' || s.hidden || !('polygons' in s.geometry)) continue;
    if (!insidePolygons([x, y], s.geometry.polygons)) continue;
    const at = c.range(s.start);
    if (!at) continue;
    const polity = c.follow(g.entity_id);
    if (polity === place) continue;
    const held = [...c.holding(place, 'controlled_by', at), ...c.holding(place, 'sovereign', at)];
    if (!held.length || held.some((f) => c.follow(f.value_entity!) === polity)) continue;
    const others = [...new Set(held.map((f) => c.name(c.follow(f.value_entity!))))].join(' and ');
    const pin = featureStateOf(r);
    out.push({
      kind: 'map',
      key: `map:b:${r.uid}:${g.uid}`,
      entity: place,
      item: { kind: 'feature', id: r.id },
      text: `On the map “${mapName(c, r)}”, ${c.name(place)}’s pin${pin.name && pin.name !== c.name(place) ? ` (“${pin.name}”)` : ''} lies inside ${label(s)}, ${c.name(polity)}’s control at ${s.start ? c.say.date(s.start) : ''}, but ${c.name(place)}’s own facts name ${others} then.`,
      details: {
        map: c.store.entity(r.map_id).uid,
        places: c.mapPlaces(r.map_id),
        feature: r.uid,
        region: g.uid,
        case: 'b',
        place: c.store.entity(place).uid,
        polity: c.store.entity(polity).uid,
        facts: held.map((f) => f.uid),
      },
    });
  }
}

/** The map findings for these features (each examined whole: a pin against every region of its map containing it). */
export function checkMapFeatures(store: WikiStore, wikiId: number, featureIds: Iterable<number>): MapCheck {
  const ids = [...new Set(featureIds)];
  const examined = ids.map((id) => `feature:${id}`);
  if (!ids.length) return { found: [], examined };
  const c = new Context(store, wikiId);
  const one = store.db.prepare<[number], FeatureRow>('SELECT * FROM map_features WHERE id = ?');
  const regionsOf = new Map<number, FeatureRow[]>();
  const regions = (mapId: number) => {
    let rs = regionsOf.get(mapId);
    if (!rs) {
      rs = store.db
        .prepare<[number], FeatureRow>(
          "SELECT * FROM map_features WHERE map_id = ? AND deleted = 0 AND hidden = 0 AND type = 'region' AND meaning = 'control' AND entity_id IS NOT NULL ORDER BY id",
        )
        .all(mapId);
      regionsOf.set(mapId, rs);
    }
    return rs;
  };
  const found: Found[] = [];
  for (const id of ids) {
    const r = one.get(id);
    if (!r || r.deleted || r.hidden || r.wiki_id !== wikiId) continue;
    if (store.entity(r.map_id).deleted) continue;
    if (r.type === 'region') regionFindings(c, r, featureStateOf(r), found);
    else pinFindings(c, r, regions(r.map_id), found);
  }
  return { found, examined };
}

/**
 * The features a revision's changes concern: those it changed, the pins inside the regions it changed (their b), and
 * the features linked to an entity whose facts it changed (a polity's existence or control, a place's control).
 */
export function featuresConcerned(
  store: WikiStore,
  changedFeatures: readonly number[],
  changedEntities: readonly number[],
): number[] {
  const out = new Set(changedFeatures);
  const db = store.db;
  const one = db.prepare<[number], FeatureRow>('SELECT * FROM map_features WHERE id = ?');
  const pinsIn = db.prepare<[number, number, number, number, number], { id: number }>(
    `SELECT id FROM map_features WHERE map_id = ? AND deleted = 0 AND entity_id IS NOT NULL AND type IN ('pin', 'label')
       AND min_x >= ? AND min_x <= ? AND min_y >= ? AND min_y <= ?`,
  );
  for (const id of changedFeatures) {
    const r = one.get(id);
    if (!r || r.type !== 'region') continue;
    for (const p of pinsIn.all(r.map_id, r.min_x, r.max_x, r.min_y, r.max_y)) out.add(p.id);
  }
  if (changedEntities.length) {
    const linked = db.prepare<[number], { id: number }>(
      'SELECT id FROM map_features WHERE entity_id = ? AND deleted = 0',
    );
    for (const e of new Set(changedEntities)) for (const f of linked.all(e)) out.add(f.id);
  }
  return [...out];
}

/** Every live feature of every live map in a wiki (the once-only pass). */
export function everyFeature(store: WikiStore, wikiId: number): number[] {
  return store.db
    .prepare<[number], { id: number }>(
      `SELECT f.id FROM map_features f JOIN maps m ON m.entity_id = f.map_id
        WHERE f.wiki_id = ? AND f.deleted = 0 AND m.deleted = 0 ORDER BY f.id`,
    )
    .all(wikiId)
    .map((r) => r.id);
}

/**
 * W5c.1 (ADR 0142): the once-only map import's name in `wiki_upgrades`. The import brought LegendKeeper's map pages
 * into the wiki from the kept full snapshot; it ran on the owner's wiki, and went with the importer in W7a.3 (ADR 0145).
 * Where it is recorded, the map findings pass below runs once.
 */
export const MAP_IMPORT = 'w5c1-lk-maps';

/** W5c.2 (ADR 0143): the once-only pass over the maps already held (after the map import has run). */
export const MAP_FINDINGS = 'w5c2-map-findings';

export interface MapFindingsReport {
  readonly wikis: number;
  readonly features: number;
  readonly raised: number;
  readonly cases: { readonly a: number; readonly b: number; readonly c: number };
  readonly ms: number;
}

/**
 * Checks every feature of every map, raising what it finds (never one the owner dismissed), and records itself once.
 * Waits (returns null, unrecorded) until the map import is recorded, so a wiki's imported maps are checked too.
 */
export function runMapFindingsPass(
  svc: { readonly db: WikiStore['db']; readonly store: WikiStore },
  mapImportName: string,
): MapFindingsReport | null {
  const db = svc.db;
  const done = db.prepare<[string], { name: string }>('SELECT name FROM wiki_upgrades WHERE name = ?');
  if (done.get(MAP_FINDINGS) || !done.get(mapImportName)) return null;
  const t0 = performance.now();
  const wikis = db.prepare<[], { id: number }>('SELECT id FROM wikis ORDER BY id').all();
  let features = 0;
  let raised = 0;
  const cases = { a: 0, b: 0, c: 0 };
  db.transaction(() => {
    for (const w of wikis) {
      const ids = everyFeature(svc.store, w.id);
      features += ids.length;
      const r = checkMapFeatures(svc.store, w.id, ids);
      const rec = new Findings(svc.store).reconcile(
        w.id,
        null,
        { kinds: ['map'], items: new Set(r.examined) },
        r.found,
      );
      raised += rec.raised.length;
      for (const f of rec.raised) {
        const k = (JSON.parse(f.details) as { case?: 'a' | 'b' | 'c' }).case;
        if (k) cases[k]++;
      }
    }
    const report = { wikis: wikis.length, features, raised, cases, ms: Math.round(performance.now() - t0) };
    db.prepare('INSERT OR IGNORE INTO wiki_upgrades (name, applied_at, report) VALUES (?, ?, ?)').run(
      MAP_FINDINGS,
      svc.store.now(),
      JSON.stringify(report),
    );
  })();
  return { wikis: wikis.length, features, raised, cases, ms: Math.round(performance.now() - t0) };
}
