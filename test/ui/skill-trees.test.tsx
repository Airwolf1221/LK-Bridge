// @vitest-environment jsdom

/**
 * T1 (ADR 0091): the Skill Tree Builder pages. The list (new, import, delete); the builder: the draft drawn on the
 * canvas, the palette placing a node that is then saved by itself with the revision it was based on, undo, the
 * inspector configuring a stat node, the problems list selecting what it names, a conflict shown when the tree changed
 * elsewhere, and the read-only view saving nothing. jsdom has no canvas: a recording stand-in for the 2D context.
 */
import { act, configure, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { baseRoutes, installApi, renderApp, useDom, type Call } from './helpers';

useDom();

/** A 2D context that accepts every call and records nothing worth asserting on: drawing is measured in a browser. */
function stubCanvas() {
  const ctx = new Proxy(
    {},
    {
      get: (_t, key) =>
        key === 'measureText' ? () => ({ width: 10 }) : key === 'canvas' ? undefined : () => undefined,
      set: () => true,
    },
  );
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
    () => ctx as unknown as CanvasRenderingContext2D,
  );
}
beforeEach(stubCanvas);
// The builder waits on its autosave (AUTOSAVE_MS) and then on the request it makes after it: on a loaded CI machine
// the default second of findBy/waitFor is too close. Only this file's worker is affected.
configure({ asyncUtilTimeout: 5000 });

const NOW = 1_800_000_000_000;
const stat = (nodeId: string, x: number) => ({
  node: {
    nodeId,
    category: 'minor',
    region: 'STR',
    price: '1',
    transit: true,
    hiddenOffer: false,
    lkRef: null,
    status: 'approved',
    intent: '',
    content: {
      effects: [{ target: 'STR', stackGroup: 'skill', kind: 'flat', value: '1', applicability: [] }],
    },
    author: 'owner',
    contentAt: NOW,
    approvedBy: null,
    approvedAt: null,
  },
  layout: { x, y: 0, group: null, orbit: null, slot: null, label: '+1 STR', colour: null },
});

const draft = () => {
  const a = stat('str-1', 100);
  const b = stat('str-2', 200);
  return {
    graphId: 'combat',
    version: 'v1',
    title: 'Combat',
    kind: 'combat',
    currency: 'ordinary',
    raceId: null,
    conditionId: null,
    achievement: null,
    domains: [],
    ruleVersion: 'skills-v2',
    regions: [{ id: 'STR', label: 'STR', colour: '#c0392b' }],
    roots: [
      {
        rootId: 'centre',
        mode: 'continuing',
        qualification: { type: 'centre', adeptClass: 'a', firstPillar: 'p' },
        region: null,
      },
    ],
    nodes: [
      a.node,
      b.node,
      {
        ...a.node,
        nodeId: 'strike',
        category: 'ability',
        status: 'blank',
        content: null,
        author: null,
        contentAt: null,
        intent: 'A first strike.',
      },
    ],
    edges: [
      ['centre', 'str-1'],
      ['str-1', 'str-2'],
      ['str-2', 'strike'],
    ],
    layout: {
      nodes: {
        centre: { ...a.layout, x: 0, label: 'Centre' },
        'str-1': a.layout,
        'str-2': b.layout,
        strike: { ...a.layout, x: 300, label: 'Strike' },
      },
      groups: [],
    },
  };
};
const check = (o: Record<string, unknown> = {}) => ({
  problems: [
    {
      severity: 'incomplete',
      code: 'blank',
      message: 'A blank Ability: still to be written.',
      elements: ['strike'],
    },
  ],
  counts: { errors: 0, warnings: 0, incomplete: 1 },
  totals: {
    nodes: 3,
    roots: 1,
    edges: 3,
    byStatus: { approved: 2, blank: 1 },
    byCategory: { minor: 2, ability: 1 },
    byRegion: { STR: { total: 3, approved: 2, drafted: 0, blank: 1 } },
  },
  complete: false,
  digest: null,
  ...o,
});

