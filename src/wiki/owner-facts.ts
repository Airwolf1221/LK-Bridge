/**
 * W4c.2 (ADR 0123; design 2, 3 A and 5 E): the owner edits facts where the reader shows them, and makes new entities
 * and documents. This module is the store's side of it: what a fact's form shows, dates read and said back in words,
 * and the saves, each one owner revision with the live checks.
 *
 * - **A fact's form** (`factForm`): its subject and the level it sits at (the person or one life, where the type has
 *   lives), its field (the value's kind, a vocabulary's values in use, the types an entity value may be), its value, its
 *   period (each end a date or an event), its canon status with its sources or its unresolved point, and its note.
 * - **Dates** (`readDateInput`): a date as the owner gives it, with its precision (a point typed in the world's calendar:
 *   a day, a month or a year; approximate; between two points; at an event; after or before events; unknown), read into
 *   a date and said back in the calendar's words, or refused in words.
 * - **Saving facts** (`saveFacts`): changed, new and retracted facts as one revision attributed to the owner. A fact moved
 *   to another level is retracted there and made again where it now belongs. A necessary deduction cites its sources;
 *   an explicitly unresolved fact cites an unresolved point of its entity, or records a new one in the same revision
 *   (W4c.6, ADR 0127: a point, not a question). The versions the form opened are the bases: a
 *   fact someone else changed meanwhile comes back as a conflict, nothing saved.
 * - **Renaming** (`renameEntity`): a new name from a date; earlier names and the words written with them stay.
 * - **New entities** (`newEntity`) and **documents** (`newDocument`). A name close to an existing entity's is asked
 *   about first (“Is this the same as …?”); the owner may go on (`distinct`). A stub is an entity with no documents.
 */
import { NAME_KINDS, type NameKind } from './name-kind.js';
import * as z from 'zod';
import { describer } from './asof.js';
import type { RecurringSpec } from './recurring.js';
import { IDENTITY_PROPERTIES } from './checks/live.js';
import { normName } from './checks/names.js';
import { durationPointWords, dateSpecSchema, rangeOf, type DateSpec } from './dates.js';
import { ongoingDate, singleDate } from './written-dates.js';
import { IDENTITY, LABELS } from './reader.js';
import { readerHref } from './render.js';
import { EVENT_TITLE_UNDATED, nearDuplicates, OWNER_AUTHOR, type ApplyResult } from './revisions.js';
import { looseEndsNote } from './loose-ends-review.js';
import type { WikiService } from './service.js';
import { WikiError, type EntityRow, type FactRow } from './store.js';
import { fieldOf, NAME_FIELD, type FieldDef, type TypeDefinition } from './types.js';
import { normCredit } from './images/credits.js';

// ------------------------------------------------------------------------------------------------------ dates

/** A date as the owner gives it in a form: its precision, and the words or events it is made of. */
export const dateInputSchema = z.discriminatedUnion('kind', [
  /** A day, a month or a year, typed in the world's calendar ("Isar 3rd, 5A 910", "Isar 5A 910", "5A 910"). */
  z.object({ kind: z.literal('point'), text: z.string().max(100) }).strict(),
  z
    .object({
      kind: z.literal('approximate'),
      text: z.string().max(100),
      amount: z.number().int().min(0).max(100_000),
      unit: z.enum(['years', 'days']),
    })
    .strict(),
  z.object({ kind: z.literal('bounded'), from: z.string().max(100), to: z.string().max(100) }).strict(),
  /** W4d.1 (ADR 0128): lasting from one date to another, both included (a duration, true throughout). */
  z.object({ kind: z.literal('span'), from: z.string().max(100), to: z.string().max(100) }).strict(),
  z
    .object({ kind: z.literal('ongoing'), from: z.string().max(100), confirmedThrough: z.string().max(100) })
    .strict(),
  /** At an event (an event entity, by uid or any name). */
  z.object({ kind: z.literal('event'), event: z.string().max(300) }).strict(),
  z
    .object({
      kind: z.literal('relative'),
      after: z.array(z.string().max(300)).max(10).optional(),
      before: z.array(z.string().max(300)).max(10).optional(),
    })
    .strict(),
  /** Unknown; optionally no later than a point. */
  z
    .object({
      kind: z.literal('unknown_after'),
      exclusive: z.literal(true).optional(),
      text: z.string().min(1).max(100),
    })
    .strict(),
  z.object({ kind: z.literal('unknown'), by: z.string().max(100).optional() }).strict(),
]);
export type DateInput = z.infer<typeof dateInputSchema>;

/** A date read from a form, and the calendar's words for it. */
export interface ReadDate {
  readonly date: DateSpec;
  readonly words: string;
}

/** A date as a form shows it: the input that gives it back, its words, and the events it names. */
export interface FormDate {
  /** The stored date's precision (a point's input does not say whether it is a day, a month or a year). */
  readonly kind: DateSpec['kind'];
  readonly input: DateInput;
  readonly words: string;
  readonly events: readonly { uid: string; name: string }[];
}

const HOW =
  'Try a year such as “5A 910”, a month such as “Isar 5A 910”, a day such as “Isar 3rd, 5A 910”, or a time on a day such as “Isar 3rd, 5A 910, 14:30” (Arkona’s day has 30 hours; “14:30:15” to the second).';

function point(svc: WikiService, slug: string, text: string, what: string) {
  const t = text.trim();
  if (!t) throw new WikiError('INVALID', `Give ${what}. ${HOW}`);
  // W4g.2 (ADR 0138): a day may carry its time, to the minute or the second, as the wiki shows it.
  const r = singleDate(svc.calendar(slug), t, svc.wiki(slug).name);
  if ('why' in r) throw new WikiError('INVALID', `I can’t read “${t}” as a date. ${HOW} (${r.why})`);
  return r.date;
}

function eventOf(svc: WikiService, slug: string, ref: string): EntityRow {
  const t = ref.trim();
  if (!t) throw new WikiError('INVALID', 'Choose the event.');
  let uid: string;
  try {
    uid = svc.resolveMention(slug, t);
  } catch {
    throw new WikiError('INVALID', `No event is called “${t}”.`);
  }
  const e = svc.store.follow(svc.store.entity(uid));
  if (e.type_key !== 'event')
    throw new WikiError(
      'INVALID',
      `${e.display_name} is a ${e.type_key}, not an event: a date can be tied only to an event.`,
    );
  return e;
}

