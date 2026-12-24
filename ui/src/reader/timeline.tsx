/**
 * W5b.1 (ADR 0140; design topic 7; the owner's decisions of 17 December 2026): timelines in the reader, in their own
 * chunk.
 *
 * - **The chart** draws lanes (an entity, a life, a collection, a saved search, the whole wiki) as rows of marks over the
 *   world's whole span, down to a single second of its 30-hour day. The scale is the server's (src/wiki/timescale.ts:
 *   piecewise linear by Age, every Age readable at overview) and every label the calendar engine's. It pans and zooms
 *   by mouse (drag), wheel (over a lane or the axis), keyboard (arrows, + and −, 0 for the whole span) and touch
 *   (drag, pinch), on a phone as on a desktop. Only what is in view is drawn; a row with very many marks comes as bins.
 * - **The as-of cursor** stands at the reader's date. Choosing a point on the axis (a click, or Enter for the view's
 *   centre) reads the wiki as of that date; the date, the lanes and the range are in the page's address.
 * - **Marks** are focusable, in date order; hovering or focusing one says its name, its date as written with its
 *   precision, its truth and reason, and its role and side. Choosing one opens its panel: the event (its participants
 *   by side) or the fact, where it is told, and, for the owner, the fact editor. Dates change only through that editor,
 *   never by dragging. Undated items are listed beside the lane, never placed on it.
 * - **Pages**: Timelines (the saved ones; a new one built from lanes and a range, and saved by the owner), one saved
 *   timeline, the entity's Timeline tab (the drawn view, its list kept as the List view) and Chronology (the whole wiki,
 *   its list kept as the List view).
 */
import { useLiveRead, includes } from './live';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';
import { ApiError } from '../api';
import {
  AmbiguousLane,
  lessWords,
  MarkPanel,
  NarrowAll,
  said,
  useAddressLanes,
  useScale,
  useTimeline,
  useSetAddress,
  type Built,
  type Cursor as CursorData,
  type Lane,
  type Row,
  type TimelineSummary,
  type ViewData,
} from './timeline-common';
import { Empty, ErrorNote, Loading, RefreshError } from '../components';
import { useProjectApi } from '../project';
import { BASE, useRoute } from '../router';
import type { WikiCalendar } from '../../../src/wiki/dates';
import { axisTicks, type Axis } from '../../../src/wiki/timeaxis';
import {
  type AgeScale,
  panView,
  pAt,
  viewOf,
  viewRange,
  zoomView,
  type View,
} from '../../../src/wiki/timescale';
import { laneParam, timelineSearch, type LaneQuery, type LaneSpec } from '../../../src/wiki/timeline-lanes';
import { TYPE_NAMES, Truth, useGo, useReaderInfo, useReaderParams, useTabTitle, WLink } from './common';
import { AddFact, EditableFact, EditContext, useEdit, type Saved } from './editable';
import {
  AgeLines,
  AXIS_H,
  AxisDrawing,
  Cursor,
  drawMark,
  extentOf,
  MARK_H,
  MARK_TOP,
  markWords,
  placer,
  ROW_H,
  standingClass,
  standingGlyph,
  textWidth,
  type Mark,
} from './timeline-draw';
import { TimelineList } from './timeline-list';

// ------------------------------------------------------------------------------------------------- the chart

export interface ChartProps {
  saved?: string | undefined;
  lanes: readonly LaneSpec[];
  /** The lanes changed (a lane narrowed or removed). */
  onLanes?: (lanes: LaneSpec[]) => void;
  /** Lanes may be removed (the Timelines page). */
  removable?: boolean;
  /** The range when the address has none (a saved timeline's own), as written. */
  from?: string | null;
  to?: string | null;
  /** What the chart shows, for a screen reader. */
  label: string;
  /**
   * W5b.2 (ADR 0141): drawn in a document (a timeline block): read-only, its range its own (the page's address is
   * neither read nor written), the as-of date not set from it, and the wheel zooms only with Ctrl (else the page scrolls).
   */
  embedded?: boolean;
}

/** A timeline: its axis and lanes, the panel of the mark chosen, and each lane's undated items. */
export function TimelineChart(props: ChartProps) {
  const { built, error, reload } = useScale();
  if (error) return <ErrorNote error={new ApiError(500, 'TIMELINE', error)} onRetry={reload} />;
  if (!built) return <Loading />;
  return <Chart {...props} cal={built.cal} scale={built.scale} />;
}

interface Tip {
  mark: Mark;
  x: number;
  y: number;
}

