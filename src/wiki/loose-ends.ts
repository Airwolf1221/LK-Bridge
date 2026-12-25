/**
 * FB-146, part 1 (issue #271; the owner's decision of 22 December 2026): loose ends, what still says the old thing after
 * a correction. When a date, a name or a one-at-a-time value is corrected, the wiki lists what still says the old thing
 * (list A, by comparison alone) and what depends on it and needs reading (list B, no claim that it is wrong). It lists and
 * never changes. No language model is involved.
 *
 * - A **correction** replaces something that was wrong: a fact's value or dates changed in place, or a fact retracted,
 *   where no live fact of the same subject and field still holds the old value. A **succession** (one fact ended and
 *   another of the same field began in the same revision) leaves nothing stale and lists nothing. A date made more precise
 *   is not a correction; a date first set where the field had none is a correction of "unknown", for list B only.
 * - Reach is through the indexes alone (`refs`, `facts`, `point_items`, `question_items`), built on {@link impactOf}, never
 *   a scan; at most {@link PASSAGES_READ} passages are read for one revision, and `more.reachedLimit` says when that was
 *   reached.
 * - Only list A is kept, as findings of kind `loose_end` (one per passage or fact, at most {@link KEPT_PER_REVISION} for a
 *   revision). One closes by itself when its words no longer say the old thing, or when the correction is reverted; an
 *   agent may resolve one with a reason, and it is not raised again for the same words. List B is never kept.
 */
import { createHash } from 'node:crypto';
import { DateParser } from '../calendar/parse.js';
import { changedBy, type Changed } from './checks/live.js';
import { Findings, type Found, type FindingRow } from './checks/findings.js';
import { normName } from './checks/names.js';
import { runsOf, type BlockContent, type Inline } from './content.js';
import { describeDate, rangeOf, type DateSpec, type Range, type WikiCalendar } from './dates.js';
import { impactOf } from './impact.js';
import { OPEN_QUESTION } from './question-state.js';
import { SINGLE_VALUED } from './revisions.js';
import type { FactState, FactValue, WikiStore } from './store.js';
import { cleanTextDate } from './written-dates.js';

/** At most this many passages are read for one revision's corrections. */
export const PASSAGES_READ = 1_000;
/** At most this many of each list in a revision's answer (the preview, apply and the write tools). */
export const LOOSE_ENDS_SHOWN = 20;
/** At most this many loose ends are kept as findings for one revision. */
export const KEPT_PER_REVISION = 50;
/** The reasons a kept loose end closes with by itself. */
export const LOOSE_END_WORDS_CHANGED = 'its words no longer say the old value';
export const LOOSE_END_REVERTED = 'the correction was reverted';

/** The dated fields whose value is a date. */
const VALUE_DATES = new Set(['date', 'born', 'died']);
/** The one-at-a-time fields whose start, end or entity value is corrected (read when first needed: revisions.ts imports this). */
let oneAtATime: ReadonlySet<string> | null = null;
const isOneAtATime = (p: string) =>
  (oneAtATime ??= new Set([...[...SINGLE_VALUED].filter((x) => !VALUE_DATES.has(x)), 'office'])).has(p);

type OldValue =
  | {
      readonly kind: 'date';
      readonly spec: DateSpec;
      /** The date as the owner writes it (“Jehet 20th, 4A 435”). */
      readonly words: string;
      /** Every moment it could denote (null: a date that cannot be written at a precision, such as “after X”). */
      readonly range: Range | null;
      /** The written dates that say it, each with its range: one, or a span's two ends. */
      readonly targets: readonly { readonly range: Range; readonly words: string; readonly year: string }[];
    }
  | { readonly kind: 'name'; readonly text: string; readonly norm: string }
  | { readonly kind: 'entity'; readonly entity: number; readonly name: string };

/** A correction a revision made (or, for list B only, a date first set). */
export interface Correction {
  readonly fact: number;
  readonly factUid: string;
  readonly subject: number;
  readonly property: string;
  readonly field: 'value' | 'start' | 'end';
  readonly old: OldValue | null;
  /** A date first set where the field had none: list B only (points saying it is not known). */
  readonly firstSet: boolean;
}

/** One loose end: what it is, whose page it is on, the exact words, and the reason in a few words. */
export interface LooseEnd {
  readonly item: { readonly kind: 'block' | 'fact' | 'point' | 'question'; readonly uid: string };
  /** Whose page it is on (null for a block of a wiki-level document). */
  readonly page: { readonly uid: string; readonly name: string } | null;
  /** A block's document. */
  readonly document?: string;
  readonly words: string;
  /** The old value as these words write it (list A). */
  readonly old?: string;
  readonly reason: string;
  /** The corrected fact. */
  readonly correction: string;
  /** List A, once kept: the finding (fi_…). */
  readonly finding?: string;
}

export interface LooseEnds {
  readonly saysOld: readonly LooseEnd[];
  readonly dependsOn: readonly LooseEnd[];
  /** How many of each were left out of the lists, and whether the passages read reached {@link PASSAGES_READ}. */
  readonly more: { readonly saysOld: number; readonly dependsOn: number; readonly reachedLimit: boolean };
}