const routes = (extra: Record<string, unknown> = {}) => {
  let revision = 1;
  return {
    ...baseRoutes(),
    'GET /skill-trees': {
      project: { id: 'lkp_baisheng', name: 'baisheng' },
      trees: [
        {
          id: 'st_1',
          graphId: 'combat',
          version: 'v1',
          title: 'Combat',
          kind: 'combat',
          revision: 4,
          createdAt: NOW,
          updatedAt: NOW,
          updatedBy: 'owner',
          nodes: 3,
          edges: 3,
          digest: null,
        },
      ],
    },
    'POST /skill-trees': { status: 201, body: { id: 'st_new', revision: 1 } },
    'POST /skill-trees/import': { status: 201, body: { id: 'st_imp', revision: 1 } },
    'POST /skill-trees/st_1/delete': { ok: true },
    'GET /skill-trees/st_1': { id: 'st_1', revision: 1, updatedAt: NOW, draft: draft(), check: check() },
    'PUT /skill-trees/st_1': (c: Call) => {
      const body = c.body as { baseRevision: number };
      if (body.baseRevision !== revision)
        return { status: 409, body: { error: { code: 'REVISION_CONFLICT', message: 'changed', revision } } };
      revision++;
      return { revision, check: check() };
    },
    'POST /skill-trees/st_1/paths': {
      node: 'str-2',
      paths: [{ rootId: 'centre', cost: '2', path: ['centre', 'str-1', 'str-2'] }],
    },
    'GET /skill-trees/st_1/history': {
      history: [
        {
          id: 7,
          revision: 1,
          reason: 'created',
          note: '',
          at: NOW,
          by: 'owner',
          nodes: 3,
          edges: 3,
          digest: null,
        },
      ],
    },
    ...extra,
  };
};

const canvas = () => screen.getByTestId('skill-tree-canvas');
const saves = (api: { find: (m: string, p: string) => Call[] }) => api.find('PUT', '/skill-trees/st_1');

describe('the Skill Trees list', () => {
  it('lists the trees, creates one and opens it, and deletes one after confirming', async () => {
    const api = installApi(routes());
    const user = userEvent.setup();
    renderApp('/ui/skill-trees');
    const table = await screen.findByRole('table');
    expect(within(table).getByRole('link', { name: 'Combat' })).toHaveAttribute(
      'href',
      '/ui/skill-trees/st_1',
    );
    expect(within(table).getByRole('link', { name: 'View' })).toHaveAttribute(
      'href',
      '/ui/skill-trees/st_1?mode=view',
    );
    await user.click(within(table).getByRole('button', { name: 'Delete' }));
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete' }));
    await waitFor(() =>
      expect(api.find('POST', '/skill-trees/st_1/delete')[0]!.body).toEqual({ confirm: true }),
    );
    await user.type(screen.getByLabelText('Graph id'), 'racial-ikaru');
    await user.selectOptions(screen.getByLabelText('Kind'), 'racial');
    await user.click(screen.getByRole('button', { name: 'Create' }));
    await waitFor(() =>
      expect(api.find('POST', '/skill-trees')[0]!.body).toEqual({
        graphId: 'racial-ikaru',
        title: '',
        kind: 'racial',
      }),
    );
    await waitFor(() => expect(window.location.pathname).toBe('/ui/skill-trees/st_new'));
  });
});

