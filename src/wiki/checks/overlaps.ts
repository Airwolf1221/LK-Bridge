/**
 * W4d.1 (ADR 0128, item 5): two facts of a one-at-a-time property (a sovereign, a culture, a home port…) for the same
 * subject whose times overlap. A period includes its end day, so a reign that ends on Isar 1st and the next that
 * begins on Isar 1st share that day. This is a warning in the preview and the apply result, never a refusal: an
 * overlap can be right (a day of two claimants), and the author decides.
 */
import { SINGLE_VALUED } from '../revisions.js';
import { POS_MAX, POS_MIN } from '../dates.js';
import type { FactRow, WikiStore } from '../store.js';

export interface Overlap {
  readonly subject: string;
  readonly property: string;
  /** The two facts, the one this revision wrote first. */
  readonly facts: readonly [string, string];
  /** The days both may hold, in the calendar's words. */
  readonly days: string;
  readonly text: string;
}

const valueKey = (f: FactRow): string =>
  `${f.value_kind}|${f.value_text ?? ''}|${f.value_entity ?? ''}|${f.value_number ?? ''}|${f.value_date ?? ''}`;

function valueWords(store: WikiStore, f: FactRow): string {
  switch (f.value_kind) {
    case 'entity':
      return f.value_entity === null ? '(nothing)' : store.entity(f.value_entity).display_name;
    case 'number':
      return String(f.value_number);
    case 'date':
      return f.value_date ?? '(no date)';
    default:
      return f.value_text ?? '';
  }
}

/** The overlaps the facts with these keys now have with other live facts of the same subject and property. */
export function overlapsOf(store: WikiStore, wikiId: number, factIds: Iterable<number>): Overlap[] {
  const db = store.db;
  const cal = (() => {
    try {
      return store.calendar(wikiId);
    } catch {
      return null;
    }
  })();
  const seen = new Set<string>();
  const out: Overlap[] = [];
  const one = db.prepare<[number], FactRow>('SELECT * FROM facts WHERE id = ? AND deleted = 0');
  const others = db.prepare<[number, string, number, number, number], FactRow>(
    `SELECT * FROM facts WHERE subject_id = ? AND property = ? AND deleted = 0 AND id <> ?
       AND start_lo < ? AND end_hi > ? ORDER BY id`,
  );
  for (const id of factIds) {
    const f = one.get(id);
    if (!f || f.date_problem !== null) continue;
    const subject = store.entity(f.subject_id);
    const def = store.typeDef(wikiId, subject.type_key);
    const field = def?.fields.find((x) => x.key === f.property);
    if (!(field?.single ?? SINGLE_VALUED.has(f.property))) continue;
    // W4d.3 (ADR 0130): deaths are moments, several of them episodes with an end: never two values held at once.
    if (f.property === 'died' || f.property === 'born') continue;
    for (const g of others.all(f.subject_id, f.property, f.id, f.end_hi, f.start_lo)) {
      if (g.date_problem !== null || (g.role ?? '') !== (f.role ?? '')) continue;
      // A contest already says these two disagree; the same value twice is a repeat, not two at once.
      if (f.contest_id !== null && f.contest_id === g.contest_id) continue;
      if (valueKey(f) === valueKey(g)) continue;
      // Fewer, surer warnings: only when both certainly hold on some day (the as-of rule's "true" for both), not when
      // a year-only end merely may reach into the other's first day.
      const day = cal?.minutesPerDay ?? 1440;
      if (Math.max(f.start_hi, g.start_hi) > Math.min(f.end_lo, g.end_lo) + day) continue;
      const pair = [Math.min(f.id, g.id), Math.max(f.id, g.id)].join(':');
      if (seen.has(pair)) continue;
      seen.add(pair);
      const lo = Math.max(f.start_lo, g.start_lo);
      const hi = Math.min(f.end_hi, g.end_hi);
      const days =
        lo === POS_MIN && hi === POS_MAX
          ? 'at all times (neither has dates)'
          : !cal
            ? 'over some days'
            : lo === POS_MIN
              ? `until ${cal.format(hi - 1, 3)}`
              : hi === POS_MAX
                ? `from ${cal.format(lo, 3)}`
                : hi - lo <= cal.minutesPerDay
                  ? `on ${cal.format(lo, 3)}`
                  : `from ${cal.format(lo, 3)} to ${cal.format(hi - 1, 3)}`;
      const prop = f.property.replace(/_/g, ' ');
      out.push({
        subject: subject.uid,
        property: f.property,
        facts: [f.uid, g.uid],
        days,
        text:
          `${subject.display_name}’s ${prop} is one at a time, but fact ${f.uid} (${valueWords(store, f)}) and fact ` +
          `${g.uid} (${valueWords(store, g)}) both hold ${days}. A period includes its end day: if one ends as the ` +
          `other begins, end the first the day before. This is a warning: apply it as it is if both are right.`,
      });
    }
  }
  return out;
}