function Chart({
  lanes,
  saved,
  onLanes,
  removable,
  from,
  to,
  label,
  embedded,
  cal,
  scale,
}: ChartProps & Built) {
  const { query } = useRoute();
  const setAddress = useSetAddress();
  const outer = useEdit();
  const info = useReaderInfo();
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(800);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const set = () => setWidth(Math.max(240, Math.round(el.clientWidth || 800)));
    set();
    if (typeof ResizeObserver !== 'function') return;
    const o = new ResizeObserver(set);
    o.observe(el);
    return () => o.disconnect();
  }, []);

  // The range first asked for: the address's, else the timeline's own (as written; the server reads them).
  const initial = useRef(
    embedded
      ? { from: from ?? null, to: to ?? null }
      : { from: query.get('from') ?? from ?? null, to: query.get('to') ?? to ?? null },
  );
  const [view, setView] = useState<View | null>(null);
  const viewRef = useRef<View | null>(null);
  viewRef.current = view;
  /** The window of positions last asked for, in `u`, and the request for it (null: the first, from the address). */
  const fetched = useRef<{ u0: number; u1: number } | null>(null);
  const [req, setReq] = useState<{ lo: number; hi: number; width: number } | null>(null);
  const laneQ = lanes.map((l) => `lane=${encodeURIComponent(laneParam(l))}`).join('&');
  const apiPath = !lanes.length
    ? null
    : req
      ? `timeline-view?${laneQ}&lo=${req.lo}&hi=${req.hi}&width=${req.width}`
      : `timeline-view?${laneQ}${initial.current.from ? `&from=${encodeURIComponent(initial.current.from)}` : ''}${
          initial.current.to ? `&to=${encodeURIComponent(initial.current.to)}` : ''
        }&width=${width}`;
  const r = useTimeline<ViewData>(
    apiPath && saved ? apiPath + '&saved=' + encodeURIComponent(saved) : apiPath,
    lanes,
  );
  // What is drawn stays while the next window loads.
  const [data, setData] = useState<ViewData | null>(null);
  useEffect(() => {
    if (!r.data) return;
    setData(r.data);
    // Keep the chosen mark's panel on the current version too.
    setChosen((old) => {
      if (!old) return null;
      for (const lane of r.data!.lanes)
        for (const row of lane.rows) {
          const next = row.marks.find((m) => m.id === old.id);
          if (next) return next;
        }
      return null;
    });
    if (!viewRef.current) {
      const all = viewOf(scale, r.data.range.lo, r.data.range.hi, width);
      fetched.current = { u0: all.u0, u1: all.u1 };
      setView(initial.current.from || initial.current.to ? all : (fitted(scale, r.data.lanes, width) ?? all));
    }
  }, [r.data]);
  useEffect(() => setView((v) => (v && v.width !== width ? { ...v, width } : v)), [width]);

  // A new window when the view leaves the one asked for, or is zoomed far into it.
  useEffect(() => {
    if (!view) return;
    const t = setTimeout(() => {
      const f = fetched.current;
      const span = view.u1 - view.u0;
      if (f && view.u0 >= f.u0 - 1e-12 && view.u1 <= f.u1 + 1e-12 && f.u1 - f.u0 <= span * 6) return;
      const u0 = Math.max(0, view.u0 - span);
      const u1 = Math.min(scale.extent, view.u1 + span);
      fetched.current = { u0, u1 };
      setReq({
        lo: scale.p(u0),
        hi: scale.p(u1) + 1,
        width: Math.min(4000, Math.round(((u1 - u0) / span) * view.width)),
      });
    }, 150);
    return () => clearTimeout(t);
  }, [view, scale]);

  const axis: Axis | null = useMemo(() => (view ? axisTicks(cal, scale, view) : null), [cal, scale, view]);

  // The range in the address, as the calendar writes it, once the view settles.
  useEffect(() => {
    if (!view || !axis || embedded) return;
    const t = setTimeout(() => {
      const whole = view.u0 <= 1e-9 && view.u1 >= scale.extent - 1e-9;
      setAddress((q) => {
        if (whole) {
          q.delete('from');
          q.delete('to');
          return;
        }
        const { lo, hi } = viewRange(scale, view);
        const s = scale;
        try {
          q.set('from', cal.format(lo, axis.detail));
          q.set('to', cal.format(Math.max(lo, Math.min(hi, s.hi) - 1), axis.detail));
        } catch {
          /* beyond the calendar: the address keeps what it had */
        }
      }, true);
    }, 400);
    return () => clearTimeout(t);
  }, [view]);

  // ---- moving the view
  const zoomBy = useCallback(
    (factor: number, at?: number) =>
      setView((v) => (v ? zoomView(scale, v, factor, at ?? v.width / 2, 1) : v)),
    [scale],
  );
  const panBy = useCallback((dx: number) => setView((v) => (v ? panView(scale, v, dx) : v)), [scale]);
  const whole = useCallback(
    () => setView((v) => (v ? { u0: 0, u1: scale.extent, width: v.width } : v)),
    [scale],
  );

  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const dragged = useRef(false);
  const downAt = useRef<{ x: number; y: number } | null>(null);
  const localX = (clientX: number) => clientX - (box.current?.getBoundingClientRect().left ?? 0);
  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!(e.target as Element).closest('.tl-plot')) return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.current.size === 1) {
      dragged.current = false;
      downAt.current = { x: e.clientX, y: e.clientY };
    }
  };
  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const ps = pointers.current;
    const was = ps.get(e.pointerId);
    if (!was) return;
    if (ps.size === 1) {
      const d = downAt.current;
      if (!dragged.current && d && Math.hypot(e.clientX - d.x, e.clientY - d.y) > 4) {
        dragged.current = true;
        try {
          // Kept while the pointer is outside the timeline; a pointer the browser no longer tracks is let go.
          (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
        } catch {
          /* no active pointer with that id */
        }
      }
      if (dragged.current) panBy(was.x - e.clientX);
      ps.set(e.pointerId, { x: e.clientX, y: e.clientY });
      return;
    }
    // Two fingers: pinch about their middle.
    const [a, b] = [...ps.entries()];
    const other = a![0] === e.pointerId ? b![1] : a![1];
    const before = Math.abs(was.x - other.x);
    const after = Math.abs(e.clientX - other.x);
    ps.set(e.pointerId, { x: e.clientX, y: e.clientY });
    dragged.current = true;
    if (before > 10 && after > 10) zoomBy(after / before, localX((e.clientX + other.x) / 2));
  };
  const onPointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    pointers.current.delete(e.pointerId);
  };
  // The wheel zooms (or pans, sideways or with Shift) over a lane or the axis; elsewhere the page scrolls.
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const wheel = (e: WheelEvent) => {
      if (!(e.target as Element | null)?.closest?.('.tl-plot')) return;
      // In a document the page scrolls past it; Ctrl (or a pinch, which browsers send with Ctrl) zooms.
      if (embedded && !e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const dx = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.shiftKey ? e.deltaY : 0;
      if (dx) panBy(dx);
      else zoomBy(Math.exp(-e.deltaY * 0.0015), localX(e.clientX));
    };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => el.removeEventListener('wheel', wheel);
  }, [panBy, zoomBy, embedded]);

  // ---- the as-of date from the axis
  const setAsOf = (p: number) => {
    if (!axis || embedded) return;
    try {
      const text = cal.format(p, axis.detail);
      setAddress((q) => q.set('asOf', text));
    } catch {
      /* outside the calendar */
    }
  };

  // ---- marks: the tooltip and the panel
  const [tip, setTip] = useState<Tip | null>(null);
  const [chosen, setChosen] = useState<Mark | null>(null);
  /** Where focus goes back to when the panel closes: the mark chosen. */
  const returnTo = useRef<HTMLElement | SVGElement | null>(null);
  const closePanel = () => {
    setChosen(null);
    const el = returnTo.current;
    if (el && el.isConnected) el.focus();
  };
  const show = (m: Mark, el: Element) => {
    const b = box.current?.getBoundingClientRect();
    const r0 = el.getBoundingClientRect();
    setTip({ mark: m, x: r0.left - (b?.left ?? 0) + r0.width / 2, y: r0.bottom - (b?.top ?? 0) + 4 });
  };

  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const t = e.target as HTMLElement;
    const onMark = t.dataset.tlMark !== undefined;
    if (e.key === 'Escape') {
      setTip(null);
      if (chosen) closePanel();
      return;
    }
    if (onMark && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) {
      // The next or previous mark of the lane, in date order.
      const all = [...(t.closest('svg')?.querySelectorAll<SVGElement>('[data-tl-mark]') ?? [])];
      const i = all.indexOf(t as unknown as SVGElement);
      const next = all[i + (e.key === 'ArrowRight' ? 1 : -1)];
      if (next) {
        e.preventDefault();
        next.focus();
      }
      return;
    }
    if (t.closest('input, select, textarea, button, a')) return;
    const w = viewRef.current?.width ?? width;
    switch (e.key) {
      case 'ArrowLeft':
        e.preventDefault();
        panBy(-(e.shiftKey ? w : w / 5));
        break;
      case 'ArrowRight':
        e.preventDefault();
        panBy(e.shiftKey ? w : w / 5);
        break;
      case '+':
      case '=':
        e.preventDefault();
        zoomBy(1.6);
        break;
      case '-':
      case '_':
        e.preventDefault();
        zoomBy(1 / 1.6);
        break;
      case '0':
      case 'Home':
        e.preventDefault();
        whole();
        break;
    }
  };

  const edit = useMemo(
    () => ({
      writable: info?.writable === true && !embedded,
      saved: (s: Saved | null) => {
        if (s) r.reload();
        outer.saved(s);
      },
    }),
    [info?.writable, embedded, outer, r],
  );

  const changeLane = (i: number, l: LaneSpec | null) => {
    if (!onLanes) return;
    const next = [...lanes];
    if (l) next[i] = l;
    else next.splice(i, 1);
    onLanes(next);
  };

  if (!lanes.length) return <Empty>No lanes yet: add one above.</Empty>;
  if (r.error && !data) return <ErrorNote error={r.error} onRetry={r.reload} />;
  const v = view;
  return (
    <EditContext.Provider value={edit}>
      <div className="tl" data-testid="timeline-chart">
        <div className="tl-controls" role="toolbar" aria-label="Move the timeline">
          <button
            type="button"
            className="small"
            onClick={() => panBy(-(v?.width ?? width) / 3)}
            aria-label="Earlier"
          >
            ←
          </button>
          <button type="button" className="small" onClick={() => zoomBy(1 / 1.6)} aria-label="Zoom out">
            −
          </button>
          <button type="button" className="small" onClick={() => zoomBy(1.6)} aria-label="Zoom in">
            +
          </button>
          <button
            type="button"
            className="small"
            onClick={() => panBy((v?.width ?? width) / 3)}
            aria-label="Later"
          >
            →
          </button>
          <button type="button" className="small link-button" onClick={whole}>
            The whole span
          </button>
          {v && (
            <span className="muted small-text tl-range" data-testid="timeline-range" aria-live="polite">
              {rangeWords(cal, scale, v, axis)}
            </span>
          )}
          {r.loading && <span className="muted small-text"> · loading…</span>}
        </div>
        <div
          ref={box}
          className="tl-box"
          role="group"
          aria-label={`${label}. Arrow keys move it, + and − zoom${embedded ? ' (or Ctrl and the wheel)' : ''}, 0 shows the whole span; Tab visits the marks in date order.`}
          tabIndex={0}
          onKeyDown={onKeyDown}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
          data-testid="timeline-box"
        >
          {!v || !axis || !data ? (
            <Loading />
          ) : (
            <>
              <svg
                className="tl-plot tl-axis"
                width={v.width}
                height={AXIS_H}
                role={embedded ? 'img' : 'button'}
                {...(embedded ? {} : { tabIndex: 0 })}
                aria-label={
                  embedded
                    ? `The axis${data.cursor ? `, as of ${data.cursor.text}` : ''}`
                    : `The axis${data.cursor ? `, as of ${data.cursor.text}` : ''}: choose a point to read the wiki as of that date (Enter: the middle of the view).`
                }
                data-testid="timeline-axis"
                onClick={(e) => {
                  if (dragged.current) return;
                  setAsOf(pAt(scale, v, localX(e.clientX)));
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    setAsOf(pAt(scale, v, v.width / 2));
                  }
                }}
              >
                <AxisDrawing s={scale} v={v} axis={axis} cursor={data.cursor} />
              </svg>
              {data.lanes.map((lane, i) => (
                <LaneView
                  key={`${i}:${lane.param}`}
                  lane={lane}
                  v={v}
                  scale={scale}
                  cursor={data.cursor}
                  onShow={show}
                  onHide={() => setTip(null)}
                  onChoose={(m) => {
                    if (dragged.current) return;
                    setTip(null);
                    returnTo.current = document.activeElement as HTMLElement | null;
                    setChosen(m);
                  }}
                  onZoomTo={(lo, hi) => setView((x) => (x ? viewOf(scale, lo, hi, x.width) : x))}
                  {...(onLanes ? { onChange: (l: LaneSpec | null) => changeLane(i, l) } : {})}
                  removable={removable === true}
                />
              ))}
              {tip && <Tooltip tip={tip} width={v.width} />}
            </>
          )}
        </div>
        {chosen && <MarkPanel key={chosen.id} mark={chosen} onClose={closePanel} />}
      </div>
    </EditContext.Provider>
  );
}

