/**
 * FB-144 (the owner's brief, issue #270): the once-only start-up pass `event-titles-undated`. An event's title is a
 * catalogue title, given by whoever recorded it, not a name anyone bore in the world; until now `wiki_rename` demanded a
 * date, so events carry dated `name` facts, and moving an event's date left its title starting on the old day.
 *
 * For each event:
 * - the title it shows today keeps its fact (its uid, note and sources) and loses its start and end;
 * - each of its other lived `name` facts becomes an alias in place (its uid, note and sources kept), undated, once
 *   each: one whose words are the title's or an alias's already goes instead;
 * - a retrospective name, and a name fact already marked alias, is kept as it is.
 *
 * Left alone, and counted: an event with no lived name (none at all, or only retrospective ones), one whose title is
 * already its only name and undated, and one with former names whose type has no alias field (they would be lost).
 *
 * One revision signed `bridge (event-titles-undated)`, on Review with Revert; signed by the bridge, so it makes no page
 * due for enrichment. The reading runs in steps that give the event loop a turn ({@link runSliced}); the writing is one
 * revision. An event whose names changed between the reading and the writing is assessed again as it is now. `wiki_as_of`
 * before an event's first name date now shows the present title: intended.
 */
import { performance } from 'node:perf_hooks';
import { RETROSPECTIVE } from './checks/live.js';
import { runSliced, type Steps } from '../observability/slices.js';
import type { FactRow } from './store.js';
import type { WikiService } from './service.js';

export const EVENT_TITLES_UNDATED = 'event-titles-undated';
export const EVENT_TITLES_AUTHOR = `bridge (${EVENT_TITLES_UNDATED})`;

/** How many events the reading takes between chances to give the loop a turn. */
const STEP_EVENTS = 50;

/** Why an event was left as it is. */
export type EventTitleLeft = 'noName' | 'alreadyUndated' | 'noAliasField';

/** What the pass does to one event. */
export type EventTitleAssessment =
  | { readonly left: EventTitleLeft }
  | {
      readonly left: null;
      readonly title: string;
      /** The title had a start or an end. */
      readonly undated: boolean;
      /** Former titles made aliases (each once). */
      readonly aliased: number;
      /** Name facts whose words were the title's or an alias's already: retracted. */
      readonly repeated: number;
    };

export interface EventTitlesCounts {
  readonly examined: number;
  readonly titlesUndated: number;
  readonly formerTitlesAliased: number;
  readonly repeatsRetracted: number;
  readonly left: Record<EventTitleLeft, number>;
  /** Events whose names changed between the reading and the writing (assessed again as they are now). */
  readonly changedSince: number;
  readonly revisions: readonly string[];
  readonly readMs: number;
  readonly writeMs: number;
}

/** What one event needs (nothing written): as `retitleEvent` in revisions.ts will do it. */
export function assessEventTitle(svc: WikiService, wikiId: number, eventId: number): EventTitleAssessment {
  const { db, store } = svc;
  const lived = db
    .prepare<[number], FactRow>(
      `SELECT * FROM facts WHERE subject_id = ? AND property = 'name' AND deleted = 0
          AND ifnull(role, '') NOT IN ('alias', '${RETROSPECTIVE}') ORDER BY id`,
    )
    .all(eventId);
  if (!lived.length) return { left: 'noName' };
  const current = store.currentNameFact(eventId);
  const keep = lived.find((f) => f.id === current?.id) ?? lived[0]!;
  const undated = keep.start_date !== null || keep.end_date !== null;
  if (lived.length === 1 && !undated) return { left: 'alreadyUndated' };
  const title = keep.value_text ?? '';
  if (lived.length > 1 && !store.typeDef(wikiId, 'event')?.fields.some((f) => f.key === 'alias'))
    return { left: 'noAliasField' };
  const aliases = new Set(
    db
      .prepare<[number], { t: string }>(
        "SELECT value_text AS t FROM facts WHERE subject_id = ? AND property = 'alias' AND deleted = 0",
      )
      .all(eventId)
      .map((r) => r.t),
  );
  aliases.add(title);
  let aliased = 0;
  let repeated = 0;
  for (const f of lived) {
    if (f.id === keep.id) continue;
    const words = f.value_text ?? '';
    if (!words || aliases.has(words)) repeated++;
    else {
      aliases.add(words);
      aliased++;
    }
  }
  return { left: null, title, undated, aliased, repeated };
}

/** The name facts of an event as they stand (to tell whether they changed since the reading). */
const namesNow = (svc: WikiService, eventId: number): string =>
  JSON.stringify(
    svc.db
      .prepare<[number], { id: number; v: number }>(
        "SELECT id, version AS v FROM facts WHERE subject_id = ? AND property IN ('name', 'alias') ORDER BY id",
      )
      .all(eventId),
  );

interface Planned {
  readonly id: number;
  readonly uid: string;
  readonly before: string;
}

interface Plan {
  examined: number;
  readonly left: Record<EventTitleLeft, number>;
  readonly events: Planned[];
}

