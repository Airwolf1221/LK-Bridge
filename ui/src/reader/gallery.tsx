/**
 * W5a.2 (ADR 0134): the gallery in the reader, its own chunk (loaded when a Gallery or Image tab, or the Gallery page,
 * is opened).
 *
 * - `GalleryTab`: an entity's images, approved references first, then alternatives, then mood, grouped by outfit and
 *   period; a person's include its lives' (labelled by life); unreviewed ones collapsed with a count; retired ones only
 *   when asked; as of the reader's date.
 * - `ImageTab`: an image's own page: the image, large, with its notes drawn (rectangles and polygons, added, moved,
 *   edited and deleted in place), its facts (authority, what it depicts, outfit, period) changed in place, its links and
 *   sequences in order, the documents it is embedded in, its batches, and "Make main portrait" with optional dates.
 * - `Lightbox`: full size with the notes overlaid; the arrow keys move through the group, Escape closes.
 * - `GalleryPage` (`/w/gallery`): every image, filtered (authority, depicts, outfit, period, batch, unidentified),
 *   opening on the Unreviewed queue; select by click, shift-click and select all; a bulk change is one owner revision;
 *   keys 1 to 5 set the selection's authority; Import takes files or a ZIP.
 * - FB-140 (ADR 0162): `DeleteImagesDialog`, "Delete for good" on an image's page and for a selection: the uses of
 *   each image, how many are approved reference art, "Put in the bin (seven days)" or "Delete now" (confirmed twice);
 *   and `BinView`, the Gallery's Bin (`?view=bin`): what waits, what was deleted, and the leftovers.
 *
 * Every change is one owner revision (revertible on Review); every view reloads on the live `wiki` event.
 */
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type MouseEvent,
  type PointerEvent,
} from 'react';
import { ApiError, apiConfig, dashboardWrite } from '../api';
import { Empty, ErrorNote, Loading, RefreshError, useToast } from '../components';
import type { Resource } from '../hooks';
import { includes, touches, underOwnerDialog, useLiveApi } from './live';
import { useListPlace } from './list-place';
import { useProject, useProjectApi } from '../project';
import { useRoute } from '../router';
import { useUnsaved } from '../unsaved';
import { useReaderInfo, useReaderParams, useTabTitle, WLink } from './common';
import { EntityPicker } from './facts';
import { Dialog, useHeldFocus } from './owner';

// ------------------------------------------------------------------------------------------- shapes

export type Authority = 'approved_reference' | 'alternative' | 'mood' | 'unreviewed' | 'retired';
export const AUTHORITIES: { key: Authority; label: string; short: string }[] = [
  { key: 'approved_reference', label: 'Approved reference', short: 'Approved' },
  { key: 'alternative', label: 'Alternative', short: 'Alternative' },
  { key: 'mood', label: 'Mood', short: 'Mood' },
  { key: 'unreviewed', label: 'Unreviewed', short: 'Unreviewed' },
  { key: 'retired', label: 'Retired', short: 'Retired' },
];
const authorityLabel = (a: string) => AUTHORITIES.find((x) => x.key === a)?.label ?? a;

export interface Tile {
  uid: string;
  name: string;
  href: string;
  src: string;
  thumb: string;
  large: string;
  width: number;
  height: number;
  authority: Authority;
  life: { uid: string; name: string } | null;
  outfits: { uid: string; name: string }[];
  periods: { text: string; dated: boolean }[];
  applies: boolean;
  /** FB-148: its credits (“Unknown” is the owner's “Artist unknown”). Absent from a tile made on the page. */
  artists?: string[];
  source?: string | null;
  creditNote?: string | null;
}

/** FB-148: the value “Artist unknown” records. */
const ARTIST_UNKNOWN = 'Unknown';
const isUnknown = (a: string) => a.trim().toLowerCase() === ARTIST_UNKNOWN.toLowerCase();

/** FB-148: the muted line under an image: “Art by Tam (pixiv12345678)”, “Artist unknown”, or nothing. */
export function artLine(artists: readonly string[] | undefined): string | null {
  if (!artists?.length) return null;
  const known = artists.filter((a) => !isUnknown(a));
  if (!known.length) return 'Artist unknown';
  const list =
    known.length === 1 ? known[0]! : `${known.slice(0, -1).join(', ')} and ${known[known.length - 1]!}`;
  return `Art by ${list}`;
}

/** FB-148: the credit line, small and muted, when an artist is recorded. */
function ArtCredit({ artists }: { artists: readonly string[] | undefined }) {
  const line = artLine(artists);
  return line ? (
    <span className="art-credit" data-testid="art-credit">
      {line}
    </span>
  ) : null;
}

export type Region =
  | { kind: 'rect'; x: number; y: number; w: number; h: number }
  | { kind: 'polygon'; points: [number, number][] };

interface Note {
  uid: string;
  region: Region;
  text: string;
  canon: boolean | null;
  rulings: number;
  /** DASH-8 (#330): the note's version, sent back with a change so one made meanwhile is not undone. */
  version: string;
}

interface ImageData extends Tile {
  writable: boolean;
  depicts: { fact: string; uid: string; name: string; type: string; href: string; mainPortrait: string[] }[];
  notes: Note[];
  links: { rel: string; direction: 'outgoing' | 'incoming'; position: number | null; image: Tile }[];
  sequences: { head: Tile | null; images: Tile[] }[];
  documents: { uid: string; name: string; entity: { uid: string; name: string } | null; href: string }[];
  batches: { uid: string; name: string; file: string | null; held: boolean }[];
}

interface EntityGallery {
  writable: boolean;
  entity: { uid: string; name: string; type: string };
  sections: {
    authority: Authority;
    label: string;
    count: number;
    groups: {
      key: string;
      label: string;
      images: Tile[];
      /** UI-4: split by a dated period or a short form; a null label comes first, with no smaller heading. */
      parts: { key: string; label: string | null; images: Tile[] }[];
    }[];
  }[];
  unreviewed: { count: number; images: Tile[] };
  retired: { count: number; images: Tile[] | null };
  otherPeriods: number;
  total: number;
}

interface Batch {
  uid: string;
  name: string;
  source: string;
  state: string;
  count: number;
  createdAt: number;
}

interface ListData {
  writable: boolean;
  total: number;
  unreviewed: number;
  images: (Tile & { id: number })[];
  next: number | null;
  batches: Batch[];
  /** FB-148: the artists recorded on the wiki's images, for the filter. */
  artists?: { name: string; count: number }[];
}

interface Revised {
  revision: string | null;
}

const said = (e: unknown) => (e instanceof Error ? e.message : String(e));

// ------------------------------------------------------------------------------------------- the API

/** A gallery read with the reader's date, reloaded on the live `wiki` event. */
function useGalleryRead<T extends ImageData | EntityGallery | ListData>(path: string | null): Resource<T> {
  const p = useReaderParams();
  const q = new URLSearchParams();
  if (p.asOf) q.set('asOf', p.asOf);
  const s = q.toString();
  const id = new URLSearchParams(path?.split('?')[1]).get('ref');
  return useLiveApi<T>(
    path === null ? null : `/wiki/gallery/${path}${s ? `${path.includes('?') ? '&' : '?'}${s}` : ''}`,
    (scope, d, c) => {
      if (!c.scope) return c.change === 'images';
      if (!id) {
        if (scope.images || scope.batches || scope.depictions) return true;
        return (
          !!d &&
          'images' in d &&
          d.images.some((t) =>
            [t.life, ...t.outfits].some(
              (e) => e && (includes(scope.names, e.uid) || includes(scope.renamed, e.uid)),
            ),
          )
        );
      }
      if (path?.startsWith('entity?')) {
        if (includes(scope.depicted, id) || includes(scope.names, id) || includes(scope.renamed, id))
          return true;
        if (!d || !('sections' in d)) return false;
        const tiles = [
          ...d.sections.flatMap((x) => x.groups.flatMap((g) => g.images)),
          ...d.unreviewed.images,
          ...(d.retired.images ?? []),
        ];
        return tiles.some(
          (t) =>
            includes(scope.images, t.uid) ||
            [t.life, ...t.outfits].some(
              (e) => e && (includes(scope.names, e.uid) || includes(scope.renamed, e.uid)),
            ),
        );
      }
      if (includes(scope.images, id) || includes(scope.pages, id) || includes(scope.mentions, id))
        return true;
      if (!d || !('depicts' in d)) return false;
      return (
        touches(new Set(d.depicts.map((e) => e.uid)), scope.names, scope.renamed, scope.pages) ||
        d.links.some((l) => includes(scope.images, l.image.uid)) ||
        d.documents.some((doc) => includes(scope.tabs, doc.uid))
      );
    },
    () =>
      !!path?.startsWith('image?') &&
      (underOwnerDialog() ||
        !!document.querySelector('.image-editor .note-form,.image-drawing,.image-dragging')),
  );
}

/** The gallery's changes, on the wiki. */
function useGalleryApi() {
  const api = useProjectApi();
  const { withProject } = useProject();
  return useMemo(() => {
    const path = (p: string) => `/wiki/gallery/${p}`;
    return {
      get: <T,>(p: string) => api.get<T>(path(p)),
      post: <T,>(p: string, body: unknown) => api.post<T>(path(p), body),
      /** One file of an art import, streamed as the body (never read into the page first). */
      send: async (p: string, file: Blob): Promise<{ upload: string; files: number; bytes: number }> => {
        const res = await dashboardWrite(`${apiConfig.base}/api/admin${withProject(path(p))}`, {
          method: 'POST',
          headers: {
            accept: 'application/json',
            'content-type': 'application/x-wiki-art',
            'x-csrf-token': apiConfig.csrfToken,
          },
          credentials: 'same-origin',
          cache: 'no-store',
          body: file,
        });
        const json = (await res.json().catch(() => undefined)) as
          { upload: string; files: number; bytes: number; error?: { message?: string } } | undefined;
        if (!res.ok) throw new Error(json?.error?.message ?? `The upload failed (${res.status}).`);
        return json!;
      },
    };
  }, [api, withProject]);
}

