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
    // One node: a change is written as it is made, so there is no Apply; a bad value says so and is not written.
    expect(within(form).queryByRole('button', { name: /^Apply|^Use this stat/ })).toBeNull();
    expect(within(form).getByText(/must be a number/)).toBeInTheDocument();
    await user.clear(within(form).getByLabelText('Value'));
    await user.type(within(form).getByLabelText('Value'), '3');
    expect(within(form).queryByText(/must be a number/)).toBeNull();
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

/**
 * The stat form, driven as the owner drives it. (The model tests set nodes up through the model, which is how a form
 * that threw away every edit as it was made went unseen: these change each field through the page.)
 */
describe('the stat form', () => {
  type Sent = ReturnType<typeof draft>;
  const lastSave = (api: { find: (m: string, p: string) => Call[] }) =>
    (saves(api).at(-1)!.body as { draft: Sent }).draft;
  const labelOf = (d: Sent, id: string) => (d.layout.nodes as Record<string, { label: string }>)[id]!.label;
  const effectsOf = (d: Sent, id: string) =>
    (
      d.nodes.find((n) => n.nodeId === id)!.content as never as {
        effects: Record<string, unknown>[];
      }
    ).effects;

  async function open() {
    const api = installApi(routes());
    const user = userEvent.setup();
    renderApp('/ui/skill-trees/st_1');
    await waitFor(() => expect(canvas()).toHaveAttribute('aria-label', expect.stringContaining('3 nodes')));
    return { api, user };
  }
  async function selectNode(user: ReturnType<typeof userEvent.setup>, id: string) {
    await user.type(screen.getByRole('searchbox', { name: 'Find a node by id or label' }), id);
    await user.click(within(screen.getByRole('list', { name: 'Matches' })).getByRole('button'));
    return within(screen.getByRole('region', { name: 'Node' })).getByRole('group', { name: 'Stat' });
  }
  const effect = (form: HTMLElement, n: number) =>
    within(within(form).getByRole('group', { name: `Effect ${n}` }));

  it('keeps every change made to one node, and writes each to the node as it is made', async () => {
    const { api, user } = await open();
    const form = await selectNode(user, 'str-2');
    const f = within(form);

    await user.selectOptions(f.getByLabelText('Target'), 'INT');
    expect(f.getByLabelText('Target')).toHaveValue('INT');
    await user.selectOptions(f.getByLabelText('Flat or percent'), 'percent');
    expect(f.getByLabelText('Flat or percent')).toHaveValue('percent');
    expect(f.getByLabelText('Target')).toHaveValue('INT'); // the earlier one is not undone by the next
    await user.clear(f.getByLabelText('Value'));
    await user.type(f.getByLabelText('Value'), '12');
    expect(f.getByLabelText('Value')).toHaveValue('12');
    await user.selectOptions(f.getByLabelText('Stack group'), 'mastery');
    expect(f.getByLabelText('Stack group')).toHaveValue('mastery');
    await user.clear(f.getByLabelText('Price'));
    await user.type(f.getByLabelText('Price'), '4');
    expect(f.getByLabelText('Price')).toHaveValue('4');
    // Nothing snapped back.
    expect(f.getByLabelText('Target')).toHaveValue('INT');
    expect(f.getByLabelText('Flat or percent')).toHaveValue('percent');
    expect(f.getByLabelText('Value')).toHaveValue('12');
    expect(f.getByLabelText('Stack group')).toHaveValue('mastery');

    await waitFor(() => expect(saves(api)).toHaveLength(1), { timeout: 3000 });
    const sent = lastSave(api);
    expect(effectsOf(sent, 'str-2')).toEqual([
      { target: 'INT', stackGroup: 'mastery', kind: 'percent', value: '12', applicability: [] },
    ]);
    expect(sent.nodes.find((n) => n.nodeId === 'str-2')!.price).toBe('4');
    expect(sent.layout.nodes['str-2'].label).toBe('+12% INT');
    expect(effectsOf(sent, 'str-1')[0]).toMatchObject({ target: 'STR' }); // the other node is untouched
    // The form still shows what was saved, and typing ten times over is one step of undo, not ten.
    expect(f.getByLabelText('Value')).toHaveValue('12');
    await user.click(screen.getByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(saves(api)).toHaveLength(2), { timeout: 3000 });
    expect(effectsOf(lastSave(api), 'str-2')[0]).toMatchObject({ target: 'STR', kind: 'flat', value: '1' });
    expect(screen.getByRole('button', { name: 'Undo' })).toBeDisabled();
    expect(within(screen.getByRole('region', { name: 'Node' })).getByLabelText('Target')).toHaveValue('STR');
  });

  it('shows a bad value and does not write it; the next good one is written', async () => {
    const { api, user } = await open();
    const f = within(await selectNode(user, 'str-2'));
    // Set whole (as a paste does), since typing it key by key passes through valid values that are written.
    fireEvent.change(f.getByLabelText('Value'), { target: { value: '0.5' } }); // flat on an attribute must be whole
    expect(f.getByText(/must be a whole number/)).toBeInTheDocument();
    expect(f.getByLabelText('Value')).toHaveValue('0.5');
    fireEvent.change(f.getByLabelText('Price'), { target: { value: '0' } });
    expect(f.getByText(/price must be a whole number/i)).toBeInTheDocument();
    await act(() => new Promise((r) => setTimeout(r, 1200)));
    expect(saves(api)).toHaveLength(0);
    await user.clear(f.getByLabelText('Value'));
    await user.type(f.getByLabelText('Value'), '2');
    await user.clear(f.getByLabelText('Price'));
    await user.type(f.getByLabelText('Price'), '3');
    await waitFor(() => expect(saves(api)).toHaveLength(1), { timeout: 3000 });
    expect(effectsOf(lastSave(api), 'str-2')[0]).toMatchObject({ value: '2' });
    expect(lastSave(api).nodes.find((n) => n.nodeId === 'str-2')!.price).toBe('3');
  });

  it('gives one node several effects (+1 INT and +10% AP recovery), labels it, and removes one again', async () => {
    const { api, user } = await open();
    const form = await selectNode(user, 'str-2');
    expect(within(form).queryByRole('group', { name: 'Effect 1' })).not.toBeNull();
    await user.selectOptions(within(form).getByLabelText('Target'), 'INT');
    await user.click(within(form).getByRole('button', { name: 'Add an effect' }));
    const second = effect(form, 2);
    expect(effect(form, 1).getByLabelText('Target')).toHaveValue('INT');
    // Readable names for what the engine calls apRate; the id is what is stored.
    expect(second.getByRole('option', { name: 'AP recovery rate' })).toHaveValue('apRate');
    expect(second.getByRole('option', { name: 'STA recovery rate' })).toHaveValue('staRate');
    expect(second.getByRole('option', { name: 'HP maximum' })).toHaveValue('SKL_HP');
    expect(second.getByRole('option', { name: 'AP maximum' })).toHaveValue('SKL_AP');
    expect(second.getByRole('option', { name: 'STA maximum' })).toHaveValue('SKL_STA');
    await user.selectOptions(second.getByLabelText('Target'), 'AP recovery rate');
    await user.selectOptions(second.getByLabelText('Flat or percent'), 'percent');
    await user.clear(second.getByLabelText('Value'));
    await user.type(second.getByLabelText('Value'), '10');
    await user.selectOptions(second.getByLabelText('Stack group'), 'system');
    expect(second.getByLabelText('Target')).toHaveValue('apRate');
    expect(second.getByLabelText('Value')).toHaveValue('10');
    expect(effect(form, 1).getByLabelText('Value')).toHaveValue('1');

    await waitFor(() => expect(saves(api)).toHaveLength(1), { timeout: 3000 });
    expect(effectsOf(lastSave(api), 'str-2')).toEqual([
      { target: 'INT', stackGroup: 'skill', kind: 'flat', value: '1', applicability: [] },
      { target: 'apRate', stackGroup: 'system', kind: 'percent', value: '10', applicability: [] },
    ]);
    expect(lastSave(api).layout.nodes['str-2'].label).toBe('+1 INT, +10% AP recovery');

    // A bad value in the second effect names it and is not written.
    await user.clear(second.getByLabelText('Value'));
    await user.type(second.getByLabelText('Value'), 'ten');
    expect(second.getByText(/^The value must be a number/)).toBeInTheDocument();
    expect(effect(form, 1).queryByText(/must be a number/)).toBeNull();
    await act(() => new Promise((r) => setTimeout(r, 1200)));
    expect(saves(api)).toHaveLength(1);

    // Removing it leaves the first, written, with the label following.
    await user.click(within(form).getByRole('button', { name: 'Remove effect 2' }));
    expect(within(form).queryByRole('group', { name: 'Effect 2' })).toBeNull();
    await waitFor(() => expect(saves(api)).toHaveLength(2), { timeout: 3000 });
    expect(effectsOf(lastSave(api), 'str-2')).toHaveLength(1);
    expect(lastSave(api).layout.nodes['str-2'].label).toBe('+1 INT');
  });

  it('keeps a label the owner wrote when the effects change', async () => {
    const { api, user } = await open();
    const form = await selectNode(user, 'str-2');
    const label = screen.getByLabelText('Label (layout only)');
    await user.clear(label);
    await user.type(label, 'Quick mind{Enter}');
    await user.click(within(form).getByRole('button', { name: 'Add an effect' }));
    await waitFor(() => expect(saves(api)).toHaveLength(1), { timeout: 3000 });
    expect(effectsOf(lastSave(api), 'str-2')).toHaveLength(2);
    expect(lastSave(api).layout.nodes['str-2'].label).toBe('Quick mind');
  });

  it('applies a whole effect list to a selection only when told to, and keeps every field meanwhile', async () => {
    const { api, user } = await open();
    canvas().focus();
    fireEvent.keyDown(canvas(), { key: 'a', ctrlKey: true });
    const region = screen.getByRole('region', { name: 'Selection' });
    const form = within(region).getByRole('group', { name: 'Stat' });
    const f = within(form);
    await user.selectOptions(f.getByLabelText('Target'), 'MND');
    await user.selectOptions(f.getByLabelText('Flat or percent'), 'percent');
    await user.clear(f.getByLabelText('Value'));
    await user.type(f.getByLabelText('Value'), '7');
    await user.selectOptions(f.getByLabelText('Stack group'), 'system');
    await user.clear(f.getByLabelText('Price'));
    await user.type(f.getByLabelText('Price'), '5');
    await user.click(f.getByRole('button', { name: 'Add an effect' }));
    const second = effect(form, 2);
    await user.selectOptions(second.getByLabelText('Target'), 'STA recovery rate');
    await user.clear(second.getByLabelText('Value'));
    await user.type(second.getByLabelText('Value'), '2');
    expect(effect(form, 1).getByLabelText('Target')).toHaveValue('MND');
    expect(effect(form, 1).getByLabelText('Value')).toHaveValue('7');
    expect(effect(form, 1).getByLabelText('Stack group')).toHaveValue('system');
    expect(second.getByLabelText('Target')).toHaveValue('staRate');
    expect(second.getByLabelText('Value')).toHaveValue('2');
    expect(f.getByLabelText('Price')).toHaveValue('5');
    // Nothing is written until the button is pressed.
    await act(() => new Promise((r) => setTimeout(r, 1200)));
    expect(saves(api)).toHaveLength(0);
    await user.click(f.getByRole('button', { name: 'Apply to 2 stat nodes' }));
    await waitFor(() => expect(saves(api)).toHaveLength(1), { timeout: 3000 });
    const sent = lastSave(api);
    const expected = [
      { target: 'MND', stackGroup: 'system', kind: 'percent', value: '7', applicability: [] },
      { target: 'staRate', stackGroup: 'skill', kind: 'flat', value: '2', applicability: [] },
    ];
    for (const id of ['str-1', 'str-2']) {
      expect(effectsOf(sent, id)).toEqual(expected);
      expect(sent.nodes.find((n) => n.nodeId === id)!.price).toBe('5');
      expect(labelOf(sent, id)).toBe('+7% MND, +2 STA recovery');
    }
    expect(sent.nodes.find((n) => n.nodeId === 'strike')!.content).toBeNull(); // the ability is left alone
    expect(within(form).getByLabelText('Price')).toHaveValue('5');
  });

  it('stamps nodes with the whole effect list', async () => {
    const { api, user } = await open();
    await user.click(screen.getByRole('button', { name: 'Group with orbits' }));
    fireEvent.pointerDown(canvas(), { button: 0, clientX: 20, clientY: 20, pointerId: 1 });
    const group = screen.getByRole('region', { name: 'Group' });
    const form = within(group).getByRole('group', { name: 'Stat' });
    const f = within(form);
    await user.selectOptions(f.getByLabelText('Target'), 'INT');
    expect(f.getByLabelText('Target')).toHaveValue('INT');
    await user.click(f.getByRole('button', { name: 'Add an effect' }));
    const second = effect(form, 2);
    await user.selectOptions(second.getByLabelText('Target'), 'AP recovery rate');
    await user.selectOptions(second.getByLabelText('Flat or percent'), 'percent');
    await user.clear(second.getByLabelText('Value'));
    await user.type(second.getByLabelText('Value'), '10');
    await user.clear(f.getByLabelText('Price'));
    await user.type(f.getByLabelText('Price'), '2');
    expect(second.getByLabelText('Value')).toHaveValue('10');
    await user.click(f.getByRole('button', { name: 'Use this stat' }));
    expect(within(group).getByText('Each will be +1 INT, +10% AP recovery, price 2.')).toBeInTheDocument();
    expect(effect(form, 2).getByLabelText('Target')).toHaveValue('apRate'); // still as set after using it
    await user.clear(within(group).getByLabelText('How many'));
    await user.type(within(group).getByLabelText('How many'), '2');
    await user.click(within(group).getByRole('button', { name: 'Stamp 2' }));
    await waitFor(() => expect(saves(api)).toHaveLength(1), { timeout: 3000 });
    const sent = lastSave(api);
    const stamped = sent.nodes.filter((n) => !['str-1', 'str-2', 'strike'].includes(n.nodeId));
    expect(stamped).toHaveLength(2);
    for (const n of stamped) {
      expect((n.content as never as { effects: unknown[] }).effects).toEqual([
        { target: 'INT', stackGroup: 'skill', kind: 'flat', value: '1', applicability: [] },
        { target: 'apRate', stackGroup: 'skill', kind: 'percent', value: '10', applicability: [] },
      ]);
      expect(n.price).toBe('2');
      expect(labelOf(sent, n.nodeId)).toBe('+1 INT, +10% AP recovery');
    }
  });
});

