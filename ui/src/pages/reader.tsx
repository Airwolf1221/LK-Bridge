/**
 * W4a (ADR 0119): the wiki's reading view, at `/ui/w/…`: a surface of its own inside the dashboard (same sign-in), with
 * a reader's layout and no admin sidebar, built for comfortable reading on a desktop and a phone.
 *
 * - It reads the wiki (W4f: there is one; the trial is gone). The browser tab names the page: an entity's name as of the
 *   reader's date, "Search", "Gallery", a collection's title, each followed by the wiki's own name; the home is the
 *   wiki's name alone.
 * - One date control in the header, in the world's calendar, defaulting to the world's present; it says back what it
 *   understood and gives a clear message for a date it cannot read. The date (`asOf`) is part of the address, carried
 *   from page to page, so a shared link keeps it.
 * - Addresses: `/w/<entity address>` (its uid, a former name or address too), `/w/<address>/<document or view>`,
 *   `/w/doc/<document>`, `/w/story/<story>` (W4b.1), `/w/search`, `/w/browse`, `/w/geography`, `/w/documents`, `/w/chronology`, `/w/gallery` (W5a.2), `/w/types` (W4f), `/w/timelines`, `/w/timelines/<slug>` and `/w/timeline` (W5b.1), `/w/maps` and
 *   `/w/map/<map>` (W5c.1, ADR 0142: the viewer in its own chunk); `#b_…` reaches a block. W4c.2: `/w/new` (`?name=&type=`) makes an entity, where the wiki is writable.
 */
import { lazy, useEffect, useRef, useState, type FormEvent } from 'react';
import { ApiError } from '../api';
import { ErrorNote, Loading, RefreshError, Part } from '../components';
import { Link, useRoute } from '../router';
import { useProject, useProjectApi } from '../project';
import { ReaderInfo, useGo, useReadApi, useReaderParams, WLink, type InfoData } from '../reader/common';
import { LiveReader } from '../reader/live';
import { useReaderCacheEvents } from '../reader/cache';
import { LinkPreviews } from '../reader/preview';
import { MeasureProvider, useMeasure } from '../reader/measure';
import { EntityView, WikiDocumentView } from '../reader/entity';
import { CollectionsView, CollectionView } from '../reader/collections';
import { StoryView } from '../reader/story';
import { MapPage, MapsView } from '../reader/maps';
import {
  BrowseView,
  ChronologyView,
  DocumentsView,
  GeographyView,
  ReaderHome,
  SearchView,
} from '../reader/finding';

/** W4c.2: "New" is a form of the owner's, in the forms' own chunk. */
const NewEntityPage = lazy(() => import('../reader/facts').then((m) => ({ default: m.NewEntityPage })));
/** W5a.2 (ADR 0134): the wiki-wide Gallery, in the gallery's own chunk. */
const GalleryPage = lazy(() => import('../reader/gallery').then((m) => ({ default: m.GalleryPage })));
/** W5b.1 (ADR 0140): timelines, in their own chunk. */
const TimelinesPage = lazy(() => import('../reader/timeline').then((m) => ({ default: m.TimelinesPage })));
const NewTimelinePage = lazy(() =>
  import('../reader/timeline').then((m) => ({ default: m.NewTimelinePage })),
);
const SavedTimelinePage = lazy(() =>
  import('../reader/timeline').then((m) => ({ default: m.SavedTimelinePage })),
);
/** UI-3: the measuring bar, in its own chunk, loaded only while measuring. */
const MeasureBar = lazy(() => import('../reader/measure-bar'));

/** UI-3: the bar at the reader's foot while two events are being measured. */
function Measuring() {
  const m = useMeasure();
  if (!m?.from) return null;
  return (
    <Part fallback={null}>
      <MeasureBar />
    </Part>
  );
}

/** W4f (ADR 0135): the Types page, in its own chunk. */
const TypesPage = lazy(() => import('../reader/types').then((m) => ({ default: m.TypesPage })));