/** With no range asked for, the view opens on what the lanes hold (a little either side), never wider than the span. */
function fitted(s: AgeScale, lanes: readonly Lane[], width: number): View | null {
  const ext = lanes.map((l) => l.extent).filter((e): e is { lo: number; hi: number } => e !== null);
  if (!ext.length) return null;
  const v = viewOf(s, Math.min(...ext.map((e) => e.lo)), Math.max(...ext.map((e) => e.hi)), width);
  const pad = Math.max((v.u1 - v.u0) * 0.06, 1e-9);
  return { u0: Math.max(0, v.u0 - pad), u1: Math.min(s.extent, v.u1 + pad), width };
}

/** The view's range in words: “5A 800 – 5A 931”. */
function rangeWords(cal: WikiCalendar, s: AgeScale, v: View, axis: Axis | null): string {
  if (!axis) return '';
  const { lo, hi } = viewRange(s, v);
  try {
    return `${cal.format(lo, axis.detail)} – ${cal.format(Math.max(lo, Math.min(hi, s.hi) - 1), axis.detail)}`;
  } catch {
    return '';
  }
}

function Tooltip({ tip, width }: { tip: Tip; width: number }) {
  const m = tip.mark;
  const left = Math.max(4, Math.min(width - 264, tip.x - 130));
  return (
    <div className="tl-tip" role="tooltip" style={{ left, top: tip.y }} data-testid="timeline-tip">
      <strong>{m.label}</strong>
      <div>
        {m.date} <span className="muted">({m.precision})</span>
      </div>
      {m.truth !== 'true' && (
        <div>
          <Truth truth={m.truth} {...(m.reason ? { reason: m.reason } : {})} />
        </div>
      )}
      {m.canon === 'deduction' && <div className="muted">A deduction</div>}
      {(m.role || m.side) && (
        <div className="muted">
          {m.role ? `as ${m.role}` : ''}
          {m.role && m.side ? ', ' : ''}
          {m.side ? `on the side of ${m.side}` : ''}
        </div>
      )}
    </div>
  );
}

// ------------------------------------------------------------------------------------------------- one lane

