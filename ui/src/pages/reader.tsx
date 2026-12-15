/**
 * W4a (ADR 0119): the wiki's reading view, at `/ui/w/…`: a surface of its own inside the dashboard (same sign-in), with
 * a reader's layout and no admin sidebar, built for comfortable reading on a desktop and a phone.
 *
 * - It reads the live wiki by default and can switch to the trial (with its banner: nothing there is canon).
 * - One date control in the header, in the world's calendar, defaulting to the world's present; it says back what it
 *   understood and gives a clear message for a date it cannot read. The date (`asOf`) and the wiki (`wiki`) are part of
 *   the address, carried from page to page, so a shared link keeps them.
 * - Addresses: `/w/<entity address>` (its uid, a former name or address too), `/w/<address>/<document or view>`,
 *   `/w/doc/<document>`, `/w/story/<story>` (W4b.1), `/w/search`, `/w/browse`, `/w/geography`, `/w/documents`, `/w/chronology`, `/w/gallery` (W5a.2); `#b_…` reaches a
 *   block. W4c.2: `/w/new` (`?name=&type=`) makes an entity, where the wiki is writable.
 */
import { lazy, Suspense, useEffect, useRef, useState, type FormEvent } from 'react';
import { ApiError } from '../api';
import { Loading } from '../components';
import { Link, useRoute } from '../router';
import { useProject, useProjectApi } from '../project';
import {
  paramsOf,
  ReaderInfo,
  useGo,
  useReadApi,
  useReaderParams,
  WLink,
  type InfoData,
} from '../reader/common';
import { EntityView, WikiDocumentView } from '../reader/entity';
import { CollectionsView, CollectionView } from '../reader/collections';
import { StoryView } from '../reader/story';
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

function DateControl({ info }: { info: InfoData | undefined }) {
  const { asOf, wiki } = useReaderParams();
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
    if (wiki === 'trial') q.set('wiki', 'trial');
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
      await api.get(`/wiki/read/info?asOf=${encodeURIComponent(t)}${wiki === 'trial' ? '&wiki=trial' : ''}`);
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

function WikiSwitch({ info }: { info: InfoData | undefined }) {
  const p = useReaderParams();
  const { path, navigate } = useRoute();
  if (!info?.trial && p.wiki === 'live') return null;
  return (
    <span className="wiki-switch">
      <label htmlFor="reader-wiki">Which wiki</label>{' '}
      <select
        id="reader-wiki"
        value={p.wiki}
        onChange={(e) =>
          navigate(`${path}${paramsOf({ ...p, wiki: e.target.value === 'trial' ? 'trial' : 'live' })}`)
        }
      >
        <option value="live">Live</option>
        <option value="trial">Trial</option>
      </select>
    </span>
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
  if (first === 'gallery')
    return (
      <Suspense fallback={<Loading />}>
        <GalleryPage />
      </Suspense>
    );
  if (first === 'collection' && second) return <CollectionView key={second} uid={second} />;
  if (first === 'new')
    return (
      <Suspense fallback={<Loading />}>
        <NewEntityPage />
      </Suspense>
    );
  if (first === 'doc' && second) return <WikiDocumentView uid={second} />;
  if (first === 'story' && second) return <StoryView uid={second} />;
  return <EntityView key={first} address={first} tab={second ?? null} />;
}

export function ReaderPage() {
  const { ready } = useProject();
  const p = useReaderParams();
  const info = useReadApi<InfoData>('info');
  const { path } = useRoute();
  useEffect(() => {
    document.title = info.data ? `${info.data.name} · the wiki` : 'The wiki';
  }, [info.data]);
  // The date in the address was refused (a link typed by hand): say so, and read as of the present instead.
  const badDate = info.error?.code === 'WIKI_DATE';
  // W4c.4: the header's height, for what sticks under it (the editor's toolbar); it wraps on a phone.
  const header = useRef<HTMLElement>(null);
  const page = useRef<HTMLDivElement>(null);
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
    <div ref={page} className={`reader ${p.wiki === 'trial' ? 'reader-trial' : ''}`}>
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
          <HeaderSearch />
          <WikiSwitch info={info.data} />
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
            <WLink href="/w/gallery" className={path.startsWith('/w/gallery') ? 'on' : ''}>
              Gallery
            </WLink>
            {info.data?.writable && (
              <WLink href="/w/new" className={path.startsWith('/w/new') ? 'on' : ''}>
                New
              </WLink>
            )}
          </nav>
        </div>
      </header>
      {p.wiki === 'trial' && (
        <p className="trial-banner" role="status" data-testid="trial-banner">
          Trial wiki: a copy agents write to. Nothing here is canon.
        </p>
      )}
      <main id="reader-content" className="reader-main">
        {badDate ? (
          <p className="note note-bad" role="alert">
            {info.error?.message}{' '}
            <Link to={`${path}${p.wiki === 'trial' ? '?wiki=trial' : ''}`}>Read as of the present</Link>
          </p>
        ) : info.error ? (
          <p className="note note-bad" role="alert">
            {info.error.message}
          </p>
        ) : !ready || !info.data ? (
          <Loading />
        ) : (
          <ReaderInfo.Provider value={info.data}>
            <Body />
          </ReaderInfo.Provider>
        )}
      </main>
    </div>
  );
}
