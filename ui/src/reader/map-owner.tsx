/**
 * R2.1 (ADR 0152, part 5): the owner's ⋯ menu on a map's page, shown only on a writable page. Each change is one owner
 * revision made with the map's version (refused plainly if the map changed since the page read it), on Wiki review
 * with Revert.
 *
 * - Rename…: the same dated rename the entity pages use.
 * - What it shows…: the map's place (the region it is attached to), with the entity picker.
 * - Base image…: another image from the Gallery, or one uploaded; the features stay over the same part of the picture,
 *   and a new image of a different shape is warned about before saving.
 * - Painted images…: replace or remove each (adding one stays in the map's editor). The art stays in the Gallery.
 * - Delete…: the entity delete dialog, which lists the map's features and what refers to it.
 *
 * The scale and the speeds were already the owner's to edit (W5c.1), in the map's side panel.
 */
import { lazy, Suspense, useEffect, useState, type FormEvent } from 'react';
import { useProjectApi } from '../project';
import type { Saved } from './editable';
import { EntityPicker } from './facts';
import { useArtUpload } from './map-editor';
import type { MapData } from './map-viewer';
import { Dialog, OwnerMenu, said, useOwnerApi } from './owner';

const RenameForm = lazy(() => import('./facts').then((m) => ({ default: m.RenameForm })));
const DeleteEntityDialog = lazy(() =>
  import('./owner-dialogs').then((m) => ({ default: m.DeleteEntityDialog })),
);

interface Named {
  uid: string;
  name: string;
}

interface ArtPreview {
  role: 'base' | 'painted';
  from: Named & { width: number; height: number };
  to: Named & { width: number; height: number };
  sameShape: boolean;
  features: number;
  words: string;
  warning?: string;
}

type Open =
  | { kind: 'rename' }
  | { kind: 'place' }
  | { kind: 'art'; painted?: number }
  | { kind: 'painted' }
  | { kind: 'delete' };

const loading = <p className="muted small-text">Opening…</p>;

export function MapOwnerMenu({
  data,
  onChanged,
  onDeleted,
}: {
  data: MapData;
  /** After a change: what the server said (shown on the page), then the map is read again. */
  onChanged: (message: string) => void;
  onDeleted: () => void;
}) {
  const [open, setOpen] = useState<Open | null>(null);
  const close = () => setOpen(null);
  const done = (message: string) => {
    setOpen(null);
    onChanged(message);
  };
  return (
    <>
      <OwnerMenu
        label={`Options for the map ${data.name}`}
        testid="map-menu"
        className="entity-owner"
        items={[
          { label: 'Rename…', onChoose: () => setOpen({ kind: 'rename' }), testid: 'map-rename' },
          { label: 'What it shows…', onChoose: () => setOpen({ kind: 'place' }), testid: 'map-place' },
          { label: 'Base image…', onChoose: () => setOpen({ kind: 'art' }), testid: 'map-art' },
          {
            label: 'Painted images…',
            onChoose: () => setOpen({ kind: 'painted' }),
            disabled: data.painted.length === 0,
            testid: 'map-painted',
          },
          {
            label: 'Delete…',
            onChoose: () => setOpen({ kind: 'delete' }),
            danger: true,
            testid: 'map-delete',
          },
        ]}
      />
      {open?.kind === 'rename' && (
        <Dialog label={`Rename ${data.name}`} onClose={close} testid="map-rename-dialog">
          <Suspense fallback={loading}>
            <RenameForm
              entity={data.uid}
              name={data.name}
              onDone={(s: Saved | null) => (s ? done(s.message) : close())}
            />
          </Suspense>
        </Dialog>
      )}
      {open?.kind === 'place' && <PlaceDialog data={data} onClose={close} onDone={done} />}
      {open?.kind === 'art' && (
        <ArtDialog
          data={data}
          {...(open.painted !== undefined ? { painted: open.painted } : {})}
          onClose={close}
          onDone={done}
        />
      )}
      {open?.kind === 'painted' && (
        <PaintedDialog
          data={data}
          onClose={close}
          onDone={done}
          onReplace={(i) => setOpen({ kind: 'art', painted: i })}
        />
      )}
      {open?.kind === 'delete' && (
        <Suspense fallback={loading}>
          <DeleteEntityDialog entity={data.uid} name={data.name} onClose={close} onDeleted={onDeleted} />
        </Suspense>
      )}
    </>
  );
}

