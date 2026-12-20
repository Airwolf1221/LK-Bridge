import { isPlaceholderName } from '../placeholder-names.js';
import { describer, judge } from '../asof.js';
import { POS_MIN, POS_MAX, rangeOf, type DateSpec } from '../dates.js';
import type { FactRow, WikiStore } from '../store.js';
import type { Found } from './findings.js';
import type { Changed } from './live.js';
import { NOT_ONE_AT_A_TIME_ROLES } from './overlaps.js';

const words = (name: string) =>
  name
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .split(/[\s\p{Pd}]+/u);
function contains(name: string, part: string) {
  const full = words(name),
    wanted = words(part).join('');
  // Match whole components, even when a hyphen has been removed entirely.
  return full.some((_, i) => {
    let phrase = '';
    for (const token of full.slice(i)) {
      phrase += token;
      if (phrase === wanted) return true;
      if (!wanted.startsWith(phrase)) break;
    }
    return false;
  });
}

/** Check whole records, including the one a moved fact left. The sweep passes no change list. */
export function checkNameParts(store: WikiStore, wiki: number, changed?: readonly Changed[]) {
  const subjects = new Set<number>();
  const items = new Set<string>();
  const found: Found[] = [];
  if (changed) {
    for (const c of changed) {
      if (
        c.kind === 'entity' &&
        (c.before?.deleted !== c.after.deleted || c.before?.person !== c.after.person)
      ) {
        subjects.add(c.id);
        for (const state of [c.before, c.after])
          if (typeof state?.person === 'string') subjects.add(store.entity(state.person).id);
      }
      if (c.kind !== 'fact') continue;
      for (const s of [c.before, c.after])
        if (s && ['name', 'given_name', 'surname'].includes(String(s.property))) {
          subjects.add(store.entity(String(s.subject)).id);
          items.add('fact:' + c.id);
        }
    }
  } else
    for (const r of store.db
      .prepare<[number], { subject_id: number }>(
        "SELECT DISTINCT subject_id FROM facts WHERE wiki_id=? AND property='surname' AND deleted=0",
      )
      .all(wiki))
      subjects.add(r.subject_id);
  if (
    !subjects.size ||
    !store.db.prepare("SELECT 1 FROM sqlite_master WHERE name='findings' AND sql LIKE '%''name''%'").get()
  )
    return;
  const rows = store.db.prepare<[number], FactRow>(
    "SELECT * FROM facts WHERE subject_id=? AND property IN ('name','given_name','surname') AND deleted=0 ORDER BY id",
  );
  // A label across lives is not the name used in any one life. Never pool subjects.
  const hasLife = store.db.prepare('SELECT 1 FROM entities WHERE person_id=? AND deleted=0 LIMIT 1');
  const say = describer(store, wiki);
  const cal = store.calendar(wiki);
  const present = store.wikiById(wiki).present;
  const now = present ? rangeOf(cal, JSON.parse(present) as DateSpec, () => null).lo : null;
  for (const id of subjects) {
    const facts = rows.all(id).filter((f) => f.value_text && !NOT_ONE_AT_A_TIME_ROLES.has(f.role ?? ''));
    const names = facts.filter((f) => f.property === 'name');
    for (const n of names) items.add('fact:' + n.id);
    if (store.entity(id).deleted || hasLife.get(id) || !facts.some((f) => f.property === 'surname')) continue;
    // Truth can change only at a boundary. Sample those days, never every
    // day of a life. An undated part alone cannot establish a historical name.
    const days = new Set<number>();
    const sample = (t: number) => days.add(Math.floor(t / cal.perDay) * cal.perDay);
    if (now !== null) sample(now);
    for (const f of facts) {
      if (f.start_hi > POS_MIN && f.start_hi < POS_MAX) sample(f.start_hi - 1);
      if (f.end_lo > POS_MIN && f.end_lo < POS_MAX) sample(f.end_lo + cal.perDay);
    }
    for (const lo of days) {
      const q = { lo, hi: lo + cal.perDay };
      const held = facts.filter(
        (f) => (f.start_date || (now !== null && q.hi > now)) && judge(store, f, q, say).truth === 'true',
      );
      const part = (field: string) => {
        const all = held.filter((f) => f.property === field);
        return all.length === 1 ? all[0]!.value_text : null;
      };
      const given = part('given_name'),
        surname = part('surname');
      if (
        !given ||
        !surname ||
        isPlaceholderName(given) ||
        isPlaceholderName(surname) ||
        [given, surname].some((value) =>
          /^\s*(?:not applicable|none(?: established)?)(?=\s*[-–—(]|\s*$)|\bmononym\b/iu.test(value),
        )
      )
        continue;
      for (const n of held) {
        if (
          n.property !== 'name' ||
          (n.name_kind && n.name_kind !== 'personal') ||
          (n.start_lo === POS_MIN && (n.end_lo === POS_MIN || n.end_lo === POS_MAX))
        )
          continue;
        const name = n.value_text!;
        if (contains(name, given) && contains(name, surname)) continue;
        found.push({
          kind: 'name',
          key: 'name:' + n.uid,
          entity: id,
          item: { kind: 'fact', id: n.id },
          text: `“${name}” does not contain both the given name “${given}” and the surname “${surname}” held on the same day.`,
          details: { fact: n.uid, given, surname },
        });
      }
    }
  }
  return { items, found: [...new Map(found.map((f) => [f.key, f])).values()] };
}
