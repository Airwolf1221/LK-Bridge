/**
 * W5c.2 (ADR 0143): the owner's map editor (decision 2: the owner draws; agents link, date and rename). It works on the
 * map page in edit mode (`edit=1` in the address): the tools draw pins, labels, paths and regions; Select chooses a
 * feature to change its name, link, meaning, period, group, colour or hiding, or to delete it, and drags it to move it.
 * The changes are kept in the page until Save sends them as one owner revision (on Review with Revert); a feature
 * changed meanwhile is refused (the page says so and reloads). New moment copies a political layer to a new date; a
 * painted political image is added with its period; a new map is made of an image the Gallery holds (or one uploaded to
 * it here), and its tiles' cutting is shown as it goes. Dates are written as the owner writes them and read by the
 * calendar on the server, never worked out here.
 */
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ApiError, apiConfig, dashboardWrite } from '../api';
import { useProject, useProjectApi } from '../project';
import { useGo } from './common';
import { EntityPicker } from './facts';
import type { MapData, MapFeature } from './map-viewer';

type Pixel = [number, number];
type Geometry = MapFeature['geometry'];
export type Tool = 'select' | 'pin' | 'label' | 'path' | 'region';
export interface Draft {
  readonly kind: 'add' | 'change' | 'delete';
  /** The feature as the owner has made it (for a deletion: as it was). */
  readonly f: MapFeature;
  /** The server's feature when the draft was begun, whose version the change names (none for an addition). */
  readonly was?: MapFeature;
}

export const TOOLS: readonly [Tool, string, string][] = [
  ['select', 'Select', 'Choose a feature; drag it to move it'],
  ['pin', 'Pin', 'Click to place a pin'],
  ['label', 'Label', 'Click to place a label'],
  ['path', 'Path', 'Click its points, then Finish'],
  ['region', 'Region', 'Click its corners, then Finish'],
];

const said = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** A geometry's bounds (min x, min y, max x, max y). */
export function boundsOf(g: Geometry): [number, number, number, number] {
  const pts: readonly (readonly [number, number])[] =
    'point' in g ? [g.point] : 'line' in g ? g.line : g.polygons.flat();
  let a = Infinity;
  let b = Infinity;
  let c = -Infinity;
  let d = -Infinity;
  for (const [x, y] of pts) {
    a = Math.min(a, x);
    b = Math.min(b, y);
    c = Math.max(c, x);
    d = Math.max(d, y);
  }
  return [a, b, c, d];
}

/** A geometry moved by (dx, dy), to a thousandth of a pixel. */
export function moved(g: Geometry, dx: number, dy: number): Geometry {
  const m = ([x, y]: readonly [number, number]): Pixel => [
    Math.round((x + dx) * 1000) / 1000,
    Math.round((y + dy) * 1000) / 1000,
  ];
  if ('point' in g) return { point: m(g.point) };
  if ('line' in g) return { line: g.line.map(m) };
  return { polygons: g.polygons.map((p) => p.map(m)) };
}

/** A feature drawn in the page, not yet saved. */
export function drawn(n: number, type: MapFeature['type'], geometry: Geometry): MapFeature {
  return {
    uid: `new-${n}`,
    version: 0,
    type,
    name: '',
    geometry,
    style: {},
    group: '',
    entity: null,
    meaning: null,
    period: { start: null, end: null, certainty: 'throughout' },
    spans: [],
    truth: 'true',
    bounds: boundsOf(geometry),
  };
}

/** The features as the editor shows them: the server's, with the page's drafts applied. */
export function withDrafts(
  features: readonly MapFeature[],
  drafts: ReadonlyMap<string, Draft>,
): MapFeature[] {
  if (!drafts.size) return features as MapFeature[];
  const out: MapFeature[] = [];
  for (const f of features) {
    const d = drafts.get(f.uid);
    if (!d) out.push(f);
    else if (d.kind !== 'delete') out.push(d.f);
  }
  const held = new Set(features.map((f) => f.uid));
  // DASH-1: a feature first saved while the owner changed it, until the map is read again with it.
  for (const d of drafts.values())
    if (d.kind === 'add' || (d.kind === 'change' && !held.has(d.f.uid))) out.push(d.f);
  return out;
}

