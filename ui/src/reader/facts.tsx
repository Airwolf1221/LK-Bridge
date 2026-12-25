/**
 * W4c.2 (ADR 0123): the owner's forms for facts and new pages, in the reader. Its own chunk, loaded when the owner first
 * edits a fact (reading stays as light as it was).
 *
 * - A fact's form follows its field: text, a name, a vocabulary value (suggested as the owner types; a new value is
 *   said, never refused), one of a list, a number, an entity (searched by any name it has had), or a date with its
 *   precision (typed in the world's calendar, said back in words, refused in words when it can't be read).
 * - Then the period (start and end, each a date or an event), the canon status (established; a necessary deduction,
 *   citing facts; explicitly unresolved, citing an unresolved point or recording one: W4c.6, ADR 0127), a note, and
 *   where it sits: the person or one life.
 * - Saving makes one owner revision on Wiki review (with Revert); the live checks run and what they find is said.
 *   A fact someone else changed while the form was open is shown beside the owner's, and neither is overwritten
 *   silently: "Save mine anyway" or "Take theirs".
 * - A new entity (type, name, the identity facts its type asks for, all optional), asked about close names first and
 *   never blocked; a new document on an entity (title and scope), opened straight in the editor.
 */
import { NAME_KINDS, type NameKind } from '../../../src/wiki/name-kind';
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { ApiError } from '../api';
import { useProjectApi } from '../project';
import { useRoute } from '../router';
import { useChanged, useUnsaved } from '../unsaved';
import { useGo, useReaderInfo, useReaderParams, useTabTitle, WLink } from './common';

/**
 * W4c.4 (ADR 0125): a form opens where the owner clicked, and is brought into view if it opened past the window's
 * edge, by the least scroll there is (the page doesn't jump when it is already in view). A callback ref, so once.
 */
function intoView(el: HTMLElement | null) {
  el?.scrollIntoView?.({ block: 'nearest' });
}

// ---------------------------------------------------------------------------------------------- the API

export type DateInput =
  | { kind: 'point'; text: string }
  | { kind: 'approximate'; text: string; amount: number; unit: 'years' | 'days' }
  | { kind: 'bounded'; from: string; to: string }
  | { kind: 'ongoing'; from: string; confirmedThrough: string }
  | { kind: 'span'; from: string; to: string }
  | { kind: 'event'; event: string }
  | { kind: 'relative'; after?: string[]; before?: string[] }
  | { kind: 'unknown_after'; exclusive?: true; text: string }
  | { kind: 'unknown'; by?: string };

interface FormDate {
  kind:
    | 'exact'
    | 'month'
    | 'year'
    | 'approximate'
    | 'bounded'
    | 'span'
    | 'ongoing'
    | 'event'
    | 'relative'
    | 'unknown';
  input: DateInput;
  words: string;
  events: { uid: string; name: string }[];
}

interface FieldInfo {
  key: string;
  label: string;
  kind: 'text' | 'entity' | 'date' | 'number' | 'enum' | 'recurring' | 'name';
  values?: string[];
  entityTypes?: string[];
  level: 'person' | 'incarnation' | 'any';
  vocabulary: boolean;
  roles?: string[];
  identity: boolean;
}

interface Level {
  uid: string;
  name: string;
  kind: 'entity' | 'person' | 'life';
  ordinal?: number;
}

type FormValue =
  | { text: string }
  | { entity: { uid: string; name: string; type: string } }
  | { date: FormDate }
  | { number: number }
  | { enum: string }
  | { recurring: string };

interface FactFormData {
  fact: string;
  version: number;
  subject: Level;
  levels: Level[];
  field: FieldInfo;
  value: FormValue;
  nameKind?: NameKind;
  role: string | null;
  start: FormDate | null;
  end: FormDate | null;
  status: 'established' | 'deduction' | 'unresolved';
  sources: { fact: string; words: string }[];
  point: { uid: string; text: string; open: boolean } | null;
  points: OpenPoint[];
  note: string | null;
  words: string;
}

/** W4c.6 (ADR 0127): an open unresolved point an unresolved fact may cite. */
interface OpenPoint {
  uid: string;
  text: string;
  entity: string;
}

interface Fields {
  entity: { uid: string; name: string; type: string; typeLabel: string };
  levels: Level[];
  fields: FieldInfo[];
  points?: OpenPoint[];
}

interface Choice {
  uid: string;
  name: string;
  type: string;
  typeLabel: string;
  matched: string;
  formerly: boolean;
  stub: boolean;
}

export interface Saved {
  revision: string;
  findings: { uid: string; kind: string; text: string }[];
  message: string;
  /** FB-146 (#272): places that still say the old value (“2 passages still say Jehet 20th”); the save stands. */
  looseEnds?: { note: string; href: string | null };
}

interface Conflict {
  fact: string;
  now: string | null;
  by: string | null;
}

/** The owner's edit API on the wiki. */
function useEditApi() {
  const api = useProjectApi();
  return useMemo(() => {
    const path = (p: string) => `/wiki/edit/${p}`;
    return {
      get: <T,>(p: string) => api.get<T>(path(p)),
      post: <T,>(p: string, body: unknown) => api.post<T>(path(p), body),
    };
  }, [api]);
}

const said = (e: unknown) => (e instanceof Error ? e.message : String(e));

function who(by: string | null): string {
  if (!by) return 'someone else';
  if (by === 'owner') return 'you, elsewhere';
  return by.startsWith('mcp:') ? `an agent (${by.slice(4)})` : by;
}

// ---------------------------------------------------------------------------------------------- dates

type Precision =
  | 'unknown_after'
  | 'none'
  | 'day'
  | 'month'
  | 'year'
  | 'approximate'
  | 'bounded'
  | 'span'
  | 'ongoing'
  | 'event'
  | 'relative'
  | 'unknown';

const PRECISIONS: { key: Precision; label: string }[] = [
  { key: 'day', label: 'A day' },
  { key: 'month', label: 'A month' },
  { key: 'year', label: 'A year' },
  { key: 'approximate', label: 'About (give or take)' },
  { key: 'bounded', label: 'Between two dates' },
  { key: 'ongoing', label: 'Ongoing, confirmed through' },
  { key: 'span', label: 'Lasting from–to' },
  { key: 'event', label: 'At an event' },
  { key: 'relative', label: 'Before or after events' },
  { key: 'unknown_after', label: 'Unknown after' },
  { key: 'unknown', label: 'Unknown' },
];

const PLACEHOLDER: Partial<Record<Precision, string>> = {
  day: 'e.g. Isar 3rd, 5A 910',
  month: 'e.g. Isar 5A 910',
  year: 'e.g. 5A 910',
  approximate: 'e.g. 5A 910',
};

/** A date the form holds: its precision, the input, and the events' names (to show what was chosen). */
interface DateState {
  precision: Precision;
  input: DateInput | null;
  names: Record<string, string>;
}

function precisionOf(d: FormDate | null): DateState {
  if (!d) return { precision: 'none', input: null, names: {} };
  const names = Object.fromEntries(d.events.map((e) => [e.uid, e.name]));
  const i = d.input;
  if (i.kind === 'point')
    return { precision: d.kind === 'exact' ? 'day' : d.kind === 'month' ? 'month' : 'year', input: i, names };
  return { precision: i.kind, input: i, names };
}

function blankInput(p: Precision, was: DateInput | null, end: boolean): DateInput | null {
  const text = was && 'text' in was ? was.text : was && 'from' in was ? was.from : '';
  switch (p) {
    case 'none':
      return null;
    case 'day':
    case 'month':
    case 'year':
      return { kind: 'point', text };
    case 'approximate':
      return { kind: 'approximate', text, amount: 1, unit: 'years' };
    case 'bounded':
      return { kind: 'bounded', from: text, to: '' };
    case 'ongoing':
      return { kind: 'ongoing', from: text, confirmedThrough: '' };
    case 'span':
      return { kind: 'span', from: text, to: '' };
    case 'event':
      return { kind: 'event', event: '' };
    case 'relative':
      return { kind: 'relative', after: [], before: [] };
    case 'unknown_after':
      return { kind: 'unknown_after', text, ...(end ? {} : { exclusive: true }) };
    case 'unknown':
      return { kind: 'unknown' };
  }
}

