/**
 * W5c.1 (ADR 0142): the map viewer, `/w/map/<uid>`, in its own chunk (no other page loads it). No map library: the base
 * image's WebP tiles (cut once on the server) under an SVG of the features, both in the base image's pixels, moved and
 * scaled together by one transform. Only what is in view (with a margin) is drawn.
 *
 * - Pan and zoom by mouse (drag, wheel), keyboard (arrows, + and −, 0 to fit) and touch (drag, pinch); a phone works.
 * - The date slider is the wiki-wide as-of date in the address, the moments of the political layers and painted images
 *   its ticks. While it is dragged, each feature's truth is previewed from the periods the server sent (positions the
 *   calendar engine gave), straight on the drawing; on release the date (in the calendar's own words, from the server)
 *   goes into the address and the server's answer replaces the preview. No date is worked out here.
 * - Drawing: effective control is the political view; sovereignty is drawn where it differs (an outline); claims are
 *   hatched; "possibly" is faded; geography is a layer of its own. Each layer can be switched off.
 * - Hover or focus says what a feature is; choosing one opens a panel with its entity's header facts as of the date, a
 *   link to its page, and its own map ("Open the map of Ranalore") when it has one.
 * - The scale: with one, distances and travel times by the map's named speeds, in the world's days and hours; the owner
 *   sets it by two points and a known distance, or as a value.
 * - Focus order: the toolbar, the map, the slider and its ticks, the features in view, the panel.
 * - W5c.2 (ADR 0143): the owner's editor (`edit=1` in the address, writable wikis only; ./map-editor.tsx). Hidden
 *   features are shown faded there; the page's drafts are drawn in place of the server's features until Save.
 */
import { entityChanged, includes, touches, useLiveRead, useLiveApi, affectsPage } from './live';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactElement,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { flushSync } from 'react-dom';
import { ApiError, DROPPED_CHANGE, maybeSaved } from '../api';
import {
  boundsOf,
  changesOf,
  drawn as drawnFeature,
  EditBar,
  EditPanel,
  isConflict,
  MomentForm,
  moved as movedGeometry,
  PaintedForm,
  rebased,
  TilingProgress,
  withDrafts,
  afterSave,
  type Draft,
  type Tool,
} from './map-editor';
import { Loading } from '../components';
import { useProjectApi } from '../project';
import { PinnedDates, PinDate, type Pin } from './map-comparison';
import { PlaceLinks } from './maps';
import { MapOwnerMenu } from './map-owner';
import { useRoute } from '../router';
import { dropKept, keep, readKept, useUnsaved } from '../unsaved';
import {
  FactValue,
  Truth,
  useGo,
  useReaderInfo,
  useTabTitle,
  WLink,
  type EntityPageData,
  type ReaderDate,
} from './common';

// ------------------------------------------------------------------------------------------------ the server's shapes

type Pixel = [number, number];
/** DASH-2: an unsaved drawing, as kept in the browser. */
interface MapDrawing {
  drafts: [string, Draft][];
  sketch: Pixel[];
  tool: Tool;
}
type Geometry = { point: Pixel } | { polygons: Pixel[][] } | { line: Pixel[] };
type Truthy = 'true' | 'false' | 'possibly';

interface TileInfo {
  state: 'none' | 'waiting' | 'running' | 'done' | 'failed';
  tileSize: number;
  maxZoom: number;
  url: string;
  error?: string;
}
interface MapImage {
  uid: string;
  name: string;
  sha: string;
  width: number;
  height: number;
  tiles: TileInfo;
}
interface Span {
  lo: number;
  hi: number;
  truth: 'true' | 'possibly';
}
interface EntityRef {
  uid: string;
  name: string;
  href: string;
  type: string;
  map?: { uid: string; name: string };
}
export interface MapFeature {
  uid: string;
  version: number;
  type: 'pin' | 'label' | 'region' | 'path';
  name: string;
  geometry: Geometry;
  style: Record<string, string | number | undefined>;
  group: string;
  entity: EntityRef | null;
  meaning: 'geography' | 'control' | 'sovereignty' | 'claim' | null;
  period: { start: string | null; end: string | null; certainty: 'throughout' | 'at_start' };
  spans: Span[];
  truth: Truthy;
  reason?: string;
  byFacts?: true;
  /** W5c.2: hidden from readers (sent only to the owner's editor). */
  hidden?: true | undefined;
  bounds: [number, number, number, number];
}
export interface MapData {
  uid: string;
  version: number;
  name: string;
  href: string;
  date: ReaderDate;
  places: EntityRef[];
  image: MapImage;
  shown: { painted: number | null; image: MapImage; truth: Truthy; reason?: string };
  painted: (MapImage & { title: string; start: string | null; end: string | null; spans: Span[] })[];
  scale: { perPixel: number; unit: string; from?: { a: Pixel; b: Pixel; distance: number } } | null;
  speeds: { name: string; perDay: number }[];
  hoursPerDay: number;
  ticks: { text: string; lo: number; hi: number }[];
  range: { lo: number; hi: number };
  at: { lo: number; hi: number };
  sliderDetail: 1 | 2 | 3;
  features: MapFeature[];
  counts: { features: number; hidden: number; shown: number };
  parent: { uid: string; name: string } | null;
}

// ------------------------------------------------------------------------------------------------ pure parts

/** A feature's truth at a position, from the periods the server sent (outside them: false). */
export function truthAt(spans: readonly Span[], pos: number): Truthy {
  let out: Truthy = 'false';
  for (const s of spans)
    if (pos >= s.lo && pos < s.hi) {
      if (s.truth === 'true') return 'true';
      out = 'possibly';
    }
  return out;
}

const GEOGRAPHY_TAB = /^(geograph|physical|terrain|topograph|regions?\b)/iu;

/** The layer a feature is drawn on: geography, political, or a thematic group (its group's first part). */
export function layerOf(f: Pick<MapFeature, 'meaning' | 'period' | 'group'>): string {
  if (f.meaning === 'control' || f.meaning === 'sovereignty' || f.meaning === 'claim') return 'Political';
  if (f.period.start || f.period.end || f.period.certainty === 'at_start') return 'Political';
  const top = f.group.split(' / ')[0]?.trim() ?? '';
  if (!top || f.meaning === 'geography' || GEOGRAPHY_TAB.test(top) || /^political\b/iu.test(top))
    return 'Geography';
  return top;
}

/** Distance along points, in the map's units. */
export function distanceOf(points: readonly Pixel[], perPixel: number): number {
  let d = 0;
  for (let i = 1; i < points.length; i++)
    d += Math.hypot(points[i]![0] - points[i - 1]![0], points[i]![1] - points[i - 1]![1]);
  return d * perPixel;
}

/** A travel time in the world's days and hours (a day of `hoursPerDay` hours). */
export function travelWords(days: number, hoursPerDay: number): string {
  let d = Math.floor(days);
  let h = Math.round((days - d) * hoursPerDay);
  if (h >= hoursPerDay) {
    d++;
    h = 0;
  }
  const parts = [d ? `${d} day${d === 1 ? '' : 's'}` : '', h ? `${h} hour${h === 1 ? '' : 's'}` : ''].filter(
    Boolean,
  );
  return parts.length ? parts.join(' and ') : 'under an hour';
}

const fmt = (n: number) => n.toLocaleString('en-GB', { maximumFractionDigits: n < 10 ? 2 : 1 });

/**
 * A feature's colour: its own style's; else, linked to an entity, a colour stable for that entity (a polity's regions
 * share it); else one quiet colour for its kind.
 */
function colourOf(f: MapFeature): string {
  const c = f.style.color;
  if (typeof c === 'string') return c;
  if (!f.entity) return f.type === 'path' ? '#7a5c3a' : f.type === 'region' ? '#5f6b73' : '#8c2f2a';
  const key = f.entity.uid;
  let h = 0;
  for (let i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) % 360;
  return `hsl(${h} 55% 42%)`;
}

const DASH: Record<string, string | undefined> = {
  dashed: '6 4',
  dotted: '1 4',
  solid: undefined,
  none: undefined,
};