function DateControl({ info }: { info: InfoData | undefined }) {
  const { asOf } = useReaderParams();
  const { path, navigate } = useRoute();
  const api = useProjectApi();
  const [text, setText] = useState(asOf ?? '');
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => setText(asOf ?? ''), [asOf]);
  const goTo = (next: string | null) => {
    const q = new URLSearchParams(window.location.search);
    if (next) q.set('asOf', next);
    else q.delete('asOf');
    const s = q.toString();
    navigate(`${path}${s ? `?${s}` : ''}${window.location.hash}`);
  };
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const t = text.trim();
    if (!t) {
      setProblem(null);
      goTo(null);
      return;
    }
    setBusy(true);
    try {
      await api.get(`/wiki/read/info?asOf=${encodeURIComponent(t)}`);
      setProblem(null);
      goTo(t);
    } catch (err) {
      setProblem(err instanceof ApiError ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="date-control" onSubmit={(e) => void submit(e)} aria-label="Reading date">
      <label htmlFor="reader-date">As of</label>
      <input
        id="reader-date"
        value={text}
        placeholder={info?.date.presentText ?? 'the present'}
        onChange={(e) => setText(e.target.value)}
        aria-describedby="reader-date-said"
        aria-invalid={problem ? true : undefined}
        size={14}
      />
      <button type="submit" className="small" disabled={busy}>
        Read
      </button>
      {asOf && (
        <button
          type="button"
          className="small link-button"
          onClick={() => {
            setProblem(null);
            goTo(null);
          }}
        >
          The present
        </button>
      )}
      <span id="reader-date-said" className="date-said" role="status" data-testid="date-said">
        {problem ? (
          <span className="date-problem">{problem}</span>
        ) : info ? (
          <>
            Reading as of <strong>{info.date.text}</strong>
            {info.date.present ? ' (the present)' : ''}
          </>
        ) : null}
      </span>
    </form>
  );
}

function HeaderSearch() {
  const go = useGo();
  const { query, path } = useRoute();
  const [q, setQ] = useState(path === '/w/search' ? (query.get('q') ?? '') : '');
  return (
    <form
      className="header-search"
      role="search"
      onSubmit={(e) => {
        e.preventDefault();
        if (q.trim()) go('/w/search', { q: q.trim() });
      }}
    >
      <label htmlFor="reader-search" className="offscreen">
        Search the wiki
      </label>
      <input
        id="reader-search"
        type="search"
        placeholder="Search"
        value={q}
        onChange={(e) => setQ(e.target.value)}
      />
    </form>
  );
}

function Body() {
  const { path } = useRoute();
  const rest = path.replace(/^\/w\/?/, '');
  const parts = rest
    .split('/')
    .filter(Boolean)
    .map((s) => decodeURIComponent(s));
  const [first, second] = parts;
  if (!first) return <ReaderHome />;
  if (first === 'search') return <SearchView />;
  if (first === 'browse') return <BrowseView />;
  if (first === 'geography') return <GeographyView />;
  if (first === 'documents') return <DocumentsView />;
  if (first === 'chronology') return <ChronologyView />;
  if (first === 'collections') return <CollectionsView />;
  if (first === 'timelines' || first === 'timeline')
    return (
      <Part fallback={<Loading />}>
        {first === 'timelines' && second ? (
          <SavedTimelinePage key={second} slug={second} />
        ) : first === 'timelines' ? (
          <TimelinesPage />
        ) : (
          <NewTimelinePage />
        )}
      </Part>
    );
  if (first === 'gallery')
    return (
      <Part fallback={<Loading />}>
        <GalleryPage />
      </Part>
    );
  if (first === 'types')
    return (
      <Part fallback={<Loading />}>
        <TypesPage />
      </Part>
    );
  if (first === 'maps') return <MapsView />;
  if (first === 'map' && second) return <MapPage uid={second} />;
  if (first === 'collection' && second) return <CollectionView key={second} uid={second} />;
  if (first === 'new')
    return (
      <Part fallback={<Loading />}>
        <NewEntityPage />
      </Part>
    );
  if (first === 'doc' && second) return <WikiDocumentView uid={second} />;
  if (first === 'story' && second) return <StoryView uid={second} />;
  return <EntityView address={first} tab={second ?? null} />;
}