/** Reads a form's date (see `DateInput`), or refuses it in words. */
export function readDateInput(svc: WikiService, slug: string, input: DateInput): ReadDate {
  let date: DateSpec;
  switch (input.kind) {
    case 'ongoing': {
      const read = ongoingDate(svc.calendar(slug), input.from, input.confirmedThrough, svc.wiki(slug).name);
      if ('why' in read) throw new WikiError('INVALID', read.why);
      date = read.date;
      break;
    }
    case 'point':
      date = point(svc, slug, input.text, 'a date');
      break;
    case 'approximate': {
      const c = point(svc, slug, input.text, 'the date it is about');
      date = {
        kind: 'approximate',
        year: c.year,
        ...(c.kind !== 'year' ? { month: c.month } : {}),
        ...(c.kind === 'exact' ? { day: c.day } : {}),
        tolerance: { amount: input.amount, unit: input.unit },
      };
      break;
    }
    case 'bounded':
    case 'span': {
      const span = input.kind === 'span';
      const from = point(svc, slug, input.from, span ? 'when it began' : 'the earliest it can be');
      const to = point(svc, slug, input.to, span ? 'when it ended' : 'the latest it can be');
      date = { kind: input.kind, from, to };
      const cal = svc.calendar(slug);
      const range = (d: typeof from) => rangeOf(cal, d, () => null);
      if (range(from).lo > range(to).hi)
        throw new WikiError(
          'INVALID',
          span
            ? `It begins (${describer(svc.store, svc.wiki(slug).id).date(from)}) after it ends.`
            : `The earliest (${describer(svc.store, svc.wiki(slug).id).date(from)}) is after the latest.`,
        );
      break;
    }
    case 'event':
      date = { kind: 'event', event: eventOf(svc, slug, input.event).uid };
      break;
    case 'relative': {
      const after = (input.after ?? []).filter((x) => x.trim()).map((x) => eventOf(svc, slug, x).uid);
      const before = (input.before ?? []).filter((x) => x.trim()).map((x) => eventOf(svc, slug, x).uid);
      if (!after.length && !before.length)
        throw new WikiError('INVALID', 'Choose at least one event it comes after or before.');
      date = {
        kind: 'relative',
        ...(after.length ? { after } : {}),
        ...(before.length ? { before } : {}),
      };
      break;
    }
    case 'unknown_after':
      date = {
        kind: 'unknown',
        ...(input.exclusive ? { exclusive: true } : {}),
        after: point(svc, slug, input.text, 'the last date known'),
      };
      break;
    case 'unknown':
      date = input.by?.trim()
        ? { kind: 'unknown', by: point(svc, slug, input.by, 'the latest it can be') }
        : { kind: 'unknown' };
      break;
  }
  dateSpecSchema.parse(date);
  return { date, words: describer(svc.store, svc.wiki(slug).id).date(date) };
}

/** A stored date as a form shows it (the input reads back to the same date). */
export function formDate(svc: WikiService, slug: string, d: DateSpec): FormDate {
  return { kind: d.kind, ...formInput(svc, slug, d) };
}

function formInput(svc: WikiService, slug: string, d: DateSpec): Omit<FormDate, 'kind'> {
  const say = describer(svc.store, svc.wiki(slug).id);
  const name = (uid: string) => ({ uid, name: say.date({ kind: 'event', event: uid }).replace(/^at /, '') });
  const words = say.date(d);
  switch (d.kind) {
    case 'exact':
    case 'month':
    case 'year':
      return { input: { kind: 'point', text: words }, words, events: [] };
    case 'approximate': {
      const c: DateSpec =
        d.month === undefined
          ? { kind: 'year', year: d.year }
          : d.day === undefined
            ? { kind: 'month', year: d.year, month: d.month }
            : { kind: 'exact', year: d.year, month: d.month, day: d.day };
      return {
        input: { kind: 'approximate', text: say.date(c), amount: d.tolerance.amount, unit: d.tolerance.unit },
        words,
        events: [],
      };
    }
    case 'bounded':
    case 'span':
      return { input: { kind: d.kind, from: say.date(d.from), to: say.date(d.to) }, words, events: [] };
    case 'ongoing':
      return {
        input: {
          kind: d.kind,
          from: durationPointWords(svc.calendar(slug), d.from),
          confirmedThrough: durationPointWords(svc.calendar(slug), d.confirmedThrough),
        },
        words,
        events: [],
      };
    case 'event':
      return { input: { kind: 'event', event: d.event }, words, events: [name(d.event)] };
    case 'relative':
      return {
        input: { kind: 'relative', after: d.after ?? [], before: d.before ?? [] },
        words,
        events: [...(d.after ?? []), ...(d.before ?? [])].map(name),
      };
    case 'unknown':
      return {
        input: d.after
          ? { kind: 'unknown_after', ...(d.exclusive ? { exclusive: true } : {}), text: say.date(d.after) }
          : d.by
            ? { kind: 'unknown', by: say.date(d.by) }
            : { kind: 'unknown' },
        words,
        events: [],
      };
  }
}

// ----------------------------------------------------------------------------------------------- fields

/** A field as a form needs it. */
export interface FieldInfo {
  readonly key: string;
  readonly label: string;
  /** `name` for the name field (a rename is an edit of the names). */
  readonly kind: 'text' | 'entity' | 'date' | 'number' | 'enum' | 'recurring' | 'name';
  /** An enum field's values. */
  readonly values?: readonly string[];
  /** An entity field's types (any when absent). */
  readonly entityTypes?: readonly string[];
  /** Where it belongs on a type with lives: the person, one life, or either. */
  readonly level: 'person' | 'incarnation' | 'any';
  /** A text field whose values are a vocabulary (suggested as the owner types; a new value is never refused). */
  readonly vocabulary: boolean;
  readonly roles?: readonly string[];
  /** In the header's identity facts. */
  readonly identity: boolean;
}

