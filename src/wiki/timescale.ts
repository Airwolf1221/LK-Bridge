/**
 * W5b.1 (ADR 0140; design topic 7): the timeline's scale, shared by the server (which bins the whole wiki at overview)
 * and the reader (which draws), so both place a position at the same x. Pure: no database, no DOM.
 *
 * Arkona's Ages differ in length by three orders of magnitude (AA 198,811 years, 5A 931), so a linear overview would
 * leave 5A a hair beside AA. The scale is **piecewise linear by Age**: each Age is a band of the overview whose width
 * grows with the logarithm of its length (every Age readable), and time is linear within each band. A position's place
 * is a continuous, strictly increasing function of the position, so no mark is ever drawn at a date it is not at; the
 * axis is labelled from the same function, and each band carries its true length. Zoomed within one Age the view is
 * plainly linear (one band fills it); across a boundary each side is linear at its own rate, and the band labels say so.
 *
 * Coordinates: a position (the calendar's smallest unit, src/wiki/dates.ts) maps to `u`, a unitless place on the
 * overview; a view is an interval [u0, u1) of it, drawn across the screen's width. Outside the Ages the first and last
 * bands' rates carry on.
 */

/** One Age as the scale needs it: its first position, the first position after it, and its length in years. */
export interface AgeBand {
  readonly id: string;
  readonly name: string;
  readonly abbr: string;
  /** Its first position. */
  readonly lo: number;
  /** The first position after it (the next Age's first, or the end of the span shown). */
  readonly hi: number;
  /** Its true length in years (the band's label says it). */
  readonly years: number;
}

interface Piece {
  readonly lo: number;
  readonly hi: number;
  readonly u0: number;
  readonly u1: number;
}

/** An Age's share of the overview: its length's logarithm, never less than one (a short Age is still readable). */
export function ageWeight(years: number): number {
  return Math.max(1, Math.log10(1 + Math.max(0, years)));
}

export class AgeScale {
  private readonly pieces: readonly Piece[];
  /** The overview's extent in `u` (from 0). */
  readonly extent: number;

  constructor(readonly bands: readonly AgeBand[]) {
    if (!bands.length) throw new Error('A timeline scale needs at least one Age.');
    const pieces: Piece[] = [];
    let u = 0;
    for (const b of bands) {
      if (!(b.hi > b.lo)) continue;
      const w = ageWeight(b.years);
      pieces.push({ lo: b.lo, hi: b.hi, u0: u, u1: u + w });
      u += w;
    }
    if (!pieces.length) throw new Error('A timeline scale needs an Age with a length.');
    for (let i = 1; i < pieces.length; i++)
      if (pieces[i]!.lo < pieces[i - 1]!.hi) throw new Error('The Ages overlap.');
    this.pieces = pieces;
    this.extent = u;
  }

  /** The first and last positions of the overview. */
  get lo(): number {
    return this.pieces[0]!.lo;
  }
  get hi(): number {
    return this.pieces[this.pieces.length - 1]!.hi;
  }

  private pieceAtP(p: number): Piece {
    const ps = this.pieces;
    if (p < ps[0]!.lo) return ps[0]!;
    let a = 0;
    let b = ps.length - 1;
    while (a < b) {
      const m = (a + b + 1) >> 1;
      if (ps[m]!.lo <= p) a = m;
      else b = m - 1;
    }
    return ps[a]!;
  }

  private pieceAtU(u: number): Piece {
    const ps = this.pieces;
    let a = 0;
    let b = ps.length - 1;
    while (a < b) {
      const m = (a + b + 1) >> 1;
      if (ps[m]!.u0 <= u) a = m;
      else b = m - 1;
    }
    return ps[a]!;
  }

  /** A position's place on the overview (strictly increasing; a gap between two Ages keeps the later one's rate). */
  u(p: number): number {
    const x = this.pieceAtP(p);
    return x.u0 + ((p - x.lo) / (x.hi - x.lo)) * (x.u1 - x.u0);
  }

  /** The position at a place on the overview (the inverse of {@link u}), rounded down to a whole position. */
  p(u: number): number {
    const x = this.pieceAtU(u);
    return Math.floor(x.lo + ((u - x.u0) / (x.u1 - x.u0)) * (x.hi - x.lo));
  }

  /** Positions per unit of `u` at a place: how much time one pixel holds there, for a view of a given width. */
  rate(u: number): number {
    const x = this.pieceAtU(u);
    return (x.hi - x.lo) / (x.u1 - x.u0);
  }

  /** The Ages a view touches, with each band's place in it. */
  bandsIn(u0: number, u1: number): { band: AgeBand; u0: number; u1: number }[] {
    const out: { band: AgeBand; u0: number; u1: number }[] = [];
    for (const b of this.bands) {
      const a = this.u(b.lo);
      const z = this.u(b.hi);
      if (z <= u0 || a >= u1) continue;
      out.push({ band: b, u0: a, u1: z });
    }
    return out;
  }
}

/** A view of the scale: [u0, u1) drawn across `width` pixels. */
export interface View {
  readonly u0: number;
  readonly u1: number;
  readonly width: number;
}

/** A position's x in a view (pixels from the left; outside the view where the position is). */
export function xOf(s: AgeScale, v: View, p: number): number {
  return ((s.u(p) - v.u0) / (v.u1 - v.u0)) * v.width;
}

/** The position at an x of a view. */
export function pAt(s: AgeScale, v: View, x: number): number {
  return s.p(v.u0 + (x / v.width) * (v.u1 - v.u0));
}

/** The positions a view shows, [lo, hi). */
export function viewRange(s: AgeScale, v: View): { lo: number; hi: number } {
  return { lo: s.p(v.u0), hi: s.p(v.u1) + 1 };
}

/** The view showing positions [lo, hi) across a width. */
export function viewOf(s: AgeScale, lo: number, hi: number, width: number): View {
  const u0 = s.u(lo);
  let u1 = s.u(hi);
  if (!(u1 > u0)) u1 = u0 + 1e-9;
  return { u0, u1, width };
}

/**
 * A view zoomed by `factor` (above 1: in) about the x `at`, kept inside the overview's extent and never narrower than
 * `minPositions` (a second, say) at that place.
 */
export function zoomView(s: AgeScale, v: View, factor: number, at: number, minPositions = 1): View {
  const ua = v.u0 + (at / v.width) * (v.u1 - v.u0);
  let span = (v.u1 - v.u0) / factor;
  // Never narrower than minPositions across the whole width, at the rate where the zoom is centred.
  const least = minPositions / s.rate(ua);
  if (span < least) span = least;
  if (span > s.extent) span = s.extent;
  const left = at / v.width;
  let u0 = ua - left * span;
  let u1 = u0 + span;
  if (u0 < 0) {
    u1 -= u0;
    u0 = 0;
  }
  if (u1 > s.extent) {
    u0 -= u1 - s.extent;
    u1 = s.extent;
  }
  return { u0: Math.max(0, u0), u1, width: v.width };
}

/** A view moved by `dx` pixels (positive: later), kept inside the overview's extent. */
export function panView(s: AgeScale, v: View, dx: number): View {
  const span = v.u1 - v.u0;
  let u0 = v.u0 + (dx / v.width) * span;
  u0 = Math.min(Math.max(0, u0), Math.max(0, s.extent - span));
  return { u0, u1: u0 + span, width: v.width };
}
