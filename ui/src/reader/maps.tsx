/**
 * W5c.1 (ADR 0142): maps in the reader, outside the viewer itself (which is its own chunk, `map-viewer.tsx`):
 *
 * - `/w/maps`: every map, nested by the places they depict (a map of a place within another mapped place sits under it).
 * - The entity sidebar's Maps section: its own maps ("Open the map of Ranalore") and the maps it is shown on.
 * - W5c.2 (ADR 0143): the owner's "New map" (its form is in the editor's chunk).
 */
import { lazy, useState } from 'react';
import { Loading, RefreshError, Part } from '../components';
import { useLiveRead, includes, touches } from './live';
import { useReaderInfo, useTabTitle, WLink, type ReaderDate } from './common';
import { SideSection } from './side';

/** The viewer and its drawing, in their own chunk: no other page loads them. */
export const MapViewer = lazy(() => import('./map-viewer').then((m) => ({ default: m.MapViewer })));
export const NewMapForm = lazy(() => import('./map-editor').then((m) => ({ default: m.NewMapForm })));

export function MapPage({ uid }: { uid: string }) {
  return (
    <Part fallback={<Loading />}>
      <MapViewer key={uid} uid={uid} />
    </Part>
  );
}

export interface MapListItem {
  uid: string;
  name: string;
  href: string;
  places: { uid: string; name: string; href: string }[];
  features: number;
  maps: MapListItem[];
}

export function PlaceLinks({ places }: { places: MapListItem['places'] }) {
  return (
    <>
      {places.map((p, i) => (
        <span key={p.uid}>
          {i ? ', ' : ''}
          <WLink href={p.href}>{p.name}</WLink>
        </span>
      ))}
    </>
  );
}

function MapList({ items, depth }: { items: MapListItem[]; depth: number }) {
  return (
    <ul className={depth ? 'map-list map-list-nested' : 'map-list'}>
      {items.map((m) => (
        <li key={m.uid}>
          <WLink href={m.href}>{m.name}</WLink>
          <span className="muted small-text">
            {m.places.length ? (
              <>
                {' '}
                · of <PlaceLinks places={m.places} />
              </>
            ) : null}{' '}
            · {m.features} feature{m.features === 1 ? '' : 's'}
          </span>
          {m.maps.length > 0 && <MapList items={m.maps} depth={depth + 1} />}
        </li>
      ))}
    </ul>
  );
}

/** `/w/maps`: every map, nested by place. */
export function MapsView() {
  const r = useLiveRead<{ date: ReaderDate; maps: MapListItem[]; total: number }>('maps', (s, d) => {
    if (s.maps) return true;
    const ids = new Set<string>();
    function visit(items: MapListItem[]) {
      for (const m of items) {
        ids.add(m.uid);
        for (const p of m.places) ids.add(p.uid);
        visit(m.maps);
      }
    }
    if (d) visit(d.maps);
    return touches(ids, s.names, s.renamed, s.pages);
  });
  const info = useReaderInfo();
  const [making, setMaking] = useState(false);
  useTabTitle(r.data ? 'Maps' : undefined);
  if (r.error && r.data === undefined)
    return (
      <p className="note note-bad" role="alert">
        {r.error.message}
      </p>
    );
  if (!r.data) return <Loading />;
  return (
    <section aria-labelledby="maps-h">
      <h1 id="maps-h">Maps</h1>
      <RefreshError of={r} />
      {info?.writable &&
        (making ? (
          <Part fallback={<Loading />}>
            <NewMapForm onCancel={() => setMaking(false)} />
          </Part>
        ) : (
          <p>
            <button type="button" className="small" onClick={() => setMaking(true)}>
              New map…
            </button>
          </p>
        ))}
      {r.data.total === 0 ? (
        <p className="muted">The wiki has no maps yet.</p>
      ) : (
        <>
          <p className="muted small-text">
            {r.data.total} map{r.data.total === 1 ? '' : 's'}, nested by the places they show.
          </p>
          <MapList items={r.data.maps} depth={0} />
        </>
      )}
    </section>
  );
}

interface MapsOf {
  own: { uid: string; name: string; href: string }[];
  shownOn: {
    uid: string;
    name: string;
    href: string;
    features: { uid: string; name: string; type: string; truth: string; hidden: boolean }[];
  }[];
}

/** The entity sidebar's Maps section (nothing when it is on no map). */
export function MapsSection({ entity, name, index }: { entity: string; name: string; index: number }) {
  const r = useLiveRead<MapsOf>(
    'maps-of?ref=' + entity,
    (s, d) =>
      !!s.maps &&
      (includes(s.pages, entity) || (!!d && [...d.own, ...d.shownOn].some((m) => includes(s.maps, m.uid)))),
  );
  const d = r.data;
  if (!d || (d.own.length === 0 && d.shownOn.length === 0)) return null;
  const count = d.own.length + d.shownOn.filter((m) => !d.own.some((o) => o.uid === m.uid)).length;
  // R1.1 (ADR 0151): a folding section of the sidebar, counted.
  return (
    <SideSection id="maps" title="Maps" count={count} index={index} testId="sidebar-maps">
      <ul className="plain-list">
        {d.own.map((m) => (
          <li key={m.uid}>
            <WLink href={m.href}>{d.own.length === 1 ? `Open the map of ${name}` : m.name}</WLink>
          </li>
        ))}
        {d.shownOn
          .filter((m) => !d.own.some((o) => o.uid === m.uid))
          .map((m) => {
            const shown = m.features.filter((f) => !f.hidden);
            const first = shown.find((f) => f.truth !== 'false') ?? shown[0];
            return (
              <li key={m.uid}>
                <span className="muted small-text">Shown on </span>
                <WLink href={m.href} {...(first ? { extra: { feature: first.uid } } : {})}>
                  {m.name}
                </WLink>
                {shown.length > 0 && shown.every((f) => f.truth === 'false') && (
                  <span className="muted small-text"> (not at this date)</span>
                )}
              </li>
            );
          })}
      </ul>
    </SideSection>
  );
}