/**
 * DASH-1: the drafts left after a save. `sent` is the drafts as Save sent them; `now` as they are when the reply
 * comes; `added` the uids the reply gave the new features, in the order sent. A draft sent and unchanged since is
 * dropped; one changed since is kept, over the version just saved; a new feature changed (or removed) since becomes a
 * change (or deletion) of the feature it became, never a second new one. A draft begun during the save is kept.
 */
export function afterSave(
  now: ReadonlyMap<string, Draft>,
  sent: ReadonlyMap<string, Draft>,
  added: readonly string[],
): Map<string, Draft> {
  const given = new Map<string, string>();
  let i = 0;
  for (const [k, d] of sent) if (d.kind === 'add') given.set(k, added[i++] ?? '');
  // As saved; version -1 so the map's next read always carries the draft onto the stored feature (`rebased`).
  const savedAs = (d: Draft, uid: string): MapFeature => ({ ...d.f, uid, version: -1 });
  const out = new Map<string, Draft>();
  for (const [k, d] of now) {
    const s = sent.get(k);
    if (s === d) continue;
    const uid = s?.kind === 'add' ? given.get(k) : undefined;
    if (!s || !uid) {
      out.set(k, d);
      continue;
    }
    const was = savedAs(s, uid);
    out.set(
      uid,
      d.kind === 'delete'
        ? { kind: 'delete', f: was, was }
        : { kind: 'change', f: { ...d.f, uid, bounds: boundsOf(d.f.geometry) }, was },
    );
  }
  for (const [k, s] of sent) {
    const uid = given.get(k);
    if (s.kind !== 'add' || now.has(k) || !uid) continue;
    const was = savedAs(s, uid);
    out.set(uid, { kind: 'delete', f: was, was });
  }
  return out;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
/** A date as written (kept as typed in the form; trimmed when sent). */
const written = (d: string | null) => d?.trim() || null;

const FIELDS = ['geometry', 'name', 'style', 'group', 'entity', 'meaning', 'hidden'] as const;
/** DASH-8 (#330): a feature's dates are three fields, each kept or carried over on its own. */
const PERIOD = ['start', 'end', 'certainty'] as const;

/**
 * The drafts carried onto the server's features as they are now (after a reload): each change keeps only the fields
 * the owner changed, over whatever else changed meanwhile (an agent's link, date or name); a feature gone is dropped.
 */
export function rebased(
  features: readonly MapFeature[],
  drafts: ReadonlyMap<string, Draft>,
): Map<string, Draft> {
  const now = new Map(features.map((f) => [f.uid, f]));
  const out = new Map<string, Draft>();
  for (const [k, d] of drafts) {
    if (d.kind === 'add' || !d.was) {
      out.set(k, d);
      continue;
    }
    const n = now.get(k);
    if (!n) continue;
    if (n.version === d.was.version) {
      out.set(k, d);
      continue;
    }
    if (d.kind === 'delete') {
      out.set(k, { kind: 'delete', f: n, was: n });
      continue;
    }
    const f: Record<string, unknown> = { ...n };
    for (const key of FIELDS) if (!same(d.f[key], d.was[key])) f[key] = d.f[key];
    // DASH-8 (#330): the owner's new end never takes back an agent's new start (or certainty), nor the other way.
    const period: Record<string, unknown> = { ...n.period };
    for (const key of PERIOD) if (d.f.period[key] !== d.was.period[key]) period[key] = d.f.period[key];
    f.period = period;
    const g = f as unknown as MapFeature;
    out.set(k, { kind: 'change', f: { ...g, bounds: boundsOf(g.geometry) }, was: n });
  }
  return out;
}

/** The drafts as the changes Save sends (`POST edit/map/save`): only what differs from the server's. */
export function changesOf(drafts: ReadonlyMap<string, Draft>): unknown[] {
  const out: unknown[] = [];
  for (const d of drafts.values()) {
    const f = d.f;
    if (d.kind === 'delete') {
      out.push({ op: 'delete', feature: f.uid, version: (d.was ?? f).version });
      continue;
    }
    if (d.kind === 'add') {
      out.push({
        op: 'add',
        type: f.type,
        geometry: f.geometry,
        ...(f.name ? { name: f.name } : {}),
        ...(Object.keys(f.style).length ? { style: f.style } : {}),
        ...(f.group ? { group: f.group } : {}),
        ...(f.entity ? { entity: f.entity.uid } : {}),
        ...(f.meaning ? { meaning: f.meaning } : {}),
        ...(written(f.period.start) ? { start: written(f.period.start) } : {}),
        ...(written(f.period.end) ? { end: written(f.period.end) } : {}),
        ...(f.period.certainty !== 'throughout' ? { certainty: f.period.certainty } : {}),
        ...(f.hidden ? { hidden: true } : {}),
      });
      continue;
    }
    const o = d.was;
    if (!o) continue;
    const c: Record<string, unknown> = { op: 'change', feature: f.uid, version: o.version };
    if (!same(f.geometry, o.geometry)) c.geometry = f.geometry;
    if (f.name !== o.name) c.name = f.name;
    if (!same(f.style, o.style)) c.style = f.style;
    if (f.group !== o.group) c.group = f.group;
    if ((f.entity?.uid ?? null) !== (o.entity?.uid ?? null)) c.entity = f.entity?.uid ?? null;
    if (f.meaning !== o.meaning) c.meaning = f.meaning;
    if (written(f.period.start) !== o.period.start) c.start = written(f.period.start);
    if (written(f.period.end) !== o.period.end) c.end = written(f.period.end);
    if (f.period.certainty !== o.period.certainty) c.certainty = f.period.certainty;
    if (!!f.hidden !== !!o.hidden) c.hidden = !!f.hidden;
    if (Object.keys(c).length > 3) out.push(c);
  }
  return out;
}

// ------------------------------------------------------------------------------------------------ the tools

export function EditBar({
  tool,
  setTool,
  sketch,
  onFinish,
  onCancelSketch,
  count,
  busy,
  onSave,
  onDiscard,
  onMoment,
  onPainted,
  onDone,
}: {
  tool: Tool;
  setTool: (t: Tool) => void;
  sketch: readonly Pixel[];
  onFinish: () => void;
  onCancelSketch: () => void;
  count: number;
  busy: boolean;
  onSave: () => void;
  onDiscard: () => void;
  onMoment: () => void;
  onPainted: () => void;
  onDone: () => void;
}) {
  const need = tool === 'region' ? 3 : 2;
  return (
    <div className="map-toolbar map-edit-bar" role="toolbar" aria-label="Drawing">
      <span className="map-tools" role="radiogroup" aria-label="Tool">
        {TOOLS.map(([t, label, hint]) => (
          <button
            key={t}
            type="button"
            className="small"
            role="radio"
            aria-checked={tool === t}
            title={hint}
            onClick={() => setTool(t)}
          >
            {label}
          </button>
        ))}
      </span>
      {(tool === 'path' || tool === 'region') && (
        <span className="small-text">
          {sketch.length} point{sketch.length === 1 ? '' : 's'}{' '}
          <button type="button" className="small" disabled={sketch.length < need} onClick={onFinish}>
            Finish the {tool}
          </button>{' '}
          {sketch.length > 0 && (
            <button type="button" className="small link-button" onClick={onCancelSketch}>
              Start again
            </button>
          )}
        </span>
      )}
      <span className="map-edit-end">
        <button type="button" className="small" onClick={onMoment}>
          New moment…
        </button>
        <button type="button" className="small" onClick={onPainted}>
          Add a painted image…
        </button>
        <button type="button" className="small primary" disabled={!count || busy} onClick={onSave}>
          {busy ? 'Saving…' : `Save${count ? ` (${count})` : ''}`}
        </button>
        <button type="button" className="small" disabled={!count || busy} onClick={onDiscard}>
          Discard
        </button>
        <button type="button" className="small" onClick={onDone}>
          Done
        </button>
      </span>
    </div>
  );
}

const COLOUR = /^#[0-9a-f]{6}$/i;

/** The chosen feature's own form, in the side panel: each change goes into the page's drafts. */
export function EditPanel({
  f,
  onChange,
  onDelete,
  onClose,
}: {
  f: MapFeature;
  onChange: (f: MapFeature) => void;
  onDelete: () => void;
  onClose: () => void;
}) {
  const colourKey = f.type === 'pin' ? 'iconColor' : 'color';
  const colour = typeof f.style[colourKey] === 'string' ? f.style[colourKey] : '#8c2f2a';
  const set = (patch: Partial<MapFeature>) => onChange({ ...f, ...patch });
  return (
    <div className="map-edit-panel" role="group" aria-labelledby="map-edit-h">
      <h2 id="map-edit-h" tabIndex={-1}>
        {f.uid.startsWith('new-') ? `A new ${f.type}` : `The ${f.type}`}{' '}
        <button type="button" className="link-button small-text" onClick={onClose}>
          Close
        </button>
      </h2>
      <label>
        Name <input value={f.name} onChange={(e) => set({ name: e.target.value })} />
      </label>
      <EntityPicker
        label="Linked to"
        value={f.entity ? { uid: f.entity.uid, name: f.entity.name } : null}
        onChange={(c) =>
          set({ entity: c ? { uid: c.uid, name: c.name, href: '', type: c.type ?? '' } : null })
        }
      />
      {f.type === 'region' && (
        <label>
          Meaning{' '}
          <select
            value={f.meaning ?? ''}
            onChange={(e) => set({ meaning: (e.target.value || null) as MapFeature['meaning'] })}
          >
            <option value="">None</option>
            <option value="geography">Geography (containment)</option>
            <option value="control">Control</option>
            <option value="sovereignty">Sovereignty</option>
            <option value="claim">Claim</option>
          </select>
        </label>
      )}
      <fieldset className="map-edit-period">
        <legend>Period</legend>
        <label>
          From{' '}
          <input
            value={f.period.start ?? ''}
            placeholder="Undated"
            onChange={(e) => set({ period: { ...f.period, start: e.target.value || null } })}
          />
        </label>{' '}
        <label>
          Until{' '}
          <input
            value={f.period.end ?? ''}
            placeholder="Open"
            onChange={(e) => set({ period: { ...f.period, end: e.target.value || null } })}
          />
        </label>{' '}
        <label>
          <input
            type="checkbox"
            checked={f.period.certainty === 'at_start'}
            onChange={(e) =>
              set({ period: { ...f.period, certainty: e.target.checked ? 'at_start' : 'throughout' } })
            }
          />{' '}
          Certain only at its start (possibly after)
        </label>
      </fieldset>
      <label>
        Group <input value={f.group} onChange={(e) => set({ group: e.target.value })} />
      </label>{' '}
      <label>
        Colour{' '}
        <input
          type="color"
          value={COLOUR.test(colour) ? colour : '#8c2f2a'}
          onChange={(e) => set({ style: { ...f.style, [colourKey]: e.target.value } })}
        />
      </label>{' '}
      <label>
        <input
          type="checkbox"
          checked={!!f.hidden}
          onChange={(e) => set({ hidden: e.target.checked || undefined })}
        />{' '}
        Hidden from readers
      </label>
      <p>
        <button type="button" className="small danger" onClick={onDelete}>
          Delete this {f.type}
        </button>
      </p>
      <p className="muted small-text">Changes are kept here until you save them.</p>
    </div>
  );
}

// ------------------------------------------------------------------------------------------------ the map's own

/** New moment: a political layer copied to a new date. */
export function MomentForm({
  data,
  onDone,
  onCancel,
}: {
  data: MapData;
  onDone: () => void;
  onCancel: () => void;
}) {
  const api = useProjectApi();
  const [from, setFrom] = useState(data.ticks[data.ticks.length - 1]?.text ?? '');
  const [at, setAt] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setProblem(null);
    try {
      await api.post('/wiki/edit/map/moment', { map: data.uid, from, at: at.trim() });
      onDone();
    } catch (x) {
      setProblem(said(x));
    } finally {
      setBusy(false);
    }
  };
  if (!data.ticks.length)
    return (
      <p className="note">
        This map has no political layer to copy yet: draw one (regions meaning control, sovereignty or claim,
        with a period) first.{' '}
        <button type="button" className="link-button" onClick={onCancel}>
          Close
        </button>
      </p>
    );
  return (
    <form className="map-edit-form" aria-label="New moment" onSubmit={(e) => void submit(e)}>
      <h3>New moment</h3>
      <p className="muted small-text">
        The political layer of one moment is copied to a new date, certain then and possibly until the next
        moment; the layer before it now runs to the new one. Then redraw what changed.
      </p>
      <label>
        Copy{' '}
        <select value={from} onChange={(e) => setFrom(e.target.value)}>
          {data.ticks.map((t) => (
            <option key={t.lo} value={t.text}>
              {t.text}
            </option>
          ))}
        </select>
      </label>{' '}
      <label>
        to{' '}
        <input
          value={at}
          onChange={(e) => setAt(e.target.value)}
          placeholder="A date, e.g. 4A 350"
          required
        />
      </label>{' '}
      <button type="submit" disabled={busy || !at.trim()}>
        Copy
      </button>{' '}
      <button type="button" className="link-button" onClick={onCancel}>
        Cancel
      </button>
      {problem && (
        <p className="note note-bad" role="alert">
          {problem}
        </p>
      )}
    </form>
  );
}