/** An entity a fact can sit on: itself, or (a type with lives) the person and each life. */
export interface Level {
  readonly uid: string;
  readonly name: string;
  readonly kind: 'entity' | 'person' | 'life';
  readonly ordinal?: number;
}

const labelOf = (def: TypeDefinition | null, f: FieldDef) => LABELS[f.key] ?? f.label;

function fieldInfo(def: TypeDefinition | null, f: FieldDef): FieldInfo {
  return {
    key: f.key,
    label: labelOf(def, f),
    kind: f.key === 'name' ? 'name' : f.value,
    ...(f.values ? { values: f.values } : {}),
    ...(f.entityTypes ? { entityTypes: f.entityTypes } : {}),
    level: f.level ?? 'any',
    vocabulary: f.value === 'text' && (IDENTITY_PROPERTIES as readonly string[]).includes(f.key),
    ...(f.roles ? { roles: f.roles } : {}),
    identity: IDENTITY.includes(f.key),
  };
}

/** W4c.6 (ADR 0127): the open unresolved points of the levels a fact can sit at, for an unresolved fact to cite. */
export interface OpenPoint {
  readonly uid: string;
  readonly text: string;
  /** The entity (the person, or one life) it is on. */
  readonly entity: string;
}

function openPoints(svc: WikiService, slug: string, levels: readonly Level[]): OpenPoint[] {
  return svc
    .points(slug, { entities: levels.map((l) => l.uid), state: 'open' })
    .points.map((p) => ({ uid: p.point, text: p.text, entity: p.entity.uid }));
}

/** The person an entity belongs to (itself when it is not a life) and its lives. */
function levelsOf(svc: WikiService, e: EntityRow): Level[] {
  const person = e.person_id !== null ? svc.store.entity(e.person_id) : e;
  const lives = svc.db
    .prepare<[number], EntityRow>(
      'SELECT * FROM entities WHERE person_id = ? AND deleted = 0 ORDER BY ordinal',
    )
    .all(person.id);
  if (!lives.length && e.person_id === null) return [{ uid: e.uid, name: e.display_name, kind: 'entity' }];
  return [
    { uid: person.uid, name: person.display_name, kind: 'person' },
    ...lives.map((l) => ({
      uid: l.uid,
      name: l.display_name,
      kind: 'life' as const,
      ...(l.ordinal !== null ? { ordinal: l.ordinal } : {}),
    })),
  ];
}

function entityIn(svc: WikiService, slug: string, ref: string): EntityRow {
  const w = svc.wiki(slug);
  let uid: string;
  try {
    uid = svc.resolveMention(slug, ref);
  } catch {
    throw new WikiError('NOT_FOUND', `No entity is called “${ref}”.`);
  }
  const e = svc.store.follow(svc.store.entity(uid));
  if (e.wiki_id !== w.id || e.deleted) throw new WikiError('NOT_FOUND', `No entity ${ref}.`);
  return e;
}

/** The fields an entity's facts can have, and the levels they can sit at: for "Add a fact". */
export function fieldsFor(
  svc: WikiService,
  slug: string,
  ref: string,
): {
  entity: { uid: string; name: string; type: string; typeLabel: string };
  levels: Level[];
  fields: FieldInfo[];
  points: OpenPoint[];
} {
  const w = svc.wiki(slug);
  const e = entityIn(svc, slug, ref);
  const def = svc.store.typeDef(w.id, e.type_key);
  const fields = [NAME_FIELD, ...(def?.fields ?? [])].map((f) => fieldInfo(def, f));
  const levels = levelsOf(svc, e);
  return {
    entity: { uid: e.uid, name: e.display_name, type: e.type_key, typeLabel: def?.label ?? e.type_key },
    levels,
    fields,
    points: openPoints(svc, slug, levels),
  };
}

/** A type's fields, for a new entity's form (the identity facts first). */
export function typeFields(
  svc: WikiService,
  slug: string,
  type: string,
): { type: string; label: string; lives: boolean; fields: FieldInfo[] } {
  const w = svc.wiki(slug);
  const def = svc.store.typeDef(w.id, type);
  if (!def) throw new WikiError('NOT_FOUND', `There is no type “${type}”.`);
  const fields = def.fields.map((f) => fieldInfo(def, f));
  return {
    type,
    label: def.label,
    lives: def.incarnations === true,
    fields: [
      ...fields.filter((f) => f.identity).sort((a, b) => IDENTITY.indexOf(a.key) - IDENTITY.indexOf(b.key)),
      ...fields.filter((f) => !f.identity),
    ],
  };
}

/** The values of a vocabulary in use, those starting with (then containing) `q` first, with how often each is used. */
export function vocabularyOf(
  svc: WikiService,
  slug: string,
  property: string,
  q = '',
): { value: string; uses: number }[] {
  const w = svc.wiki(slug);
  const rows = svc.db
    .prepare<[number, string], { value: string; uses: number }>(
      `SELECT value_text AS value, COUNT(*) AS uses FROM facts
        WHERE wiki_id = ? AND property = ? AND deleted = 0 AND value_text IS NOT NULL AND length(value_text) <= 80
        GROUP BY value_text ORDER BY uses DESC, value_text`,
    )
    .all(w.id, property);
  const n = normName(q);
  if (!n) return rows.slice(0, 20);
  const starts = rows.filter((r) => normName(r.value).startsWith(n));
  const inside = rows.filter((r) => !normName(r.value).startsWith(n) && normName(r.value).includes(n));
  return [...starts, ...inside].slice(0, 20);
}

// ------------------------------------------------------------------------------------------------- a fact

export type FormValue =
  | { readonly text: string }
  | { readonly entity: { uid: string; name: string; type: string } }
  | { readonly date: FormDate }
  | { readonly number: number }
  | { readonly enum: string }
  /** W4g.2 (ADR 0138): a recurring date, as its words (“every year on Azah 16th”). */
  | { readonly recurring: string };

