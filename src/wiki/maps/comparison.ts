/** P-10 (ADRs 0140, 0142, 0143). The map supplies place identities only. Neither the
 * drawing nor a place's physical container can say which polity holds it. */
import { describer, judge, judgeEventDate, type Judgement } from '../asof.js';
import { POS_MAX, POS_MIN, type DateSpec, type Range } from '../dates.js';
import { participantsBySide, resolve, type ReaderDate } from '../reader.js';
import { readerHref } from '../render.js';
import { eventSequence } from '../sequence.js';
import type { WikiService } from '../service.js';
import { WikiError, type EntityRow, type FactRow } from '../store.js';
import { mapEntity } from './read.js';

const fields = ['controlled_by', 'sovereign', 'claimed_by'] as const;
type Field = (typeof fields)[number];
interface Holder extends Judgement {
  uid: string;
  name: string;
  href: string;
  deduction: boolean;
}

function difference(field: Field, before: Holder[], after: Holder[]) {
  const all = [...before, ...after];
  const ids = (values: Holder[]) => new Set(values.map((v) => v.uid));
  const a = ids(before);
  const b = ids(after);
  if (all.some((v) => v.truth === 'contested')) return 'contested';
  if (all.some((v) => v.truth === 'unresolved')) return 'unresolved';
  if (all.some((v) => v.truth === 'possibly')) return 'uncertain';
  if (!a.size || !b.size) return 'missing coverage';
  // Claims may coexist. Two controllers in a coarse year need not be rivals.
  if (field !== 'claimed_by' && (a.size > 1 || b.size > 1)) return 'uncertain';
  return a.size === b.size && [...a].every((id) => b.has(id)) ? 'unchanged' : 'changed';
}

function subject(svc: WikiService, slug: string, ref: string, type: 'place' | 'polity') {
  const e = svc.store.follow(svc.store.entity(resolve(svc, slug, ref).uid));
  if (e.type_key !== type) throw new WikiError('INVALID', `Choose a ${type} to compare.`);
  return e;
}

export function mapComparison(
  svc: WikiService,
  slug: string,
  ref: string,
  polityRef: string,
  start: ReaderDate,
  end: ReaderDate,
) {
  const map = mapEntity(svc, slug, ref);
  const polity = subject(svc, slug, polityRef, 'polity');
  const from = svc.asOfRange(slug, start.spec);
  const to = svc.asOfRange(slug, end.spec);
  const say = describer(svc.store, map.wiki_id);
  const ctx = svc.undatedContext(map.wiki_id);
  const linked = svc.db
    .prepare<[number, number], { id: number }>(
      `SELECT entity_id id FROM map_features WHERE map_id = ? AND deleted = 0 AND hidden = 0 AND entity_id IS NOT NULL
     UNION SELECT place_id FROM maps WHERE entity_id = ? AND place_id IS NOT NULL`,
    )
    .all(map.id, map.id);
  const places = new Map<number, EntityRow>();
  for (const { id } of linked) {
    const p = svc.store.follow(svc.store.entity(id));
    if (!p.deleted && p.type_key === 'place') places.set(p.id, p);
  }
  const facts = svc.db.prepare<[number], FactRow>(
    `SELECT * FROM facts WHERE subject_id = ? AND deleted = 0 AND value_entity IS NOT NULL
       AND property IN ('controlled_by','sovereign','claimed_by') ORDER BY id`,
  );
  const rows = [];
  let missing = 0;
  for (const p of places.values()) {
    const values = facts.all(p.id);
    const holders = (field: Field, at: Range) => {
      const out: Holder[] = [];
      for (const f of values) {
        if (f.property !== field) continue;
        const j = judge(svc.store, f, at, say, ctx);
        if (j.truth === 'false') continue;
        const e = svc.store.follow(svc.store.entity(f.value_entity!));
        if (!e.deleted)
          out.push({
            uid: e.uid,
            name: e.display_name,
            href: readerHref(e.slug),
            ...j,
            deduction: f.status === 'deduction',
          });
      }
      return out;
    };
    const changes = fields.map((field) => {
      const before = holders(field, from);
      const after = holders(field, to);
      return { field, before, after, result: difference(field, before, after) };
    });
    const all = changes.flatMap((c) => [...c.before, ...c.after]);
    if (!all.length) missing++;
    if (all.some((h) => h.uid === polity.uid))
      rows.push({ uid: p.uid, name: p.display_name, href: readerHref(p.slug), changes });
  }
  rows.sort((a, b) => a.name.localeCompare(b.name, 'en-GB'));
  return { rows, missing, total: places.size };
}

