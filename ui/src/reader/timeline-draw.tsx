/**
 * W5b.1 (ADR 0140; design topic 7): how a timeline's marks are drawn. Every place comes from the shared scale
 * (src/wiki/timescale.ts) and every label from the calendar engine (src/wiki/dates.ts, src/wiki/timeaxis.ts): nothing
 * here works out a date, a month's name or the length of a day by hand.
 *
 * A mark is never drawn more precisely than it is stored: a day is a point; a month or a year the extent it falls
 * within, outlined (unlike a span); an approximate date a faded bar with its centre marked; a bounded date brackets; a
 * relative one a dotted run between the events it is bound by; a span a bar graded across each end at its own
 * precision, a death with an end leaving a gap, an open end running on with an arrow, a start “unknown (by X)” a faded
 * lead-in; a number field its value at its date; a recurring date its ticks (or, where they cannot be told apart, a
 * line and its words). Possibly is faded; unresolved is dashed and marked “?”; contested is marked “≠”.
 */
import type { ReactNode } from 'react';
import type { AgeBand, AgeScale, View } from '../../../src/wiki/timescale';
import { xOf } from '../../../src/wiki/timescale';
import type { Axis } from '../../../src/wiki/timeaxis';

// ------------------------------------------------------------------------------------------------- shapes (server)

export interface Edge {
  lo: number;
  hi: number;
}

export type Shape =
  | { kind: 'point'; lo: number; hi: number }
  | { kind: 'within'; lo: number; hi: number; unit: 'month' | 'year' }
  | { kind: 'approximate'; lo: number; hi: number; centre: Edge }
  | { kind: 'bounded'; lo: number; hi: number }
  | {
      kind: 'relative';
      lo: number | null;
      hi: number | null;
      anchors: { uid: string; name: string; href: string; rel: 'after' | 'before' | 'at' }[];
    }
  | {
      kind: 'span';
      from: Edge | null;
      to: Edge | null;
      open?: 'subject' | 'present' | 'unknown';
      lead?: { lo: number | null };
      gaps?: Edge[];
      lifelong?: true;
    }
  | { kind: 'value'; lo: number; hi: number; value: string }
  | { kind: 'recurring'; lo: number | null; hi: number | null; words: string; ticks: number[] | null };

export type Standing = 'true' | 'possibly' | 'unresolved' | 'contested';

export interface Mark {
  sequencePos?: number;
  sequence?: number;
  moves?: { earlier?: string; later?: string };
  knownAfter?: string[];
  byHand?: boolean;
  id: string;
  kind: 'event' | 'fact' | 'life';
  label: string;
  date: string;
  precision: string;
  shape: Shape;
  truth: Standing;
  reason?: string;
  canon?: 'deduction';
  role?: string;
  side?: string;
  entity?: string;
  fact?: string;
  href?: string;
  life?: string;
  /** R1.2 (ADR 0151): an event's category, its track in the list. */
  category?: string;
  sort: number;
}

export interface Bin {
  lo: number;
  hi: number;
  count: number;
  names: string[];
}

// ------------------------------------------------------------------------------------------------- geometry

/** The tallest row's marks (pixels), and where they sit in a row. */
export const ROW_H = 32;
export const MARK_TOP = 13;
export const MARK_H = 15;

/** A mark's x, kept a little outside the view so a far-off end never makes a huge number. */
export function placer(s: AgeScale, v: View) {
  const pad = 40;
  return (p: number) => Math.max(-pad, Math.min(v.width + pad, xOf(s, v, p)));
}

