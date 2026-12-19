/**
 * W5b.1 (ADR 0140): saved timelines in the reader and for the owner (design topic 7; the pattern of collections, ADR
 * 0124). The store's side (the operations' shapes, a timeline's whole state, its changes and their revert) is
 * `timeline-store.ts`; drawing it is `timeline.ts`.
 *
 * - **Reading**: the wiki's saved timelines, and one with its lanes as of the reader's date. A lane whose entity was
 *   merged since reads as the one it went into; one whose entity or collection is gone says “no longer in the wiki”.
 * - **The owner's changes**: save one (from the Timelines page), rename it, change its description, lanes or range, add an
 *   entity to it (the entity page's “Add to timeline”), delete it. Each is one revision by the owner, revertible, not
 *   canon. A change made on a version the timeline has since moved past is refused (`CONFLICT`).
 */
import * as z from 'zod';
import { POS_MAX, POS_MIN, rangeOf, type DateSpec } from './dates.js';
import { applyOwner } from './owner-facts.js';
import { readDate, type ReaderDate } from './reader.js';
import type { WikiService } from './service.js';
import { WikiError } from './store.js';
import { laneParam, timelineView, type LaneSpec, type TimelineView } from './timeline.js';
import {
  laneSpecSchema,
  TIMELINE_LANES_MAX,
  timelineRow,
  timelineStateOf,
  type TimelineRow,
} from './timeline-store.js';
import { describer } from './asof.js';

export interface TimelineSummary {
  readonly uid: string;
  readonly slug: string;
  readonly title: string;
  readonly description: string;
  readonly lanes: number;
  /** Its lanes in words (“Mehrana the Twice-Born · the collection “Rulers” · every event”). */
  readonly words: string;
  /** Its range as written (null ends: the whole span). */
  readonly from: string | null;
  readonly to: string | null;
  readonly version: number;
  readonly href: string;
}

export function rowIn(svc: WikiService, slug: string, ref: string): TimelineRow {
  const w = svc.wiki(slug);
  const r = timelineRow(svc.store, ref, w.id);
  if (r.wiki_id !== w.id || r.deleted) throw new WikiError('NOT_FOUND', `No saved timeline ${ref}.`);
  return r;
}

/** A lane in words, for a list of timelines and for agents. */
export function laneWords(svc: WikiService, slug: string, l: LaneSpec): string {
  const name = (uid: string) => {
    try {
      const e = svc.store.follow(svc.store.entity(uid));
      return e.deleted ? `${uid} (no longer in the wiki)` : e.display_name;
    } catch {
      return `${uid} (no longer in the wiki)`;
    }
  };
  switch (l.kind) {
    case 'entity':
      return name(l.entity);
    case 'collection': {
      try {
        const c = svc.db
          .prepare<[string], { title: string; deleted: number }>(
            'SELECT title, deleted FROM collections WHERE uid = ?',
          )
          .get(l.collection);
        return c && !c.deleted ? `the collection “${c.title}”` : `a collection no longer in the wiki`;
      } catch {
        return 'a collection';
      }
    }
    case 'query':
      return `a saved query (${Object.entries(l.query)
        .filter(([, v]) => v !== undefined && v !== false)
        .map(([k, v]) => (k === 'memberOf' ? `member of ${name(String(v))}` : `${k} ${String(v)}`))
        .join(', ')})`;
    case 'all':
      return `every event${l.type ? ` with a ${l.type}` : ''}${l.participant ? ` with ${name(l.participant)}` : ''}${l.text ? ` named “${l.text}”` : ''}`;
  }
}

function summaryOf(svc: WikiService, slug: string, r: TimelineRow): TimelineSummary {
  const s = timelineStateOf(r);
  const say = describer(svc.store, r.wiki_id);
  return {
    uid: r.uid,
    slug: r.slug,
    title: s.title,
    description: s.description,
    lanes: s.lanes.length,
    words: s.lanes.map((l) => laneWords(svc, slug, l)).join(' · '),
    from: s.from ? say.date(s.from) : null,
    to: s.to ? say.date(s.to) : null,
    version: r.version,
    href: `/ui/w/timelines/${r.slug}`,
  };
}

/** The wiki's saved timelines, by title. */
export function listTimelines(svc: WikiService, slug: string): { timelines: TimelineSummary[] } {
  const w = svc.wiki(slug);
  const rows = svc.db
    .prepare<[number], TimelineRow>(
      'SELECT * FROM timelines WHERE wiki_id = ? AND deleted = 0 ORDER BY title COLLATE NOCASE, id',
    )
    .all(w.id);
  return { timelines: rows.map((r) => summaryOf(svc, slug, r)) };
}

