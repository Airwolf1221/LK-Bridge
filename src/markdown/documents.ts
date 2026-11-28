/**
 * Read-only Markdown for the other document types (docs/PLAN-v2.md 4.7, "Reading maps, timelines and boards"), built
 * only from what the API returns. Nothing here converts back: maps, timelines and boards are changed with their own
 * tools.
 *
 * - Maps: features (folders as nesting), each with type, name, position and link.
 * - Timelines: lanes in order, then each lane's events in date order, with LegendKeeper's own `formattedStart` and
 *   `formattedEnd` (the calendar engine comes in D1).
 * - Boards: each page's shapes with their text, then the connections (arrows bound to shapes).
 */
import { compareCodeUnits } from '../tree/rank.js';
import { parentOf } from '../maps/features.js';
import { posToPixel, type MapFrame } from '../maps/geometry.js';
import { escapeLineStart, escapeText } from './inline.js';
import { isObj, type Obj } from './model.js';

const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const txt = (v: unknown): string => escapeText(str(v).replace(/[\r\n]+/g, ' '));
const num = (v: unknown): string =>
  typeof v === 'number' && Number.isFinite(v) ? String(Math.round(v * 10_000) / 10_000) : '?';
// R4 B27: code units, never locale (src/tree/rank.ts).
const byRank = (a: Obj, b: Obj): number => compareCodeUnits(str(a.rank), str(b.rank));

/** A link for an `lk://` uri, or the uri as text. */
function uriLink(uri: unknown): string {
  const u = str(uri);
  if (u === '') return '';
  if (/^lk:\/\/(resources|documents)\/[A-Za-z0-9_/-]+$/.test(u)) return `[link](${u})`;
  return txt(u);
}

// ------------------------------------------------------------------------------------------------ maps

function centre(points: unknown): { lat: number; lng: number; count: number } | null {
  const flat: number[][] = [];
  const walk = (v: unknown) => {
    if (Array.isArray(v) && v.length === 2 && typeof v[0] === 'number' && typeof v[1] === 'number')
      flat.push(v as number[]);
    else if (Array.isArray(v)) v.forEach(walk);
  };
  walk(points);
  if (flat.length === 0) return null;
  const lat = flat.reduce((s, p) => s + p[0]!, 0) / flat.length;
  const lng = flat.reduce((s, p) => s + p[1]!, 0) / flat.length;
  return { lat, lng, count: flat.length };
}

/** What a map's document says about its image, for the header and the pixel positions (v2 D2, ADR 0040). */
export type MapImageInfo =
  | { readonly kind: 'image'; readonly frame: MapFrame; readonly assetId?: string | null }
  | { readonly kind: 'legacy' }
  | { readonly kind: 'none' };

/** A region or path's points are listed in pixels up to this many; beyond it they are summarised (unless `full`). */
const POINTS_LISTED = 6;

const px = (v: number): string => String(Math.round(v * 10) / 10);

function polys(f: Obj): number[][][] | null {
  const pairs = (v: unknown): number[][] | null =>
    Array.isArray(v) &&
    v.length > 0 &&
    v.every((p) => Array.isArray(p) && p.length === 2 && typeof p[0] === 'number' && typeof p[1] === 'number')
      ? (v as number[][])
      : null;
  if (Array.isArray(f.polygons) && f.polygons.length > 0) {
    const all = (f.polygons as unknown[]).map(pairs);
    if (all.every((x) => x !== null)) return all;
  }
  const one = pairs(f.polygon) ?? pairs(f.polyline);
  return one ? [one] : null;
}