const json = <T>(s: Record<string, unknown> | null) => s as unknown as T | null;
const hash = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 16);
const sameRange = (a: Range | null, b: Range | null) => !!a && !!b && a.lo === b.lo && a.hi === b.hi;
const within = (inner: Range, outer: Range) => inner.lo >= outer.lo && inner.hi <= outer.hi;
const POINT_KINDS = new Set(['exact', 'month', 'year', 'bounded']);

/** The year written in a date's words (`435` of “Jehet 20th, 4A 435”), the cheap first test of a passage. */
const yearToken = (words: string) => /\d[\d,]*(?=\D*$)/u.exec(words)?.[0].replace(/,/g, '') ?? '';

export class LooseEndFinder {
  private readonly db;
  private readonly cal: WikiCalendar;
  private readonly parser: DateParser;
  private readonly wikiId: number;
  private passages = 0;
  private reachedLimit = false;
  private readonly read = new Map<number, Read>();

  constructor(
    private readonly store: WikiStore,
    wikiId: number,
  ) {
    this.db = store.db;
    this.wikiId = wikiId;
    this.cal = store.calendar(wikiId);
    this.parser = new DateParser(this.cal.calendar.engine);
  }

  // ------------------------------------------------------------------------------------------ corrections

  /** The corrections among a revision's changes (first before, last after of each fact). */
  corrections(changed: readonly Changed[]): Correction[] {
    const facts = changed.filter((c) => c.kind === 'fact');
    const out: Correction[] = [];
    // A succession: the revision began a fact of the same subject and field (one ended, another began).
    const began = new Set<string>();
    for (const c of facts) {
      const a = json<FactState>(c.after)!;
      if (c.before === null && !a.deleted) began.add(`${a.subject}|${a.property}`);
    }
    for (const c of facts) {
      const b = json<FactState>(c.before);
      const a = json<FactState>(c.after)!;
      const f = this.store.fact(c.id);
      const subject = this.store.entity(a.subject).id;
      const base = { fact: c.id, factUid: f.uid, subject, property: a.property };
      if (b === null) {
        // A date first set where the field had none: "unknown" corrected, list B only.
        if (a.deleted || !VALUE_DATES.has(a.property) || a.value.kind !== 'date') continue;
        if (this.othersLive(c.id, subject, a.property, changed)) continue;
        out.push({ ...base, field: 'value', old: null, firstSet: true });
        continue;
      }
      if (b.deleted) continue;
      if (a.deleted) {
        // A retraction corrects the old value unless another live fact still holds it.
        const old = this.oldValue(b.property, b.value);
        if (old && !this.stillHeld(c.id, this.store.entity(b.subject).id, b.property, old))
          out.push({
            ...base,
            subject: this.store.entity(b.subject).id,
            property: b.property,
            field: 'value',
            old,
            firstSet: false,
          });
        continue;
      }
      if (b.subject !== a.subject || b.property !== a.property) continue;
      // The value, changed in place.
      if (JSON.stringify(b.value) !== JSON.stringify(a.value)) {
        const old = this.oldValue(a.property, b.value);
        if (
          old &&
          !this.refined(old, a.value.kind === 'date' ? a.value.date : null) &&
          !this.stillHeld(c.id, subject, a.property, old)
        )
          out.push({ ...base, field: 'value', old, firstSet: false });
      }
      // The start or end of a one-at-a-time field.
      if (!isOneAtATime(a.property)) continue;
      for (const field of ['start', 'end'] as const) {
        const was = b[field];
        const now = a[field];
        if (JSON.stringify(was) === JSON.stringify(now)) continue;
        // One fact ended and another began: a succession.
        if (field === 'end' && began.has(`${a.subject}|${a.property}`)) continue;
        if (!was || was.kind === 'unknown') {
          if (now && now.kind !== 'unknown') out.push({ ...base, field, old: null, firstSet: true });
          continue;
        }
        const old = this.dateOld(was);
        if (old && !this.refined(old, now)) out.push({ ...base, field, old, firstSet: false });
      }
    }
    return out;
  }

  /** Whether another live fact of the subject and field, not begun by this revision, holds a value. */
  private othersLive(id: number, subject: number, property: string, changed: readonly Changed[]): boolean {
    const begun = new Set(changed.filter((c) => c.kind === 'fact' && c.before === null).map((c) => c.id));
    return this.db
      .prepare<[number, string, number], { id: number }>(
        'SELECT id FROM facts WHERE subject_id = ? AND property = ? AND deleted = 0 AND id <> ?',
      )
      .all(subject, property, id)
      .some((r) => !begun.has(r.id));
  }

  /** Whether a live fact of the same subject and field still holds the old value (then nothing was corrected). */
  private stillHeld(id: number, subject: number, property: string, old: OldValue): boolean {
    const rows = this.db
      .prepare<
        [number, string, number],
        {
          value_text: string | null;
          value_entity: number | null;
          value_lo: number | null;
          value_hi: number | null;
        }
      >(
        'SELECT value_text, value_entity, value_lo, value_hi FROM facts WHERE subject_id = ? AND property = ? AND deleted = 0 AND id <> ?',
      )
      .all(subject, property, id);
    // A name is still held as an alias too.
    if (old.kind === 'name')
      rows.push(
        ...this.db
          .prepare<
            [number],
            {
              value_text: string | null;
              value_entity: number | null;
              value_lo: number | null;
              value_hi: number | null;
            }
          >(
            "SELECT value_text, value_entity, value_lo, value_hi FROM facts WHERE subject_id = ? AND property = 'alias' AND deleted = 0",
          )
          .all(subject),
      );
    return rows.some((r) =>
      old.kind === 'name'
        ? r.value_text !== null && normName(r.value_text) === old.norm
        : old.kind === 'entity'
          ? r.value_entity === old.entity
          : old.range !== null && r.value_lo === old.range.lo && r.value_hi === old.range.hi,
    );
  }

