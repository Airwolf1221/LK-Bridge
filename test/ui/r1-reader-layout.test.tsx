// @vitest-environment jsdom
/**
 * R1.1 (ADR 0151): a reader that's easier to use, in the browser's place (jsdom). The fake API answers from the real
 * reading functions over the reader world (test/wiki/reader-world.ts), so every payload is the server's own.
 *
 * - Documents switch in place: the header and sidebar are the same elements after a switch; a document read before
 *   (or prefetched) shows with no request; an uncached one keeps the previous on screen, dimmed, until it arrives; a
 *   prefetch on its way is waited for, not asked again; the page scrolls only to keep the tab bar in view; Back
 *   returns to the previous document; a revision the page is told about drops the cache; a `#b_…` link still scrolls.
 * - One page per person: the life switcher swaps the life in place (the header the same element), the address
 *   carrying `?life=`; the life the reader's date falls in comes first.
 * - Contents: the open document's headings nested to three levels; a click scrolls to the heading (heading in the address,
 *   no editor opened); collapsed and remembered; the drawer; none for a generated tab; a wiki-level document has it.
 * - The sidebar: notes behind a marker, standing labels still shown; sections fold with counts, remembered; the whole
 *   sidebar folds away; the fact editor still shows the note.
 */
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeAll, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { Enrichment } from '../../src/wiki/enrichment.js';
import { dueIndex } from '../../src/wiki/enrichment-due.js';
import { seededRandom } from '../../src/wiki/ids.js';
import { factForm, fieldsFor } from '../../src/wiki/owner-facts.js';
import {
  Ambiguous,
  entityPage,
  mentionsTab,
  questionsTab,
  readDate,
  relationshipsTab,
  timelineTab,
} from '../../src/wiki/reader.js';
import { renderDocument } from '../../src/wiki/render.js';
import { WikiService } from '../../src/wiki/service.js';
import { WikiError } from '../../src/wiki/store.js';
import { App } from '../../ui/src/app';
import { addLargeDocument, buildReaderWorld, type ReaderWorld } from '../wiki/reader-world.js';
import type { Call } from './helpers';
import { baseRoutes, factory, installApi, openStream, renderApp, SESSION, useDom } from './helpers';

useDom();

const W = 'arkona';
let svc: WikiService;
let x: ReaderWorld;
beforeAll(async () => {
  let t = Date.UTC(2026, 11, 18);
  svc = WikiService.open(':memory:', { now: () => (t += 1000), random: seededRandom(11), liveChecks: false });
  x = buildReaderWorld(svc, W);
  addLargeDocument(svc, W, x);
  // A wiki-level document with headings of its own.
  svc.edit(W, { author: 'importer' }, [
    {
      op: 'insert_block',
      document: x.guide,
      content: { type: 'heading', level: 2, content: [{ type: 'text', text: 'Where to start' }] },
    },
  ]);
  await dueIndex(svc).rebuild();
});

type Scroll = (...args: unknown[]) => void;
let scrollIntoView: Mock<Scroll>;
let scrollTo: Mock<Scroll>;
let scrollBy: Mock<Scroll>;
beforeEach(() => {
  scrollIntoView = vi.fn<Scroll>();
  scrollTo = vi.fn<Scroll>();
  scrollBy = vi.fn<Scroll>();
  Element.prototype.scrollIntoView = scrollIntoView;
  window.scrollTo = scrollTo;
  window.scrollBy = scrollBy;
});

type Q = Record<string, string>;
const query = (c: Call): Q => Object.fromEntries(new URLSearchParams(c.query));
const read =
  (f: (q: Q) => unknown) =>
  (c: Call): unknown => {
    try {
      return f(query(c));
    } catch (e) {
      if (e instanceof WikiError)
        return {
          status: e.code === 'NOT_FOUND' ? 404 : 400,
          body: { error: { code: e.code, message: e.message } },
        };
      throw e;
    }
  };
const date = (q: Q) => readDate(svc, W, q.asOf);