/** What the map shows: its place, with the entity picker (or none). */
function PlaceDialog({
  data,
  onClose,
  onDone,
}: {
  data: MapData;
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const api = useProjectApi();
  const [place, setPlace] = useState<Named | null>(
    data.place ? { uid: data.place.uid, name: data.place.name } : null,
  );
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const r = await api.post<{ message: string }>('/wiki/edit/map/save', {
        map: data.uid,
        changes: [{ op: 'place', version: data.version, place: place?.uid ?? null }],
        summary: place
          ? `The map “${data.name}” shows ${place.name}`
          : `The map “${data.name}” is no longer attached to a place`,
      });
      onDone(r.message);
    } catch (err) {
      setProblem(said(err));
      setBusy(false);
    }
  };
  const same = (place?.uid ?? null) === (data.place?.uid ?? null);
  return (
    <Dialog label={`What ${data.name} shows`} onClose={onClose} testid="map-place-dialog">
      <form onSubmit={(e) => void submit(e)}>
        <h3>What {data.name} shows</h3>
        <p className="muted small-text">
          The place (or region) the map is of: its page lists the map, and the map says “The map of …”.
        </p>
        <EntityPicker label="The place" value={place} onChange={setPlace} />
        {place && (
          <p>
            <button type="button" className="link-button small-text" onClick={() => setPlace(null)}>
              Attach it to no place
            </button>
          </p>
        )}
        {problem && (
          <p className="note note-bad" role="alert">
            {problem}
          </p>
        )}
        <p className="row">
          <button type="submit" className="primary" disabled={busy || same}>
            {busy ? 'Saving…' : 'Save'}
          </button>
          <button type="button" onClick={onClose}>
            Cancel
          </button>
        </p>
      </form>
    </Dialog>
  );
}

/** A new base image (or painted image `painted`): chosen in the Gallery or uploaded, previewed, then saved. */
function ArtDialog({
  data,
  painted,
  onClose,
  onDone,
}: {
  data: MapData;
  painted?: number;
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const api = useOwnerApi();
  const [image, setImage] = useState<Named | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [preview, setPreview] = useState<ArtPreview | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const upload = useArtUpload(setStatus);
  const what =
    painted === undefined
      ? `the base image of ${data.name}`
      : `the painted image “${data.painted[painted]?.title ?? ''}”`;
  const at = painted === undefined ? '' : `&painted=${painted}`;
  useEffect(() => {
    if (!image) return setPreview(null);
    let live = true;
    setProblem(null);
    api
      .get<ArtPreview>(
        `map/art?map=${encodeURIComponent(data.uid)}&image=${encodeURIComponent(image.uid)}${at}`,
      )
      .then(
        (p) => live && setPreview(p),
        (e: unknown) => live && (setPreview(null), setProblem(said(e))),
      );
    return () => {
      live = false;
    };
    // The API object is rebuilt each render; the preview depends on the map and the image chosen.
  }, [data.uid, image?.uid, at]);
  const bringIn = async () => {
    if (!file) return;
    setBusy(true);
    setProblem(null);
    try {
      const uid = await upload(file);
      setImage({ uid, name: file.name });
      setFile(null);
    } catch (err) {
      setProblem(said(err));
    } finally {
      setBusy(false);
      setStatus(null);
    }
  };
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!preview || !image) return;
    setBusy(true);
    try {
      const r = await api.post<{ message: string }>('map/art', {
        map: data.uid,
        version: data.version,
        image: image.uid,
        ...(painted !== undefined ? { painted } : {}),
      });
      onDone(r.message);
    } catch (err) {
      setProblem(said(err));
      setBusy(false);
    }
  };
  return (
    <Dialog label={`Replace ${what}`} onClose={onClose} testid="map-art-dialog" wide>
      <form onSubmit={(e) => void submit(e)}>
        <h3>Replace {what}</h3>
        <p className="muted small-text">
          {painted === undefined
            ? 'The features stay over the same part of the picture; if the new image is a different shape, you’ll be told before saving. The old image stays in the Gallery.'
            : 'It keeps its title and period, and the features do not move. The old image stays in the Gallery.'}
        </p>
        <EntityPicker
          label="The new image (from the Gallery)"
          types={['image']}
          value={image}
          onChange={(c) => {
            setImage(c);
            if (c) setFile(null);
          }}
        />
        <p>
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
          </label>{' '}
          {file && (
            <button type="button" className="small" disabled={busy} onClick={() => void bringIn()}>
              Bring it into the Gallery
            </button>
          )}
        </p>
        {status && (
          <p className="muted small-text" role="status">
            {status}
          </p>
        )}
        {preview && (
          <>
            <p role="status" data-testid="map-art-words">
              {preview.words}
            </p>
            {preview.warning && (
              <p className="note note-warn" role="alert" data-testid="map-art-warning">
                {preview.warning}
              </p>
            )}
          </>
        )}
        {problem && (
          <p className="note note-bad" role="alert">
            {problem}
          </p>
        )}
        <p className="row">
          <button type="submit" className="primary" disabled={busy || !preview} data-testid="map-art-save">
            {busy ? 'Saving…' : preview?.warning ? 'Replace it anyway' : 'Replace it'}
          </button>
          <button type="button" onClick={onClose}>
            Cancel
          </button>
        </p>
      </form>
    </Dialog>
  );
}