  /** A date made more precise (its new moments all within the old) is not a correction. */
  private refined(old: OldValue, now: DateSpec | null): boolean {
    if (old.kind !== 'date' || !old.range || !now) return false;
    const r = this.range(now);
    return !!r && within(r, old.range) && !sameRange(r, old.range);
  }

  private range(d: DateSpec): Range | null {
    try {
      const r = rangeOf(this.cal, d, (uid) => {
        try {
          return this.store.eventRange(this.store.entity(uid).id);
        } catch {
          return null;
        }
      });
      return Number.isFinite(r.lo) &&
        Math.abs(r.lo) < Number.MAX_SAFE_INTEGER &&
        Math.abs(r.hi) < Number.MAX_SAFE_INTEGER
        ? r
        : null;
    } catch {
      return null;
    }
  }

  private oldValue(property: string, v: FactValue): OldValue | null {
    if (VALUE_DATES.has(property)) return v.kind === 'date' ? this.dateOld(v.date) : null;
    if (property === 'name' && v.kind === 'text') {
      const norm = normName(v.text);
      return norm ? { kind: 'name', text: v.text, norm } : null;
    }
    if (isOneAtATime(property) && v.kind === 'entity') {
      const e = this.store.entity(v.entity);
      return { kind: 'entity', entity: e.id, name: e.display_name };
    }
    return null;
  }

  private dateOld(spec: DateSpec): OldValue | null {
    const name = (uid: string) => {
      try {
        return this.store.entity(uid).display_name;
      } catch {
        return uid;
      }
    };
    const words = describeDate(this.cal, spec, name);
    const targets: { range: Range; words: string; year: string }[] = [];
    const add = (d: DateSpec) => {
      const r = this.range(d);
      const w = describeDate(this.cal, d, name);
      if (r) targets.push({ range: r, words: w, year: yearToken(w) });
    };
    if (POINT_KINDS.has(spec.kind)) add(spec);
    else if (spec.kind === 'span') {
      add(spec.from);
      add(spec.to);
    }
    return { kind: 'date', spec, words, range: this.range(spec), targets };
  }

  // ------------------------------------------------------------------------------------------ the lists

