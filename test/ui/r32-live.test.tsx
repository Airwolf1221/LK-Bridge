// @vitest-environment jsdom
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it } from 'vitest';
import { type Call, baseRoutes, installApi, openStream, renderApp, useDom } from './helpers';
import { timelineMatch } from '../../ui/src/reader/timeline-common';

useDom();
const info = {
  slug: 'baisheng',
  name: 'Arkona',
  date: { present: true, text: 'Now', presentText: null },
  documents: 0,
};
const item = (uid: string, name: string) => ({
  uid,
  name,
  href: '/ui/w/' + name,
  type: 'place',
  stub: false,
});
const rows = [item('e_a', 'Amber'), item('e_b', 'Bay')];
const browse = {
  entities: rows,
  types: [],
  facets: { species: [], culture: [], lifeState: [], memberOf: [] },
  total: 2,
  offset: 0,
};
const wait = () => act(() => new Promise<void>((r) => setTimeout(r, 160)));

it.each(['browse', 'search?q=harbour'])(
  'keeps %s in order through a rename and a new result until asked',
  async (path) => {
    const api = installApi({
      ...baseRoutes(),
      'GET /wiki/read/info': info,
      'GET /wiki/read/browse': browse,
      'GET /wiki/read/search': { names: rows, passages: [], facts: [] },
      'GET /wiki/read/result-labels': [
        { uid: 'e_a', name: 'Zand', href: '/ui/w/zand', description: 'A port.' },
      ],
    });
    renderApp('/ui/w/' + path);
    const root = within(await screen.findByTestId(path === 'browse' ? 'browse-list' : 'search-results'));
    const stream = await openStream();
    act(() => stream.emit('wiki', { wiki: info.slug, change: 'applied', scope: { entities: ['e_other'] } }));
    await screen.findByRole('button', { name: 'Results changed · refresh' });
    expect(api.find('GET', '/wiki/read/result-labels')).toHaveLength(0);
    act(() =>
      stream.emit('wiki', {
        wiki: info.slug,
        change: 'applied',
        scope: { renamed: ['e_a'], descriptions: ['e_a'] },
      }),
    );
    await waitFor(() => expect(root.getByText('Zand')).toHaveAttribute('href', '/ui/w/zand'), {
      timeout: 2500,
    });
    expect(root.getByText('A port.')).toBeInTheDocument();
    expect(root.getAllByRole('link').map((l) => l.textContent)).toEqual(['Zand', 'Bay']);
    expect(api.find('GET', '/wiki/read/result-labels')).toHaveLength(1);
    await userEvent.click(screen.getByRole('button', { name: 'Results changed · refresh' }));
    expect(root.getByText('Amber')).toBeInTheDocument();
  },
);

it('retains a draft even when another session answers that question, counting only arrivals', async () => {
  let open = [
    {
      question: 'q_a',
      text: 'Which harbour?',
      kind: 'open',
      state: 'open',
      items: [],
      createdAt: Date.now(),
      askedBy: null,
    },
  ];
  const api = installApi({
    ...baseRoutes(),
    'GET /wiki/questions': (c: Call) => {
      const questions = c.query.includes('answered') ? [] : open;
      return { slug: info.slug, writable: true, total: questions.length, questions };
    },
  });
  renderApp('/ui/wiki-questions');
  const words = await screen.findByLabelText('Your answer');
  await userEvent.type(words, 'On the western shore');
  const stream = await openStream();
  const n = api.find('GET', '/wiki/questions').length;
  act(() => stream.emit('wiki', { wiki: info.slug, change: 'applied', scope: { maps: ['m'] } }));
  await wait();
  expect(api.find('GET', '/wiki/questions')).toHaveLength(n);
  open = [{ ...open[0]!, question: 'q_b', text: 'Which sea?' }];
  act(() =>
    stream.emit('wiki', { wiki: info.slug, change: 'question', scope: { questions: ['q_a', 'q_b'] } }),
  );
  await screen.findByText('Which sea?');
  expect(words).toHaveValue('On the western shore');
  expect(screen.getByText(/This question has left/)).toBeVisible();
  expect(screen.getByText(/1 new above/)).toBeVisible();
  await userEvent.click(screen.getByRole('button', { name: 'Discard draft' }));
  expect(words).not.toBeInTheDocument();
});

it('a specific timeline follows its own participants and categories, Chronology follows new events', () => {
  const lane = timelineMatch([{ kind: 'entity', entity: 'e_a' }], undefined);
  expect(lane({ pages: ['e_b'] })).toBe(false);
  expect(lane({ pages: ['e_a'] })).toBe(true);
  expect(lane({ types: ['event'] })).toBe(true);
  const all = timelineMatch([{ kind: 'all' }], undefined);
  expect(all({ events: ['e_new'] })).toBe(true);
  expect(all({ maps: ['e_other'] })).toBe(false);
  expect(all({ events: 'many' })).toBe(true);
});

