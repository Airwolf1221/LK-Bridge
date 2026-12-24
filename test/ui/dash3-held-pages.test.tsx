// @vitest-environment jsdom
/**
 * DASH-3 (brief #325): one failed request or part never blanks the page.
 *
 * - A refresh that fails while a page holds its data keeps the page (and a form being filled in on it), with the error
 *   above it and Try again; only a page with nothing to show yet is the error.
 * - A lazy part that fails to load, or a render that throws, says so in its place ("This part didn't load.", with
 *   Reload) and the rest of the page stands; after a deploy it says the dashboard was updated. Nothing reloads itself.
 * - A new access token survives a failed refresh of the list.
 * - Guards: no page returns the error while it holds data, and every `lazy` part is drawn inside a boundary.
 */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { lazy } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { seededRandom } from '../../src/wiki/ids.js';
import { entityPage, readDate } from '../../src/wiki/reader.js';
import { renderDocument } from '../../src/wiki/render.js';
import { WikiService } from '../../src/wiki/service.js';
import { apiConfig } from '../../ui/src/api';
import { DASHBOARD_UPDATED, Part, PART_FAILED, PartBoundary } from '../../ui/src/components';
import { buildReaderWorld } from '../wiki/reader-world.js';
import type { Call } from './helpers';
import { baseRoutes, installApi, openStream, renderApp, useDom } from './helpers';

useDom();

const failing = { status: 500, body: { error: { code: 'ERROR', message: 'The bridge had a problem.' } } };

/** The stream starting afresh: every page reads its data again (`useApi`'s reconnect). */
function refreshAll(stream: Awaited<ReturnType<typeof openStream>>) {
  act(() => stream.emit('hello', { bootId: 'efgh5678', lastId: 0, resumed: false, heartbeatMs: 15_000 }));
}

/** A route that answers `ok` until told to fail. */
function switchable(ok: unknown) {
  const s = { failing: false };
  return {
    state: s,
    route: () => (s.failing ? failing : typeof ok === 'function' ? (ok as () => unknown)() : ok),
  };
}

describe('DASH-3 a failed refresh keeps the page and an open form', () => {
  it('DASH-3 the reader: the page stays, the error is shown above it, and Try again clears it', async () => {
    let t = Date.UTC(2026, 11, 14);
    const svc = WikiService.open(':memory:', {
      now: () => (t += 1000),
      random: seededRandom(11),
      liveChecks: false,
    });
    buildReaderWorld(svc, 'arkona');
    const q = (c: Call) => Object.fromEntries(new URLSearchParams(c.query));
    const info = switchable(() => ({
      slug: 'arkona',
      name: 'Arkona',
      date: readDate(svc, 'arkona', undefined),
      documents: svc.wikiDocuments('arkona').length,
      writable: true,
      types: [],
    }));
    installApi({
      ...baseRoutes(),
      'GET /wiki/read/info': info.route,
      'GET /wiki/read/entity': (c: Call) => ({
        wiki: 'live',
        ...entityPage(svc, 'arkona', q(c).ref!, readDate(svc, 'arkona', undefined)),
      }),
      'GET /wiki/read/document': (c: Call) => renderDocument(svc, 'arkona', q(c).uid!),
    });
    renderApp('/ui/w/Mehrana%20al-Khalid');
    const stream = await openStream();
    const doc = await screen.findByTestId('wiki-document');
    await waitFor(() => expect(doc).toHaveTextContent('Early life'));
    info.state.failing = true;
    refreshAll(stream);
    const alert = await screen.findByText('The bridge had a problem.');
    expect(screen.getByTestId('wiki-document')).toHaveTextContent('Early life');
    info.state.failing = false;
    fireEvent.click(
      within(alert.closest<HTMLElement>('[role="alert"]')!).getByRole('button', { name: 'Try again' }),
    );
    await waitFor(() => expect(screen.queryByText('The bridge had a problem.')).toBeNull());
    expect(screen.getByTestId('wiki-document')).toHaveTextContent('Early life');
    svc.close();
  });

  it('DASH-3 a dashboard page (Clients): a half-typed form stays, with the error above it', async () => {
    const clients = switchable(baseRoutes()['GET /clients']);
    installApi({ ...baseRoutes(), 'GET /clients': clients.route });
    const user = userEvent.setup();
    renderApp('/ui/clients');
    const stream = await openStream();
    await user.type(await screen.findByLabelText('Name'), 'Claude Code on my laptop');
    clients.state.failing = true;
    refreshAll(stream);
    await screen.findByText('The bridge had a problem.');
    expect(screen.getByLabelText('Name')).toHaveValue('Claude Code on my laptop');
    clients.state.failing = false;
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(screen.queryByText('The bridge had a problem.')).toBeNull());
    expect(screen.getByLabelText('Name')).toHaveValue('Claude Code on my laptop');
  });

  it('DASH-3 a page with nothing to show yet is the error, with Try again', async () => {
    const clients = switchable(baseRoutes()['GET /clients']);
    clients.state.failing = true;
    installApi({ ...baseRoutes(), 'GET /clients': clients.route });
    renderApp('/ui/clients');
    await screen.findByText('The bridge had a problem.');
    expect(screen.queryByLabelText('Name')).toBeNull();
    clients.state.failing = false;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByLabelText('Name')).toBeInTheDocument();
  });
});

