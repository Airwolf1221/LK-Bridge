/**
 * W5c.1 (ADR 0142): what a map shows as of a date. Every position comes from the calendar engine (`rangeOf`); nothing
 * here, nor in the reader, works a date out by hand.
 *
 * A feature's period has a start and an end, each a date at its own precision (or none), and a certainty:
 *
 * - `throughout`: true from its start to its end, judged as a fact is (`judgeInterval`): an imprecise end reads
 *   "possibly". With neither date it always holds (a geography tab's features).
 * - `at_start` (the owner's decision 1 of 17 December 2026, for a political tab's regions): certain at its start (the
 *   tab's moment), "possibly" from then until its end (the next tab's moment; with no end, on past the present), false
 *   before its start and from its end on.
 *
 * Decision 1 also says a polity's own dated control or sovereignty facts take precedence where they exist. Where a
 * region of control, sovereignty or a claim, linked to a polity, reads "possibly", what the polity's facts say decides
 * it: before the polity's founding or after its dissolution it is false; and where the places pinned inside the region
 * on the same map have facts of that kind naming the polity that are dated (controlled_by, sovereign, claimed_by), the
 * region is true when any holds at the date, false when none does, and "possibly" otherwise. Its reason says the facts
 * decided it.
 *
 * A painted political image is judged the same way, as `at_start` by default; the map shows the painted image whose
 * period holds (true or possibly) with the latest start, else its base image.
 */
import { describer, judge, judgeInterval, type Describer } from '../asof.js';
import {
  DateProblem,
  POS_MAX,
  POS_MIN,
  rangeOf,
  type DateSpec,
  type Range,
  type WikiCalendar,
} from '../dates.js';
import { LifeSpans } from '../checks/live.js';
import type { FactRow, WikiStore } from '../store.js';
import type { Certainty, FeatureState, Geometry, Meaning, Pixel } from './model.js';

export type MapTruth = 'true' | 'false' | 'possibly';

export interface PeriodJudgement {
  readonly truth: MapTruth;
  /** Why it is not plainly true or false. */
  readonly reason?: string;
  /** The polity's own facts decided it (decision 1's precedence). */
  readonly byFacts?: true;
}

/** The fact a region's meaning corresponds to (design topic 4 A). */
export const MEANING_PROPERTY: Readonly<Record<Exclude<Meaning, 'geography'>, string>> = {
  control: 'controlled_by',
  sovereignty: 'sovereign',
  claim: 'claimed_by',
};

/** A point inside polygons (even-odd over all of them: a region's islands and holes). */
export function insidePolygons(p: Pixel, polygons: readonly (readonly Pixel[])[]): boolean {
  let inside = false;
  const [x, y] = p;
  for (const poly of polygons)
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const [xi, yi] = poly[i]!;
      const [xj, yj] = poly[j]!;
      if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
  return inside;
}

/** The point a feature is placed at for "what contains it": a pin's or label's point, a path's middle, a region's centre. */
export function anchorOf(g: Geometry): Pixel {
  if ('point' in g) return g.point;
  if ('line' in g) return g.line[Math.floor(g.line.length / 2)]!;
  return centreOf(g.polygons);
}

/** The centre of polygons by area (the largest polygon's centroid; its first point when degenerate). */
export function centreOf(polygons: readonly (readonly Pixel[])[]): Pixel {
  let best: Pixel = polygons[0]![0]!;
  let bestArea = -1;
  for (const poly of polygons) {
    let a = 0;
    let cx = 0;
    let cy = 0;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const [xi, yi] = poly[i]!;
      const [xj, yj] = poly[j]!;
      const f = xj * yi - xi * yj;
      a += f;
      cx += (xj + xi) * f;
      cy += (yj + yi) * f;
    }
    const area = Math.abs(a / 2);
    if (area > bestArea && a !== 0) {
      bestArea = area;
      best = [cx / (3 * a), cy / (3 * a)];
    }
  }
  return best;
}

/** What the judge needs of the wiki, built once per answer (one date, one map). */
export class MapJudge {
  readonly cal: WikiCalendar;
  readonly say: Describer;
  private readonly spans: LifeSpans;
  private readonly ranges = new Map<string, Range | null>();
  private readonly holds = new Map<string, PeriodJudgement | null>();

  constructor(
    readonly store: WikiStore,
    readonly wikiId: number,
    /** The date asked about, as a range of positions. */
    readonly q: Range,
  ) {
    this.cal = store.calendar(wikiId);
    this.say = describer(store, wikiId);
    this.spans = new LifeSpans(store, wikiId);
  }