function LaneView({
  lane,
  v,
  scale,
  cursor,
  onShow,
  onHide,
  onChoose,
  onZoomTo,
  onChange,
  removable,
}: {
  lane: Lane;
  v: View;
  scale: AgeScale;
  cursor: CursorData | null;
  onShow: (m: Mark, el: Element) => void;
  onHide: () => void;
  onChoose: (m: Mark) => void;
  onZoomTo: (lo: number, hi: number) => void;
  onChange?: (l: LaneSpec | null) => void;
  removable: boolean;
}) {
  // A pan or wheel gesture changes only the horizontal projection. In
  // dense lanes, reuse the drawn SVG while it covers the requested range.
  // Recompute label collisions and pixel-sized glyphs once movement stops.
  const [base, setBase] = useState(v);
  const dense = useMemo(
    () => lane.rows.reduce((n, row) => n + row.marks.length + (row.bins?.length ?? 0), 0) > 100,
    [lane],
  );
  const span = v.u1 - v.u0;
  const ratio = (base.u1 - base.u0) / span;
  const offset = ((base.u0 - v.u0) * v.width) / span;
  const covered =
    (v.u0 >= base.u0 && v.u1 <= base.u1) ||
    (lane.extent && scale.u(lane.extent.lo) >= base.u0 && scale.u(lane.extent.hi) <= base.u1);
  const drawing =
    dense &&
    covered &&
    base.width === v.width &&
    ratio >= 0.8 &&
    ratio <= 1.25 &&
    Math.abs(offset) < v.width / 3
      ? base
      : v;
  useEffect(() => {
    if (!dense || base === v) return;
    if (drawing === v) {
      setBase(v);
      return;
    }
    const timer = setTimeout(() => setBase(v), 140);
    return () => clearTimeout(timer);
  }, [dense, base, v, drawing]);
  const actions = useRef({ onShow, onHide, onChoose, onZoomTo });
  actions.current = { onShow, onHide, onChoose, onZoomTo };
  const X = placer(scale, drawing);
  const height = Math.max(1, lane.rows.length) * ROW_H + 4;
  // The marks in view, each with its row and extent; drawn (and visited by the keyboard) in date order.
  const placed = useMemo(() => {
    const out: { m: Mark; row: number; x0: number; x1: number }[] = [];
    lane.rows.forEach((row, i) => {
      for (const m of row.marks) {
        const e = extentOf(m, X, drawing.width);
        if (e) out.push({ m, row: i, ...e });
      }
    });
    // Labels: inside a bar wide enough, else after the mark when the row has room before the next.
    const byRow = new Map<number, typeof out>();
    for (const p of out) {
      const row = byRow.get(p.row);
      if (row) row.push(p);
      else byRow.set(p.row, [p]);
    }
    const labels = new Map<string, { x: number; inside: boolean }>();
    for (const ps of byRow.values()) {
      ps.sort((a, b) => a.x0 - b.x0);
      // Where the row's labels already stand: a label that would run into one is left out (the mark still says
      // itself in its tooltip and to a screen reader), so overlapping marks never write over each other.
      let freeFrom = -Infinity;
      ps.forEach((p, k) => {
        if (p.m.shape.kind === 'value') return;
        const text = textWidth(p.m.label);
        const next = ps[k + 1]?.x0 ?? drawing.width;
        const inside = Math.max(p.x0, 0) + 4;
        const after = Math.max(p.x1, p.x0 + 6) + 4;
        if (p.x1 - p.x0 > text + 10 && inside >= freeFrom && inside + text <= Math.max(p.x1, 0)) {
          labels.set(p.m.id, { x: inside, inside: true });
          freeFrom = inside + text + 6;
        } else if (next - after > text + 6 && after >= freeFrom) {
          labels.set(p.m.id, { x: after, inside: false });
          freeFrom = after + text + 6;
        }
      });
    }
    out.sort(
      (a, b) =>
        (a.m.sequencePos ?? a.m.sort) - (b.m.sequencePos ?? b.m.sort) ||
        (a.m.sequence ?? 0) - (b.m.sequence ?? 0) ||
        a.row - b.row,
    );
    return { out, labels };
  }, [lane, drawing, scale]);
  // Only the horizontal positions change while panning and zooming.
  const bins = useMemo(() => {
    const all = lane.rows.flatMap((row, i) => (row.bins ?? []).map((b) => ({ b, row: i })));
    const most = Math.max(1, ...all.map((x) => x.b.count));
    return all.map(({ b, row }) => {
      const h = 3 + (MARK_H - 3) * (Math.log10(1 + b.count) / Math.log10(1 + most));
      const y = row * ROW_H + MARK_TOP + (MARK_H - h);
      const words = `${b.count} ${b.count === 1 ? 'item' : 'items'}${b.names.length ? `: ${b.names.join(', ')}${b.count > b.names.length ? '…' : ''}` : ''}`;
      return { b, h, y, words, title: <title>{words}</title> };
    });
  }, [lane]);
  const marks = useMemo(
    () => (
      <>
        {bins.map(({ b, h, y, words, title }, k) => {
          const a = X(b.lo);
          const z = Math.max(X(b.hi), a + 2);
          if (z < 0 || a > drawing.width) return null;
          return (
            <rect
              x={a}
              y={y}
              width={z - a}
              height={h}
              key={`bin${k}`}
              className="tl-bin"
              tabIndex={0}
              role="button"
              aria-label={`${words}. Zoom in to see them.`}
              data-tl-mark=""
              onClick={() => actions.current.onZoomTo(b.lo, b.hi)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  actions.current.onZoomTo(b.lo, b.hi);
                }
              }}
            >
              {title}
            </rect>
          );
        })}
        {placed.out.map(({ m, row, x0 }) => {
          const y = row * ROW_H + MARK_TOP;
          const lab = placed.labels.get(m.id);
          const glyph = standingGlyph(m);
          return (
            <g
              key={`${row}:${m.id}`}
              className={standingClass(m)}
              tabIndex={0}
              role="button"
              aria-label={markWords(m)}
              data-tl-mark=""
              data-testid="timeline-mark"
              onMouseEnter={(e) => actions.current.onShow(m, e.currentTarget)}
              onMouseLeave={() => actions.current.onHide()}
              onFocus={(e) => actions.current.onShow(m, e.currentTarget)}
              onBlur={() => actions.current.onHide()}
              onClick={() => actions.current.onChoose(m)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  actions.current.onChoose(m);
                }
              }}
            >
              {drawMark(m, X, y, MARK_H, drawing.width)}
              {glyph && (
                <text className="tl-glyph" x={Math.max(2, x0) - 9} y={y + 11}>
                  {glyph}
                </text>
              )}
              {lab && (
                <text className={lab.inside ? 'tl-label tl-label-in' : 'tl-label'} x={lab.x} y={y + 11}>
                  {m.label}
                </text>
              )}
            </g>
          );
        })}
      </>
    ),
    [placed, bins, drawing, scale],
  );
  const currentX = placer(scale, v);
  const undated = lane.rows.filter((r) => r.undated.length > 0);
  return (
    <section className="tl-lane" aria-label={`Lane: ${lane.name}`} data-testid="timeline-lane">
      <LaneHeader lane={lane} {...(onChange ? { onChange } : {})} removable={removable} />
      {lane.ambiguous ? (
        <AmbiguousLane lane={lane} {...(onChange ? { onChange } : {})} />
      ) : lane.gone ? (
        <p className="muted small-text">{lane.gone}</p>
      ) : lane.rows.length === 0 ? (
        <p className="muted small-text">Nothing to draw in this lane.</p>
      ) : (
        <div
          className="tl-layer-stack"
          role="group"
          aria-label={`${lane.name}: ${placed.out.length} marks in view`}
        >
          <svg className="tl-plot" width={v.width} height={height}>
            {lane.bands.map((b, i) => {
              const a = b.from ? currentX(b.from.lo) : -40;
              const z = b.to ? currentX(b.to.hi) : v.width + 40;
              return z > 0 && a < v.width ? (
                <rect
                  key={b.uid}
                  className={`tl-life-band tl-life-band-${i % 2}`}
                  x={a}
                  y={0}
                  width={Math.max(0, z - a)}
                  height={height}
                >
                  <title>{b.name}</title>
                </rect>
              ) : null;
            })}
            <AgeLines s={scale} v={v} height={height} />
            {lane.rows.map((row, i) => (
              <g key={row.id} className="tl-row">
                <line
                  className="tl-row-line"
                  x1={0}
                  x2={v.width}
                  y1={i * ROW_H + ROW_H}
                  y2={i * ROW_H + ROW_H}
                />
                <text className="tl-row-label" x={4} y={i * ROW_H + 10}>
                  {row.label}
                  {row.bins ? ` · ${row.total.toLocaleString('en-GB')} in all, counted` : ''}
                </text>
              </g>
            ))}
            {cursor && <Cursor s={scale} v={v} cursor={cursor} top={0} height={height} />}
            {!dense && marks}
          </svg>
          {dense && (
            <div
              className="tl-mark-layer"
              style={{ transform: drawing === v ? undefined : `translateX(${offset}px) scaleX(${ratio})` }}
            >
              <svg className="tl-plot" width={v.width} height={height}>
                {marks}
              </svg>
            </div>
          )}
        </div>
      )}
      {(lane.more || lane.goneMembers) && <p className="muted small-text">{lessWords(lane)}</p>}
      {undated.length > 0 && <UndatedList rows={undated} />}
    </section>
  );
}