/** A fact as its form shows it. */
export interface FactForm {
  readonly fact: string;
  readonly version: number;
  readonly subject: Level;
  readonly levels: readonly Level[];
  readonly field: FieldInfo;
  readonly value: FormValue;
  readonly nameKind?: NameKind;
  readonly role: string | null;
  readonly start: FormDate | null;
  readonly end: FormDate | null;
  readonly status: 'established' | 'deduction' | 'unresolved';
  readonly sources: readonly { fact: string; words: string }[];
  /** W4c.6 (ADR 0127): the unresolved point it cites. */
  readonly point: { uid: string; text: string; open: boolean } | null;
  /** The open points of its levels, any of which an unresolved fact may cite instead. */
  readonly points: readonly OpenPoint[];
  readonly note: string | null;
  /** The fact in words, as it stands ("Mehrana’s Race: Djinn, from 5A 906"). */
  readonly words: string;
}

/** A fact in a few words: its subject, field and value. */
export function factWords(svc: WikiService, slug: string, f: FactRow): string {
  const w = svc.wiki(slug);
  const subject = svc.store.entity(f.subject_id);
  const def = svc.store.typeDef(w.id, subject.type_key);
  const field = def ? fieldOf(def, f.property) : null;
  const label = field ? labelOf(def, field) : f.property.replace(/_/g, ' ');
  const v = svc.factView(f).value;
  const value = typeof v === 'string' || typeof v === 'number' ? String(v) : 'entity' in v ? v.name : v.text;
  return `${subject.display_name}’s ${label.toLowerCase()}: ${value}`;
}

function formValue(svc: WikiService, slug: string, f: FactRow): FormValue {
  switch (f.value_kind) {
    case 'text':
      return { text: f.value_text ?? '' };
    case 'entity': {
      const e = svc.store.follow(svc.store.entity(f.value_entity!));
      return { entity: { uid: e.uid, name: e.display_name, type: e.type_key } };
    }
    case 'date':
      return { date: formDate(svc, slug, JSON.parse(f.value_date!) as DateSpec) };
    case 'number':
      return { number: f.value_number! };
    case 'enum':
      return { enum: f.value_text ?? '' };
    case 'recurring':
      return {
        recurring: describer(svc.store, f.wiki_id).recurring(JSON.parse(f.value_date!) as RecurringSpec),
      };
  }
}

function factIn(svc: WikiService, slug: string, uid: string): FactRow {
  const w = svc.wiki(slug);
  let f: FactRow;
  try {
    f = svc.store.fact(uid);
  } catch {
    throw new WikiError('NOT_FOUND', `No fact ${uid}.`);
  }
  if (f.wiki_id !== w.id) throw new WikiError('NOT_FOUND', `No fact ${uid}.`);
  if (f.deleted) throw new WikiError('NOT_FOUND', `The fact ${uid} has been retracted.`);
  return f;
}

/** A fact's form: everything the owner can change about it, as it stands now. */
export function factForm(svc: WikiService, slug: string, uid: string): FactForm {
  const w = svc.wiki(slug);
  const f = factIn(svc, slug, uid);
  const subject = svc.store.entity(f.subject_id);
  const def = svc.store.typeDef(w.id, subject.type_key);
  const field = def ? fieldOf(def, f.property) : f.property === 'name' ? NAME_FIELD : null;
  const levels = levelsOf(svc, subject);
  const say = describer(svc.store, w.id);
  const sources = (JSON.parse(f.sources) as string[]).flatMap((s) => {
    try {
      return [{ fact: s, words: factWords(svc, slug, svc.store.fact(s)) }];
    } catch {
      return [{ fact: s, words: s }];
    }
  });
  const p = f.point_id !== null ? svc.store.point(f.point_id) : null;
  const start = f.start_date ? (JSON.parse(f.start_date) as DateSpec) : null;
  const end = f.end_date ? (JSON.parse(f.end_date) as DateSpec) : null;
  const when = [start ? `from ${say.date(start)}` : '', end ? `until ${say.date(end)}` : '']
    .filter(Boolean)
    .join(' ');
  return {
    fact: f.uid,
    version: f.version,
    subject: levels.find((l) => l.uid === subject.uid) ?? {
      uid: subject.uid,
      name: subject.display_name,
      kind: 'entity',
    },
    levels,
    field: field
      ? fieldInfo(def, field)
      : {
          key: f.property,
          label: f.property.replace(/_/g, ' '),
          kind: f.value_kind,
          level: 'any',
          vocabulary: false,
          identity: false,
        },
    value: formValue(svc, slug, f),
    role: f.role,
    ...(f.name_kind ? { nameKind: f.name_kind } : {}),
    start: start ? formDate(svc, slug, start) : null,
    end: end ? formDate(svc, slug, end) : null,
    status: f.status,
    sources,
    point: p ? { uid: p.uid, text: p.text, open: p.state === 'open' } : null,
    points: openPoints(svc, slug, levels),
    note: f.note,
    words: `${factWords(svc, slug, f)}${when ? `, ${when}` : ''}`,
  };
}

// --------------------------------------------------------------------------------------------- saving facts

const valueInputSchema = z.union([
  z.object({ text: z.string().max(4000) }).strict(),
  z.object({ entity: z.string().min(1).max(300) }).strict(),
  z.object({ date: dateInputSchema }).strict(),
  z.object({ number: z.number() }).strict(),
  z.object({ enum: z.string().min(1).max(200) }).strict(),
  z.object({ recurring: z.string().min(1).max(200) }).strict(),
]);

/** One change a fact form makes. */
export const factChangeSchema = z
  .object({
    /** An existing fact; absent: a new one (subject, property and value). */
    fact: z.string().optional(),
    /** The version the form opened (the save's base). */
    version: z.number().int().optional(),
    /** The entity it sits on: for a new fact, its subject; for an existing one, a different level moves it there. */
    subject: z.string().max(300).optional(),
    property: z.string().min(1).max(60).optional(),
    value: valueInputSchema.optional(),
    nameKind: z.enum(NAME_KINDS).nullable().optional(),
    role: z.string().min(1).max(200).nullable().optional(),
    start: dateInputSchema.nullable().optional(),
    end: dateInputSchema.nullable().optional(),
    status: z.enum(['established', 'deduction', 'unresolved']).optional(),
    /** A deduction's sources (facts). */
    sources: z.array(z.string()).max(20).optional(),
    /** W4c.6 (ADR 0127): an unresolved fact cites this open point of its entity (or of the person or a life). */
    point: z.string().max(40).optional(),
    /** Or records a new point with these words: what is not established. */
    pointText: z.string().max(2000).optional(),
    note: z.string().max(500).nullable().optional(),
    retract: z.literal(true).optional(),
  })
  .strict();