describe('DASH-3 a new token survives a failed refresh of the list', () => {
  it('DASH-3 a new token survives a failed refresh of the list', async () => {
    const TOKEN = 'lkb_pat_DASH3DASH3DASH3DASH3DASH3DASH3DASH3DASH3';
    const clients = switchable(baseRoutes()['GET /clients']);
    installApi({
      ...baseRoutes(),
      'GET /clients': clients.route,
      'POST /clients/pats': { token: TOKEN, pat: { id: 'pat_new', name: 'Laptop' }, shownOnce: true },
    });
    const user = userEvent.setup();
    renderApp('/ui/clients');
    const stream = await openStream();
    await user.type(await screen.findByLabelText('Name'), 'Laptop');
    await user.click(screen.getByRole('button', { name: 'Create token' }));
    expect(await screen.findByTestId('pat-token')).toHaveTextContent(TOKEN);
    clients.state.failing = true;
    refreshAll(stream);
    await screen.findByText('The bridge had a problem.');
    expect(screen.getByTestId('pat-token')).toHaveTextContent(TOKEN);
    // Stays until the owner closes it.
    clients.state.failing = false;
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(screen.queryByText('The bridge had a problem.')).toBeNull());
    expect(screen.getByTestId('pat-token')).toHaveTextContent(TOKEN);
    await user.click(screen.getByRole('button', { name: 'I have copied it' }));
    expect(screen.queryByTestId('pat-token')).toBeNull();
  });
});

describe('DASH-3 a part that fails to load leaves the rest of the page standing', () => {
  let reload: ReturnType<typeof vi.fn>;
  const location = window.location;
  beforeEach(() => {
    reload = vi.fn();
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: { ...window.location, reload },
    });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => {
    delete apiConfig.build;
    delete apiConfig.outdated;
    document.getElementById('dashboard-outdated')?.remove();
    Object.defineProperty(window, 'location', { configurable: true, value: location });
    vi.restoreAllMocks();
  });

  const page = (part: React.ReactNode) =>
    render(
      <div>
        <p>The rest of the page</p>
        <label>
          Notes
          <input defaultValue="half-typed" />
        </label>
        <Part fallback={<p>Loading the part…</p>}>{part}</Part>
      </div>,
    );

  it('DASH-3 a dropped connection: the part says so, with Reload; nothing reloads by itself', async () => {
    installApi(baseRoutes());
    const Gone = lazy(() => Promise.reject(new TypeError('Failed to fetch dynamically imported module')));
    page(<Gone />);
    expect(await screen.findByText(PART_FAILED, { exact: false })).toBeInTheDocument();
    expect(screen.getByText('The rest of the page')).toBeInTheDocument();
    expect(screen.getByLabelText('Notes')).toHaveValue('half-typed');
    await new Promise((r) => setTimeout(r, 50));
    expect(reload).not.toHaveBeenCalled();
    expect(screen.queryByText(DASHBOARD_UPDATED, { exact: false })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Reload' }));
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('DASH-3 a missing file after a deploy: the part says the dashboard was updated', async () => {
    installApi(baseRoutes());
    apiConfig.build = 'build-old';
    const inner = globalThis.fetch;
    vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) =>
      (typeof input === 'string' ? input : input instanceof URL ? input.href : input.url).endsWith(
        '/api/admin/session',
      )
        ? Promise.resolve(
            new Response(JSON.stringify({ authenticated: true }), {
              status: 200,
              headers: { 'content-type': 'application/json', 'x-lkb-build': 'build-new' },
            }),
          )
        : inner(input, init),
    );
    const Gone = lazy(() => Promise.reject(new TypeError('Failed to fetch dynamically imported module')));
    page(<Gone />);
    expect(await screen.findByText(DASHBOARD_UPDATED, { exact: false })).toBeInTheDocument();
    expect(screen.getByText(PART_FAILED, { exact: false })).toBeInTheDocument();
    expect(screen.getByText('The rest of the page')).toBeInTheDocument();
    expect(reload).not.toHaveBeenCalled();
  });

  it('DASH-3 a render that throws: the part says so and the rest stands', async () => {
    installApi(baseRoutes());
    const Throws = () => {
      throw new Error('A bug in the part.');
    };
    page(<Throws />);
    expect(await screen.findByText(PART_FAILED, { exact: false })).toBeInTheDocument();
    expect(screen.getByText('The rest of the page')).toBeInTheDocument();
  });
});

