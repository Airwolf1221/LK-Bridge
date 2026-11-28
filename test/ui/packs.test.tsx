// @vitest-environment jsdom
/**
 * v3 F3a (ADR 0050): the Packs page. It shows a pack's state (approved, drift), its governance sources and versions, its
 * projects and templates, its rules read-only, and its token maps; "Approve this pack version" and "Save token maps" ask
 * for a confirmation and the password again before anything is sent.
 */
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { ARKONA_PACK } from '../../src/packs/arkona.js';
import { baseRoutes, installApi, renderApp, useDom, type Call } from './helpers';

useDom();

const pack = (over: Record<string, unknown> = {}) => ({
  id: 'arkona',
  name: 'Arkona',
  prefix: 'arkona_',
  rules: ARKONA_PACK.rules,
  version: 2,
  governance: ARKONA_PACK.governance,
  approved: {
    version: 1,
    at: Date.UTC(2026, 10, 16),
    by: 'owner',
    sources: [
      { key: 'character-architecture', version: 'v4' },
      { key: 'source-formatting', version: 'v9' },
      { key: 'tagging-standard', version: 'v18' },
    ],
  },
  drift: null,
  seed: 'arkona-2026-11-16',
  attachments: [
    {
      projectId: 'lkp_arkona',
      projectName: 'arkona',
      served: true,
      templates: {
        core: 'bffw83fb',
        compact: 'exl4dzki',
        art: 'g7gdpoe6',
        relationship: 'krkreawl',
        general: 'ie08m47o',
        index: 'zaomdr49',
      },
      notes: [],
      attachedAt: 1,
      attachedBy: 'seed',
    },
  ],
  tools: ['arkona_create_character'],
  versions: [
    { version: 2, reason: 'token maps edited on the Packs page', approved: null, createdAt: 2 },
    { version: 1, reason: 'seed', approved: {}, createdAt: 1 },
  ],
  ...over,
});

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