interface View {
  x: number;
  y: number;
  s: number;
}
interface Cull {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  s: number;
}

const MIN_SCALE = 1 / 64;
/** The most features the list in view names at once. */
const LIST_MAX = 300;
const MAX_SCALE = 8;

// ------------------------------------------------------------------------------------------------ the tiles

function tileSrc(t: TileInfo, z: number, y: number, x: number): string {
  return t.url.replace('{z}', String(z)).replace('{y}', String(y)).replace('{x}', String(x));
}

const fullSrc = (sha: string) => `/wiki-images/${sha.slice(0, 2)}/${sha.slice(2, 4)}/${sha}.webp`;

/** The image's tiles at the level the scale needs, over its smallest level (shown while the others load). */
function Tiles({
  image,
  width,
  height,
  cull,
}: {
  image: MapImage;
  width: number;
  height: number;
  cull: Cull;
}) {
  const k = width / image.width; // a painted image is drawn over the base image's frame
  if (image.tiles.state !== 'done')
    return (
      <img
        className="map-image"
        src={fullSrc(image.sha)}
        alt=""
        width={width}
        height={height}
        draggable={false}
      />
    );
  const maxZ = image.tiles.maxZoom;
  const dpr = typeof window !== 'undefined' ? (window.devicePixelRatio ?? 1) : 1;
  const z = Math.max(0, Math.min(maxZ, Math.ceil(maxZ + Math.log2(cull.s * k * dpr))));
  const out: ReactElement[] = [];
  const level = (lz: number, all: boolean) => {
    const T = image.tiles.tileSize * 2 ** (maxZ - lz) * k; // one tile in the base frame's pixels
    const cols = Math.ceil(width / T);
    const rows = Math.ceil(height / T);
    const c0 = all ? 0 : Math.max(0, Math.floor(cull.minX / T));
    const c1 = all ? cols - 1 : Math.min(cols - 1, Math.floor(cull.maxX / T));
    const r0 = all ? 0 : Math.max(0, Math.floor(cull.minY / T));
    const r1 = all ? rows - 1 : Math.min(rows - 1, Math.floor(cull.maxY / T));
    for (let r = r0; r <= r1; r++)
      for (let c = c0; c <= c1; c++)
        out.push(
          <img
            key={`${lz}/${r}/${c}`}
            className="map-tile"
            src={tileSrc(image.tiles, lz, r, c)}
            alt=""
            draggable={false}
            ref={(el) => {
              if (!el) return;
              el.style.left = `${c * T}px`;
              el.style.top = `${r * T}px`;
              el.style.width = `${T}px`;
              el.style.height = `${T}px`;
            }}
          />,
        );
  };
  level(0, true);
  if (z > 0) level(z, false);
  return <>{out}</>;
}

// ------------------------------------------------------------------------------------------------ the drawing

interface Drawn {
  f: MapFeature;
  layer: string;
}

function polygonsPath(polys: Pixel[][]): string {
  return polys.map((p) => `M${p.map(([x, y]) => `${x},${y}`).join('L')}Z`).join('');
}

function FeatureShape({ f, s, chosen }: { f: MapFeature; s: number; chosen: boolean }) {
  const g = f.geometry;
  const colour = colourOf(f);
  const common = {
    'data-uid': f.uid,
    'data-truth': f.truth,
    'data-meaning': f.meaning ?? undefined,
    'data-hidden': f.hidden ? 'true' : undefined,
    className: `map-f map-f-${f.type}${chosen ? ' map-f-chosen' : ''}`,
  };
  if ('polygons' in g) {
    const meaning = f.meaning;
    const op =
      typeof f.style.fillOpacity === 'number' ? f.style.fillOpacity : meaning === 'geography' ? 0.18 : 0.32;
    const fill =
      meaning === 'sovereignty'
        ? 'none'
        : meaning === 'claim' || f.style.fillStyle === 'striped'
          ? `url(#hatch-${colour.replace(/[^a-z0-9]/giu, '')})`
          : f.style.fillStyle === 'none'
            ? 'none'
            : colour;
    return (
      <path
        {...common}
        d={polygonsPath(g.polygons)}
        fillRule="evenodd"
        fill={fill}
        fillOpacity={fill === 'none' ? undefined : op}
        stroke={colour}
        strokeWidth={meaning === 'sovereignty' ? 3 : 1.5}
        strokeDasharray={
          meaning === 'sovereignty' ? '10 5' : meaning === 'claim' ? '4 3' : DASH[String(f.style.borderStyle)]
        }
        vectorEffect="non-scaling-stroke"
      />
    );
  }
  if ('line' in g)
    return (
      <polyline
        {...common}
        points={g.line.map(([x, y]) => `${x},${y}`).join(' ')}
        fill="none"
        stroke={colour}
        strokeOpacity={typeof f.style.strokeOpacity === 'number' ? f.style.strokeOpacity : 0.9}
        strokeWidth={typeof f.style.strokeWidth === 'number' ? Math.max(1, f.style.strokeWidth) : 2}
        strokeDasharray={DASH[String(f.style.strokeStyle)]}
        vectorEffect="non-scaling-stroke"
      />
    );
  const [x, y] = g.point;
  if (f.type === 'label')
    return (
      <text {...common} x={x} y={y} fontSize={14 / s} textAnchor="middle" dominantBaseline="middle">
        {f.name}
      </text>
    );
  const r = (f.style.iconSize === 'small' ? 5 : 7) / s;
  const pinColour = typeof f.style.iconColor === 'string' ? f.style.iconColor : colour;
  return (
    <g {...common}>
      <circle
        cx={x}
        cy={y}
        r={r}
        fill={pinColour}
        stroke="#fff"
        strokeWidth={1.5}
        vectorEffect="non-scaling-stroke"
      />
      {f.style.labelVisibility === 'always' && (
        <text x={x} y={y - r * 1.8} fontSize={12 / s} textAnchor="middle" className="map-pin-label">
          {f.name}
        </text>
      )}
    </g>
  );
}

const LIST_ORDER: Record<MapFeature['type'], number> = { pin: 0, label: 1, path: 2, region: 3 };

const ORDER = (d: Drawn) =>
  d.f.type === 'region'
    ? d.f.meaning === 'geography' || d.layer !== 'Political'
      ? 0
      : d.f.meaning === 'control'
        ? 1
        : d.f.meaning === 'sovereignty'
          ? 2
          : 3
    : d.f.type === 'path'
      ? 4
      : d.f.type === 'label'
        ? 5
        : 6;

/** Sovereignty is drawn only where it differs from control: the same polity over the same area is drawn once. */
function sovereigntyDiffers(f: MapFeature, all: readonly MapFeature[]): boolean {
  if (f.meaning !== 'sovereignty' || !f.entity) return true;
  return !all.some(
    (c) =>
      c.meaning === 'control' &&
      c.entity?.uid === f.entity!.uid &&
      c.truth !== 'false' &&
      c.bounds.every((v, i) => Math.abs(v - f.bounds[i]!) < 1),
  );
}

// ------------------------------------------------------------------------------------------------ the viewer

function useMapRead(uid: string, date: string | null, editing: boolean) {
  return useLiveApi<MapData>(
    date === null
      ? null
      : '/wiki/read/map?ref=' +
          encodeURIComponent(uid) +
          (editing ? '&hidden=1' : '') +
          (date ? '&asOf=' + encodeURIComponent(date) : ''),
    (s, d) => {
      if (includes(s.maps, uid) || s.features === 'many' || s.features?.some(([map]) => map === uid))
        return true;
      if (!d) return false;
      if (touches(new Set([d.image.uid, ...d.painted.map((p) => p.uid)]), s.images)) return true;
      const linked = new Set([uid]);
      for (const p of d.places) linked.add(p.uid);
      if (d.parent) linked.add(d.parent.uid);
      for (const f of d.features)
        if (f.entity) {
          linked.add(f.entity.uid);
          if (f.entity.map) linked.add(f.entity.map.uid);
        }
      return entityChanged(linked, s) || touches(linked, s.maps);
    },
    () =>
      !!document.querySelector(
        '.map-page[data-drafting=true], .map-page [role=dialog], .map-page .map-slider:active',
      ),
  );
}