/** A painted political image of the same area, with its period. */
export function PaintedForm({
  data,
  onDone,
  onCancel,
}: {
  data: MapData;
  onDone: () => void;
  onCancel: () => void;
}) {
  const api = useProjectApi();
  const [image, setImage] = useState<{ uid: string; name: string } | null>(null);
  const [name, setName] = useState('');
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!image) return;
    setBusy(true);
    setProblem(null);
    try {
      await api.post('/wiki/edit/map/painted', {
        map: data.uid,
        version: data.version,
        image: image.uid,
        name: name.trim(),
        start: start.trim(),
        ...(end.trim() ? { end: end.trim() } : {}),
      });
      onDone();
    } catch (x) {
      setProblem(said(x));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="map-edit-form" aria-label="Add a painted image" onSubmit={(e) => void submit(e)}>
      <h3>Add a painted political image</h3>
      <p className="muted small-text">
        Another image of the same area, shown instead of the base image during its period: certain at its
        start, possibly until its end (by default the map’s next moment).
      </p>
      <EntityPicker
        label="The image (from the Gallery)"
        types={['image']}
        value={image}
        onChange={setImage}
      />
      <label>
        Title <input value={name} onChange={(e) => setName(e.target.value)} placeholder={image?.name ?? ''} />
      </label>{' '}
      <label>
        From <input value={start} onChange={(e) => setStart(e.target.value)} required placeholder="4A 350" />
      </label>{' '}
      <label>
        Until <input value={end} onChange={(e) => setEnd(e.target.value)} placeholder="The next moment" />
      </label>{' '}
      <button type="submit" disabled={busy || !image || !start.trim()}>
        Add
      </button>{' '}
      <button type="button" className="link-button" onClick={onCancel}>
        Cancel
      </button>
      {problem && (
        <p className="note note-bad" role="alert">
          {problem}
        </p>
      )}
    </form>
  );
}