  /** Both lists for a set of corrections; `exclude` are the items the revision itself changed (`kind:id`). */
  find(corrections: readonly Correction[], exclude: ReadonlySet<string> = new Set()): LooseEnds {
    const saysOld = new Map<string, LooseEnd>();
    const dependsOn = new Map<string, LooseEnd>();
    for (const c of corrections) {
      const subject = this.store.entity(c.subject);
      const family = this.family(c.subject);
      const addA = (k: string, e: LooseEnd) => {
        if (!saysOld.has(k)) saysOld.set(k, e);
      };
      const addB = (k: string, e: LooseEnd) => {
        if (!exclude.has(k) && !saysOld.has(k) && !dependsOn.has(k)) dependsOn.set(k, e);
      };
      const old = c.old;
      // ---- list A: still says the old (a date or a name; an entity value is never in it)
      if (old && old.kind !== 'entity') {
        const places = this.places(c, family);
        for (const id of places.blocks) {
          const p = this.passage(id);
          if (!p) continue;
          for (const hit of this.hits(p, old, family, places.own)) {
            const k = `block:${id}`;
            const entry = this.blockEntry(id, p, hit.sentence, c, hit.old, '');
            if (hit.elsewhere)
              addB(k, {
                ...entry,
                reason: `says ${hit.old}, but not of ${subject.display_name} in that sentence`,
              });
            else addA(k, { ...entry, reason: `says ${hit.old}` });
          }
        }
        for (const f of places.facts) {
          for (const w of [f.role, f.note, f.value_text]) {
            if (!w) continue;
            const said = this.says(w, old);
            if (!said) continue;
            addA(`fact:${f.id}`, {
              item: { kind: 'fact', uid: f.uid },
              page: this.page(f.subject_id),
              words: w,
              old: said,
              reason: `says ${said}`,
              correction: c.factUid,
            });
            break;
          }
        }
        for (const q of places.points) {
          const said = this.says(q.text, old);
          if (said)
            addA(`point:${q.id}`, {
              item: { kind: 'point', uid: q.uid },
              page: this.page(q.entity_id),
              words: q.text,
              old: said,
              reason: `says ${said}`,
              correction: c.factUid,
            });
        }
        for (const q of places.questions) {
          const said = this.says(q.text, old);
          if (said)
            addA(`question:${q.id}`, {
              item: { kind: 'question', uid: q.uid },
              page: { uid: subject.uid, name: subject.display_name },
              words: q.text,
              old: said,
              reason: `says ${said}`,
              correction: c.factUid,
            });
        }
      }
      // ---- list B: depends on it, read these
      // Facts anchored to the event, and deductions citing the fact.
      for (const e of impactOf(this.store, c.factUid, { depth: 1, limit: 500 }).entries) {
        if (e.kind !== 'fact' || (e.rel !== 'anchor' && e.rel !== 'source')) continue;
        const f = this.store.fact(e.uid);
        addB(
          `fact:${f.id}`,
          this.factEntry(f, c, e.rel === 'anchor' ? 'dated by the event' : 'a deduction citing it'),
        );
      }
      const isEventDate = c.property === 'date' && subject.type_key === 'event';
      if (isEventDate && c.field === 'value') {
        // Its places and participants with a role or a note.
        for (const f of this.db
          .prepare<[number], FactLite>(
            `SELECT ${FACT_COLS} FROM facts WHERE subject_id = ? AND property IN ('place', 'participant') AND deleted = 0
               AND (role IS NOT NULL OR note IS NOT NULL) ORDER BY id`,
          )
          .all(c.subject))
          addB(
            `fact:${f.id}`,
            this.factEntry(f, c, `a ${f.property} with ${f.role ? 'a role' : 'a note'} to read`),
          );
        // `after` links that now contradict its date.
        const mine = this.store.eventRange(c.subject);
        if (mine) {
          for (const f of this.db
            .prepare<[number], FactLite>(
              `SELECT ${FACT_COLS} FROM facts WHERE subject_id = ? AND property = 'after' AND deleted = 0 AND value_entity IS NOT NULL`,
            )
            .all(c.subject)) {
            const before = this.store.eventRange(f.value_entity!);
            if (before && before.lo >= mine.hi)
              addB(`fact:${f.id}`, this.factEntry(f, c, 'says it came after an event now later'));
          }
          for (const f of this.db
            .prepare<[number], FactLite>(
              `SELECT ${FACT_COLS} FROM facts WHERE value_entity = ? AND property = 'after' AND deleted = 0`,
            )
            .all(c.subject)) {
            const later = this.store.eventRange(f.subject_id);
            if (later && mine.lo >= later.hi)
              addB(`fact:${f.id}`, this.factEntry(f, c, 'says it came before an event now earlier'));
          }
        }
      }
      // Relationship phases, memberships and offices that began or ended on the old date.
      if (old?.kind === 'date' && old.range) {
        const around = [...family, ...(isEventDate ? this.participants(c.subject) : [])];
        const marks = around.map(() => '?').join(', ');
        for (const f of this.db
          .prepare<
            number[],
            FactLite & { start_lo: number; start_hi: number; end_lo: number; end_hi: number }
          >(ofOrNaming(`${FACT_COLS}, start_lo, start_hi, end_lo, end_hi`, marks))
          .all(...around, ...around)) {
          if (f.id === c.fact) continue;
          const began = f.start_lo === old.range.lo && f.start_hi === old.range.hi;
          const ended = f.end_lo === old.range.lo && f.end_hi === old.range.hi;
          if (began || ended)
            addB(
              `fact:${f.id}`,
              this.factEntry(f, c, began ? 'began on the old date' : 'ended on the old date'),
            );
        }
      }
      // Open points and questions about the fact.
      for (const p of this.db
        .prepare<[number], { id: number; uid: string; entity_id: number; text: string }>(
          `SELECT p.id, p.uid, p.entity_id, p.text FROM point_items i JOIN points p ON p.id = i.point_id
            WHERE i.item_kind = 'fact' AND i.item_id = ? AND p.state = 'open'`,
        )
        .all(c.fact))
        addB(`point:${p.id}`, {
          item: { kind: 'point', uid: p.uid },
          page: this.page(p.entity_id),
          words: p.text,
          reason: 'an open point about it',
          correction: c.factUid,
        });
      for (const q of this.db
        .prepare<[number], { id: number; uid: string; text: string }>(
          `SELECT q.id, q.uid, q.text FROM question_items i JOIN questions q ON q.id = i.question_id
            WHERE i.item_kind = 'fact' AND i.item_id = ? AND ${OPEN_QUESTION}`,
        )
        .all(c.fact))
        addB(`question:${q.id}`, {
          item: { kind: 'question', uid: q.uid },
          page: this.page(c.subject),
          words: q.text,
          reason: 'an open question about it',
          correction: c.factUid,
        });
      // A date first set: the subject's points and questions whose words say a date or a time is not known.
      if (c.firstSet) {
        const places = this.places(c, family, { blocks: false });
        for (const p of places.points)
          if (saysUnknownWhen(p.text))
            addB(`point:${p.id}`, {
              item: { kind: 'point', uid: p.uid },
              page: this.page(p.entity_id),
              words: p.text,
              reason: 'says the date is not known',
              correction: c.factUid,
            });
        for (const q of places.questions)
          if (saysUnknownWhen(q.text))
            addB(`question:${q.id}`, {
              item: { kind: 'question', uid: q.uid },
              page: this.page(c.subject),
              words: q.text,
              reason: 'says the date is not known',
              correction: c.factUid,
            });
      }
      // An entity value: the passages that mention both the subject and the old value.
      if (old?.kind === 'entity') {
        const oldFamily = this.family(old.entity);
        const theirs = new Set(this.mentioning(oldFamily));
        const own = this.ownBlocks(family);
        for (const id of new Set([...own, ...this.mentioning(family)])) {
          if (!theirs.has(id)) continue;
          const p = this.passage(id);
          if (!p) continue;
          const sentence =
            p.sentences.find((s) => s.mentions.some((m) => oldFamily.includes(m))) ?? p.sentences[0];
          addB(
            `block:${id}`,
            this.blockEntry(
              id,
              p,
              sentence?.text ?? p.text,
              c,
              undefined,
              `mentions ${subject.display_name} and ${old.name}`,
            ),
          );
        }
      }
    }
    const a = [...saysOld.values()];
    const b = [...dependsOn.values()];
    return { saysOld: a, dependsOn: b, more: { saysOld: 0, dependsOn: 0, reachedLimit: this.reachedLimit } };
  }