export type FactChange = z.infer<typeof factChangeSchema>;

export const saveFactsSchema = z
  .object({
    changes: z.array(factChangeSchema).min(1).max(50),
    summary: z.string().max(300).optional(),
  })
  .strict();
export type SaveFactsInput = z.infer<typeof saveFactsSchema>;

/** A fact the owner changed that someone else changed meanwhile: what it says now, and who changed it. */
export class FactConflictError extends Error {
  constructor(readonly conflicts: readonly { fact: string; now: string | null; by: string | null }[]) {
    super(
      `${conflicts.length === 1 ? 'A fact you changed was' : `${conflicts.length} facts you changed were`} changed by someone else while you had it open. Nothing was saved: look at it as it is now, then save yours again or leave theirs.`,
    );
    this.name = 'FactConflictError';
  }
}

export interface SaveFactsResult {
  readonly revision: string;
  /** The facts made (new facts, and facts moved to another level), in the order of the changes. */
  readonly made: readonly string[];
  readonly findings: readonly { uid: string; kind: string; text: string }[];
  readonly message: string;
  /** FB-146 (#272): the quiet note when the save left places still saying the old value; never blocks the save. */
  readonly looseEnds?: { readonly note: string; readonly href: string | null };
}

/** FB-146 (#272): the loose ends a save left, as a note beside “Saved” (none when it left none). */
function looseNote(svc: WikiService, r: ApplyResult): { looseEnds?: { note: string; href: string | null } } {
  const n = looseEndsNote(svc, r);
  return n ? { looseEnds: n } : {};
}

/** A value from the form, for the field it is for; a vocabulary's new value is taken as it is. */
function valueOp(svc: WikiService, slug: string, field: FieldInfo, v: z.infer<typeof valueInputSchema>) {
  const want = field.kind === 'name' ? 'text' : field.kind;
  if ('text' in v) {
    if (want !== 'text') throw new WikiError('INVALID', `${field.label} is not text.`);
    const t = v.text.trim();
    if (!t) throw new WikiError('INVALID', `Give the ${field.label.toLowerCase()}.`);
    return { text: t };
  }
  if ('entity' in v) {
    if (want !== 'entity') throw new WikiError('INVALID', `${field.label} is not an entity.`);
    const e = entityIn(svc, slug, v.entity);
    if (field.entityTypes && !field.entityTypes.includes(e.type_key))
      throw new WikiError(
        'INVALID',
        `${field.label} is a ${field.entityTypes.join(' or ')}; ${e.display_name} is a ${e.type_key}.`,
      );
    return { entity: e.uid };
  }
  if ('date' in v) {
    if (want !== 'date') throw new WikiError('INVALID', `${field.label} is not a date.`);
    return { date: readDateInput(svc, slug, v.date).date };
  }
  if ('number' in v) {
    if (want !== 'number') throw new WikiError('INVALID', `${field.label} is not a number.`);
    return { number: v.number };
  }
  if ('recurring' in v) {
    if (want !== 'recurring') throw new WikiError('INVALID', `${field.label} is not a recurring date.`);
    return { recurring: v.recurring.trim() };
  }
  if (want !== 'enum') throw new WikiError('INVALID', `${field.label} is not one of a list.`);
  return { enum: v.enum };
}

function fieldFor(svc: WikiService, slug: string, subject: EntityRow, property: string): FieldInfo {
  const w = svc.wiki(slug);
  const def = svc.store.typeDef(w.id, subject.type_key);
  const f = def ? fieldOf(def, property) : property === 'name' ? NAME_FIELD : null;
  if (!f)
    throw new WikiError(
      'INVALID',
      `A ${def?.label.toLowerCase() ?? subject.type_key} has no field “${property.replace(/_/g, ' ')}”.`,
    );
  return fieldInfo(def, f);
}

/**
 * The block operations of the owner's fact changes, and the facts' bases. Refuses in words what the store would refuse
 * less clearly: a deduction without sources, an unresolved fact without its point.
 */