describe('the Skill Tree Builder', () => {
  it('draws the draft, places a node from the palette, saves it by itself on its revision, and undoes it', async () => {
    const api = installApi(routes());
    const user = userEvent.setup();
    renderApp('/ui/skill-trees/st_1');
    await waitFor(() =>
      expect(canvas()).toHaveAttribute('aria-label', expect.stringContaining('3 nodes, 1 roots, 3 links')),
    );
    expect(screen.getByText('1 incomplete')).toBeInTheDocument();
    expect(screen.getByText('All changes saved')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Stat node' }));
    expect(screen.getByRole('button', { name: 'Stat node' })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.pointerDown(canvas(), { button: 0, clientX: 20, clientY: 20, pointerId: 1 });
    expect(screen.getByRole('region', { name: 'Node' })).toBeInTheDocument();
    await waitFor(() => expect(saves(api)).toHaveLength(1), { timeout: 3000 });
    const first = saves(api)[0]!.body as { baseRevision: number; draft: ReturnType<typeof draft> };
    expect(first.baseRevision).toBe(1);
    expect(first.draft.nodes).toHaveLength(4);
    expect(first.draft.nodes[3]).toMatchObject({ category: 'minor', status: 'approved' });
    await waitFor(() => expect(screen.getByText('All changes saved')).toBeInTheDocument());

    // Undo (the button, as Ctrl+Z does) removes it again; the next save is on the new revision.
    await user.click(screen.getByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(saves(api)).toHaveLength(2), { timeout: 3000 });
    const second = saves(api)[1]!.body as { baseRevision: number; draft: ReturnType<typeof draft> };
    expect(second.baseRevision).toBe(2);
    expect(second.draft.nodes).toHaveLength(3);
    expect(screen.getByRole('button', { name: 'Redo' })).toBeEnabled();
  });

  it('configures a stat node in the inspector, shows its cheapest path, and selects what a problem names', async () => {
    const api = installApi(routes());
    const user = userEvent.setup();
    renderApp('/ui/skill-trees/st_1');
    await waitFor(() => expect(canvas()).toHaveAttribute('aria-label', expect.stringContaining('3 nodes')));
    await user.type(screen.getByRole('searchbox', { name: 'Find a node by id or label' }), 'str-2');
    await user.click(within(screen.getByRole('list', { name: 'Matches' })).getByRole('button'));
    const inspector = screen.getByRole('region', { name: 'Node' });
    expect(within(inspector).getByLabelText('Id')).toHaveValue('str-2');
    const form = within(inspector).getByRole('group', { name: 'Stat' });
    await user.selectOptions(within(form).getByLabelText('Flat or percent'), 'percent');
    await user.clear(within(form).getByLabelText('Value'));
    await user.type(within(form).getByLabelText('Value'), 'x');
    expect(within(form).getByRole('button', { name: 'Apply to this node' })).toBeDisabled();
    await user.clear(within(form).getByLabelText('Value'));
    await user.type(within(form).getByLabelText('Value'), '3');
    await user.click(within(form).getByRole('button', { name: 'Apply to this node' }));
    await waitFor(() => expect(saves(api)).toHaveLength(1), { timeout: 3000 });
    const sent = (saves(api)[0]!.body as { draft: ReturnType<typeof draft> }).draft;
    expect(sent.nodes.find((n) => n.nodeId === 'str-2')!.content!.effects[0]).toMatchObject({
      kind: 'percent',
      value: '3',
    });
    expect(sent.layout.nodes['str-2'].label).toBe('+3% STR');

    await user.click(screen.getByRole('tab', { name: 'Totals' }));
    await waitFor(() =>
      expect(screen.getByRole('table', { name: 'Path costs' })).toHaveTextContent('centre'),
    );
    expect(api.find('POST', '/skill-trees/st_1/paths')[0]!.body).toEqual({ node: 'str-2' });

    await user.click(screen.getByRole('tab', { name: /^Problems/ }));
    await user.click(within(screen.getByRole('region', { name: 'Incomplete' })).getByRole('button'));
    expect(within(screen.getByRole('region', { name: 'Node' })).getByLabelText('Id')).toHaveValue('strike');
    expect(screen.getByRole('region', { name: 'Node' })).toHaveTextContent('A typed blank');
  });

  it('shows a conflict when the tree changed elsewhere, instead of overwriting it', async () => {
    const api = installApi(
      routes({
        'PUT /skill-trees/st_1': {
          status: 409,
          body: { error: { code: 'REVISION_CONFLICT', message: 'changed', revision: 5 } },
        },
      }),
    );
    renderApp('/ui/skill-trees/st_1');
    await waitFor(() => expect(canvas()).toHaveAttribute('aria-label', expect.stringContaining('3 nodes')));
    fireEvent.click(screen.getByRole('button', { name: 'Mastery' }));
    fireEvent.pointerDown(canvas(), { button: 0, clientX: 50, clientY: 50, pointerId: 1 });
    expect(await screen.findByRole('alert', {}, { timeout: 3000 })).toHaveTextContent('changed elsewhere');
    expect(screen.getByText('Not saved: changed elsewhere')).toBeInTheDocument();
    expect(saves(api)).toHaveLength(1);
    // No second try on its own: the owner chooses.
    await act(() => new Promise((r) => setTimeout(r, 1200)));
    expect(saves(api)).toHaveLength(1);
  });

  it('importing over the tree shows the file’s check first; Cancel changes nothing, Replace imports it', async () => {
    const preview = {
      tree: {
        graphId: 'combat',
        version: 'v2',
        title: 'Combat',
        kind: 'combat',
        roots: 1,
        nodes: 4,
        edges: 3,
      },
      check: check({
        problems: [
          {
            severity: 'error',
            code: 'unreachable',
            message: 'No root reaches this node: link it, or make the nodes on its way transit.',
            elements: ['lonely'],
          },
          {
            severity: 'incomplete',
            code: 'blank',
            message: 'A blank Ability: still to be written.',
            elements: ['strike'],
          },
        ],
        counts: { errors: 1, warnings: 0, incomplete: 1 },
      }),
    };
    const api = installApi(
      routes({
        'POST /skill-trees/import/preview': preview,
        'POST /skill-trees/import': { id: 'st_1', revision: 2, check: check() },
      }),
    );
    const user = userEvent.setup();
    renderApp('/ui/skill-trees/st_1');
    await waitFor(() => expect(canvas()).toHaveAttribute('aria-label', expect.stringContaining('3 nodes')));
    const file = () =>
      new File([JSON.stringify({ definition: {} })], 'combat-v2.skill-tree.json', {
        type: 'application/json',
      });

    await user.upload(screen.getByLabelText('Import…'), file());
    const dialog = await screen.findByRole('dialog', { name: 'Replace this tree with the file?' });
    expect(api.find('POST', '/skill-trees/import/preview')[0]!.body).toEqual({
      document: '{"definition":{}}',
    });
    expect(dialog).toHaveTextContent(
      'combat-v2.skill-tree.json holds Combat combat@v2 (combat): 1 roots, 4 nodes, 3 links.',
    );
    expect(dialog).toHaveTextContent('a different tree or version from this one (combat@v1)');
    expect(within(dialog).getByText('1 errors')).toBeInTheDocument();
    expect(within(dialog).getByText('1 incomplete')).toBeInTheDocument();
    expect(within(dialog).getByRole('region', { name: 'Errors in the file' })).toHaveTextContent('lonely');
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(api.find('POST', '/skill-trees/import')).toHaveLength(0);

    await user.upload(screen.getByLabelText('Import…'), file());
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Replace' }));
    await waitFor(() =>
      expect(api.find('POST', '/skill-trees/import')[0]!.body).toEqual({
        document: '{"definition":{}}',
        into: 'st_1',
        confirm: true,
      }),
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('the read-only view has no palette or editing, and saves nothing', async () => {
    const api = installApi(routes());
    renderApp('/ui/skill-trees/st_1?mode=view');
    await waitFor(() => expect(canvas()).toHaveAttribute('aria-label', expect.stringContaining('3 nodes')));
    expect(screen.getByText('Read-only')).toBeInTheDocument();
    expect(screen.queryByRole('navigation', { name: 'Palette' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
    expect(screen.getByLabelText('Title')).toBeDisabled();
    fireEvent.keyDown(canvas(), { key: 'a', ctrlKey: true });
    fireEvent.keyDown(canvas(), { key: 'Delete' });
    expect(screen.getByRole('region', { name: 'Selection' })).toHaveTextContent('4 selected');
    expect(screen.queryByRole('button', { name: /^Delete/ })).toBeNull();
    await act(() => new Promise((r) => setTimeout(r, 1000)));
    expect(saves(api)).toHaveLength(0);
    expect(screen.getByRole('link', { name: 'Edit' })).toHaveAttribute('href', '/ui/skill-trees/st_1');
  });
});