  // ------------------------------------------------------------------------------------------ where to look

  /** An entity with its person and lives (a life's page and its person's are one subject's). */
  private family(id: number): number[] {
    const e = this.store.entity(id);
    const ids = new Set<number>([id]);
    if (e.person_id !== null) ids.add(e.person_id);
    for (const r of this.db
      .prepare<[number], { id: number }>('SELECT id FROM entities WHERE person_id = ? AND deleted = 0')
      .all(e.person_id ?? id))
      ids.add(r.id);
    return [...ids];
  }

  private participants(event: number): number[] {
    return this.db
      .prepare<[number], { id: number }>(
        "SELECT DISTINCT value_entity AS id FROM facts WHERE subject_id = ? AND property = 'participant' AND deleted = 0 AND value_entity IS NOT NULL",
      )
      .all(event)
      .map((r) => r.id);
  }

  private ownBlocks(ids: readonly number[]): number[] {
    return this.db
      .prepare<number[], { id: number }>(
        `SELECT b.id FROM documents d JOIN blocks b ON b.document_id = d.id
          WHERE d.entity_id IN (${ids.map(() => '?').join(', ')}) AND d.deleted = 0 AND b.deleted = 0 AND d.kind <> 'narrative'
          ORDER BY d.id, b.position, b.id`,
      )
      .all(...ids)
      .map((r) => r.id);
  }

  private mentioning(ids: readonly number[]): number[] {
    return this.db
      .prepare<number[], { id: number }>(
        `SELECT DISTINCT r.from_id AS id FROM refs r JOIN blocks b ON b.id = r.from_id AND b.deleted = 0
           JOIN documents d ON d.id = b.document_id AND d.deleted = 0 AND d.kind <> 'narrative'
          WHERE r.from_kind = 'block' AND r.to_kind = 'entity' AND r.rel = 'mention' AND r.to_id IN (${ids.map(() => '?').join(', ')})
          ORDER BY r.from_id`,
      )
      .all(...ids)
      .map((r) => r.id);
  }

  /**
   * Where list A looks: the subject's own documents and description, passages that mention it, the events it is in and
   * the relationships it is part of (their own documents), its facts' roles, notes and text values (and those of the
   * facts with it as their value), and its open points and questions.
   */
  private places(c: Correction, family: readonly number[], o: { blocks?: boolean } = {}) {
    const marks = family.map(() => '?').join(', ');
    const subject = this.store.entity(c.subject);
    // The events it is in and the relationships it is part of.
    const inThem =
      subject.type_key === 'event'
        ? []
        : this.db
            .prepare<number[], { id: number }>(
              `SELECT DISTINCT f.subject_id AS id FROM facts f JOIN entities e ON e.id = f.subject_id AND e.deleted = 0
                WHERE f.property IN ('participant', 'place') AND f.deleted = 0 AND f.value_entity IN (${marks})
                  AND e.type_key IN ('event', 'relationship')`,
            )
            .all(...family)
            .map((r) => r.id);
    // For a one-at-a-time field's start or end, the value's own page holds the date too (a reign on the ruler's page).
    const also: number[] = [];
    if (c.field !== 'value') {
      const v = this.store.fact(c.fact).value_entity;
      if (v !== null) also.push(...this.family(v));
    }
    const blocks =
      o.blocks === false
        ? []
        : [
            ...new Set([
              ...this.ownBlocks([...family, ...also]),
              ...this.mentioning(family),
              ...(inThem.length ? this.ownBlocks(inThem) : []),
            ]),
          ];
    const facts = this.db
      .prepare<number[], FactLite>(
        ofOrNaming(FACT_COLS, marks, 'AND (role IS NOT NULL OR note IS NOT NULL OR value_text IS NOT NULL)'),
      )
      .all(...family, ...family);
    const points = this.db
      .prepare<number[], { id: number; uid: string; entity_id: number; text: string }>(
        `SELECT id, uid, entity_id, text FROM points WHERE entity_id IN (${marks}) AND state = 'open' ORDER BY id`,
      )
      .all(...family);
    const questions = this.db
      .prepare<number[], { id: number; uid: string; text: string }>(
        `SELECT DISTINCT q.id, q.uid, q.text FROM question_items i JOIN questions q ON q.id = i.question_id
          WHERE ((i.item_kind = 'entity' AND i.item_id IN (${marks}))
             OR (i.item_kind = 'fact' AND i.item_id IN (SELECT id FROM facts WHERE subject_id IN (${marks}) AND deleted = 0)))
            AND ${OPEN_QUESTION} ORDER BY q.id`,
      )
      .all(...family, ...family);
    return { blocks, facts, points, questions, own: [...family, ...also] };
  }