function featureLine(f: Obj, image: MapImageInfo | undefined, full: boolean): string {
  const type = str(f.type) || 'feature';
  const name = txt(f.name) || '(unnamed)';
  const frame = image?.kind === 'image' ? image.frame : null;
  const pixel = (p: number[]) => {
    const v = posToPixel(frame!, [p[0]!, p[1]!]);
    return `(${px(v.x)}, ${px(v.y)})`;
  };
  let where = '';
  if (Array.isArray(f.pos)) {
    where = ` at (${num(f.pos[0])}, ${num(f.pos[1])})`;
    if (frame && typeof f.pos[0] === 'number' && typeof f.pos[1] === 'number')
      where += `, pixel ${pixel(f.pos as number[])}`;
  } else {
    const c = centre(f.polygons ?? f.polygon ?? f.polyline);
    if (c) {
      where = ` around (${num(c.lat)}, ${num(c.lng)}), ${c.count} points`;
      const shapes = polys(f);
      if (shapes) {
        if (frame) {
          const listAll = full || c.count <= POINTS_LISTED;
          if (listAll) {
            where += `: pixels ${shapes
              .map((poly) =>
                shapes.length > 1 ? `[${poly.map(pixel).join(' ')}]` : poly.map(pixel).join(' '),
              )
              .join(' ')}`;
          } else {
            const all = shapes.flat().map((p) => posToPixel(frame, [p[0]!, p[1]!]));
            where += `, pixel box (${px(Math.min(...all.map((p) => p.x)))}, ${px(Math.min(...all.map((p) => p.y)))}) to (${px(Math.max(...all.map((p) => p.x)))}, ${px(Math.max(...all.map((p) => p.y)))}) (detail "full" lists every point)`;
          }
        } else if (full) {
          where += `: ${shapes
            .map((poly) =>
              shapes.length > 1
                ? `[${poly.map((p) => `(${num(p[0])}, ${num(p[1])})`).join(' ')}]`
                : poly.map((p) => `(${num(p[0])}, ${num(p[1])})`).join(' '),
            )
            .join(' ')}`;
        }
      }
    }
  }
  const link = uriLink(f.uri);
  const hidden = f.isHidden === true ? ' (hidden)' : '';
  return `- **${name}** (${type})${where}${link ? ` → ${link}` : ''}${hidden}`;
}

export interface MapInput {
  readonly name?: string;
  readonly features: readonly unknown[];
  /** v2 D2: the map's image frame. Left out, the output is as it was before D2 (no header line, no pixels). */
  readonly image?: MapImageInfo;
  /** `full` lists every point of a long region or path (default: summarised). */
  readonly detail?: 'summary' | 'full';
}

/** A map document's features as Markdown. */
export function renderMap(input: MapInput): string {
  const features = input.features.filter(isObj);
  const children = new Map<string | null, Obj[]>();
  const ids = new Set(features.map((f) => str(f.id)));
  for (const f of features) {
    const parent = parentOf(f);
    const p = parent !== null && ids.has(parent) ? parent : null;
    children.set(p, [...(children.get(p) ?? []), f]);
  }
  const lines: string[] = [
    `# Map${input.name ? `: ${txt(input.name)}` : ''}`,
    '',
    `${features.length} feature(s).`,
    '',
  ];
  const img = input.image;
  if (img?.kind === 'image') {
    const [[south, west], [north, east]] = img.frame.bounds;
    lines.push(
      `Image: ${img.frame.width}×${img.frame.height} pixels; bounds [[${num(south)}, ${num(west)}], [${num(north)}, ${num(east)}]] as [[south, west], [north, east]]. Positions are (lat, lng); a pixel is counted from the image’s top-left corner (x right, y down).`,
      '',
    );
  } else if (img?.kind === 'legacy') {
    lines.push('Legacy tiled map: no single image, so no pixel positions; use lat/lng.', '');
  } else if (img?.kind === 'none') {
    lines.push('The map has no image yet, so no pixel positions.', '');
  }
  const walk = (parent: string | null, depth: number) => {
    for (const f of [...(children.get(parent) ?? [])].sort(byRank)) {
      lines.push(`${'  '.repeat(depth)}${featureLine(f, img, input.detail === 'full')}`);
      if (depth < 20) walk(str(f.id), depth + 1);
    }
  };
  walk(null, 0);
  return `${lines.join('\n').trimEnd()}\n`;
}

// ------------------------------------------------------------------------------------------------ timelines

export interface TimelineInput {
  readonly name?: string;
  readonly lanes: readonly unknown[];
  readonly events: readonly unknown[];
}

function eventLine(e: Obj): string {
  const name = txt(e.name) || '(unnamed)';
  const start = str(e.formattedStart) || (typeof e.start === 'number' ? `minute ${e.start}` : '?');
  const end = str(e.formattedEnd);
  const when = end && end !== start ? `${txt(start)} – ${txt(end)}` : txt(start);
  const type = typeof e.type === 'string' && e.type !== 'event' ? ` (${e.type})` : '';
  const link = uriLink(e.uri);
  const hidden = e.isHidden === true ? ' (hidden)' : '';
  return `- ${when}: **${name}**${type}${link ? ` → ${link}` : ''}${hidden}`;
}

