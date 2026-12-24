// @vitest-environment jsdom
import userEvent from '@testing-library/user-event';
import { act, screen, within } from '@testing-library/react';
import { expect, it, onTestFinished, vi } from 'vitest';
import { type Call, baseRoutes, installApi, openStream, renderApp, useDom } from './helpers';

useDom();

it('FB-118 links the exact tab and standalone document on open and answered cards', async () => {
  installApi({
    ...baseRoutes(),
    'GET /wiki/questions': ({ query }: Call) => {
      const answered = new URLSearchParams(query).get('state') === 'answered';
      const state = answered ? 'answered' : 'open';
      return {
        slug: 'demo',
        writable: true,
        total: 1,
        questions: [
          {
            question: 'q_' + state,
            kind: 'open',
            state,
            text: answered ? 'Who kept the keys?' : 'When did River take office?',
            createdAt: Date.now(),
            askedBy: null,
            ...(answered ? { answer: 'River.', answeredAt: Date.now() } : {}),
            items: ['d_log', 'd_index', 'd_old', 'd_missing', 'b_note'],
            records: [
              { uid: 'e_river', name: 'River', type: 'character', deleted: 0 },
              {
                uid: 'd_log',
                document: 1,
                name: 'River › Log',
                owner: 'e_river',
                type: 'entity',
                deleted: 0,
              },
              { uid: 'd_index', document: 1, name: 'Index', type: 'guide', deleted: 0 },
              {
                uid: 'd_old',
                document: 1,
                name: 'River › Notes',
                owner: 'e_river',
                type: 'entity',
                deleted: 1,
              },
            ],
            passages: [{ uid: 'b_note', text: 'River kept the keys.' }],
          },
        ],
      };
    },
  });
  renderApp('/ui/wiki-questions');
  expect(await screen.findAllByText('River › Log')).toHaveLength(2);
  for (const [label, path] of [
    ['River › Log', 'e_river/d_log'],
    ['Index', 'doc/d_index'],
    ['River', 'e_river'],
  ] as const) {
    const links = screen.getAllByRole('link', { name: label });
    expect(links).toHaveLength(2);
    for (const link of links) expect(link).toHaveAttribute('href', '/ui/w/' + path);
  }
  expect(screen.getAllByText(/River › Notes.*deleted/)).toHaveLength(2);
  expect(screen.queryByRole('link', { name: /Notes/ })).toBeNull();
  // DASH-11: the unavailable document is said in words; its id waits behind Details.
  expect(screen.getAllByText(/Document unavailable/)).toHaveLength(2);
  for (const d of screen.getAllByTestId('id-details'))
    expect(within(d).getByText('d_missing')).toBeInTheDocument();
  expect(screen.getAllByText(/River kept the keys/)).toHaveLength(2);
  expect(screen.queryByText(/d_log/)).toBeNull();
});

it('FB-118 refreshes only visible evidence after rehoming, renaming and editing or deleting a citation without losing a draft', async ({
  onTestFinished,
}) => {
  let owner = 'e_river',
    name = 'River › Log',
    quote = 'First entry.';
  const api = installApi({
    ...baseRoutes(),
    'GET /wiki/questions': ({ query }: Call) => {
      const state = new URLSearchParams(query).get('state')!;
      return {
        slug: 'baisheng',
        writable: true,
        total: 1,
        questions: [
          {
            question: 'q_' + state,
            kind: 'open',
            state,
            text: state + '?',
            createdAt: 1,
            askedBy: null,
            ...(state === 'answered' ? { answer: 'Yes', answeredAt: 2 } : {}),
            items: ['d_log', 'b_note'],
            records: [{ uid: 'd_log', owner, name, document: 1, deleted: 0 }],
            passages: quote ? [{ uid: 'b_note', text: quote }] : [],
          },
        ],
      };
    },
  });
  renderApp('/ui/wiki-questions');
  const editor = await screen.findByLabelText('Your answer');
  await userEvent.type(editor, 'Keep this draft');
  const stream = await openStream();
  // LiveQueue spaces refreshes a second apart. Advance past each slot deterministically.
  vi.useFakeTimers();
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const change = async (scope: object) =>
    act(async () => {
      stream.emit('wiki', { wiki: 'baisheng', change: 'applied', scope });
      await vi.advanceTimersByTimeAsync(1100);
    });
  const reads = () => api.find('GET', '/wiki/questions').length;
  const initial = reads();
  await change({ tabs: ['d_other'], entities: ['e_other'], changed: [['d_other', 'b_other']] });

  expect(reads()).toBe(initial);
  owner = 'e_brook';
  name = 'Brook › Log';
  await change({ tabs: ['d_log'] });
  expect(screen.getAllByText(name)).toHaveLength(2);
  for (const link of screen.getAllByText(name)) expect(link).toHaveAttribute('href', '/ui/w/e_brook/d_log');
  expect(reads()).toBe(initial + 2);
  name = 'Beck › Log';
  await change({ renamed: [owner] });
  expect(screen.getAllByText(name)).toHaveLength(2);
  quote = 'Revised entry.';
  await change({ changed: [['d_source', 'b_note']] });
  expect(screen.getAllByText(/Revised entry/)).toHaveLength(2);
  quote = '';
  await change({ deleted: [['d_source', 'b_note']] });
  expect(screen.queryAllByText(/Current passage/)).toHaveLength(0);
  expect(screen.getByLabelText('Your answer')).toBe(editor);
  expect(editor).toHaveValue('Keep this draft');
  expect(reads()).toBe(initial + 8);
});