  // ------------------------------------------------------------------------------------------ reading words

  /** A passage, read once (null past the limit, or a block gone). */
  private passage(id: number) {
    const had = this.read.get(id);
    if (had) return had;
    if (this.passages >= PASSAGES_READ) {
      this.reachedLimit = true;
      return null;
    }
    const b = this.db
      .prepare<[number], { content: string; doc: string; entity_id: number | null }>(
        `SELECT b.content, d.uid AS doc, d.entity_id FROM blocks b JOIN documents d ON d.id = b.document_id
          WHERE b.id = ? AND b.deleted = 0 AND d.deleted = 0`,
      )
      .get(id);
    if (!b) return null;
    this.passages++;
    const p = {
      ...sentencesOf(JSON.parse(b.content) as BlockContent, this.store),
      doc: b.doc,
      entity: b.entity_id,
    };
    this.read.set(id, p);
    return p;
  }

  /** Each sentence of a passage that says the old value, and whether it is about another thing. */
  private hits(p: Read, old: OldValue, family: readonly number[], owners: readonly number[]) {
    const out: { sentence: string; old: string; elsewhere: boolean }[] = [];
    const own = p.entity !== null && owners.includes(p.entity);
    const names = old.kind === 'name' ? [] : this.namesOf(family);
    for (const s of p.sentences) {
      if (old.kind === 'date') {
        const said = this.dateIn(s.text, old);
        if (!said) continue;
        // Left out: the same date belongs to another thing the passage mentions.
        if (p.mentions.some((m) => !family.includes(m) && this.hasDate(m, said.range))) continue;
        const ofIt =
          own ||
          s.mentions.some((m) => family.includes(m)) ||
          names.some((n) => ` ${normName(s.text)} `.includes(` ${n} `));
        out.push({ sentence: s.text, old: said.words, elsewhere: !ofIt });
      } else if (old.kind === 'name') {
        const said = this.nameIn(s.plain, old);
        if (said) out.push({ sentence: s.text, old: said.words, elsewhere: false });
      }
    }
    return out;
  }

  private namesCache = new Map<string, string[]>();
  private namesOf(family: readonly number[]): string[] {
    const k = family.join(',');
    let n = this.namesCache.get(k);
    if (!n) {
      n = this.db
        .prepare<number[], { value_text: string }>(
          `SELECT DISTINCT value_text FROM facts WHERE subject_id IN (${family.map(() => '?').join(', ')})
             AND property IN ('name', 'alias', 'given_name') AND deleted = 0 AND value_text IS NOT NULL`,
        )
        .all(...family)
        .map((r) => normName(r.value_text))
        .filter((x) => x.length >= 3);
      this.namesCache.set(k, n);
    }
    return n;
  }

  /** Whether an entity's own date, birth or death is exactly this range. */
  private hasDate(entity: number, r: Range): boolean {
    return (
      this.db
        .prepare<[number, number, number], { n: number }>(
          "SELECT 1 AS n FROM facts WHERE subject_id = ? AND property IN ('date', 'born', 'died') AND deleted = 0 AND value_lo = ? AND value_hi = ? LIMIT 1",
        )
        .get(entity, r.lo, r.hi) !== undefined
    );
  }

  /** The old value as these words write it, or null. */
  says(words: string, old: OldValue): string | null {
    return old.kind === 'name'
      ? (this.nameIn(words, old)?.words ?? null)
      : old.kind === 'date'
        ? (this.dateIn(words, old)?.words ?? null)
        : null;
  }

  private nameIn(words: string, old: Extract<OldValue, { kind: 'name' }>) {
    return ` ${normName(words.replace(/(\p{L})['’]s(?![\p{L}\p{N}])/gu, '$1'))} `.includes(` ${old.norm} `)
      ? { words: old.text }
      : null;
  }

  /** The old date as these words write it, read by the calendar's parser at the same precision, or null. */
  private dateIn(words: string, old: OldValue): { words: string; range: Range } | null {
    if (old.kind !== 'date') return null;
    const text = words.normalize('NFKC').replace(/\s+/g, ' ');
    for (const t of old.targets) {
      if (!t.year) continue;
      const year = new RegExp(
        `(?<![\\p{L}\\p{N}])${t.year.replace(/\B(?=(\d{3})+$)/g, ',?')}(?![\\p{N}])`,
        'gu',
      );
      for (const m of text.matchAll(year)) {
        const at = m.index;
        // The longest date that ends with this year: try each word start before it, earliest first.
        for (let j = Math.max(0, at - 48); j <= at; j++) {
          if (j > 0 && /[\p{L}\p{N}]/u.test(text[j - 1]!)) continue;
          if (!/[\p{L}\p{N}]/u.test(text[j] ?? '')) continue;
          const lead = this.parser.leadingDate(text.slice(j));
          if (!lead || j + lead.match.length < at + m[0].length) continue;
          const spec = cleanTextDate(this.cal, lead.match);
          const r = spec ? this.range(spec) : null;
          if (sameRange(r, t.range)) return { words: lead.match, range: t.range };
          break;
        }
      }
    }
    return null;
  }

