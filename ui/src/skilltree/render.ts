/**
 * The Skill Tree Builder's canvas (T1, ADR 0091): one 2D canvas, drawn in world coordinates under one transform, only
 * what is in view, stat nodes batched into one path per colour, labels only when zoomed in. Measured at 3,000 nodes and
 * 4,000 links (docs/dashboard.md › Skill Trees; test/e2e/skill-tree.spec.ts). Hit-testing uses a grid index, so a
 * click or a hover never walks every node.
 */
import { arcOf, type Draft, type DraftNode, type DraftRoot, type NodeCategory } from './model';

export interface Point {
  x: number;
  y: number;
}
/** The world point at the canvas's centre, and pixels per world unit. */
export interface View {
  x: number;
  y: number;
  scale: number;
}
export const MIN_SCALE = 0.03;
export const MAX_SCALE = 4;

export const toWorld = (v: View, w: number, h: number, sx: number, sy: number): Point => ({
  x: v.x + (sx - w / 2) / v.scale,
  y: v.y + (sy - h / 2) / v.scale,
});
export const toScreen = (v: View, w: number, h: number, p: Point): Point => ({
  x: (p.x - v.x) * v.scale + w / 2,
  y: (p.y - v.y) * v.scale + h / 2,
});

/** Zooms by `factor` keeping the world point under (sx, sy) where it is. */
export function zoomAt(v: View, w: number, h: number, sx: number, sy: number, factor: number): View {
  const scale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, v.scale * factor));
  const p = toWorld(v, w, h, sx, sy);
  return { scale, x: p.x - (sx - w / 2) / scale, y: p.y - (sy - h / 2) / scale };
}

export const RADIUS: Record<NodeCategory | 'root', number> = {
  minor: 9,
  ability: 15,
  improvement: 14,
  signature: 17,
  mastery: 15,
  system: 13,
  root: 22,
};

/** The draft, indexed for drawing and hit-testing (built once per draft). */
export interface Scene {
  readonly draft: Draft;
  readonly positions: Map<string, Point>;
  readonly nodes: Map<string, DraftNode>;
  readonly roots: Map<string, DraftRoot>;
  readonly regionColour: Map<string, string>;
  readonly grid: Map<string, string[]>;
  readonly bounds: { minX: number; minY: number; maxX: number; maxY: number };
}
const CELL = 64;
const cellKey = (cx: number, cy: number) => `${cx},${cy}`;

export function buildScene(d: Draft): Scene {
  const positions = new Map<string, Point>();
  const grid = new Map<string, string[]>();
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  for (const id of [...d.roots.map((r) => r.rootId), ...d.nodes.map((n) => n.nodeId)]) {
    const l = d.layout.nodes[id] ?? { x: 0, y: 0 };
    positions.set(id, { x: l.x, y: l.y });
    const k = cellKey(Math.floor(l.x / CELL), Math.floor(l.y / CELL));
    const list = grid.get(k);
    if (list) list.push(id);
    else grid.set(k, [id]);
    minX = Math.min(minX, l.x);
    minY = Math.min(minY, l.y);
    maxX = Math.max(maxX, l.x);
    maxY = Math.max(maxY, l.y);
  }
  for (const g of d.layout.groups) {
    const r = g.orbits.reduce((m, o) => Math.max(m, o.radius), 0);
    minX = Math.min(minX, g.x - r);
    minY = Math.min(minY, g.y - r);
    maxX = Math.max(maxX, g.x + r);
    maxY = Math.max(maxY, g.y + r);
  }
  if (!Number.isFinite(minX)) {
    minX = -200;
    minY = -200;
    maxX = 200;
    maxY = 200;
  }
  return {
    draft: d,
    positions,
    nodes: new Map(d.nodes.map((n) => [n.nodeId, n])),
    roots: new Map(d.roots.map((r) => [r.rootId, r])),
    regionColour: new Map(d.regions.map((r) => [r.id, r.colour])),
    grid,
    bounds: { minX, minY, maxX, maxY },
  };
}

export const radiusOf = (s: Scene, id: string): number => {
  const n = s.nodes.get(id);
  return n ? RADIUS[n.category] : RADIUS.root;
};