export function planFacts(
  svc: WikiService,
  slug: string,
  input: SaveFactsInput,
): { ops: unknown[]; bases: Record<string, number>; made: string[] } {
  const ops: unknown[] = [];
  const bases: Record<string, number> = {};
  const made: string[] = [];
  const dateOp = (d: DateInput | null | undefined) =>
    d === undefined ? undefined : d === null ? null : readDateInput(svc, slug, d).date;
  input.changes.forEach((c, i) => {
    const tag = `$f${i + 1}`;
    if (c.retract) {
      if (!c.fact) throw new WikiError('INVALID', 'Say which fact to retract.');
      const f = factIn(svc, slug, c.fact);
      ops.push({ op: 'retract_fact', fact: f.uid });
      if (c.version !== undefined) bases[`fact:${f.uid}`] = c.version;
      return;
    }
    const existing = c.fact ? factIn(svc, slug, c.fact) : null;
    const was = existing ? svc.store.factState(existing) : null;
    const subject = c.subject
      ? entityIn(svc, slug, c.subject)
      : existing
        ? svc.store.entity(existing.subject_id)
        : null;
    if (!subject) throw new WikiError('INVALID', 'Say which entity the new fact is about.');
    const property = c.property ?? was?.property;
    if (!property) throw new WikiError('INVALID', 'Choose the field of the new fact.');
    const field = fieldFor(svc, slug, subject, property);
    const status = c.status ?? was?.status ?? 'established';
    const sources = c.sources ?? (was ? [...was.sources] : []);
    if (status === 'deduction' && sources.length === 0)
      throw new WikiError(
        'INVALID',
        'A necessary deduction cites the facts it follows from: choose at least one.',
      );
    // W4c.6 (ADR 0127): an unresolved fact cites a point: the one chosen, a new one, or the one it cites already.
    let point: string | null = status === 'unresolved' ? (was?.point ?? null) : null;
    if (status === 'unresolved') {
      const text = c.pointText?.trim();
      if (text) {
        const ref = `$u${i + 1}`;
        ops.push({
          op: 'record_point',
          ref,
          entity: subject.uid,
          text,
          ...(existing && !c.subject ? { items: [existing.uid] } : {}),
        });
        point = ref;
      } else if (c.point) {
        const p = svc.store.point(c.point);
        if (p.wiki_id !== svc.wiki(slug).id)
          throw new WikiError('NOT_FOUND', `No unresolved point ${c.point}.`);
        point = p.uid;
      }
      if (point === null)
        throw new WikiError(
          'INVALID',
          'Say what is not established: an explicitly unresolved fact cites an unresolved point (choose one, or record a new one).',
        );
    }
    const value = c.value !== undefined ? valueOp(svc, slug, field, c.value) : undefined;
    const start = dateOp(c.start);
    const end = dateOp(c.end);
    const moved = existing !== null && subject.id !== existing.subject_id;
    if (existing && !moved) {
      ops.push({
        op: 'set_fact',
        fact: existing.uid,
        ...(value !== undefined ? { value } : {}),
        ...(c.nameKind !== undefined ? { nameKind: c.nameKind } : {}),
        ...(c.role !== undefined ? { role: c.role } : {}),
        ...(start !== undefined ? { start } : {}),
        ...(end !== undefined ? { end } : {}),
        status,
        sources: status === 'deduction' ? sources : [],
        point,
        ...(c.note !== undefined ? { note: c.note?.trim() || null } : {}),
      });
      if (c.version !== undefined) bases[`fact:${existing.uid}`] = c.version;
      return;
    }
    // New, or moved to another level: made where it now belongs (a move retracts it where it was).
    if (moved) {
      ops.push({ op: 'retract_fact', fact: existing.uid });
      if (c.version !== undefined) bases[`fact:${existing.uid}`] = c.version;
    }
    const v =
      value ??
      (was
        ? was.value.kind === 'text'
          ? { text: was.value.text }
          : was.value.kind === 'entity'
            ? { entity: was.value.entity }
            : was.value.kind === 'date'
              ? { date: was.value.date }
              : was.value.kind === 'number'
                ? { number: was.value.number }
                : was.value.kind === 'recurring'
                  ? { recurring: was.value.recurring }
                  : { enum: was.value.value }
        : undefined);
    if (v === undefined) throw new WikiError('INVALID', `Give the ${field.label.toLowerCase()}.`);
    const s = start !== undefined ? start : (was?.start ?? null);
    const e = end !== undefined ? end : (was?.end ?? null);
    const nameKind = c.nameKind === undefined ? was?.nameKind : c.nameKind;
    const role = c.role !== undefined ? c.role : (was?.role ?? null);
    const note = c.note !== undefined ? c.note?.trim() || null : (was?.note ?? null);
    ops.push({
      op: 'set_fact',
      ref: tag,
      subject: subject.uid,
      property,
      value: v,
      ...(nameKind ? { nameKind } : {}),
      ...(role ? { role } : {}),
      ...(s ? { start: s } : {}),
      ...(e ? { end: e } : {}),
      status,
      ...(status === 'deduction' ? { sources } : {}),
      ...(point ? { point } : {}),
      ...(note ? { note } : {}),
    });
    made.push(tag);
  });
  return { ops, bases, made };
}

/** Applies the owner's operations as one revision, the form's versions as its bases. */
export function applyOwner(
  svc: WikiService,
  slug: string,
  ops: readonly unknown[],
  bases: Record<string, number>,
  summary: string,
): ApplyResult {
  const rev = svc.openRevision(slug, { author: OWNER_AUTHOR, summary });
  try {
    svc.addOperations(rev, ops, { validate: false });
    if (Object.keys(bases).length) {
      const row = svc.revisionOf(slug, rev);
      const all = { ...(JSON.parse(row.bases) as Record<string, number>), ...bases };
      svc.db.prepare('UPDATE revisions SET bases = ? WHERE id = ?').run(JSON.stringify(all), row.id);
    }
    return svc.apply(rev);
  } catch (e) {
    svc.db.prepare("UPDATE revisions SET state = 'abandoned' WHERE uid = ? AND state = 'draft'").run(rev);
    if (e instanceof WikiError && e.code === 'CONFLICT') {
      const cs = ((e.details as { conflicts?: { kind: string; uid: string }[] })?.conflicts ?? []).filter(
        (c) => c.kind === 'fact',
      );
      if (cs.length)
        throw new FactConflictError(
          cs.map((c) => {
            const f = svc.store.fact(c.uid);
            const by =
              f.updated_rev !== null
                ? (svc.db
                    .prepare<[number], { author: string }>('SELECT author FROM revisions WHERE id = ?')
                    .get(f.updated_rev)?.author ?? null)
                : null;
            return { fact: c.uid, now: f.deleted ? null : factWords(svc, slug, f), by };
          }),
        );
    }
    throw e;
  }
}

const findingsOf = (r: ApplyResult) =>
  (r.findings ?? [])
    .filter((f) => f.kind !== 'loose_end')
    .map((f) => ({ uid: f.uid, kind: f.kind, text: f.text }));

function saidSaved(r: ApplyResult): string {
  const n = r.findings?.filter((f) => f.kind !== 'loose_end').length ?? 0;
  // TOOL-3: a rename's other half (the life the name was borne in, or the life's person), or why it was left alone.
  const lives = (r.lifeNames ?? []).map((l) => ` ${l.words}`).join('');
  return `Saved as ${r.revision}${n ? `; the checks found ${n} thing${n === 1 ? '' : 's'} to look at` : ''}.${lives}`;
}

