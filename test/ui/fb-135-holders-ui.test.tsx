// @vitest-environment jsdom
/**
 * FB-135 (the owner's decisions of 22 December 2026): the reader's “Holders and members” tab, in the browser's place
 * (jsdom). The fake API answers from the real reading functions over the reader world (test/wiki/reader-world.ts).
 *
 * - The Kingdom of Ashar, which Mehrana's second life joined in 5A 912, shows the tab; its Members list her (her person,
 *   the life named) as holding at the date, and an earlier member folded under “Former”, with the dates.
 * - The Salahad Desert lists Ashar City as within it; Mehrana's own page has no such tab (nothing names her so).
 * - The review of #258: “Show more” reads the next page with `offset` and appends it, so a section keeps loading past
 *   the server's cap on one read (lowered here to 60 by the fake API); “Former (n)” counts the whole section's former
 *   entries, not only those loaded.
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeAll, describe, expect, it } from 'vitest';
import { seededRandom } from '../../src/wiki/ids.js';
import { entityPage, holdersTab, readDate } from '../../src/wiki/reader.js';
import { renderDocument } from '../../src/wiki/render.js';
import { WikiService } from '../../src/wiki/service.js';
import { textDate } from '../../src/wiki/written-dates.js';
import type { DateSpec } from '../../src/wiki/dates.js';
import { buildReaderWorld, type ReaderWorld } from '../wiki/reader-world.js';
import type { Call } from './helpers';
import { baseRoutes, installApi, renderApp, useDom } from './helpers';

useDom();

const W = 'arkona';
let svc: WikiService;
let x: ReaderWorld;
beforeAll(() => {
  let t = Date.UTC(2026, 11, 22);
  svc = WikiService.open(':memory:', {
    now: () => (t += 1000),
    random: seededRandom(135),
    liveChecks: false,
  });
  x = buildReaderWorld(svc, W);
  const d = (text: string): DateSpec => {
    const r = textDate(svc.calendar(W), text);
    if ('why' in r) throw new Error(r.why);
    return r.date;
  };
  // An earlier member of Ashar, whose membership ended before the present.
  svc.edit(W, { author: 'owner' }, [
    { op: 'create_entity', ref: '$o', type: 'character', name: 'Old Courtier', firstLife: '$o1' },
    { op: 'link', from: '$o1', property: 'member_of', to: x.ashar, start: d('5A 850'), end: d('5A 890') },
  ]);
  // A guild of 130: 40 members at the present, 90 earlier ones.
  const ops: Parameters<WikiService['edit']>[2][number][] = [
    { op: 'create_entity', ref: '$guild', type: 'institution', name: 'Guild of Lamplighters' },
  ];
  for (let i = 0; i < GUILD; i++) {
    const now = i < 40;
    ops.push(
      {
        op: 'create_entity',
        ref: `$g${i}`,
        type: 'character',
        name: `Lamplighter ${String(i).padStart(3, '0')}`,
        firstLife: `$g${i}_1`,
      },
      {
        op: 'link',
        from: `$g${i}_1`,
        property: 'member_of',
        to: '$guild',
        start: d(`5A ${700 + i}`),
        ...(now ? {} : { end: d('5A 900') }),
      },
    );
  }
  svc.edit(W, { author: 'owner' }, ops);
});
const GUILD = 130;
/** The fake API's cap on one read of a section, lowered from the server's 1,000 so the test stays small. */
const CAP = 60;

const query = (c: Call): Record<string, string> => Object.fromEntries(new URLSearchParams(c.query));
const routes = () => ({
  ...baseRoutes(),
  'GET /wiki/read/info': (c: Call) => ({
    slug: W,
    name: 'Arkona',
    date: readDate(svc, W, query(c).asOf),
    documents: svc.wikiDocuments(W).length,
  }),
  'GET /wiki/read/entity': (c: Call) => {
    const q = query(c);
    return {
      ...entityPage(svc, W, q.ref!, readDate(svc, W, q.asOf), { onPerson: true, life: q.life ?? null }),
    };
  },
  'GET /wiki/read/document': (c: Call) => {
    const d = renderDocument(svc, W, query(c).uid!);
    const owner = d.entity ? svc.store.entity(d.entity) : null;
    return { ...d, entityName: owner?.display_name ?? null, entityAddress: owner?.slug ?? null };
  },
  'GET /wiki/read/holders': (c: Call) => {
    const q = query(c);
    return holdersTab(svc, W, q.ref!, readDate(svc, W, q.asOf), {
      ...(q.section ? { section: q.section } : {}),
      offset: Number(q.offset ?? 0),
      limit: Math.min(CAP, Number(q.limit ?? 50)),
    });
  },
});