/** A lane's name and (on the Timelines page) Remove. */
function LaneHeader({
  lane,
  onChange,
  removable,
}: {
  lane: Lane;
  onChange?: (l: LaneSpec | null) => void;
  removable: boolean;
}) {
  const spec = lane.spec;
  return (
    <div className="tl-lane-head">
      <h3 className="small-heading">
        {lane.href ? <WLink href={lane.href}>{lane.name}</WLink> : lane.name}
        {lane.type && <span className="muted small-text"> · {lane.type}</span>}
      </h3>
      {onChange && spec.kind === 'all' && <NarrowAll spec={spec} onChange={onChange} />}
      {removable && onChange && (
        <button
          type="button"
          className="small link-button"
          onClick={() => onChange(null)}
          aria-label={`Remove the lane ${lane.name}`}
        >
          Remove
        </button>
      )}
    </div>
  );
}

/** What a lane cannot place: listed beside it, never drawn; the owner adds an event's date or edits a fact here. */
function UndatedList({ rows }: { rows: Row[] }) {
  return (
    <details className="tl-undated" data-testid="timeline-undated">
      <summary className="small-text">
        Not on the timeline (no date): {rows.reduce((n, r) => n + r.undatedTotal, 0)}
      </summary>
      <ul className="plain-list small-text">
        {rows.flatMap((row) =>
          row.undated.map((u, i) => (
            <li key={`${row.id}:${i}`}>
              <span className="muted">{row.label}: </span>
              {u.fact ? (
                <EditableFact fact={u.fact} label={u.label}>
                  {u.href ? <WLink href={u.href}>{u.label}</WLink> : u.label}
                </EditableFact>
              ) : u.href ? (
                <WLink href={u.href}>{u.label}</WLink>
              ) : (
                u.label
              )}
              <span className="muted"> · {u.reason}</span>
              {row.key === 'events' && u.entity && !u.fact && (
                <AddFact
                  target={{
                    entity: u.entity,
                    property: 'date',
                    fixed: true,
                    title: `The date of ${u.label}`,
                  }}
                  className="inline-add"
                >
                  Add its date
                </AddFact>
              )}
            </li>
          )),
        )}
      </ul>
    </details>
  );
}

export { useAddressLanes, type TimelineSummary } from './timeline-common';

// ------------------------------------------------------------------------------------------------- views

/** A link to the Timelines page with these lanes (repeated `lane=` parameters), keeping the reader's date. */
export function TimelineLink({
  lanes,
  children,
  className,
}: {
  lanes: readonly LaneSpec[];
  children: ReactNode;
  className?: string;
}) {
  const { navigate } = useRoute();
  const { asOf } = useReaderParams();
  const inner = `/w/timeline?${timelineSearch({ lanes, ...(asOf ? { asOf } : {}) })}`;
  return (
    <a
      href={`${BASE}${inner}`}
      className={className}
      onClick={(e) => {
        if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        e.preventDefault();
        navigate(inner);
        window.scrollTo?.(0, 0);
      }}
    >
      {children}
    </a>
  );
}

/**
 * R1.2 (ADR 0151): “List · Chart”, remembered in the address (`view=chart`; the list is the default, and an old
 * `view=list` link opens it). Everything else in the address (the lanes, the filters, the reader's date) is kept.
 */
export function ViewSwitch({ chart }: { chart: boolean }) {
  const { path, query, navigate } = useRoute();
  const to = (c: boolean) => {
    const q = new URLSearchParams(query);
    if (c) q.set('view', 'chart');
    else q.delete('view');
    const s = q.toString();
    return `${path}${s ? `?${s}` : ''}`;
  };
  const link = (c: boolean, words: string) => (
    <a
      href={`${BASE}${to(c)}`}
      className={chart === c ? 'on' : ''}
      {...(chart === c ? { 'aria-current': 'page' as const } : {})}
      onClick={(e) => {
        if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        e.preventDefault();
        navigate(to(c), { replace: true });
      }}
    >
      {words}
    </a>
  );
  return (
    <nav className="tl-switch" aria-label="How to show the timeline">
      {link(false, 'List')}
      {link(true, 'Chart')}
    </nav>
  );
}

/** Whether the address asks for the chart (`view=chart`). */
export function useChartView(): boolean {
  return useRoute().query.get('view') === 'chart';
}

/** The lanes from the address, else the given ones; a change goes into the address. */
function useLanes(fallback: readonly LaneSpec[]): [LaneSpec[], (l: LaneSpec[]) => void] {
  const fromAddress = useAddressLanes();
  const setAddress = useSetAddress();
  const lanes = useMemo(() => fromAddress ?? [...fallback], [fromAddress, fallback]);
  const set = useCallback(
    (next: LaneSpec[]) =>
      setAddress((q) => {
        q.delete('lane');
        for (const l of next) q.append('lane', laneParam(l));
      }),
    [setAddress],
  );
  return [lanes, set];
}

/** An entity's Timeline tab: the list (R1.2), or the chart with `view=chart`. */
export function EntityTimeline({ uid, name }: { uid: string; name: string }) {
  const fallback = useMemo<LaneSpec[]>(() => [{ kind: 'entity', entity: uid }], [uid]);
  const [lanes, setLanes] = useLanes(fallback);
  const chart = useChartView();
  return (
    <>
      <div className="tl-tab-head">
        <ViewSwitch chart={chart} />
        <TimelineLink lanes={lanes} className="small-text">
          Open in Timelines
        </TimelineLink>
      </div>
      {chart ? (
        <TimelineChart lanes={lanes} onLanes={setLanes} label={`The timeline of ${name}`} />
      ) : (
        <TimelineList lanes={lanes} label={`The timeline of ${name}`} />
      )}
    </>
  );
}