export function ReaderPage() {
  const { ready } = useProject();
  useEffect(() => {
    const previous = history.scrollRestoration;
    history.scrollRestoration = 'manual';
    return () => {
      history.scrollRestoration = previous;
    };
  }, []);
  const info = useReadApi<InfoData>('info');
  // R1.1 (ADR 0151): what the reader kept is dropped whenever a revision is applied or reverted.
  useReaderCacheEvents();
  const { path } = useRoute();
  // W4f: each view names the tab (useTabTitle); until the wiki's info arrives it is "The wiki", and leaving the reader
  // puts the dashboard's own title back.
  useEffect(() => {
    if (!info.data) document.title = 'The wiki';
  }, [info.data]);
  useEffect(() => {
    const was = document.title;
    return () => {
      document.title = was;
    };
  }, []);
  // R1.1 (ADR 0151): pages with a contents column (an entity, a wiki-level document, a story) use the full width.
  const first = path.replace(/^\/w\/?/, '').split('/')[0] ?? '';
  const wide =
    first !== '' &&
    ![
      'search',
      'browse',
      'geography',
      'documents',
      'chronology',
      'collections',
      'collection',
      'timelines',
      'timeline',
      'gallery',
      'types',
      'maps',
      'map',
      'new',
    ].includes(first);
  // The date in the address was refused (a link typed by hand): say so, and read as of the present instead.
  const badDate = info.error?.code === 'WIKI_DATE';
  // W4c.4: the header's height, for what sticks under it (the editor's toolbar); it wraps on a phone.
  const header = useRef<HTMLElement>(null);
  const page = useRef<HTMLDivElement>(null);
  const main = useRef<HTMLElement>(null);
  useEffect(() => {
    const h = header.current;
    if (!h || typeof ResizeObserver !== 'function') return;
    const set = () => page.current?.style.setProperty('--reader-header-h', `${h.offsetHeight}px`);
    set();
    const o = new ResizeObserver(set);
    o.observe(h);
    return () => o.disconnect();
  }, []);
  return (
    <MeasureProvider>
      <LiveReader wiki={info.data?.slug} enabled>
        {(control) => (
          <div ref={page} className="reader">
            <a className="skip" href="#reader-content">
              Skip to content
            </a>
            <header ref={header} className="reader-header">
              <div className="reader-bar">
                <Link to="/" className="reader-back">
                  ← Dashboard
                </Link>
                <WLink href="/w" className="reader-brand">
                  {info.data?.name ?? 'The wiki'}
                </WLink>
                {control}
                <HeaderSearch />
              </div>
              <div className="reader-bar reader-bar-2">
                <DateControl info={info.data} />
                <nav className="reader-nav" aria-label="The wiki">
                  <WLink href="/w/browse" className={path.startsWith('/w/browse') ? 'on' : ''}>
                    Browse
                  </WLink>
                  <WLink href="/w/geography" className={path.startsWith('/w/geography') ? 'on' : ''}>
                    Geography
                  </WLink>
                  <WLink href="/w/documents" className={path.startsWith('/w/documents') ? 'on' : ''}>
                    Documents
                  </WLink>
                  <WLink href="/w/chronology" className={path.startsWith('/w/chronology') ? 'on' : ''}>
                    Chronology
                  </WLink>
                  <WLink href="/w/collections" className={path.startsWith('/w/collection') ? 'on' : ''}>
                    Collections
                  </WLink>
                  <WLink href="/w/timelines" className={path.startsWith('/w/timeline') ? 'on' : ''}>
                    Timelines
                  </WLink>
                  <WLink href="/w/gallery" className={path.startsWith('/w/gallery') ? 'on' : ''}>
                    Gallery
                  </WLink>
                  <WLink href="/w/maps" className={path.startsWith('/w/map') ? 'on' : ''}>
                    Maps
                  </WLink>
                  <WLink href="/w/types" className={path.startsWith('/w/types') ? 'on' : ''}>
                    Types
                  </WLink>
                  {info.data?.writable && (
                    <WLink href="/w/new" className={path.startsWith('/w/new') ? 'on' : ''}>
                      New
                    </WLink>
                  )}
                </nav>
              </div>
            </header>
            <main ref={main} id="reader-content" className={`reader-main${wide ? ' reader-main-wide' : ''}`}>
              {badDate ? (
                <p className="note note-bad" role="alert">
                  {info.error?.message} <Link to={path}>Read as of the present</Link>
                </p>
              ) : info.error && info.data === undefined ? (
                <ErrorNote error={info.error} onRetry={info.reload} />
              ) : !ready || !info.data ? (
                <Loading />
              ) : (
                <ReaderInfo.Provider value={info.data}>
                  <RefreshError of={info} />
                  <Body />
                </ReaderInfo.Provider>
              )}
            </main>
            {info.data && ready && <Measuring />}
            {/* R2.2 (ADR 0152): a link's preview card, on a desktop's hover. */}
            {info.data && <LinkPreviews root={main} />}
          </div>
        )}
      </LiveReader>
    </MeasureProvider>
  );
}