/** Saves the owner's fact changes as one revision (see the module comment). */
export function saveFacts(svc: WikiService, slug: string, input: SaveFactsInput): SaveFactsResult {
  const { ops, bases, made } = planFacts(svc, slug, input);
  const n = input.changes.length;
  const r = applyOwner(
    svc,
    slug,
    ops,
    bases,
    input.summary?.trim() ||
      (n === 1
        ? input.changes[0]!.retract
          ? 'Retracted a fact in the reader'
          : input.changes[0]!.fact
            ? 'Edited a fact in the reader'
            : 'Added a fact in the reader'
        : `Edited ${n} facts in the reader`),
  );
  return {
    revision: r.revision,
    made: made.map((t) => r.refs[t] ?? t),
    findings: findingsOf(r),
    message: saidSaved(r),
    ...looseNote(svc, r),
  };
}

// ---------------------------------------------------------------------------------------------- renaming

export const renameSchema = z
  .object({
    entity: z.string().min(1).max(300),
    name: z.string().min(1).max(300),
    /** W4g.2 (FB-055): not for an image (its name is an undated catalogue title). */
    nameKind: z.enum(NAME_KINDS).optional(),
    from: dateInputSchema.optional(),
    /**
     * FB-148: an image's artist to record with its new title (“Move it to the credits”: the title without the artist,
     * and the artist in its credits, in one revision).
     */
    artist: z.string().trim().min(1).max(200).optional(),
  })
  .strict();

/** A new name from a date: the name in use ends there; nothing earlier is rewritten. */
export function renameEntity(
  svc: WikiService,
  slug: string,
  input: z.infer<typeof renameSchema>,
): SaveFactsResult {
  const e = entityIn(svc, slug, input.entity);
  const name = input.name.trim();
  if (!name) throw new WikiError('INVALID', 'Give the new name.');
  if (e.type_key === 'image') {
    const had = input.artist
      ? svc.db
          .prepare<[number], { t: string }>(
            "SELECT value_text AS t FROM facts WHERE subject_id = ? AND property = 'artist' AND deleted = 0",
          )
          .all(e.id)
          .some((r) => normCredit(r.t) === normCredit(input.artist!))
      : true;
    const r = applyOwner(
      svc,
      slug,
      [
        { op: 'rename_entity', entity: e.uid, name, nameKind: input.nameKind },
        ...(had
          ? []
          : [{ op: 'set_fact', subject: e.uid, property: 'artist', value: { text: input.artist } }]),
      ],
      {},
      input.artist
        ? `Retitled ${e.display_name} “${name}”, its artist ${input.artist} moved to its credits`
        : `Retitled ${e.display_name} “${name}” (an image’s title is undated)`,
    );
    return {
      revision: r.revision,
      made: [],
      findings: findingsOf(r),
      message: saidSaved(r),
      ...looseNote(svc, r),
    };
  }
  // FB-144: an event's title is a catalogue title too: retitled in place, undated, the old title kept as an alias.
  if (e.type_key === 'event') {
    if (input.from) throw new WikiError('INVALID', EVENT_TITLE_UNDATED);
    const r = applyOwner(
      svc,
      slug,
      [{ op: 'rename_entity', entity: e.uid, name }],
      {},
      `Retitled ${e.display_name} “${name}” (an event’s title is undated)`,
    );
    return {
      revision: r.revision,
      made: [],
      findings: findingsOf(r),
      message: saidSaved(r),
      ...looseNote(svc, r),
    };
  }
  if (!input.from) throw new WikiError('INVALID', 'Give the date the new name begins.');
  const from = readDateInput(svc, slug, input.from);
  const r = applyOwner(
    svc,
    slug,
    [{ op: 'rename_entity', entity: e.uid, name, nameKind: input.nameKind, start: from.date }],
    {},
    `Renamed ${e.display_name} “${name}” from ${from.words}`,
  );
  return {
    revision: r.revision,
    made: [],
    findings: findingsOf(r),
    message: saidSaved(r),
    ...looseNote(svc, r),
  };
}

// ---------------------------------------------------------------------------------------- sidebar links

export const linkChangeSchema = z
  .object({
    entity: z.string().min(1).max(300),
    rel: z.enum(['depends_on', 'related']),
    to: z.string().max(300).optional(),
    document: z.string().max(40).optional(),
    remove: z.literal(true).optional(),
  })
  .strict();

/** Adds or removes a sidebar link (Dependencies, Related) as one owner revision. */
export function changeLink(
  svc: WikiService,
  slug: string,
  input: z.infer<typeof linkChangeSchema>,
): SaveFactsResult {
  const e = entityIn(svc, slug, input.entity);
  const to = input.to?.trim() ? entityIn(svc, slug, input.to) : null;
  if (!to && !input.document) throw new WikiError('INVALID', 'Choose what it links to.');
  const words = to?.display_name ?? input.document!;
  const r = applyOwner(
    svc,
    slug,
    [
      {
        op: 'set_link',
        from: e.uid,
        rel: input.rel,
        ...(to ? { to: to.uid } : {}),
        ...(input.document ? { document: input.document } : {}),
        ...(input.remove ? { remove: true } : {}),
      },
    ],
    {},
    `${input.remove ? 'Removed' : 'Added'} ${e.display_name}’s link to ${words}`,
  );
  return {
    revision: r.revision,
    made: [],
    findings: findingsOf(r),
    message: saidSaved(r),
    ...looseNote(svc, r),
  };
}

// ------------------------------------------------------------------------------------------- new entities

export const newEntitySchema = z
  .object({
    type: z.string().min(1).max(60),
    name: z.string().min(1).max(300),
    /** When it was first so called (optional: unknown otherwise). */
    nameFrom: dateInputSchema.optional(),
    /** Identity facts, all optional. */
    facts: z
      .array(
        z
          .object({
            property: z.string().min(1).max(60),
            value: valueInputSchema,
            start: dateInputSchema.nullable().optional(),
            end: dateInputSchema.nullable().optional(),
          })
          .strict(),
      )
      .max(30)
      .optional(),
    /** The owner said it is a different entity from the ones with close names. */
    distinct: z.boolean().optional(),
  })
  .strict();
export type NewEntityInput = z.infer<typeof newEntitySchema>;