it.each([
  ['rechecks a new owner rename on both lists', 'matching'],
  ['ignores two batches of 256 unrelated renames', 'unrelated'],
  ['still refreshes on an explicitly broad rename', 'broad'],
  ['discards evidence for cancelled reads after a same-URL answer reload', 'cancelled'],
  ['retains evidence received during the replacement read', 'replacement'],
] as const)('FB-118 %s during a held rehome read', async (_, events) => {
  let owner = 'e_river';
  let name = 'River › Log';
  const held: { release: () => void; signal: AbortSignal | null | undefined; url: string }[] = [];
  const readsReplaced = events === 'cancelled' || events === 'replacement';
  const api = installApi({
    ...baseRoutes(),
    'POST /wiki/questions/q_open/answer': { message: 'Answer saved.' },
    'GET /wiki/questions': ({ query }: Call) => {
      const state = new URLSearchParams(query).get('state')!;
      return {
        slug: 'baisheng',
        writable: true,
        total: 1,
        questions: [
          {
            question: 'q_' + state,
            kind: 'open',
            state,
            text: state + '?',
            createdAt: 1,
            askedBy: null,
            ...(state === 'answered' ? { answer: 'Yes', answeredAt: 2 } : {}),
            items: ['d_log'],
            records: [{ uid: 'd_log', owner, name, document: 1, deleted: 0 }],
          },
        ],
      };
    },
  });
  const fetchFixture = globalThis.fetch;
  let hold = false;
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const response = await fetchFixture(input, init);
    const url = new URL(
      typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
      location.origin,
    );
    if (hold && url.pathname.endsWith('/wiki/questions') && url.searchParams.get('limit') === '50')
      await new Promise<void>((release) => held.push({ release, signal: init?.signal, url: url.href }));
    return response;
  });
  renderApp('/ui/wiki-questions');
  const editor = await screen.findByLabelText('Your answer');
  await userEvent.type(editor, 'Unfinished answer');
  const stream = await openStream();
  const initial = api.find('GET', '/wiki/questions').length;
  const anchor = document.querySelector('[data-live-row="q_answered"]')!;
  let rowTop = 40;
  vi.spyOn(anchor, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, rowTop, 550, 100));
  const scroll = vi.spyOn(window, 'scrollBy').mockImplementation((_x, y?: number) => {
    rowTop -= y ?? 0;
  });
  vi.useFakeTimers();
  onTestFinished(() => {
    vi.useRealTimers();
    scroll.mockRestore();
  });
  await act(async () => {
    window.dispatchEvent(new Event('scroll'));
    await vi.advanceTimersByTimeAsync(50);
  });
  const change = async (scope: object) =>
    act(async () => {
      stream.emit('wiki', { wiki: 'baisheng', change: 'applied', scope });
      await vi.advanceTimersByTimeAsync(1100);
    });
  hold = true;
  owner = 'e_brook';
  name = 'Brook › Log';
  await change({ tabs: ['d_log'] });
  expect(held).toHaveLength(2);
  expect(screen.getAllByText('River › Log')).toHaveLength(2);
  name = 'Beck › Log';
  if (events === 'matching' || readsReplaced) {
    await change({ renamed: [owner] });
    await change({ names: [owner, 'e_unrelated'] });
  } else if (events === 'unrelated') {
    await change({ renamed: Array.from({ length: 256 }, (_, i) => 'e_before_' + i) });
    await change({ renamed: Array.from({ length: 256 }, (_, i) => 'e_after_' + i) });
  } else {
    await change({ renamed: 'many' });
  }
  expect(api.find('GET', '/wiki/questions')).toHaveLength(initial + 2);
  if (readsReplaced) {
    await act(async () => {
      screen.getByRole('button', { name: 'Answer q_open' }).click();
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(api.find('POST', '/wiki/questions/q_open/answer')).toHaveLength(1);
    expect(held).toHaveLength(4);
    expect(held.slice(0, 2).every(({ signal }) => signal?.aborted)).toBe(true);
    expect(held.slice(2).map(({ url }) => url)).toEqual(held.slice(0, 2).map(({ url }) => url));
    if (events === 'replacement') {
      name = 'Brookside › Log';
      await change({ renamed: [owner] });
    }
  }
  rowTop += 35;
  hold = false;
  await act(() => {
    held.forEach(({ release }) => release());
    return Promise.resolve();
  });
  expect(screen.getAllByText(readsReplaced ? 'Beck › Log' : 'Brook › Log')).toHaveLength(2);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(2200);
  });
  const expectedReads = events === 'unrelated' ? 2 : events === 'replacement' ? 6 : 4;
  expect(api.find('GET', '/wiki/questions')).toHaveLength(initial + expectedReads);
  expect(
    screen.getAllByText(
      name === 'Brookside › Log' ? name : events === 'unrelated' ? 'Brook › Log' : 'Beck › Log',
    ),
  ).toHaveLength(2);
  expect(document.querySelector('[data-live-row="q_answered"]')).toBe(anchor);
  expect(screen.getByLabelText('Your answer')).toBe(editor);
  expect(editor).toHaveValue(readsReplaced ? '' : 'Unfinished answer');
  expect(scroll).toHaveBeenCalledWith(0, 35);
  expect(rowTop).toBe(40);
});