/** The map's painted images, each with Replace… and Remove. */
function PaintedDialog({
  data,
  onClose,
  onDone,
  onReplace,
}: {
  data: MapData;
  onClose: () => void;
  onDone: (message: string) => void;
  onReplace: (index: number) => void;
}) {
  const api = useOwnerApi();
  const [removing, setRemoving] = useState<number | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const remove = async (i: number) => {
    setBusy(true);
    try {
      const r = await api.post<{ message: string }>('map/painted/remove', {
        map: data.uid,
        version: data.version,
        painted: i,
      });
      onDone(r.message);
    } catch (err) {
      setProblem(said(err));
      setBusy(false);
    }
  };
  return (
    <Dialog label={`The painted images of ${data.name}`} onClose={onClose} testid="map-painted-dialog">
      <h3>The painted images of {data.name}</h3>
      <p className="muted small-text">
        Each is shown instead of the base image during its period. A new one is added in the map’s editor. An
        image taken off the map stays in the Gallery.
      </p>
      <ul className="plain-list">
        {data.painted.map((p, i) => (
          <li key={`${p.uid}-${i}`} data-testid="map-painted-item">
            <strong>{p.title}</strong>{' '}
            <span className="muted small-text">
              {p.start ?? '?'}
              {' – '}
              {p.end ?? 'open'} · {p.name}
            </span>{' '}
            {removing === i ? (
              <>
                <span>Take it off the map?</span>{' '}
                <button type="button" className="small danger" disabled={busy} onClick={() => void remove(i)}>
                  Remove it
                </button>{' '}
                <button type="button" className="small" onClick={() => setRemoving(null)}>
                  Keep it
                </button>
              </>
            ) : (
              <>
                <button type="button" className="small" onClick={() => onReplace(i)}>
                  Replace…
                </button>{' '}
                <button type="button" className="small" onClick={() => setRemoving(i)}>
                  Remove…
                </button>
              </>
            )}
          </li>
        ))}
      </ul>
      {problem && (
        <p className="note note-bad" role="alert">
          {problem}
        </p>
      )}
      <p className="row">
        <button type="button" onClick={onClose}>
          Close
        </button>
      </p>
    </Dialog>
  );
}