/** Chronology: the whole wiki's events, as the list (R1.2) or the chart. */
export function ChronologyTimeline() {
  const { query } = useRoute();
  const fallback = useMemo<LaneSpec[]>(() => [{ kind: 'all' }], []);
  const [lanes, setLanes] = useLanes(fallback);
  const chart = useChartView();
  const setAddress = useSetAddress();
  return (
    <>
      <ViewSwitch chart={chart} />
      {chart ? (
        <TimelineChart lanes={lanes} onLanes={setLanes} label="Every dated event in the wiki" />
      ) : (
        <TimelineList
          lanes={lanes}
          from={query.get('from')}
          to={query.get('to')}
          label="Every dated event in the wiki"
          onShowAll={() =>
            setAddress((q) => {
              q.delete('from');
              q.delete('to');
            })
          }
        />
      )}
    </>
  );
}

// ------------------------------------------------------------------------------------------------- pages

/** `/w/timelines`: the saved timelines, and a new one. */
export function TimelinesPage() {
  useTabTitle('Timelines');
  const r = useLiveRead<{ timelines: TimelineSummary[] }>('timelines', (s) => !!s.timelines);
  const writable = useReaderInfo()?.writable === true;
  if (r.error && r.data === undefined) return <ErrorNote error={r.error} onRetry={r.reload} />;
  if (!r.data) return <Loading />;
  return (
    <article>
      <RefreshError of={r} />
      <h1>Timelines</h1>
      <p className="muted small-text">
        Lanes of entities, lives, collections, saved searches or the whole wiki, drawn over the world’s
        calendar.
        {writable ? ' Build one and save it; add an entity to one from its page.' : ''}
      </p>
      <p>
        <WLink href="/w/timeline" className="button-link">
          New timeline
        </WLink>
      </p>
      {r.data.timelines.length === 0 ? (
        <Empty>No saved timelines yet.</Empty>
      ) : (
        <ul className="collection-list" data-testid="timeline-list">
          {r.data.timelines.map((t) => (
            <li key={t.uid}>
              <WLink href={t.href}>{t.title}</WLink> <span className="muted small-text">· {t.words}</span>
              {(t.from || t.to) && (
                <span className="muted small-text">
                  {' '}
                  · {t.from ?? 'the beginning'} – {t.to ?? 'the end'}
                </span>
              )}
              {t.description && <div className="small-text">{t.description}</div>}
            </li>
          ))}
        </ul>
      )}
    </article>
  );
}

/** Adding a lane: any name, a collection, a saved search (Browse's filters), or the whole wiki. */
function AddLane({ onAdd }: { onAdd: (l: LaneSpec) => void }) {
  const info = useReaderInfo();
  const [kind, setKind] = useState<LaneSpec['kind']>('entity');
  const [name, setName] = useState('');
  const [collection, setCollection] = useState('');
  const [type, setType] = useState('');
  const [text, setText] = useState('');
  const [participant, setParticipant] = useState('');
  const cols = useLiveRead<{ collections: { uid: string; title: string }[] }>(
    kind === 'collection' ? 'collections' : null,
    (s) => !!s.collections,
  );
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (kind === 'entity' && name.trim()) onAdd({ kind: 'entity', entity: name.trim() });
    else if (kind === 'collection' && collection) onAdd({ kind: 'collection', collection });
    else if (kind === 'query') {
      const query: LaneQuery = { ...(type ? { type } : {}), ...(text.trim() ? { text: text.trim() } : {}) };
      onAdd({ kind: 'query', query });
    } else if (kind === 'all')
      onAdd({
        kind: 'all',
        ...(type ? { type } : {}),
        ...(text.trim() ? { text: text.trim() } : {}),
        ...(participant.trim() ? { participant: participant.trim() } : {}),
      });
    else return;
    setName('');
    setText('');
    setParticipant('');
  };
  const types = (info?.types ?? []).filter((t) => t.key !== 'image');
  return (
    <form className="tl-add" onSubmit={submit} aria-label="Add a lane">
      <label className="small-text">
        A lane of{' '}
        <select value={kind} onChange={(e) => setKind(e.target.value as LaneSpec['kind'])}>
          <option value="entity">an entity or a life (any name)</option>
          <option value="collection">a collection</option>
          <option value="query">a search (as Browse)</option>
          <option value="all">the whole wiki</option>
        </select>
      </label>
      {kind === 'entity' && (
        <label className="small-text">
          Name <input value={name} onChange={(e) => setName(e.target.value)} size={18} />
        </label>
      )}
      {kind === 'collection' &&
        (cols.data ? (
          <label className="small-text">
            Collection{' '}
            <select value={collection} onChange={(e) => setCollection(e.target.value)}>
              <option value="">Choose…</option>
              {cols.data.collections.map((c) => (
                <option key={c.uid} value={c.uid}>
                  {c.title}
                </option>
              ))}
            </select>
          </label>
        ) : (
          <span className="muted small-text">Loading the collections…</span>
        ))}
      {(kind === 'query' || kind === 'all') && (
        <>
          <label className="small-text">
            Type{' '}
            <select value={type} onChange={(e) => setType(e.target.value)}>
              <option value="">{kind === 'all' ? 'events' : 'any'}</option>
              {types.map((t) => (
                <option key={t.key} value={t.key}>
                  {TYPE_NAMES[t.key] ?? t.label}
                </option>
              ))}
            </select>
          </label>
          <label className="small-text">
            Words <input value={text} onChange={(e) => setText(e.target.value)} size={12} />
          </label>
        </>
      )}
      {kind === 'all' && (
        <label className="small-text">
          Participant <input value={participant} onChange={(e) => setParticipant(e.target.value)} size={12} />
        </label>
      )}
      <button type="submit" className="small">
        Add the lane
      </button>
    </form>
  );
}

/**
 * The range chosen, as written in the world's calendar; the chart starts again from it. DASH-9: “From” and “To” hold the
 * range that applies (the address's, as the chart leaves it, else the saved timeline's own), never blank over a range.
 */
function RangeForm({
  onRange,
  from: own,
  to: ownTo,
}: {
  onRange: (from: string, to: string) => void;
  from?: string | null;
  to?: string | null;
}) {
  const { query } = useRoute();
  const nowFrom = query.get('from') ?? own ?? '';
  const nowTo = query.get('to') ?? ownTo ?? '';
  const [from, setFrom] = useState(nowFrom);
  const [to, setTo] = useState(nowTo);
  useEffect(() => setFrom(nowFrom), [nowFrom]);
  useEffect(() => setTo(nowTo), [nowTo]);
  return (
    <form
      className="tl-add"
      aria-label="The range shown"
      onSubmit={(e) => {
        e.preventDefault();
        onRange(from.trim(), to.trim());
      }}
    >
      <label className="small-text">
        From{' '}
        <input value={from} onChange={(e) => setFrom(e.target.value)} size={12} placeholder="the beginning" />
      </label>
      <label className="small-text">
        To <input value={to} onChange={(e) => setTo(e.target.value)} size={12} placeholder="the end" />
      </label>
      <button type="submit" className="small">
        Show
      </button>
    </form>
  );
}