/** The element under a world point (within its radius plus `slack`), nearest first. */
export function hitElement(s: Scene, p: Point, slack: number): string | null {
  const reach = RADIUS.root + slack;
  let best: string | null = null;
  let bestDistance = Infinity;
  const x0 = Math.floor((p.x - reach) / CELL),
    x1 = Math.floor((p.x + reach) / CELL);
  const y0 = Math.floor((p.y - reach) / CELL),
    y1 = Math.floor((p.y + reach) / CELL);
  for (let cx = x0; cx <= x1; cx++)
    for (let cy = y0; cy <= y1; cy++)
      for (const id of s.grid.get(cellKey(cx, cy)) ?? []) {
        const q = s.positions.get(id)!;
        const dist = Math.hypot(q.x - p.x, q.y - p.y);
        if (dist <= radiusOf(s, id) + slack && dist < bestDistance) {
          bestDistance = dist;
          best = id;
        }
      }
  return best;
}

/** Every element inside a world rectangle. */
export function elementsIn(s: Scene, a: Point, b: Point): string[] {
  const minX = Math.min(a.x, b.x),
    maxX = Math.max(a.x, b.x),
    minY = Math.min(a.y, b.y),
    maxY = Math.max(a.y, b.y);
  const out: string[] = [];
  for (const [id, q] of s.positions)
    if (q.x >= minX && q.x <= maxX && q.y >= minY && q.y <= maxY) out.push(id);
  return out;
}

function arcAngles(centre: Point, a: Point, b: Point) {
  let start = Math.atan2(a.y - centre.y, a.x - centre.x);
  const end = Math.atan2(b.y - centre.y, b.x - centre.x);
  let sweep = end - start;
  while (sweep > Math.PI) sweep -= 2 * Math.PI;
  while (sweep < -Math.PI) sweep += 2 * Math.PI;
  // Always drawn clockwise, from whichever end the shorter way round starts at.
  if (sweep < 0) start = end;
  return { start, end: start + Math.abs(sweep) };
}

function segmentDistance(p: Point, a: Point, b: Point) {
  const dx = b.x - a.x,
    dy = b.y - a.y;
  const len = dx * dx + dy * dy;
  const t = len ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len)) : 0;
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

/** The link under a world point, if any. */
export function hitEdge(s: Scene, p: Point, tolerance: number): [string, string] | null {
  for (const [a, b] of s.draft.edges) {
    const pa = s.positions.get(a),
      pb = s.positions.get(b);
    if (!pa || !pb) continue;
    const arc = arcOf(s.draft, a, b);
    if (arc) {
      const r = Math.hypot(p.x - arc.group.x, p.y - arc.group.y);
      if (Math.abs(r - arc.radius) > tolerance) continue;
      const { start, end } = arcAngles(arc.group, pa, pb);
      let angle = Math.atan2(p.y - arc.group.y, p.x - arc.group.x);
      while (angle < start) angle += 2 * Math.PI;
      if (angle <= end) return [a, b];
    } else if (segmentDistance(p, pa, pb) <= tolerance) return [a, b];
  }
  return null;
}

// --------------------------------------------------------------------------------------------- drawing

export interface Colours {
  bg: string;
  panel: string;
  ink: string;
  muted: string;
  line: string;
  accent: string;
  bad: string;
  warn: string;
  info: string;
}
export interface Frame {
  view: View;
  width: number;
  height: number;
  dpr: number;
  colours: Colours;
  selection: ReadonlySet<string>;
  selectedEdge: readonly [string, string] | null;
  hover: string | null;
  /** Elements with a problem, by severity. */
  marks: ReadonlyMap<string, 'error' | 'warning' | 'incomplete'>;
  /** Links with a problem (`a\u0000b`, both orders). */
  edgeMarks: ReadonlySet<string>;
  /** Elements being dragged, and by how much. */
  drag: { ids: ReadonlySet<string>; dx: number; dy: number } | null;
  link: { from: string; to: Point } | null;
  marquee: { a: Point; b: Point } | null;
  ghost: Point | null;
  snap: Point | null;
  /** Elements on a highlighted path (the cheapest path to the selection). */
  path: ReadonlySet<string>;
  /** The group selected, and the group being dragged (moved by `drag`'s offset). */
  selectedGroup: string | null;
  dragGroup: string | null;
  /** T2 (ADR 0092): nodes with agents' open suggestions, or an open question (a badge on the node). */
  flags?: ReadonlyMap<string, 'suggestion' | 'question'>;
}

export interface DrawStats {
  ms: number;
  nodes: number;
  edges: number;
}

const ROOT_LETTER: Record<string, string> = { class: 'C', mirror: 'M', centre: 'X', fact: 'F', tree: 'T' };