export type NewEntityResult =
  | {
      /** Close names to ask about first: “Is this the same as …?” (send again with `distinct` to go on). */
      readonly ask: readonly { uid: string; name: string; type: string; href: string; written: string }[];
      readonly same: boolean;
    }
  | {
      readonly entity: { uid: string; name: string; href: string };
      readonly revision: string;
      readonly findings: readonly { uid: string; kind: string; text: string }[];
      readonly message: string;
    };

/** The entities a new name is close to (for “Is this the same as …?”). */
export function closeNames(svc: WikiService, slug: string, name: string, type: string) {
  const w = svc.wiki(slug);
  const { same, near } = nearDuplicates(svc.db, w.id, name.trim(), type);
  return {
    same,
    near: near.map((n) => ({ ...n, href: readerHref(svc.store.entity(n.uid).slug) })),
  };
}

/** Makes an entity (a stub: no documents) with its name and any identity facts the owner gave, as one revision. */
export function newEntity(svc: WikiService, slug: string, input: NewEntityInput): NewEntityResult {
  const w = svc.wiki(slug);
  const name = input.name.trim();
  if (!name) throw new WikiError('INVALID', 'Give its name.');
  const def = svc.store.typeDef(w.id, input.type);
  if (!def) throw new WikiError('INVALID', `There is no type “${input.type}”.`);
  if (!input.distinct) {
    const c = closeNames(svc, slug, name, input.type);
    if (c.near.length) return { ask: c.near, same: c.same };
  }
  const lives = def.incarnations === true;
  const ops: unknown[] = [
    {
      op: 'create_entity',
      ref: '$e',
      type: input.type,
      name,
      ...(input.nameFrom ? { nameStart: readDateInput(svc, slug, input.nameFrom).date } : {}),
      ...(lives ? { firstLife: '$life' } : {}),
      distinct: true,
    },
  ];
  for (const f of input.facts ?? []) {
    const field = fieldOf(def, f.property);
    if (!field) throw new WikiError('INVALID', `A ${def.label.toLowerCase()} has no field “${f.property}”.`);
    const info = fieldInfo(def, field);
    if (f.property === 'name') continue;
    const start = f.start ? readDateInput(svc, slug, f.start).date : null;
    const end = f.end ? readDateInput(svc, slug, f.end).date : null;
    ops.push({
      op: 'set_fact',
      subject: lives && info.level === 'incarnation' ? '$life' : '$e',
      property: f.property,
      value: valueOp(svc, slug, info, f.value),
      ...(start ? { start } : {}),
      ...(end ? { end } : {}),
    });
  }
  const r = applyOwner(svc, slug, ops, {}, `Made ${def.label.toLowerCase()} “${name}” in the reader`);
  const e = svc.store.entity(r.refs.$e!);
  return {
    entity: { uid: e.uid, name: e.display_name, href: readerHref(e.slug) },
    revision: r.revision,
    findings: findingsOf(r),
    message: saidSaved(r),
    ...looseNote(svc, r),
  };
}

// ------------------------------------------------------------------------------------------ new documents

export const newDocumentSchema = z
  .object({
    entity: z.string().min(1).max(300),
    name: z.string().min(1).max(200),
    scope: z.array(z.string().min(1).max(300)).max(10).optional(),
  })
  .strict();

/** A new document on an entity, with one empty paragraph to write in; the reader opens it in the editor. */
export function newDocument(
  svc: WikiService,
  slug: string,
  input: z.infer<typeof newDocumentSchema>,
): { document: string; name: string; revision: string; message: string } {
  const e = entityIn(svc, slug, input.entity);
  const name = input.name.trim();
  if (!name) throw new WikiError('INVALID', 'Give the document a title.');
  const taken = svc.db
    .prepare<[number], { name: string }>(
      "SELECT name FROM documents WHERE entity_id = ? AND deleted = 0 AND kind = 'entity'",
    )
    .all(e.id)
    .some((d) => normName(d.name) === normName(name));
  if (taken) throw new WikiError('INVALID', `${e.display_name} already has a document called “${name}”.`);
  const scope = (input.scope ?? []).map((s) => s.trim()).filter(Boolean);
  const r = applyOwner(
    svc,
    slug,
    [
      { op: 'create_document', ref: '$d', entity: e.uid, name, ...(scope.length ? { scope } : {}) },
      { op: 'insert_block', document: '$d', content: { type: 'paragraph', content: [] } },
    ],
    {},
    `Made the document “${name}” of ${e.display_name} in the reader`,
  );
  return { document: r.refs.$d!, name, revision: r.revision, message: saidSaved(r), ...looseNote(svc, r) };
}

// ---------------------------------------------------------------------------------------------- retiring a document

/** W4e (ADR 0132): the owner retires a document in the reader, after its preview. */
export const retireSchema = z
  .object({
    document: z.string().regex(/^d_[0-9a-z]{16}$/),
    redirect: z
      .string()
      .regex(/^[de]_[0-9a-z]{16}$/)
      .optional(),
    factsTo: z
      .string()
      .regex(/^d_[0-9a-z]{16}$/)
      .optional(),
    summary: z.string().max(300).optional(),
    /** R2.1 (ADR 0152): the version the reader read it at: refused, plainly, if it changed since. */
    version: z.number().int().positive().optional(),
  })
  .strict();

/** One owner revision retiring the document (Revert on Wiki review restores it). */
export function retireDocument(
  svc: WikiService,
  slug: string,
  input: z.infer<typeof retireSchema>,
): {
  revision: string;
  entity: string;
  message: string;
  findings: { uid: string; kind: string; text: string }[];
} {
  const p = svc.retirePreview(slug, input);
  const r = applyOwner(
    svc,
    slug,
    [
      {
        op: 'retire_document',
        document: input.document,
        ...(input.redirect ? { redirect: input.redirect } : {}),
        ...(input.factsTo ? { facts: { to: input.factsTo } } : {}),
      },
    ],
    input.version ? { [`document:${input.document}`]: input.version } : {},
    input.summary?.trim() || `Retired “${p.document.name}” of ${p.document.entity.name} in the reader`,
  );
  return {
    revision: r.revision,
    entity: p.document.entity.uid,
    findings: findingsOf(r),
    message: `Retired “${p.document.name}” as ${r.revision}: Revert on Wiki review restores it.`,
  };
}
