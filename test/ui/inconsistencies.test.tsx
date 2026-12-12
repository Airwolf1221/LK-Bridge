// @vitest-environment jsdom
/**
 * I1 (ADR 0094, Part 3) on the dashboard: the Inconsistencies page. One list of the consistency check's findings, the
 * retired-description findings and the agents' reports, filterable by subject, source and state; each item's passages
 * side by side with the authority; Fix (the correction pre-filled, editable, confirmed: one job), Intentional with a
 * note, Dismiss and Reopen; a consistency finding keeps "Pick the right value"; the owner's retired descriptions.
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { baseRoutes, installApi, navLink, renderApp, useDom, type Call } from './helpers';

useDom();

const NOW = Date.now();
const iso = (ms: number) => new Date(ms).toISOString();

const retired = {
  key: 'rd:rd_1:ps_nomad:blonde',
  source: 'rule',
  kind: 'retired',
  subject: 'Mehrana I al-Khalid',
  subjectKey: 'page:mehr1cor',
  state: 'open',
  summary:
    '[BSRC] Nomad Frontier - Region (White Mane and the Ulkun) describes Mehrana I al-Khalid as “blonde”.',
  code: 'retired_description',
  findingId: 41,
  reportId: null,
  authority: { id: 'mehrrcon', name: '[BSRC] Mehrana I al-Khalid - Reincarnational Continuity' },
  passages: [
    {
      role: 'authority',
      page: { id: 'mehrrcon', name: '[BSRC] Mehrana I al-Khalid - Reincarnational Continuity' },
      excerpt: '',
    },
    {
      role: 'stale',
      passageId: 'ps_nomad',
      page: { id: 'nomadfr1', name: '[BSRC] Nomad Frontier - Region' },
      lifecycle: 'Authoritative',
      section: 'White Mane and the Ulkun',
      excerpt: 'Mehrana is blonde, the herders say.',
      correction: 'Mehrana is copper-auburn, the herders say.',
    },
  ],
  reasoning: 'Retired; now: copper-auburn.',
  agent: null,
  decision: null,
  fix: 'fix',
  negated: false,
  createdAt: iso(NOW - 60_000),
};
const report = {
  key: 'ir:ir_1',
  source: 'agent',
  kind: 'report',
  subject: 'Mehrana I al-Khalid',
  subjectKey: 'page:mehr1cor',
  state: 'open',
  summary: 'eye colour: The Nomad Frontier gives her grey eyes; her continuity page says amber.',
  code: null,
  findingId: null,
  reportId: 'ir_1',
  authority: { id: 'mehrrcon', name: '[BSRC] Mehrana I al-Khalid - Reincarnational Continuity' },
  passages: [
    {
      role: 'authority',
      passageId: 'ps_amber',
      page: { id: 'mehrrcon', name: '[BSRC] Mehrana I al-Khalid - Reincarnational Continuity' },
      lifecycle: 'Authoritative',
      section: 'Reincarnational Continuity',
      excerpt: 'Her eyes are amber.',
    },
    {
      role: 'stale',
      passageId: 'ps_grey',
      page: { id: 'nomadfr1', name: '[BSRC] Nomad Frontier - Region' },
      lifecycle: 'Authoritative',
      section: 'White Mane and the Ulkun',
      excerpt: 'Mehrana’s eyes are grey, and the Ulkun trust them.',
      correction: 'Mehrana’s eyes are amber, and the Ulkun trust them.',
    },
  ],
  reasoning: 'The continuity page is Authoritative.',
  agent: 'nightly-sweeper',
  decision: null,
  fix: 'fix',
  createdAt: iso(NOW - 30_000),
};
const consistency = {
  key: 'cf:cf_65a23aebcd9d27fe7074',
  source: 'rule',
  kind: 'consistency',
  subject: 'Katsuragi Yamato',
  subjectKey: 'page:katscor1',
  state: 'open',
  summary: 'Contradictory: Katsuragi Yamato’s birth is Isar 3rd, 4A 300 on the Core, but 4A 305 on Velara.',
  code: 'consistency_birth',
  findingId: 9,
  reportId: null,
  authority: { id: 'katscor1', name: '[BSRC] Katsuragi Yamato - Character Core' },
  passages: [
    {
      role: 'authority',
      page: { id: 'katscor1', name: '[BSRC] Katsuragi Yamato - Character Core' },
      value: 'Isar 3rd, 4A 300',
      excerpt: 'Temporal Scope: Born Isar 3rd, 4A 300',
    },
    {
      role: 'stale',
      page: { id: 'natnref1', name: '[BSRC] Velara - Polity Reference' },
      value: '4A 305',
      excerpt: 'Rita von Katzen was born in 4A 305.',
    },
  ],
  reasoning: null,
  agent: null,
  decision: null,
  fix: 'pick',
  createdAt: iso(NOW - 90_000),
};
const intentional = {
  ...retired,
  key: 'rd:rd_1:ps_annals:blonde',
  state: 'intentional',
  negated: true,
  decision: {
    decision: 'intentional',
    note: 'Contrast on purpose.',
    decidedAt: iso(NOW - 1000),
    jobId: null,
  },
};

const listOf = (items: unknown[]) => ({
  items,
  total: items.length,
  counts: { open: 3, intentional: 1, dismissed: 0, fixed: 0, rule: 2, agent: 1 },
  subjects: [
    { key: 'page:katscor1', name: 'Katsuragi Yamato' },
    { key: 'page:mehr1cor', name: 'Mehrana I al-Khalid' },
  ],
  rule: 'Fix edits the stale passage as one job.',
});
const declaration = {
  id: 'rd_1',
  subject: 'Mehrana I al-Khalid',
  identityPageId: 'mehr1cor',
  authorityPageIds: ['mehrrcon', 'mehrrvis', 'mehrrper'],
  terms: ['blonde', 'blue-violet'],
  replacementTerm: 'copper-auburn',
  explanation: 'copper-auburn hair and amber eyes',
  aliases: ['Mehrana', 'Mehrana al-Khalid'],
  note: '',
  active: true,
  updatedAt: iso(NOW - 3_600_000),
};
const params = (c: Call) => new URLSearchParams(c.query);

const routes = (over: Record<string, unknown> = {}) => ({
  ...baseRoutes(),
  'GET /inconsistencies': (c: Call) =>
    params(c).get('state') === 'intentional' ? listOf([intentional]) : listOf([consistency, retired, report]),
  'GET /inconsistencies/declarations': { declarations: [declaration], rule: 'A retired description.' },
  'GET /audits/findings/9/consistency': {
    finding: { id: 9, consistencyId: 'cf_65a23aebcd9d27fe7074', message: consistency.summary },
    subject: 'Katsuragi Yamato',
    what: 'birth',
    values: [],
    suggestions: [],
    picks: [],
    rule: 'The check never decides which value is right.',
  },
  ...over,
});
const card = (key: string) => document.querySelector(`[data-item="${key}"]`) as HTMLElement;

describe('the Inconsistencies page (I1)', () => {
  it('is in the Quality group and lists every source in one list, passages side by side with the authority', async () => {
    installApi(routes());
    const user = userEvent.setup();
    renderApp('/ui/overview');
    await user.click(await navLink(user, 'Inconsistencies'));
    expect(await screen.findByRole('heading', { name: 'Inconsistencies' })).toBeInTheDocument();
    await waitFor(() => expect(card(retired.key)).toBeTruthy());
    expect(card(consistency.key)).toBeTruthy();
    expect(card(report.key)).toBeTruthy();
    const r = card(retired.key);
    expect(within(r).getByText('Rule')).toBeInTheDocument();
    expect(within(r).getByText('Retired description')).toBeInTheDocument();
    const side = within(r).getByTestId('side-by-side');
    expect(side).toHaveTextContent('Authority: [BSRC] Mehrana I al-Khalid - Reincarnational Continuity');
    expect(side).toHaveTextContent('“Mehrana is blonde, the herders say.”');
    expect(side).toHaveTextContent('White Mane and the Ulkun');
    expect(side).toHaveTextContent('Suggested: “Mehrana is copper-auburn, the herders say.”');
    const a = card(report.key);
    expect(within(a).getByText('Agent')).toBeInTheDocument();
    expect(within(a).getByText(/reported by nightly-sweeper/)).toBeInTheDocument();
    expect(within(a).getByTestId('side-by-side')).toHaveTextContent('“Her eyes are amber.”');
    expect(screen.getByTestId('inc-counts')).toHaveTextContent('3 open: 2 from the rules, 1 from agents.');
  });

  it('filters by subject, source and state', async () => {
    const api = installApi(routes());
    const user = userEvent.setup();
    renderApp('/ui/inconsistencies');
    await waitFor(() => expect(card(retired.key)).toBeTruthy());
    await user.selectOptions(screen.getByLabelText('Subject'), 'page:mehr1cor');
    await user.selectOptions(screen.getByLabelText('Source'), 'agent');
    await user.selectOptions(screen.getByLabelText('State'), 'intentional');
    await waitFor(() => {
      const last = params(api.find('GET', '/inconsistencies').at(-1)!);
      expect(last.get('subject')).toBe('page:mehr1cor');
      expect(last.get('source')).toBe('agent');
      expect(last.get('state')).toBe('intentional');
    });
    await waitFor(() => expect(card(intentional.key)).toBeTruthy());
    const i = card(intentional.key);
    expect(within(i).getByText('negated mention')).toBeInTheDocument();
    expect(within(i).getByTestId('decision')).toHaveTextContent('Not a conflict');
    expect(within(i).getByTestId('decision')).toHaveTextContent('Contrast on purpose.');
    expect(within(i).queryByRole('button', { name: 'Fix…' })).toBeNull();
  });

  it('Fix: the correction pre-filled and editable, confirmed, sent as one job', async () => {
    const api = installApi(
      routes({ 'POST /inconsistencies/fix': { jobId: 'job_77', summary: '1 fix', item: retired.key } }),
    );
    const user = userEvent.setup();
    renderApp('/ui/inconsistencies');
    await waitFor(() => expect(card(retired.key)).toBeTruthy());
    const r = card(retired.key);
    await user.click(within(r).getByRole('button', { name: 'Fix…' }));
    const box = within(r).getByLabelText<HTMLTextAreaElement>('The passage as it should read');
    expect(box.value).toBe('Mehrana is copper-auburn, the herders say.');
    await user.clear(box);
    await user.type(box, 'Mehrana is copper-haired, the herders say.');
    await user.click(within(r).getByRole('button', { name: 'Apply fix…' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog).toHaveTextContent('If-Match');
    expect(dialog).toHaveTextContent('“Mehrana is copper-haired, the herders say.”');
    await user.click(within(dialog).getByRole('button', { name: 'Fix' }));
    await waitFor(() => expect(api.find('POST', '/inconsistencies/fix')).toHaveLength(1));
    expect(api.find('POST', '/inconsistencies/fix')[0]!.body).toEqual({
      key: retired.key,
      passageId: 'ps_nomad',
      text: 'Mehrana is copper-haired, the herders say.',
      confirm: true,
    });
  });

  it('a cancelled confirmation sends nothing', async () => {
    const api = installApi(routes({ 'POST /inconsistencies/fix': { jobId: 'job_77' } }));
    const user = userEvent.setup();
    renderApp('/ui/inconsistencies');
    await waitFor(() => expect(card(report.key)).toBeTruthy());
    const a = card(report.key);
    await user.click(within(a).getByRole('button', { name: 'Fix…' }));
    await user.click(within(a).getByRole('button', { name: 'Apply fix…' }));
    await user.click(await screen.findByRole('button', { name: 'Cancel' }));
    expect(api.find('POST', '/inconsistencies/fix')).toHaveLength(0);
  });

  it('I1.3: Not a conflict with a note, and Not now (Dismiss is gone), each with its tooltip', async () => {
    const api = installApi(routes({ 'POST /inconsistencies/decide': { decision: {} } }));
    const user = userEvent.setup();
    renderApp('/ui/inconsistencies');
    await waitFor(() => expect(card(retired.key)).toBeTruthy());
    const r = card(retired.key);
    expect(within(r).queryByRole('button', { name: 'Dismiss' })).toBeNull();
    expect(within(r).queryByRole('button', { name: 'Intentional…' })).toBeNull();
    const nac = within(r).getByRole('button', { name: 'Not a conflict…' });
    expect(nac.getAttribute('title')).toMatch(/never raises this again for these passages/);
    expect(within(r).getByRole('button', { name: 'Not now' }).getAttribute('title')).toMatch(
      /raised again if any of these passages change/,
    );
    await user.click(nac);
    await user.type(within(r).getByLabelText('Note (optional)'), 'The herders misremember.');
    await user.click(within(r).getByRole('button', { name: 'Mark not a conflict' }));
    await waitFor(() => expect(api.find('POST', '/inconsistencies/decide')).toHaveLength(1));
    expect(api.find('POST', '/inconsistencies/decide')[0]!.body).toEqual({
      key: retired.key,
      decision: 'intentional',
      note: 'The herders misremember.',
    });
    await user.click(within(card(report.key)).getByRole('button', { name: 'Not now' }));
    await waitFor(() => expect(api.find('POST', '/inconsistencies/decide')).toHaveLength(2));
    expect(api.find('POST', '/inconsistencies/decide')[1]!.body).toEqual({
      key: report.key,
      decision: 'not_now',
    });
  });

  it('reopens an intentional item', async () => {
    const api = installApi(routes({ 'POST /inconsistencies/reopen': { reopened: intentional.key } }));
    const user = userEvent.setup();
    renderApp('/ui/inconsistencies');
    await waitFor(() => expect(card(retired.key)).toBeTruthy());
    await user.selectOptions(screen.getByLabelText('State'), 'intentional');
    await waitFor(() => expect(card(intentional.key)).toBeTruthy());
    await user.click(within(card(intentional.key)).getByRole('button', { name: 'Reopen' }));
    await waitFor(() => expect(api.find('POST', '/inconsistencies/reopen')).toHaveLength(1));
    expect(api.find('POST', '/inconsistencies/reopen')[0]!.body).toEqual({ key: intentional.key });
  });

  it('a consistency finding keeps “Pick the right value” (no Fix)', async () => {
    const api = installApi(routes());
    const user = userEvent.setup();
    renderApp('/ui/inconsistencies');
    await waitFor(() => expect(card(consistency.key)).toBeTruthy());
    const c = card(consistency.key);
    expect(within(c).queryByRole('button', { name: 'Fix…' })).toBeNull();
    await user.click(within(c).getByRole('button', { name: 'Pick the right value' }));
    await waitFor(() => expect(api.find('GET', '/audits/findings/9/consistency')).toHaveLength(1));
    expect(await within(c).findByText('The check never decides which value is right.')).toBeInTheDocument();
  });

  it('lists, adds and deletes the owner’s retired descriptions', async () => {
    const api = installApi(
      routes({
        'POST /inconsistencies/declarations': { declaration: { ...declaration, id: 'rd_2' } },
        'POST /inconsistencies/declarations/rd_1/delete': { deleted: 'rd_1' },
      }),
    );
    const user = userEvent.setup();
    renderApp('/ui/inconsistencies');
    const table = await screen.findByRole('table', { name: 'Retired descriptions' });
    expect(table).toHaveTextContent('blonde, blue-violet');
    expect(table).toHaveTextContent('copper-auburn');
    expect(table).toHaveTextContent('also: Mehrana, Mehrana al-Khalid');
    await user.click(screen.getByRole('button', { name: 'Add a retired description' }));
    const form = screen.getByRole('form', { name: 'Retired description' });
    await user.type(within(form).getByLabelText(/^Subject/), 'Mehrana II al-Khalid');
    await user.type(within(form).getByLabelText(/^Authority pages/), 'mehr2cor, mehr2vis');
    await user.type(within(form).getByLabelText(/^Retired terms/), 'silver, grey-eyed');
    await user.type(within(form).getByLabelText(/^Replacement term/), 'black');
    await user.type(within(form).getByLabelText(/^Explanation/), 'black hair, dark eyes');
    await user.click(within(form).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.find('POST', '/inconsistencies/declarations')).toHaveLength(1));
    expect(api.find('POST', '/inconsistencies/declarations')[0]!.body).toEqual({
      subject: 'Mehrana II al-Khalid',
      authorityPageIds: ['mehr2cor', 'mehr2vis'],
      terms: ['silver', 'grey-eyed'],
      replacementTerm: 'black',
      explanation: 'black hair, dark eyes',
      aliases: [],
      note: '',
      active: true,
    });
    await user.click(within(table).getByRole('button', { name: 'Delete' }));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Delete' }));
    await waitFor(() =>
      expect(api.find('POST', '/inconsistencies/declarations/rd_1/delete')).toHaveLength(1),
    );
  });
});