/** The lanes and range being worked on, with the chart: shared by a new timeline and a saved one. */
function Workbench({
  saved,
  lanes,
  setLanes,
  from,
  to,
  label,
}: {
  lanes: LaneSpec[];
  saved?: string;
  setLanes: (l: LaneSpec[]) => void;
  from?: string | null;
  to?: string | null;
  label: string;
}) {
  const setAddress = useSetAddress();
  const [round, setRound] = useState(0);
  const chart = useChartView();
  const { query } = useRoute();
  // A blank end over a saved timeline's own stays blank (`from=` in the address), else the saved one would return.
  const range = (f: string, t: string) => {
    setAddress((q) => {
      if (f) q.set('from', f);
      else if (from) q.set('from', '');
      else q.delete('from');
      if (t) q.set('to', t);
      else if (to) q.set('to', '');
      else q.delete('to');
    });
    setRound((n) => n + 1);
  };
  return (
    <>
      <AddLane onAdd={(l) => setLanes([...lanes, l])} />
      <RangeForm onRange={range} from={from ?? null} to={to ?? null} />
      <ViewSwitch chart={chart} />
      {chart ? (
        <TimelineChart
          saved={saved}
          key={round}
          lanes={lanes}
          onLanes={setLanes}
          removable
          {...(from !== undefined ? { from } : {})}
          {...(to !== undefined ? { to } : {})}
          label={label}
        />
      ) : (
        <TimelineList
          saved={saved}
          key={round}
          lanes={lanes}
          onLanes={setLanes}
          removable
          from={query.get('from') ?? from ?? null}
          to={query.get('to') ?? to ?? null}
          label={label}
          onShowAll={() => range('', '')}
        />
      )}
    </>
  );
}

function useTimelineApi() {
  const api = useProjectApi();
  return useMemo(
    () => ({ post: <T,>(p: string, body: unknown) => api.post<T>(`/wiki/edit/${p}`, body) }),
    [api],
  );
}

interface Changed {
  revision: string;
  timeline: TimelineSummary | null;
  message: string;
}

/** `/w/timeline`: a timeline built from lanes in the address; the owner saves it. */
export function NewTimelinePage() {
  useTabTitle('New timeline');
  const fallback = useMemo<LaneSpec[]>(() => [], []);
  const [lanes, setLanes] = useLanes(fallback);
  const writable = useReaderInfo()?.writable === true;
  return (
    <article>
      <p className="small-text">
        <WLink href="/w/timelines">← Timelines</WLink>
      </p>
      <h1>A timeline</h1>
      <Workbench lanes={lanes} setLanes={setLanes} label="The timeline being built" />
      {writable && lanes.length > 0 && <SaveTimeline lanes={lanes} />}
    </article>
  );
}

function SaveTimeline({ lanes }: { lanes: LaneSpec[] }) {
  const api = useTimelineApi();
  const go = useGo();
  const { query } = useRoute();
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!open)
    return (
      <p>
        <button type="button" className="small" onClick={() => setOpen(true)}>
          Save the timeline
        </button>
      </p>
    );
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return setError('Give it a title.');
    setBusy(true);
    setError(null);
    try {
      const from = query.get('from');
      const to = query.get('to');
      const r = await api.post<Changed>('timeline', {
        title: title.trim(),
        ...(description.trim() ? { description: description.trim() } : {}),
        lanes,
        ...(from ? { from } : {}),
        ...(to ? { to } : {}),
      });
      go(r.timeline!.href);
    } catch (err) {
      setError(said(err));
      setBusy(false);
    }
  };
  return (
    <form className="collection-form" onSubmit={(e) => void submit(e)} aria-label="Save the timeline">
      <p className="muted small-text">
        Its lanes and the range shown are saved; it is read as of whatever date you read it.
      </p>
      <label>
        Title
        <input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} autoFocus />
      </label>
      <label>
        Description <span className="muted">(optional)</span>
        <textarea
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          rows={2}
          maxLength={2000}
        />
      </label>
      {error && (
        <p className="note note-warn" role="alert">
          {error}
        </p>
      )}
      <div className="form-actions">
        <button type="submit" className="small" disabled={busy}>
          {busy ? 'Saving…' : 'Save'}
        </button>
        <button type="button" className="small link-button" onClick={() => setOpen(false)}>
          Cancel
        </button>
      </div>
    </form>
  );
}

interface SavedData extends TimelineSummary {
  state: { lanes: LaneSpec[]; params: string[]; from: unknown; to: unknown };
}

/** `/w/timelines/<slug>`: one saved timeline; the owner saves changes to its lanes and range, renames it, deletes it. */
export function SavedTimelinePage({ slug }: { slug: string }) {
  const r = useLiveRead<SavedData>(
    `saved-timeline?ref=${encodeURIComponent(slug)}&view=0`,
    (s, d) => (d ? includes(s.timelines, d.uid) : !!s.timelines),
    () => !!document.querySelector('[data-timeline-draft=true]'),
  );
  useTabTitle(r.data ? r.data.title : undefined);
  if (r.error && (r.data === undefined || r.error.code === 'NOT_FOUND'))
    return r.error.code === 'NOT_FOUND' ? (
      <article>
        <h1>Timelines</h1>
        <p className="note note-warn" role="alert">
          That timeline is no longer in the wiki. <WLink href="/w/timelines">The saved timelines</WLink>
        </p>
      </article>
    ) : (
      <ErrorNote error={r.error} onRetry={r.reload} />
    );
  if (!r.data) return <Loading />;
  return (
    <>
      <RefreshError of={r} />
      <Saved key={r.data.version} t={r.data} reload={r.reload} />
    </>
  );
}

