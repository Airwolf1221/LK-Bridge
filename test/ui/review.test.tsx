// @vitest-environment jsdom
/**
 * v3 F3.4 (ADR 0055): the Review page (agents' direct writes at scope write: the queue, an item's diff, Mark reviewed,
 * Mark all reviewed with the count confirmed), Revert (the targets read live shown first; a partial revert needs a
 * deliberate tick; the password again before anything is sent), the Overview's count, and (v3 F12, ADR 0081) the items
 * grouped by workstream and connection, Revert only where it can put something back, and the safety rails and the pack
 * tools' switches gone.
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { ARKONA_PACK } from '../../src/packs/arkona.js';
import { baseRoutes, installApi, profiles, renderApp, useDom, type Call } from './helpers';

useDom();

/** ADR 0081: the bridge asks no fresh code for these actions: the route answers at once, and no step-up is sent. */
function answersAtOnce(then: (c: Call) => unknown) {
  return {
    route: then,
    reauth: () => ({
      status: 500,
      body: { error: { code: 'NOT_ASKED', message: 'ADR 0081: no step-up here.' } },
    }),
  };
}

/** ADR 0081: no step-up dialog: the action goes straight on. */
const reauthenticate = async (_user: ReturnType<typeof userEvent.setup>) => {
  await Promise.resolve();
  expect(screen.queryByRole('dialog', { name: 'Confirm it’s you' })).toBeNull();
};

const item = (over: Record<string, unknown> = {}) => ({
  jobId: 'job_direct1',
  projectId: 'lkp_baisheng',
  createdAt: Date.now() - 60_000,
  finishedAt: Date.now() - 59_000,
  status: 'succeeded',
  agent: { principalId: 'pat_claude', name: 'Claude Code (PAT)', profile: 'claude-code' },
  tool: 'write_page',
  summary: 'write_page append on “Ashgate” (Main): 1 block added',
  pages: [{ id: 'ashg0001', name: 'Ashgate' }],
  reviewed: null,
  revert: null,
  ...over,
});

const detail = {
  ...item(),
  pageChanges: [
    {
      page: { id: 'ashg0001', name: 'Ashgate' },
      changes: [
        {
          key: 'text:d1',
          kind: 'text',
          what: 'page text',
          steps: [1],
          uncertain: false,
          document: { id: 'd1', name: 'Main' },
          markdownDiff: {
            added: 1,
            removed: 0,
            hunks: [
              {
                beforeStart: 1,
                beforeLines: 1,
                afterStart: 1,
                afterLines: 2,
                lines: [
                  { kind: 'same', text: 'A walled town.' },
                  { kind: 'add', text: 'The gate was rebuilt in stone.' },
                ],
              },
            ],
          },
        },
        {
          key: 'facts:ashg0001',
          kind: 'facts',
          what: 'sidebar facts',
          steps: [3],
          uncertain: false,
          facts: [{ key: 'Scope', before: 'A walled town', after: 'A walled port town' }],
        },
      ],
    },
  ],
  revertable: { ok: true, reason: null },
};

const reviewRoutes = (items = [item()]) => ({
  'GET /review': {
    items,
    facets: { profiles: ['claude-code'], tools: ['write_page'] },
    counts: { unreviewed: items.length, matching: items.length },
  },
  'GET /review/job_direct1': { item: detail },
  'GET /review/counts': { unreviewed: items.length, byProject: { baisheng: items.length } },
});