/** Whether there is anything to read yet (nothing is asked of a date not typed). */
function typed(i: DateInput): boolean {
  switch (i.kind) {
    case 'ongoing':
      return i.from.trim() !== '' && i.confirmedThrough.trim() !== '';
    case 'unknown_after':
    case 'point':
    case 'approximate':
      return i.text.trim() !== '';
    case 'bounded':
    case 'span':
      return i.from.trim() !== '' && i.to.trim() !== '';
    case 'event':
      return i.event !== '';
    case 'relative':
      return (i.after?.length ?? 0) + (i.before?.length ?? 0) > 0;
    case 'unknown':
      return true;
  }
}

/** How a date input reads: its words, or why it can't be read (asked of the server as the owner types). */
function useDateWords(input: DateInput | null): {
  words: string | null;
  problem: string | null;
  kind: string | null;
  busy: boolean;
} {
  const api = useEditApi();
  const [out, setOut] = useState<{ words: string | null; problem: string | null; kind: string | null }>({
    words: null,
    problem: null,
    kind: null,
  });
  const [busy, setBusy] = useState(false);
  const key = JSON.stringify(input);
  useEffect(() => {
    if (!input || !typed(input)) {
      setOut({ words: null, problem: null, kind: null });
      setBusy(false);
      return;
    }
    let live = true;
    setBusy(true);
    const t = setTimeout(() => {
      api
        .post<{ words: string; date: { kind: string } }>('date', { input })
        .then((r) => live && setOut({ words: r.words, problem: null, kind: r.date.kind }))
        .catch((e: unknown) => live && setOut({ words: null, problem: said(e), kind: null }))
        .finally(() => live && setBusy(false));
    }, 350);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [key, api]);
  return { ...out, busy };
}

/** A date with its precision, in the world's calendar, said back in words as it is typed. */
export function DateField({
  label,
  value,
  onChange,
  optional = true,
  focus = false,
  id,
}: {
  label: string;
  value: DateState;
  onChange: (d: DateState) => void;
  optional?: boolean;
  focus?: boolean;
  id: string;
}) {
  const read = useDateWords(value.input);
  // A point says its own precision: "Isar 5A 910" chosen as a year is read, and said, as a month.
  useEffect(() => {
    if (value.input?.kind !== 'point' || !read.kind) return;
    const p: Precision = read.kind === 'exact' ? 'day' : read.kind === 'month' ? 'month' : 'year';
    if (p !== value.precision) onChange({ ...value, precision: p });
  }, [read.kind, read.words]);
  const set = (input: DateInput | null, names = value.names) => onChange({ ...value, input, names });
  const i = value.input;
  return (
    <fieldset className="date-field" data-testid={`date-${id}`}>
      <legend>{label}</legend>
      <div className="row">
        <select
          autoFocus={focus}
          aria-label={`${label}: precision`}
          value={value.precision}
          onChange={(e) => {
            const p = e.target.value as Precision;
            onChange({ precision: p, input: blankInput(p, value.input, id === 'end'), names: value.names });
          }}
        >
          {optional && <option value="none">No date</option>}
          {PRECISIONS.filter((p) => p.key !== 'ongoing' || id === 'value').map((p) => (
            <option key={p.key} value={p.key}>
              {p.key === 'unknown_after' && id !== 'end' ? 'After a date' : p.label}
            </option>
          ))}
        </select>
        {i?.kind === 'point' && (
          <input
            aria-label={label}
            value={i.text}
            placeholder={PLACEHOLDER[value.precision]}
            onChange={(e) => set({ kind: 'point', text: e.target.value })}
          />
        )}
        {i?.kind === 'approximate' && (
          <>
            <input
              aria-label={`${label}: about`}
              value={i.text}
              placeholder={PLACEHOLDER.approximate}
              onChange={(e) => set({ ...i, text: e.target.value })}
            />
            <span className="muted small-text">give or take</span>
            <input
              aria-label={`${label}: give or take`}
              type="number"
              min={0}
              className="date-amount"
              value={i.amount}
              onChange={(e) => set({ ...i, amount: Math.max(0, Math.round(Number(e.target.value) || 0)) })}
            />
            <select
              aria-label={`${label}: unit`}
              value={i.unit}
              onChange={(e) => set({ ...i, unit: e.target.value === 'days' ? 'days' : 'years' })}
            >
              <option value="years">years</option>
              <option value="days">days</option>
            </select>
          </>
        )}
        {i?.kind === 'bounded' && (
          <>
            <input
              aria-label={`${label}: no earlier than`}
              value={i.from}
              placeholder="no earlier than"
              onChange={(e) => set({ ...i, from: e.target.value })}
            />
            <input
              aria-label={`${label}: no later than`}
              value={i.to}
              placeholder="no later than"
              onChange={(e) => set({ ...i, to: e.target.value })}
            />
          </>
        )}
        {(i?.kind === 'span' || i?.kind === 'ongoing') && (
          <>
            <input
              aria-label={`${label}: from`}
              value={i.from}
              placeholder="from"
              onChange={(e) => set({ ...i, from: e.target.value })}
            />
            <input
              aria-label={`${label}: ${i.kind === 'ongoing' ? 'confirmed through' : 'to (included)'}`}
              value={i.kind === 'ongoing' ? i.confirmedThrough : i.to}
              placeholder={i.kind === 'ongoing' ? 'confirmed through' : 'to (included)'}
              onChange={(e) =>
                set(
                  i.kind === 'ongoing'
                    ? { ...i, confirmedThrough: e.target.value }
                    : { ...i, to: e.target.value },
                )
              }
            />
          </>
        )}
        {i?.kind === 'unknown_after' && (
          <label>
            {i.exclusive || id !== 'end' ? 'After' : 'Last known to hold on'}{' '}
            <input
              aria-label={label + (id === 'end' ? ' (last known date)' : ' (after)')}
              value={i.text}
              onChange={(e) => set({ ...i, text: e.target.value })}
            />
          </label>
        )}
        {i?.kind === 'unknown' && (
          <input
            aria-label={`${label}: no later than (optional)`}
            value={i.by ?? ''}
            placeholder="no later than (optional)"
            onChange={(e) =>
              set(e.target.value ? { kind: 'unknown', by: e.target.value } : { kind: 'unknown' })
            }
          />
        )}
      </div>
      {i?.kind === 'event' && (
        <EntityPicker
          label={`${label}: the event`}
          types={['event']}
          value={i.event ? { uid: i.event, name: value.names[i.event] ?? i.event } : null}
          onChange={(c) =>
            set({ kind: 'event', event: c?.uid ?? '' }, c ? { ...value.names, [c.uid]: c.name } : value.names)
          }
        />
      )}
      {i?.kind === 'relative' && (
        <>
          <EventList
            label="After"
            uids={i.after ?? []}
            names={value.names}
            onChange={(after, names) => set({ ...i, after }, names)}
          />
          <EventList
            label="Before"
            uids={i.before ?? []}
            names={value.names}
            onChange={(before, names) => set({ ...i, before }, names)}
          />
        </>
      )}
      {i && (
        <p className="small-text date-read" role="status" aria-live="polite" data-testid={`date-${id}-words`}>
          {read.problem ? (
            <span className="date-problem">{read.problem}</span>
          ) : read.words ? (
            <>
              Reads as <strong>{read.words}</strong>
            </>
          ) : read.busy ? (
            <span className="muted">Reading…</span>
          ) : null}
        </p>
      )}
    </fieldset>
  );
}

function EventList({
  label,
  uids,
  names,
  onChange,
}: {
  label: string;
  uids: string[];
  names: Record<string, string>;
  onChange: (uids: string[], names: Record<string, string>) => void;
}) {
  return (
    <div className="event-list">
      <span className="small-text">{label}:</span>{' '}
      {uids.map((u) => (
        <span key={u} className="chip">
          {names[u] ?? u}{' '}
          <button
            type="button"
            className="link-button small-text"
            aria-label={`Remove ${names[u] ?? u}`}
            onClick={() =>
              onChange(
                uids.filter((x) => x !== u),
                names,
              )
            }
          >
            ×
          </button>
        </span>
      ))}
      <EntityPicker
        label={`${label}: add an event`}
        types={['event']}
        value={null}
        onChange={(c) =>
          c && !uids.includes(c.uid) && onChange([...uids, c.uid], { ...names, [c.uid]: c.name })
        }
      />
    </div>
  );
}

// ---------------------------------------------------------------------------------------------- pickers

/** An entity, searched by any name it has had (earlier names said so). */
export function EntityPicker({
  label,
  types,
  value,
  onChange,
  autoFocus,
}: {
  label: string;
  types?: string[] | undefined;
  value: { uid: string; name: string } | null;
  onChange: (c: { uid: string; name: string; type?: string } | null) => void;
  autoFocus?: boolean | undefined;
}) {
  const api = useEditApi();
  const [q, setQ] = useState('');
  const [choices, setChoices] = useState<Choice[]>([]);
  const [active, setActive] = useState(0);
  const one = types?.length === 1 ? types[0] : undefined;
  useEffect(() => {
    const t = q.trim();
    if (!t) {
      setChoices([]);
      return;
    }
    let live = true;
    const h = setTimeout(() => {
      api
        .get<{ choices: Choice[] }>(`mentions?q=${encodeURIComponent(t)}${one ? `&type=${one}` : ''}`)
        .then((r) => {
          if (!live) return;
          setChoices(types && types.length > 1 ? r.choices.filter((c) => types.includes(c.type)) : r.choices);
          setActive(0);
        })
        .catch(() => live && setChoices([]));
    }, 200);
    return () => {
      live = false;
      clearTimeout(h);
    };
  }, [q, api, one, types]);
  if (value)
    return (
      <span className="picked">
        <strong>{value.name}</strong>{' '}
        <button type="button" className="link-button small-text" onClick={() => onChange(null)}>
          Change
        </button>
      </span>
    );
  const pick = (c: Choice) => {
    onChange({ uid: c.uid, name: c.name, type: c.type });
    setQ('');
    setChoices([]);
  };
  return (
    <span className="picker">
      <input
        aria-label={label}
        role="combobox"
        aria-expanded={choices.length > 0}
        aria-autocomplete="list"
        placeholder={one === 'event' ? 'Search for an event' : 'Search by any name'}
        value={q}
        autoFocus={autoFocus}
        onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => {
          if (!choices.length) return;
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            setActive((active + 1) % choices.length);
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setActive((active - 1 + choices.length) % choices.length);
          } else if (e.key === 'Enter') {
            e.preventDefault();
            pick(choices[active]!);
          } else if (e.key === 'Escape') setChoices([]);
        }}
      />
      {choices.length > 0 && (
        <ul className="editor-suggest picker-list" role="listbox" aria-label={label}>
          {choices.map((c, i) => (
            <li
              key={c.uid}
              role="option"
              aria-selected={i === active}
              className={i === active ? 'on' : ''}
              onMouseDown={(e) => {
                e.preventDefault();
                pick(c);
              }}
            >
              <span>{c.name}</span>{' '}
              {c.formerly && <span className="muted small-text">formerly {c.matched}</span>}{' '}
              <span className="muted small-text">
                {c.typeLabel}
                {c.stub ? ' · stub' : ''}
              </span>
            </li>
          ))}
        </ul>
      )}
    </span>
  );
}

