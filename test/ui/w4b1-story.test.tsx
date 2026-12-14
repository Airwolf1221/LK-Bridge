// @vitest-environment jsdom
/**
 * W4b.1 (ADR 0120): a story in the reader (jsdom). The fake API answers from the real service over the reader world,
 * with a story made by the fiction service's own operations: the Documents page lists the story, and the story page
 * shows its acts, then each chapter position in order with its number, the chapter's dateline and the plan's gate.
 */
import { screen, within } from '@testing-library/react';
import { beforeAll, describe, expect, it } from 'vitest';
import { Fiction } from '../../src/wiki/fiction.js';
import { seededRandom } from '../../src/wiki/ids.js';
import { textDate } from '../../src/wiki/import/dates.js';
import type { DateSpec } from '../../src/wiki/dates.js';
import { WikiService } from '../../src/wiki/service.js';
import { buildReaderWorld } from '../wiki/reader-world.js';
import type { Call } from './helpers';
import { baseRoutes, installApi, renderApp, useDom } from './helpers';

useDom();

const W = 'arkona';
let svc: WikiService;
let story: string;

beforeAll(() => {
  let t = Date.UTC(2026, 11, 14);
  svc = WikiService.open(':memory:', { now: () => (t += 1000), random: seededRandom(12), liveChecks: false });
  buildReaderWorld(svc, W);
  const f = new Fiction(svc, W);
  const d = (s: string) => (textDate(svc.calendar(W), s) as { date: DateSpec }).date;
  const made = f.createStory({
    continuity: 'Main CANON',
    title: 'The River Years',
    acts: ['Ashar', 'Tidegate'],
  });
  svc.edit(W, { author: 'owner' }, made.ops);
  story = made.story;
  const s = () => f.story(story);
  svc.edit(
    W,
    { author: 'owner' },
    f.plan({ story: s(), number: 1, act: 1, title: 'The Ford', gate: 'closed' }).ops,
  );
  svc.edit(
    W,
    { author: 'owner' },
    f.save({ story: s(), number: 1, date: d('4A 120'), place: 'Ashar', markdown: 'The river rose.' }).ops,
  );
  svc.edit(W, { author: 'owner' }, f.plan({ story: s(), number: 2, act: 2, title: 'Tidegate' }).ops);
});

const uidOf = (c: Call) => new URLSearchParams(c.query).get('uid')!;
const routes = () => ({
  ...baseRoutes(),
  'GET /wiki/read/info': () => ({
    wiki: 'live',
    slug: W,
    name: 'Arkona',
    date: { text: '5A 931' },
    trial: false,
  }),
  'GET /wiki/read/documents': () => ({
    documents: svc.wikiDocuments(W),
    stories: new Fiction(svc, W).stories(),
  }),
  'GET /wiki/read/story': (c: Call) => {
    const f = new Fiction(svc, W);
    return f.view(f.story(uidOf(c)));
  },
});

describe('a story in the reader', () => {
  it('is listed on the Documents page', async () => {
    installApi(routes());
    renderApp('/ui/w/documents');
    const list = within(await screen.findByTestId('stories'));
    expect(list.getByRole('link', { name: 'The River Years' })).toHaveAttribute(
      'href',
      `/ui/w/story/${story}`,
    );
    expect(list.getByText(/1 chapter, 2 plans/)).toBeInTheDocument();
  });

  it('shows its acts, then chapters in order with numbers, datelines and the Question Gate', async () => {
    installApi(routes());
    renderApp(`/ui/w/story/${story}`);
    expect(await screen.findByRole('heading', { level: 1, name: 'The River Years' })).toBeInTheDocument();
    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual([
      'Act 1: Ashar',
      'Act 2: Tidegate',
    ]);
    const one = within(screen.getByTestId('chapter-1'));
    expect(one.getByText('Chapter 1: The Ford')).toBeInTheDocument();
    expect(one.getByText(/4A 120 · Ashar/)).toBeInTheDocument();
    expect(one.getByText(/Question Gate closed/)).toBeInTheDocument();
    const two = within(screen.getByTestId('chapter-2'));
    expect(two.getByText(/not written yet/)).toBeInTheDocument();
    expect(two.getByText(/Question Gate open/)).toBeInTheDocument();
  });
});
