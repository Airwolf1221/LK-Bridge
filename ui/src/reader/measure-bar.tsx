/**
 * UI-3 (ADR 0151, amendment of 24 December 2026): the bar at the foot of the reader while the owner measures the time
 * between two events. “From Event A, Surion 25th, 4A 101. Choose another event”, with a search for events by name and
 * a close button; then both events with links and dates and the time between, in UI-2's words, saying which came
 * first. It stays while the owner moves between pages, tabs and timelines (./measure.tsx keeps it), and goes when
 * closed or when the browser tab is.
 *
 * - Each event's date comes from an existing read: the timeline of the event's own lane (`timeline-view?lane=e:…`),
 *   which holds the event itself, as a mark or among the undated.
 * - The time is worked out by `measureBetween` (src/wiki/measure.ts), which says it through UI-2's function.
 * - The answer is announced to a screen reader once, by a live region that holds it only when it arrives.
 */
import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useProjectApi } from '../project';
import { WLink, useReadApi } from './common';
import { useScale, type ViewData } from './timeline-common';
import type { Mark } from './timeline-draw';
import { measureBetween, measureSentences, whyNot, type MeasureEnd } from '../../../src/wiki/event-measure';
import { useMeasure, type MeasureApi, type Picked } from './measure';

/** An event's date for measuring, from its own lane: its first placed mark, else its undated entry. */
export function endOf(data: ViewData | undefined, e: Picked): MeasureEnd | null {
  if (!data) return null;
  const marks: Mark[] = [];
  let undated: { date: string | null } | null = null;
  for (const lane of data.lanes)
    for (const row of lane.rows) {
      for (const m of row.marks) if (m.kind === 'event' && m.entity === e.uid) marks.push(m);
      for (const u of row.undated)
        if (u.entity === e.uid && !undated) undated = { date: u.dates?.[0]?.date ?? null };
    }
  marks.sort((a, b) => a.sort - b.sort);
  const m = marks[0];
  if (m) return { name: e.name, date: m.date, shape: m.shape };
  return { name: e.name, date: undated?.date ?? null, shape: null };
}

function useEnd(e: Picked | null): { end: MeasureEnd | null; error: string | null } {
  const r = useReadApi<ViewData>(e ? `timeline-view?lane=${encodeURIComponent(`e:${e.uid}`)}&list=1` : null);
  const end = useMemo(() => (e ? endOf(r.data, e) : null), [r.data, e]);
  return { end, error: r.error ? r.error.message : null };
}

/** The sentences with the events' names as links. */
function linked(text: string, a: Picked, b: Picked): ReactNode {
  return text.split(/([\uE000\uE001])/).map((part, i) =>
    part === '\uE000' ? (
      <WLink key={i} href={a.href}>
        {a.name}
      </WLink>
    ) : part === '\uE001' ? (
      <WLink key={i} href={b.href}>
        {b.name}
      </WLink>
    ) : (
      <Fragment key={i}>{part}</Fragment>
    ),
  );
}

const dateSaid = (end: MeasureEnd | null) => (end ? (end.date ?? 'no date') : '…');

export default function MeasureBar() {
  const m = useMeasure();
  const bar = useRef<HTMLElement>(null);
  // The bar's height, so the reader's own floating notices sit above it.
  useEffect(() => {
    const el = bar.current;
    const root = el?.closest<HTMLElement>('.reader');
    if (!el || !root) return;
    const set = () => root.style.setProperty('--measure-bar-h', `${el.offsetHeight}px`);
    set();
    const o = typeof ResizeObserver === 'function' ? new ResizeObserver(set) : null;
    o?.observe(el);
    return () => {
      o?.disconnect();
      root.style.removeProperty('--measure-bar-h');
    };
  }, []);
  if (!m?.from) return null;
  return (
    <section
      ref={bar}
      className="measure-bar"
      aria-label="Measuring the time between two events"
      data-testid="measure-bar"
    >
      <Inner m={m} from={m.from} />
    </section>
  );
}