const noneLeft = (): Record<EventTitleLeft, number> => ({ noName: 0, alreadyUndated: 0, noAliasField: 0 });

/** The plan for one wiki, read in steps. */
export function* planEventTitles(svc: WikiService, wikiId: number): Steps<Plan> {
  const events = svc.db
    .prepare<[number], { id: number; uid: string }>(
      "SELECT id, uid FROM entities WHERE wiki_id = ? AND type_key = 'event' AND deleted = 0 ORDER BY id",
    )
    .all(wikiId);
  const plan: Plan = { examined: 0, left: noneLeft(), events: [] };
  for (let i = 0; i < events.length; i++) {
    if (i && i % STEP_EVENTS === 0) yield;
    const e = events[i]!;
    plan.examined++;
    const a = assessEventTitle(svc, wikiId, e.id);
    if (a.left) plan.left[a.left]++;
    else plan.events.push({ id: e.id, uid: e.uid, before: namesNow(svc, e.id) });
  }
  return plan;
}

/** Whether the pass has run on this wiki file. */
export function eventTitlesDone(svc: WikiService): boolean {
  return !!svc.db.prepare('SELECT 1 FROM wiki_upgrades WHERE name = ?').get(EVENT_TITLES_UNDATED);
}

/**
 * Runs the pass once (null when it has run already, or the wiki closed while it read): reads every wiki in steps, then
 * writes one revision per wiki with an event to retitle, and records the pass with its counts.
 */
export async function runEventTitlesUndated(
  svc: WikiService,
  alive: () => boolean = () => true,
): Promise<EventTitlesCounts | null> {
  if (!svc.db.open || eventTitlesDone(svc)) return null;
  const t0 = performance.now();
  const wikis = svc.db
    .prepare<[], { id: number; slug: string }>('SELECT id, slug FROM wikis ORDER BY id')
    .all();
  const plans: { id: number; slug: string; plan: Plan }[] = [];
  for (const w of wikis) {
    plans.push({ id: w.id, slug: w.slug, plan: await runSliced(planEventTitles(svc, w.id)) });
    if (!alive() || !svc.db.open) return null;
  }
  const readMs = Math.round(performance.now() - t0);
  const t1 = performance.now();
  return svc.db.transaction(() => {
    if (eventTitlesDone(svc)) return null;
    const left = noneLeft();
    let examined = 0;
    let titlesUndated = 0;
    let formerTitlesAliased = 0;
    let repeatsRetracted = 0;
    let changedSince = 0;
    const revisions: string[] = [];
    for (const { id, slug, plan } of plans) {
      examined += plan.examined;
      for (const k of Object.keys(left) as EventTitleLeft[]) left[k] += plan.left[k];
      const ops: { op: 'rename_entity'; entity: string; name: string }[] = [];
      for (const p of plan.events) {
        const e = svc.store.entity(p.id);
        if (e.deleted || e.type_key !== 'event' || namesNow(svc, p.id) !== p.before) changedSince++;
        if (e.deleted || e.type_key !== 'event') continue;
        const a = assessEventTitle(svc, id, p.id);
        if (a.left) {
          left[a.left]++;
          continue;
        }
        if (a.undated) titlesUndated++;
        formerTitlesAliased += a.aliased;
        repeatsRetracted += a.repeated;
        ops.push({ op: 'rename_entity', entity: p.uid, name: a.title });
      }
      if (!ops.length) continue;
      const r = svc.edit(
        slug,
        {
          author: EVENT_TITLES_AUTHOR,
          summary: `Event titles undated (FB-144; issue #270): an event’s title is a catalogue title, not a name it bore in the world. ${ops.length} event${ops.length === 1 ? '' : 's'} retitled in place, former titles kept as aliases`,
        },
        ops,
      );
      revisions.push(r.revision);
    }
    const out: EventTitlesCounts = {
      examined,
      titlesUndated,
      formerTitlesAliased,
      repeatsRetracted,
      left,
      changedSince,
      revisions,
      readMs,
      writeMs: Math.round(performance.now() - t1),
    };
    svc.db
      .prepare('INSERT INTO wiki_upgrades (name, applied_at, report) VALUES (?, ?, ?)')
      .run(EVENT_TITLES_UNDATED, svc.store.now(), JSON.stringify(out));
    return out;
  })();
}

/** The pass's one log line: events examined, titles undated, former titles made aliases, and those left alone. */
export function eventTitlesLogLine(c: EventTitlesCounts): string {
  const l = c.left;
  return `wiki upgrade ${EVENT_TITLES_UNDATED}: ${c.examined} event(s) examined, ${c.titlesUndated} title(s) undated, ${c.formerTitlesAliased} former title(s) made aliases, ${c.repeatsRetracted} repeated name(s) retracted; left alone: ${l.noName} with no lived name, ${l.alreadyUndated} already undated, ${l.noAliasField} with former names but no alias field; ${c.revisions.length} revision(s)${c.changedSince ? `, ${c.changedSince} changed meanwhile and assessed again` : ''}`;
}