/** Read only the selected place's events, or the polity's unlocated events.
 * Match the timeline's plottable dates, including spans that cross an end. */
export function comparisonEvents(
  svc: WikiService,
  slug: string,
  ref: string,
  unlocated: boolean,
  start: ReaderDate,
  end: ReaderDate,
) {
  const target = subject(svc, slug, ref, unlocated ? 'polity' : 'place');
  const wiki = target.wiki_id;
  const a = svc.asOfRange(slug, start.spec);
  const b = svc.asOfRange(slug, end.spec);
  const window = { lo: Math.min(a.lo, b.lo), hi: Math.max(a.hi, b.hi) };
  const cal = svc.calendar(slug);
  const say = describer(svc.store, wiki);
  const dates = svc.db
    .prepare<[number, string, number, number, number, number, number], FactRow>(
      `SELECT d.* FROM facts d JOIN entities e ON e.id = d.subject_id
     WHERE e.id IN (SELECT subject_id FROM facts WHERE value_entity = ? AND property = ? AND deleted = 0)
       AND e.wiki_id = ? AND e.type_key = 'event' AND e.deleted = 0
       AND d.property = 'date' AND d.deleted = 0 AND d.date_problem IS NULL
       AND d.value_lo > ? AND d.value_hi < ? AND d.value_lo < ? AND d.value_hi > ?`,
    )
    .all(target.id, unlocated ? 'participant' : 'place', wiki, POS_MIN, POS_MAX, window.hi, window.lo);
  if (!dates.length) return [];
  const locations = svc.db.prepare<[number], FactRow>(
    "SELECT * FROM facts WHERE subject_id = ? AND property = 'place' AND deleted = 0 AND value_entity IS NOT NULL",
  );
  const sequence = eventSequence(svc.store, wiki);
  const events = [];
  for (const d of dates) {
    const at = { lo: d.value_lo!, hi: d.value_hi! };
    const spec = JSON.parse(d.value_date!) as DateSpec;
    const when = judgeEventDate(cal, spec, at, window);
    const standing = judge(svc.store, d, at, say);
    if (when === 'false' || standing.truth === 'false') continue;
    // A place fact locates the event itself. Its lack of separate period dates
    // does not make an otherwise explicit location uncertain before the present.
    const places = locations.all(d.subject_id);
    const location = places
      .filter((p) => p.value_entity === target.id)
      .map((p) => judge(svc.store, p, at, say))
      .find((j) => j.truth !== 'false');
    if (unlocated ? places.length > 0 : !location) continue;
    const sides = participantsBySide(svc, wiki, d.subject_id, at);
    if (!sides.length || (unlocated && !sides.some((g) => g.participants.some((p) => p.uid === target.uid))))
      continue;
    const e = svc.store.entity(d.subject_id);
    const order = sequence.info(e.uid);
    events.push({
      fact: d.uid,
      href: readerHref(e.slug),
      name: e.display_name,
      date: say.date(spec),
      truth: standing.truth === 'true' ? when : standing.truth,
      location: location?.truth,
      pos: order.sequencePos ?? at.lo,
      sequence: order.sequence,
      sides: sides.map((g) => ({
        side: g.side?.name,
        participants: g.participants.map((p) => ({ ...p, life: svc.store.entity(p.uid).ordinal })),
      })),
    });
  }
  return events.sort((x, y) => x.pos - y.pos || x.sequence - y.sequence);
}