  // ------------------------------------------------------------------------------------------ entries

  private page(entity: number | null): { uid: string; name: string } | null {
    if (entity === null) return null;
    const e = this.store.entity(entity);
    return { uid: e.uid, name: e.display_name };
  }

  private blockEntry(
    id: number,
    p: Read,
    words: string,
    c: Correction,
    old: string | undefined,
    reason: string,
  ): LooseEnd {
    return {
      item: { kind: 'block', uid: this.store.uidOf('block', id) },
      page: this.page(p.entity),
      document: p.doc,
      words,
      ...(old ? { old } : {}),
      reason,
      correction: c.factUid,
    };
  }

  private factEntry(f: FactLite, c: Correction, reason: string): LooseEnd {
    const said = [f.role, f.note, f.value_text].filter(Boolean).join('; ');
    const value = f.value_entity !== null ? this.store.entity(f.value_entity).display_name : '';
    return {
      item: { kind: 'fact', uid: f.uid },
      page: this.page(f.subject_id),
      words: `${f.property}${value ? `: ${value}` : ''}${said ? ` (${said})` : ''}`,
      reason,
      correction: c.factUid,
    };
  }

  // ------------------------------------------------------------------------------------------ kept findings

  /** Whether a kept loose end's item still says its old value. */
  stillSays(f: FindingRow): boolean {
    const d = JSON.parse(f.details) as { old?: StoredOld };
    if (!d.old || f.item_id === null) return false;
    const old = this.restore(d.old);
    if (!old) return false;
    if (f.item_kind === 'block') {
      const b = this.db
        .prepare<[number], { content: string; deleted: number }>(
          'SELECT content, deleted FROM blocks WHERE id = ?',
        )
        .get(f.item_id);
      if (!b || b.deleted) return false;
      const p = sentencesOf(JSON.parse(b.content) as BlockContent, this.store);
      return p.sentences.some((s) => !!this.says(old.kind === 'name' ? s.plain : s.text, old));
    }
    if (f.item_kind === 'fact') {
      const x = this.db
        .prepare<
          [number],
          { role: string | null; note: string | null; value_text: string | null; deleted: number }
        >('SELECT role, note, value_text, deleted FROM facts WHERE id = ?')
        .get(f.item_id);
      if (!x || x.deleted) return false;
      return [x.role, x.note, x.value_text].some((w) => !!w && !!this.says(w, old));
    }
    return false;
  }

  private restore(o: StoredOld): OldValue | null {
    if (o.kind === 'name') return { kind: 'name', text: o.text, norm: normName(o.text) };
    if (o.kind === 'date') {
      const t = { range: { lo: o.lo, hi: o.hi }, words: o.words, year: yearToken(o.words) };
      return { kind: 'date', spec: { kind: 'year', year: 0 }, words: o.words, range: t.range, targets: [t] };
    }
    return null;
  }

  /** List A's passages and facts as findings (at most {@link KEPT_PER_REVISION}), for revision `rev`. */
  keep(
    rev: { id: number; uid: string },
    ends: readonly LooseEnd[],
    corrections: readonly Correction[],
  ): FindingRow[] {
    const found: Found[] = [];
    for (const e of ends) {
      if (found.length >= KEPT_PER_REVISION) break;
      if ((e.item.kind !== 'block' && e.item.kind !== 'fact') || !e.old) continue;
      const c = corrections.find((x) => x.factUid === e.correction);
      const target =
        c?.old?.kind === 'date'
          ? (c.old.targets.find((t) => t.words === e.old) ?? c.old.targets[0])
          : undefined;
      const old: StoredOld | null =
        c?.old?.kind === 'name'
          ? { kind: 'name', text: c.old.text }
          : target
            ? { kind: 'date', words: e.old, lo: target.range.lo, hi: target.range.hi }
            : null;
      if (!old) continue;
      const id = e.item.kind === 'block' ? this.store.block(e.item.uid).id : this.store.fact(e.item.uid).id;
      const oldKey = old.kind === 'name' ? `n:${normName(old.text)}` : `d:${old.lo}:${old.hi}`;
      found.push({
        kind: 'loose_end',
        key: `loose_end:${e.item.kind}:${id}:${oldKey}:${hash(e.words)}`,
        entity: e.page ? this.store.entity(e.page.uid).id : null,
        item: { kind: e.item.kind, id },
        text: `${e.page ? `${e.page.name}: ` : ''}“${e.words}” still says ${e.old}.`,
        details: {
          revision: rev.uid,
          fact: e.correction,
          old,
          words: e.words,
          reason: e.reason,
          ...(e.document ? { document: e.document } : {}),
        },
      });
    }
    if (!found.length) return [];
    const r = new Findings(this.store).reconcile(
      this.wikiId,
      rev.id,
      { kinds: ['loose_end'], items: new Set() },
      found,
    );
    return [...r.raised, ...r.again];
  }
}

type StoredOld = { kind: 'name'; text: string } | { kind: 'date'; words: string; lo: number; hi: number };