/** A saved timeline's range as positions (null ends: the whole span). */
export function rangeOfTimeline(svc: WikiService, slug: string, from: DateSpec | null, to: DateSpec | null) {
  const cal = svc.calendar(slug);
  const ev = (uid: string) => {
    try {
      return svc.store.eventRange(svc.store.entity(uid).id);
    } catch {
      return null;
    }
  };
  return {
    ...(from ? { lo: rangeOf(cal, from, ev).lo } : {}),
    ...(to ? { hi: rangeOf(cal, to, ev).hi } : {}),
  };
}

/** One saved timeline, with its lanes drawn as of the date (over its own range unless one is given). */
export function readTimeline(
  svc: WikiService,
  slug: string,
  ref: string,
  asOf: ReaderDate,
  /** `view: false`: its summary and state alone (the reader draws the lanes itself), with an empty view. */
  o: { lo?: number; hi?: number; width?: number; view?: boolean } = {},
): TimelineSummary & {
  readonly state: {
    lanes: readonly LaneSpec[];
    params: readonly string[];
    from: DateSpec | null;
    to: DateSpec | null;
  };
  readonly view: TimelineView;
} {
  const r = rowIn(svc, slug, ref);
  const s = timelineStateOf(r);
  const own = rangeOfTimeline(svc, slug, s.from, s.to);
  const view: TimelineView =
    o.view === false
      ? { lanes: [], range: { lo: own.lo ?? POS_MIN, hi: own.hi ?? POS_MAX }, cursor: null }
      : timelineView(svc, slug, {
          lanes: s.lanes,
          saved: { lanes: s.lanes, legacy: !!r.legacy_rows },
          ...(o.lo !== undefined ? { lo: o.lo } : own.lo !== undefined ? { lo: own.lo } : {}),
          ...(o.hi !== undefined ? { hi: o.hi } : own.hi !== undefined ? { hi: own.hi } : {}),
          ...(o.width !== undefined ? { width: o.width } : {}),
          asOf,
        });
  return {
    ...summaryOf(svc, slug, r),
    state: { lanes: s.lanes, params: s.lanes.map(laneParam), from: s.from, to: s.to },
    view,
  };
}

/** The saved timelines an entity has a lane in, and those it could be added to (the entity page's “Add to timeline”). */
export function timelinesOf(svc: WikiService, slug: string, entity: string) {
  const w = svc.wiki(slug);
  const e = svc.store.follow(svc.store.entity(entity));
  const rows = svc.db
    .prepare<[number], TimelineRow>(
      'SELECT * FROM timelines WHERE wiki_id = ? AND deleted = 0 ORDER BY title COLLATE NOCASE, id',
    )
    .all(w.id);
  return {
    entity: e.uid,
    timelines: rows.map((r) => {
      const s = timelineStateOf(r);
      return {
        uid: r.uid,
        title: s.title,
        version: r.version,
        lanes: s.lanes.length,
        href: `/ui/w/timelines/${r.slug}`,
        has: s.lanes.some((l) => l.kind === 'entity' && sameEntity(svc, l.entity, e.uid)),
      };
    }),
  };
}

const sameEntity = (svc: WikiService, a: string, uid: string) => {
  try {
    return svc.store.follow(svc.store.entity(a)).uid === uid;
  } catch {
    return false;
  }
};

// ---------------------------------------------------------------------------------------------- the owner's

const written = z.string().trim().min(1).max(100);

export const makeTimelineSchema = z
  .object({
    title: z.string().trim().min(1).max(200),
    description: z.string().max(2000).optional(),
    lanes: z.array(laneSpecSchema).max(TIMELINE_LANES_MAX),
    /** The range, as written (“4A 500”, “Isar 5A 910”). */
    from: written.optional(),
    to: written.optional(),
  })
  .strict();

export const changeTimelineSchema = z
  .object({
    timeline: z.string().min(1),
    version: z.number().int().positive(),
    title: z.string().trim().min(1).max(200).optional(),
    description: z.string().max(2000).optional(),
    lanes: z.array(laneSpecSchema).max(TIMELINE_LANES_MAX).optional(),
    /** As written; null for the whole span. */
    from: written.nullable().optional(),
    to: written.nullable().optional(),
  })
  .strict();

export const addToTimelineSchema = z
  .object({ timeline: z.string().min(1), entity: z.string().min(1) })
  .strict();

export const deleteTimelineSchema = z
  .object({ timeline: z.string().min(1), version: z.number().int().positive() })
  .strict();

export interface TimelineResult {
  readonly revision: string;
  readonly timeline: TimelineSummary | null;
  readonly message: string;
}

const done = (
  svc: WikiService,
  slug: string,
  revision: string,
  uid: string,
  message: string,
): TimelineResult => {
  const r = timelineRow(svc.store, uid);
  return { revision, timeline: r.deleted ? null : summaryOf(svc, slug, r), message };
};

/**
 * Lanes as the owner or an agent gives them, with each entity named by uid, address or any name: kept by uid (a name
 * that names more than one entity is refused, naming them).
 */