const routes = () => ({
  ...baseRoutes(),
  'GET /wiki/enrichment': read((q) => new Enrichment(svc, W).detail(q.entity!)),
  'GET /wiki/read/info': read((q) => ({
    wiki: 'live',
    slug: W,
    name: 'Arkona',
    date: date(q),
    documents: svc.wikiDocuments(W).length,
    writable: true,
    types: [{ key: 'character', label: 'Character' }],
  })),
  'GET /wiki/read/entity': read((q) => {
    const d = date(q);
    try {
      return { wiki: 'live', ...entityPage(svc, W, q.ref!, d, { onPerson: true, life: q.life ?? null }) };
    } catch (e) {
      if (e instanceof Ambiguous) return { date: d, ambiguous: { ref: e.ref, choices: e.choices } };
      throw e;
    }
  }),
  'GET /wiki/read/document': read((q) => {
    const d = renderDocument(svc, W, q.uid!);
    const owner = d.entity ? svc.store.entity(d.entity) : null;
    return { ...d, entityName: owner?.display_name ?? null, entityAddress: owner?.slug ?? null };
  }),
  'GET /wiki/read/relationships': read((q) => relationshipsTab(svc, W, q.ref!, date(q))),
  'GET /wiki/read/timeline': read((q) => timelineTab(svc, W, q.ref!)),
  'GET /wiki/read/questions': read((q) => questionsTab(svc, W, q.ref!)),
  'GET /wiki/read/mentions': read((q) => mentionsTab(svc, W, q.ref!, { offset: 0, limit: 50 })),
  'GET /wiki/edit/fact': read((q) => factForm(svc, W, q.uid!)),
  'GET /wiki/edit/fields': read((q) => fieldsFor(svc, W, q.entity!)),
});

/** Requests for one document (prefetches included). */
const documentReads = (api: { calls: Call[] }, uid: string) =>
  api.calls.filter((c) => c.path === '/wiki/read/document' && query(c).uid === uid).length;

/** Holds back every request whose address contains `match` until `release` is called. */
function gate(match: string) {
  const real = globalThis.fetch;
  let release!: () => void;
  const open = new Promise<void>((r) => (release = r));
  let held = 0;
  vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (!url.includes(match)) return real(input, init);
    held++;
    return open.then(() => real(input, init));
  });
  return { release, held: () => held };
}

const MEHRANA = '/ui/w/Mehrana%20al-Khalid';

async function openMehrana(path = MEHRANA) {
  renderApp(path);
  expect(await screen.findByTestId('wiki-document')).toHaveTextContent('Mehrana was born in Ashar City');
}

