/**
 * R1.2 (ADR 0151): what the timeline's chart and its vertical list share: the shapes the server sends, the address and
 * the scale, and a mark's panel (the event or fact, where it is told, and the fact editor for the owner). Moved here
 * from timeline.tsx unchanged, so neither view imports the other.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { entityChanged, includes, useLiveRead } from './live';
import type { WikiScope } from '../../../src/wiki/scope-types';
import { useReadApi, useReaderInfo } from './common';
import { useRoute, BASE } from '../router';
import { WikiCalendar } from '../../../src/wiki/dates';
import { AgeScale, type AgeBand } from '../../../src/wiki/timescale';
import { laneFromParam, type LaneSpec } from '../../../src/wiki/timeline-lanes';
import { Truth, WLink } from './common';
import { ErrorNote, Loading, RefreshError } from '../components';
import { EditableFact } from './editable';
import type { Bin, Mark } from './timeline-draw';

// ------------------------------------------------------------------------------------------------- shapes

export interface Undated {
  dates?: { fact: string; date: string }[];
  via?: number;
  label: string;
  entity?: string;
  fact?: string;
  href?: string;
  reason: string;
  /** R1.2 (ADR 0151): an undated event's category. */
  category?: string;
}

export interface Row {
  id: string;
  key: string;
  label: string;
  marks: Mark[];
  bins?: Bin[];
  total: number;
  undated: Undated[];
  undatedTotal: number;
  undatedNext?: string;
  member?: { uid: string; name: string; href: string };
}

export interface Lane {
  param: string;
  dynamic?: true;
  spec: LaneSpec;
  kind: LaneSpec['kind'];
  name: string;
  uid?: string;
  href?: string;
  type?: string;
  gone?: string;
  bands: {
    uid: string;
    name: string;
    from: { lo: number; hi: number } | null;
    to: { lo: number; hi: number } | null;
  }[];
  rows: Row[];
  more?: number;
  goneMembers?: number;
  /** DASH-9: the name it was typed as means several pages (it draws nothing until one is chosen). */
  ambiguous?: { ref: string; choices: { uid: string; name: string; type: string; address: string }[] };
  /** Its dated extent (null: nothing dated). */
  extent: { lo: number; hi: number } | null;
}

/** DASH-9: what a lane leaves out, in the same words on the chart and the list. */
export function lessWords(lane: Pick<Lane, 'more' | 'goneMembers'>): string {
  return [
    lane.more ? `${lane.more.toLocaleString('en-GB')} more members are not drawn.` : '',
    lane.goneMembers
      ? `${lane.goneMembers.toLocaleString('en-GB')} of its entries are no longer in the wiki.`
      : '',
  ]
    .filter(Boolean)
    .join(' ');
}

/**
 * DASH-9: a lane typed as a name several pages share: it says so and offers them. Chosen (where the lanes can change),
 * the lane becomes that page's; elsewhere each is a link to its page.
 */