const FACT_COLS = 'id, uid, subject_id, property, role, note, value_text, value_entity';
/**
 * PERF-5 (issue #398): the live facts of some entities or naming them as their value, as two indexed lookups
 * (`facts_subject`, `facts_value_entity`) joined. Written as one `subject_id IN (…) OR value_entity IN (…)`, SQLite walked
 * every live fact instead: about 45 ms a correction on a wiki of 95,000 facts, so 1,500 retitled events took minutes. Its
 * parameters are the ids twice, as before.
 */
const ofOrNaming = (cols: string, marks: string, also = ''): string =>
  `SELECT DISTINCT * FROM (SELECT ${cols} FROM facts WHERE deleted = 0 AND subject_id IN (${marks}) ${also}
   UNION ALL SELECT ${cols} FROM facts WHERE deleted = 0 AND value_entity IN (${marks}) ${also}) ORDER BY id`;
interface FactLite {
  readonly id: number;
  readonly uid: string;
  readonly subject_id: number;
  readonly property: string;
  readonly role: string | null;
  readonly note: string | null;
  readonly value_text: string | null;
  readonly value_entity: number | null;
}

interface Sentence {
  /** Its words, mentions read as their words. */
  readonly text: string;
  /** Its words outside every mention (a name the wiki rewrites in a link is never a loose end). */
  readonly plain: string;
  readonly mentions: readonly number[];
}
interface Passage {
  readonly text: string;
  readonly sentences: Sentence[];
  readonly mentions: readonly number[];
}
/** A passage as read for one revision: its document and whose page it is on. */
type Read = Passage & { readonly doc: string; readonly entity: number | null };

/** A block's runs as sentences, each with the entities it mentions. */
function sentencesOf(content: BlockContent, store: WikiStore): Passage {
  const sentences: Sentence[] = [];
  const all = new Set<number>();
  const entityId = (uid: string) => {
    try {
      return store.entity(uid).id;
    } catch {
      return null;
    }
  };
  for (const run of runsOf(content)) {
    let text = '';
    let plain = '';
    let mentions: number[] = [];
    const flush = () => {
      if (text.trim()) sentences.push({ text: text.trim(), plain: plain.trim(), mentions });
      text = '';
      plain = '';
      mentions = [];
    };
    for (const i of run as readonly Inline[]) {
      if (i.type === 'mention') {
        text += i.words;
        plain += ' | ';
        const id = entityId(i.entity);
        if (id !== null) {
          mentions.push(id);
          all.add(id);
        }
      } else if (i.type === 'text') {
        // A sentence ends at . ! or ? followed by a space.
        const parts = i.text.split(/(?<=[.!?])\s+/u);
        parts.forEach((part, n) => {
          if (n > 0) flush();
          text += part;
          plain += part;
        });
      } else if (i.type === 'break') {
        text += ' ';
        plain += ' ';
      }
    }
    flush();
  }
  return { text: sentences.map((s) => s.text).join(' '), sentences, mentions: [...all] };
}

/** Words that say a date or a time is not known (“when … is unknown”, “undated”, “the year is not recorded”). */
export function saysUnknownWhen(text: string): boolean {
  const t = text.toLowerCase();
  return (
    /\b(undated|no date)\b/u.test(t) ||
    (/\b(date|dates|dated|when|time|year|day|month)\b/u.test(t) &&
      /\b(unknown|not known|isn[’']t known|uncertain|unclear|unrecorded|not recorded|not given|not settled)\b/u.test(
        t,
      ))
  );
}

/** The loose ends of a revision's changes (none for a revert): its corrections, then both lists. */
export function looseEndsOfRevision(
  store: WikiStore,
  rev: { id: number; wiki_id: number },
  o: { changed?: readonly Changed[] } = {},
): { corrections: Correction[]; ends: LooseEnds; finder: LooseEndFinder } {
  const finder = new LooseEndFinder(store, rev.wiki_id);
  const changed = o.changed ?? changedBy(store, rev.id);
  const corrections = finder.corrections(changed);
  const exclude = new Set(
    changed.filter((c) => c.kind === 'fact' || c.kind === 'block').map((c) => `${c.kind}:${c.id}`),
  );
  return { corrections, ends: corrections.length ? finder.find(corrections, exclude) : EMPTY, finder };
}

export const EMPTY: LooseEnds = {
  saysOld: [],
  dependsOn: [],
  more: { saysOld: 0, dependsOn: 0, reachedLimit: false },
};

/** The lists cut to `max` each, with the count of the rest. */
export function shownLooseEnds(l: LooseEnds, max = LOOSE_ENDS_SHOWN): LooseEnds {
  return {
    saysOld: l.saysOld.slice(0, max),
    dependsOn: l.dependsOn.slice(0, max),
    more: {
      saysOld: l.more.saysOld + Math.max(0, l.saysOld.length - max),
      dependsOn: l.more.dependsOn + Math.max(0, l.dependsOn.length - max),
      reachedLimit: l.more.reachedLimit,
    },
  };
}

export const hasLooseEnds = (l: LooseEnds | undefined): l is LooseEnds =>
  !!l && (l.saysOld.length > 0 || l.dependsOn.length > 0 || l.more.reachedLimit);