export function MapViewer({ uid }: { uid: string }) {
  const { query } = useRoute();
  const wanted = query.get('feature');
  const editing = query.get('edit') === '1';
  const date = query.get('asOf') ?? '';
  const [pin, setPin] = useState<Pin | null>(null);
  // Keep both reads subscribed. Switching dates changes only which answer the
  // existing stage displays. A preview never changes either request address.
  const [lastEnd, setLastEnd] = useState<string | null>(null);
  const atStart = !pin || pin.start === date;
  const end = atStart ? lastEnd : date;
  const first = useMapRead(uid, editing ? date : (pin?.start ?? date), editing);
  const second = useMapRead(uid, pin && !editing ? end : null, false);
  useEffect(() => {
    if (!atStart) setLastEnd(date);
    if (!pin || editing) {
      setLastEnd(null);
      second.set(() => undefined);
      setPin(null);
    }
  }, [atStart, date, pin, editing, second.set]);
  const r = atStart || editing ? first : second;
  const data = r.data ?? first.data;
  useTabTitle(data ? data.name : undefined);
  if (r.error && (!data || r.error.status === 404))
    return (
      <p className="note note-bad" role="alert">
        {r.error.message}
      </p>
    );
  if (!data) return <Loading />;
  return (
    <Viewer
      data={data}
      wanted={wanted}
      framed={framedOf(query)}
      reload={r.reload}
      editMode={editing}
      pin={pin}
      setPin={setPin}
      end={second.data?.date.text}
      loading={r.loading}
      error={r.error}
    />
  );
}

/**
 * W5c.2 (ADR 0143): how a document's map block framed the map, from the address: `at` (x,y in pixels of the base
 * image), `zoom` (1 shows the whole map) and `layers` (the layers shown, by name, comma-separated).
 */
export interface Framed {
  readonly at: Pixel | null;
  readonly zoom: number | null;
  readonly layers: readonly string[] | null;
}
export function framedOf(q: URLSearchParams): Framed {
  const at = (q.get('at') ?? '').split(',').map(Number);
  const zoom = Number(q.get('zoom'));
  const layers = q.get('layers');
  return {
    at: at.length === 2 && at.every((v) => Number.isFinite(v)) ? [at[0]!, at[1]!] : null,
    zoom: Number.isFinite(zoom) && zoom > 0 ? zoom : null,
    layers: layers ? layers.split(',').filter(Boolean) : null,
  };
}