describe('documents switch in place', () => {
  it('keeps the header and sidebar, and shows a document read before with no request', async () => {
    const user = userEvent.setup();
    const api = installApi(routes());
    await openMehrana();
    const header = screen.getByTestId('entity-name');
    const side = screen.getByTestId('entity-side');
    // The page's other documents are prefetched once the open one has drawn.
    await waitFor(() => expect(documentReads(api, x.personality)).toBe(1));

    await user.click(screen.getByRole('tab', { name: /Personality/ }));
    expect(await screen.findByText(/She hums when thinking/)).toBeInTheDocument();
    expect(window.location.pathname).toBe(`${MEHRANA}/personality`);
    expect(screen.getByTestId('entity-name')).toBe(header);
    expect(screen.getByTestId('entity-side')).toBe(side);
    expect(documentReads(api, x.personality)).toBe(1);

    await user.click(screen.getByRole('tab', { name: /Biography/ }));
    expect(await screen.findByText(/Mehrana was born in/)).toBeInTheDocument();
    expect(documentReads(api, x.biography)).toBe(1);
    expect(screen.getByTestId('entity-name')).toBe(header);
    // The page never jumped to the top.
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it('keeps the previous document on screen, dimmed, while an uncached one loads; a prefetch on its way is shared', async () => {
    const user = userEvent.setup();
    const api = installApi(routes());
    const held = gate(`uid=${x.personality}`);
    await openMehrana();
    // The prefetch of Personality is on its way (and held).
    await waitFor(() => expect(held.held()).toBe(1));

    await user.click(screen.getByRole('tab', { name: /Personality/ }));
    const stale = await screen.findByTestId('panel-stale');
    expect(stale).toHaveAttribute('aria-busy', 'true');
    expect(stale).toHaveTextContent('Mehrana was born in');
    expect(screen.queryByText('Loading…')).toBeNull();
    expect(screen.getByRole('tab', { name: /Personality/ })).toHaveAttribute('aria-selected', 'true');

    act(() => held.release());
    expect(await screen.findByText(/She hums when thinking/)).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByTestId('panel-stale')).toBeNull());
    // One request: the click waited for the prefetch rather than asking again.
    expect(held.held()).toBe(1);
    expect(documentReads(api, x.personality)).toBe(1);
  });

  it('Back returns to the previous document', async () => {
    const user = userEvent.setup();
    installApi(routes());
    await openMehrana();
    await user.click(screen.getByRole('tab', { name: /Personality/ }));
    expect(await screen.findByText(/She hums when thinking/)).toBeInTheDocument();
    act(() => window.history.back());
    await waitFor(() => expect(window.location.pathname).toBe(MEHRANA));
    await waitFor(() =>
      expect(screen.getByRole('tab', { name: /Biography/ })).toHaveAttribute('aria-selected', 'true'),
    );
    expect(await screen.findByText(/Mehrana was born in/)).toBeInTheDocument();
  });

  it('scrolls only to keep the tab bar in view', async () => {
    const user = userEvent.setup();
    installApi(routes());
    await openMehrana();
    const bar = screen.getByRole('tablist');
    // On screen: nothing moves.
    bar.getBoundingClientRect = () => new DOMRect(0, 300, 800, 40);
    await user.click(screen.getByRole('tab', { name: /Personality/ }));
    await screen.findByText(/She hums when thinking/);
    expect(scrollBy).not.toHaveBeenCalled();
    expect(scrollTo).not.toHaveBeenCalled();
    // Scrolled off the top: just enough to put it at the top.
    bar.getBoundingClientRect = () => new DOMRect(0, -500, 800, 40);
    await user.click(screen.getByRole('tab', { name: /Biography/ }));
    await screen.findByText(/Mehrana was born in/);
    expect(scrollBy).toHaveBeenCalledWith(0, -508);
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it('drops the cache when a revision is applied: the next switch reads afresh', async () => {
    const user = userEvent.setup();
    const api = installApi(routes());
    await openMehrana();
    const stream = await openStream();
    await waitFor(() => expect(documentReads(api, x.personality)).toBe(1));
    act(() => stream.emit('wiki', { change: 'applied', wiki: W }));
    await user.click(screen.getByRole('tab', { name: /Personality/ }));
    expect(await screen.findByText(/She hums when thinking/)).toBeInTheDocument();
    expect(documentReads(api, x.personality)).toBe(2);
  });

  it('a link to a block still scrolls to it', async () => {
    installApi(routes());
    await openMehrana();
    const id = screen.getByTestId('wiki-document').querySelector('p[id^="b_"]')!.id;
    cleanup();
    renderApp(`${MEHRANA}#${id}`);
    await waitFor(() => expect(document.getElementById(id)).toHaveClass('wiki-highlight'));
    expect(scrollIntoView.mock.contexts).toContain(document.getElementById(id));
  });
});

describe('one page per person, with a life switcher', () => {
  it('switches the life in place, the address carrying it', async () => {
    const user = userEvent.setup();
    installApi(routes());
    await openMehrana();
    const header = screen.getByTestId('entity-name');
    const lives = within(screen.getByTestId('lives'));
    await user.click(lives.getByRole('button', { name: /Mehrana al-Khalid/ }));
    await waitFor(() =>
      expect(lives.getByRole('button', { name: /Mehrana al-Khalid/ })).toHaveAttribute(
        'aria-pressed',
        'true',
      ),
    );
    expect(new URLSearchParams(window.location.search).get('life')).toBe('mehrana-al-khalid-life-1');
    expect(window.location.pathname).toBe(MEHRANA);
    expect(screen.getByTestId('entity-name')).toBe(header);
    const identity = within(screen.getByTestId('identity'));
    expect(identity.getByText('5A 880')).toBeInTheDocument();
    expect(identity.getByText('5A 905')).toBeInTheDocument();
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it('puts first the life the reader’s date falls in', async () => {
    installApi(routes());
    renderApp(`${MEHRANA}?asOf=5A%20900`);
    const lives = within(await screen.findByTestId('lives'));
    const buttons = lives.getAllByRole('button');
    expect(buttons[0]).toHaveTextContent(/^Mehrana al-Khalid5A 880 – 5A 905the date falls in this life$/);
    expect(buttons[0]).toHaveAttribute('aria-pressed', 'true');
  });

  it('opens a life’s own address on the person’s page, at that life', async () => {
    installApi(routes());
    renderApp('/ui/w/mehrana-al-khalid-life-1');
    await waitFor(() =>
      expect(new URLSearchParams(window.location.search).get('life')).toBe('mehrana-al-khalid-life-1'),
    );
    expect(
      within(await screen.findByTestId('lives')).getByRole('button', { name: /Mehrana al-Khalid/ }),
    ).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('entity-name')).toHaveTextContent('Mehrana the Twice-Born');
    // The life shares its person's stored enrichment page.
    expect(await screen.findByTestId('enrichment-history')).toHaveTextContent('Never enriched');
  });
});

describe('the contents of the open document', () => {
  async function openAnnals() {
    const user = userEvent.setup();
    installApi(routes());
    renderApp('/ui/w/Arka');
    // R2.2 (ADR 0152, part 7): its one document opens first. FB-135: the Salahad Desert lies within Arka, so Arka also
    // has a Holders and members tab (“Within it”), and the document is a tab beside it rather than a headed section.
    const annals = await screen.findByRole('tab', { name: /The annals of Arka/ });
    expect(annals).toHaveAttribute('aria-selected', 'true');
    expect(
      within(screen.getByRole('tablist'))
        .getAllByRole('tab')
        .map((t) => t.textContent),
    ).toEqual([expect.stringContaining('The annals of Arka'), 'Holders and members']);
    const column = await screen.findByTestId('contents-column');
    await waitFor(() => expect(within(column).getAllByRole('link').length).toBeGreaterThan(20));
    return { user, column };
  }

  it('lists the headings nested to three levels, and a click scrolls there (heading in the address, no editor)', async () => {
    const { user, column } = await openAnnals();
    const links = within(column).getAllByRole('link');
    const level = (name: string) =>
      within(column)
        .getByRole('link', { name })
        .closest('li')!
        .className.match(/contents-level-(\d)/)?.[1];
    expect(links[0]).toHaveTextContent('Part 1: the years of the desert');
    expect(level('Part 1: the years of the desert')).toBe('1');
    expect(level('Chapter 1.1')).toBe('2');
    expect(level('A note on part 1')).toBe('3');

    const before = window.location.href;
    await user.click(within(column).getByRole('link', { name: 'Part 4: the years of the river' }));
    const heading = screen.getByRole('heading', { name: 'Part 4: the years of the river' });
    expect(scrollIntoView.mock.contexts).toContain(heading);
    expect(window.location.href).toBe(before + '#part-4-the-years-of-the-river');
    expect(screen.queryByTestId('section-editor')).toBeNull();
  });

  it('collapses, and stays collapsed when the reader opens again', async () => {
    const { user, column } = await openAnnals();
    await user.click(within(column).getByRole('button', { name: 'Collapse the contents' }));
    expect(within(column).queryAllByRole('link')).toHaveLength(0);
    expect(within(column).getByRole('button', { name: 'Show the contents' })).toHaveAttribute(
      'aria-expanded',
      'false',
    );
    // Opened again in this browser (not through renderApp, which forgets).
    cleanup();
    render(<App session={SESSION} createSource={factory} />);
    expect(await screen.findByRole('tab', { name: /The annals of Arka/ })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    const again = await screen.findByTestId('contents-column');
    expect(await within(again).findByRole('button', { name: 'Show the contents' })).toBeInTheDocument();
    expect(within(again).queryAllByRole('link')).toHaveLength(0);
  });

  it('opens as a drawer on a narrow screen, and closes when a heading is chosen', async () => {
    const { user } = await openAnnals();
    const wrap = screen.getByTestId('contents-drawer-wrap');
    await user.click(within(wrap).getByRole('button', { name: 'Contents' }));
    const drawer = await screen.findByRole('dialog');
    await user.click(within(drawer).getByRole('link', { name: 'Part 2: the years of the court' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(scrollIntoView.mock.contexts).toContain(
      screen.getByRole('heading', { name: 'Part 2: the years of the court' }),
    );
  });

  it('shows none for a generated tab without sections', async () => {
    const user = userEvent.setup();
    installApi(routes());
    await openMehrana();
    const column = screen.getByTestId('contents-column');
    await waitFor(() => expect(within(column).getByRole('link', { name: 'Early life' })).toBeInTheDocument());
    await user.click(screen.getByRole('tab', { name: /Relationships/ }));
    await waitFor(() => expect(within(column).queryAllByRole('link')).toHaveLength(0));
  });

  it('is beside a wiki-level document too', async () => {
    installApi(routes());
    renderApp(`/ui/w/doc/${x.guide}`);
    const column = await screen.findByTestId('contents-column');
    expect(await within(column).findByRole('link', { name: 'Where to start' })).toBeInTheDocument();
  });
});

describe('a quieter sidebar', () => {
  it('hides a fact’s note behind a marker, and keeps a standing label', async () => {
    const user = userEvent.setup();
    installApi(routes());
    await openMehrana();
    const identity = within(screen.getByTestId('identity'));
    const note = identity.getByTestId('fact-note');
    expect(note).toHaveTextContent('Known by one name (imported)');
    expect(note).not.toBeVisible();
    const marker = identity.getByTestId('note-marker');
    expect(marker).toHaveAttribute('aria-expanded', 'false');
    await user.click(marker);
    expect(note).toBeVisible();
    expect(marker).toHaveAttribute('aria-expanded', 'true');
    await user.click(marker);
    expect(note).not.toBeVisible();
    // The standing label is not a note.
    expect(identity.getByText('deduction')).toBeVisible();
  });

  it('folds each section, with a count; the first two open; remembered', async () => {
    const user = userEvent.setup();
    installApi(routes());
    await openMehrana();
    const side = within(screen.getByTestId('entity-side'));
    const toggle = (name: RegExp) => side.getByRole('button', { name });
    expect(toggle(/Memberships and offices \(1\)/)).toHaveAttribute('aria-expanded', 'true');
    expect(within(screen.getByTestId('side-belongs')).getByText('Kingdom of Ashar')).toBeVisible();
    // The first two sections present start open (here Memberships and offices, then Related sources).
    expect(toggle(/Related sources \(1\)/)).toHaveAttribute('aria-expanded', 'true');
    const tags = toggle(/Tags \(1\)/);
    expect(tags).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByText('reincarnation')).not.toBeVisible();
    await user.click(tags);
    expect(tags).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('reincarnation')).toBeVisible();
    expect(window.localStorage.getItem('lkb.reader.sidebar.tags')).toBe('true');
    await user.click(toggle(/Memberships and offices/));
    expect(window.localStorage.getItem('lkb.reader.sidebar.belongs')).toBe('false');

    cleanup();
    render(<App session={SESSION} createSource={factory} />);
    const again = within(await screen.findByTestId('entity-side'));
    expect(again.getByRole('button', { name: /Tags/ })).toHaveAttribute('aria-expanded', 'true');
    expect(again.getByRole('button', { name: /Memberships and offices/ })).toHaveAttribute(
      'aria-expanded',
      'false',
    );
  });

  it('folds away whole, and comes back', async () => {
    const user = userEvent.setup();
    installApi(routes());
    await openMehrana();
    await user.click(screen.getByRole('button', { name: 'Hide the sidebar' }));
    expect(screen.queryByTestId('entity-side')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Show the sidebar' }));
    expect(screen.getByTestId('entity-side')).toBeInTheDocument();
  });

  it('the fact editor still shows the note', async () => {
    const user = userEvent.setup();
    installApi(routes());
    await openMehrana();
    const identity = within(screen.getByTestId('identity'));
    const row = identity.getByText('no surname (mononym)', { selector: 'span' }).closest('.fact-editable')!;
    await user.click(within(row as HTMLElement).getByRole('button', { name: /^Edit / }));
    const form = await screen.findByTestId('fact-editor');
    expect(await within(form).findByLabelText('Note')).toHaveValue('Known by one name (imported)');
  });
});

describe('R3.1 on an open entity', () => {
  it('pauses matching updates, counts each revision once, remembers the choice and catches up on resync', async () => {
    const user = userEvent.setup();
    const api = installApi(routes());
    await openMehrana();
    const stream = await openStream();
    // Let the ordinary first-paint prefetch finish before measuring the effect of the stream.
    await waitFor(() => expect(documentReads(api, x.personality)).toBe(1));
    await user.click(screen.getByRole('button', { name: 'Pause' }));
    expect(localStorage.getItem('lkb.reader.live.paused')).toBe('true');
    const send = (n: number, match = true) =>
      stream.emit('wiki', {
        wiki: W,
        change: 'applied',
        revision: 'r_' + n,
        scope: { pages: [match ? x.mehrana : x.arka], documents: [match ? x.biography : x.guide] },
      });
    const reads = documentReads(api, x.biography);
    act(() => {
      send(0, false);
      send(1);
      send(1);
      send(2);
    });
    const show = await screen.findByRole('button', { name: '2 changes waiting · show' });
    expect(documentReads(api, x.biography)).toBe(reads);
    await user.click(show);
    await waitFor(() => expect(documentReads(api, x.biography)).toBe(reads + 1));
    act(() => stream.emit('resync', {}));
    await waitFor(() => expect(documentReads(api, x.biography)).toBe(reads + 2), { timeout: 2500 });
    expect(documentReads(api, x.personality)).toBe(1);
  });
  it.each([false, true])(
    'links to the deletion revision or the surviving entity (merged %s)',
    async (merged) => {
      installApi(routes());
      await openMehrana();
      const stream = await openStream();
      act(() =>
        stream.emit('wiki', {
          wiki: W,
          change: 'applied',
          revision: 'r_example',
          scope: { pages: [x.mehrana], gone: [[x.mehrana, merged ? x.tarek : null]] },
        }),
      );
      const link = await screen.findByRole('link', {
        name: merged ? 'Open the surviving page' : 'View revision and Revert',
      });
      expect(link.getAttribute('href')).toContain(merged ? x.tarek : 'revision=r_example');
    },
  );
  it('refreshes the header, address and generated tabs together and retains the visible passage', async () => {
    const api = routes();
    let state = 0;
    installApi({
      ...api,
      'GET /wiki/read/entity': (c: Call) => {
        const p = api['GET /wiki/read/entity']({
          ...c,
          query: c.query.replace('the-navigator', x.mehrana),
        }) as ReturnType<typeof entityPage>;
        if (!state) return p;
        return {
          ...p,
          address: 'the-navigator',
          name: { ...p.name, name: 'The Navigator' },
          generated: state === 1 ? [] : p.generated,
        };
      },
    });
    await openMehrana();
    const stream = await openStream();
    const send = () =>
      stream.emit('wiki', {
        wiki: W,
        change: 'applied',
        revision: 'r_' + state,
        scope: { pages: [x.mehrana], renamed: [x.mehrana] },
      });
    const passage = screen.getByTestId('wiki-document');
    expect(screen.getByRole('tab', { name: /Relationships/ })).toBeVisible();
    act(() => {
      state = 1;
      send();
    });
    await waitFor(() => expect(location.pathname).toContain('/w/the-navigator'));
    expect(screen.getByTestId('entity-name')).toHaveTextContent('The Navigator');
    expect(screen.getByTestId('wiki-document')).toBe(passage);
    expect(screen.queryByRole('tab', { name: /Relationships/ })).toBeNull();
    act(() => {
      state = 2;
      send();
    });
    expect(await screen.findByRole('tab', { name: /Relationships/ }, { timeout: 2200 })).toBeVisible();
    expect(screen.getByTestId('wiki-document')).toHaveTextContent('Mehrana was born');
  });
});