/** Where a mark lies across the view (null: wholly outside it, or it cannot be placed). */
export function extentOf(
  m: Mark,
  X: (p: number) => number,
  width: number,
): { x0: number; x1: number } | null {
  const sh = m.shape;
  let x0: number;
  let x1: number;
  switch (sh.kind) {
    case 'point':
    case 'within':
    case 'approximate':
    case 'bounded':
    case 'value':
      x0 = X(sh.lo);
      x1 = X(sh.hi);
      break;
    case 'relative':
      if (sh.lo === null && sh.hi === null) return null;
      x0 = sh.lo === null ? -40 : X(sh.lo);
      x1 = sh.hi === null ? width + 40 : X(sh.hi);
      break;
    case 'span': {
      const start = sh.lead ? (sh.lead.lo === null ? -40 : X(sh.lead.lo)) : sh.from ? X(sh.from.lo) : -40;
      x0 = start;
      x1 = sh.to ? X(sh.to.hi) : width + 40;
      break;
    }
    case 'recurring':
      x0 = sh.lo === null ? -40 : X(sh.lo);
      x1 = sh.hi === null ? width + 40 : X(sh.hi);
      break;
  }
  if (x1 < -2 || x0 > width + 2) return null;
  return { x0, x1: Math.max(x1, x0) };
}

const diamond = (x: number, y: number, r: number) =>
  `M${x} ${y - r}L${x + r} ${y}L${x} ${y + r}L${x - r} ${y}Z`;

/** The mark's drawing, in a row whose marks sit between `y` and `y + h`. */
export function drawMark(m: Mark, X: (p: number) => number, y: number, h: number, width: number): ReactNode {
  const sh = m.shape;
  const mid = y + h / 2;
  switch (sh.kind) {
    case 'point': {
      const a = X(sh.lo);
      const b = X(sh.hi);
      return b - a < 5 ? (
        <path className="tl-point" d={diamond(a, mid, 5)} />
      ) : (
        <rect className="tl-point" x={a} y={y} width={b - a} height={h} rx={2} />
      );
    }
    case 'within': {
      const a = X(sh.lo);
      const b = X(sh.hi);
      return b - a < 5 ? (
        <path className="tl-within" d={diamond(a + (b - a) / 2, mid, 5)} />
      ) : (
        <rect className="tl-within" x={a} y={y + 1} width={b - a} height={h - 2} rx={2} />
      );
    }
    case 'approximate': {
      const a = X(sh.lo);
      const b = X(sh.hi);
      const c0 = X(sh.centre.lo);
      const c1 = Math.max(X(sh.centre.hi), c0 + 2);
      return (
        <>
          <rect className="tl-approx" x={a} y={y + 2} width={Math.max(2, b - a)} height={h - 4} rx={3} />
          <rect className="tl-centre" x={c0} y={y} width={c1 - c0} height={h} />
        </>
      );
    }
    case 'bounded':
      return <Brackets a={X(sh.lo)} b={X(sh.hi)} y={y} h={h} className="tl-bounded" />;
    case 'relative': {
      const a = sh.lo === null ? -40 : X(sh.lo);
      const b = sh.hi === null ? width + 40 : X(sh.hi);
      return (
        <>
          <line className="tl-relative" x1={a} x2={b} y1={mid} y2={mid} />
          {sh.lo !== null && <path className="tl-relative-end" d={`M${a + 5} ${y}H${a}V${y + h}H${a + 5}`} />}
          {sh.hi !== null && <path className="tl-relative-end" d={`M${b - 5} ${y}H${b}V${y + h}H${b - 5}`} />}
        </>
      );
    }
    case 'span':
      return <Span sh={sh} X={X} y={y} h={h} width={width} />;
    case 'value': {
      const a = X(sh.lo);
      return (
        <>
          <path className="tl-value" d={diamond(a, mid, 4)} />
          <text className="tl-value-text" x={a + 7} y={mid + 4}>
            {sh.value}
          </text>
        </>
      );
    }
    case 'recurring': {
      const a = sh.lo === null ? -40 : X(sh.lo);
      const b = sh.hi === null ? width + 40 : X(sh.hi);
      if (sh.ticks) {
        const xs = sh.ticks.map(X).filter((x) => x >= -2 && x <= width + 2);
        return (
          <>
            <line className="tl-recurring-line" x1={a} x2={b} y1={mid} y2={mid} />
            {xs.map((x, i) => (
              <line key={i} className="tl-tick" x1={x} x2={x} y1={y + 2} y2={y + h - 2} />
            ))}
          </>
        );
      }
      return <line className="tl-recurring-line tl-recurring-dense" x1={a} x2={b} y1={mid} y2={mid} />;
    }
  }
}