export function resolveLanes(svc: WikiService, slug: string, lanes: readonly LaneSpec[]): LaneSpec[] {
  const uid = (r: string) => (/^\$/.test(r) ? r : svc.resolveMention(slug, r));
  return lanes.map((l) => {
    if (l.kind === 'entity') return { ...l, entity: uid(l.entity) };
    if (l.kind === 'query' && l.query.memberOf)
      return { ...l, query: { ...l.query, memberOf: uid(l.query.memberOf) } };
    if (l.kind === 'all' && l.participant) return { ...l, participant: uid(l.participant) };
    return l;
  });
}

/** A date as written, read in the world's calendar (any form the wiki shows a date in). */
const dateOf = (svc: WikiService, slug: string, text: string): DateSpec => readDate(svc, slug, text).spec;

/** Saves a timeline: one revision by the owner. */
export function makeTimeline(
  svc: WikiService,
  slug: string,
  input: z.infer<typeof makeTimelineSchema>,
  o: { summary?: string } = {},
): TimelineResult {
  const r = applyOwner(
    svc,
    slug,
    [
      {
        op: 'create_timeline',
        ref: '$t',
        title: input.title,
        ...(input.description !== undefined ? { description: input.description } : {}),
        lanes: resolveLanes(svc, slug, input.lanes),
        ...(input.from ? { from: dateOf(svc, slug, input.from) } : {}),
        ...(input.to ? { to: dateOf(svc, slug, input.to) } : {}),
      },
    ],
    {},
    o.summary ?? `Saved the timeline “${input.title}”`,
  );
  return done(
    svc,
    slug,
    r.revision,
    r.refs.$t!,
    `Saved “${input.title}”. It is on Wiki review, with Revert.`,
  );
}

/** Renames a saved timeline or changes its description, lanes or range: one revision by the owner. */
export function changeTimeline(
  svc: WikiService,
  slug: string,
  input: z.infer<typeof changeTimelineSchema>,
  o: { summary?: string } = {},
): TimelineResult {
  const row = rowIn(svc, slug, input.timeline);
  const r = applyOwner(
    svc,
    slug,
    [
      {
        op: 'change_timeline',
        timeline: row.uid,
        version: input.version,
        ...(input.title !== undefined ? { title: input.title } : {}),
        ...(input.description !== undefined ? { description: input.description } : {}),
        ...(input.lanes !== undefined ? { lanes: resolveLanes(svc, slug, input.lanes) } : {}),
        ...(input.from !== undefined
          ? { from: input.from === null ? null : dateOf(svc, slug, input.from) }
          : {}),
        ...(input.to !== undefined ? { to: input.to === null ? null : dateOf(svc, slug, input.to) } : {}),
      },
    ],
    {},
    o.summary ?? `Changed the saved timeline “${input.title ?? row.title}”`,
  );
  return done(svc, slug, r.revision, row.uid, 'Saved. It is on Wiki review, with Revert.');
}

/** Adds an entity's lane at the end of a saved timeline (said, and nothing written, when it has one already). */
export function addToTimeline(
  svc: WikiService,
  slug: string,
  input: z.infer<typeof addToTimelineSchema>,
): TimelineResult | { already: true; message: string } {
  const row = rowIn(svc, slug, input.timeline);
  const s = timelineStateOf(row);
  const e = svc.store.follow(svc.store.entity(svc.resolveMention(slug, input.entity)));
  if (s.lanes.some((l) => l.kind === 'entity' && sameEntity(svc, l.entity, e.uid)))
    return { already: true, message: `${e.display_name} is already in “${s.title}”.` };
  if (s.lanes.length >= TIMELINE_LANES_MAX)
    throw new WikiError(
      'INVALID',
      `“${s.title}” has ${TIMELINE_LANES_MAX} lanes, the most a timeline holds.`,
    );
  const r = applyOwner(
    svc,
    slug,
    [
      {
        op: 'change_timeline',
        timeline: row.uid,
        version: row.version,
        lanes: [...s.lanes, { kind: 'entity', entity: e.uid }],
      },
    ],
    {},
    `Added ${e.display_name} to the saved timeline “${s.title}”`,
  );
  return done(svc, slug, r.revision, row.uid, `Added to “${s.title}”.`);
}

/** Deletes a saved timeline: one revision by the owner (Revert puts it back). */
export function deleteTimeline(
  svc: WikiService,
  slug: string,
  input: z.infer<typeof deleteTimelineSchema>,
  o: { summary?: string } = {},
): TimelineResult {
  const row = rowIn(svc, slug, input.timeline);
  const r = applyOwner(
    svc,
    slug,
    [{ op: 'delete_timeline', timeline: row.uid, version: input.version }],
    {},
    o.summary ?? `Deleted the saved timeline “${row.title}”`,
  );
  return done(svc, slug, r.revision, row.uid, `Deleted “${row.title}”. Revert on Wiki review puts it back.`);
}