describe('anchoring to a group’s centre, in the inspector', () => {
  type Sent = {
    layout: {
      groups: { id: string; x: number; y: number }[];
      nodes: Record<string, { x: number; y: number; group: string | null; centre?: boolean }>;
    };
  };
  const lastSave = (api: { find: (m: string, p: string) => Call[] }) =>
    (saves(api).at(-1)!.body as { draft: Sent }).draft;

  async function withGroup() {
    const api = installApi(routes());
    const user = userEvent.setup();
    renderApp('/ui/skill-trees/st_1');
    await waitFor(() => expect(canvas()).toHaveAttribute('aria-label', expect.stringContaining('3 nodes')));
    await user.click(screen.getByRole('button', { name: 'Group with orbits' }));
    fireEvent.pointerDown(canvas(), { button: 0, clientX: 20, clientY: 20, pointerId: 1 });
    expect(screen.getByRole('region', { name: 'Group' })).toBeInTheDocument();
    return { api, user };
  }
  async function pick(user: ReturnType<typeof userEvent.setup>, id: string, region: 'Root' | 'Node') {
    const search = screen.getByRole('searchbox', { name: 'Find a node by id or label' });
    await user.clear(search);
    await user.type(search, id);
    await user.click(within(screen.getByRole('list', { name: 'Matches' })).getByRole('button'));
    return within(
      within(screen.getByRole('region', { name: region })).getByRole('group', { name: 'Group placement' }),
    );
  }

  it('anchors the centre root to the group, refuses a second element, and detaches it where it stands', async () => {
    const { api, user } = await withGroup();
    const root = await pick(user, 'centre', 'Root');
    expect(root.getByText('Not in a group.')).toBeInTheDocument();
    expect(root.getByRole('button', { name: 'Detach' })).toBeDisabled();
    await user.click(root.getByRole('button', { name: 'Anchor to group centre' }));
    const anchored = await pick(user, 'centre', 'Root');
    expect(anchored.getByText('At the centre of group-1.')).toBeInTheDocument();
    expect(anchored.getByRole('button', { name: 'Detach' })).toBeEnabled();
    await waitFor(() => expect(saves(api)).toHaveLength(1), { timeout: 3000 });
    const sent = lastSave(api);
    const group = sent.layout.groups[0]!;
    expect(sent.layout.nodes.centre).toMatchObject({ x: group.x, y: group.y, group: group.id, centre: true });

    // One element per group centre: another is told so, and nothing changes.
    const other = await pick(user, 'str-1', 'Node');
    await user.click(other.getByRole('button', { name: 'Anchor to group centre' }));
    expect(within(screen.getByRole('region', { name: 'Node' })).getByRole('alert')).toHaveTextContent(
      'The centre of group-1 is already held by centre.',
    );
    // Another can take an orbit slot of the same group; a slot that is not there is refused.
    await user.clear(other.getByLabelText('Slot'));
    await user.type(other.getByLabelText('Slot'), '99');
    await user.click(other.getByRole('button', { name: 'Place on the slot' }));
    expect(within(screen.getByRole('region', { name: 'Node' })).getByRole('alert')).toHaveTextContent(
      /has slots 0 to/,
    );
    await user.clear(other.getByLabelText('Slot'));
    await user.type(other.getByLabelText('Slot'), '2');
    await user.click(other.getByRole('button', { name: 'Place on the slot' }));
    const placed = await pick(user, 'str-1', 'Node');
    expect(placed.getByText('On orbit 0, slot 2 of group-1.')).toBeInTheDocument();

    // Detach: out of the group, standing where it was.
    const again = await pick(user, 'centre', 'Root');
    await user.click(again.getByRole('button', { name: 'Detach' }));
    await waitFor(() => expect(lastSave(api).layout.nodes.centre!.centre).toBe(false), { timeout: 3000 });
    expect(lastSave(api).layout.nodes.centre).toMatchObject({ x: group.x, y: group.y, group: null });
    expect(lastSave(api).layout.nodes['str-1']).toMatchObject({ group: group.id });
    expect((await pick(user, 'centre', 'Root')).getByText('Not in a group.')).toBeInTheDocument();
  });

  it('duplicates a group with what is in it, centre node included', async () => {
    const { api, user } = await withGroup();
    const root = await pick(user, 'centre', 'Root');
    await user.click(root.getByRole('button', { name: 'Anchor to group centre' }));
    // The root covers the group's handle on the canvas, so its group is reached from the root's inspector.
    const anchored = await pick(user, 'centre', 'Root');
    await user.click(anchored.getByRole('button', { name: 'Select its group' }));
    const group = screen.getByRole('region', { name: 'Group' });
    expect(group).toHaveTextContent('centre at its centre');
    await user.click(within(group).getByRole('button', { name: /^Duplicate group/ }));
    await waitFor(() => expect(saves(api).length).toBeGreaterThan(0), { timeout: 3000 });
    const sent = lastSave(api) as Sent & { roots: { rootId: string }[] };
    expect(sent.layout.groups.map((g) => g.id)).toEqual(['group-1', 'group-2']);
    expect(sent.roots).toHaveLength(2);
    const copyId = sent.roots.map((r) => r.rootId).find((r) => r !== 'centre')!;
    expect(sent.layout.nodes[copyId]).toMatchObject({ group: 'group-2', centre: true });
    expect(sent.layout.nodes.centre).toMatchObject({ group: 'group-1', centre: true }); // the original keeps its own
  });
});