describe('the Review page', () => {
  it('lists a direct write with its agent, tool, summary and pages; shows its diff; Mark reviewed sends its id', async () => {
    const user = userEvent.setup();
    const api = installApi({
      ...baseRoutes(),
      ...reviewRoutes(),
      'POST /review/mark': { marked: ['job_direct1'] },
    });
    renderApp('/ui/lk-review');
    expect(
      await screen.findByText('write_page append on “Ashgate” (Main): 1 block added'),
    ).toBeInTheDocument();
    expect(screen.getByText(/Claude Code \(PAT\) \(claude-code\) · write_page/)).toBeInTheDocument();
    expect(screen.getByText('Pages: Ashgate')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Show the changes' }));
    expect(await screen.findByText('The gate was rebuilt in stone.')).toBeInTheDocument();
    expect(screen.getByRole('cell', { name: 'A walled port town' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Mark reviewed' }));
    await screen.findByText('Marked reviewed.');
    expect(api.find('POST', '/review/mark').at(-1)!.body).toEqual({ ids: ['job_direct1'] });
  });

  it('“Mark all reviewed” confirms the count and sends it with the filter', async () => {
    const user = userEvent.setup();
    const api = installApi({
      ...baseRoutes(),
      ...reviewRoutes([item(), item({ jobId: 'job_direct2' })]),
      'POST /review/mark-all': { marked: ['job_direct1', 'job_direct2'] },
    });
    renderApp('/ui/lk-review');
    await user.click(await screen.findByRole('button', { name: 'Mark all reviewed (2)' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText('Mark 2 items reviewed?')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Mark all reviewed' }));
    await waitFor(() => expect(api.find('POST', '/review/mark-all')).toHaveLength(1));
    expect(api.find('POST', '/review/mark-all')[0]!.body).toEqual({ filter: {}, expect: 2, confirm: true });
  });

  it('Revert shows what would be put back, needs a tick for a partial revert, then the password', async () => {
    const user = userEvent.setup();
    const gate = answersAtOnce(() => ({ revert: { revertJobId: 'job_revert1', message: 'submitted' } }));
    const api = installApi({
      ...baseRoutes(),
      ...reviewRoutes(),
      'GET /jobs/job_direct1/revert': {
        preview: {
          jobId: 'job_direct1',
          projectId: 'lkp_baisheng',
          eligible: { ok: true },
          ready: 1,
          notReverted: 1,
          targets: [
            {
              key: 'text:d1',
              kind: 'text',
              page: { id: 'ashg0001', name: 'Ashgate' },
              what: 'page text',
              state: 'ready',
              detail: '1 block write',
            },
            {
              key: 'facts:ashg0001',
              kind: 'facts',
              page: { id: 'ashg0001', name: 'Ashgate' },
              what: 'sidebar facts',
              state: 'changed',
              detail: 'the sidebar has changed since the job',
              differences: [
                { path: 'PROPERTIES Scope', expected: 'A walled port town', actual: 'Edited by hand' },
              ],
            },
          ],
        },
      },
      'POST /jobs/job_direct1/revert': gate.route,
      'POST /security/reauth': gate.reauth,
    });
    renderApp('/ui/lk-review');
    await user.click(await screen.findByRole('button', { name: 'Revert…' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText('Revert part of this job?')).toBeInTheDocument();
    expect(within(dialog).getByText('will be put back')).toBeInTheDocument();
    expect(within(dialog).getByText('changed since: not reverted')).toBeInTheDocument();
    expect(within(dialog).getByText(/now Edited by hand/)).toBeInTheDocument();
    const go = within(dialog).getByRole('button', { name: 'Revert the rest' });
    expect(go).toBeDisabled();
    await user.click(within(dialog).getByRole('checkbox'));
    await user.click(go);
    await reauthenticate(user);
    await screen.findByText('Revert submitted.');
    // CR-2026-11-R2 (R2-23): a partial revert names the targets the owner confirmed (the preview's ready set).
    expect(api.find('POST', '/jobs/job_direct1/revert').at(-1)!.body).toEqual({
      confirm: true,
      confirmPartial: true,
      confirmed: ['text:d1'],
    });
  });

  it('a revert that cannot apply says why and sends nothing', async () => {
    const user = userEvent.setup();
    const api = installApi({
      ...baseRoutes(),
      ...reviewRoutes(),
      'GET /jobs/job_direct1/revert': {
        preview: {
          jobId: 'job_direct1',
          projectId: 'lkp_baisheng',
          eligible: { ok: false, code: 'IS_A_REVERT', message: 'A revert is never itself reverted.' },
          ready: 0,
          notReverted: 0,
          targets: [],
        },
      },
    });
    renderApp('/ui/lk-review');
    await user.click(await screen.findByRole('button', { name: 'Revert…' }));
    await screen.findByText('A revert is never itself reverted.');
    expect(api.find('POST', '/jobs/job_direct1/revert')).toEqual([]);
  });
});

describe('the Overview', () => {
  it('shows how many direct writes wait for review, linked to Review', async () => {
    installApi({
      ...baseRoutes(),
      'GET /overview': {
        health: { lk: { ok: true }, keyRole: 'ADMIN', plan: 'ok', checkedAt: Date.now() },
        controls: {
          writesPaused: false,
          draining: false,
          readOnly: false,
          readOnlyOverride: null,
          writersMax: 2,
          allowMemberAdmin: false,
        },
        activeJobs: { total: 0, running: 0, queued: 0, waiting: 0, paused: 0, uncertain: 0 },
        errorsLastHour: { count: 0, capped: false },
        pendingProposals: 0,
        unreviewedDirectWrites: 4,
        writes: { state: 'running', perMinute: 0 },
        budget: null,
      },
    });
    renderApp('/ui/');
    const link = await screen.findByRole('link', { name: 'direct writes to review' });
    expect(link.closest('.stat')).toHaveTextContent('4');
  });
});

describe('the Review page, v3 F12 (ADR 0081, D2)', () => {
  it('groups the items by workstream, then connection, each group with its own Mark reviewed; Revert only where something can be put back', async () => {
    const user = userEvent.setup();
    const api = installApi({
      ...baseRoutes(),
      ...reviewRoutes([
        item({ workstream: 'Ashgate rewrite', connection: 'Claude' }),
        item({
          jobId: 'job_direct2',
          workstream: 'Ashgate rewrite',
          connection: 'Claude',
          revertible: false,
        }),
        item({ jobId: 'job_direct3', workstream: null, connection: 'ChatGPT' }),
      ]),
      'POST /review/mark': { marked: ['job_direct1', 'job_direct2'] },
    });
    renderApp('/ui/lk-review');
    const ash = await screen.findByRole('region', { name: 'Ashgate rewrite · Claude' });
    const none = screen.getByRole('region', { name: 'No workstream · ChatGPT' });
    expect(within(ash).getAllByRole('listitem')).toHaveLength(2);
    expect(within(none).getAllByRole('listitem')).toHaveLength(1);
    // Revert shows only on an item something of which can be put back.
    expect(within(ash).getAllByRole('button', { name: 'Revert…' })).toHaveLength(1);
    expect(within(none).getAllByRole('button', { name: 'Revert…' })).toHaveLength(1);
    await user.click(within(ash).getByRole('button', { name: 'Mark reviewed (2)' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog).toHaveTextContent('Mark 2 items reviewed?');
    await user.click(within(dialog).getByRole('button', { name: 'Mark reviewed' }));
    await waitFor(() => expect(api.find('POST', '/review/mark')).toHaveLength(1));
    expect(api.find('POST', '/review/mark')[0]!.body).toEqual({ ids: ['job_direct1', 'job_direct2'] });
  });
});

// R4 B21: the three card fixes F12 reported, on the shapes the server gives for a direct create
// (test/review/r4-b21-card-fixes.test.ts checks those shapes against the real review data).
describe('the Review card fixes, R4 B21', () => {
  const made = item({
    jobId: 'job_made1',
    tool: 'arkona_create_character',
    summary: 'arkona_create_character: Card Fixes (Working): 1 new page',
    pages: [{ id: 'cardfix1', name: 'Card Fixes - Character Reference' }],
    revertible: true,
  });
  const madeDetail = {
    ...made,
    pageChanges: [
      {
        page: { id: 'cardfix1', name: 'Card Fixes - Character Reference' },
        changes: [
          {
            key: 'entity:resource:cardfix1',
            kind: 'entity',
            what: 'a page the job made ([BWRK] Card Fixes - Character Reference)',
            steps: [3],
            uncertain: false,
            fields: [
              { field: 'name', before: null, after: '[BWRK] Card Fixes - Character Reference' },
              { field: 'parent', before: null, after: '[INDEX] Working' },
            ],
            facts: [
              { key: 'Reference Type', before: null, after: 'Compact Character Reference' },
              { key: 'Status', before: null, after: 'Working' },
              { key: 'Race / Species', before: null, after: 'Human' },
            ],
            covers: { writes: 18, what: ['name and tags', 'sidebar rows', 'page text'] },
          },
        ],
      },
    ],
    revertable: { ok: true, reason: null },
  };

  it('a created page’s sidebar rows collapse into one line: the page’s own, its rows listed under it', async () => {
    const user = userEvent.setup();
    installApi({
      ...baseRoutes(),
      ...reviewRoutes([made]),
      'GET /review/job_made1': { item: madeDetail },
    });
    renderApp('/ui/lk-review');
    const card = (await screen.findByText(made.summary)).closest('li')!;
    await user.click(within(card).getByRole('button', { name: 'Show the changes' }));
    const page = await within(card).findByRole('heading', { name: 'Card Fixes - Character Reference' });
    const section = page.closest('section')!;
    // ONE change for the page, the job's writes to it folded into its line.
    expect(section.querySelectorAll('.review-change')).toHaveLength(1);
    expect(
      within(section).getByText(/With the job’s 18 writes to it \(name and tags, sidebar rows, page text\)/),
    ).toBeInTheDocument();
    expect(within(section).queryByText(/part of a page the job made/)).toBeNull();
    // Its rows, one line each under it.
    const rows = within(section).getAllByRole('row').slice(1);
    expect(rows.map((r) => r.textContent)).toEqual([
      'Reference Type(none)Compact Character Reference',
      'Status(none)Working',
      'Race / Species(none)Human',
    ]);
  });

  it('Revert is hidden where there is nothing to revert, and shown where there is', async () => {
    installApi({
      ...baseRoutes(),
      ...reviewRoutes([
        made,
        item({ jobId: 'job_nothing', summary: 'set_facts: nothing changed', revertible: false }),
      ]),
    });
    renderApp('/ui/lk-review');
    const withRevert = (await screen.findByText(made.summary)).closest('li')!;
    const nothing = screen.getByText('set_facts: nothing changed').closest('li')!;
    expect(within(withRevert).getByRole('button', { name: 'Revert…' })).toBeInTheDocument();
    expect(within(nothing).queryByRole('button', { name: 'Revert…' })).toBeNull();
  });

  it('Revert of a create: the preview says the untouched Working page it made is deleted, and the revert sends that', async () => {
    const user = userEvent.setup();
    const gate = answersAtOnce(() => ({ revert: { revertJobId: 'job_revert9', message: 'submitted' } }));
    const api = installApi({
      ...baseRoutes(),
      ...reviewRoutes([made]),
      'GET /review/job_made1': { item: madeDetail },
      'GET /jobs/job_made1/revert': {
        preview: {
          jobId: 'job_made1',
          projectId: 'lkp_baisheng',
          eligible: { ok: true },
          ready: 1,
          notReverted: 0,
          targets: [
            {
              key: 'entity:resource:cardfix1',
              kind: 'entity',
              page: { id: 'cardfix1', name: 'Card Fixes - Character Reference' },
              what: 'a page the job made ([BWRK] Card Fixes - Character Reference)',
              state: 'ready',
              // The server's own words (src/review/entity-undo.ts), as test/review/r4-b21-card-fixes.test.ts reads them.
              detail: 'a page the job made, untouched since: deleted (a copy is kept first)',
            },
          ],
        },
      },
      'POST /jobs/job_made1/revert': gate.route,
      'POST /security/reauth': gate.reauth,
    });
    renderApp('/ui/lk-review');
    const card = (await screen.findByText(made.summary)).closest('li')!;
    await user.click(within(card).getByRole('button', { name: 'Revert…' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText(/untouched since: deleted \(a copy is kept first\)/)).toBeInTheDocument();
    expect(within(dialog).getByText('will be put back')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: /^Revert/ }));
    await reauthenticate(user);
    await screen.findByText('Revert submitted.');
    expect(api.find('POST', '/jobs/job_made1/revert').at(-1)!.body).toEqual({
      confirm: true,
      confirmPartial: false,
    });
  });
});

// v3 F12 (ADR 0081): the safety rails (Clients & Access) and the pack tools' "always propose" switches (Packs) are
// gone: an agent's scope alone decides. Their tests went with them; these check that neither is offered.
describe('the safety rails and the tools’ switches are gone (v3 F12)', () => {
  it('Clients & Access shows no safety rails card', async () => {
    const writer = profiles.find((p) => p.scope === 'write') ?? profiles[0]!;
    installApi({
      ...baseRoutes(),
      'GET /clients': {
        profiles: [{ ...writer, scope: 'write' }],
        defaultScope: 'read',
        connections: [],
        settings: { autoRemoveDays: 30, staleAfterDays: 14 },
        kinds: ['claude', 'chatgpt', 'claude-code', 'other'],
        scopes: ['read', 'propose', 'write'],
      },
    });
    renderApp('/ui/clients');
    expect(await screen.findAllByText(writer.label)).not.toHaveLength(0);
    expect(screen.queryByRole('heading', { name: /Safety rails/ })).toBeNull();
    expect(screen.queryByRole('switch', { name: /Always propose/ })).toBeNull();
  });

  it('the Packs page shows no tool switches', async () => {
    const pack = {
      id: 'arkona',
      name: 'Arkona',
      prefix: 'arkona_',
      rules: ARKONA_PACK.rules,
      version: 5,
      governance: ARKONA_PACK.governance,
      approved: null,
      drift: null,
      seed: ARKONA_PACK.seed,
      attachments: [],
      tools: ['arkona_create_character', 'arkona_add_character_art'],
      versions: [],
    };
    installApi({ ...baseRoutes(), 'GET /packs': { packs: [pack] } });
    renderApp('/ui/packs');
    expect(await screen.findAllByText(/Arkona/)).not.toHaveLength(0);
    expect(screen.queryByRole('switch', { name: /Always propose/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Save tool switches' })).toBeNull();
  });
});

describe('the Review page, R4 A1-21: a revert’s follow-ups', () => {
  const reverted = (followUps: Record<string, unknown>) =>
    item({
      tool: 'lk_api_write',
      summary: 'deleteAsset “Torch”',
      revert: {
        id: 7,
        revertJobId: 'job_rev1',
        state: 'succeeded',
        partial: false,
        createdAt: Date.now() - 30_000,
        finishedAt: Date.now() - 29_000,
        followUps,
      },
    });

  it('a revert whose follow-ups did not bring everything back says what is not back; Bring back the rest runs them again', async () => {
    const user = userEvent.setup();
    const api = installApi({
      ...baseRoutes(),
      ...reviewRoutes([
        reverted({
          state: 'incomplete',
          notBack: ['Torch'],
          problems: ['the upload job ended failed'],
          idsChanged: [],
          linkedFrom: [],
        }),
      ]),
      'POST /jobs/job_direct1/revert/follow-ups': answersAtOnce(() => ({
        followUps: { status: 'running', revertJobId: 'job_rev1', followUps: 1 },
      })).route,
    });
    renderApp('/ui/lk-review');
    expect(await screen.findByText('reverted, incomplete')).toBeInTheDocument();
    expect(screen.getByText('Torch')).toBeInTheDocument();
    expect(screen.getByText('the upload job ended failed')).toBeInTheDocument();
    // Revert is not offered again (the job was reverted); its follow-ups are.
    expect(screen.queryByRole('button', { name: 'Revert…' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Bring back the rest' }));
    await waitFor(() => expect(api.find('POST', '/jobs/job_direct1/revert/follow-ups')).toHaveLength(1));
    expect(api.find('POST', '/jobs/job_direct1/revert/follow-ups')[0]!.body).toEqual({ confirm: true });
  });

  it('a page made again from its copy shows its new id and the pages that linked to the old one', async () => {
    installApi({
      ...baseRoutes(),
      ...reviewRoutes([
        reverted({
          state: 'done',
          notBack: [],
          problems: [],
          idsChanged: [{ oldId: 'oldpage1', newId: 'newpage1', name: 'Ashgate' }],
          linkedFrom: [{ oldId: 'oldpage1', newId: 'newpage1', pages: [{ id: 'atlas001', name: 'Atlas' }] }],
        }),
      ]),
    });
    renderApp('/ui/lk-review');
    expect(
      await screen.findByText(/Made again with a new id: Ashgate \(oldpage1 → newpage1\)/),
    ).toBeInTheDocument();
    expect(screen.getByText(/Linked to the old oldpage1 \(relink to newpage1\): Atlas/)).toBeInTheDocument();
    expect(screen.queryByText('reverted, incomplete')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Bring back the rest' })).toBeNull();
  });
});
