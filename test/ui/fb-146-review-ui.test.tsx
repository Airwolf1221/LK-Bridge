// @vitest-environment jsdom
/**
 * FB-146, part 2 (issue #272) on Review, in the browser's place (jsdom): a revision with open loose ends shows “2 loose
 * ends”, which opens to each with its words (the old value marked), a link to the passage and to the editor, and
 * “Fine as it is”; then “Worth reading”. “All fine” asks once, naming the count. One with none shows nothing. The
 * findings list has loose ends as a filter of their own, and “All kinds” leaves them out. The owner's saved note says
 * what still has the old date. Names are invented.
 */
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { SavedNote } from '../../ui/src/reader/facts';
import { baseRoutes, installApi, renderApp, useDom, type Call } from './helpers';

useDom();

const NOW = Date.now();
const OLD = 'Kumikas 20th, 4A 611';

const item = (o: Record<string, unknown>) => ({
  revision: 'r_a',
  summary: 'The coronation moved to the 25th',
  state: 'applied',
  housekeeping: false,
  author: 'mcp:Claude desktop/writer',
  who: {
    key: 'mcp:Claude desktop/writer',
    connection: 'Claude desktop',
    profile: 'writer',
    label: 'Claude desktop (writer)',
  },
  tool: 'wiki_set_facts',
  workstream: null,
  entities: [],
  moreEntities: 0,
  reverts: null,
  revertedBy: [],
  reviewed: null,
  appliedAt: NOW,
  createdAt: NOW,
  canRevert: true,
  openFindings: 0,
  ...o,
});

const loose = (n: number) => ({
  finding: `fi_${n}`,
  item: { kind: 'block', uid: `b_${n}` },
  page: { uid: 'e_cor', name: 'The Coronation of Ilsa' },
  words: n === 1 ? `It took place on ${OLD}.` : `She was crowned at her coronation on ${OLD}.`,
  old: OLD,
  reason: `says ${OLD}`,
  href: `/ui/w/the-coronation-of-ilsa/d_1#b_${n}`,
  editHref: `/ui/w/the-coronation-of-ilsa/d_1?edit=d_1#b_${n}`,
});

const routes = (open = [loose(1), loose(2)]) => ({
  ...baseRoutes(),
  'GET /wiki/revisions': { questions: [] },
  'GET /wiki/review': {
    slug: 'baisheng',
    writable: true,
    mode: 'primary',
    total: 2,
    offset: 0,
    counts: { unreviewed: 2, matching: 2, unreviewedMatching: 2 },
    markAll: { count: 2, fingerprint: 'fp' },
    facets: { authors: [] },
    entity: null,
    items: [item({ looseEnds: open.length || undefined }), item({ revision: 'r_b', summary: 'Tidy' })],
    openQuestions: 0,
    openFindings: 0,
  },
  'GET /wiki/review/r_a/loose-ends': () => ({
    revision: 'r_a',
    open,
    worthReading: [
      {
        item: { kind: 'fact', uid: 'f_at' },
        page: { uid: 'e_cor', name: 'The Coronation of Ilsa' },
        words: 'Hall of Tenmoor (day 1: the vigil)',
        reason: 'a role by day: read it against the new date',
        href: '/ui/w/the-coronation-of-ilsa',
      },
    ],
    more: { worthReading: 0, reachedLimit: false },
  }),
  'GET /wiki/findings': { total: 0, findings: [] },
  'POST /wiki/findings/fi_1/fine': { message: 'Fine as it is: fi_1 will not be raised again.' },
  'POST /wiki/review/r_a/loose-ends/fine': {
    closed: 2,
    message: '2 loose ends closed as fine: none will be raised again.',
  },
});

async function opened() {
  const user = userEvent.setup();
  renderApp('/ui/review');
  const row = await screen.findByRole('listitem', { name: 'Revision r_a' });
  const line = within(row).getByTestId('loose-ends');
  await user.click(within(line).getByText('2 loose ends'));
  const list = within(await within(row).findByTestId('loose-ends-open'));
  return { user, row, list };
}