describe('FB-135: the Holders and members tab', () => {
  it('lists a polity’s members: those at the date, then the former, folded, with their dates', async () => {
    const user = userEvent.setup();
    installApi(routes());
    renderApp(`/ui/w/${encodeURIComponent('Kingdom of Ashar')}`);
    // One tab's worth shows as a headed section; with more, it is a tab to open.
    const tab = screen.queryByRole('tab', { name: 'Holders and members' });
    if (tab) await user.click(tab);
    const members = within(await screen.findByTestId('holders-members'));
    expect(members.getByRole('heading', { name: /Members/ })).toHaveTextContent('Members (2)');
    const her = members.getByRole('link', { name: 'Mehrana the Twice-Born' });
    expect(her.closest('li')).toHaveTextContent('Mehrana the Twice-Born (Mehrana) from 5A 912');
    const former = members.getByTestId('holders-former-members');
    expect(former).not.toHaveAttribute('open');
    expect(within(former).getByText('Former (1)')).toBeInTheDocument();
    expect(within(former).getByRole('link', { name: 'Old Courtier' }).closest('li')).toHaveTextContent(
      'Old Courtier from 5A 850 until 5A 890',
    );
  });

  it('FB-135 “Show more” reads the next page and appends it, past the cap on one read', async () => {
    const user = userEvent.setup();
    const api = installApi(routes());
    renderApp(`/ui/w/${encodeURIComponent('Guild of Lamplighters')}`);
    const tab = screen.queryByRole('tab', { name: 'Holders and members' });
    if (tab) await user.click(tab);
    const section = await screen.findByTestId('holders-members');
    const members = within(section);
    const shown = () => section.querySelectorAll('li').length;
    expect(members.getByRole('heading', { name: /Members/ })).toHaveTextContent(`Members (${GUILD})`);
    expect(shown()).toBe(50);
    // The whole section's former members, not the ten loaded so far.
    expect(
      within(members.getByTestId('holders-former-members')).getByText('Former (90)'),
    ).toBeInTheDocument();

    await user.click(members.getByRole('button', { name: 'Show more' }));
    await waitFor(() => expect(shown()).toBe(100));
    const more = api.find('GET', '/wiki/read/holders').filter((c) => query(c).section === 'members');
    expect(query(more.at(-1)!)).toMatchObject({ offset: '50', limit: '50' });
    // The second page is appended after the first, in the section's order (current, then former by start date).
    const names = [...section.querySelectorAll('li a')].map((a) => a.textContent);
    expect(names.slice(48, 52)).toEqual([
      'Lamplighter 048',
      'Lamplighter 049',
      'Lamplighter 050',
      'Lamplighter 051',
    ]);
    expect(new Set(names).size).toBe(100);

    // Past the cap on one read (60): the third page still comes.
    await user.click(members.getByRole('button', { name: 'Show more' }));
    await waitFor(() => expect(shown()).toBe(GUILD));
    expect(members.queryByRole('button', { name: 'Show more' })).toBeNull();
    expect(
      within(members.getByTestId('holders-former-members')).getByText('Former (90)'),
    ).toBeInTheDocument();
  });

  it('is absent where nothing names the page', async () => {
    installApi(routes());
    renderApp('/ui/w/Mehrana%20al-Khalid');
    await screen.findByTestId('entity-name');
    await screen.findByRole('tab', { name: /Biography/ });
    expect(screen.queryByRole('tab', { name: 'Holders and members' })).toBeNull();
  });
});