/** A change's outcome, said once. */
function useOutcome() {
  const [msg, setMsg] = useState<{ text: string; bad?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const run = useCallback(async (f: () => Promise<Revised | null>, done: string) => {
    setBusy(true);
    setMsg(null);
    try {
      const r = await f();
      setMsg({ text: r && r.revision === null ? 'Nothing to change.' : `${done} One revision, on Review.` });
      return true;
    } catch (e) {
      setMsg({ text: said(e), bad: true });
      return false;
    } finally {
      setBusy(false);
    }
  }, []);
  const view = msg ? (
    <p className={`small-text ${msg.bad ? 'note note-bad' : 'muted'}`} role={msg.bad ? 'alert' : 'status'}>
      {msg.text}
    </p>
  ) : null;
  return { run, busy, view };
}

// ------------------------------------------------------------------------------------------- shared parts

function TileImage({ t, size = 'thumb' }: { t: Tile; size?: 'thumb' | 'large' }) {
  const ratio = t.width && t.height ? `${t.width} / ${t.height}` : undefined;
  return (
    <img
      src={size === 'thumb' ? t.thumb : t.large}
      alt={t.name}
      loading="lazy"
      decoding="async"
      width={t.width || undefined}
      height={t.height || undefined}
      style={ratio ? { aspectRatio: ratio } : undefined}
    />
  );
}

/**
 * R2.1 (ADR 0152, part 1): a picture shown at its full, uploaded size: the large version first (already cached, quick),
 * replaced by the original once it has loaded, so the browser's own image menu (open in a new tab, save, copy) always
 * gives the image as uploaded.
 */
export function FullImage({ src, large, alt }: { src: string; large: string; alt: string }) {
  const [shown, setShown] = useState(large || src);
  useEffect(() => {
    setShown(large || src);
    if (!large || large === src || typeof Image === 'undefined') {
      setShown(src);
      return;
    }
    let live = true;
    const full = new Image();
    full.onload = () => live && setShown(src);
    full.src = src;
    return () => {
      live = false;
      full.onload = null;
    };
  }, [src, large]);
  return <img src={shown} alt={alt} data-full={src} decoding="async" />;
}

/** A plain left click (no modifier keys): the reader handles it; anything else is the browser's (a new tab, say). */
export const plainClick = (e: MouseEvent<HTMLElement>): boolean =>
  e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey;

/**
 * R2.1 (ADR 0152, part 1): a tile is a link to the full-size file: a click opens the viewer, while a middle-click, a
 * Ctrl- or ⌘-click or the browser's “Open link in new tab” opens the image as uploaded.
 */
function TileLink({
  t,
  onOpen,
  label,
  className = 'tile-button',
  pressed,
}: {
  t: Tile;
  onOpen: (e: MouseEvent<HTMLElement>) => void;
  label?: string;
  className?: string;
  pressed?: boolean;
}) {
  return (
    <a
      href={t.src}
      className={className}
      aria-label={label ?? `View ${t.name}`}
      {...(pressed !== undefined ? { 'aria-pressed': pressed, role: 'button' } : {})}
      data-testid="tile-link"
      onClick={(e) => {
        // A selectable tile keeps shift-click for selecting a range.
        const range = pressed !== undefined && e.button === 0 && e.shiftKey && !e.metaKey && !e.ctrlKey;
        if (!plainClick(e) && !range) return;
        e.preventDefault();
        onOpen(e);
      }}
      onKeyDown={(e) => {
        // As a toggle button, Space selects too.
        if (pressed !== undefined && e.key === ' ') {
          e.preventDefault();
          onOpen(e as unknown as MouseEvent<HTMLElement>);
        }
      }}
    >
      <TileImage t={t} />
    </a>
  );
}

function TileCaption({ t, life = true }: { t: Tile; life?: boolean }) {
  return (
    <figcaption className="small-text">
      <span className="gallery-name">{t.name}</span>
      {life && t.life && <span className="muted"> · {t.life.name}</span>}
      {!t.applies && <span className="muted"> · another period</span>}
      <ArtCredit artists={t.artists} />
    </figcaption>
  );
}

/** The notes drawn over an image, in fractions of its size. */
function NotesSvg({
  notes,
  selected,
  onSelect,
  onDragStart,
}: {
  notes: { uid: string; region: Region; text: string; canon: boolean | null }[];
  selected?: string | null;
  onSelect?: (uid: string) => void;
  onDragStart?: (uid: string, e: PointerEvent<SVGElement>) => void;
}) {
  return (
    <>
      {notes.map((n) => {
        const cls = `image-note ${n.canon === true ? 'image-note-canon' : n.canon === false ? 'image-note-not' : ''} ${
          selected === n.uid ? 'image-note-on' : ''
        }`;
        const common = {
          className: cls,
          vectorEffect: 'non-scaling-stroke' as const,
          ...(onSelect
            ? {
                onPointerDown: (e: PointerEvent<SVGElement>) => {
                  e.stopPropagation();
                  onSelect(n.uid);
                  onDragStart?.(n.uid, e);
                },
              }
            : {}),
        };
        return n.region.kind === 'rect' ? (
          <rect key={n.uid} x={n.region.x} y={n.region.y} width={n.region.w} height={n.region.h} {...common}>
            <title>{n.text}</title>
          </rect>
        ) : (
          <polygon key={n.uid} points={n.region.points.map((p) => p.join(',')).join(' ')} {...common}>
            <title>{n.text}</title>
          </polygon>
        );
      })}
    </>
  );
}

const clamp = (v: number) => Math.min(1, Math.max(0, v));
const round = (v: number) => Math.round(v * 10000) / 10000;

/** A region moved by (dx, dy), kept within the image. */
export function movedRegion(r: Region, dx: number, dy: number): Region {
  if (r.kind === 'rect') {
    const x = round(Math.min(1 - r.w, Math.max(0, r.x + dx)));
    const y = round(Math.min(1 - r.h, Math.max(0, r.y + dy)));
    return { ...r, x, y };
  }
  const xs = r.points.map((p) => p[0]);
  const ys = r.points.map((p) => p[1]);
  const ddx = Math.min(1 - Math.max(...xs), Math.max(-Math.min(...xs), dx));
  const ddy = Math.min(1 - Math.max(...ys), Math.max(-Math.min(...ys), dy));
  return { kind: 'polygon', points: r.points.map(([x, y]) => [round(x + ddx), round(y + ddy)]) };
}

/** A rectangle from two corners, in fractions (null when too small to mean anything). */
export function rectOf(a: [number, number], b: [number, number]): Region | null {
  const x = round(Math.min(a[0], b[0]));
  const y = round(Math.min(a[1], b[1]));
  const w = round(Math.min(1 - x, Math.abs(a[0] - b[0])));
  const h = round(Math.min(1 - y, Math.abs(a[1] - b[1])));
  return w > 0.005 && h > 0.005 ? { kind: 'rect', x, y, w, h } : null;
}

// ------------------------------------------------------------------------------------------- the lightbox

export function Lightbox({
  images,
  index,
  onIndex,
  onClose,
}: {
  images: Tile[];
  index: number;
  onIndex: (i: number) => void;
  onClose: () => void;
}) {
  const img = images[index];
  const page = useGalleryRead<ImageData>(img ? `image?ref=${img.uid}` : null);
  const box = useRef<HTMLDivElement>(null);
  const back = useRef<Element | null>(null);
  useEffect(() => {
    back.current = document.activeElement;
    box.current?.focus();
    return () => (back.current as HTMLElement | null)?.focus?.();
  }, []);
  useEffect(() => {
    const k = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'ArrowRight') {
        e.preventDefault();
        onIndex((index + 1) % images.length);
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        onIndex((index - 1 + images.length) % images.length);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [index, images.length, onIndex, onClose]);
  if (!img) return null;
  const notes = page.data?.uid === img.uid ? page.data.notes : [];
  // FB-148: the credits as the image's page has them (a portrait's tile is made without them).
  const artists = page.data?.uid === img.uid ? page.data.artists : img.artists;
  return (
    <div
      ref={box}
      className="lightbox"
      role="dialog"
      aria-modal="true"
      aria-label={`${img.name}, ${index + 1} of ${images.length}`}
      tabIndex={-1}
      data-testid="lightbox"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <figure className="lightbox-figure">
        <div className="image-stage">
          <FullImage src={img.src} large={img.large} alt={img.name} />
          <svg className="image-notes" viewBox="0 0 1 1" preserveAspectRatio="none" aria-hidden="true">
            <NotesSvg notes={notes} />
          </svg>
        </div>
        <figcaption>
          <strong>{img.name}</strong> <span className="muted">· {authorityLabel(img.authority)}</span>
          {img.life && <span className="muted"> · {img.life.name}</span>}{' '}
          <span className="muted">
            ({index + 1} of {images.length})
          </span>{' '}
          <WLink href={`${img.href}/image`}>Open its page</WLink>{' '}
          <a href={img.src} target="_blank" rel="noopener" data-testid="lightbox-full-size">
            Full size
          </a>
          <ArtCredit artists={artists} />
          {notes.length > 0 && (
            <ul className="plain-list small-text lightbox-notes">
              {notes.map((n) => (
                <li key={n.uid}>{n.text}</li>
              ))}
            </ul>
          )}
        </figcaption>
      </figure>
      <div className="lightbox-controls">
        <button type="button" onClick={() => onIndex((index - 1 + images.length) % images.length)}>
          ← Previous
        </button>
        <button type="button" onClick={onClose}>
          Close
        </button>
        <button type="button" onClick={() => onIndex((index + 1) % images.length)}>
          Next →
        </button>
      </div>
    </div>
  );
}

/** A grid of tiles; clicking one opens the lightbox over the grid's images. */
function TileGrid({ images, label }: { images: Tile[]; label: string }) {
  const [current, choose] = useState<string | null>(null);
  const setOpen = (index: number | null) => choose(index === null ? null : (images[index]?.uid ?? null));
  return (
    <>
      <ul className="gallery-grid" aria-label={label}>
        {images.map((t, i) => (
          <li key={t.uid} data-live-row={t.uid}>
            <figure className="gallery-tile">
              <TileLink t={t} onOpen={() => setOpen(i)} />
              <TileCaption t={t} />
            </figure>
          </li>
        ))}
      </ul>
      {current && (
        <Lightbox
          images={images}
          index={images.findIndex((t) => t.uid === current)}
          onIndex={setOpen}
          onClose={() => setOpen(null)}
        />
      )}
    </>
  );
}

// ------------------------------------------------------------------------------------------- the Gallery tab

export function GalleryTab({ uid }: { uid: string }) {
  const [retired, setRetired] = useState(false);
  const r = useGalleryRead<EntityGallery>(`entity?ref=${uid}${retired ? '&retired=1' : ''}`);
  if (r.error && r.data === undefined) return <ErrorNote error={r.error} onRetry={r.reload} />;
  if (!r.data) return <Loading />;
  const g = r.data;
  const shown = g.sections.some((s) => s.count > 0);
  return (
    <div className="gallery" data-testid="gallery-tab">
      <RefreshError of={r} />
      {!shown && g.unreviewed.count === 0 && (
        <Empty>
          No approved, alternative or mood image of {g.entity.name}
          {g.otherPeriods ? ' at this date' : ''} yet.
        </Empty>
      )}
      {g.sections
        .filter((s) => s.count > 0)
        .map((s) => (
          <section key={s.authority} className="gallery-section" data-testid={`gallery-${s.authority}`}>
            <h3>
              {s.label} <span className="muted small-text">({s.count})</span>
            </h3>
            {s.groups.map((grp) => (
              <div key={grp.key} className="gallery-group">
                <h4 className="small-text">{grp.label}</h4>
                {grp.parts.map((part) => (
                  <div key={part.key} className="gallery-part">
                    {part.label && <h5 className="small-text muted">{part.label}</h5>}
                    <TileGrid
                      images={part.images}
                      label={[s.label, grp.label, part.label].filter(Boolean).join(': ')}
                    />
                  </div>
                ))}
              </div>
            ))}
          </section>
        ))}
      {g.otherPeriods > 0 && (
        <p className="muted small-text">
          {g.otherPeriods} image{g.otherPeriods === 1 ? '' : 's'} from other periods{' '}
          {g.otherPeriods === 1 ? 'is' : 'are'} not shown at this date.
        </p>
      )}
      {g.unreviewed.count > 0 && (
        <details className="gallery-section" data-testid="gallery-unreviewed">
          <summary>
            Unreviewed <span className="muted small-text">({g.unreviewed.count})</span>
          </summary>
          <p className="muted small-text">
            Unreviewed images establish nothing until you rule on them.{' '}
            <WLink href="/w/gallery" extra={{ depicts: g.entity.uid, authority: 'unreviewed' }}>
              Review them in the Gallery
            </WLink>
          </p>
          <TileGrid images={g.unreviewed.images} label="Unreviewed" />
        </details>
      )}
      {g.retired.count > 0 &&
        (g.retired.images ? (
          <section className="gallery-section" data-testid="gallery-retired">
            <h3>
              Retired <span className="muted small-text">({g.retired.count})</span>{' '}
              <button type="button" className="link-button small-text" onClick={() => setRetired(false)}>
                Hide
              </button>
            </h3>
            <TileGrid images={g.retired.images} label="Retired" />
          </section>
        ) : (
          <p>
            <button type="button" className="link-button small-text" onClick={() => setRetired(true)}>
              Show retired images ({g.retired.count})
            </button>
          </p>
        ))}
    </div>
  );
}

// ------------------------------------------------------------------------------------------- the image's page

type Drawing =
  | { kind: 'rect'; from: [number, number] | null; to: [number, number] | null }
  | { kind: 'polygon'; points: [number, number][] };

function NoteForm({
  initial,
  onSave,
  onCancel,
  onDelete,
  busy,
}: {
  initial: { text: string; canon: boolean | null };
  /**
   * The note's words and canon mark as the owner leaves them, and (DASH-8, #330) which of the two they changed from
   * what the form opened on.
   */
  onSave: (text: string, canon: boolean | null, changed: { text: boolean; canon: boolean }) => void;
  onCancel: () => void;
  onDelete?: () => void;
  busy: boolean;
}) {
  // DASH-8 (#330): what the form opened on, kept while the note is read again behind it.
  const [start] = useState(initial);
  const [text, setText] = useState(initial.text);
  const [canon, setCanon] = useState<string>(
    initial.canon === null ? 'note' : initial.canon ? 'canon' : 'not',
  );
  // DASH-2: leaving with the note changed and not saved asks first.
  useUnsaved(
    text !== initial.text || canon !== (initial.canon === null ? 'note' : initial.canon ? 'canon' : 'not')
      ? 'The note on the image is not saved. Leave anyway?'
      : null,
  );
  return (
    <form
      className="note-form"
      onSubmit={(e) => {
        e.preventDefault();
        const c = canon === 'note' ? null : canon === 'canon';
        if (text.trim())
          onSave(text.trim(), c, { text: text.trim() !== start.text, canon: c !== start.canon });
      }}
    >
      <label>
        Note
        <textarea
          value={text}
          rows={2}
          maxLength={2000}
          autoFocus
          onChange={(e) => setText(e.target.value)}
        />
      </label>
      <label>
        What it says{' '}
        <select value={canon} onChange={(e) => setCanon(e.target.value)}>
          <option value="note">A note only</option>
          <option value="canon">What it shows is canon</option>
          <option value="not">What it shows is not canon</option>
        </select>
      </label>
      <div className="row">
        <button type="submit" className="primary" disabled={busy || !text.trim()}>
          Save
        </button>
        <button type="button" onClick={onCancel}>
          Cancel
        </button>
        {onDelete && (
          <button type="button" className="danger" disabled={busy} onClick={onDelete}>
            Delete the note
          </button>
        )}
      </div>
    </form>
  );
}

/** The image, large, with its notes: drawn, selected, dragged and edited where the wiki is writable. */
function NoteEditor({ page, writable }: { page: ImageData; writable: boolean }) {
  const api = useGalleryApi();
  const out = useOutcome();
  const stage = useRef<SVGSVGElement>(null);
  const [drawing, setDrawing] = useState<Drawing | null>(null);
  const [pending, setPending] = useState<Region | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [drag, setDrag] = useState<{ uid: string; from: [number, number]; region: Region } | null>(null);
  const [moved, setMoved] = useState<Record<string, Region>>({});
  const at = (e: { clientX: number; clientY: number }): [number, number] => {
    const b = stage.current!.getBoundingClientRect();
    return [clamp((e.clientX - b.left) / (b.width || 1)), clamp((e.clientY - b.top) / (b.height || 1))];
  };
  useEffect(() => setMoved({}), [page]);
  const notes = page.notes.map((n) => (moved[n.uid] ? { ...n, region: moved[n.uid]! } : n));
  const sel = notes.find((n) => n.uid === selected) ?? null;
  const draft: Region | null = pending
    ? pending
    : drawing?.kind === 'rect' && drawing.from && drawing.to
      ? rectOf(drawing.from, drawing.to)
      : null;

  // DASH-8 (#330): a note's version from a refusal, which says what the note says now.
  const [seen, setSeen] = useState<Record<string, string>>({});
  // The page read again carries each note's version as it is now.
  useEffect(() => setSeen({}), [page]);
  const save = (body: Record<string, unknown>, done: string) =>
    out.run(async () => {
      try {
        return await api.post<Revised>('note', { image: page.uid, ...body });
      } catch (e) {
        const d = e instanceof ApiError && e.code === 'CONFLICT' ? e.extra.details : undefined;
        const v = d && typeof d === 'object' ? (d as { note?: unknown; version?: unknown }) : null;
        if (v && typeof v.note === 'string' && typeof v.version === 'string') {
          const uid = v.note;
          setSeen((m) => ({ ...m, [uid]: v.version as string }));
          // DASH-8b (#394): a refused move puts the note back where it is now (the refusal says where).
          const region = (d as { region?: Region }).region;
          if (body.region && !body.text && body.canon === undefined && region)
            setMoved((m) => ({ ...m, [uid]: region }));
        }
        throw e;
      }
    }, done);

  const onDown = (e: PointerEvent<SVGSVGElement>) => {
    if (!drawing) {
      setSelected(null);
      return;
    }
    const p = at(e);
    if (drawing.kind === 'rect') {
      e.currentTarget.setPointerCapture?.(e.pointerId);
      setDrawing({ kind: 'rect', from: p, to: p });
    } else setDrawing({ kind: 'polygon', points: [...drawing.points, p] });
  };
  const onMove = (e: PointerEvent<SVGSVGElement>) => {
    if (drawing?.kind === 'rect' && drawing.from) setDrawing({ ...drawing, to: at(e) });
    else if (drag) {
      const p = at(e);
      setMoved((m) => ({
        ...m,
        [drag.uid]: movedRegion(drag.region, p[0] - drag.from[0], p[1] - drag.from[1]),
      }));
    }
  };
  const onUp = () => {
    if (drawing?.kind === 'rect' && drawing.from && drawing.to) {
      const r = rectOf(drawing.from, drawing.to);
      setDrawing(r ? null : { kind: 'rect', from: null, to: null });
      if (r) setPending(r);
    } else if (drag) {
      const region = moved[drag.uid];
      setDrag(null);
      // DASH-8 (#330): with the note's version, so a move never puts an older place back over a newer one.
      const version = seen[drag.uid] ?? page.notes.find((n) => n.uid === drag.uid)?.version;
      if (region && JSON.stringify(region) !== JSON.stringify(drag.region))
        void save({ note: drag.uid, region, ...(version ? { version } : {}) }, 'The note was moved.');
    }
  };
  const finishPolygon = () => {
    if (drawing?.kind === 'polygon' && drawing.points.length >= 3) {
      setPending({ kind: 'polygon', points: drawing.points.map(([x, y]) => [round(x), round(y)]) });
      setDrawing(null);
    }
  };
  useEffect(() => {
    if (!drawing && !pending) return;
    const k = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') {
        setDrawing(null);
        setPending(null);
      } else if (e.key === 'Enter' && drawing?.kind === 'polygon') finishPolygon();
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  });

  return (
    <div className="image-editor">
      <div
        className={`image-stage image-stage-large ${drawing ? 'image-drawing' : ''} ${drag ? 'image-dragging' : ''}`}
        onPointerDown={(e) => {
          // R2.1 (ADR 0152): the notes layer catches nothing outside the notes, so a press on the picture itself
          // (which a right-click also reaches, for the browser's image menu) clears the selection here.
          if (writable && !drawing && e.button === 0 && !(e.target as Element).closest?.('.image-note'))
            setSelected(null);
        }}
      >
        <FullImage src={page.src} large={page.large} alt={page.name} />
        <svg
          ref={stage}
          className="image-notes"
          viewBox="0 0 1 1"
          preserveAspectRatio="none"
          data-testid="image-notes"
          onPointerDown={writable ? onDown : undefined}
          onPointerMove={writable ? onMove : undefined}
          onPointerUp={writable ? onUp : undefined}
          onDoubleClick={writable ? finishPolygon : undefined}
        >
          <NotesSvg
            notes={notes}
            selected={selected}
            {...(writable && !drawing
              ? {
                  onSelect: setSelected,
                  onDragStart: (uid: string, e: PointerEvent<SVGElement>) => {
                    const n = notes.find((x) => x.uid === uid);
                    if (!n) return;
                    stage.current?.setPointerCapture?.(e.pointerId);
                    setDrag({ uid, from: at(e), region: n.region });
                  },
                }
              : {})}
          />
          {draft &&
            (draft.kind === 'rect' ? (
              <rect
                className="image-note image-note-draft"
                x={draft.x}
                y={draft.y}
                width={draft.w}
                height={draft.h}
                vectorEffect="non-scaling-stroke"
              />
            ) : (
              <polygon
                className="image-note image-note-draft"
                points={draft.points.map((p) => p.join(',')).join(' ')}
                vectorEffect="non-scaling-stroke"
              />
            ))}
          {drawing?.kind === 'polygon' && drawing.points.length > 0 && (
            <polyline
              className="image-note image-note-draft"
              points={drawing.points.map((p) => p.join(',')).join(' ')}
              vectorEffect="non-scaling-stroke"
            />
          )}
        </svg>
      </div>
      {writable && (
        <div className="row small-text" data-testid="note-tools">
          {drawing ? (
            <>
              <span className="muted">
                {drawing.kind === 'rect'
                  ? 'Drag across the image to draw the rectangle.'
                  : `Click each corner (${drawing.points.length} so far); double-click or Enter to finish.`}
              </span>
              {drawing.kind === 'polygon' && (
                <button type="button" disabled={drawing.points.length < 3} onClick={finishPolygon}>
                  Finish the shape
                </button>
              )}
              <button type="button" onClick={() => setDrawing(null)}>
                Cancel
              </button>
            </>
          ) : (
            !pending && (
              <>
                <button type="button" onClick={() => setDrawing({ kind: 'rect', from: null, to: null })}>
                  Add a rectangle note
                </button>
                <button type="button" onClick={() => setDrawing({ kind: 'polygon', points: [] })}>
                  Add a shape note
                </button>
                {page.notes.length > 0 && (
                  <span className="muted">Drag a note to move it; click it to edit.</span>
                )}
              </>
            )
          )}
        </div>
      )}
      {pending && (
        <NoteForm
          initial={{ text: '', canon: null }}
          busy={out.busy}
          onCancel={() => setPending(null)}
          onSave={(text, canon) =>
            void save({ region: pending, text, canon }, 'The note was added.').then(
              (ok) => ok && setPending(null),
            )
          }
        />
      )}
      {sel && !pending && writable && (
        <NoteForm
          key={sel.uid}
          initial={sel}
          busy={out.busy}
          onCancel={() => setSelected(null)}
          onSave={(text, canon, changed) =>
            // DASH-8 (#330): only what the owner changed, with the version it was made from (a refusal's, once
            // the owner has seen what the note says now), so correcting the words leaves the canon mark alone.
            void save(
              {
                note: sel.uid,
                version: seen[sel.uid] ?? sel.version,
                ...(changed.text ? { text } : {}),
                ...(changed.canon ? { canon } : {}),
              },
              'The note was changed.',
            ).then((ok) => ok && setSelected(null))
          }
          onDelete={() =>
            void save({ note: sel.uid, delete: true }, 'The note was deleted.').then(
              (ok) => ok && setSelected(null),
            )
          }
        />
      )}
      {out.view}
      {page.notes.length > 0 && (
        <ol className="small-text image-note-list" data-testid="note-list">
          {page.notes.map((n) => (
            <li key={n.uid}>
              {writable ? (
                <button type="button" className="link-button" onClick={() => setSelected(n.uid)}>
                  {n.text}
                </button>
              ) : (
                n.text
              )}
              {n.canon === true && <span className="muted"> · canon</span>}
              {n.canon === false && <span className="muted"> · not canon</span>}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

function MainPortraitForm({ page }: { page: ImageData }) {
  const api = useGalleryApi();
  const out = useOutcome();
  const people = page.depicts;
  const [entity, setEntity] = useState(people[0]?.uid ?? '');
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');
  if (people.length === 0)
    return <p className="muted small-text">Say what it depicts first; then it can be a main portrait.</p>;
  return (
    <form
      className="row small-text"
      data-testid="main-portrait"
      onSubmit={(e) => {
        e.preventDefault();
        void out.run(
          () =>
            api.post<Revised>('main-portrait', {
              image: page.uid,
              entity: entity || people[0]!.uid,
              ...(start.trim() ? { start: { kind: 'point', text: start.trim() } } : {}),
              ...(end.trim() ? { end: { kind: 'point', text: end.trim() } } : {}),
            }),
          'It is the main portrait now.',
        );
      }}
    >
      <label>
        Make main portrait of{' '}
        <select value={entity} onChange={(e) => setEntity(e.target.value)}>
          {people.map((d) => (
            <option key={d.uid} value={d.uid}>
              {d.name}
            </option>
          ))}
        </select>
      </label>
      <label>
        from{' '}
        <input value={start} onChange={(e) => setStart(e.target.value)} placeholder="optional, e.g. 5A 910" />
      </label>
      <label>
        until <input value={end} onChange={(e) => setEnd(e.target.value)} placeholder="optional" />
      </label>
      <button type="submit" disabled={out.busy}>
        Make main portrait
      </button>
      {out.view}
    </form>
  );
}

/** Its facts the gallery is made from: authority, what it depicts, outfit, period, each changed in place. */
function ImageFacts({ page, writable }: { page: ImageData; writable: boolean }) {
  const api = useGalleryApi();
  const out = useOutcome();
  const [period, setPeriod] = useState('');
  const change = (body: Record<string, unknown>, done: string) =>
    out.run(() => api.post<Revised>('bulk', { images: [page.uid], ...body }), done);
  return (
    <section className="image-facts" data-testid="image-facts">
      <h3>About it</h3>
      <p>
        <span className="muted small-text">Authority: </span>
        <strong>{authorityLabel(page.authority)}</strong>
        {page.authority === 'unreviewed' && (
          <span className="muted small-text"> · establishes nothing until you rule</span>
        )}
      </p>
      {writable && (
        <div className="row small-text" role="group" aria-label="Set its authority">
          {AUTHORITIES.map((a) => (
            <button
              key={a.key}
              type="button"
              disabled={out.busy || a.key === page.authority}
              onClick={() => void change({ authority: a.key }, `It is ${a.label.toLowerCase()} now.`)}
            >
              {a.short}
            </button>
          ))}
        </div>
      )}
      <p className="small-text">
        <span className="muted">Depicts: </span>
        {page.depicts.length === 0 && <span className="muted">nothing identified yet</span>}
        {page.depicts.map((d, i) => (
          <span key={d.fact}>
            {i > 0 && ', '}
            <WLink href={d.href}>{d.name}</WLink>
            {d.mainPortrait.length > 0 && <span className="muted"> (main portrait)</span>}
            {writable && (
              <button
                type="button"
                className="link-button"
                aria-label={`It does not depict ${d.name}`}
                onClick={() => void change({ depicts: { remove: [d.uid] } }, `${d.name} was taken off.`)}
              >
                {' '}
                ×
              </button>
            )}
          </span>
        ))}
      </p>
      {writable && (
        <EntityPicker
          label="Add what it depicts"
          value={null}
          onChange={(c) => c && void change({ depicts: { add: [c.uid] } }, `It depicts ${c.name} now.`)}
        />
      )}
      <p className="small-text">
        <span className="muted">Outfit: </span>
        {page.outfits.length === 0 && <span className="muted">none</span>}
        {page.outfits.map((o, i) => (
          <span key={o.uid}>
            {i > 0 && ', '}
            {o.name}
            {writable && (
              <button
                type="button"
                className="link-button"
                aria-label={`Not the outfit ${o.name}`}
                onClick={() => void change({ outfit: { remove: [o.uid] } }, `${o.name} was taken off.`)}
              >
                {' '}
                ×
              </button>
            )}
          </span>
        ))}
      </p>
      {writable && (
        <EntityPicker
          label="Add an outfit"
          types={['outfit']}
          value={null}
          onChange={(c) => c && void change({ outfit: { add: [c.uid] } }, `The outfit is ${c.name} now.`)}
        />
      )}
      <p className="small-text">
        <span className="muted">Period: </span>
        {page.periods.length === 0 && <span className="muted">none</span>}
        {page.periods.map((p, i) => (
          <span key={`${i}:${p.text}`}>
            {i > 0 && ', '}
            {p.text}
            {writable && (
              <button
                type="button"
                className="link-button"
                aria-label={`Not the period ${p.text}`}
                onClick={() => void change({ period: { remove: p.text } }, 'The period was taken off.')}
              >
                {' '}
                ×
              </button>
            )}
          </span>
        ))}
      </p>
      {writable && (
        <form
          className="row small-text"
          onSubmit={(e) => {
            e.preventDefault();
            if (period.trim())
              void change({ period: { add: period.trim() } }, 'The period was added.').then(
                (ok) => ok && setPeriod(''),
              );
          }}
        >
          <input
            aria-label="Add a period"
            placeholder="A period, e.g. 5A 900–5A 931 or her youth"
            value={period}
            onChange={(e) => setPeriod(e.target.value)}
          />
          <button type="submit" disabled={out.busy || !period.trim()}>
            Add
          </button>
        </form>
      )}
      {out.view}
    </section>
  );
}

/** FB-148: an https source is a link (a new tab, no referrer); anything else is words. */
function SourceText({ source }: { source: string }) {
  return /^https:\/\/\S+$/i.test(source) ? (
    <a href={source} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer">
      {source}
    </a>
  ) : (
    <>{source}</>
  );
}

/**
 * FB-148 (the owner's decision of 22 December 2026): who made it, edited in place: its artists (“Artist unknown” a
 * quick choice), its source and a note. The artist goes here, never in the title.
 */
function ImageCredits({ page, writable }: { page: ImageData; writable: boolean }) {
  const api = useGalleryApi();
  const out = useOutcome();
  const [artist, setArtist] = useState('');
  const [source, setSource] = useState('');
  const [note, setNote] = useState('');
  useUnsaved(
    artist.trim() || source.trim() || note.trim()
      ? 'The credits you typed are not saved. Leave anyway?'
      : null,
  );
  const artists = page.artists ?? [];
  const known = artists.filter((a) => !isUnknown(a));
  const change = (body: Record<string, unknown>, done: string) =>
    out.run(() => api.post<Revised>('bulk', { images: [page.uid], ...body }), done);
  return (
    <section className="image-credits" data-testid="image-credits">
      <h3>Credits</h3>
      <p className="small-text">
        <span className="muted">Artist: </span>
        {artists.length === 0 && <span className="muted">No artist recorded</span>}
        {artists.length > 0 && known.length === 0 && <span>Artist unknown</span>}
        {known.map((a, i) => (
          <span key={a}>
            {i > 0 && ', '}
            {a}
            {writable && (
              <button
                type="button"
                className="link-button"
                aria-label={`${a} is not its artist`}
                onClick={() => void change({ artist: { remove: [a] } }, `${a} was taken off.`)}
              >
                {' '}
                ×
              </button>
            )}
          </span>
        ))}
      </p>
      {writable && (
        <form
          className="row small-text"
          onSubmit={(e) => {
            e.preventDefault();
            const a = artist.trim();
            if (a)
              void change({ artist: { add: [a] } }, `${a} is recorded as its artist.`).then(
                (ok) => ok && setArtist(''),
              );
          }}
        >
          <input
            aria-label="Add an artist"
            placeholder="As the artist gives it, e.g. Tam (pixiv12345678)"
            value={artist}
            onChange={(e) => setArtist(e.target.value)}
          />
          <button type="submit" disabled={out.busy || !artist.trim()}>
            Add
          </button>
          {known.length === 0 && artists.length === 0 && (
            <button
              type="button"
              disabled={out.busy}
              onClick={() => void change({ artist: { add: [ARTIST_UNKNOWN] } }, 'Recorded: artist unknown.')}
            >
              Artist unknown
            </button>
          )}
          {artists.length > 0 && known.length === 0 && (
            <button
              type="button"
              className="link-button"
              disabled={out.busy}
              onClick={() => void change({ artist: { remove: [ARTIST_UNKNOWN] } }, 'No artist recorded now.')}
            >
              Clear “Artist unknown”
            </button>
          )}
        </form>
      )}
      {(
        [
          [
            'source',
            'Source',
            page.source ?? null,
            source,
            setSource,
            'A public link to the work, or where it came from',
          ],
          [
            'creditNote',
            'Note',
            page.creditNote ?? null,
            note,
            setNote,
            'e.g. Commissioned, or recoloured from the original',
          ],
        ] as const
      ).map(([key, label, value, draft, setDraft, hint]) => (
        <div key={key}>
          <p className="small-text">
            <span className="muted">{label}: </span>
            {value === null ? (
              <span className="muted">none</span>
            ) : key === 'source' ? (
              <SourceText source={value} />
            ) : (
              value
            )}
            {writable && value !== null && (
              <button
                type="button"
                className="link-button"
                aria-label={`Take the ${label.toLowerCase()} away`}
                onClick={() => void change({ [key]: null }, `The ${label.toLowerCase()} was taken away.`)}
              >
                {' '}
                ×
              </button>
            )}
          </p>
          {writable && (
            <form
              className="row small-text"
              onSubmit={(e) => {
                e.preventDefault();
                if (draft.trim())
                  void change({ [key]: draft.trim() }, `The ${label.toLowerCase()} was saved.`).then(
                    (ok) => ok && setDraft(''),
                  );
              }}
            >
              <input
                aria-label={
                  value === null ? `Add a ${label.toLowerCase()}` : `Change the ${label.toLowerCase()}`
                }
                placeholder={hint}
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
              />
              <button
                type="submit"
                aria-label={`Save the ${label.toLowerCase()}`}
                disabled={out.busy || !draft.trim()}
              >
                Save
              </button>
            </form>
          )}
        </div>
      ))}
      {out.view}
    </section>
  );
}

const REL_WORDS: Record<string, string> = {
  variant: 'Variant',
  same_outfit: 'Same outfit',
  sequence: 'Sequence',
};

function ImageLinks({ page, writable }: { page: ImageData; writable: boolean }) {
  const api = useGalleryApi();
  const out = useOutcome();
  const [rel, setRel] = useState('variant');
  const [position, setPosition] = useState('');
  const link = (body: Record<string, unknown>, done: string) =>
    out.run(() => api.post<Revised>('link', body), done);
  return (
    <section data-testid="image-links">
      <h3>Linked images</h3>
      {page.sequences.map((s) => (
        <div key={s.head?.uid ?? 'x'} className="gallery-group">
          <h4 className="small-text">Sequence{s.head ? ` from ${s.head.name}` : ''}, in order</h4>
          <TileGrid images={[...(s.head ? [s.head] : []), ...s.images]} label="Sequence" />
        </div>
      ))}
      {page.links.length === 0 && page.sequences.length === 0 && <p className="muted small-text">None.</p>}
      {page.links.length > 0 && (
        <ul className="plain-list small-text">
          {page.links.map((l) => (
            <li key={`${l.rel}-${l.direction}-${l.image.uid}`}>
              {REL_WORDS[l.rel] ?? l.rel}
              {l.direction === 'incoming' && l.rel === 'sequence' ? ' (it follows)' : ''}
              {l.position !== null ? ` #${l.position}` : ''}:{' '}
              <WLink href={`${l.image.href}/image`}>{l.image.name}</WLink>
              {writable && (
                <button
                  type="button"
                  className="link-button"
                  onClick={() =>
                    void link(
                      {
                        from: l.direction === 'outgoing' ? page.uid : l.image.uid,
                        to: l.direction === 'outgoing' ? l.image.uid : page.uid,
                        rel: l.rel,
                        remove: true,
                      },
                      'They were unlinked.',
                    )
                  }
                >
                  {' '}
                  Unlink
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {writable && (
        <div className="row small-text">
          <select aria-label="How they are linked" value={rel} onChange={(e) => setRel(e.target.value)}>
            {Object.entries(REL_WORDS).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
          {rel === 'sequence' && (
            <input
              aria-label="Its place in the sequence"
              inputMode="numeric"
              placeholder="place, e.g. 2"
              value={position}
              onChange={(e) => setPosition(e.target.value.replace(/\D/g, ''))}
              size={6}
            />
          )}
          <EntityPicker
            label="Link to an image"
            types={['image']}
            value={null}
            onChange={(c) =>
              c &&
              void link(
                {
                  from: page.uid,
                  rel,
                  to: c.uid,
                  ...(rel === 'sequence' && position ? { position: Number(position) } : {}),
                },
                `Linked to ${c.name}.`,
              )
            }
          />
        </div>
      )}
      {out.view}
    </section>
  );
}

export function ImageTab({ uid }: { uid: string }) {
  const r = useGalleryRead<ImageData>(`image?ref=${uid}`);
  const info = useReaderInfo();
  if (r.error && r.data === undefined) return <ErrorNote error={r.error} onRetry={r.reload} />;
  if (!r.data) return <Loading />;
  const page = r.data;
  const writable = page.writable && info?.writable !== false;
  return (
    <div className="image-page" data-testid="image-tab">
      <RefreshError of={r} />
      {writable && <DeleteForGood image={page.uid} />}
      <NoteEditor page={page} writable={writable} />
      <p className="small-text">
        <a href={page.src} target="_blank" rel="noopener">
          Full size
        </a>{' '}
        <span className="muted">
          · {page.width} × {page.height}
        </span>
      </p>
      <ImageFacts page={page} writable={writable} />
      <ImageCredits page={page} writable={writable} />
      {writable && <MainPortraitForm page={page} />}
      <ImageLinks page={page} writable={writable} />
      <section data-testid="image-documents">
        <h3>Shown in</h3>
        {page.documents.length === 0 ? (
          <p className="muted small-text">No document embeds it.</p>
        ) : (
          <ul className="plain-list small-text">
            {page.documents.map((d) => (
              <li key={d.uid}>
                <WLink href={d.href}>{d.name}</WLink>
                {d.entity && <span className="muted"> · {d.entity.name}</span>}
              </li>
            ))}
          </ul>
        )}
      </section>
      {page.batches.length > 0 && (
        <section>
          <h3>Imported</h3>
          <ul className="plain-list small-text">
            {page.batches.map((b) => (
              <li key={b.uid}>
                <WLink href="/w/gallery" extra={{ batch: b.uid, authority: 'all' }}>
                  {b.name}
                </WLink>
                {b.file && <span className="muted"> · {b.file}</span>}
                {b.held && <span className="muted"> · already held then</span>}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

// ------------------------------------------------------------------------------------------- FB-140: the bin

interface ImageUseView {
  kind: string;
  words: string;
  item: string;
  entity?: { uid: string; name: string };
}

interface BinPreview {
  images: {
    uid: string;
    name: string;
    bytes: number;
    authority: string | null;
    approvedReference: boolean;
    fromLegendKeeper: boolean;
    thumb: string | null;
    uses: ImageUseView[];
    refused?: string;
  }[];
  approvedReference: number;
  days: number;
  goes: number;
}

interface BinData {
  writable: boolean;
  days: number;
  waiting: {
    bin: string;
    image: string;
    name: string;
    bytes: number;
    thumb: string;
    askedBy: string;
    ownerWords: string | null;
    binnedAt: number;
    goes: number;
    state: 'waiting' | 'deleting';
    reason: string | null;
    fromLegendKeeper: boolean;
  }[];
  deleted: {
    bin: string;
    name: string;
    bytes: number;
    deletedAt: number | null;
    /** FB-140 part 2: what the off-site copy did with it (waiting also when off-site copies are switched off). */
    drive: { state: 'removed' | 'waiting' | 'failed' | 'kept'; at: number | null; error: string | null };
  }[];
  /** FB-140 part 2: older Drive folders the owner kept; a deletion never touches them. */
  olderDriveFolders: string[];
  leftovers: { images: { uid: string; name: string; bytes: number; thumb: string }[]; bytes: number };
}

const DAY_WORDS = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];
const daysWords = (d: number) => `${DAY_WORDS[d] ?? d} day${d === 1 ? '' : 's'}`;
export const dayOf = (ms: number) =>
  new Date(ms).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
/** An image the server passed over (DASH-5): taken out of the bin, or deleted, since the owner looked. */
export interface PassedOver {
  bin: string;
  name: string;
  why: 'taken out' | 'deleted already';
}
const listOf = (names: string[]) =>
  names.length < 2 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
const passedOverWords = (p: PassedOver[]) =>
  (['taken out', 'deleted already'] as const)
    .map((why) => ({ why, names: p.filter((x) => x.why === why).map((x) => x.name) }))
    .filter((g) => g.names.length > 0)
    .map(
      ({ why, names }) =>
        ` ${listOf(names)} ${names.length === 1 ? 'was passed over: it was' : 'were passed over: they were'} ${why === 'taken out' ? 'taken out of the bin meanwhile' : 'deleted for good already'}.`,
    )
    .join('');

/**
 * DASH-5: what "Put in the bin" says. Each image has its own revision, so several are not one Revert: the message says
 * so, and "Take all of these out" is offered beside it.
 */
export function binnedWords(n: number, name: string, goes: number): string {
  return n === 1
    ? `${name} is in the bin until ${dayOf(goes)}. One revision, on Review: Revert puts it back.`
    : `${n} images are in the bin until ${dayOf(goes)}, each with its own Revert on Review.`;
}

/** DASH-5: what "Take all of these out" says. */
export function takenOutWords(n: number, passedOver: PassedOver[]): string {
  const out = n - passedOver.length;
  return `${out === 1 ? 'One image is' : `${out} images are`} out of the bin.${passedOverWords(passedOver)}`;
}

/** DASH-5: what "Empty the bin" says: what went, what was put in the bin since (it stays) and what was passed over. */
export function emptiedWords(r: {
  deleted: number;
  failed: number;
  addedSince: number;
  passedOver: PassedOver[];
}): string {
  const went = `${r.deleted === 1 ? 'One image was' : `${r.deleted} images were`} deleted for good.`;
  const failed = r.failed
    ? ` ${r.failed === 1 ? 'One' : r.failed} could not be deleted yet, and ${r.failed === 1 ? 'is' : 'are'} tried again.`
    : '';
  const since = r.addedSince
    ? ` ${r.addedSince === 1 ? 'One image' : `${r.addedSince} images`} put in the bin since ${r.addedSince === 1 ? 'stays' : 'stay'} there.`
    : '';
  return went + failed + since + passedOverWords(r.passedOver);
}
export function sizeOf(b: number): string {
  if (b < 1000) return `${b} bytes`;
  const units = ['kB', 'MB', 'GB'];
  let v = b;
  let u = -1;
  while (v >= 1000 && u < units.length - 1) {
    v /= 1000;
    u++;
  }
  return `${v.toFixed(v < 10 ? 1 : 0)} ${units[u]}`;
}
const LK_NOTE = 'The frozen LegendKeeper snapshot may still hold the original.';
const DRIVE_NOTE = 'Once it is deleted for good, its copy on Drive goes too, at the next off-site run.';

/** FB-140 part 2 (ADR 0162 amendment 1): what the off-site copy did with an image deleted for good, in plain words. */
function driveWords(d: BinData['deleted'][number]['drive']): string {
  if (d.state === 'kept') return 'Kept on Drive: another image uses the same file';
  if (d.state === 'removed') return d.at ? `Removed from Drive on ${dayOf(d.at)}` : 'Removed from Drive';
  if (d.state === 'failed')
    return `Not removed from Drive yet: ${d.error ?? 'the last try failed'} It is tried again at the next off-site run.`;
  return 'Waiting for the next off-site run';
}

/**
 * "Delete for good" on an image's page and for a selection in the Gallery (at most 200 at once): each image's uses, how
 * many are approved reference art, then "Put in the bin" (it waits, and Revert or "Take out of the bin" puts it all
 * back) or "Delete now", which asks a second time because it cannot be undone.
 */
export function DeleteImagesDialog({
  images,
  onClose,
  onDone,
  leave,
}: {
  images: string[];
  onClose: () => void;
  onDone?: () => void;
  /** Where to go once closed after the images went (an image's own page: it has gone with them). */
  leave?: string;
}) {
  const { navigate } = useRoute();
  const api = useGalleryApi();
  const [preview, setPreview] = useState<BinPreview | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  /** DASH-5: the bins of several just put in the bin, for "Take all of these out". */
  const [binned, setBinned] = useState<string[]>([]);
  const key = images.join(',');
  useEffect(() => {
    let live = true;
    api.post<BinPreview>('bin/preview', { images }).then(
      (p) => live && (setPreview(p), setProblem(null)),
      (e: unknown) => live && setProblem(said(e)),
    );
    return () => {
      live = false;
    };
    // The API object is rebuilt each render; the preview depends only on the images.
  }, [key]);
  const n = images.length;
  const them = n === 1 ? (preview?.images[0]?.name ?? 'this image') : `${n} images`;
  const refused = preview?.images.filter((i) => i.refused) ?? [];
  const put = async (deleteNow: boolean) => {
    setBusy(true);
    setProblem(null);
    try {
      const r = await api.post<{ images: { bin: string; goes: number }[]; deletedNow?: number }>('bin', {
        images,
        ...(deleteNow ? { now: true, confirmNow: true } : {}),
      });
      setDone(
        deleteNow
          ? `${them} ${n === 1 ? 'was' : 'were'} deleted for good.`
          : binnedWords(n, them, r.images[0]?.goes ?? Date.now()),
      );
      if (!deleteNow && r.images.length > 1) setBinned(r.images.map((i) => i.bin));
      onDone?.();
    } catch (e) {
      setProblem(said(e));
    } finally {
      setBusy(false);
    }
  };
  const takeAllOut = async () => {
    setBusy(true);
    setProblem(null);
    try {
      const r = await api.post<{ passedOver: PassedOver[] }>('bin/restore', { bins: binned });
      setDone(takenOutWords(binned.length, r.passedOver));
      setBinned([]);
      onDone?.();
    } catch (e) {
      setProblem(said(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog label={`Delete ${them} for good`} onClose={onClose} testid="delete-images-dialog" wide>
      <h3>Delete {them} for good?</h3>
      {!preview && !problem && <p className="muted small-text">Working out where it is used…</p>}
      {problem && (
        <p className="note note-bad small-text" role="alert">
          {problem}
        </p>
      )}
      {done ? (
        <>
          <p className="small-text" role="status" data-testid="delete-images-done">
            {done}
          </p>
          <div className="row">
            <button
              type="button"
              className="primary"
              disabled={busy}
              onClick={() => {
                onClose();
                if (leave) navigate(leave);
              }}
            >
              Close
            </button>
            {binned.length > 0 && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void takeAllOut()}
                data-testid="take-all-out"
              >
                Take all of these out
              </button>
            )}
          </div>
        </>
      ) : (
        preview && (
          <>
            {preview.approvedReference > 0 && (
              <p className="note small-text" data-testid="delete-images-approved">
                {preview.approvedReference === n && n === 1
                  ? 'It is approved reference art: canon for how its subject looks.'
                  : `${preview.approvedReference} of them ${preview.approvedReference === 1 ? 'is' : 'are'} approved reference art: canon for how ${preview.approvedReference === 1 ? 'its subject looks' : 'their subjects look'}.`}{' '}
                To say it is no longer canon, retire it instead.
              </p>
            )}
            <ul className="plain-list delete-images-list" data-testid="delete-images-uses">
              {preview.images.map((i) => (
                <li key={i.uid}>
                  <strong>{i.name}</strong> <span className="muted small-text">· {sizeOf(i.bytes)}</span>
                  {i.refused ? (
                    <p className="note note-bad small-text">{i.refused}</p>
                  ) : i.uses.length === 0 ? (
                    <p className="muted small-text">Nothing uses it.</p>
                  ) : (
                    <>
                      <p className="small-text">Taken off:</p>
                      <ul className="small-text">
                        {i.uses.map((u) => (
                          <li key={`${u.kind}:${u.item}`}>{u.words}</li>
                        ))}
                      </ul>
                    </>
                  )}
                  {i.fromLegendKeeper && <p className="muted small-text">{LK_NOTE}</p>}
                </li>
              ))}
            </ul>
            <p className="muted small-text">{DRIVE_NOTE}</p>
            {refused.length > 0 ? (
              <p className="small-text">
                Take {refused.length === 1 ? 'it' : 'those'} out of the selection first.
              </p>
            ) : now ? (
              <div
                className="note note-bad"
                role="alertdialog"
                aria-label="Delete now"
                data-testid="delete-now-confirm"
              >
                <p className="small-text">
                  <strong>This cannot be undone.</strong> {them} will be deleted for good now, with no time in
                  the bin and no Revert.
                </p>
                <div className="row">
                  <button type="button" className="danger" disabled={busy} onClick={() => void put(true)}>
                    Delete for good now
                  </button>
                  <button type="button" disabled={busy} onClick={() => setNow(false)}>
                    Back
                  </button>
                </div>
              </div>
            ) : (
              <div className="row">
                <button
                  type="button"
                  className="primary"
                  disabled={busy}
                  onClick={() => void put(false)}
                  data-testid="put-in-bin"
                >
                  Put in the bin ({daysWords(preview.days)})
                </button>
                <button type="button" className="danger" disabled={busy} onClick={() => setNow(true)}>
                  Delete now
                </button>
                <button type="button" disabled={busy} onClick={onClose}>
                  Cancel
                </button>
              </div>
            )}
          </>
        )
      )}
    </Dialog>
  );
}

/** The Gallery's Bin: what waits (with what it will take), what was deleted (by name and date), and the leftovers. */
export function BinView() {
  const r = useLiveApi<BinData>('/wiki/gallery/bin', (_scope, _d, c) => c.change === 'images' || !!c.scope);
  const api = useGalleryApi();
  const info = useReaderInfo();
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<{ what: string; run: () => Promise<unknown> } | null>(null);
  /** DASH-5: what "Empty the bin" did, said once it has. */
  const [outcome, setOutcome] = useState<string | null>(null);
  const act = async (f: () => Promise<unknown>) => {
    setBusy(true);
    setProblem(null);
    setOutcome(null);
    try {
      await f();
      r.reload();
    } catch (e) {
      setProblem(said(e));
    } finally {
      setBusy(false);
      setConfirm(null);
    }
  };
  if (r.error && r.data === undefined) return <ErrorNote error={r.error} onRetry={r.reload} />;
  if (!r.data) return <Loading />;
  const d = r.data;
  const writable = d.writable && info?.writable !== false;
  return (
    <div className="bin-view" data-testid="bin-view">
      <RefreshError of={r} />
      <p className="muted small-text">
        An image put in the bin waits {daysWords(d.days)}, then its file is deleted for good. While it waits,
        “Take out of the bin” (or Revert on Review) puts everything back. {DRIVE_NOTE}
      </p>
      {problem && (
        <p className="note note-bad small-text" role="alert">
          {problem}
        </p>
      )}
      {outcome && (
        <p className="note small-text" role="status" data-testid="bin-emptied">
          {outcome}
        </p>
      )}
      {confirm && (
        <div className="note note-bad" role="alertdialog" aria-label={confirm.what} data-testid="bin-confirm">
          <p className="small-text">
            <strong>This cannot be undone.</strong> {confirm.what}?
          </p>
          <div className="row">
            <button type="button" className="danger" disabled={busy} onClick={() => void act(confirm.run)}>
              {confirm.what}
            </button>
            <button type="button" disabled={busy} onClick={() => setConfirm(null)}>
              Back
            </button>
          </div>
        </div>
      )}
      <section aria-label="Waiting in the bin">
        <div className="row">
          <h2>
            In the bin <span className="muted">({d.waiting.length})</span>
          </h2>
          {writable && d.waiting.length > 0 && (
            <button
              type="button"
              className="danger"
              disabled={busy}
              onClick={() =>
                setConfirm({
                  what: `Empty the bin: delete ${d.waiting.length} image${d.waiting.length === 1 ? '' : 's'} for good now`,
                  // DASH-5: the images listed here, and only those (one put in the bin since stays).
                  run: async () =>
                    setOutcome(
                      emptiedWords(
                        await api.post<{
                          deleted: number;
                          failed: number;
                          addedSince: number;
                          passedOver: PassedOver[];
                        }>('bin/empty', { bins: d.waiting.map((b) => b.bin), confirm: true }),
                      ),
                    ),
                })
              }
            >
              Empty the bin
            </button>
          )}
        </div>
        {d.waiting.length === 0 ? (
          <Empty>Nothing is in the bin.</Empty>
        ) : (
          <ul className="bin-list" aria-label="Images in the bin">
            {d.waiting.map((b) => (
              <li key={b.bin} className="bin-item" data-live-row={b.bin}>
                <img src={b.thumb} alt="" loading="lazy" decoding="async" className="bin-thumb" />
                <div className="bin-text small-text">
                  <strong>{b.name}</strong> <span className="muted">· {sizeOf(b.bytes)}</span>
                  <br />
                  <span className="muted">
                    Asked by {b.askedBy === 'owner' ? 'you' : b.askedBy}
                    {b.ownerWords && <> (your words: “{b.ownerWords}”)</>} on {dayOf(b.binnedAt)} ·{' '}
                    {b.state === 'deleting' ? 'being deleted now' : `goes on ${dayOf(b.goes)}`}
                  </span>
                  {b.reason && <p className="note small-text">{b.reason}</p>}
                  {b.fromLegendKeeper && <p className="muted small-text">{LK_NOTE}</p>}
                </div>
                {writable && b.state === 'waiting' && (
                  <div className="row bin-actions">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void act(() => api.post('bin/restore', { bin: b.bin }))}
                    >
                      Take out of the bin
                    </button>
                    <button
                      type="button"
                      className="danger"
                      disabled={busy}
                      onClick={() =>
                        setConfirm({
                          what: `Delete ${b.name} for good now`,
                          run: () => api.post('bin/delete-now', { bins: [b.bin], confirm: true }),
                        })
                      }
                    >
                      Delete now
                    </button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
      <section aria-label="Left over">
        <h2>
          Left over <span className="muted">({d.leftovers.images.length})</span>
        </h2>
        {d.leftovers.images.length === 0 ? (
          <p className="muted small-text">No file is left over from an image deleted before the bin.</p>
        ) : (
          <>
            <p className="small-text">
              {d.leftovers.images.length} file{d.leftovers.images.length === 1 ? '' : 's'} whose image was
              deleted before the bin, and that nothing uses: {sizeOf(d.leftovers.bytes)} in all.
            </p>
            <ul className="plain-list small-text">
              {d.leftovers.images.slice(0, 50).map((l) => (
                <li key={l.uid}>
                  {l.name} <span className="muted">· {sizeOf(l.bytes)}</span>
                </li>
              ))}
              {d.leftovers.images.length > 50 && (
                <li className="muted">and {d.leftovers.images.length - 50} more</li>
              )}
            </ul>
            {writable && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void act(() => api.post('bin/leftovers', {}))}
              >
                Put them in the bin
              </button>
            )}
          </>
        )}
      </section>
      <section aria-label="Deleted for good">
        <h2>
          Deleted for good <span className="muted">({d.deleted.length})</span>
        </h2>
        {d.deleted.length === 0 ? (
          <p className="muted small-text">No image has been deleted for good.</p>
        ) : (
          <ul className="plain-list small-text">
            {d.deleted.map((x) => (
              <li key={x.bin}>
                {x.name}{' '}
                <span className="muted">
                  · {sizeOf(x.bytes)} · {x.deletedAt ? dayOf(x.deletedAt) : ''}
                </span>{' '}
                <span
                  className={x.drive.state === 'failed' ? 'note-bad' : 'muted'}
                  data-testid="bin-drive"
                  data-state={x.drive.state}
                >
                  · {driveWords(x.drive)}
                </span>
              </li>
            ))}
          </ul>
        )}
        {d.olderDriveFolders.length > 0 && (
          <p className="muted small-text" data-testid="bin-older-folders">
            {d.olderDriveFolders.length === 1
              ? 'An older Drive folder you kept'
              : 'Older Drive folders you kept'}{' '}
            ({d.olderDriveFolders.join(', ')}) may still hold these images: deleting an image never touches{' '}
            {d.olderDriveFolders.length === 1 ? 'it' : 'them'}. Delete{' '}
            {d.olderDriveFolders.length === 1 ? 'it' : 'them'} on the Off-site copy page when no longer
            needed.
          </p>
        )}
      </section>
    </div>
  );
}

/** FB-140: "Delete for good…" on an image's page. */
export function DeleteForGood({ image, onDone }: { image: string; onDone?: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <p className="row small-text image-delete">
        <button type="button" className="danger" onClick={() => setOpen(true)} data-testid="image-delete">
          Delete for good…
        </button>
      </p>
      {open && (
        <DeleteImagesDialog
          images={[image]}
          onClose={() => setOpen(false)}
          leave="/w/gallery?view=bin"
          {...(onDone ? { onDone } : {})}
        />
      )}
    </>
  );
}

// ------------------------------------------------------------------------------------------- the Gallery page

const KEYS: Record<string, Authority> = {
  '1': 'approved_reference',
  '2': 'alternative',
  '3': 'mood',
  '4': 'unreviewed',
  '5': 'retired',
};

export interface Picked {
  uid: string;
  name: string;
}

function BulkBar({ selected, onDone }: { selected: string[]; onDone: () => void }) {
  const api = useGalleryApi();
  const out = useOutcome();
  const [period, setPeriod] = useState('');
  const [credit, setCredit] = useState<{ kind: 'artist' | 'source' | 'creditNote'; text: string }>({
    kind: 'artist',
    text: '',
  });
  const [deleting, setDeleting] = useState(false);
  const gone = useRef(false);
  const n = selected.length;
  // DASH-2: what the owner has typed here and not saved. A form is cleared only after its own save succeeded, and the
  // selection (and with it this bar) is kept while anything else typed here is unsaved.
  const typed = useRef({ period: false, credit: false });
  typed.current = { period: !!period.trim(), credit: !!credit.text.trim() };
  useUnsaved(
    typed.current.period || typed.current.credit
      ? 'What you typed for the selected images is not saved. Leave anyway?'
      : null,
  );
  const change = useCallback(
    (body: Record<string, unknown>, done: string, clears?: 'period' | 'credit') =>
      out
        .run(() => api.post<Revised>('bulk', { images: selected, ...body }), done)
        .then((ok) => {
          if (!ok) return false;
          if (clears === 'period') setPeriod('');
          if (clears === 'credit') setCredit((c) => ({ ...c, text: '' }));
          const left = { ...typed.current, ...(clears ? { [clears]: false } : {}) };
          if (!left.period && !left.credit) onDone();
          return true;
        }),
    [out, api, selected, onDone],
  );
  useEffect(() => {
    const k = (e: globalThis.KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t?.closest('input, textarea, select, [contenteditable]')) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const a = KEYS[e.key];
      if (!a || !n) return;
      e.preventDefault();
      void change(
        { authority: a },
        `${n} image${n === 1 ? ' is' : 's are'} ${authorityLabel(a).toLowerCase()} now.`,
      );
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [change, n]);
  return (
    <div className="bulk-bar" data-testid="bulk-bar" role="region" aria-label="Change the selected images">
      <strong>{n} selected</strong>
      <div className="row small-text" role="group" aria-label="Set their authority">
        {AUTHORITIES.map((a, i) => (
          <button
            key={a.key}
            type="button"
            disabled={out.busy || !n}
            title={`Key ${i + 1}`}
            onClick={() =>
              void change(
                { authority: a.key },
                `${n} image${n === 1 ? ' is' : 's are'} ${a.label.toLowerCase()} now.`,
              )
            }
          >
            {a.short} <kbd>{i + 1}</kbd>
          </button>
        ))}
      </div>
      <div className="row small-text">
        <EntityPicker
          label="They depict"
          value={null}
          onChange={(c) =>
            c && n > 0 && void change({ depicts: { add: [c.uid] } }, `They depict ${c.name} now.`)
          }
        />
        <EntityPicker
          label="Their outfit"
          types={['outfit']}
          value={null}
          onChange={(c) =>
            c && n > 0 && void change({ outfit: { add: [c.uid] } }, `Their outfit is ${c.name} now.`)
          }
        />
        <form
          className="row"
          onSubmit={(e) => {
            e.preventDefault();
            if (period.trim() && n)
              void change({ period: { add: period.trim() } }, 'The period was added.', 'period');
          }}
        >
          <input
            aria-label="Their period"
            placeholder="A period"
            value={period}
            onChange={(e) => setPeriod(e.target.value)}
          />
          <button type="submit" disabled={out.busy || !n || !period.trim()}>
            Add period
          </button>
        </form>
      </div>
      {/* FB-148: their credits: an artist added, or the source or note set, for the whole selection. */}
      <form
        className="row small-text"
        data-testid="bulk-credits"
        onSubmit={(e) => {
          e.preventDefault();
          const t = credit.text.trim();
          if (!t || !n) return;
          const body = credit.kind === 'artist' ? { artist: { add: [t] } } : { [credit.kind]: t };
          void change(
            body,
            credit.kind === 'artist' ? `${t} is recorded as their artist.` : 'Their credits were saved.',
            'credit',
          );
        }}
      >
        <select
          aria-label="Which credit"
          value={credit.kind}
          onChange={(e) => setCredit({ kind: e.target.value as typeof credit.kind, text: credit.text })}
        >
          <option value="artist">Artist</option>
          <option value="source">Source</option>
          <option value="creditNote">Credit note</option>
        </select>
        <input
          aria-label="Their credit"
          placeholder={
            credit.kind === 'artist'
              ? 'As the artist gives it'
              : credit.kind === 'source'
                ? 'A public link, or where they came from'
                : 'e.g. Commissioned'
          }
          value={credit.text}
          onChange={(e) => setCredit({ kind: credit.kind, text: e.target.value })}
        />
        <button type="submit" disabled={out.busy || !n || !credit.text.trim()}>
          Set
        </button>
        <button
          type="button"
          disabled={out.busy || !n}
          onClick={() => void change({ artist: { add: [ARTIST_UNKNOWN] } }, 'Recorded: artist unknown.')}
        >
          Artist unknown
        </button>
      </form>
      <div className="row small-text">
        <button
          type="button"
          className="danger"
          disabled={out.busy || !n || n > 200}
          title={n > 200 ? 'At most 200 at once' : undefined}
          onClick={() => setDeleting(true)}
          data-testid="bulk-delete"
        >
          Delete for good…
        </button>
        {n > 200 && <span className="muted">At most 200 at once.</span>}
      </div>
      {out.view}
      {deleting && (
        <DeleteImagesDialog
          images={selected}
          onClose={() => {
            setDeleting(false);
            // The selection is cleared once the dialog closes (clearing it unmounts this bar, and the dialog with it).
            if (gone.current) onDone();
          }}
          onDone={() => {
            gone.current = true;
          }}
        />
      )}
    </div>
  );
}

/**
 * The art import. R2.2 (ADR 0152): an entity page's Add opens it with the entity already named as what it depicts
 * (`depicting`); it holds focus while open and gives it back when it closes.
 */
export function ImportDialog({ onClose: close, depicting }: { onClose: () => void; depicting?: Picked }) {
  const api = useGalleryApi();
  const toast = useToast();
  const [files, setFiles] = useState<File[]>([]);
  const [depicts, setDepicts] = useState<Picked[]>(depicting ? [depicting] : []);
  const box = useRef<HTMLDivElement>(null);
  // DASH-2: Escape (or Close) while the files are being sent asks first; a failure after closing is still said.
  const sendingRef = useRef(false);
  const closed = useRef(false);
  const onClose = () => {
    if (
      sendingRef.current &&
      !window.confirm(
        'Your files are still being sent. Close anyway? The import goes on, and says if it fails.',
      )
    )
      return;
    closed.current = true;
    close();
  };
  const onKey = useHeldFocus(box, onClose);
  const [outfit, setOutfit] = useState<Picked | null>(null);
  const [period, setPeriod] = useState('');
  const [authority, setAuthority] = useState<Authority>('unreviewed');
  const [alsoHeld, setAlsoHeld] = useState(false);
  // FB-148: the batch's credits (a file's own “drawn by …” is sorted out by the import).
  const [artist, setArtist] = useState('');
  const [source, setSource] = useState('');
  const [name, setName] = useState('');
  const [sending, setSending] = useState<string | null>(null);
  sendingRef.current = sending !== null;
  useUnsaved(sending !== null ? 'Your files are still being sent to the import. Leave anyway?' : null);
  const [problem, setProblem] = useState<string | null>(null);
  const [batch, setBatch] = useState<string | null>(null);
  const [over, setOver] = useState(false);
  const status = useLiveApi<{
    uid: string;
    name: string;
    state: string;
    progress: { phase: string; done: number; total: number } | null;
    report: {
      files: number;
      images: number;
      created: { image: string; name: string; file: string }[];
      held: { file: string; image: string; name: string; applied: boolean }[];
      duplicates: { file: string; sameAs: string }[];
      skipped: { file: string; reason: string }[];
      removed: { file: string; image: string }[];
      binned?: { file: string; image: string; name: string; goes: number }[];
      revision: string | null;
      error?: string;
    } | null;
  }>(
    batch ? `/wiki/gallery/import/batch?uid=${batch}` : null,
    (s) => !!batch && (includes(s.progress, batch) || includes(s.batches, batch)),
  );
  const add = (list: FileList | null) => list && setFiles((f) => [...f, ...Array.from(list)]);
  const start = async () => {
    setProblem(null);
    let upload: string | undefined;
    try {
      for (const [i, f] of files.entries()) {
        setSending(`Sending ${i + 1} of ${files.length}: ${f.name}`);
        const r = await api.send(
          `import/file?${new URLSearchParams({ ...(upload ? { upload } : {}), name: f.name }).toString()}`,
          f,
        );
        upload = r.upload;
      }
      setSending('Starting the import…');
      const r = await api.post<{ batch: string }>('import/start', {
        upload,
        ...(name.trim() ? { name: name.trim() } : {}),
        choices: {
          ...(depicts.length ? { depicts: depicts.map((d) => d.uid) } : {}),
          ...(outfit ? { outfit: outfit.uid } : {}),
          ...(period.trim() ? { period: period.trim() } : {}),
          authority,
          ...(alsoHeld ? { alsoHeld: true } : {}),
          ...(artist.trim() ? { artist: [artist.trim()] } : {}),
          ...(source.trim() ? { source: source.trim() } : {}),
        },
      });
      setBatch(r.batch);
    } catch (e) {
      setProblem(said(e));
      if (closed.current) toast('error', `The import did not start: ${said(e)}`);
      if (upload) void api.post('import/discard', { upload }).catch(() => undefined);
    } finally {
      setSending(null);
    }
  };
  const s = status.data;
  return (
    <div
      ref={box}
      className="lightbox"
      role="dialog"
      aria-modal="true"
      aria-label="Import art"
      tabIndex={-1}
      onKeyDown={onKey}
      data-testid="import-dialog"
    >
      <div className="import-dialog card">
        <h2>Import art</h2>
        {!batch ? (
          <>
            <div
              className={`drop-zone ${over ? 'drop-over' : ''}`}
              onDragOver={(e: DragEvent) => {
                e.preventDefault();
                setOver(true);
              }}
              onDragLeave={() => setOver(false)}
              onDrop={(e: DragEvent) => {
                e.preventDefault();
                setOver(false);
                add(e.dataTransfer.files);
              }}
            >
              <p>Drop images or a ZIP here, or</p>
              <label className="button">
                Choose files
                <input
                  type="file"
                  multiple
                  accept="image/*,.zip,application/zip"
                  className="visually-hidden"
                  onChange={(e) => add(e.target.files)}
                />
              </label>
              {files.length > 0 && (
                <p className="small-text">
                  {files.length} file{files.length === 1 ? '' : 's'}:{' '}
                  {files
                    .slice(0, 8)
                    .map((f) => f.name)
                    .join(', ')}
                  {files.length > 8 ? '…' : ''}{' '}
                  <button type="button" className="link-button" onClick={() => setFiles([])}>
                    Clear
                  </button>
                </p>
              )}
            </div>
            <fieldset>
              <legend>The batch’s choices</legend>
              <p className="small-text">
                Depicts:{' '}
                {depicts.map((d) => (
                  <span key={d.uid} className="picked">
                    {d.name}{' '}
                    <button
                      type="button"
                      className="link-button"
                      aria-label={`Not ${d.name}`}
                      onClick={() => setDepicts(depicts.filter((x) => x.uid !== d.uid))}
                    >
                      ×
                    </button>{' '}
                  </span>
                ))}
                <EntityPicker
                  label="Add what they depict"
                  value={null}
                  onChange={(c) => c && !depicts.some((d) => d.uid === c.uid) && setDepicts([...depicts, c])}
                />
              </p>
              <p className="small-text">
                Outfit:{' '}
                <EntityPicker
                  label="Their outfit"
                  types={['outfit']}
                  value={outfit}
                  onChange={(c) => setOutfit(c)}
                />
              </p>
              <label className="small-text">
                Period{' '}
                <input value={period} onChange={(e) => setPeriod(e.target.value)} placeholder="optional" />
              </label>
              <label className="small-text">
                Authority{' '}
                <select value={authority} onChange={(e) => setAuthority(e.target.value as Authority)}>
                  {AUTHORITIES.filter((a) => a.key !== 'retired').map((a) => (
                    <option key={a.key} value={a.key}>
                      {a.label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="small-text">
                Artist{' '}
                <input
                  value={artist}
                  onChange={(e) => setArtist(e.target.value)}
                  placeholder="optional, as the artist gives it"
                />
              </label>
              <label className="small-text">
                Source{' '}
                <input
                  value={source}
                  onChange={(e) => setSource(e.target.value)}
                  placeholder="optional, a public link or where they came from"
                />
              </label>
              <label className="small-text">
                <input type="checkbox" checked={alsoHeld} onChange={(e) => setAlsoHeld(e.target.checked)} />{' '}
                Also apply these to images already held
              </label>
              <label className="small-text">
                Batch name{' '}
                <input value={name} onChange={(e) => setName(e.target.value)} placeholder="optional" />
              </label>
            </fieldset>
            {sending && (
              <p className="small-text" role="status">
                {sending}
              </p>
            )}
            {problem && (
              <p className="note note-bad small-text" role="alert">
                {problem}
              </p>
            )}
            <div className="row">
              <button
                type="button"
                className="primary"
                disabled={!files.length || !!sending}
                onClick={() => void start()}
              >
                Import {files.length || ''}
              </button>
              <button type="button" onClick={onClose} disabled={!!sending}>
                Cancel
              </button>
            </div>
          </>
        ) : !s ? (
          <Loading />
        ) : (
          <div data-testid="import-status">
            <p>
              <strong>{s.name}</strong> · {s.state === 'running' ? 'importing' : s.state}
              {s.progress && (
                <span className="muted small-text">
                  {' '}
                  ({s.progress.phase}: {s.progress.done} of {s.progress.total})
                </span>
              )}
            </p>
            {s.report && (
              <div className="small-text">
                {s.report.error && (
                  <p className="note note-bad" role="alert">
                    {s.report.error}
                  </p>
                )}
                <p>
                  {s.report.created.length} new image{s.report.created.length === 1 ? '' : 's'} from{' '}
                  {s.report.files} file
                  {s.report.files === 1 ? '' : 's'}
                  {s.report.revision ? ', in one revision on Review.' : '.'}
                </p>
                {s.report.held.length > 0 && (
                  <>
                    <p>Already held ({s.report.held.length}):</p>
                    <ul className="plain-list">
                      {s.report.held.map((h) => (
                        <li key={`${h.file}-${h.image}`}>
                          {h.file} is <WLink href={`/w/${h.image}/image`}>{h.name}</WLink>
                          {h.applied ? ' (the choices applied)' : ''}
                        </li>
                      ))}
                    </ul>
                  </>
                )}
                {s.report.duplicates.length > 0 && (
                  <p>
                    The same file twice in the batch:{' '}
                    {s.report.duplicates.map((d) => `${d.file} (as ${d.sameAs})`).join(', ')}
                  </p>
                )}
                {s.report.removed.length > 0 && (
                  <p>
                    Held once, since removed (not made again):{' '}
                    {s.report.removed.map((d) => d.file).join(', ')}
                  </p>
                )}
                {(s.report.binned?.length ?? 0) > 0 && (
                  <p data-testid="import-in-bin">
                    In the bin, waiting to be deleted for good (not made again; take it out of the bin to keep
                    it): {s.report.binned!.map((d) => `${d.file} (${d.name})`).join(', ')}
                  </p>
                )}
                {s.report.skipped.length > 0 && (
                  <>
                    <p>Skipped ({s.report.skipped.length}):</p>
                    <ul className="plain-list">
                      {s.report.skipped.map((k) => (
                        <li key={k.file}>
                          {k.file}: {k.reason}
                        </li>
                      ))}
                    </ul>
                  </>
                )}
              </div>
            )}
            <div className="row">
              <button type="button" onClick={onClose}>
                {s.state === 'running' ? 'Close (it carries on)' : 'Close'}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function BatchProgress({ batch }: { batch: Batch }) {
  const r = useLiveApi<{ progress: { phase: string; done: number; total: number } | null }>(
    '/wiki/gallery/import/batch?uid=' + batch.uid,
    (s) => includes(s.progress, batch.uid),
  );
  const p = r.data?.progress;
  return (
    <p role="status">
      Importing {batch.name}
      {p && (
        <>
          {' '}
          · {p.phase} · {p.done} of {p.total} <progress max={Math.max(1, p.total)} value={p.done} />
        </>
      )}
    </p>
  );
}

export function GalleryPage() {
  useTabTitle('Gallery');
  const { query, path, navigate } = useRoute();
  const info = useReaderInfo();
  const filter = {
    authority: query.get('authority') ?? '',
    depicts: query.get('depicts') ?? '',
    outfit: query.get('outfit') ?? '',
    period: query.get('period') ?? '',
    batch: query.get('batch') ?? '',
    unidentified: query.get('unidentified') === '1',
    // FB-148: by artist, or those with no artist recorded.
    artist: query.get('artist') ?? '',
    noArtist: query.get('noArtist') === '1',
  };
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(filter)) if (v) qs.set(k, v === true ? '1' : String(v));
  const [after, setAfter] = useState<number[]>([]);
  const base = `list?${qs.toString()}`;
  const r = useGalleryRead<ListData>(`${base}${after.length ? `&after=${after[after.length - 1]}` : ''}`);
  const root = useRef<HTMLDivElement>(null);
  useListPlace(base, root, r.data);
  const [selected, setSelected] = useState<string[]>([]);
  const last = useRef<number | null>(null);
  const [current, choose] = useState<string | null>(null);
  const setOpen = (index: number | null) => choose(index === null ? null : (images[index]?.uid ?? null));
  const [importing, setImporting] = useState(false);
  const [depName, setDepName] = useState<Picked | null>(null);
  const [outName, setOutName] = useState<Picked | null>(null);
  useEffect(() => {
    setSelected([]);
    last.current = null;
  }, [base, after.length]);
  const set = (k: string, v: string | null) => {
    const q = new URLSearchParams(window.location.search);
    if (v) q.set(k, v);
    else q.delete(k);
    setAfter([]);
    const s = q.toString();
    navigate(`${path}${s ? `?${s}` : ''}`);
  };
  const images = r.data?.images ?? [];
  const pick = (e: MouseEvent, i: number) => {
    const uid = images[i]!.uid;
    if (e.shiftKey && last.current !== null) {
      const [a, b] = [Math.min(last.current, i), Math.max(last.current, i)];
      const range = images.slice(a, b + 1).map((t) => t.uid);
      setSelected((s) => [...new Set([...s, ...range])]);
    } else setSelected((s) => (s.includes(uid) ? s.filter((x) => x !== uid) : [...s, uid]));
    last.current = i;
  };
  const writable = (r.data?.writable ?? false) && info?.writable !== false;
  const inBin = query.get('view') === 'bin';
  const shownAuthority =
    filter.authority ||
    (filter.unidentified ||
    filter.batch ||
    filter.depicts ||
    filter.outfit ||
    filter.artist ||
    filter.noArtist
      ? 'all'
      : 'unreviewed');
  return (
    <div ref={root} className="gallery-page" data-testid="gallery-page">
      <div className="row gallery-head">
        <h1>Gallery</h1>
        {r.data && (
          <button
            type="button"
            className={shownAuthority === 'unreviewed' ? 'on' : ''}
            onClick={() => navigate(path)}
            data-testid="unreviewed-count"
          >
            Unreviewed: {r.data.unreviewed}
          </button>
        )}
        {writable && (
          <button type="button" className="primary" onClick={() => setImporting(true)}>
            Import
          </button>
        )}
        <button
          type="button"
          className={inBin ? 'on' : ''}
          aria-pressed={inBin}
          onClick={() => navigate(inBin ? path : `${path}?view=bin`)}
          data-testid="gallery-bin"
        >
          Bin
        </button>
      </div>
      {inBin ? (
        <BinView />
      ) : (
        <>
          <form
            className="row small-text gallery-filters"
            aria-label="Filters"
            onSubmit={(e) => e.preventDefault()}
          >
            <label>
              Authority{' '}
              <select value={shownAuthority} onChange={(e) => set('authority', e.target.value)}>
                {AUTHORITIES.map((a) => (
                  <option key={a.key} value={a.key}>
                    {a.label}
                  </option>
                ))}
                <option value="all">All</option>
              </select>
            </label>
            <span>
              Depicts{' '}
              {filter.depicts ? (
                <span className="picked">
                  <strong>{depName?.uid === filter.depicts ? depName.name : filter.depicts}</strong>{' '}
                  <button type="button" className="link-button" onClick={() => set('depicts', null)}>
                    Clear
                  </button>
                </span>
              ) : (
                <EntityPicker
                  label="Filter by what they depict"
                  value={null}
                  onChange={(c) => {
                    if (!c) return;
                    setDepName(c);
                    set('depicts', c.uid);
                  }}
                />
              )}
            </span>
            <span>
              Outfit{' '}
              {filter.outfit ? (
                <span className="picked">
                  <strong>{outName?.uid === filter.outfit ? outName.name : filter.outfit}</strong>{' '}
                  <button type="button" className="link-button" onClick={() => set('outfit', null)}>
                    Clear
                  </button>
                </span>
              ) : (
                <EntityPicker
                  label="Filter by outfit"
                  types={['outfit']}
                  value={null}
                  onChange={(c) => {
                    if (!c) return;
                    setOutName(c);
                    set('outfit', c.uid);
                  }}
                />
              )}
            </span>
            <label>
              Period{' '}
              <input
                defaultValue={filter.period}
                key={filter.period}
                placeholder="any"
                onKeyDown={(e) => {
                  if (e.key === 'Enter') set('period', e.currentTarget.value.trim() || null);
                }}
                onBlur={(e) =>
                  e.currentTarget.value.trim() !== filter.period &&
                  set('period', e.currentTarget.value.trim() || null)
                }
              />
            </label>
            <label>
              Batch{' '}
              <select value={filter.batch} onChange={(e) => set('batch', e.target.value || null)}>
                <option value="">Any</option>
                {(r.data?.batches ?? []).map((b) => (
                  <option key={b.uid} value={b.uid}>
                    {b.name} ({b.count}
                    {b.state === 'running' ? ', importing' : b.state === 'done' ? '' : `, ${b.state}`})
                  </option>
                ))}
              </select>
            </label>
            <label>
              <input
                type="checkbox"
                checked={filter.unidentified}
                onChange={(e) => set('unidentified', e.target.checked ? '1' : null)}
              />{' '}
              Unidentified (depicts nothing)
            </label>
            <label>
              Artist{' '}
              <select
                value={filter.noArtist ? '\u0000none' : filter.artist}
                data-testid="artist-filter"
                onChange={(e) => {
                  const v = e.target.value;
                  const q = new URLSearchParams(window.location.search);
                  q.delete('artist');
                  q.delete('noArtist');
                  if (v === '\u0000none') q.set('noArtist', '1');
                  else if (v) q.set('artist', v);
                  setAfter([]);
                  const s = q.toString();
                  navigate(`${path}${s ? `?${s}` : ''}`);
                }}
              >
                <option value="">Any</option>
                <option value={'\u0000none'}>No artist recorded</option>
                {filter.artist && !(r.data?.artists ?? []).some((a) => a.name === filter.artist) && (
                  <option value={filter.artist}>{filter.artist}</option>
                )}
                {(r.data?.artists ?? []).map((a) => (
                  <option key={a.name} value={a.name}>
                    {isUnknown(a.name) ? 'Artist unknown' : a.name} ({a.count})
                  </option>
                ))}
              </select>
            </label>
          </form>
          {!importing &&
            r.data?.batches
              .filter((b) => b.state === 'running')
              .map((b) => <BatchProgress key={b.uid} batch={b} />)}
          <RefreshError of={r} />
          {r.error && r.data === undefined ? (
            <ErrorNote error={r.error} onRetry={r.reload} />
          ) : !r.data ? (
            <Loading />
          ) : (
            <>
              <div className="row small-text">
                <span className="muted">
                  {r.data.total} image{r.data.total === 1 ? '' : 's'}
                </span>
                {writable && images.length > 0 && (
                  <>
                    <button type="button" onClick={() => setSelected(images.map((t) => t.uid))}>
                      Select all {images.length}
                    </button>
                    {selected.length > 0 && (
                      <button type="button" onClick={() => setSelected([])}>
                        Clear the selection
                      </button>
                    )}
                    <span className="muted">
                      Click to select, shift-click for a range; keys 1–5 set the authority.
                    </span>
                  </>
                )}
              </div>
              {writable && selected.length > 0 && (
                <BulkBar selected={selected} onDone={() => setSelected([])} />
              )}
              {images.length === 0 ? (
                <Empty>
                  {shownAuthority === 'unreviewed'
                    ? 'Nothing waits for review.'
                    : 'No image matches these filters.'}
                </Empty>
              ) : (
                <ul className="gallery-grid" aria-label="Images" aria-multiselectable={writable}>
                  {images.map((t, i) => (
                    <li key={t.uid} data-live-row={t.uid}>
                      <figure className={`gallery-tile ${selected.includes(t.uid) ? 'tile-selected' : ''}`}>
                        <TileLink
                          t={t}
                          label={writable ? `Select ${t.name}` : `View ${t.name}`}
                          {...(writable ? { pressed: selected.includes(t.uid) } : {})}
                          onOpen={(e) => (writable ? pick(e, i) : setOpen(i))}
                        />
                        <figcaption className="small-text">
                          <span className="gallery-name">{t.name}</span>{' '}
                          <span className="muted">
                            · {AUTHORITIES.find((a) => a.key === t.authority)?.short}
                          </span>{' '}
                          <button type="button" className="link-button" onClick={() => setOpen(i)}>
                            View
                          </button>{' '}
                          <WLink href={`${t.href}/image`}>Page</WLink>
                          <ArtCredit artists={t.artists} />
                        </figcaption>
                      </figure>
                    </li>
                  ))}
                </ul>
              )}
              <div className="row">
                {after.length > 0 && (
                  <button type="button" onClick={() => setAfter(after.slice(0, -1))}>
                    ← Earlier
                  </button>
                )}
                {r.data.next !== null && (
                  <button type="button" onClick={() => setAfter([...after, r.data!.next!])}>
                    Later →
                  </button>
                )}
              </div>
            </>
          )}
        </>
      )}
      {current && images.length > 0 && (
        <Lightbox
          images={images}
          index={images.findIndex((t) => t.uid === current)}
          onIndex={setOpen}
          onClose={() => setOpen(null)}
        />
      )}
      {importing && (
        <ImportDialog
          onClose={() => {
            setImporting(false);
            r.reload();
          }}
        />
      )}
    </div>
  );
}