function Brackets({
  a,
  b,
  y,
  h,
  className,
}: {
  a: number;
  b: number;
  y: number;
  h: number;
  className: string;
}) {
  return (
    <g className={className}>
      <path d={`M${a + 5} ${y}H${a}V${y + h}H${a + 5}`} />
      <path d={`M${b - 5} ${y}H${b}V${y + h}H${b - 5}`} />
      <line x1={a} x2={b} y1={y + h / 2} y2={y + h / 2} />
    </g>
  );
}

function Span({
  sh,
  X,
  y,
  h,
  width,
}: {
  sh: Extract<Shape, { kind: 'span' }>;
  X: (p: number) => number;
  y: number;
  h: number;
  width: number;
}) {
  // The solid part runs from the latest its start can be to the earliest its end can be; each end's own extent is
  // drawn graded (lighter), so an end known to a year never looks known to a day.
  const startLo = sh.from ? X(sh.from.lo) : null;
  const startHi = sh.from ? X(sh.from.hi) : null;
  const endLo = sh.to ? X(sh.to.lo) : null;
  const endHi = sh.to ? X(sh.to.hi) : null;
  const runsOn = !sh.to;
  const solidA = startHi ?? startLo ?? -40;
  const solidB = endLo ?? (runsOn ? width + 40 : solidA);
  const leadA = sh.lead ? (sh.lead.lo === null ? -40 : X(sh.lead.lo)) : null;
  const cls = `tl-span${sh.lifelong ? ' tl-lifelong' : ''}`;
  const arrowAt = endHi ?? width;
  return (
    <>
      {leadA !== null && (
        <rect
          className="tl-lead"
          x={leadA}
          y={y + 3}
          width={Math.max(0, (startLo ?? solidB) - leadA)}
          height={h - 6}
        />
      )}
      {startLo !== null && startHi !== null && startHi - startLo > 1 && (
        <rect className={`${cls} tl-edge`} x={startLo} y={y} width={startHi - startLo} height={h} />
      )}
      {sh.from !== null && solidB > solidA && (
        <rect className={cls} x={solidA} y={y} width={solidB - solidA} height={h} />
      )}
      {endLo !== null && endHi !== null && endHi - endLo > 1 && (
        <rect className={`${cls} tl-edge`} x={endLo} y={y} width={endHi - endLo} height={h} />
      )}
      {(sh.gaps ?? []).map((g, i) => {
        const a = X(g.lo);
        const b = X(g.hi);
        return b - a > 0.5 ? (
          <rect key={i} className="tl-gap" x={a} y={y - 1} width={b - a} height={h + 2} />
        ) : null;
      })}
      {sh.open && (
        <path
          className="tl-arrow"
          d={`M${arrowAt - 1} ${y - 2}L${arrowAt + 6} ${y + h / 2}L${arrowAt - 1} ${y + h + 2}Z`}
        />
      )}
    </>
  );
}

/** Truth and canon as classes (the label says them in words). */
export function standingClass(m: Mark): string {
  return [
    'tl-mark',
    `tl-${m.kind}`,
    m.truth !== 'true' ? `tl-${m.truth}` : '',
    m.canon === 'deduction' ? 'tl-deduction' : '',
  ]
    .filter(Boolean)
    .join(' ');
}

/** The glyph beside a mark that is not plain truth. */
export function standingGlyph(m: Mark): string | null {
  return m.truth === 'unresolved' ? '?' : m.truth === 'contested' ? '≠' : null;
}

/** A mark in words, for a screen reader and the tooltip's first line. */
export function markWords(m: Mark): string {
  return [
    m.label,
    `${m.date} (${m.precision})`,
    m.truth !== 'true' ? (m.reason ? `${m.truth}: ${m.reason}` : m.truth) : '',
    m.canon === 'deduction' ? 'a deduction' : '',
    m.role ? `as ${m.role}` : '',
    m.side ? `on the side of ${m.side}` : '',
  ]
    .filter(Boolean)
    .join(', ');
}