function Saved({ t, reload }: { t: SavedData; reload: () => void }) {
  const writable = useReaderInfo()?.writable === true;
  const [lanes, setLanes] = useLanes(t.state.lanes);
  const { query } = useRoute();
  const api = useTimelineApi();
  const go = useGo();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(t.title);
  const [description, setDescription] = useState(t.description);
  const changedLanes = lanes.map(laneParam).join('\n') !== t.state.params.join('\n');
  // DASH-9: a blank end in the address (`from=`) is “none”, over the saved one.
  const blank = (x: string | null) => (x === null ? null : x || null);
  const from = blank(query.get('from'));
  const to = blank(query.get('to'));
  const changedRange =
    (query.get('from') !== null && from !== t.from) || (query.get('to') !== null && to !== t.to);
  const change = async (body: Record<string, unknown>) => {
    setBusy(true);
    setError(null);
    try {
      const x = await api.post<Changed>('timeline/change', { timeline: t.uid, version: t.version, ...body });
      setNote(x.message);
      setEditing(false);
      if (x.timeline && x.timeline.slug !== t.slug) go(x.timeline.href);
      else reload();
    } catch (err) {
      setError(said(err));
    } finally {
      setBusy(false);
    }
  };
  const remove = async () => {
    if (!window.confirm(`Delete “${t.title}”? Revert on Wiki review brings it back.`)) return;
    setBusy(true);
    try {
      await api.post<Changed>('timeline/delete', { timeline: t.uid, version: t.version });
      go('/w/timelines');
    } catch (err) {
      setError(said(err));
      setBusy(false);
    }
  };
  return (
    <article data-timeline-draft={editing || busy || changedLanes || changedRange}>
      <p className="small-text">
        <WLink href="/w/timelines">← Timelines</WLink>
      </p>
      <h1 data-testid="timeline-title">{t.title}</h1>
      {t.description && <p>{t.description}</p>}
      <p className="muted small-text">{t.words}</p>
      {writable && (
        <div className="form-actions">
          {(changedLanes || changedRange) && (
            <button
              type="button"
              className="small"
              disabled={busy}
              onClick={() =>
                void change({
                  ...(changedLanes ? { lanes } : {}),
                  ...(changedRange ? { from: from ?? null, to: to ?? null } : {}),
                })
              }
            >
              Save the changes
            </button>
          )}
          <button
            type="button"
            className="small link-button"
            onClick={() => setEditing(!editing)}
            aria-expanded={editing}
          >
            Rename or describe
          </button>
          <button type="button" className="small link-button" onClick={() => void remove()} disabled={busy}>
            Delete
          </button>
        </div>
      )}
      {editing && (
        <form
          className="collection-form"
          aria-label="Rename or describe the timeline"
          onSubmit={(e) => {
            e.preventDefault();
            void change({ title: title.trim(), description: description.trim() });
          }}
        >
          <label>
            Title
            <input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} />
          </label>
          <label>
            Description
            <textarea
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              rows={2}
              maxLength={2000}
            />
          </label>
          <div className="form-actions">
            <button type="submit" className="small" disabled={busy || !title.trim()}>
              Save
            </button>
          </div>
        </form>
      )}
      {note && (
        <p className="note note-ok" role="status">
          {note} It is on Wiki review, where you can revert it.
        </p>
      )}
      {error && (
        <p className="note note-warn" role="alert">
          {error}
        </p>
      )}
      <Workbench saved={t.uid} lanes={lanes} setLanes={setLanes} from={t.from} to={t.to} label={t.title} />
    </article>
  );
}

// ------------------------------------------------------------------------------------------------- add to one

/** “Add to timeline” on an entity's page: the saved timelines, each with Add (or “has a lane”), or a new one. */
export function AddToTimeline({ entity, name }: { entity: string; name: string }) {
  const writable = useReaderInfo()?.writable === true;
  const [open, setOpen] = useState(false);
  if (!writable) return null;
  return open ? (
    <AddToTimelinePanel entity={entity} name={name} onClose={() => setOpen(false)} />
  ) : (
    <button type="button" className="small" onClick={() => setOpen(true)}>
      Add to timeline
    </button>
  );
}

function AddToTimelinePanel({
  entity,
  name,
  onClose,
}: {
  entity: string;
  name: string;
  onClose: () => void;
}) {
  const r = useLiveRead<{
    timelines: { uid: string; title: string; lanes: number; has: boolean; href: string }[];
  }>(`timelines-of?entity=${encodeURIComponent(entity)}`, (s) => !!s.timelines);
  const api = useTimelineApi();
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const add = async (timeline: string) => {
    setBusy(timeline);
    setError(null);
    try {
      const x = await api.post<Changed | { already: true; message: string }>('timeline/add', {
        timeline,
        entity,
      });
      setNote('already' in x ? x.message : `${x.message} It is on Wiki review, where you can revert it.`);
      r.reload();
    } catch (err) {
      setError(said(err));
    } finally {
      setBusy(null);
    }
  };
  return (
    <section
      className="collection-add"
      aria-label={`Add ${name} to a timeline`}
      data-testid="add-to-timeline"
    >
      <h2 className="small-heading">Add {name} to a timeline</h2>
      <RefreshError of={r} />
      {r.error && r.data === undefined ? (
        <ErrorNote error={r.error} onRetry={r.reload} />
      ) : !r.data ? (
        <Loading />
      ) : r.data.timelines.length === 0 ? (
        <p className="muted small-text">You have no saved timelines yet.</p>
      ) : (
        <ul className="plain-list">
          {r.data.timelines.map((t) => (
            <li key={t.uid}>
              <WLink href={t.href}>{t.title}</WLink>{' '}
              <span className="muted small-text">({t.lanes} lanes)</span>{' '}
              {t.has ? (
                <span className="muted small-text">· has a lane of it</span>
              ) : (
                <button
                  type="button"
                  className="small"
                  disabled={busy !== null}
                  onClick={() => void add(t.uid)}
                  aria-label={`Add to ${t.title}`}
                >
                  {busy === t.uid ? 'Adding…' : 'Add'}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      <p>
        <TimelineLink lanes={[{ kind: 'entity', entity }]} className="small-text">
          A new timeline with {name}
        </TimelineLink>
      </p>
      {note && (
        <p className="note note-ok" role="status">
          {note}
        </p>
      )}
      {error && (
        <p className="note note-warn" role="alert">
          {error}
        </p>
      )}
      <p>
        <button type="button" className="small link-button" onClick={onClose}>
          Close
        </button>
      </p>
    </section>
  );
}

/**
 * W5b.2 (ADR 0141): a timeline block, drawn where it stands in a document: read-only, its title (a saved timeline's)
 * and its caption around it, and “Open in Timelines”. The server's HTML says what to draw (`render.ts`).
 */
export function TimelineBlock({
  lanes,
  from,
  to,
  title,
  href,
}: {
  lanes: readonly LaneSpec[];
  from: string | null;
  to: string | null;
  title: string | null;
  href: string;
}) {
  // R1.2 (ADR 0151): the list, or the chart; a document's address is not the block's, so the choice is its own.
  const [chart, setChart] = useState(false);
  return (
    <div className="tl-block" data-testid="timeline-block">
      <div className="tl-block-head">
        {title && <strong>{title}</strong>}
        <span className="tl-switch" role="group" aria-label="How to show the timeline">
          <button type="button" className="link-button" aria-pressed={!chart} onClick={() => setChart(false)}>
            List
          </button>
          <button type="button" className="link-button" aria-pressed={chart} onClick={() => setChart(true)}>
            Chart
          </button>
        </span>
        <WLink href={href} className="small-text">
          Open in Timelines
        </WLink>
      </div>
      {chart ? (
        <TimelineChart lanes={lanes} from={from} to={to} label={title ?? 'A timeline'} embedded />
      ) : (
        <TimelineList lanes={lanes} from={from} to={to} label={title ?? 'A timeline'} embedded />
      )}
    </div>
  );
}