function Viewer({
  data,
  wanted,
  framed,
  reload,
  editMode,
  pin,
  setPin,
  end,
  loading,
  error,
}: {
  pin: Pin | null;
  setPin: (pin: Pin | null) => void;
  end: string | undefined;
  loading: boolean;
  error: ApiError | undefined;
  data: MapData;
  wanted: string | null;
  framed: Framed;
  reload: () => void;
  editMode: boolean;
}) {
  const go = useGo();
  const { query } = useRoute();
  const api = useProjectApi();
  const info = useReaderInfo();
  const editing = editMode && !!info?.writable;
  const stay: Record<string, string> = editing ? { edit: '1' } : {};

  // -------------------------------------------------- the owner's drafts (W5c.2): drawn in place of the server's
  const [drafts, setDrafts] = useState<Map<string, Draft>>(() => new Map());
  const draftsRef = useRef(drafts);
  draftsRef.current = drafts;
  const [tool, setTool] = useState<Tool>('select');
  const [sketch, setSketch] = useState<Pixel[]>([]);
  const [form, setForm] = useState<'moment' | 'painted' | null>(null);
  const [saving, setSaving] = useState(false);
  const [said, setSaid] = useState<{ bad: boolean; text: string } | null>(null);
  const added = useRef(0);
  const features = useMemo(
    () => (editing ? withDrafts(data.features, drafts) : data.features),
    [editing, data.features, drafts],
  );
  useEffect(() => {
    // A reload (after a conflict, or a new date): the drafts are carried onto the features as they are now.
    setDrafts((d) => (d.size ? rebased(data.features, d) : d));
  }, [data.features]);
  // DASH-2: the drawing (an unfinished region or path included) is kept in the browser, offered back when the map is
  // opened for editing again, and dropped once saved or discarded; leaving with it unsaved asks first.
  const keptKey = `map:${data.uid}`;
  const restored = useRef<string | null>(null);
  useEffect(() => {
    if (!editing || restored.current === keptKey) return;
    restored.current = keptKey;
    const k = readKept<MapDrawing>(keptKey);
    if (!k || (!k.value.drafts.length && !k.value.sketch.length)) return;
    const back = new Map(k.value.drafts);
    for (const key of back.keys()) {
      const n = /^new-(\d+)$/.exec(key);
      if (n) added.current = Math.max(added.current, Number(n[1]));
    }
    setDrafts(rebased(data.features, back));
    if (k.value.sketch.length) {
      setTool(k.value.tool);
      setSketch(k.value.sketch);
    }
    setSaid({
      bad: false,
      text: `Your unsaved drawing from ${new Date(k.at).toLocaleString()} is back. Save it, or Discard to start again from the map as it is.`,
    });
  }, [editing, keptKey]);
  const drawing = drafts.size > 0 || sketch.length > 0;
  useEffect(() => {
    if (!editing || restored.current !== keptKey) return;
    if (drawing) keep<MapDrawing>(keptKey, { drafts: [...drafts], sketch, tool });
    else dropKept(keptKey);
  }, [editing, keptKey, drawing, drafts, sketch, tool]);
  useUnsaved(
    editing && drawing
      ? 'Your changes to this map are not saved. Leave anyway? (They are kept as a draft.)'
      : null,
  );
  const draft = useCallback(
    (f: MapFeature) =>
      setDrafts((d) => {
        const n = new Map(d);
        const had = d.get(f.uid);
        const was = had?.was ?? data.features.find((x) => x.uid === f.uid);
        const g = { ...f, bounds: boundsOf(f.geometry) };
        n.set(f.uid, had?.kind === 'add' || !was ? { kind: 'add', f: g } : { kind: 'change', f: g, was });
        return n;
      }),
    [data.features],
  );
  const remove = (f: MapFeature) => {
    setDrafts((d) => {
      const n = new Map(d);
      const had = d.get(f.uid);
      if (had?.kind === 'add') n.delete(f.uid);
      else {
        const was = had?.was ?? data.features.find((x) => x.uid === f.uid);
        if (was) n.set(f.uid, { kind: 'delete', f: was, was });
      }
      return n;
    });
    setChosen(null);
  };
  const addDrawn = (type: MapFeature['type'], geometry: MapFeature['geometry']) => {
    const f = drawnFeature(++added.current, type, geometry);
    setDrafts((d) => new Map(d).set(f.uid, { kind: 'add', f }));
    setChosen(f.uid);
  };
  const finishSketch = () => {
    if (tool === 'path' && sketch.length >= 2) addDrawn('path', { line: sketch });
    if (tool === 'region' && sketch.length >= 3) addDrawn('region', { polygons: [sketch] });
    setSketch([]);
  };
  const save = async () => {
    const changes = changesOf(drafts);
    if (!changes.length) {
      setDrafts(new Map());
      return;
    }
    // DASH-1: the drafts as sent: the reply settles these only (drawing goes on meanwhile).
    const sent = drafts;
    setSaving(true);
    setSaid(null);
    try {
      const r = await api.post<{ added?: string[] }>('/wiki/edit/map/save', { map: data.uid, changes });
      const left = afterSave(draftsRef.current, sent, r.added ?? []).size;
      setDrafts((d) => afterSave(d, sent, r.added ?? []));
      setSaid({
        bad: false,
        text: `Saved: ${changes.length} change${changes.length === 1 ? '' : 's'}, one revision (on Review, with Revert).${left ? " What you've drawn since isn't saved yet." : ''}`,
      });
      reload();
    } catch (e) {
      setSaid({
        bad: true,
        text: isConflict(e)
          ? 'A feature changed since this page read it (an agent may have linked, dated or renamed it). The map is read again and your changes are kept over it: look, then Save again.'
          : maybeSaved(e)
            ? `${DROPPED_CHANGE} The map is read again: look at it before saving again.`
            : e instanceof Error
              ? e.message
              : String(e),
      });
      if (isConflict(e) || maybeSaved(e)) reload();
    } finally {
      setSaving(false);
    }
  };
  const done = () => {
    if (drawing && !window.confirm('Leave the editor and discard the unsaved changes?')) return;
    // Discarded now, so leaving does not ask a second time.
    flushSync(() => {
      setDrafts(new Map());
      setSketch([]);
    });
    dropKept(keptKey);
    go(`/w/map/${data.uid}`, chosen && !chosen.startsWith('new-') ? { feature: chosen } : {});
  };
  const tilesDone = useCallback(() => {
    if (data.image.tiles.state !== 'done' || data.painted.some((p) => p.tiles.state !== 'done')) reload();
  }, [data, reload]);
  const W = data.image.width;
  const H = data.image.height;
  const frame = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const svg = useRef<SVGSVGElement>(null);
  const view = useRef<View>({ x: 0, y: 0, s: 1 });
  const [cull, setCull] = useState<Cull>({ minX: 0, minY: 0, maxX: W, maxY: H, s: 1 });
  const [layersOff, setLayersOff] = useState<Set<string>>(() =>
    framed.layers
      ? new Set(data.features.map(layerOf).filter((l) => !framed.layers!.includes(l)))
      : new Set(),
  );
  const [chosen, setChosen] = useState<string | null>(wanted);
  const [comparing, setComparing] = useState(false);
  // The depicted place can have no feature of its own. Keep it selectable too.
  const choosePlace = useCallback(
    (uid: string | null) => {
      if (!uid) return setChosen(null);
      const linked = features.filter((f) => f.entity?.uid === uid);
      setChosen(linked.find((f) => f.truth !== 'false')?.uid ?? linked[0]?.uid ?? uid);
    },
    [features],
  );
  const [hover, setHoverState] = useState<MapFeature | null>(null);
  const tip = useRef<HTMLDivElement>(null);
  const tipAt = useRef({ x: 0, y: 0 });
  const setHover = useCallback((h: { f: MapFeature; x: number; y: number } | null) => {
    if (h) {
      tipAt.current = { x: h.x, y: h.y };
      if (tip.current) {
        tip.current.style.left = `${h.x + 12}px`;
        tip.current.style.top = `${h.y + 12}px`;
      }
    }
    setHoverState((was) => (was?.uid === h?.f.uid ? was : (h?.f ?? null)));
  }, []);
  const [preview, setPreview] = useState<number | null>(null);
  const [previewText, setPreviewText] = useState<string | null>(null);
  const [measure, setMeasure] = useState<Pixel[] | null>(null);
  const [scaleMode, setScaleMode] = useState<Pixel[] | null>(null);
  const fitted = useRef(false);

  // -------------------------------------------------- the transform (moved straight on the stage; drawing follows)
  const updateCull = useCallback(
    (force = false) => {
      const el = frame.current;
      if (!el) return;
      const { x, y, s } = view.current;
      const w = el.clientWidth || 800;
      const h = el.clientHeight || 500;
      const v = { minX: -x / s, minY: -y / s, maxX: (w - x) / s, maxY: (h - y) / s };
      setCull((c) => {
        const inside = v.minX >= c.minX && v.minY >= c.minY && v.maxX <= c.maxX && v.maxY <= c.maxY;
        if (!force && inside && Math.abs(Math.log2(s / c.s)) < 0.15) return c;
        const mx = (v.maxX - v.minX) * 0.5;
        const my = (v.maxY - v.minY) * 0.5;
        return { minX: v.minX - mx, minY: v.minY - my, maxX: v.maxX + mx, maxY: v.maxY + my, s };
      });
    },
    [setCull],
  );
  // Keep the transform separate from the map answer. Feature edits, a
  // different painted layer and a fresh stream must never refit the map.
  const saveTimer = useRef<number | undefined>(undefined);
  const remember = useCallback(() => {
    clearTimeout(saveTimer.current);
    saveTimer.current = undefined;
    if (!fitted.current) return;
    try {
      history.replaceState({ ...history.state, mapPlace: { uid: data.uid, ...view.current } }, '');
    } catch {
      /* History can be unavailable. */
    }
  }, [data.uid]);
  useEffect(() => {
    window.addEventListener('pagehide', remember);
    window.addEventListener('wiki-leave', remember);
    return () => {
      clearTimeout(saveTimer.current);
      window.removeEventListener('pagehide', remember);
      window.removeEventListener('wiki-leave', remember);
    };
  }, [remember]);
  const apply = useCallback(() => {
    const st = stage.current;
    if (!st) return;
    const { x, y, s } = view.current;
    st.style.transform = `translate(${x}px, ${y}px) scale(${s})`;
    updateCull();
    if (saveTimer.current === undefined) saveTimer.current = window.setTimeout(remember, 500);
  }, [updateCull, remember]);
  const fitTo = useCallback(
    (b: [number, number, number, number], pad = 0.1) => {
      const el = frame.current;
      if (!el) return;
      const w = el.clientWidth || 800;
      const h = el.clientHeight || 500;
      const bw = Math.max(b[2] - b[0], 1);
      const bh = Math.max(b[3] - b[1], 1);
      const s = Math.min(MAX_SCALE, Math.max(MIN_SCALE, Math.min(w / bw, h / bh) * (1 - pad)));
      view.current = { s, x: w / 2 - ((b[0] + b[2]) / 2) * s, y: h / 2 - ((b[1] + b[3]) / 2) * s };
      apply();
      updateCull(true);
    },
    [apply, updateCull],
  );
  const zoomAt = useCallback(
    (factor: number, cx?: number, cy?: number) => {
      const el = frame.current;
      if (!el) return;
      const { x, y, s } = view.current;
      const px = cx ?? el.clientWidth / 2;
      const py = cy ?? el.clientHeight / 2;
      const ns = Math.min(MAX_SCALE, Math.max(MIN_SCALE, s * factor));
      view.current = { s: ns, x: px - ((px - x) / s) * ns, y: py - ((py - y) / s) * ns };
      apply();
    },
    [apply],
  );
  useEffect(() => {
    if (fitted.current) return;
    fitted.current = true;
    const old = (history.state as { mapPlace?: View & { uid: string } } | null)?.mapPlace;
    if (
      old?.uid === data.uid &&
      [old.x, old.y, old.s].every(Number.isFinite) &&
      old.s >= MIN_SCALE &&
      old.s <= MAX_SCALE
    ) {
      view.current = { x: old.x, y: old.y, s: old.s };
      apply();
      return;
    }
    const f = wanted ? data.features.find((x) => x.uid === wanted) : null;
    if (f) {
      const [a, b, c, d] = f.bounds;
      const m = Math.max(c - a, d - b, Math.min(W, H) / 8);
      fitTo([(a + c) / 2 - m, (b + d) / 2 - m, (a + c) / 2 + m, (b + d) / 2 + m], 0);
    } else if (framed.at || framed.zoom) {
      const z = framed.zoom ?? 1;
      const [x, y] = framed.at ?? [W / 2, H / 2];
      fitTo([x - W / z / 2, y - H / z / 2, x + W / z / 2, y + H / z / 2], 0.02);
    } else fitTo([0, 0, W, H], 0.02);
  }, [data.features, fitTo, wanted, framed, W, H]);
  useEffect(() => {
    const el = frame.current;
    if (!el || typeof ResizeObserver !== 'function') return;
    const o = new ResizeObserver(() => updateCull(true));
    o.observe(el);
    return () => o.disconnect();
  }, [updateCull]);

  // -------------------------------------------------- pointer, wheel and keyboard
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const moved = useRef(0);
  const pinch = useRef<{ d: number; s: number } | null>(null);
  const drag = useRef<{ f: MapFeature; from: Pixel } | null>(null);
  const local = (e: { clientX: number; clientY: number }) => {
    const r = frame.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const toImage = (p: { x: number; y: number }): Pixel => {
    const { x, y, s } = view.current;
    return [(p.x - x) / s, (p.y - y) / s];
  };
  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    try {
      frame.current?.setPointerCapture?.(e.pointerId);
    } catch {
      // A pointer the browser no longer counts as active (or a synthetic one): the drag works without capture.
    }
    pointers.current.set(e.pointerId, local(e));
    moved.current = 0;
    drag.current = null;
    if (editing && tool === 'select' && chosen && pointers.current.size === 1) {
      // The chosen feature, pressed: it is dragged (anything else pans the map).
      const under =
        typeof document.elementFromPoint === 'function'
          ? document.elementFromPoint(e.clientX, e.clientY)
          : null;
      const hit = under?.closest?.('[data-uid]')?.getAttribute('data-uid');
      const f = hit === chosen ? features.find((x) => x.uid === chosen) : undefined;
      if (f) drag.current = { f, from: toImage(local(e)) };
    }
    if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()];
      pinch.current = { d: Math.hypot(a!.x - b!.x, a!.y - b!.y), s: view.current.s };
    }
  };
  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const was = pointers.current.get(e.pointerId);
    if (!was) return;
    const now = local(e);
    pointers.current.set(e.pointerId, now);
    if (pointers.current.size === 2 && pinch.current) {
      const [a, b] = [...pointers.current.values()];
      const d = Math.hypot(a!.x - b!.x, a!.y - b!.y);
      const target = (pinch.current.s * d) / Math.max(pinch.current.d, 1);
      zoomAt(target / view.current.s, (a!.x + b!.x) / 2, (a!.y + b!.y) / 2);
      moved.current += 10;
      return;
    }
    const dx = now.x - was.x;
    const dy = now.y - was.y;
    moved.current += Math.abs(dx) + Math.abs(dy);
    if (drag.current) {
      if (moved.current <= 5) return;
      const at = toImage(now);
      const d = drag.current;
      draft({ ...d.f, geometry: movedGeometry(d.f.geometry, at[0] - d.from[0], at[1] - d.from[1]) });
      return;
    }
    view.current = { ...view.current, x: view.current.x + dx, y: view.current.y + dy };
    apply();
  };
  const onPointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    const was = pointers.current.get(e.pointerId);
    pointers.current.delete(e.pointerId);
    if (pointers.current.size < 2) pinch.current = null;
    drag.current = null;
    if (!was || moved.current > 5) return;
    // A tap or click: measuring, setting the scale, drawing, or choosing a feature.
    const p = toImage(local(e));
    const at: Pixel = [Math.round(p[0] * 10) / 10, Math.round(p[1] * 10) / 10];
    if (editing && (tool === 'pin' || tool === 'label')) {
      addDrawn(tool, { point: at });
      return;
    }
    if (editing && (tool === 'path' || tool === 'region')) {
      setSketch((k) => [...k, at]);
      return;
    }
    if (measure) {
      setMeasure([...measure, p]);
      return;
    }
    if (scaleMode && scaleMode.length < 2) {
      setScaleMode([...scaleMode, p]);
      return;
    }
    // The frame captured the pointer, so the event's target is the frame: what is under the pointer is asked for.
    const under =
      typeof document.elementFromPoint === 'function'
        ? document.elementFromPoint(e.clientX, e.clientY)
        : null;
    const target = (under ?? (e.target as Element)).closest?.('[data-uid]');
    const fuid = target?.getAttribute('data-uid');
    setChosen(fuid ?? null);
  };
  useEffect(() => {
    const el = frame.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const p = local(e);
      zoomAt(Math.exp(-e.deltaY * (e.deltaMode === 1 ? 0.05 : 0.0015)), p.x, p.y);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [zoomAt]);
  const onKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const step = 80;
    const pan = (dx: number, dy: number) => {
      view.current = { ...view.current, x: view.current.x + dx, y: view.current.y + dy };
      apply();
    };
    if (e.key === 'ArrowLeft') pan(step, 0);
    else if (e.key === 'ArrowRight') pan(-step, 0);
    else if (e.key === 'ArrowUp') pan(0, step);
    else if (e.key === 'ArrowDown') pan(0, -step);
    else if (e.key === '+' || e.key === '=') zoomAt(1.4);
    else if (e.key === '-' || e.key === '_') zoomAt(1 / 1.4);
    else if (e.key === '0') fitTo([0, 0, W, H], 0.02);
    else if (e.key === 'Escape') {
      setMeasure(null);
      setScaleMode(null);
      setChosen(null);
      setSketch([]);
    } else if (e.key === 'Enter' && sketch.length) finishSketch();
    else return;
    e.preventDefault();
  };

  // -------------------------------------------------- what is drawn
  const layers = useMemo(() => {
    const names = new Set<string>();
    for (const f of features) names.add(layerOf(f));
    const rest = [...names].filter((n) => n !== 'Geography' && n !== 'Political').sort();
    return [
      ...(names.has('Geography') ? ['Geography'] : []),
      ...(names.has('Political') ? ['Political'] : []),
      ...rest,
    ];
  }, [features]);
  const drawn = useMemo(() => {
    const out: Drawn[] = [];
    for (const f of features) {
      const layer = layerOf(f);
      if (layersOff.has(layer)) continue;
      const [a, b, c, d] = f.bounds;
      if (c < cull.minX || a > cull.maxX || d < cull.minY || b > cull.maxY) continue;
      if (!sovereigntyDiffers(f, features)) continue;
      out.push({ f, layer });
    }
    return out.sort((x, y) => ORDER(x) - ORDER(y));
  }, [features, layersOff, cull]);
  const hatches = useMemo(() => {
    const set = new Set<string>();
    for (const d of drawn)
      if (d.f.type === 'region' && (d.f.meaning === 'claim' || d.f.style.fillStyle === 'striped'))
        set.add(colourOf(d.f));
    return [...set];
  }, [drawn]);
  const shapes = useMemo(
    () => drawn.map((d) => <FeatureShape key={d.f.uid} f={d.f} s={cull.s} chosen={d.f.uid === chosen} />),
    [drawn, cull.s, chosen],
  );
  // The features in view as a list (for the keyboard and a screen reader): places first, then paths, then regions.
  const inView = useMemo(
    () =>
      drawn
        .filter((d) => d.f.truth !== 'false' && d.f.name)
        .sort(
          (a, b) => LIST_ORDER[a.f.type] - LIST_ORDER[b.f.type] || a.f.name.localeCompare(b.f.name, 'en-GB'),
        ),
    [drawn],
  );

  // The image shown: the painted one the server chose, or (while the slider previews) the one whose period holds.
  const shownImage = useMemo(() => {
    if (preview === null) return data.shown.image;
    let best: (typeof data.painted)[number] | null = null;
    for (const p of data.painted) {
      const t = truthAt(p.spans, preview);
      if (t === 'false') continue;
      if (!best || (p.spans[0]?.lo ?? 0) > (best.spans[0]?.lo ?? 0)) best = p;
    }
    return best ?? data.image;
  }, [preview, data]);

  // -------------------------------------------------- the slider: a preview while dragged, the address on release
  const spans = useMemo(() => new Map(data.features.map((f) => [f.uid, f.spans])), [data.features]);
  const raf = useRef(0);
  const datesAsked = useRef(0);
  /** The drawing as the server said (after a preview, whatever became of it). */
  const serversTruths = useCallback(() => {
    const root = svg.current;
    if (!root) return;
    const truth = new Map(features.map((f) => [f.uid, f.truth]));
    for (const el of root.querySelectorAll<SVGElement>('[data-uid]'))
      el.setAttribute('data-truth', truth.get(el.getAttribute('data-uid') ?? '') ?? 'false');
  }, [features]);
  const previewAt = (pos: number) => {
    setPreview(pos);
    cancelAnimationFrame(raf.current);
    raf.current = requestAnimationFrame(() => {
      const root = svg.current;
      if (!root) return;
      for (const el of root.querySelectorAll<SVGElement>('[data-uid]')) {
        const sp = spans.get(el.getAttribute('data-uid') ?? '');
        if (sp) el.setAttribute('data-truth', truthAt(sp, pos));
      }
    });
    const n = ++datesAsked.current;
    window.setTimeout(() => {
      if (n !== datesAsked.current) return;
      void api
        .get<{ dates: { text: string }[] }>(
          `/wiki/read/map-dates?pos=${Math.round(pos)}&detail=${data.sliderDetail}`,
        )
        .then((x) => {
          if (n === datesAsked.current) setPreviewText(x.dates[0]?.text ?? null);
        })
        .catch(() => undefined);
    }, 120);
  };
  const clearPreview = useCallback(() => {
    datesAsked.current++;
    cancelAnimationFrame(raf.current);
    setPreview(null);
    setPreviewText(null);
    serversTruths();
  }, [serversTruths]);
  const changeDate = (text: string) => {
    clearPreview();
    go(
      `/w/map/${data.uid}`,
      {
        asOf: text,
        ...stay,
        ...(chosenF && !chosenF.uid.startsWith('new-') ? { feature: chosenF.uid } : {}),
      },
      { scroll: 'keep' },
    );
  };
  const commit = async (pos: number) => {
    const request = ++datesAsked.current;
    try {
      const x = await api.get<{ dates: { text: string }[] }>(
        `/wiki/read/map-dates?pos=${Math.round(pos)}&detail=${data.sliderDetail}`,
      );
      const text = x.dates[0]?.text;
      if (request === datesAsked.current && text) changeDate(text);
    } catch (e) {
      if (request === datesAsked.current)
        setSaid({ bad: true, text: e instanceof Error ? e.message : String(e) });
    } finally {
      if (request === datesAsked.current) clearPreview();
    }
  };
  useEffect(() => {
    // The server's answer arrived: the drawing is the server's again.
    clearPreview();
  }, [data, clearPreview]);
  const sliderValue = preview ?? Math.round((data.at.lo + data.at.hi) / 2);
  const span = Math.max(1, data.range.hi - data.range.lo);
  const step = Math.max(1, Math.round(span / 400));

  // -------------------------------------------------- the chosen feature
  const chosenF = features.find((f) => f.uid === chosen) ?? null;
  const tooltipFor = (f: MapFeature) =>
    [
      f.name || '(unnamed)',
      f.entity && f.entity.name !== f.name ? `· ${f.entity.name}` : '',
      f.meaning && f.meaning !== 'geography' ? `· ${f.meaning}` : '',
      f.truth === 'possibly' ? `· possibly${f.reason ? `: ${f.reason}` : ''}` : '',
    ]
      .filter(Boolean)
      .join(' ');

  return (
    <section
      data-drafting={!!(drafts.size || sketch.length || form || saving || scaleMode)}
      className="map-page"
      aria-labelledby="map-h"
    >
      <header className="map-head">
        <div className="map-title">
          <h1 id="map-h">{data.name}</h1>
          {info?.writable && (
            <MapOwnerMenu
              data={data}
              onChanged={(message) => {
                setSaid({ bad: false, text: message });
                reload();
              }}
              onDeleted={() => go('/w/maps')}
            />
          )}
        </div>
        <p className="muted small-text">
          {data.places.length > 0 && (
            <>
              The map of <PlaceLinks places={data.places} />
              {' · '}
            </>
          )}
          As of <strong>{data.date.text}</strong>
          {data.shown.painted !== null && (
            <>
              {' · '}painted image “{data.painted[data.shown.painted]?.title}”
              <Truth truth={data.shown.truth} {...(data.shown.reason ? { reason: data.shown.reason } : {})} />
            </>
          )}
          {data.parent && (
            <>
              {' · '}
              <WLink href={`/w/map/${data.parent.uid}`}>Up to {data.parent.name}</WLink>
            </>
          )}
        </p>
      </header>

      <div className="map-toolbar" role="toolbar" aria-label="The map">
        <fieldset className="map-layers">
          <legend className="offscreen">Layers</legend>
          {layers.map((l) => (
            <label key={l}>
              <input
                type="checkbox"
                checked={!layersOff.has(l)}
                onChange={(e) =>
                  setLayersOff((s) => {
                    const n = new Set(s);
                    if (e.target.checked) n.delete(l);
                    else n.add(l);
                    return n;
                  })
                }
              />{' '}
              {l}
            </label>
          ))}
        </fieldset>
        <span className="map-zoom">
          <button type="button" className="small" onClick={() => zoomAt(1.4)} aria-label="Zoom in">
            +
          </button>
          <button type="button" className="small" onClick={() => zoomAt(1 / 1.4)} aria-label="Zoom out">
            −
          </button>
          <button type="button" className="small" onClick={() => fitTo([0, 0, W, H], 0.02)}>
            Fit
          </button>
        </span>
        {data.scale && (
          <button
            type="button"
            className="small"
            aria-pressed={measure !== null}
            onClick={() => setMeasure(measure ? null : [])}
          >
            {measure ? 'Stop measuring' : 'Measure'}
          </button>
        )}
        {!editing && (
          <button
            type="button"
            className="small"
            aria-pressed={comparing}
            onClick={() => {
              setComparing(!comparing);
              setPin(null);
            }}
          >
            {comparing ? 'Close comparison' : 'Compare dates'}
          </button>
        )}
        {info?.writable && !editing && (
          <button type="button" className="small" onClick={() => go(`/w/map/${data.uid}`, { edit: '1' })}>
            Edit the map
          </button>
        )}
      </div>
      {editing && (
        <EditBar
          tool={tool}
          setTool={(t) => {
            setTool(t);
            setSketch([]);
          }}
          sketch={sketch}
          onFinish={finishSketch}
          onCancelSketch={() => setSketch([])}
          count={drafts.size}
          busy={saving}
          onSave={() => void save()}
          onDiscard={() => {
            if (!window.confirm('Discard the unsaved changes?')) return;
            setDrafts(new Map());
            setSketch([]);
          }}
          onMoment={() => setForm('moment')}
          onPainted={() => setForm('painted')}
          onDone={done}
        />
      )}
      {said && (
        <p className={`note${said.bad ? ' note-bad' : ''}`} role={said.bad ? 'alert' : 'status'}>
          {said.text}
        </p>
      )}
      {editing && form === 'moment' && (
        <MomentForm
          data={data}
          onCancel={() => setForm(null)}
          onDone={() => {
            setForm(null);
            setSaid({
              bad: false,
              text: 'The moment was copied (one revision, on Review). Choose it on the slider to redraw it.',
            });
            reload();
          }}
        />
      )}
      {editing && form === 'painted' && (
        <PaintedForm
          data={data}
          onCancel={() => setForm(null)}
          onDone={() => {
            setForm(null);
            setSaid({
              bad: false,
              text: 'The painted image was added (one revision, on Review); its tiles are being cut.',
            });
            reload();
          }}
        />
      )}
      {info?.writable &&
        (editing ||
          data.image.tiles.state !== 'done' ||
          data.painted.some((p) => p.tiles.state !== 'done')) && (
          <TilingProgress uid={data.uid} onDone={tilesDone} />
        )}

      {error && (
        <p className="note note-bad" role="alert">
          {error.message} The map still shows {data.date.text}.
        </p>
      )}
      <div className="map-body">
        <div
          ref={frame}
          className={`map-frame${measure || scaleMode || (editing && tool !== 'select') ? ' map-frame-measuring' : ''}${editing ? ' map-frame-editing' : ''}`}
          tabIndex={0}
          role="application"
          aria-roledescription="map"
          aria-label={`${data.name}. Drag, or use the arrow keys, to move; the wheel, a pinch, or + and −, to zoom; 0 to fit.`}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
          onKeyDown={onKey}
          onMouseLeave={() => setHover(null)}
          data-testid="map-frame"
        >
          <div ref={stage} className="map-stage">
            <div
              className="map-images"
              ref={(el) => {
                if (!el) return;
                el.style.width = `${W}px`;
                el.style.height = `${H}px`;
              }}
            >
              <Tiles image={shownImage} width={W} height={H} cull={cull} />
            </div>
            <svg
              ref={svg}
              className="map-svg"
              width={W}
              height={H}
              viewBox={`0 0 ${W} ${H}`}
              aria-hidden="true"
              onMouseMove={(e) => {
                const t = (e.target as Element).closest?.('[data-uid]');
                const fuid = t?.getAttribute('data-uid');
                const f = fuid ? features.find((x) => x.uid === fuid) : null;
                if (!f) return setHover(null);
                const p = local(e);
                setHover({ f, x: p.x, y: p.y });
              }}
            >
              <defs>
                {hatches.map((c) => (
                  <pattern
                    key={c}
                    id={`hatch-${c.replace(/[^a-z0-9]/giu, '')}`}
                    patternUnits="userSpaceOnUse"
                    width={8 / cull.s}
                    height={8 / cull.s}
                    patternTransform="rotate(45)"
                  >
                    <rect width={3 / cull.s} height={8 / cull.s} fill={c} />
                  </pattern>
                ))}
              </defs>
              {shapes}
              {measure && measure.length > 0 && (
                <polyline
                  className="map-measure"
                  points={measure.map(([x, y]) => `${x},${y}`).join(' ')}
                  fill="none"
                  vectorEffect="non-scaling-stroke"
                />
              )}
              {sketch.length > 0 &&
                (tool === 'region' ? (
                  <polygon
                    className="map-sketch"
                    points={sketch.map(([x, y]) => `${x},${y}`).join(' ')}
                    vectorEffect="non-scaling-stroke"
                  />
                ) : (
                  <polyline
                    className="map-sketch"
                    points={sketch.map(([x, y]) => `${x},${y}`).join(' ')}
                    fill="none"
                    vectorEffect="non-scaling-stroke"
                  />
                ))}
              {scaleMode && scaleMode.length > 0 && (
                <polyline
                  className="map-measure"
                  points={scaleMode.map(([x, y]) => `${x},${y}`).join(' ')}
                  fill="none"
                  vectorEffect="non-scaling-stroke"
                />
              )}
            </svg>
          </div>
          {hover && (
            <div
              className="map-tip"
              role="tooltip"
              ref={(el) => {
                tip.current = el;
                if (!el) return;
                el.style.left = `${tipAt.current.x + 12}px`;
                el.style.top = `${tipAt.current.y + 12}px`;
              }}
            >
              {tooltipFor(hover)}
            </div>
          )}
          {data.image.tiles.state !== 'done' && (
            <p className="map-note small-text">
              {data.image.tiles.state === 'failed'
                ? `The tiles could not be made (${data.image.tiles.error ?? 'see the log'}): the whole image is shown.`
                : 'The tiles are being made: the whole image is shown meanwhile.'}
            </p>
          )}
        </div>

        <aside
          className="map-side"
          aria-label={comparing && !editing ? 'Compare dates' : 'The chosen feature'}
        >
          {comparing && !editing ? (
            pin ? (
              <PinnedDates
                map={data.uid}
                pin={pin}
                end={end}
                date={data.date.text}
                loading={loading}
                unpin={() => setPin(null)}
                changeDate={changeDate}
                chosen={chosenF?.entity?.uid ?? chosen ?? undefined}
                choose={choosePlace}
              />
            ) : (
              <PinDate
                disabled={loading || !!error}
                key={chosenF?.entity?.uid}
                selected={chosenF?.entity?.type === 'polity' ? chosenF.entity : null}
                date={data.date.text}
                pin={(p) => {
                  setPin(p);
                  if (query.get('asOf') !== p.start) changeDate(p.start);
                }}
              />
            )
          ) : chosenF && editing ? (
            <EditPanel
              f={chosenF}
              onChange={draft}
              onDelete={() => remove(chosenF)}
              onClose={() => setChosen(null)}
            />
          ) : chosenF ? (
            <FeaturePanel f={chosenF} onClose={() => setChosen(null)} />
          ) : editing ? (
            <p className="muted small-text">
              Choose a tool to draw, or Select and choose a feature to change it (drag it, once chosen, to
              move it). Enter finishes a path or region; Escape abandons it.
            </p>
          ) : (
            <p className="muted small-text">
              Choose a feature on the map, or from the list below, to read about it.
            </p>
          )}
        </aside>
      </div>

      <div className="map-slider">
        <label htmlFor="map-date">Date</label>
        <input
          id="map-date"
          type="range"
          min={data.range.lo}
          max={data.range.hi}
          step={step}
          value={sliderValue}
          aria-valuetext={previewText ?? data.date.text}
          onChange={(e) => previewAt(Number(e.target.value))}
          onPointerUp={(e) => void commit(Number((e.target as HTMLInputElement).value))}
          onKeyUp={(e) => {
            if (e.key.startsWith('Arrow') || e.key === 'Home' || e.key === 'End' || e.key.startsWith('Page'))
              void commit(Number((e.target as HTMLInputElement).value));
          }}
          data-testid="map-slider"
        />
        <output htmlFor="map-date" className="map-slider-said" aria-live="polite">
          {preview !== null ? (previewText ?? '…') : data.date.text}
        </output>
        {data.ticks.length > 0 && (
          <ol className="map-ticks" aria-label="Moments of the political layers">
            {data.ticks.map((t) => (
              <li
                key={t.lo}
                ref={(el) => {
                  if (el) el.style.left = `${((t.lo - data.range.lo) / span) * 100}%`;
                }}
              >
                <button type="button" className="link-button small-text" onClick={() => changeDate(t.text)}>
                  {t.text}
                </button>
              </li>
            ))}
          </ol>
        )}
      </div>

      {data.scale && measure && (
        <MeasureReadout points={measure} data={data} onClear={() => setMeasure([])} />
      )}

      <details className="map-list-view">
        <summary>
          Features in view ({inView.length}){data.counts.hidden > 0 && ` · ${data.counts.hidden} hidden`}
        </summary>
        <ul className="plain-list">
          {inView.slice(0, LIST_MAX).map((d) => (
            <li key={d.f.uid}>
              <button
                type="button"
                className="link-button"
                onClick={() => setChosen(d.f.uid)}
                onFocus={() => {
                  const [a, b, c, e] = d.f.bounds;
                  const { x, y, s } = view.current;
                  setHover({ f: d.f, x: ((a + c) / 2) * s + x, y: ((b + e) / 2) * s + y });
                }}
                onBlur={() => setHover(null)}
              >
                {d.f.name}
              </button>
              <span className="muted small-text">
                {' '}
                · {d.f.type}
                {d.f.meaning && d.f.meaning !== 'geography' ? `, ${d.f.meaning}` : ''} · {d.layer}
              </span>
              <Truth truth={d.f.truth} {...(d.f.reason ? { reason: d.f.reason } : {})} />
            </li>
          ))}
        </ul>
        {inView.length > LIST_MAX && (
          <p className="muted small-text">The first {LIST_MAX} are listed; zoom in to list the rest.</p>
        )}
      </details>

      <ScaleSection
        data={data}
        writable={!!info?.writable}
        picking={scaleMode}
        onPick={(on) => setScaleMode(on ? [] : null)}
        onSaved={() => {
          setScaleMode(null);
          reload();
        }}
        post={(body) => api.post('/wiki/edit/map/scale', body)}
      />
    </section>
  );
}