/** A vocabulary's value: the values in use suggested as the owner types; a new one is said, never refused. */
function VocabularyInput({
  property,
  label,
  value,
  onChange,
}: {
  property: string;
  label: string;
  value: string;
  onChange: (v: string) => void;
}) {
  const api = useEditApi();
  const [values, setValues] = useState<{ value: string; uses: number }[] | null>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    let live = true;
    const h = setTimeout(() => {
      api
        .get<{ values: { value: string; uses: number }[] }>(
          `vocabulary?property=${encodeURIComponent(property)}&q=${encodeURIComponent(value.trim())}`,
        )
        .then((r) => live && setValues(r.values))
        .catch(() => live && setValues([]));
    }, 200);
    return () => {
      live = false;
      clearTimeout(h);
    };
  }, [api, property, value]);
  const norm = (s: string) => s.trim().toLowerCase();
  const known = values?.some((v) => norm(v.value) === norm(value)) ?? true;
  const list = (values ?? []).filter((v) => norm(v.value) !== norm(value));
  return (
    <div className="picker">
      <input
        aria-label={label}
        value={value}
        onChange={(e) => {
          onChange(e.target.value);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
      />
      {open && list.length > 0 && (
        <ul className="editor-suggest picker-list" role="listbox" aria-label={`${label}: values in use`}>
          {list.map((v, i) => (
            <li
              key={`${i}:${v.value}`}
              role="option"
              aria-selected={false}
              onMouseDown={(e) => {
                e.preventDefault();
                onChange(v.value);
                setOpen(false);
              }}
            >
              {v.value} <span className="muted small-text">({v.uses})</span>
            </li>
          ))}
        </ul>
      )}
      {value.trim() && values !== null && !known && (
        <p className="small-text muted" data-testid="new-value">
          “{value.trim()}” is new to the wiki: it will be saved as you typed it.
        </p>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------- values

type ValueState =
  | { kind: 'text'; text: string }
  | { kind: 'entity'; entity: { uid: string; name: string } | null }
  | { kind: 'date'; date: DateState }
  | { kind: 'number'; number: string }
  | { kind: 'enum'; value: string }
  | { kind: 'recurring'; words: string };

function valueState(field: FieldInfo, v: FormValue | null): ValueState {
  switch (field.kind) {
    case 'text':
    case 'name':
      return { kind: 'text', text: v && 'text' in v ? v.text : '' };
    case 'entity':
      return { kind: 'entity', entity: v && 'entity' in v ? v.entity : null };
    case 'date':
      return { kind: 'date', date: precisionOf(v && 'date' in v ? v.date : null) };
    case 'number':
      return { kind: 'number', number: v && 'number' in v ? String(v.number) : '' };
    case 'enum':
      return { kind: 'enum', value: v && 'enum' in v ? v.enum : (field.values?.[0] ?? '') };
    case 'recurring':
      return { kind: 'recurring', words: v && 'recurring' in v ? v.recurring : '' };
  }
}

function valueInput(v: ValueState): unknown {
  switch (v.kind) {
    case 'text':
      return { text: v.text };
    case 'entity':
      return v.entity ? { entity: v.entity.uid } : undefined;
    case 'date':
      return v.date.input ? { date: v.date.input } : undefined;
    case 'number':
      return v.number.trim() === '' || Number.isNaN(Number(v.number))
        ? undefined
        : { number: Number(v.number) };
    case 'enum':
      return { enum: v.value };
    case 'recurring':
      return v.words.trim() ? { recurring: v.words.trim() } : undefined;
  }
}

function ValueField({
  field,
  value,
  onChange,
  autoFocus,
}: {
  field: FieldInfo;
  value: ValueState;
  onChange: (v: ValueState) => void;
  autoFocus?: boolean | undefined;
}) {
  const label = field.label;
  switch (value.kind) {
    case 'text':
      return field.vocabulary ? (
        <VocabularyInput
          property={field.key}
          label={label}
          value={value.text}
          onChange={(text) => onChange({ kind: 'text', text })}
        />
      ) : value.text.length > 80 || field.key === 'description' ? (
        <textarea
          aria-label={label}
          value={value.text}
          onChange={(e) => onChange({ kind: 'text', text: e.target.value })}
        />
      ) : (
        <input
          aria-label={label}
          className="fact-text"
          value={value.text}
          autoFocus={autoFocus}
          onChange={(e) => onChange({ kind: 'text', text: e.target.value })}
        />
      );
    case 'entity':
      return (
        <EntityPicker
          label={label}
          types={field.entityTypes}
          value={value.entity}
          autoFocus={autoFocus}
          onChange={(c) => onChange({ kind: 'entity', entity: c ? { uid: c.uid, name: c.name } : null })}
        />
      );
    case 'date':
      return (
        <DateField
          id="value"
          label={label}
          optional={false}
          value={value.date}
          onChange={(date) => onChange({ kind: 'date', date })}
        />
      );
    case 'number':
      return (
        <input
          aria-label={label}
          type="number"
          value={value.number}
          onChange={(e) => onChange({ kind: 'number', number: e.target.value })}
        />
      );
    case 'enum':
      return (
        <select
          aria-label={label}
          value={value.value}
          onChange={(e) => onChange({ kind: 'enum', value: e.target.value })}
        >
          {(field.values ?? []).map((v) => (
            <option key={v} value={v}>
              {v.replace(/_/g, ' ')}
            </option>
          ))}
        </select>
      );
    case 'recurring':
      return (
        <input
          aria-label={label}
          placeholder="every year on Azah 16th; every week on Naelia, 08:00–20:00"
          value={value.words}
          onChange={(e) => onChange({ kind: 'recurring', words: e.target.value })}
        />
      );
  }
}

// ---------------------------------------------------------------------------------------------- a fact's form

/** What the form edits: a fact (by uid), or a new fact on an entity (a field chosen or offered). */
export type FactTarget =
  { fact: string } | { entity: string; property?: string; role?: string; fixed?: boolean; title?: string };

function levelWords(l: Level): string {
  if (l.kind === 'person') return `${l.name} (the person, every life)`;
  if (l.kind === 'life') return `${l.name} (one life${l.ordinal ? `, the ${ordinal(l.ordinal)}` : ''})`;
  return l.name;
}

function ordinal(n: number): string {
  const s = n % 100 >= 11 && n % 100 <= 13 ? 'th' : (['th', 'st', 'nd', 'rd'][n % 10] ?? 'th');
  return `${n}${n % 10 > 3 ? 'th' : s}`;
}

/** The levels a field may sit at (a person-level field is not offered on a life, and an incarnation's not on the person). */
function levelsFor(levels: Level[], field: FieldInfo | undefined): Level[] {
  if (!field) return levels;
  if (field.level === 'person') return levels.filter((l) => l.kind !== 'life');
  if (field.level === 'incarnation') return levels.filter((l) => l.kind !== 'person');
  return levels;
}

type FactAction = 'edit' | 'end' | 'retract';
export function FactForm({
  target,
  onDone,
  action = 'edit',
}: {
  action?: FactAction;
  target: FactTarget;
  onDone: (saved: Saved | null) => void;
}) {
  const api = useEditApi();
  const { asOf } = useReaderParams();
  const [form, setForm] = useState<FactFormData | null>(null);
  const [fields, setFields] = useState<Fields | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const existing = 'fact' in target ? target.fact : null;
  // R1.1 (ADR 0151): read once for each target (its value, not the object a parent makes afresh at each render: a
  // re-render of the page must never read the fact again under the owner's typing).
  const targetKey = JSON.stringify(target);

  useEffect(() => {
    let live = true;
    setLoadError(null);
    const p = existing
      ? api.get<FactFormData>(`fact?uid=${encodeURIComponent(existing)}`).then((f) => live && setForm(f))
      : api
          .get<Fields>(`fields?entity=${encodeURIComponent((target as { entity: string }).entity)}`)
          .then((f) => live && setFields(f));
    p.catch((e: unknown) => live && setLoadError(said(e)));
    return () => {
      live = false;
    };
    // `targetKey` stands for `target`.
  }, [api, existing, targetKey]);

  if (loadError)
    return (
      <div className="fact-editor note note-bad" role="alert">
        {loadError}{' '}
        <button type="button" className="link-button" onClick={() => onDone(null)}>
          Close
        </button>
      </div>
    );
  if (existing ? !form : !fields)
    return <div className="fact-editor muted small-text">Opening the fact…</div>;
  return form ? (
    <FactFields
      action={action}
      key={`${form.fact}-${form.version}`}
      form={form}
      onDone={onDone}
      reload={setForm}
    />
  ) : (
    <FactFields
      fields={fields!}
      initial={target as Extract<FactTarget, { entity: string }>}
      asOf={asOf}
      onDone={onDone}
      reload={setForm}
    />
  );
}

function FactFields({
  action,
  form,
  fields,
  initial,
  asOf,
  onDone,
  reload,
}: {
  action?: FactAction;
  form?: FactFormData;
  fields?: Fields;
  initial?: Extract<FactTarget, { entity: string }>;
  asOf?: string | null;
  onDone: (saved: Saved | null) => void;
  reload: (f: FactFormData) => void;
}) {
  const api = useEditApi();
  const levels = form ? form.levels : fields!.levels;
  // A name is offered last: a new name from a date has its own form ("A new name from a date").
  const all = fields?.fields ?? [];
  const choosable = [...all.filter((f) => f.kind !== 'name'), ...all.filter((f) => f.kind === 'name')].filter(
    (f) => !initial?.property || f.key === initial.property,
  );
  const [property, setProperty] = useState(form?.field.key ?? initial?.property ?? choosable[0]?.key ?? '');
  const field = form?.field ?? choosable.find((f) => f.key === property);
  const startLevel =
    form?.subject.uid ??
    (levelsFor(levels, field).find((l) => l.uid === fields?.entity.uid) ?? levelsFor(levels, field)[0])
      ?.uid ??
    '';
  const [level, setLevel] = useState(startLevel);
  const [value, setValue] = useState<ValueState | null>(() =>
    field ? valueState(field, form?.value ?? null) : null,
  );
  const [nameKind, setNameKind] = useState<string>(form?.nameKind ?? '');
  const [role, setRole] = useState<string>(form?.role ?? initial?.role ?? '');
  const [start, setStart] = useState<DateState>(() => precisionOf(form?.start ?? null));
  const [end, setEnd] = useState<DateState>(() => precisionOf(form?.end ?? null));
  const [status, setStatus] = useState<FactFormData['status']>(form?.status ?? 'established');
  const [sources, setSources] = useState<{ fact: string; words: string }[]>(form?.sources ?? []);
  // W4c.6 (ADR 0127): the point an unresolved fact cites: its own, another open one of its levels, or a new one.
  const pointOptions = useMemo(() => {
    const own = form?.point ? [{ uid: form.point.uid, text: form.point.text, entity: '' }] : [];
    const open = (form ? form.points : (fields?.points ?? [])).filter((p) => p.uid !== form?.point?.uid);
    return [...own, ...open];
  }, [form, fields]);
  const [pointChoice, setPointChoice] = useState<string>(form?.point?.uid ?? 'new');
  const [pointText, setPointText] = useState('');
  const [note, setNote] = useState(form?.note ?? '');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [conflict, setConflict] = useState<Conflict[] | null>(null);
  const [confirmRetract, setConfirmRetract] = useState(action === 'retract');
  // DASH-2: leaving with the fact half-made asks first.
  const { changed } = useChanged([
    property,
    level,
    value,
    nameKind,
    role,
    start,
    end,
    status,
    sources,
    pointChoice,
    pointText,
    note,
  ]);
  useUnsaved(changed ? 'This fact is not saved. Leave anyway?' : null);

  useEffect(() => {
    if (form || !field) return;
    setValue(valueState(field, null));
    const ok = levelsFor(levels, field);
    if (!ok.some((l) => l.uid === level)) setLevel(ok[0]?.uid ?? '');
  }, [property]);

  if (!field || !value)
    return (
      <div className="fact-editor note" role="note">
        A {fields?.entity.typeLabel.toLowerCase() ?? 'page'} has no field to add here.{' '}
        <button type="button" className="link-button" onClick={() => onDone(null)}>
          Close
        </button>
      </div>
    );

  const allowed = levelsFor(levels, field);
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

  const change = (force = false): Record<string, unknown> | string => {
    const v = valueInput(value);
    if (v === undefined) return `Give the ${field.label.toLowerCase()}.`;
    const c: Record<string, unknown> = {};
    if (form) {
      c.fact = form.fact;
      if (!force) c.version = form.version;
      if (level !== form.subject.uid) c.subject = level;
      if (!same(v, valueInput(valueState(field, form.value)))) c.value = v;
      if (field.key === 'name' && nameKind !== (form.nameKind ?? '')) c.nameKind = nameKind || null;
      if ((role || null) !== form.role) c.role = role || null;
      if (!same(start.input, form.start?.input ?? null)) c.start = start.input;
      if (!same(end.input, form.end?.input ?? null)) c.end = end.input;
      if (status !== form.status) c.status = status;
      if (
        status === 'deduction' &&
        !same(
          sources.map((s) => s.fact),
          form.sources.map((s) => s.fact),
        )
      )
        c.sources = sources.map((s) => s.fact);
      if ((note.trim() || null) !== form.note) c.note = note.trim() || null;
    } else {
      c.subject = level;
      c.property = field.key;
      c.value = v;
      if (field.key === 'name' && nameKind) c.nameKind = nameKind;
      if (role) c.role = role;
      if (start.input) c.start = start.input;
      if (end.input) c.end = end.input;
      c.status = status;
      if (status === 'deduction') c.sources = sources.map((s) => s.fact);
      if (note.trim()) c.note = note.trim();
    }
    if (status === 'deduction' && c.status !== undefined) c.sources = sources.map((s) => s.fact);
    if (status === 'unresolved') {
      if (pointChoice === 'new') {
        if (pointText.trim()) c.pointText = pointText.trim();
      } else if (pointChoice !== form?.point?.uid) c.point = pointChoice;
    }
    return c;
  };

  const send = async (body: Record<string, unknown>) => {
    setBusy(true);
    setProblem(null);
    try {
      const r = await api.post<Saved>('facts', { changes: [body] });
      onDone(r);
    } catch (e) {
      if (e instanceof ApiError && e.code === 'FACT_CONFLICT')
        setConflict((e.extra.conflicts as Conflict[]) ?? []);
      else setProblem(said(e));
    } finally {
      setBusy(false);
    }
  };

  const save = (e?: FormEvent, force = false) => {
    e?.preventDefault();
    const c = change(force);
    if (typeof c === 'string') {
      setProblem(c);
      return;
    }
    if (form && Object.keys(c).filter((k) => k !== 'fact' && k !== 'version').length === 0) {
      onDone(null);
      return;
    }
    void send(c);
  };

  const retract = () => void send({ fact: form!.fact, version: form!.version, retract: true });

  const takeTheirs = async () => {
    setBusy(true);
    try {
      reload(await api.get<FactFormData>(`fact?uid=${encodeURIComponent(form!.fact)}`));
    } catch (e) {
      setProblem(said(e));
    } finally {
      setBusy(false);
    }
  };

  const title = form ? `Edit: ${form.words}` : (initial?.title ?? `Add a fact to ${fields!.entity.name}`);
  return (
    <form
      ref={intoView}
      className="fact-editor"
      onSubmit={(e) => save(e)}
      aria-label={title}
      data-testid="fact-editor"
    >
      <p className="fact-editor-title">
        <strong>{title}</strong>
      </p>
      {form && asOf && (
        <p className="muted small-text">
          You are editing the fact shown as of {asOf}: this record, with its own period, not a new one from
          that date.
        </p>
      )}
      {!form && asOf && (
        <p className="muted small-text" data-testid="own-period">
          The reader is set to {asOf}, but a new fact keeps its own period: give it below (or leave it
          undated).
        </p>
      )}

      {!form && !initial?.fixed && choosable.length > 1 && (
        <>
          <label htmlFor="fact-field">Field</label>
          <select id="fact-field" value={property} onChange={(e) => setProperty(e.target.value)}>
            {choosable.map((f) => (
              <option key={f.key} value={f.key}>
                {f.label}
              </option>
            ))}
          </select>
        </>
      )}

      {allowed.length > 1 && (
        <>
          <label htmlFor="fact-level">It holds for</label>
          <select
            id="fact-level"
            value={level}
            onChange={(e) => setLevel(e.target.value)}
            data-testid="fact-level"
          >
            {allowed.map((l) => (
              <option key={l.uid} value={l.uid}>
                {levelWords(l)}
              </option>
            ))}
          </select>
          {form && level !== form.subject.uid && (
            <p className="muted small-text">Saving moves it: it is retracted where it was and made here.</p>
          )}
        </>
      )}
      {allowed.length === 1 && levels.length > 1 && (
        <p className="muted small-text">It holds for {levelWords(allowed[0]!)}.</p>
      )}

      {value.kind !== 'date' && <label>{field.label}</label>}
      <ValueField field={field} value={value} onChange={setValue} autoFocus />

      {field.key === 'name' && <NameKindField value={nameKind} onChange={setNameKind} />}
      {(field.roles?.length || role) && (
        <>
          <label htmlFor="fact-role">Role</label>
          {field.roles?.length ? (
            <select id="fact-role" value={role} onChange={(e) => setRole(e.target.value)}>
              <option value="">(none)</option>
              {field.roles.map((r) => (
                <option key={r} value={r}>
                  {r.replace(/_/g, ' ')}
                </option>
              ))}
            </select>
          ) : (
            <input id="fact-role" value={role} onChange={(e) => setRole(e.target.value)} />
          )}
        </>
      )}

      <div className="fact-period">
        <DateField id="start" label="From" value={start} onChange={setStart} />
        <DateField id="end" focus={action === 'end'} label="Until" value={end} onChange={setEnd} />
      </div>

      <fieldset className="fact-status">
        <legend>Canon</legend>
        {(
          [
            ['established', 'Established'],
            ['deduction', 'Necessary deduction (cites the facts it follows from)'],
            ['unresolved', 'Explicitly unresolved (cites what is not established)'],
          ] as const
        ).map(([k, l]) => (
          <label key={k} className="inline">
            <input type="radio" name="fact-status" checked={status === k} onChange={() => setStatus(k)} /> {l}
          </label>
        ))}
      </fieldset>
      {status === 'deduction' && (
        <SourcesPicker
          entity={form?.subject.uid ?? fields!.entity.uid}
          value={sources}
          onChange={setSources}
        />
      )}
      {status === 'unresolved' && (
        <>
          {pointOptions.length > 0 && (
            <>
              <label htmlFor="fact-point">Its unresolved point</label>
              <select id="fact-point" value={pointChoice} onChange={(e) => setPointChoice(e.target.value)}>
                {pointOptions.map((p) => (
                  <option key={p.uid} value={p.uid}>
                    {p.text.length > 90 ? `${p.text.slice(0, 89)}…` : p.text}
                    {p.uid === form?.point?.uid && !form.point.open ? ' (settled)' : ''}
                  </option>
                ))}
                <option value="new">A new point…</option>
              </select>
            </>
          )}
          {pointChoice === 'new' && (
            <>
              <label htmlFor="fact-point-text">What is not established?</label>
              <textarea
                id="fact-point-text"
                value={pointText}
                onChange={(e) => setPointText(e.target.value)}
                placeholder="Saving records this on the entity’s Unresolved tab. It is not a question for you."
              />
            </>
          )}
        </>
      )}

      <label htmlFor="fact-note">Note</label>
      <input id="fact-note" value={note} onChange={(e) => setNote(e.target.value)} className="fact-text" />

      {problem && (
        <p className="note note-bad" role="alert">
          {problem}
        </p>
      )}
      {conflict && (
        <div className="note note-warn" role="alert" data-testid="fact-conflict">
          <p>Someone else changed this fact while you had it open. Nothing was saved.</p>
          <ul className="plain-list">
            {conflict.map((c) => (
              <li key={c.fact}>
                Theirs, by {who(c.by)}: <strong>{c.now ?? 'retracted'}</strong>
              </li>
            ))}
          </ul>
          <p className="row">
            <button type="button" disabled={busy} onClick={() => save(undefined, true)}>
              Save mine anyway
            </button>
            <button type="button" disabled={busy} onClick={() => void takeTheirs()}>
              Take theirs
            </button>
          </p>
        </div>
      )}
      <p className="row fact-actions">
        <button type="submit" className="primary" disabled={busy}>
          {busy ? 'Saving…' : 'Save'}
        </button>
        <button type="button" disabled={busy} onClick={() => onDone(null)}>
          Cancel
        </button>
        {form &&
          (confirmRetract ? (
            <span className="row">
              <span className="small-text">
                Retract it? It stays in the history, and Revert brings it back.
              </span>
              <button
                type="button"
                className="danger"
                autoFocus={action === 'retract'}
                disabled={busy}
                onClick={retract}
              >
                Retract
              </button>
              <button type="button" disabled={busy} onClick={() => setConfirmRetract(false)}>
                Keep it
              </button>
            </span>
          ) : (
            <button
              type="button"
              className="link-button"
              disabled={busy}
              onClick={() => setConfirmRetract(true)}
            >
              Retract this fact
            </button>
          ))}
      </p>
    </form>
  );
}

/** A deduction's sources: facts, chosen from an entity's (its own first; any other entity searched). */
function SourcesPicker({
  entity,
  value,
  onChange,
}: {
  entity: string;
  value: { fact: string; words: string }[];
  onChange: (v: { fact: string; words: string }[]) => void;
}) {
  const api = useEditApi();
  const [of, setOf] = useState<{ uid: string; name: string } | null>({ uid: entity, name: 'its own facts' });
  const [facts, setFacts] = useState<{ fact: string; value: string; label: string; status: string }[] | null>(
    null,
  );
  useEffect(() => {
    if (!of) {
      setFacts(null);
      return;
    }
    let live = true;
    api
      .get<{ facts: { fact: string; value: string; label: string; status: string }[] }>(
        `facts?entity=${encodeURIComponent(of.uid)}`,
      )
      .then((r) => live && setFacts(r.facts))
      .catch(() => live && setFacts([]));
    return () => {
      live = false;
    };
  }, [api, of]);
  const chosen = new Set(value.map((s) => s.fact));
  return (
    <div className="sources" data-testid="sources">
      <p className="small-text">It follows from:</p>
      {value.length === 0 ? (
        <p className="muted small-text">No fact chosen yet.</p>
      ) : (
        <ul className="plain-list">
          {value.map((s) => (
            <li key={s.fact} className="small-text">
              {s.words}{' '}
              <button
                type="button"
                className="link-button"
                onClick={() => onChange(value.filter((x) => x.fact !== s.fact))}
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}
      <p className="small-text">
        Facts of{' '}
        <EntityPicker
          label="Facts of"
          value={of}
          onChange={(c) => setOf(c ? { uid: c.uid, name: c.name } : null)}
        />
      </p>
      {facts && (
        <ul className="plain-list editor-facts">
          {facts
            .filter((f) => !chosen.has(f.fact))
            .map((f) => (
              <li key={f.fact}>
                <button
                  type="button"
                  className="link-button"
                  onClick={() => onChange([...value, { fact: f.fact, words: `${f.label}: ${f.value}` }])}
                >
                  <span className="muted small-text">{f.label}:</span> {f.value}
                </button>
              </li>
            ))}
        </ul>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------- names, links

/** A new name from a date: the name in use ends there, and nothing earlier is rewritten. */
function NameKindField({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <label>
      Name kind
      <select value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">Unspecified</option>
        {NAME_KINDS.map((k) => (
          <option key={k} value={k}>
            {k}
          </option>
        ))}
      </select>
    </label>
  );
}

export function RenameForm({
  entity,
  name,
  possessive = 'its',
  undated,
  onDone,
}: {
  entity: string;
  name: string;
  /** W4f (ADR 0135): the entity's possessive pronoun (her, his, their, its). */
  possessive?: string;
  /**
   * W4g.2 (FB-055), FB-144: an image's or an event's catalogue title: no date, and the old title kept as an alias.
   */
  undated?: 'image' | 'event' | undefined;
  onDone: (s: Saved | null) => void;
}) {
  const api = useEditApi();
  const [next, setNext] = useState('');
  const [nameKind, setNameKind] = useState('');
  const [from, setFrom] = useState<DateState>({
    precision: 'year',
    input: { kind: 'point', text: '' },
    names: {},
  });
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** FB-148: a title refused for holding the artist: the title without it, and the artist for the credits. */
  const [move, setMove] = useState<{ title: string; artist?: string } | null>(null);
  // DASH-2: leaving with a new name typed asks first.
  useUnsaved(next.trim() ? 'The new name is not saved. Leave anyway?' : null);
  const send = async (name: string, artist?: string) => {
    setBusy(true);
    setMove(null);
    try {
      onDone(
        await api.post<Saved>('rename', {
          entity,
          name,
          ...(nameKind ? { nameKind } : {}),
          ...(undated ? {} : { from: from.input }),
          ...(artist ? { artist } : {}),
        }),
      );
    } catch (err) {
      setProblem(said(err));
      const d =
        err instanceof ApiError && err.code === 'ARTIST_IN_TITLE'
          ? (err.extra.details as { suggestedTitle?: string; artist?: string } | undefined)
          : undefined;
      if (d?.suggestedTitle) setMove({ title: d.suggestedTitle, ...(d.artist ? { artist: d.artist } : {}) });
    } finally {
      setBusy(false);
    }
  };
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!next.trim()) return setProblem('Give the new name.');
    if (!undated && !from.input) return setProblem('Say from when it is so called.');
    await send(next.trim());
  };
  return (
    <form
      ref={intoView}
      className="fact-editor"
      onSubmit={(e) => void submit(e)}
      aria-label={`A new name for ${name}`}
    >
      <p className="fact-editor-title">
        <strong>A new name for {name}</strong>
      </p>
      <p className="muted small-text">
        {undated
          ? `An ${undated === 'event' ? 'event’s title' : 'image’s name'} is a catalogue title: the new one has no date, and “${name}” is kept as another name it is found by.`
          : `“${name}” stays ${possessive} name until then; passages written earlier keep their words.`}
      </p>
      <label htmlFor="rename-name">{undated ? 'New title' : 'New name'}</label>
      <input
        id="rename-name"
        className="fact-text"
        value={next}
        autoFocus
        onChange={(e) => setNext(e.target.value)}
      />
      {!undated && <NameKindField value={nameKind} onChange={setNameKind} />}
      {!undated && (
        <DateField id="rename-from" label="From" optional={false} value={from} onChange={setFrom} />
      )}
      {problem && (
        <p className="note note-bad" role="alert">
          {problem}
        </p>
      )}
      {move && (
        <p className="row small-text" data-testid="move-to-credits">
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              setNext(move.title);
              void send(move.title, move.artist);
            }}
          >
            {move.artist ? 'Move it to the credits' : 'Leave it out'}
          </button>
          <span className="muted">
            Titled “{move.title}”{move.artist ? `, with ${move.artist} in its credits` : ''}.
          </span>
        </p>
      )}
      <p className="row fact-actions">
        <button type="submit" className="primary" disabled={busy}>
          {busy ? 'Saving…' : 'Save the name'}
        </button>
        <button type="button" onClick={() => onDone(null)}>
          Cancel
        </button>
      </p>
    </form>
  );
}

/** Adds a sidebar link: a dependency or a related source (an entity, or one of its documents). */
export function LinkForm({ entity, onDone }: { entity: string; onDone: (s: Saved | null) => void }) {
  const api = useEditApi();
  const [rel, setRel] = useState<'depends_on' | 'related'>('depends_on');
  const [to, setTo] = useState<{ uid: string; name: string } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // DASH-2: leaving with a link chosen but not saved asks first.
  useUnsaved(to ? 'The link is not saved. Leave anyway?' : null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!to) return setProblem('Choose what it links to.');
    setBusy(true);
    try {
      onDone(await api.post<Saved>('link', { entity, rel, to: to.uid }));
    } catch (err) {
      setProblem(said(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form ref={intoView} className="fact-editor" onSubmit={(e) => void submit(e)} aria-label="Add a link">
      <label htmlFor="link-rel">Kind</label>
      <select
        id="link-rel"
        value={rel}
        onChange={(e) => setRel(e.target.value === 'related' ? 'related' : 'depends_on')}
      >
        <option value="depends_on">Depends on</option>
        <option value="related">Related</option>
      </select>
      <label>To</label>
      <EntityPicker
        label="Link to"
        value={to}
        onChange={(c) => setTo(c ? { uid: c.uid, name: c.name } : null)}
        autoFocus
      />
      {problem && (
        <p className="note note-bad" role="alert">
          {problem}
        </p>
      )}
      <p className="row fact-actions">
        <button type="submit" className="primary" disabled={busy}>
          Add the link
        </button>
        <button type="button" onClick={() => onDone(null)}>
          Cancel
        </button>
      </p>
    </form>
  );
}

/** Removes a sidebar link, as a revision of its own. */
export function RemoveLinkButton({
  entity,
  link,
  name,
  onDone,
}: {
  entity: string;
  link: { rel: 'depends_on' | 'related'; to?: string; document?: string };
  name: string;
  onDone: (s: Saved | null, problem?: string) => void;
}) {
  const api = useEditApi();
  const [busy, setBusy] = useState(false);
  return (
    <button
      type="button"
      className="link-button small-text"
      disabled={busy}
      aria-label={`Remove the link to ${name}`}
      onClick={() => {
        setBusy(true);
        api
          .post<Saved>('link', { entity, ...link, remove: true })
          .then((s) => onDone(s))
          .catch((e: unknown) => onDone(null, said(e)))
          .finally(() => setBusy(false));
      }}
    >
      Remove
    </button>
  );
}

// ---------------------------------------------------------------------------------------------- new pages

interface TypeFields {
  type: string;
  label: string;
  lives: boolean;
  fields: FieldInfo[];
}

interface Close {
  uid: string;
  name: string;
  type: string;
  href: string;
  written: string;
}

/**
 * A new entity: its type, its name and the identity facts its type asks for (all optional). Close names are offered
 * first ("Is this the same as …?"): the owner is warned, never blocked.
 */
export function NewEntityForm({
  name: initialName = '',
  type: initialType,
  onMade,
  onCancel,
  compact = false,
}: {
  name?: string;
  type?: string;
  onMade: (e: { uid: string; name: string; href: string; type: string }, s: Saved) => void;
  onCancel?: () => void;
  compact?: boolean;
}) {
  const api = useEditApi();
  const info = useReaderInfo();
  const types = info?.types ?? [];
  const [type, setType] = useState(
    initialType ?? types.find((t) => t.key === 'character')?.key ?? types[0]?.key ?? '',
  );
  const [name, setName] = useState(initialName);
  const [def, setDef] = useState<TypeFields | null>(null);
  const [values, setValues] = useState<Record<string, ValueState>>({});
  const [close, setClose] = useState<{ near: Close[]; same: boolean } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!type) return;
    let live = true;
    api
      .get<TypeFields>(`type-fields?type=${encodeURIComponent(type)}`)
      .then((d) => {
        if (!live) return;
        setDef(d);
        setValues(
          Object.fromEntries(d.fields.filter((f) => f.identity).map((f) => [f.key, valueState(f, null)])),
        );
      })
      .catch((e: unknown) => live && setProblem(said(e)));
    return () => {
      live = false;
    };
  }, [api, type]);

  // Close names, asked as the name is typed (said before saving, so nothing surprises).
  useEffect(() => {
    const n = name.trim();
    if (!n || !type) {
      setClose(null);
      return;
    }
    let live = true;
    const h = setTimeout(() => {
      api
        .get<{ near: Close[]; same: boolean }>(
          `close-names?name=${encodeURIComponent(n)}&type=${encodeURIComponent(type)}`,
        )
        .then((c) => live && setClose(c.near.length ? c : null))
        .catch(() => live && setClose(null));
    }, 300);
    return () => {
      live = false;
      clearTimeout(h);
    };
  }, [api, name, type]);

  const make = async (distinct: boolean) => {
    if (!name.trim()) return setProblem('Give its name.');
    setBusy(true);
    setProblem(null);
    const facts = (def?.fields ?? [])
      .filter((f) => f.identity && f.kind !== 'name')
      .flatMap((f) => {
        const v = values[f.key];
        if (!v) return [];
        const empty =
          (v.kind === 'text' && !v.text.trim()) ||
          (v.kind === 'entity' && !v.entity) ||
          (v.kind === 'date' && !v.date.input) ||
          (v.kind === 'number' && !v.number.trim());
        const input = empty ? undefined : valueInput(v);
        return input === undefined ? [] : [{ property: f.key, value: input }];
      });
    try {
      const r = await api.post<
        | { ask: Close[]; same: boolean }
        | {
            entity: { uid: string; name: string; href: string };
            revision: string;
            findings: Saved['findings'];
            message: string;
          }
      >('entity', { type, name: name.trim(), facts, ...(distinct ? { distinct: true } : {}) });
      if ('ask' in r) setClose({ near: r.ask, same: r.same });
      else onMade({ ...r.entity, type }, { revision: r.revision, findings: r.findings, message: r.message });
    } catch (e) {
      setProblem(said(e));
    } finally {
      setBusy(false);
    }
  };

  const identity = (def?.fields ?? []).filter((f) => f.identity && f.kind !== 'name');
  return (
    <form
      className={`fact-editor new-entity${compact ? ' new-entity-compact' : ''}`}
      aria-label="A new entity"
      data-testid="new-entity"
      onSubmit={(e) => {
        e.preventDefault();
        void make(false);
      }}
    >
      <div className="field-row">
        <div>
          <label htmlFor="new-type">Type</label>
          <select id="new-type" value={type} onChange={(e) => setType(e.target.value)}>
            {types.map((t) => (
              <option key={t.key} value={t.key}>
                {t.label}
              </option>
            ))}
          </select>
        </div>
        <div className="grow">
          <label htmlFor="new-name">Name</label>
          <input
            id="new-name"
            className="fact-text"
            value={name}
            autoFocus
            onChange={(e) => setName(e.target.value)}
          />
        </div>
      </div>
      {close && (
        <div className="note note-warn" role="status" data-testid="close-names">
          <p>
            {close.same ? 'An entity already has this name.' : 'Close to a name already in the wiki.'} Is this
            the same as one of these?
          </p>
          <ul className="plain-list">
            {close.near.map((c) => (
              <li key={c.uid}>
                <WLink href={c.href}>{c.name}</WLink> <span className="muted small-text">({c.type})</span>
                {c.written !== c.name && <span className="muted small-text"> · written “{c.written}”</span>}
              </li>
            ))}
          </ul>
          <p className="small-text muted">
            If it is, open it instead. If not, make it: it is a different one.
          </p>
        </div>
      )}
      {identity.length > 0 && (
        <details open={!compact} className="new-identity">
          <summary>Its identity facts (all optional)</summary>
          {def?.lives && (
            <p className="muted small-text">Facts that belong to one life are given to their first life.</p>
          )}
          {identity.map((f) => (
            <div key={f.key}>
              {f.kind !== 'date' && <label>{f.label}</label>}
              <ValueField
                field={f}
                value={values[f.key] ?? valueState(f, null)}
                onChange={(v) => setValues({ ...values, [f.key]: v })}
              />
            </div>
          ))}
        </details>
      )}
      {problem && (
        <p className="note note-bad" role="alert">
          {problem}
        </p>
      )}
      <p className="row fact-actions">
        {close ? (
          <button type="button" className="primary" disabled={busy} onClick={() => void make(true)}>
            It’s a different one: make it
          </button>
        ) : (
          <button type="submit" className="primary" disabled={busy || !name.trim()}>
            {busy ? 'Making it…' : 'Make it'}
          </button>
        )}
        {onCancel && (
          <button type="button" onClick={onCancel}>
            Cancel
          </button>
        )}
      </p>
      <p className="muted small-text">It starts as a stub: an entity with no documents yet.</p>
    </form>
  );
}

/** A new document on an entity: its title and scope; it opens straight in the editor. */
export function NewDocumentForm({
  entity,
  onMade,
  onCancel,
}: {
  entity: string;
  onMade: (document: string, s: Saved) => void;
  onCancel: () => void;
}) {
  const api = useEditApi();
  const [name, setName] = useState('');
  const [scope, setScope] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return setProblem('Give the document a title.');
    setBusy(true);
    try {
      const r = await api.post<{ document: string; revision: string; message: string }>('document', {
        entity,
        name: name.trim(),
        scope: scope
          .split(/\n|·/)
          .map((s) => s.trim())
          .filter(Boolean),
      });
      onMade(r.document, { revision: r.revision, findings: [], message: r.message });
    } catch (err) {
      setProblem(said(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form
      ref={intoView}
      className="fact-editor"
      onSubmit={(e) => void submit(e)}
      aria-label="A new document"
      data-testid="new-document"
    >
      <label htmlFor="doc-name">Title</label>
      <input
        id="doc-name"
        className="fact-text"
        value={name}
        autoFocus
        onChange={(e) => setName(e.target.value)}
      />
      <label htmlFor="doc-scope">Scope (optional: what it covers, one per line)</label>
      <textarea id="doc-scope" value={scope} onChange={(e) => setScope(e.target.value)} />
      {problem && (
        <p className="note note-bad" role="alert">
          {problem}
        </p>
      )}
      <p className="row fact-actions">
        <button type="submit" className="primary" disabled={busy}>
          {busy ? 'Making it…' : 'Make it and start writing'}
        </button>
        <button type="button" onClick={onCancel}>
          Cancel
        </button>
      </p>
    </form>
  );
}

/** What a save said: its revision, where to revert it, and what the checks found. */
export function SavedNote({ saved, onClose }: { saved: Saved; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => ref.current?.focus(), [saved]);
  return (
    <div className="note note-ok saved-note" role="status" tabIndex={-1} ref={ref} data-testid="saved-note">
      <p>
        {saved.message} It is on Wiki review, where you can revert it.{' '}
        <button type="button" className="link-button" onClick={onClose}>
          Dismiss
        </button>
      </p>
      {saved.findings.length > 0 && (
        <ul className="plain-list small-text">
          {saved.findings.map((f) => (
            <li key={f.uid}>{f.text}</li>
          ))}
        </ul>
      )}
      {saved.looseEnds && (
        <p className="small-text muted" data-testid="loose-ends-note">
          {saved.looseEnds.note} {saved.looseEnds.href && <a href={saved.looseEnds.href}>Read it</a>}
          {saved.looseEnds.href && ' · '}
          <a href={`/ui/review?revision=${saved.revision}`}>See them on Review</a>
        </p>
      )}
    </div>
  );
}

/** "New" in the reader (`/w/new`, `?name=` and `?type=` from a search that found nothing). */
export function NewEntityPage() {
  useTabTitle('New');
  const info = useReaderInfo();
  const { query } = useRoute();
  const go = useGo();
  const name = query.get('name') ?? '';
  const type = query.get('type') ?? undefined;
  if (!info?.writable)
    return (
      <article>
        <h1>A new entity</h1>
        <p className="note" role="note">
          This wiki can’t be edited here: it takes edits once it is primary.
        </p>
      </article>
    );
  return (
    <article className="new-entity-page">
      <h1>A new entity</h1>
      <NewEntityForm
        name={name}
        {...(type ? { type } : {})}
        onMade={(e) => go(e.href)}
        onCancel={() => window.history.back()}
      />
    </article>
  );
}

// ---------------------------------------------------------------------------------------------- retiring a document

interface Target {
  kind: 'entity' | 'document';
  uid: string;
  name: string;
}

/** W4e (ADR 0132): what retiring a document would do, as the bridge previews it. */
export interface RetirePreview {
  document: {
    uid: string;
    name: string;
    entity: { uid: string; name: string };
    blocks: number;
    routing: boolean;
  };
  facts: { uid: string; words: string; to: Target }[];
  links: { from: { uid: string; name: string }; rel: string; to: Target | null; absorbed?: true }[];
  needsRedirect: boolean;
  redirectChoices: Target[];
  points: { uid: string; text: string }[];
  questions: { uid: string; text: string }[];
  findings: { uid: string; kind: string; text: string }[];
  notReached: { uid: string; name: string; type: string }[];
  words: string;
  /** R2.1 (ADR 0152): other documents whose prose links to its passages (`#b_…`). */
  passageLinks?: {
    document: { uid: string; name: string };
    entity: { uid: string; name: string } | null;
    links: number;
  }[];
}

/**
 * W4e (ADR 0132): "Retire this document": the preview (what moves, what is re-pointed and where, what is kept, for an
 * index what is not otherwise reached), a choice of where links lead when some point at it, and the confirmation. One
 * owner revision; Revert on Wiki review restores it.
 */
export function RetireForm({
  document: doc,
  onDone,
  onCancel,
  asDelete,
}: {
  document: string;
  onDone: (s: Saved, entity: string) => void;
  onCancel: () => void;
  /**
   * R2.1 (ADR 0152, part 2): the tab menu's Delete: headed with the document's name and size, made with the version
   * read, and listing first the passages elsewhere that link into it.
   */
  asDelete?: { name: string; chars: number; version: number };
}) {
  const api = useEditApi();
  const [redirect, setRedirect] = useState('');
  const [factsTo, setFactsTo] = useState('');
  const [preview, setPreview] = useState<RetirePreview | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const query = `retire?document=${doc}${redirect ? `&redirect=${redirect}` : ''}${factsTo ? `&factsTo=${factsTo}` : ''}`;
  useEffect(() => {
    let live = true;
    api.get<RetirePreview>(query).then(
      (p) => live && (setPreview(p), setProblem(null)),
      (err: unknown) => live && setProblem(said(err)),
    );
    return () => {
      live = false;
    };
  }, [api, query]);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!preview || (preview.needsRedirect && !redirect)) return;
    setBusy(true);
    try {
      const r = await api.post<{
        revision: string;
        entity: string;
        message: string;
        findings: Saved['findings'];
      }>('retire', {
        document: doc,
        ...(redirect ? { redirect } : {}),
        ...(factsTo ? { factsTo } : {}),
        ...(asDelete ? { version: asDelete.version } : {}),
      });
      onDone({ revision: r.revision, findings: r.findings, message: r.message }, r.entity);
    } catch (err) {
      setProblem(said(err));
      setBusy(false);
    }
  };
  const documents = preview?.redirectChoices.filter((c) => c.kind === 'document') ?? [];
  return (
    <form
      ref={intoView}
      className="fact-editor retire-form"
      onSubmit={(e) => void submit(e)}
      aria-label={asDelete ? `Delete ${asDelete.name}` : 'Retire this document'}
      data-testid="retire-form"
    >
      {asDelete ? (
        <>
          <h3 id="delete-document-title">Delete “{asDelete.name}”?</h3>
          <p className="small-text" data-testid="delete-document-size">
            {asDelete.chars.toLocaleString('en-GB')} character{asDelete.chars === 1 ? '' : 's'} of text
            {preview
              ? ` in ${preview.document.blocks} passage${preview.document.blocks === 1 ? '' : 's'}`
              : ''}
            . It leaves {preview?.document.entity.name ?? 'the page'}’s tabs, search and the reader; Revert on
            Wiki review brings it back.
          </p>
        </>
      ) : (
        <h3>Retire “{preview?.document.name ?? '…'}”</h3>
      )}
      {!preview && !problem && <p className="muted small-text">Working out what it would change…</p>}
      {preview && preview.passageLinks && preview.passageLinks.length > 0 && (
        <div className="note" data-testid="delete-passage-links">
          <p className="small-text">Passages elsewhere link to it; those links will lead nowhere:</p>
          <ul className="plain-list small-text">
            {preview.passageLinks.map((l) => (
              <li key={l.document.uid}>
                “{l.document.name}”{l.entity ? ` of ${l.entity.name}` : ''}: {l.links} link
                {l.links === 1 ? '' : 's'}
              </li>
            ))}
          </ul>
        </div>
      )}
      {preview && (
        <>
          <p data-testid="retire-words">{preview.words}</p>
          {preview.links.length > 0 && (
            <>
              <label htmlFor="retire-redirect">Typed links to it lead to</label>
              <select
                id="retire-redirect"
                value={redirect}
                onChange={(e) => setRedirect(e.target.value)}
                data-testid="retire-redirect"
              >
                <option value="">Choose where…</option>
                {preview.redirectChoices.map((c) => (
                  <option key={c.uid} value={c.uid}>
                    {c.kind === 'entity' ? `${c.name} itself` : `the document “${c.name}”`}
                  </option>
                ))}
              </select>
              <ul className="plain-list small-text" data-testid="retire-links">
                {preview.links.map((l, i) => (
                  <li key={i}>
                    {l.from.name} ({l.rel === 'depends_on' ? 'depends on' : 'related'}) →{' '}
                    {l.to
                      ? `${l.to.kind === 'entity' ? `${l.to.name} itself` : `“${l.to.name}”`}${l.absorbed ? ' (already linked: this one goes)' : ''}`
                      : 'needs a choice above'}
                  </li>
                ))}
              </ul>
            </>
          )}
          {preview.facts.length > 0 && (
            <>
              <label htmlFor="retire-facts">The facts it owns move to</label>
              <select
                id="retire-facts"
                value={factsTo}
                onChange={(e) => setFactsTo(e.target.value)}
                data-testid="retire-facts"
              >
                <option value="">{preview.document.entity.name} itself</option>
                {documents.map((c) => (
                  <option key={c.uid} value={c.uid}>
                    the document “{c.name}”
                  </option>
                ))}
              </select>
              <ul className="plain-list small-text">
                {preview.facts.map((f) => (
                  <li key={f.uid}>{f.words}</li>
                ))}
              </ul>
            </>
          )}
          {(preview.points.length > 0 || preview.questions.length > 0) && (
            <>
              <p className="small-text">Kept, and shown as in a retired document:</p>
              <ul className="plain-list small-text">
                {preview.points.map((p) => (
                  <li key={p.uid}>Unresolved: {p.text}</li>
                ))}
                {preview.questions.map((q) => (
                  <li key={q.uid}>Question: {q.text}</li>
                ))}
              </ul>
            </>
          )}
          {preview.findings.length > 0 && (
            <>
              <p className="small-text">Resolved (document retired):</p>
              <ul className="plain-list small-text">
                {preview.findings.map((f) => (
                  <li key={f.uid}>{f.text}</li>
                ))}
              </ul>
            </>
          )}
          {preview.notReached.length > 0 && (
            <div className="note" role="status" data-testid="retire-not-reached">
              <p>
                Not otherwise reached from {preview.document.entity.name} (no typed link, relationship or
                mention in its other documents). Link them first, unless they are deliberately left:
              </p>
              <ul className="plain-list small-text">
                {preview.notReached.map((e) => (
                  <li key={e.uid}>
                    <WLink href={`/ui/w/${e.uid}`}>{e.name}</WLink> <span className="muted">({e.type})</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </>
      )}
      {problem && (
        <p className="note note-bad" role="alert">
          {problem}
        </p>
      )}
      <p className="row fact-actions">
        <button
          type="submit"
          className="primary danger"
          disabled={busy || !preview || (preview.needsRedirect && !redirect)}
          data-testid="retire-confirm"
        >
          {busy ? (asDelete ? 'Deleting it…' : 'Retiring it…') : asDelete ? 'Delete it' : 'Retire it'}
        </button>
        <button type="button" onClick={onCancel} disabled={busy}>
          Cancel
        </button>
      </p>
    </form>
  );
}