function shape(
  ctx: CanvasRenderingContext2D,
  category: NodeCategory | 'root',
  x: number,
  y: number,
  r: number,
) {
  switch (category) {
    case 'improvement':
    case 'system': {
      const k = r * 0.85;
      ctx.rect(x - k, y - k, 2 * k, 2 * k);
      break;
    }
    case 'signature':
      ctx.moveTo(x, y - r);
      ctx.lineTo(x + r, y);
      ctx.lineTo(x, y + r);
      ctx.lineTo(x - r, y);
      ctx.closePath();
      break;
    case 'mastery':
      for (let i = 0; i < 6; i++) {
        const a = (Math.PI / 3) * i - Math.PI / 2;
        if (i === 0) ctx.moveTo(x + r * Math.cos(a), y + r * Math.sin(a));
        else ctx.lineTo(x + r * Math.cos(a), y + r * Math.sin(a));
      }
      ctx.closePath();
      break;
    default:
      ctx.moveTo(x + r, y);
      ctx.arc(x, y, r, 0, 2 * Math.PI);
  }
}

export function draw(ctx: CanvasRenderingContext2D, s: Scene, f: Frame): DrawStats {
  const t0 = performance.now();
  const { view, width: w, height: h, dpr, colours: c } = f;
  const k = view.scale;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = c.bg;
  ctx.fillRect(0, 0, w * dpr, h * dpr);
  ctx.setTransform(dpr * k, 0, 0, dpr * k, dpr * (w / 2 - view.x * k), dpr * (h / 2 - view.y * k));
  const px = 1 / k; // one screen pixel, in world units
  const margin = 40;
  const left = view.x - w / 2 / k - margin,
    right = view.x + w / 2 / k + margin;
  const top = view.y - h / 2 / k - margin,
    bottom = view.y + h / 2 / k + margin;
  const at = (id: string): Point | undefined => {
    const p = s.positions.get(id);
    if (!p || !f.drag?.ids.has(id)) return p;
    return { x: p.x + f.drag.dx, y: p.y + f.drag.dy };
  };
  const inView = (p: Point, r = 0) =>
    p.x + r >= left && p.x - r <= right && p.y + r >= top && p.y - r <= bottom;

  // Region zones: one path per region, filled once, so overlapping discs make one even tint.
  const zones = new Map<string, Point[]>();
  for (const n of s.draft.nodes) {
    if (!n.region) continue;
    const p = at(n.nodeId);
    if (!p || !inView(p, 90)) continue;
    const list = zones.get(n.region);
    if (list) list.push(p);
    else zones.set(n.region, [p]);
  }
  ctx.globalAlpha = 0.09;
  for (const [region, points] of zones) {
    ctx.fillStyle = s.regionColour.get(region) ?? c.muted;
    ctx.beginPath();
    for (const p of points) {
      ctx.moveTo(p.x + 80, p.y);
      ctx.arc(p.x, p.y, 80, 0, 2 * Math.PI);
    }
    ctx.fill();
  }
  ctx.globalAlpha = 1;

  // Groups and their orbits (a dragged group moves with the drag).
  const centre = (g: { id: string; x: number; y: number }): Point =>
    f.drag && f.dragGroup === g.id ? { x: g.x + f.drag.dx, y: g.y + f.drag.dy } : g;
  ctx.lineWidth = px;
  ctx.strokeStyle = c.line;
  ctx.setLineDash([4 * px, 4 * px]);
  ctx.beginPath();
  for (const g of s.draft.layout.groups) {
    const o0 = centre(g);
    for (const o of g.orbits) {
      if (!inView(o0, o.radius)) continue;
      ctx.moveTo(o0.x + o.radius, o0.y);
      ctx.arc(o0.x, o0.y, o.radius, 0, 2 * Math.PI);
    }
  }
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.beginPath();
  for (const g of s.draft.layout.groups) {
    const o0 = centre(g);
    if (!inView(o0)) continue;
    ctx.moveTo(o0.x - 6 * px, o0.y);
    ctx.lineTo(o0.x + 6 * px, o0.y);
    ctx.moveTo(o0.x, o0.y - 6 * px);
    ctx.lineTo(o0.x, o0.y + 6 * px);
  }
  ctx.stroke();
  const chosen = s.draft.layout.groups.find((g) => g.id === f.selectedGroup);
  if (chosen) {
    const o0 = centre(chosen);
    ctx.strokeStyle = c.accent;
    ctx.lineWidth = 2 * px;
    ctx.beginPath();
    ctx.arc(o0.x, o0.y, 10 * px, 0, 2 * Math.PI);
    for (const o of chosen.orbits) {
      ctx.moveTo(o0.x + o.radius, o0.y);
      ctx.arc(o0.x, o0.y, o.radius, 0, 2 * Math.PI);
    }
    ctx.stroke();
  }

  // Links: ordinary ones in one path; marked and selected ones on top.
  let edges = 0;
  const special: { a: string; b: string; colour: string; width: number }[] = [];
  ctx.strokeStyle = c.muted;
  ctx.lineWidth = Math.max(px * 1.5, 2);
  ctx.beginPath();
  for (const [a, b] of s.draft.edges) {
    const pa = at(a),
      pb = at(b);
    if (!pa || !pb) continue;
    if (
      Math.max(pa.x, pb.x) < left ||
      Math.min(pa.x, pb.x) > right ||
      Math.max(pa.y, pb.y) < top ||
      Math.min(pa.y, pb.y) > bottom
    )
      continue;
    edges++;
    const selected =
      f.selectedEdge &&
      ((f.selectedEdge[0] === a && f.selectedEdge[1] === b) ||
        (f.selectedEdge[0] === b && f.selectedEdge[1] === a));
    const marked = f.edgeMarks.has(`${a}\u0000${b}`);
    const onPath = f.path.has(a) && f.path.has(b);
    if (selected || marked || onPath) {
      special.push({ a, b, colour: selected ? c.accent : marked ? c.bad : c.info, width: selected ? 4 : 3 });
      continue;
    }
    traceEdge(ctx, s, a, b, pa, pb, f.drag !== null && (f.drag.ids.has(a) || f.drag.ids.has(b)));
  }
  ctx.stroke();
  for (const e of special) {
    ctx.strokeStyle = e.colour;
    ctx.lineWidth = Math.max(px * e.width, e.width / 2);
    ctx.beginPath();
    traceEdge(ctx, s, e.a, e.b, at(e.a)!, at(e.b)!, false);
    ctx.stroke();
  }

  // Stat nodes, batched by colour and status.
  let drawn = 0;
  const batches = new Map<string, Point[]>();
  const others: string[] = [];
  for (const n of s.draft.nodes) {
    const p = at(n.nodeId);
    if (!p || !inView(p, RADIUS[n.category])) continue;
    drawn++;
    if (
      n.category !== 'minor' ||
      f.selection.has(n.nodeId) ||
      f.marks.has(n.nodeId) ||
      f.flags?.has(n.nodeId) ||
      f.hover === n.nodeId
    ) {
      others.push(n.nodeId);
      continue;
    }
    const key = `${n.region ?? ''}\u0000${n.status}`;
    const list = batches.get(key);
    if (list) list.push(p);
    else batches.set(key, [p]);
  }
  ctx.lineWidth = Math.max(px * 1.5, 1.5);
  for (const [key, points] of batches) {
    const [region, status] = key.split('\u0000') as [string, string];
    const colour = s.regionColour.get(region) ?? c.accent;
    ctx.beginPath();
    for (const p of points) shape(ctx, 'minor', p.x, p.y, RADIUS.minor);
    ctx.fillStyle = status === 'approved' ? colour : c.panel;
    ctx.fill();
    ctx.strokeStyle = status === 'approved' ? c.ink : colour;
    ctx.stroke();
  }
  for (const id of others) drawNode(ctx, s, f, id, at(id)!, s.nodes.get(id)!.category, px);
  for (const r of s.draft.roots) {
    const p = at(r.rootId);
    if (!p || !inView(p, RADIUS.root)) continue;
    drawn++;
    drawNode(ctx, s, f, r.rootId, p, 'root', px);
  }

  // Labels, when they can be read.
  if (k >= 0.55) {
    ctx.fillStyle = c.ink;
    ctx.font = `${11 / Math.min(k, 1.4)}px system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (const [id, l] of Object.entries(s.draft.layout.nodes)) {
      if (!l.label) continue;
      const p = at(id);
      if (!p || !inView(p)) continue;
      ctx.fillText(l.label, p.x, p.y + radiusOf(s, id) + 3 * px);
    }
  }

  // Overlays: the link being drawn, the marquee, the snap and the placement ghost.
  if (f.link) {
    const from = at(f.link.from);
    if (from) {
      ctx.strokeStyle = c.accent;
      ctx.lineWidth = 2 * px;
      ctx.setLineDash([6 * px, 4 * px]);
      ctx.beginPath();
      ctx.moveTo(from.x, from.y);
      ctx.lineTo(f.link.to.x, f.link.to.y);
      ctx.stroke();
      ctx.setLineDash([]);
    }
  }
  if (f.marquee) {
    const { a, b } = f.marquee;
    ctx.strokeStyle = c.accent;
    ctx.lineWidth = px;
    ctx.globalAlpha = 0.12;
    ctx.fillStyle = c.accent;
    ctx.fillRect(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(a.x - b.x), Math.abs(a.y - b.y));
    ctx.globalAlpha = 1;
    ctx.strokeRect(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(a.x - b.x), Math.abs(a.y - b.y));
  }
  for (const [p, colour] of [
    [f.snap, c.info],
    [f.ghost, c.accent],
  ] as const) {
    if (!p) continue;
    ctx.strokeStyle = colour;
    ctx.lineWidth = 2 * px;
    ctx.setLineDash([3 * px, 3 * px]);
    ctx.beginPath();
    ctx.arc(p.x, p.y, 14, 0, 2 * Math.PI);
    ctx.stroke();
    ctx.setLineDash([]);
  }
  return { ms: performance.now() - t0, nodes: drawn, edges };
}

function traceEdge(
  ctx: CanvasRenderingContext2D,
  s: Scene,
  a: string,
  b: string,
  pa: Point,
  pb: Point,
  moving: boolean,
) {
  const arc = moving ? null : arcOf(s.draft, a, b);
  if (arc) {
    const { start, end } = arcAngles(arc.group, pa, pb);
    ctx.moveTo(arc.group.x + arc.radius * Math.cos(start), arc.group.y + arc.radius * Math.sin(start));
    ctx.arc(arc.group.x, arc.group.y, arc.radius, start, end);
  } else {
    ctx.moveTo(pa.x, pa.y);
    ctx.lineTo(pb.x, pb.y);
  }
}

function drawNode(
  ctx: CanvasRenderingContext2D,
  s: Scene,
  f: Frame,
  id: string,
  p: Point,
  category: NodeCategory | 'root',
  px: number,
) {
  const c = f.colours;
  const n = s.nodes.get(id);
  const root = s.roots.get(id);
  const region = n?.region ?? root?.region ?? null;
  const colour = (region && s.regionColour.get(region)) || c.accent;
  const r = RADIUS[category];
  const status = n?.status ?? 'approved';
  ctx.beginPath();
  shape(ctx, category, p.x, p.y, r);
  if (category === 'root') {
    ctx.fillStyle = c.panel;
    ctx.fill();
    ctx.lineWidth = Math.max(4 * px, 3);
    ctx.strokeStyle = colour;
    ctx.stroke();
    ctx.fillStyle = c.ink;
    ctx.font = `bold 16px system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(ROOT_LETTER[root?.qualification.type ?? 'class'] ?? '?', p.x, p.y + 1);
  } else {
    ctx.fillStyle = status === 'approved' ? colour : c.panel;
    ctx.fill();
    if (status === 'drafted') {
      ctx.save();
      ctx.clip();
      ctx.fillStyle = colour;
      ctx.fillRect(p.x - r, p.y, 2 * r, r);
      ctx.restore();
      ctx.beginPath();
      shape(ctx, category, p.x, p.y, r);
    }
    ctx.lineWidth = Math.max(2 * px, 2);
    ctx.strokeStyle = status === 'approved' ? c.ink : colour;
    if (status === 'blank') ctx.setLineDash([4, 3]);
    ctx.stroke();
    ctx.setLineDash([]);
    if (category === 'system') {
      ctx.beginPath();
      shape(ctx, category, p.x, p.y, r - 4);
      ctx.stroke();
    }
  }
  const mark = f.marks.get(id);
  const ring = (colour: string, extra: number, dash: boolean, width = 3) => {
    ctx.beginPath();
    ctx.arc(p.x, p.y, r + extra, 0, 2 * Math.PI);
    ctx.strokeStyle = colour;
    ctx.lineWidth = Math.max(width * px, width / 2);
    if (dash) ctx.setLineDash([4 * px, 3 * px]);
    ctx.stroke();
    ctx.setLineDash([]);
  };
  if (mark === 'error') ring(c.bad, 5, false);
  else if (mark === 'warning') ring(c.warn, 5, false);
  else if (mark === 'incomplete' && status !== 'blank') ring(c.info, 5, true, 2);
  if (f.path.has(id)) ring(c.info, 8, false, 2);
  if (f.selection.has(id)) ring(c.accent, 9, false, 3);
  else if (f.hover === id) ring(c.muted, 8, false, 2);
  // T2: an agent's open suggestion (a blue badge) or question (an amber one), at the node's top right.
  const flag = f.flags?.get(id);
  if (flag) {
    const b = Math.max(6 * px, 4);
    ctx.beginPath();
    ctx.arc(p.x + r * 0.8, p.y - r * 0.8, b, 0, 2 * Math.PI);
    ctx.fillStyle = flag === 'question' ? c.warn : c.info;
    ctx.fill();
    ctx.lineWidth = Math.max(1.5 * px, 1);
    ctx.strokeStyle = c.panel;
    ctx.stroke();
  }
}