/** About how wide a label is at the timeline's 11px type. */
export const textWidth = (s: string) => s.length * 6.2;

// ------------------------------------------------------------------------------------------------- the axis

export const AXIS_H = 52;
const BAND_H = 18;

/** The Ages as labelled bands, then the ticks and their labels in the world's calendar, and the as-of cursor. */
export function AxisDrawing({
  s,
  v,
  axis,
  cursor,
}: {
  s: AgeScale;
  v: View;
  axis: Axis;
  cursor: { lo: number; hi: number; text: string } | null;
}) {
  const X = placer(s, v);
  const bands = s.bandsIn(v.u0, v.u1);
  // The finer unit's labels on the first row, the coarser's (a month over its days, an Age over its years) below.
  const majorAt = new Set(axis.major.map((t) => t.p));
  return (
    <>
      {bands.map(({ band }, i) => {
        const a = Math.max(0, X(band.lo));
        const b = Math.min(v.width, X(band.hi));
        const long = `${band.abbr} · ${ageYears(band)}`;
        const label = textWidth(long) + 8 < b - a ? long : textWidth(band.abbr) + 6 < b - a ? band.abbr : '';
        return (
          <g key={band.id} className={`tl-age tl-age-${i % 2}`}>
            <rect x={a} y={0} width={Math.max(0, b - a)} height={BAND_H} />
            <title>{`${band.name}: ${ageYears(band)}`}</title>
            {label && (
              <text x={a + 4} y={13}>
                {label}
              </text>
            )}
          </g>
        );
      })}
      {axis.minor.map((t) => (
        <g key={`m${t.p}`} className="tl-minor">
          <line x1={t.x} x2={t.x} y1={BAND_H} y2={BAND_H + 5} />
          {t.label && !majorAt.has(t.p) && (
            <text x={t.x + 2} y={BAND_H + 16}>
              {t.label}
            </text>
          )}
        </g>
      ))}
      {axis.major.map((t) => (
        <g key={`M${t.p}`} className="tl-major">
          <line x1={t.x} x2={t.x} y1={BAND_H} y2={AXIS_H} />
          <text x={t.x + 3} y={BAND_H + 29}>
            {t.label}
          </text>
        </g>
      ))}
      {cursor && <Cursor s={s} v={v} cursor={cursor} top={BAND_H} height={AXIS_H - BAND_H} />}
    </>
  );
}

const ageYears = (b: AgeBand) =>
  `${b.years.toLocaleString('en-GB', { maximumFractionDigits: b.years < 10 ? 2 : 0 })} ${b.years === 1 ? 'year' : 'years'}`;

/** The as-of cursor: the reader's date across the axis and every lane. */
export function Cursor({
  s,
  v,
  cursor,
  top,
  height,
}: {
  s: AgeScale;
  v: View;
  cursor: { lo: number; hi: number; text: string };
  top: number;
  height: number;
}) {
  const X = placer(s, v);
  const a = X(cursor.lo);
  const b = Math.max(X(cursor.hi), a + 2);
  if (b < 0 || a > v.width) return null;
  return (
    <rect className="tl-cursor" x={a} y={top} width={b - a} height={height}>
      <title>{`As of ${cursor.text}`}</title>
    </rect>
  );
}

/** The boundaries between Ages, faint, across a lane. */
export function AgeLines({ s, v, height }: { s: AgeScale; v: View; height: number }) {
  const X = placer(s, v);
  return (
    <>
      {s.bandsIn(v.u0, v.u1).map(({ band }) => {
        const x = X(band.lo);
        return x > 0 && x < v.width ? (
          <line key={band.id} className="tl-age-line" x1={x} x2={x} y1={0} y2={height} />
        ) : null;
      })}
    </>
  );
}