describe('FB-146 loose ends on Review (part 2, UI)', () => {
  it('FB-146 a revision on Review shows its open loose ends and they go as they are fixed', async () => {
    installApi(routes());
    const { row, list } = await opened();
    // Only the revision with loose ends has the line.
    expect(
      within(screen.getByRole('listitem', { name: 'Revision r_b' })).queryByTestId('loose-ends'),
    ).toBeNull();
    const items = list.getAllByRole('listitem');
    expect(items).toHaveLength(2);
    const first = within(items[0]!);
    expect(first.getByTestId('old-value')).toHaveTextContent(OLD);
    expect(first.getByRole('link', { name: 'Read it' })).toHaveAttribute(
      'href',
      '/ui/w/the-coronation-of-ilsa/d_1#b_1',
    );
    expect(first.getByRole('link', { name: 'Open in the editor' })).toHaveAttribute(
      'href',
      '/ui/w/the-coronation-of-ilsa/d_1?edit=d_1#b_1',
    );
    const worth = within(within(row).getByTestId('worth-reading'));
    expect(worth.getByRole('heading', { name: 'Worth reading' })).toBeInTheDocument();
    expect(worth.getByText(/day 1: the vigil/)).toBeInTheDocument();
  });

  it('FB-146 "Fine as it is" closes one for good', async () => {
    const api = installApi(routes());
    const { user, list } = await opened();
    await user.type(list.getByLabelText('Why fi_1 is fine as it is'), 'as first planned');
    await user.click(list.getByRole('button', { name: 'Fine as it is: fi_1' }));
    await waitFor(() => expect(api.find('POST', '/wiki/findings/fi_1/fine')).toHaveLength(1));
    expect(api.find('POST', '/wiki/findings/fi_1/fine')[0]!.body).toEqual({ reason: 'as first planned' });
    expect(await screen.findByText('Fine as it is: fi_1 will not be raised again.')).toBeInTheDocument();
  });

  it('FB-146 "All fine" asks once, naming how many', async () => {
    const api = installApi(routes());
    const { user, row } = await opened();
    await user.click(within(row).getByRole('button', { name: 'All fine' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText('All 2 loose ends fine as they are?')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'All fine' }));
    await waitFor(() => expect(api.find('POST', '/wiki/review/r_a/loose-ends/fine')).toHaveLength(1));
    expect(api.find('POST', '/wiki/review/r_a/loose-ends/fine')[0]!.body).toEqual({
      count: 2,
      confirm: true,
    });
  });

  it('FB-146 the findings list has loose ends as a filter, and All kinds leaves them out', async () => {
    const api = installApi(routes());
    const user = userEvent.setup();
    renderApp('/ui/review');
    const select = await screen.findByLabelText('Finding kind');
    await waitFor(() => expect(api.find('GET', '/wiki/findings').length).toBeGreaterThan(0));
    const q = (c: Call) => new URLSearchParams(c.query);
    expect(q(api.find('GET', '/wiki/findings')[0]!).get('notKind')).toBe('loose_end');
    await user.selectOptions(select, 'loose_end');
    await waitFor(() =>
      expect(api.find('GET', '/wiki/findings').some((c) => q(c).get('kind') === 'loose_end')).toBe(true),
    );
    const last = api
      .find('GET', '/wiki/findings')
      .filter((c) => q(c).get('kind') === 'loose_end')
      .at(-1)!;
    expect(q(last).get('notKind')).toBeNull();
  });

  it('FB-146 the owner\u2019s own edit says what still has the old date and never blocks the save', () => {
    render(
      <SavedNote
        saved={{
          revision: 'r_c',
          findings: [],
          message: 'Saved as r_c.',
          looseEnds: { note: `2 passages still say ${OLD}.`, href: '/ui/w/the-coronation-of-ilsa/d_1#b_1' },
        }}
        onClose={() => {}}
      />,
    );
    const note = screen.getByTestId('loose-ends-note');
    expect(note).toHaveTextContent(`2 passages still say ${OLD}.`);
    expect(within(note).getByRole('link', { name: 'Read it' })).toHaveAttribute(
      'href',
      '/ui/w/the-coronation-of-ilsa/d_1#b_1',
    );
    expect(within(note).getByRole('link', { name: 'See them on Review' })).toHaveAttribute(
      'href',
      '/ui/review?revision=r_c',
    );
    // Saved all the same.
    expect(screen.getByTestId('saved-note')).toHaveTextContent('Saved as r_c.');
  });
});