/** A timeline's lanes and events as Markdown, events in date order. */
export function renderTimeline(input: TimelineInput): string {
  const lanes = input.lanes.filter(isObj).sort(byRank);
  const events = input.events.filter(isObj);
  const lines: string[] = [
    `# Timeline${input.name ? `: ${txt(input.name)}` : ''}`,
    '',
    `${lanes.length} lane(s), ${events.length} event(s).`,
  ];
  const order = (a: Obj, b: Obj) => {
    const sa = typeof a.start === 'number' ? a.start : 0;
    const sb = typeof b.start === 'number' ? b.start : 0;
    if (sa !== sb) return sa - sb;
    const ea = typeof a.end === 'number' ? a.end : sa;
    const eb = typeof b.end === 'number' ? b.end : sb;
    return ea !== eb ? ea - eb : byRank(a, b);
  };
  const laneIds = new Set(lanes.map((l) => str(l.id)));
  const groups: [string, Obj[]][] = lanes.map((l) => [
    `## ${txt(l.name) || '(unnamed lane)'}`,
    events.filter((e) => e.laneId === l.id),
  ]);
  const orphans = events.filter((e) => !laneIds.has(str(e.laneId)));
  if (orphans.length > 0) groups.push(['## (events of other lanes)', orphans]);
  for (const [title, list] of groups) {
    lines.push('', title, '');
    if (list.length === 0) lines.push('(no events)');
    for (const e of [...list].sort(order)) lines.push(eventLine(e));
  }
  return `${lines.join('\n')}\n`;
}

// ------------------------------------------------------------------------------------------------ boards

/** Text of a tldraw shape: `props.text`, a TipTap `richText`, a frame's `name`, else ''. */
function shapeText(s: Obj): string {
  const p = isObj(s.props) ? s.props : {};
  if (typeof p.text === 'string' && p.text.trim() !== '') return p.text;
  if (isObj(p.richText)) {
    const parts: string[] = [];
    const walk = (n: unknown) => {
      if (!isObj(n)) return;
      if (typeof n.text === 'string') parts.push(n.text);
      if (Array.isArray(n.content)) {
        n.content.forEach(walk);
        if (n.type === 'paragraph') parts.push(' ');
      }
    };
    walk(p.richText);
    const t = parts.join('').trim();
    if (t !== '') return t;
  }
  if (typeof p.name === 'string') return p.name;
  return '';
}

function shapeLabel(s: Obj): string {
  const t = shapeText(s).replace(/\s+/g, ' ').trim();
  const kind =
    str(s.type) === 'geo' && isObj(s.props) && typeof s.props.geo === 'string'
      ? s.props.geo
      : str(s.type) || 'shape';
  return t !== '' ? `${kind} "${txt(t.slice(0, 200))}"` : `${kind} ${txt(str(s.id).replace(/^shape:/, ''))}`;
}

/** A board's shapes (with their text) and connections as Markdown. */
export function renderBoard(content: unknown, name?: string): string {
  const c = isObj(content) ? content : {};
  const pages = (Array.isArray(c.pages) ? c.pages : [])
    .filter(isObj)
    .sort((a, b) => (str(a.index) < str(b.index) ? -1 : 1));
  const shapes = (Array.isArray(c.shapes) ? c.shapes : []).filter(isObj);
  const bindings = (Array.isArray(c.bindings) ? c.bindings : []).filter(isObj);
  const byId = new Map(shapes.map((s) => [str(s.id), s]));
  const lines: string[] = [
    `# Board${name ? `: ${txt(name)}` : ''}`,
    '',
    `${shapes.length} shape(s) on ${pages.length} page(s).`,
  ];
  const kids = new Map<string, Obj[]>();
  for (const s of shapes) kids.set(str(s.parentId), [...(kids.get(str(s.parentId)) ?? []), s]);
  const walk = (parent: string, depth: number) => {
    const list = [...(kids.get(parent) ?? [])].sort((a, b) => (str(a.index) < str(b.index) ? -1 : 1));
    for (const s of list) {
      if (s.type === 'arrow') continue;
      lines.push(`${'  '.repeat(depth)}- ${shapeLabel(s)}`);
      if (depth < 20) walk(str(s.id), depth + 1);
    }
  };
  for (const p of pages.length > 0 ? pages : [{ id: '', name: '' }]) {
    lines.push('', `## ${escapeLineStart(txt(p.name)) || 'Page'}`, '');
    walk(str(p.id), 0);
  }
  // Connections: each arrow and the shapes its ends are bound to.
  const conns: string[] = [];
  for (const a of shapes.filter((s) => s.type === 'arrow')) {
    const ends = bindings.filter((b) => b.fromId === a.id && isObj(b.props));
    const end = (t: string) => {
      const b = ends.find((x) => (x.props as Obj).terminal === t);
      const s = b ? byId.get(str(b.toId)) : undefined;
      return s ? shapeLabel(s) : '(nothing)';
    };
    const label = shapeText(a);
    conns.push(`- ${end('start')} → ${end('end')}${label ? ` ("${txt(label)}")` : ''}`);
  }
  lines.push('', '## Connections', '', ...(conns.length > 0 ? conns : ['(none)']));
  return `${lines.join('\n')}\n`;
}