function Inner({ m, from }: { m: MeasureApi; from: Picked }) {
  const { built } = useScale();
  const a = useEnd(from);
  const b = useEnd(m.to);
  const answer = useRef<HTMLDivElement>(null);
  const measured = useMemo(
    () => (built && a.end && b.end ? measureBetween(built.cal, a.end, b.end) : null),
    [built, a.end, b.end],
  );
  const sentences = measured ? measureSentences(measured, '\uE000', '\uE001') : null;
  const plain = measured && m.to ? measureSentences(measured, from.name, m.to.name).join(' ') : '';
  // Announced once: the live region gains the answer when it arrives, and is emptied when it goes.
  const [announced, setAnnounced] = useState('');
  useEffect(() => setAnnounced(plain), [plain]);
  useEffect(() => {
    if (m.focus === 'answer' && sentences) {
      answer.current?.focus();
      m.focused();
    }
  }, [m.focus, sentences !== null]);
  const fromCannot = !m.to && built && a.end ? whyNot(built.cal, a.end) : null;
  return (
    <>
      <div className="measure-bar-body">
        {m.to ? (
          <div ref={answer} tabIndex={-1} className="measure-answer" data-testid="measure-answer">
            <p className="measure-pair">
              <WLink href={from.href}>{from.name}</WLink>, {dateSaid(a.end)}
              <span aria-hidden="true"> · </span>
              <span className="offscreen">, and </span>
              <WLink href={m.to.href}>{m.to.name}</WLink>, {dateSaid(b.end)}
            </p>
            {a.error || b.error ? (
              <p role="alert">{a.error ?? b.error}</p>
            ) : sentences ? (
              sentences.map((s, i) => (
                <p key={i} className={i === 0 ? 'measure-time' : 'measure-ends'} data-testid="measure-line">
                  {linked(s, from, m.to!)}
                </p>
              ))
            ) : (
              <p className="muted">Working it out…</p>
            )}
            <button type="button" className="small" onClick={m.again}>
              Choose another
            </button>
          </div>
        ) : (
          <>
            <p className="measure-from" data-testid="measure-from-line">
              From <WLink href={from.href}>{from.name}</WLink>, {dateSaid(a.end)}. Choose another event.
            </p>
            {fromCannot && <p className="measure-cannot small-text">{fromCannot}</p>}
            <EventSearch m={m} from={from} />
          </>
        )}
      </div>
      <button
        type="button"
        className="small link-button measure-close"
        onClick={m.close}
        aria-label="Stop measuring"
      >
        Close
      </button>
      <div className="offscreen" aria-live="polite" role="status" data-testid="measure-announce">
        {announced}
      </div>
    </>
  );
}

interface SearchData {
  names: { uid: string; name: string; href: string; type: string }[];
}

/** The search for the second event, by name. */
function EventSearch({ m, from }: { m: MeasureApi; from: Picked }) {
  const api = useProjectApi();
  const input = useRef<HTMLInputElement>(null);
  const [q, setQ] = useState('');
  const [found, setFound] = useState<SearchData['names'] | null>(null);
  const [problem, setProblem] = useState('');
  useEffect(() => {
    if (m.focus === 'search') {
      input.current?.focus();
      m.focused();
    }
  }, [m.focus]);
  useEffect(() => {
    const text = q.trim();
    if (!text) {
      setFound(null);
      return;
    }
    let live = true;
    const t = setTimeout(() => {
      api
        .get<SearchData>(`/wiki/read/search?${new URLSearchParams({ q: text, type: 'event', limit: '8' })}`)
        .then((r) => {
          if (!live) return;
          setProblem('');
          setFound(r.names.filter((n) => n.uid !== from.uid));
        })
        .catch((e: unknown) => live && setProblem(e instanceof Error ? e.message : String(e)));
    }, 200);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [q, api, from.uid]);
  return (
    <div className="measure-search" role="search">
      <label htmlFor="measure-search" className="offscreen">
        Find the other event by name
      </label>
      <input
        id="measure-search"
        ref={input}
        type="search"
        placeholder="Find an event"
        value={q}
        autoComplete="off"
        onChange={(e) => setQ(e.target.value)}
        aria-describedby="measure-search-count"
      />
      <span id="measure-search-count" className="offscreen" aria-live="polite">
        {found === null ? '' : found.length === 1 ? '1 event found' : `${found.length} events found`}
      </span>
      {problem && <p role="alert">{problem}</p>}
      {found && found.length > 0 && (
        <ul className="plain-list measure-found" aria-label="Events found">
          {found.map((n) => (
            <li key={n.uid}>
              <button
                type="button"
                className="small link-button"
                onClick={() => m.finish({ uid: n.uid, name: n.name, href: n.href })}
              >
                Measure to {n.name}
              </button>
            </li>
          ))}
        </ul>
      )}
      {found && found.length === 0 && <p className="muted small-text">No event by that name.</p>}
    </div>
  );
}