export function AmbiguousLane({ lane, onChange }: { lane: Lane; onChange?: (l: LaneSpec) => void }) {
  const a = lane.ambiguous!;
  const spec = lane.spec;
  const pick = (uid: string): LaneSpec | null =>
    spec.kind === 'entity'
      ? { ...spec, entity: uid }
      : spec.kind === 'all'
        ? { ...spec, participant: uid }
        : null;
  return (
    <div className="tl-ambiguous small-text" data-testid="timeline-lane-ambiguous">
      <p className="muted">
        “{a.ref}” means several pages{onChange ? ': choose one for this lane.' : '.'}
      </p>
      <ul className="plain-list">
        {a.choices.map((ch) => {
          const next = onChange ? pick(ch.uid) : null;
          return (
            <li key={ch.uid}>
              {next && onChange ? (
                <button type="button" className="small link-button" onClick={() => onChange(next)}>
                  {ch.name}
                </button>
              ) : (
                <WLink href={`/w/${ch.address}`}>{ch.name}</WLink>
              )}
              <span className="muted"> · {ch.type}</span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export interface Cursor {
  lo: number;
  hi: number;
  text: string;
}

export interface ViewData {
  lanes: Lane[];
  range: { lo: number; hi: number };
  cursor: Cursor | null;
}

// A lane can gain a mark that wasn't in the last answer. The writer names
// both ends of participation and fact links, as well as the event itself.
export function timelineMatch(lanes: readonly LaneSpec[], data: ViewData | undefined) {
  const ids = new Set<string>();
  const facts = new Set<string>();
  for (const lane of lanes) if (lane.kind === 'entity') ids.add(lane.entity);
  for (const lane of data?.lanes ?? []) {
    if (lane.uid) ids.add(lane.uid);
    for (const band of lane.bands) ids.add(band.uid);
    for (const row of lane.rows) {
      if (row.member) ids.add(row.member.uid);
      for (const m of [...row.marks, ...row.undated]) {
        if (m.entity) ids.add(m.entity);
        if (m.fact) facts.add(m.fact);
      }
    }
  }
  return (s: WikiScope) =>
    includes(s.types, 'event') ||
    (!!(s.pages || s.types) && !!data?.lanes.some((l) => l.dynamic)) ||
    !!data?.lanes.some((l) => l.type && includes(s.types, l.type)) ||
    entityChanged(ids, s) ||
    s.facts === 'many' ||
    !!s.facts?.some(([, id]) => facts.has(id)) ||
    lanes.some((l) =>
      l.kind === 'all'
        ? !!s.events
        : l.kind === 'query'
          ? !!(s.pages || s.types)
          : l.kind === 'collection' && includes(s.collections, l.collection),
    );
}

export function useTimeline<T extends ViewData>(path: string | null, lanes: readonly LaneSpec[]) {
  const match = useRef<(s: WikiScope) => boolean>(() => false);
  const r = useLiveRead<T>(
    path,
    (s) => match.current(s),
    () => !!document.querySelector('.tl-list-wrap .fact-editor, .tl .fact-editor'),
  );
  match.current = useMemo(() => timelineMatch(lanes, r.data), [path, r.data]);
  return r;
}

export interface ScaleData {
  calendar: { version: number; definition: unknown };
  ages: AgeBand[];
  end: number;
  present: { lo: number; hi: number; text: string } | null;
}

export interface TimelineSummary {
  uid: string;
  slug: string;
  title: string;
  description: string;
  lanes: number;
  words: string;
  from: string | null;
  to: string | null;
  version: number;
  href: string;
}

export interface Built {
  cal: WikiCalendar;
  scale: AgeScale;
}

export const said = (e: unknown) => (e instanceof Error ? e.message : String(e));

// ------------------------------------------------------------------------------------------------- the address

/** The lanes in the address (`lane=…`, repeated), or null when it names none. */
export function useAddressLanes(): LaneSpec[] | null {
  const { query } = useRoute();
  const raw = query.getAll('lane');
  return useMemo(
    () => (raw.length ? raw.map(laneFromParam).filter((l): l is LaneSpec => l !== null) : null),
    [raw.join('\n')],
  );
}

/**
 * Changes the timeline's parameters in the address, keeping the rest (the reader's date among them). A write that
 * comes after the page has moved on (the range written once the view settles, after a save opened the saved
 * timeline) is dropped: it would take the reader back to the page it left.
 */
export function useSetAddress() {
  const { path, navigate } = useRoute();
  return useCallback(
    (set: (q: URLSearchParams) => void, replace = false) => {
      const at = window.location.pathname;
      if ((at.startsWith(BASE) ? at.slice(BASE.length) : at).replace(/\/+$/, '') !== path) return;
      const q = new URLSearchParams(window.location.search);
      set(q);
      const s = q.toString();
      navigate(`${path}${s ? `?${s}` : ''}`, { replace });
    },
    [path, navigate],
  );
}

// ------------------------------------------------------------------------------------------------- the scale

export function useScale(): { built: Built | null; error: string | null; reload: () => void } {
  const r = useReadApi<ScaleData>('timeline-scale');
  const built = useMemo(() => {
    if (!r.data) return { built: null, error: null };
    try {
      return {
        built: {
          cal: new WikiCalendar(r.data.calendar.version, r.data.calendar.definition),
          scale: new AgeScale(r.data.ages),
        },
        error: null,
      };
    } catch (e) {
      return { built: null, error: `The timeline cannot use the world’s calendar: ${said(e)}` };
    }
  }, [r.data]);
  return { ...built, error: r.error ? r.error.message : built.error, reload: r.reload };
}

// ------------------------------------------------------------------------------------------------- a mark's panel

interface FactViewData {
  fact: string;
  property: string;
  role: string | null;
  value:
    | string
    | number
    | { entity: string; name: string }
    | { date: unknown; text: string }
    | { recurring: unknown; text: string };
  start: string | null;
  end: string | null;
  canon: string;
  side?: { text: string } | { entity: string; name: string };
  note?: string;
  precision?: string;
}

interface Told {
  block: string;
  document: string;
  documentName: string;
  passage: string;
  href: string;
}

type PanelData =
  | {
      kind: 'event';
      event: { uid: string; name: string; href: string; type: string; dates: FactViewData[] };
      sides: {
        side: { name: string; href?: string } | null;
        participants: {
          fact: string;
          uid: string;
          name: string;
          href: string;
          role: string | null;
          truth: string;
          reason?: string;
        }[];
      }[];
      told: Told[];
    }
  | {
      kind: 'fact';
      fact: FactViewData;
      subject: { uid: string; name: string; href: string; type: string };
      told: Told[];
    };

const valueText = (v: FactViewData['value']): string =>
  typeof v === 'string' || typeof v === 'number' ? String(v) : 'name' in v ? v.name : v.text;

/** The chosen mark: the event (its participants by side) or the fact, where it is told, and the owner's editor. */
export function MarkPanel({ mark, onClose }: { mark: Mark; onClose: () => void }) {
  const ref =
    mark.kind === 'event' ? (mark.entity ?? null) : mark.kind === 'fact' ? (mark.fact ?? null) : null;
  const r = useLiveRead<PanelData>(
    ref ? `timeline-mark?ref=${encodeURIComponent(ref)}` : null,
    (s, d) => {
      const ids = new Set(ref ? [ref] : []);
      if (d?.kind === 'event') for (const side of d.sides) for (const p of side.participants) ids.add(p.uid);
      if (d?.kind === 'fact') ids.add(d.subject.uid);
      return (
        entityChanged(ids, s) ||
        s.facts === 'many' ||
        !!s.facts?.some(([, id]) => id === ref) ||
        !!d?.told.some((t) => includes(s.documents, t.document) || includes(s.tabs, t.document))
      );
    },
    () => !!document.querySelector('.tl-panel .fact-editor'),
  );
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);
  return (
    <aside
      className="tl-panel"
      aria-label={`About ${mark.label}`}
      data-testid="timeline-panel"
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          onClose();
        }
      }}
    >
      <div className="tl-panel-head">
        <h3 ref={heading} tabIndex={-1}>
          {mark.href ? <WLink href={mark.href}>{mark.label}</WLink> : mark.label}
        </h3>
        <button type="button" className="small link-button" onClick={onClose}>
          Close
        </button>
      </div>
      <p className="small-text">
        {mark.date} <span className="muted">({mark.precision})</span>
        <Truth truth={mark.truth} {...(mark.reason ? { reason: mark.reason } : {})} />
        {mark.canon === 'deduction' && <span className="muted"> · a deduction</span>}
        {mark.role && <span className="muted"> · as {mark.role}</span>}
        {mark.side && <span className="muted"> · on the side of {mark.side}</span>}
      </p>
      {mark.shape.kind === 'relative' && mark.shape.anchors.length > 0 && (
        <p className="small-text">
          Bound by{' '}
          {mark.shape.anchors.map((a, i) => (
            <span key={a.uid}>
              {i > 0 ? ', ' : ''}
              {a.rel} <WLink href={a.href}>{a.name}</WLink>
            </span>
          ))}
        </p>
      )}
      {ref && <RefreshError of={r} />}
      {!ref ? null : r.error && r.data === undefined ? (
        <ErrorNote error={r.error} onRetry={r.reload} />
      ) : !r.data ? (
        <Loading />
      ) : r.data.kind === 'event' ? (
        <>
          {r.data.event.dates.map((d) => (
            <p key={d.fact} className="small-text">
              <span className="muted">Date: </span>
              <EditableFact fact={d.fact} label={`the date of ${mark.label}`}>
                {valueText(d.value)}
                {d.precision && <span className="muted"> ({d.precision})</span>}
              </EditableFact>
            </p>
          ))}
          {r.data.sides.length > 0 && (
            <section>
              <h4 className="small-heading">Who took part</h4>
              {r.data.sides.map((g, i) => (
                <div key={i} className="small-text" data-testid="panel-side">
                  <strong>
                    {g.side ? (
                      g.side.href ? (
                        <WLink href={g.side.href}>{g.side.name}</WLink>
                      ) : (
                        g.side.name
                      )
                    ) : (
                      'No side'
                    )}
                  </strong>
                  :{' '}
                  {g.participants.map((p, k) => (
                    <span key={p.fact}>
                      {k > 0 ? ', ' : ''}
                      <WLink href={p.href}>{p.name}</WLink>
                      {p.role && <span className="muted"> ({p.role})</span>}
                      <Truth truth={p.truth} {...(p.reason ? { reason: p.reason } : {})} />
                    </span>
                  ))}
                </div>
              ))}
            </section>
          )}
          <ToldIn told={r.data.told} />
        </>
      ) : (
        <>
          <p className="small-text">
            <WLink href={r.data.subject.href}>{r.data.subject.name}</WLink>
            <span className="muted"> · {r.data.fact.property}: </span>
            <EditableFact fact={r.data.fact.fact} label={`${r.data.fact.property} of ${r.data.subject.name}`}>
              {valueText(r.data.fact.value)}
              {(r.data.fact.start || r.data.fact.end) && (
                <span className="muted">
                  {' '}
                  ·{' '}
                  {[
                    r.data.fact.start ? `from ${r.data.fact.start}` : '',
                    r.data.fact.end ? `until ${r.data.fact.end}` : '',
                  ]
                    .filter(Boolean)
                    .join(' ')}
                </span>
              )}
            </EditableFact>
          </p>
          {r.data.fact.note && <p className="muted small-text">{r.data.fact.note}</p>}
          <ToldIn told={r.data.told} />
        </>
      )}
    </aside>
  );
}

function ToldIn({ told }: { told: Told[] }) {
  if (!told.length) return <p className="muted small-text">No passage tells it yet.</p>;
  return (
    <section>
      <h4 className="small-heading">Told in</h4>
      <ul className="plain-list small-text" data-testid="panel-told">
        {told.map((t) => (
          <li key={t.block}>
            <WLink href={t.href}>{t.documentName}</WLink>: <span className="muted">{t.passage}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** The whole wiki's lane narrowed: by type, a participant, words. */
export function NarrowAll({
  spec,
  onChange,
}: {
  spec: Extract<LaneSpec, { kind: 'all' }>;
  onChange: (l: LaneSpec) => void;
}) {
  const info = useReaderInfo();
  const [participant, setParticipant] = useState(spec.participant ?? '');
  const [text, setText] = useState(spec.text ?? '');
  const [type, setType] = useState(spec.type ?? '');
  const submit = (e: FormEvent) => {
    e.preventDefault();
    onChange({
      kind: 'all',
      ...(type ? { type } : {}),
      ...(participant.trim() ? { participant: participant.trim() } : {}),
      ...(text.trim() ? { text: text.trim() } : {}),
    });
  };
  return (
    <form className="tl-narrow" onSubmit={submit} aria-label="Narrow the whole wiki’s lane">
      <label className="small-text">
        Type{' '}
        <select value={type} onChange={(e) => setType(e.target.value)}>
          <option value="">events</option>
          {(info?.types ?? [])
            .filter((t) => t.key !== 'image')
            .map((t) => (
              <option key={t.key} value={t.key}>
                {t.label}
              </option>
            ))}
        </select>
      </label>
      <label className="small-text">
        Participant <input value={participant} onChange={(e) => setParticipant(e.target.value)} size={12} />
      </label>
      <label className="small-text">
        Words <input value={text} onChange={(e) => setText(e.target.value)} size={10} />
      </label>
      <button type="submit" className="small">
        Narrow
      </button>
    </form>
  );
}