describe('the Packs page', () => {
  it('is in the navigation under Setup, and shows the pack: state, sources, projects, rules', async () => {
    installApi({ ...baseRoutes(), 'GET /packs': { packs: [pack()] } });
    // v3 F3c: from another page, the Packs link is reached by opening the Setup group first.
    const user = userEvent.setup();
    renderApp('/ui');
    const nav = await screen.findByRole('navigation', { name: 'Main' });
    const setup = within(nav).getByRole('button', { name: 'Setup' });
    expect(setup).toHaveAttribute('aria-expanded', 'false');
    expect(within(nav).queryByRole('link', { name: 'Packs' })).toBeNull();
    await user.click(setup);
    expect(setup).toHaveAttribute('aria-expanded', 'true');
    await user.click(within(nav).getByRole('link', { name: 'Packs' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Packs' })).toBeInTheDocument();
    expect(within(nav).getByRole('link', { name: 'Packs' })).toHaveAttribute('aria-current', 'page');
    const card = screen.getByRole('heading', { name: /Arkona/ }).closest('section')!;
    expect(within(card).getByText('rules changed since approval')).toBeInTheDocument();
    expect(within(card).getAllByText('arkona_create_character').length).toBeGreaterThan(0);
    const sources = within(card).getByText('Controlled Native Tagging Standard').closest('tr')!;
    expect(within(sources).getByText('v18')).toBeInTheDocument();
    expect(within(card).getByText(/core: bffw83fb/)).toBeInTheDocument();
    expect(within(card).getByRole('table', { name: 'Character roles' })).toBeInTheDocument();
    expect(within(card).getByText(/token maps edited on the Packs page/)).toBeInTheDocument();
  });

  it('v3 F3b: shows the owner table, the AU ruling and each source’s pinned sections with their state', async () => {
    const user = userEvent.setup();
    installApi({
      ...baseRoutes(),
      'GET /packs': { packs: [pack()] },
      'GET /packs/arkona/governance': {
        governance: {
          state: 'changed',
          message:
            'Arkona’s governance changed: Source Formatting (pinned section “Approved Hierarchy and Standardised Navigation”).',
          version: 2,
          approvedVersion: 1,
          sources: [
            {
              key: 'source-formatting',
              name: 'Source Formatting',
              project: 'arkona',
              resourceId: 'cn8v87hh',
              documentId: 'l41y28c8',
              approved: 'v9',
              current: 'v10',
              digest: 'x',
              state: 'changed',
              sections: [
                { heading: 'Page Names and Templates', found: 'Page Names and Templates', state: 'same' },
                {
                  heading: 'Nation-Centred Territorial Navigation',
                  found: 'Nation-Centred Territorial Navigation',
                  state: 'same',
                },
                {
                  heading: 'Approved Hierarchy and Standardised Navigation',
                  found: 'Approved Hierarchy and Standardised Navigation',
                  state: 'changed',
                },
                {
                  heading: 'Active Template Suite and Sidebar Collections',
                  found: 'Active Template Suite and Sidebar Collections',
                  state: 'same',
                },
              ],
            },
          ],
        },
      },
    });
    renderApp('/ui/packs');
    const card = (await screen.findByRole('heading', { name: /Arkona/ })).closest('section')!;
    const owners = within(card).getByRole('table', { name: 'Owner types' });
    const polity = within(owners).getByText('Polity').closest('tr')!;
    expect(within(polity).getByText(/<Continent> Polities; a nation index/)).toBeInTheDocument();
    expect(
      within(owners).getByText(/racialGroup: \{Name\} - Racial Group Reference in Races of Arkona/),
    ).toBeInTheDocument();
    expect(within(card).getByText(/AU in place of CANON \(Continuity Type AU\)/)).toBeInTheDocument();
    expect(within(card).getByText(/Ruling \(2026-11-16\)/)).toBeInTheDocument();
    // v3 F3d (ADR 0053): where the lifecycle tag goes, per project.
    expect(
      within(card).getByText('first (it leads) on arkona; last on every other project'),
    ).toBeInTheDocument();
    const formatting = card.querySelector('[data-sections="source-formatting"]')!;
    expect(formatting.textContent).toContain('Approved Hierarchy and Standardised Navigation');
    await user.click(within(card).getByRole('button', { name: 'Check governance now' }));
    expect(
      await within(card).findByText(/Approved Hierarchy and Standardised Navigation \(changed\)/),
    ).toBeInTheDocument();
    // Nothing is missing: no picker.
    expect(within(card).queryByRole('table', { name: 'Pinned headings not found' })).toBeNull();
    expect(card.querySelector('[data-sections="character-architecture"]')!.textContent).toBe(
      'the whole page',
    );
  });

  it('warns about drift, checks the governance on request', async () => {
    const user = userEvent.setup();
    const api = installApi({
      ...baseRoutes(),
      'GET /packs': {
        packs: [
          pack({
            version: 1,
            drift: {
              at: 1,
              changed: [
                {
                  key: 'tagging-standard',
                  name: 'Controlled Native Tagging Standard',
                  approved: 'v18',
                  current: 'v19',
                },
              ],
            },
          }),
        ],
      },
      'GET /packs/arkona/governance': {
        governance: {
          state: 'changed',
          message:
            'Arkona’s governance changed since the owner approved the Arkona pack: Controlled Native Tagging Standard.',
          version: 1,
          approvedVersion: 1,
          sources: [
            {
              key: 'tagging-standard',
              name: 'Controlled Native Tagging Standard',
              project: 'arkona',
              resourceId: 'cn8v87hh',
              documentId: 'bfrv43jr',
              approved: 'v18',
              current: 'v19',
              digest: 'x',
              state: 'changed',
            },
          ],
        },
      },
    });
    renderApp('/ui/packs');
    expect(await screen.findByRole('alert')).toHaveTextContent(
      /No tags are computed until you check the rules and approve again/,
    );
    await user.click(screen.getByRole('button', { name: 'Check governance now' }));
    expect(await screen.findByText('v19')).toBeInTheDocument();
    expect(api.find('GET', '/packs/arkona/governance')).toHaveLength(1);
  });

  it('approving asks for a confirmation and the password again, then sends confirm: true', async () => {
    const user = userEvent.setup();
    const gate = answersAtOnce(() => ({
      pack: pack(),
      governance: {
        state: 'current',
        message: 'The pack is approved and its governance sources are as approved.',
        version: 2,
        approvedVersion: 2,
        sources: [],
      },
    }));
    const api = installApi({
      ...baseRoutes(),
      'GET /packs': { packs: [pack()] },
      'POST /packs/arkona/approve': gate.route,
      'POST /security/reauth': gate.reauth,
    });
    renderApp('/ui/packs');
    await user.click(await screen.findByRole('button', { name: 'Approve this pack version' }));
    const confirm = await screen.findByRole('alertdialog');
    expect(confirm).toHaveTextContent(/version 2/);
    await user.click(within(confirm).getByRole('button', { name: 'Approve this version' }));
    expect(screen.queryByRole('dialog', { name: 'Confirm it’s you' })).toBeNull(); // ADR 0081: no step-up
    await screen.findByText(/Arkona version 2 approved\./);
    expect(api.find('POST', '/packs/arkona/approve').at(-1)!.body).toEqual({ confirm: true });
  });

  it('saves edited token maps after a confirmation (a new version)', async () => {
    const user = userEvent.setup();
    const gate = answersAtOnce(() => ({ pack: pack({ version: 3 }) }));
    const api = installApi({
      ...baseRoutes(),
      'GET /packs': { packs: [pack()] },
      'PUT /packs/arkona/tokens': gate.route,
      'POST /security/reauth': gate.reauth,
    });
    renderApp('/ui/packs');
    await user.click(await screen.findByRole('button', { name: 'Add race / species token' }));
    const table = screen.getByRole('table', { name: 'Race / Species tokens' });
    const n = within(table).getAllByRole('row').length - 1;
    await user.type(within(table).getByLabelText(`Race / Species value ${n}`), 'Starborn');
    await user.type(within(table).getByLabelText(`Race / Species token ${n}`), 'Starborn');
    await user.click(screen.getByRole('button', { name: 'Save token maps' }));
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Save token maps' }),
    );
    expect(screen.queryByRole('dialog', { name: 'Confirm it’s you' })).toBeNull(); // ADR 0081: no step-up
    await screen.findByText(/Token maps saved/);
    const sent = api.find('PUT', '/packs/arkona/tokens').at(-1)!.body as {
      race: Record<string, string>;
      confirm: boolean;
    };
    expect(sent.confirm).toBe(true);
    expect(sent.race.Starborn).toBe('Starborn');
    expect(sent.race['Sun Elf']).toBe('Sun Elf');
  });

  it('ADR 0052 amendment: an approval refused for a missing pinned heading shows a picker of the page’s headings; re-mapping asks for the password and sends the choice', async () => {
    const user = userEvent.setup();
    const outline = [
      { heading: 'Controlled Native Tagging Standard', level: 1 },
      { heading: 'Exact Tag Grammar', level: 2 },
      { heading: 'Closed Primary Categories and Specialist Functions', level: 2 },
      { heading: 'Specialist Functions', level: 3 },
    ];
    const missingGov = {
      state: 'rules_changed',
      message: 'The Arkona pack’s rules changed since the owner approved version 1 (now version 2).',
      version: 2,
      approvedVersion: 1,
      sources: [
        {
          key: 'tagging-standard',
          name: 'Controlled Native Tagging Standard',
          project: 'arkona',
          resourceId: 'cn8v87hh',
          documentId: 'bfrv43jr',
          approved: 'v18',
          current: 'v18',
          digest: 'x',
          state: 'same',
          sections: [
            { heading: 'Exact Tag Grammar', found: 'Exact Tag Grammar', state: 'unapproved' },
            { heading: 'Closed Primary Categories', found: null, state: 'missing' },
          ],
          outline,
        },
      ],
    };
    const gate = answersAtOnce(() => ({
      pack: pack({ version: 3 }),
      governance: {
        ...missingGov,
        version: 3,
        sources: [{ ...missingGov.sources[0], outline: undefined, sections: [] }],
      },
    }));
    const api = installApi({
      ...baseRoutes(),
      'GET /packs': {
        packs: [
          pack({
            governance: ARKONA_PACK.governance.map((g) =>
              g.key === 'tagging-standard'
                ? { ...g, sections: ['Exact Tag Grammar', 'Closed Primary Categories'] }
                : g,
            ),
          }),
        ],
      },
      'POST /packs/arkona/approve': {
        status: 409,
        body: {
          error: {
            code: 'GOVERNANCE_SECTION_MISSING',
            message:
              'The pack cannot be approved: Controlled Native Tagging Standard has no section “Closed Primary Categories”.',
            missing: [
              {
                source: 'Controlled Native Tagging Standard',
                key: 'tagging-standard',
                heading: 'Closed Primary Categories',
              },
            ],
            outline: { 'tagging-standard': outline },
            governance: missingGov,
          },
        },
      },
      'POST /packs/arkona/sections': gate.route,
      'POST /security/reauth': gate.reauth,
    });
    renderApp('/ui/packs');
    await user.click(await screen.findByRole('button', { name: 'Approve this pack version' }));
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Approve this version' }),
    );
    const table = await screen.findByRole('table', { name: 'Pinned headings not found' });
    const row = within(table).getByText('Closed Primary Categories').closest('tr')!;
    const picker = within(row).getByLabelText('The page’s heading for “Closed Primary Categories”');
    // The page's headings, in order, with their levels; a heading already pinned cannot be chosen.
    const options = within(picker).getAllByRole('option').slice(1);
    expect(options.map((o) => o.textContent?.replace(/\u00a0/g, ' ').trim())).toEqual([
      'Controlled Native Tagging Standard (level 1)',
      'Exact Tag Grammar (level 2)',
      'Closed Primary Categories and Specialist Functions (level 2)',
      'Specialist Functions (level 3)',
    ]);
    expect(options[1]).toBeDisabled();
    const remap = within(row).getByRole('button', { name: 'Re-map' });
    expect(remap).toBeDisabled();
    await user.selectOptions(picker, 'Closed Primary Categories and Specialist Functions');
    await user.click(remap);
    const confirm = await screen.findByRole('alertdialog');
    expect(confirm).toHaveTextContent(/becomes “Closed Primary Categories and Specialist Functions”/);
    await user.click(within(confirm).getByRole('button', { name: 'Re-map this heading' }));
    expect(screen.queryByRole('dialog', { name: 'Confirm it’s you' })).toBeNull(); // ADR 0081: no step-up
    await screen.findByText(/Pinned heading re-mapped: approve version 3 to use it\./);
    expect(api.find('POST', '/packs/arkona/sections').at(-1)!.body).toEqual({
      source: 'tagging-standard',
      from: 'Closed Primary Categories',
      to: 'Closed Primary Categories and Specialist Functions',
      confirm: true,
    });
    // Nothing is missing any more: the picker goes.
    expect(screen.queryByRole('table', { name: 'Pinned headings not found' })).toBeNull();
  });

  it('R4 B10: a page heading one character from a missing pin: did you mean, chosen in the picker to start with', async () => {
    const user = userEvent.setup();
    const outline = [
      { heading: 'Controlled Native Tagging Standard', level: 1 },
      { heading: 'Exact Tag Grammar', level: 2 },
      { heading: 'Closed Primary Category', level: 2 },
    ];
    const missingGov = {
      state: 'rules_changed',
      message: 'The Arkona pack’s rules changed since the owner approved version 1 (now version 2).',
      version: 2,
      approvedVersion: 1,
      sources: [
        {
          key: 'tagging-standard',
          name: 'Controlled Native Tagging Standard',
          project: 'arkona',
          resourceId: 'cn8v87hh',
          documentId: 'bfrv43jr',
          approved: 'v18',
          current: 'v19',
          digest: 'x',
          state: 'changed',
          sections: [
            { heading: 'Exact Tag Grammar', found: 'Exact Tag Grammar', state: 'same' },
            {
              heading: 'Closed Primary Categories',
              found: null,
              state: 'missing',
              didYouMean: 'Closed Primary Category',
            },
          ],
          outline,
        },
      ],
    };
    installApi({
      ...baseRoutes(),
      'GET /packs': {
        packs: [
          pack({
            governance: ARKONA_PACK.governance.map((g) =>
              g.key === 'tagging-standard'
                ? { ...g, sections: ['Exact Tag Grammar', 'Closed Primary Categories'] }
                : g,
            ),
          }),
        ],
      },
      'POST /packs/arkona/approve': {
        status: 409,
        body: {
          error: {
            code: 'GOVERNANCE_SECTION_MISSING',
            message:
              'The pack cannot be approved: Controlled Native Tagging Standard has no section “Closed Primary Categories” (did you mean “Closed Primary Category”? The pin expects “Closed Primary Categories”).',
            missing: [
              {
                source: 'Controlled Native Tagging Standard',
                key: 'tagging-standard',
                heading: 'Closed Primary Categories',
                didYouMean: 'Closed Primary Category',
              },
            ],
            outline: { 'tagging-standard': outline },
            governance: missingGov,
          },
        },
      },
    });
    renderApp('/ui/packs');
    await user.click(await screen.findByRole('button', { name: 'Approve this pack version' }));
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Approve this version' }),
    );
    const table = await screen.findByRole('table', { name: 'Pinned headings not found' });
    const row = within(table).getByText('Closed Primary Categories').closest('tr')!;
    expect(row).toHaveTextContent(
      'Did you mean “Closed Primary Category”? It is one character or word from the pinned “Closed Primary Categories”.',
    );
    const picker = within(row).getByLabelText('The page’s heading for “Closed Primary Categories”');
    expect((picker as HTMLSelectElement).value).toBe('Closed Primary Category');
    expect(within(row).getByRole('button', { name: 'Re-map' })).toBeEnabled();
  });
});