it('a running batch reports progress without fetching the grid again', async () => {
  let done = 1;
  const api = installApi({
    ...baseRoutes(),
    'GET /wiki/read/info': info,
    'GET /wiki/gallery/list': {
      writable: true,
      total: 0,
      unreviewed: 0,
      images: [],
      next: null,
      batches: [{ uid: 'ib_a', name: 'Portraits', state: 'running', count: 0 }],
    },
    'GET /wiki/gallery/import/batch': () => ({ progress: { phase: 'storing', done, total: 10 } }),
  });
  renderApp('/ui/w/gallery');
  await screen.findByText(/1 of 10/);
  const stream = await openStream();
  done = 8;
  act(() => stream.emit('wiki', { wiki: info.slug, change: 'images', scope: { progress: ['ib_a'] } }));
  await screen.findByText(/8 of 10/);
  expect(api.find('GET', '/wiki/gallery/list')).toHaveLength(1);
});

it('holds checklist updates while paused and resumes with one read', async () => {
  let checklist = 'Look for maps';
  const api = installApi({
    ...baseRoutes(),
    'GET /wiki/read/info': info,
    'GET /wiki/read/types': () => ({
      writable: false,
      types: [{ key: 'place', label: 'Place', fields: [], lifecycle: [], entities: 2, checklist }],
    }),
  });
  renderApp('/ui/w/types');
  await screen.findByText(checklist);
  const stream = await openStream();
  await userEvent.click(screen.getByRole('button', { name: 'Pause' }));
  checklist = 'Check the terrain';
  act(() => {
    stream.emit('wiki', { wiki: info.slug, change: 'applied', scope: { collections: ['co_a'] } });
    for (let i = 0; i < 4; i++)
      stream.emit('wiki', {
        wiki: info.slug,
        change: 'applied',
        revision: 'r_' + i,
        scope: { types: ['place'] },
      });
  });
  await wait();
  expect(api.find('GET', '/wiki/read/types')).toHaveLength(1);
  await userEvent.click(screen.getByText('4 changes waiting · show'));
  await screen.findByText(checklist);
  expect(api.find('GET', '/wiki/read/types')).toHaveLength(2);
});

it('E-25 keeps answer, ruling, settlement and reset drafts after a failed live GET and retry', async () => {
  let failed = false;
  const q = {
    question: 'q_a',
    text: 'Where?',
    kind: 'open',
    items: ['e_a'],
    createdAt: Date.now(),
    askedBy: null,
  };
  installApi({
    ...baseRoutes(),
    'GET /wiki/questions': (c: Call) =>
      failed
        ? { status: 503, body: { error: { message: 'Refresh failed' } } }
        : {
            slug: info.slug,
            writable: true,
            total: 1,
            questions: [
              c.query.includes('answered')
                ? {
                    ...q,
                    question: 'q_b',
                    state: 'answered',
                    answer: 'Here',
                    answeredAt: Date.now(),
                    carryOut: { state: 'nothing_to_change', decisionVersion: 'v' },
                  }
                : { ...q, state: 'open', point: { uid: 'p_a', state: 'open', text: 'Location' } },
            ],
          },
  });
  renderApp('/ui/wiki-questions');
  await userEvent.type(await screen.findByLabelText('Your answer'), 'West');
  await userEvent.click(screen.getByLabelText(/keep my words/));
  await userEvent.type(screen.getByLabelText(/What the ruling/), 'Shore');
  await userEvent.click(screen.getByLabelText(/settles all/));
  await userEvent.click(screen.getByText('Set back'));
  await userEvent.type(screen.getByLabelText('Reason'), 'Check');
  const stream = await openStream();
  failed = true;
  act(() =>
    stream.emit('wiki', { wiki: info.slug, change: 'question', scope: { questions: ['q_a', 'q_b'] } }),
  );
  await waitFor(() => expect(screen.getAllByText(/Refresh failed/)).toHaveLength(2));
  failed = false;
  for (const b of screen.getAllByRole('button', { name: /retry|try again/i })) await userEvent.click(b);
  await waitFor(() => expect(screen.queryByText(/Refresh failed/)).toBeNull());
  expect(screen.getByLabelText('Your answer')).toHaveValue('West');
  expect(screen.getByLabelText(/What the ruling/)).toHaveValue('Shore');
  expect(screen.getByLabelText(/settles all/)).toBeChecked();
  expect(screen.getByLabelText('Reason')).toHaveValue('Check');
});