  /** Every moment a date could denote (events followed); null for a date the calendar does not have. */
  range(d: DateSpec): Range | null {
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
    this.ranges.set(k, r);
    return r;
  }

  /** A period as of the date: see the module comment. */
  period(start: DateSpec | null, end: DateSpec | null, certainty: Certainty): PeriodJudgement {
    if (!start && !end) return { truth: 'true' };
    const s = start ? this.range(start) : { lo: POS_MIN, hi: POS_MIN };
    const e = end ? this.range(end) : { lo: POS_MAX, hi: POS_MAX };
    if (!s || !e)
      return { truth: 'possibly', reason: 'one of its dates does not exist in the current calendar' };
    const q = this.q;
    if (certainty === 'throughout') {
      const t = judgeInterval({ start_lo: s.lo, start_hi: s.hi, end_lo: e.lo, end_hi: e.hi }, q);
      return t === 'possibly'
        ? { truth: t, reason: 'its dates are not precise enough to decide' }
        : { truth: t };
    }
    // at_start: certain at its start, possibly until its end. A start with no known moment (a tab whose date could not
    // be read, asked of the owner) is never certain.
    if (start && (s.lo <= POS_MIN || s.hi >= POS_MAX)) {
      if (end && q.lo >= e.lo) return { truth: 'false' };
      return { truth: 'possibly', reason: 'the moment it shows is not known yet (a question for the owner)' };
    }
    if (start && s.lo >= q.hi) return { truth: 'false' };
    if (start && q.lo < s.hi && q.hi > s.lo) return { truth: 'true' };
    if (end && q.lo >= e.lo) return { truth: 'false' };
    const from = start ? this.say.date(start) : 'an unknown date';
    return {
      truth: 'possibly',
      reason: end
        ? `shown as at ${from}; it may have changed before ${this.say.date(end)}`
        : `shown as at ${from}; it may have changed since`,
    };
  }

  /**
   * A feature as of the date, decision 1's precedence included: `places` are the entities pinned inside the region on
   * the same map (only needed for a region of control, sovereignty or a claim linked to an entity).
   */
  feature(f: FeatureState, places: () => readonly number[]): PeriodJudgement {
    const own = this.period(f.start, f.end, f.certainty);
    if (
      own.truth !== 'possibly' ||
      f.type !== 'region' ||
      !f.entity ||
      !f.meaning ||
      f.meaning === 'geography'
    )
      return own;
    const key = `${f.entity}|${f.meaning}|${places().join(',')}`;
    if (this.holds.has(key)) return this.holds.get(key) ?? own;
    const decided = this.byFacts(f.entity, f.meaning, places());
    this.holds.set(key, decided);
    return decided ?? own;
  }

  private byFacts(
    entityUid: string,
    meaning: Exclude<Meaning, 'geography'>,
    places: readonly number[],
  ): PeriodJudgement | null {
    let polity: number;
    try {
      polity = this.store.follow(this.store.entity(entityUid)).id;
    } catch {
      return null;
    }
    const name = this.store.entity(polity).display_name;
    // Its existence: before its founding or after its dissolution, it held nothing.
    const ex = this.spans.existence(polity);
    if (ex) {
      const j = LifeSpans.judge(this.q, ex);
      if (j && j.truth === 'false')
        return {
          truth: 'false',
          reason: `${name} did not exist then (${j.side === 'before' ? ex.words.begin : ex.words.end}: ${j.bound.date})`,
          byFacts: true,
        };
    }
    if (!places.length) return null;
    const prop = MEANING_PROPERTY[meaning];
    const marks = places.map(() => '?').join(',');
    const facts = this.store.db
      .prepare<unknown[], FactRow>(
        `SELECT * FROM facts WHERE property = ? AND value_entity = ? AND deleted = 0 AND subject_id IN (${marks})
            AND (start_date IS NOT NULL OR end_date IS NOT NULL)`,
      )
      .all(prop, polity, ...places);
    if (!facts.length) return null;
    const truths = facts.map((x) => judge(this.store, x, this.q, this.say).truth);
    const words = `${name}’s own dated ${meaning === 'claim' ? 'claims' : meaning} facts for the places in it`;
    if (truths.includes('true')) return { truth: 'true', reason: `from ${words}`, byFacts: true };
    if (truths.every((t) => t === 'false')) return { truth: 'false', reason: `from ${words}`, byFacts: true };
    return {
      truth: 'possibly',
      reason: `from ${words}: their dates are not precise enough to decide`,
      byFacts: true,
    };
  }
}