// ------------------------------------------------------------------------------------------------ the panel

function FeaturePanel({ f, onClose }: { f: MapFeature; onClose: () => void }) {
  const h = useRef<HTMLHeadingElement>(null);
  useEffect(() => h.current?.focus(), [f.uid]);
  const page = useLiveRead<EntityPageData>(
    f.entity ? 'entity?ref=' + f.entity.uid : null,
    (s, d) => !!d && affectsPage(d, s),
  );
  const when = [f.period.start ? `from ${f.period.start}` : '', f.period.end ? `until ${f.period.end}` : '']
    .filter(Boolean)
    .join(' ');
  return (
    <div className="map-panel" data-testid="map-panel">
      <h2 ref={h} tabIndex={-1}>
        {f.entity ? (page.data?.name.name ?? f.entity.name) : f.name || '(unnamed)'}
      </h2>
      <p className="muted small-text">
        {f.name && f.entity && f.name !== (page.data?.name.name ?? f.entity.name)
          ? `“${f.name}” on the map · `
          : ''}
        {f.type}
        {f.meaning ? ` · ${f.meaning === 'geography' ? 'geography' : f.meaning}` : ''}
        {when ? ` · ${when}` : ''}
        {f.period.certainty === 'at_start' && f.period.start ? ' (as drawn then)' : ''}
        <Truth truth={f.truth} {...(f.reason ? { reason: f.reason } : {})} />
        {f.byFacts && <span className="muted"> · decided by the polity’s own facts</span>}
      </p>
      {f.entity && page.data && (
        <>
          <p className="muted small-text">{page.data.typeLabel}</p>
          {page.data.identity.length > 0 && (
            <ul className="plain-list">
              {page.data.identity.slice(0, 8).map((x) => (
                <li key={x.fact}>
                  <span className="muted small-text">{x.label}: </span>
                  <FactValue f={x} />
                </li>
              ))}
            </ul>
          )}
          {page.data.sidebar.containedIn[0] && (
            <p className="small-text">
              <span className="muted">Within: </span>
              <WLink href={page.data.sidebar.containedIn[0].href}>
                {page.data.sidebar.containedIn[0].name}
              </WLink>
            </p>
          )}
        </>
      )}
      {f.entity && page.error && <p className="muted small-text">{page.error.message}</p>}
      <p>
        {f.entity && <WLink href={f.entity.href}>Open the page</WLink>}
        {f.entity?.map && (
          <>
            {' · '}
            <WLink href={`/w/map/${f.entity.map.uid}`}>Open the map of {f.entity.name}</WLink>
          </>
        )}
        {!f.entity && <span className="muted small-text">Not linked to an entity.</span>}
      </p>
      <button type="button" className="small" onClick={onClose}>
        Close
      </button>
    </div>
  );
}