interface Tiling {
  images: {
    role: 'base' | 'painted';
    name: string;
    state: 'none' | 'waiting' | 'running' | 'done' | 'failed';
    tiles?: number;
    ms?: number;
    error?: string;
    ahead?: number;
    soFar?: number;
    since?: number | null;
  }[];
}

/** How far the cutting of the map's images has gone, asked again every two seconds until all are done. */
export function TilingProgress({ uid, onDone }: { uid: string; onDone: () => void }) {
  const api = useProjectApi();
  const [t, setT] = useState<Tiling | null>(null);
  const done = useRef(onDone);
  done.current = onDone;
  useEffect(() => {
    let live = true;
    let timer = 0;
    let waited = false;
    const ask = () => {
      api
        .get<Tiling>(`/wiki/read/map-tiles?ref=${encodeURIComponent(uid)}`)
        .then((r) => {
          if (!live) return;
          setT(r);
          if (r.images.some((i) => i.state === 'waiting' || i.state === 'running')) {
            waited = true;
            timer = window.setTimeout(ask, 2000);
          } else if (waited) done.current();
        })
        .catch(() => undefined);
    };
    ask();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [api, uid]);
  if (!t || t.images.every((i) => i.state === 'done')) return null;
  return (
    <ul className="map-tiling plain-list small-text" aria-live="polite" aria-label="Tiles being made">
      {t.images.map((i) => (
        <li key={`${i.role}:${i.name}`}>
          {i.role === 'base' ? 'The base image' : `“${i.name}”`}:{' '}
          {i.state === 'done'
            ? `ready (${(i.tiles ?? 0).toLocaleString('en-GB')} tiles${i.ms ? ` in ${Math.round(i.ms / 1000)} s` : ''})`
            : i.state === 'running'
              ? `being cut into tiles: ${(i.soFar ?? 0).toLocaleString('en-GB')} so far${i.since ? ` (${Math.round((Date.now() - i.since) / 1000)} s)` : ''}`
              : i.state === 'waiting'
                ? `waiting to be cut${i.ahead ? ` (${i.ahead} ahead of it)` : ''}`
                : i.state === 'failed'
                  ? `could not be cut (${i.error ?? 'see the log'})`
                  : 'queued'}
        </li>
      ))}
    </ul>
  );
}

// ------------------------------------------------------------------------------------------------ a new map

interface Batch {
  state: string;
  report: {
    created: { image: string; name: string }[];
    held: { image: string; name: string }[];
    skipped: { file: string; reason: string }[];
    error?: string;
  } | null;
}

/**
 * One file through the Gallery's import (streamed, never read into the page), then its image's uid: a new map's image,
 * or (R2.1) a map's new art.
 */
export function useArtUpload(setStatus: (s: string | null) => void) {
  const api = useProjectApi();
  const { withProject } = useProject();
  return async (f: File): Promise<string> => {
    setStatus(`Sending ${f.name}…`);
    const res = await dashboardWrite(
      `${apiConfig.base}/api/admin${withProject(`/wiki/gallery/import/file?${new URLSearchParams({ name: f.name }).toString()}`)}`,
      {
        method: 'POST',
        headers: {
          accept: 'application/json',
          'content-type': 'application/x-wiki-art',
          'x-csrf-token': apiConfig.csrfToken,
        },
        credentials: 'same-origin',
        cache: 'no-store',
        body: f,
      },
    );
    const json = (await res.json().catch(() => undefined)) as
      { upload: string; error?: { message?: string } } | undefined;
    if (!res.ok || !json) throw new Error(json?.error?.message ?? `The upload failed (${res.status}).`);
    setStatus('Bringing it into the Gallery…');
    const { batch } = await api.post<{ batch: string }>('/wiki/gallery/import/start', {
      upload: json.upload,
      choices: {},
    });
    for (;;) {
      await new Promise((r) => setTimeout(r, 1000));
      const b = await api.get<Batch>(`/wiki/gallery/import/batch?uid=${batch}`);
      if (b.state === 'running' || !b.report) continue;
      const got = b.report.created[0] ?? b.report.held[0];
      if (got) return got.image;
      throw new Error(b.report.error ?? b.report.skipped[0]?.reason ?? 'The image could not be brought in.');
    }
  };
}

type NamedPlace = { uid: string; name: string };

export function MapPlaces({
  places,
  onChange,
}: {
  places: NamedPlace[];
  onChange: (next: NamedPlace[]) => void;
}) {
  const move = (index: number, delta: number) => {
    const next = [...places];
    next.splice(index + delta, 0, ...next.splice(index, 1));
    onChange(next);
  };
  return (
    <fieldset>
      <legend>Places shown</legend>
      <p className="muted small-text">Each place lists this map. The first is its main place.</p>
      {places.map((p, i) => (
        <p className="row" key={p.uid}>
          <strong>{p.name}</strong>
          {i === 0 && <span className="muted small-text">Main</span>}
          <button type="button" disabled={!i} aria-label={`Move ${p.name} up`} onClick={() => move(i, -1)}>
            Up
          </button>
          <button
            type="button"
            disabled={i === places.length - 1}
            aria-label={`Move ${p.name} down`}
            onClick={() => move(i, 1)}
          >
            Down
          </button>
          <button
            type="button"
            className="link-button"
            aria-label={`Remove ${p.name}`}
            onClick={() => onChange(places.filter((item) => item.uid !== p.uid))}
          >
            Remove
          </button>
        </p>
      ))}
      <p>Add a place</p>
      <EntityPicker
        label="Add a place"
        value={null}
        onChange={(p) => {
          if (p && !places.some((item) => item.uid === p.uid)) onChange([...places, p]);
        }}
      />
    </fieldset>
  );
}

/** A new map (on the Maps page): of an image the Gallery holds, or one uploaded to it here; then its places. */
export function NewMapForm({
  onCancel,
  map,
  portrait,
}: {
  onCancel: () => void;
  map?: string;
  portrait?: { uid: string; name: string } | null;
}) {
  const api = useProjectApi();
  const go = useGo();
  const [name, setName] = useState('');
  const [image, setImage] = useState<{ uid: string; name: string } | null>(portrait ?? null);
  const [places, setPlaces] = useState<NamedPlace[]>([]);
  const [file, setFile] = useState<File | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const upload = useArtUpload(setStatus);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setProblem(null);
    try {
      const img = file ? await upload(file) : image?.uid;
      if (!img) throw new Error('Choose an image from the Gallery, or upload one.');
      setStatus('Making the map…');
      const r = await api.post<{ map: string }>('/wiki/edit/map/new', {
        ...(map ? { map } : { name: name.trim() }),
        image: img,
        places: places.map((p) => p.uid),
      });
      go(`/w/map/${r.map}`, { edit: '1' });
    } catch (x) {
      setProblem(x instanceof ApiError ? x.message : said(x));
    } finally {
      setBusy(false);
      setStatus(null);
    }
  };
  return (
    <form
      className="map-edit-form"
      aria-label={map ? 'Start this map' : 'A new map'}
      onSubmit={(e) => void submit(e)}
    >
      <h2>{map ? 'Start this map' : 'A new map'}</h2>
      {!map && (
        <label>
          Name <input value={name} onChange={(e) => setName(e.target.value)} required autoFocus />
        </label>
      )}
      <EntityPicker
        label="The image (from the Gallery)"
        types={['image']}
        value={image}
        onChange={(c) => {
          setImage(c);
          if (c) setFile(null);
        }}
      />
      <div>
        <label>
          Or upload one{' '}
          <input
            type="file"
            accept="image/*"
            onChange={(e) => {
              setFile(e.target.files?.[0] ?? null);
              if (e.target.files?.[0]) setImage(null);
            }}
          />
        </label>
      </div>
      <MapPlaces places={places} onChange={setPlaces} />
      <p className="muted small-text">
        Its tiles are cut in the background; the map page shows how far it has got. Set its scale there once
        it is made. A very large image may need the image limits raised on the Settings page
        (IMAGE_MAX_PIXELS, UPLOAD_MAX_BYTES).
      </p>
      <button type="submit" disabled={busy || (!map && !name.trim()) || (!image && !file)}>
        {map ? 'Start this map' : 'Make the map'}
      </button>{' '}
      <button type="button" className="link-button" onClick={onCancel}>
        Cancel
      </button>
      {status && (
        <p className="muted small-text" role="status">
          {status}
        </p>
      )}
      {problem && (
        <p className="note note-bad" role="alert">
          {problem}
        </p>
      )}
    </form>
  );
}

/** Whether an error is a version conflict (the feature or map changed since the page read it). */
export const isConflict = (e: unknown) => e instanceof ApiError && e.status === 409;
