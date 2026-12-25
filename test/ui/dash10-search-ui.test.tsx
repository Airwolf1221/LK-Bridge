// @vitest-environment jsdom
/**
 * DASH-10: Search in the reader (jsdom), the fake API answering from the real `search` on the reader world with 25
 * Velmoor places, an ended title and a passage with brackets of its own. Each kind says how many there are, “Show more”
 * (“Show 20 more of 61”, “Show the last 5”) shows the next twenty (kept in the address, so Back returns to them), a fact says its dates and that it ended, and
 * brackets in prose show as written while the words found are marked.
 */
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeAll, describe, expect, it } from 'vitest';
import { seededRandom } from '../../src/wiki/ids.js';
import { readDate, search, SEARCH_KINDS, type SearchKind } from '../../src/wiki/reader.js';
import { WikiService } from '../../src/wiki/service.js';
import { textDate } from '../../src/wiki/written-dates.js';
import { Snippet } from '../../ui/src/reader/finding';
import { buildReaderWorld } from '../wiki/reader-world.js';
import type { Call } from './helpers';
import { baseRoutes, installApi, renderApp, useDom } from './helpers';

useDom();

const W = 'arkona';
let svc: WikiService;
beforeAll(() => {
  let t = Date.UTC(2026, 11, 24);
  svc = WikiService.open(':memory:', { now: () => (t += 1000), random: seededRandom(12), liveChecks: false });
  const x = buildReaderWorld(svc, W);
  const d = (s: string) => {
    const r = textDate(svc.calendar(W), s);
    if ('why' in r) throw new Error(r.why);
    return r.date;
  };
  svc.edit(W, { author: 'importer' }, [
    ...Array.from({ length: 25 }, (_, i) => ({
      op: 'create_entity' as const,
      type: 'place',
      name: `Velmoor ${String(i + 1).padStart(2, '0')}`,
    })),
    { op: 'create_entity', ref: '$arch', type: 'place', name: 'Sealed Archive' },
    { op: 'create_document', ref: '$ad', entity: '$arch', name: 'Records' },
    {
      op: 'insert_block',
      document: '$ad',
      content: {
        type: 'paragraph',
        content: [{ type: 'text', text: 'The keepers wrote [sic] in the margin of the cartulary and left.' }],
      },
    },
    {
      op: 'set_fact',
      subject: x.life2,
      property: 'title',
      value: { text: 'Lanternwright' },
      start: d('5A 900'),
      end: d('5A 915'),
    },
    // FB-149 (ADR 0168): a word in a fact's note and in an open unresolved point.
    { op: 'create_entity', ref: '$arch2', type: 'place', name: 'Lower Stacks' },
    {
      op: 'set_fact',
      subject: '$arch',
      property: 'contained_in',
      value: { entity: '$arch2' },
      note: 'Per the Quorvane survey.',
    },
    { op: 'record_point', entity: '$arch', text: 'Whether Quorvane saw the archive is unknown.' },
  ]);
});

const routes = () => ({
  ...baseRoutes(),
  'GET /wiki/read/info': () => ({
    wiki: 'live',
    slug: W,
    name: 'Arkona',
    date: readDate(svc, W, undefined),
    documents: svc.wikiDocuments(W).length,
  }),
  'GET /wiki/read/browse': () => ({ types: [] }),
  'GET /wiki/read/search': (c: Call) => {
    const q = Object.fromEntries(new URLSearchParams(c.query));
    const kind = SEARCH_KINDS.find((k): k is SearchKind => k === q.kind);
    return search(svc, W, q.q ?? '', {
      ...(q.limit ? { limit: Number(q.limit) } : {}),
      ...(kind ? { kind, offset: Number(q.offset ?? 0) } : {}),
      date: readDate(svc, W, q.asOf),
    });
  },
});

describe('DASH-10 Search', () => {
  it('DASH-10 search says how many there are, and shows the rest', async () => {
    const user = userEvent.setup();
    installApi(routes());
    renderApp('/ui/w/search?q=Velmoor');
    expect(await screen.findByTestId('search-total-names')).toHaveTextContent('20 of 25');
    const names = () => screen.getByTestId('search-results').querySelectorAll('.entity-entry');
    expect(names()).toHaveLength(20);
    await user.click(screen.getByRole('button', { name: 'Show the last 5' }));
    await waitFor(() => expect(names()).toHaveLength(25));
    expect(screen.getByTestId('search-total-names')).toHaveTextContent('25');
    expect(new URLSearchParams(window.location.search).get('names')).toBe('40');
    expect(screen.queryByRole('button', { name: /^Show (the last|\d+ more)/ })).toBeNull();
  });

  it('DASH-10 an ended fact shows its dates', async () => {
    installApi(routes());
    renderApp('/ui/w/search?q=Lanternwright');
    const facts = await screen.findByRole('heading', { name: /Facts/ });
    const item = within(facts.parentElement!)
      .getByText(/Lanternwright/)
      .closest('li')!;
    expect(item).toHaveTextContent('5A 900 to 5A 915');
    expect(item).toHaveTextContent('ended');
  });

  it('FB-149 search shows unresolved points and a fact found in its note', async () => {
    installApi(routes());
    renderApp('/ui/w/search?q=Quorvane');
    const heading = await screen.findByRole('heading', { name: /Unresolved points/ });
    const point = within(heading.parentElement!).getByText(/saw the archive/);
    expect(point.closest('.passage')!.querySelector('mark')).toHaveTextContent('Quorvane');
    expect(within(heading.parentElement!).getByRole('link', { name: 'Sealed Archive' })).toBeInTheDocument();
    const facts = screen.getByRole('heading', { name: /Facts/ });
    const item = within(facts.parentElement!)
      .getByText(/found in the note/)
      .closest('li')!;
    expect(item.querySelector('mark')).toHaveTextContent('Quorvane');
  });

  it('DASH-10 brackets in prose stay as written', async () => {
    installApi(routes());
    renderApp('/ui/w/search?q=cartulary');
    const passage = await screen.findByText(/The keepers wrote/);
    expect(passage.closest('.passage')).toHaveTextContent(
      'The keepers wrote [sic] in the margin of the cartulary',
    );
    expect(passage.closest('.passage')!.querySelectorAll('mark')).toHaveLength(1);
    expect(passage.closest('.passage')!.querySelector('mark')).toHaveTextContent('cartulary');
    // The component alone: only the marks mark.
    const { container } = render(<Snippet text={'a [b] \u0002c\u0003 [d'} />);
    expect(container).toHaveTextContent('a [b] c [d');
    expect([...container.querySelectorAll('mark')].map((m) => m.textContent)).toEqual(['c']);
  });
});