describe('DASH-3 moving to another page', () => {
  it('DASH-3 moving to another page clears a failed part without remounting the page', async () => {
    installApi(baseRoutes());
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const Page = ({ fails }: { fails: boolean }) => {
      if (fails) throw new Error('A bug in the page.');
      return (
        <label>
          Search
          <input defaultValue="" />
        </label>
      );
    };
    const at = (path: string, fails = false) => (
      <PartBoundary resetKey={path}>
        <Page fails={fails} />
      </PartBoundary>
    );
    const { rerender } = render(at('/w/Arka'));
    await userEvent.type(screen.getByLabelText('Search'), 'Ashar');
    // Another page: what the owner typed in what stands is kept (nothing is rebuilt).
    rerender(at('/w/Ashar'));
    expect(screen.getByLabelText('Search')).toHaveValue('Ashar');
    // A page that fails says so; moving on to another page clears it.
    rerender(at('/w/Broken', true));
    expect(await screen.findByText(PART_FAILED, { exact: false })).toBeInTheDocument();
    rerender(at('/w/Ashar'));
    expect(screen.queryByText(PART_FAILED, { exact: false })).toBeNull();
    expect(screen.getByLabelText('Search')).toBeInTheDocument();
  });

  it('DASH-3 the dashboard’s page boundary is reset by the path, never keyed by it (which rebuilds the page)', () => {
    const app = readFileSync(join(__dirname, '../../ui/src/app.tsx'), 'utf8');
    const boundary = /<PartBoundary\b[^>]*resetKey=\{path\}[^>]*>/.exec(app);
    expect(boundary?.[0]).toBeDefined();
    expect(boundary![0]).not.toMatch(/key=\{[^}]*path/);
  });
});

// ------------------------------------------------------------------------------------------------- guards

const UI = join(__dirname, '../../ui/src');
const sources = (dir: string): string[] =>
  readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? sources(p) : /\.tsx?$/.test(n) ? [p] : [];
  });

describe('DASH-3 guards', () => {
  it('DASH-3 no page replaces data it holds with an error (the shared helper is used instead)', () => {
    const bad: string[] = [];
    for (const f of sources(UI)) {
      const text = readFileSync(f, 'utf8');
      text.split('\n').forEach((line, i) => {
        if (/if \(\w+\.error\) return/.test(line) || /\{\s*\w+\.error \? \(/.test(line))
          bad.push(`${f.slice(UI.length + 1)}:${i + 1}: ${line.trim()}`);
      });
    }
    expect(bad).toEqual([]);
  });

  it('DASH-3 every lazy part is drawn inside a boundary (<Part>), never a bare <Suspense>', () => {
    const bad: string[] = [];
    for (const f of sources(UI)) {
      const text = readFileSync(f, 'utf8');
      const rel = f.slice(UI.length + 1);
      if (rel !== 'components.tsx' && /<Suspense\b/.test(text)) bad.push(`${rel}: a bare <Suspense>`);
      const names = [...text.matchAll(/const (\w+) = lazy\(/g)].map((m) => m[1]!);
      if (!names.length) continue;
      // Where each <Part> opens and closes, in order.
      const spans: [number, number][] = [];
      const stack: number[] = [];
      for (const m of text.matchAll(/<Part\b|<\/Part>/g)) {
        if (m[0] === '</Part>') {
          const start = stack.pop();
          if (start !== undefined) spans.push([start, m.index]);
        } else stack.push(m.index);
      }
      for (const name of names)
        for (const m of text.matchAll(new RegExp(`<${name}\\b`, 'g')))
          if (!spans.some(([a, b]) => a < m.index && m.index < b))
            bad.push(`${rel}: <${name}> at ${text.slice(0, m.index).split('\n').length} is outside a <Part>`);
    }
    expect(bad).toEqual([]);
  });
});