/**
 * Where the minimap puts the world: a scale `k` and an offset, so that both the tree (padded) and the part of it in
 * view fit, the view's rectangle never cut off by the minimap's edge, however far out the canvas is zoomed or panned.
 */
export function minimapFrame(
  bounds: Scene['bounds'],
  view: View,
  w: number,
  h: number,
  mw: number,
  mh: number,
): { k: number; ox: number; oy: number } {
  const pad = 200;
  const halfW = w / 2 / view.scale,
    halfH = h / 2 / view.scale;
  const minX = Math.min(bounds.minX - pad, view.x - halfW),
    maxX = Math.max(bounds.maxX + pad, view.x + halfW);
  const minY = Math.min(bounds.minY - pad, view.y - halfH),
    maxY = Math.max(bounds.maxY + pad, view.y + halfH);
  // A few pixels of margin, so the rectangle's stroke is drawn whole.
  const margin = 3;
  const k = Math.min((mw - 2 * margin) / (maxX - minX), (mh - 2 * margin) / (maxY - minY));
  return {
    k,
    ox: (mw - (maxX - minX) * k) / 2 - minX * k,
    oy: (mh - (maxY - minY) * k) / 2 - minY * k,
  };
}

/** The minimap: every element as a dot, and the view as a rectangle (always whole: `minimapFrame`). */
export function drawMinimap(
  ctx: CanvasRenderingContext2D,
  s: Scene,
  view: View,
  w: number,
  h: number,
  mw: number,
  mh: number,
  dpr: number,
  c: Colours,
): (sx: number, sy: number) => Point {
  const { k, ox, oy } = minimapFrame(s.bounds, view, w, h, mw, mh);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = c.panel;
  ctx.fillRect(0, 0, mw, mh);
  for (const n of s.draft.nodes) {
    const p = s.positions.get(n.nodeId)!;
    ctx.fillStyle = (n.region && s.regionColour.get(n.region)) || c.muted;
    ctx.fillRect(p.x * k + ox - 1, p.y * k + oy - 1, 2, 2);
  }
  ctx.fillStyle = c.ink;
  for (const r of s.draft.roots) {
    const p = s.positions.get(r.rootId)!;
    ctx.fillRect(p.x * k + ox - 2, p.y * k + oy - 2, 4, 4);
  }
  ctx.strokeStyle = c.accent;
  ctx.lineWidth = 1.5;
  ctx.strokeRect(
    (view.x - w / 2 / view.scale) * k + ox,
    (view.y - h / 2 / view.scale) * k + oy,
    (w / view.scale) * k,
    (h / view.scale) * k,
  );
  return (sx, sy) => ({ x: (sx - ox) / k, y: (sy - oy) / k });
}

/** The group whose centre is under a world point (within `reach`), if any. */
export function hitGroup(s: Scene, p: Point, reach: number): string | null {
  let best: string | null = null;
  let bestDistance = reach;
  for (const g of s.draft.layout.groups) {
    const d = Math.hypot(g.x - p.x, g.y - p.y);
    if (d <= bestDistance) {
      best = g.id;
      bestDistance = d;
    }
  }
  return best;
}

/** A view that shows everything. */
export function fitView(s: Scene, w: number, h: number): View {
  const { minX, minY, maxX, maxY } = s.bounds;
  const pad = 80;
  const scale = Math.min(
    MAX_SCALE,
    Math.max(MIN_SCALE, Math.min(w / (maxX - minX + 2 * pad), h / (maxY - minY + 2 * pad))),
  );
  return { x: (minX + maxX) / 2, y: (minY + maxY) / 2, scale: Math.min(scale, 1.2) };
}