// ------------------------------------------------------------------------------------------------ scale and distances

function MeasureReadout({ points, data, onClear }: { points: Pixel[]; data: MapData; onClear: () => void }) {
  const sc = data.scale!;
  const d = distanceOf(points, sc.perPixel);
  return (
    <div className="map-measure-said" role="status" data-testid="map-measure">
      {points.length < 2 ? (
        <span>Choose points on the map to measure between them.</span>
      ) : (
        <>
          <strong>
            {fmt(d)} {sc.unit}
          </strong>
          {data.speeds.length > 0 && (
            <ul className="plain-list small-text">
              {data.speeds.map((s) => (
                <li key={s.name}>
                  {s.name}: {travelWords(d / s.perDay, data.hoursPerDay)}
                </li>
              ))}
            </ul>
          )}
        </>
      )}{' '}
      <button type="button" className="small link-button" onClick={onClear}>
        Start again
      </button>
    </div>
  );
}

function ScaleSection({
  data,
  writable,
  picking,
  onPick,
  onSaved,
  post,
}: {
  data: MapData;
  writable: boolean;
  picking: Pixel[] | null;
  onPick: (on: boolean) => void;
  onSaved: () => void;
  post: (body: unknown) => Promise<unknown>;
}) {
  const [mode, setMode] = useState<'points' | 'value'>('points');
  const [distance, setDistance] = useState('');
  const [perPixel, setPerPixel] = useState(data.scale ? String(data.scale.perPixel) : '');
  const [unit, setUnit] = useState(data.scale?.unit ?? 'kilometres');
  const [speeds, setSpeeds] = useState(data.speeds.map((s) => ({ name: s.name, perDay: String(s.perDay) })));
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (!writable && !data.scale) return null;
  const save = async (body: Record<string, unknown>) => {
    setBusy(true);
    setProblem(null);
    try {
      await post({ map: data.uid, version: data.version, ...body });
      onSaved();
    } catch (e) {
      setProblem(e instanceof ApiError ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <details className="map-scale">
      <summary>Scale and travel</summary>
      {data.scale ? (
        <p className="small-text">
          One pixel of the base image is {fmt(data.scale.perPixel)} {data.scale.unit}
          {data.scale.from
            ? ` (set from two points ${fmt(data.scale.from.distance)} ${data.scale.unit} apart)`
            : ''}
          .
          {data.speeds.length > 0 &&
            ` Speeds: ${data.speeds.map((s) => `${s.name} ${fmt(s.perDay)} ${data.scale!.unit} a day`).join('; ')}.`}
        </p>
      ) : (
        <p className="small-text muted">This map has no scale yet: without one nothing is measured.</p>
      )}
      {writable && (
        <div className="map-scale-form">
          <fieldset>
            <legend>Set the scale</legend>
            <label>
              <input type="radio" checked={mode === 'points'} onChange={() => setMode('points')} /> By two
              points and the distance between them
            </label>
            <label>
              <input type="radio" checked={mode === 'value'} onChange={() => setMode('value')} /> As a value
            </label>
            {mode === 'points' ? (
              <p className="small-text">
                <button type="button" className="small" onClick={() => onPick(picking === null)}>
                  {picking === null ? 'Choose two points on the map' : 'Stop choosing'}
                </button>{' '}
                {picking !== null && <span>{picking.length} of 2 chosen.</span>}{' '}
                <label>
                  Distance{' '}
                  <input
                    inputMode="decimal"
                    size={8}
                    value={distance}
                    onChange={(e) => setDistance(e.target.value)}
                  />
                </label>
              </p>
            ) : (
              <p className="small-text">
                <label>
                  Units per pixel{' '}
                  <input
                    inputMode="decimal"
                    size={8}
                    value={perPixel}
                    onChange={(e) => setPerPixel(e.target.value)}
                  />
                </label>
              </p>
            )}
            <p className="small-text">
              <label>
                Unit <input size={12} value={unit} onChange={(e) => setUnit(e.target.value)} />
              </label>
            </p>
            <button
              type="button"
              className="small"
              disabled={
                busy ||
                (mode === 'points'
                  ? (picking?.length ?? 0) < 2 || !(Number(distance) > 0)
                  : !(Number(perPixel) > 0))
              }
              onClick={() =>
                void save({
                  scale:
                    mode === 'points'
                      ? {
                          a: picking![0],
                          b: picking![1],
                          distance: Number(distance),
                          unit: unit.trim() || 'kilometres',
                        }
                      : { perPixel: Number(perPixel), unit: unit.trim() || 'kilometres' },
                })
              }
            >
              Save the scale
            </button>{' '}
            {data.scale && (
              <button
                type="button"
                className="small link-button"
                disabled={busy}
                onClick={() => void save({ scale: null })}
              >
                Take the scale away
              </button>
            )}
          </fieldset>
          <fieldset>
            <legend>Speeds (in {data.scale?.unit ?? unit} a day)</legend>
            {speeds.map((s, i) => (
              <p key={i} className="small-text">
                <label>
                  Name{' '}
                  <input
                    size={14}
                    value={s.name}
                    onChange={(e) =>
                      setSpeeds(speeds.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))
                    }
                  />
                </label>{' '}
                <label>
                  A day{' '}
                  <input
                    inputMode="decimal"
                    size={6}
                    value={s.perDay}
                    onChange={(e) =>
                      setSpeeds(speeds.map((x, j) => (j === i ? { ...x, perDay: e.target.value } : x)))
                    }
                  />
                </label>{' '}
                <button
                  type="button"
                  className="small link-button"
                  onClick={() => setSpeeds(speeds.filter((_, j) => j !== i))}
                >
                  Remove
                </button>
              </p>
            ))}
            <button
              type="button"
              className="small link-button"
              onClick={() => setSpeeds([...speeds, { name: '', perDay: '' }])}
            >
              Add a speed
            </button>{' '}
            <button
              type="button"
              className="small"
              disabled={busy || speeds.some((s) => !s.name.trim() || !(Number(s.perDay) > 0))}
              onClick={() =>
                void save({ speeds: speeds.map((s) => ({ name: s.name.trim(), perDay: Number(s.perDay) })) })
              }
            >
              Save the speeds
            </button>
          </fieldset>
          {problem && (
            <p className="note note-bad" role="alert">
              {problem}
            </p>
          )}
        </div>
      )}
    </details>
  );
}
