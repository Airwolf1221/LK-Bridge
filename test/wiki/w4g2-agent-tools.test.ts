/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-explicit-any -- tool JSON */
/**
 * W4g.2 (ADR 0138): FB-053, an agent resolves its own sweep finding (with a reason and the revisions that fixed it) but
 * never dismisses one; FB-054, wiki_workstream lists the workstreams by state, paged. Fixtures only.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import type { McpToolProvider } from '../../src/mcp/server.js';
import type { ToolDeps } from '../../src/mcp/tools/shape.js';
import { wikiTools } from '../../src/mcp/tools/wiki.js';
import { wikiWriteTools } from '../../src/mcp/tools/wiki-write.js';
import { Findings } from '../../src/wiki/checks/findings.js';
import type { WikiService } from '../../src/wiki/service.js';
import { freshWiki, WIKI } from './helpers.js';

const deps = {
  selector: { select: () => ({ ok: true, project: { id: 'p1', name: WIKI, isDefault: true } }) },
  projects: { anyClient: () => undefined, agentDefault: () => ({ id: 'p1', name: WIKI }) },
} as unknown as ToolDeps;
const principal = { principalId: 'grant_1', profile: 'writer', label: 'Claude desktop' };
const WRITER = { principal, scope: 'write' } as never;
const READER = { principal, scope: 'read' } as never;
const AGENT = { author: 'mcp:claude-desktop/writer' };

let svc: WikiService;
let tools: Map<string, McpToolProvider>;

beforeEach(() => {
  svc = freshWiki();
  tools = new Map(
    [...wikiTools(deps, () => svc), ...wikiWriteTools(deps, () => svc, { mode: 'primary' })].map((t) => [
      t.name,
      t,
    ]),
  );
});

async function call(name: string, args: Record<string, unknown>, ctx = WRITER) {
  const t = tools.get(name)!;
  const r = await t.handler(t.inputSchema.parse(args), ctx);
  const text = (r.content[0] as { text: string }).text;
  return { body: JSON.parse(text.split('\n')[0]!), isError: r.isError === true };
}

describe('FB-053: an agent resolves its own sweep finding, never dismisses one', () => {
  it('FB-082 resolves a sweep after a tool fix with a reason alone', async () => {
    const f = new Findings(svc.store).reconcile(svc.wiki(WIKI).id, null, { kinds: [], items: new Set() }, [
      { kind: 'sweep', key: 'sweep:recheck', entity: null, item: null, text: 'Check again', details: {} },
    ]).raised[0]!;
    const reason = 'The corrected check withdrew the warning.';
    const result = await call('wiki_findings', { action: 'resolve', finding: f.uid, reason });
    expect(result.body.finding).toMatchObject({ state: 'resolved', resolvedWithoutRevision: true, reason });
    expect(new Findings(svc.store).finding(f.uid).closed_rev).toBeNull();
  });
  it('resolves fi on Kamigawa Miyuki with a reason and the fixing revision; refuses other kinds and reverted fixes', async () => {
    const r = svc.edit(WIKI, AGENT, [
      { op: 'create_entity', ref: '$k', type: 'character', name: 'Kamigawa Miyuki', firstLife: '$k1' },
    ]);
    const e = svc.store.entity(r.refs.$k!);
    const raise = (kind: 'sweep' | 'lifespan', text: string) =>
      new Findings(svc.store).reconcile(svc.wiki(WIKI).id, null, { kinds: [], items: new Set() }, [
        { kind, key: `${kind}:${text}`, entity: e.id, item: null, text, details: {} },
      ]).raised[0]!.uid;
    const sweep = raise('sweep', 'Her title as of 5A 1 is not stated anywhere.');
    const fix = svc.edit(WIKI, AGENT, [
      { op: 'set_fact', subject: r.refs.$k1, property: 'title', value: { text: 'Miko' } },
    ]).revision;

    // A missing reason and a read-only connection are refused.
    expect((await call('wiki_findings', { action: 'resolve', finding: sweep })).isError).toBe(true);
    const ro = await call(
      'wiki_findings',
      { action: 'resolve', finding: sweep, reason: 'x', revisions: [fix] },
      READER,
    );
    expect(ro.isError).toBe(true);
    expect(ro.body.error.code).toBe('READ_ONLY');

    // Another kind is never the agent's to close.
    const other = raise('lifespan', 'A fact dated before her birth.');
    expect(
      (await call('wiki_findings', { action: 'resolve', finding: other, reason: 'x', revisions: [fix] })).body
        .error.message,
    ).toMatch(/only the owner dismisses one.*An agent resolves only a sweep finding/);

    // A reverted revision puts nothing right.
    const undone = svc.edit(WIKI, AGENT, [
      { op: 'set_fact', subject: r.refs.$k1, property: 'title', value: { text: 'Shrine maiden' } },
    ]).revision;
    svc.revert(WIKI, undone, { author: 'owner' });
    expect(
      (await call('wiki_findings', { action: 'resolve', finding: sweep, reason: 'x', revisions: [undone] }))
        .body.error.message,
    ).toMatch(/has been reverted/);

    const ok = await call('wiki_findings', {
      action: 'resolve',
      finding: sweep,
      reason: 'Her title as of 5A 1 is now recorded.',
      revisions: [fix],
    });
    expect(ok.isError).toBe(false);
    expect(ok.body.finding).toMatchObject({
      finding: sweep,
      kind: 'sweep',
      state: 'resolved',
      resolvedBy: fix,
      reason: 'Her title as of 5A 1 is now recorded.',
    });
    // Resolved, not dismissed: nothing remembered against raising it again.
    expect(svc.db.prepare('SELECT COUNT(*) AS n FROM finding_dismissals').get()).toEqual({ n: 0 });
    const listed = await call('wiki_findings', { kind: 'sweep', state: 'resolved' }, READER);
    expect(listed.body.findings.map((f: any) => f.finding)).toEqual([sweep]);
  });
});

describe('FB-054: wiki_workstream list', () => {
  it('lists open, closed or all, most recently active first, with revision counts, paged', async () => {
    const a = (await call('wiki_workstream', { action: 'open', title: 'Kamigawa lineage' })).body
      .workstream as string;
    const b = (await call('wiki_workstream', { action: 'open', title: 'Shenxia borders' })).body
      .workstream as string;
    const c = (await call('wiki_workstream', { action: 'open', title: 'Festivals' })).body
      .workstream as string;
    for (const ws of [a, a])
      svc.edit(WIKI, { ...AGENT, workstream: ws }, [
        { op: 'create_entity', type: 'place', name: `Place ${Math.random()}` },
      ]);
    await call('wiki_workstream', { action: 'close', workstream: b, summary: 'Done.' });

    const open = await call('wiki_workstream', { action: 'list' });
    expect(open.body.total).toBe(2);
    expect(open.body.workstreams.map((w: any) => [w.workstream, w.name, w.state, w.revisions])).toEqual([
      [a, 'Kamigawa lineage', 'open', 2],
      [c, 'Festivals', 'open', 0],
    ]);
    expect(open.body.workstreams[0].lastActivity).toMatch(/^\d{4}-\d\d-\d\dT/);

    const closed = await call('wiki_workstream', { action: 'list', state: 'closed' });
    expect(closed.body.workstreams.map((w: any) => w.workstream)).toEqual([b]);

    const page1 = await call('wiki_workstream', { action: 'list', state: 'all', limit: 2 });
    expect(page1.body).toMatchObject({ total: 3, offset: 0, next: { offset: 2 } });
    expect(page1.body.workstreams.map((w: any) => w.workstream)).toEqual([b, a]);
    const page2 = await call('wiki_workstream', { action: 'list', state: 'all', limit: 2, offset: 2 });
    expect(page2.body.workstreams.map((w: any) => w.workstream)).toEqual([c]);
    expect(page2.body.next).toBeUndefined();
  });
});

it('attributes the owner’s actions and keeps retired decisions apart in show in both directions', async () => {
  const uid = svc.workstream(WIKI, 'A harbour', 'owner');
  const read = () => svc.workstreamView(WIKI, uid);
  const change = (action: Parameters<WikiService['changeWorkstream']>[2]) =>
    svc.changeWorkstream(WIKI, uid, action, 'owner');
  expect(read()).toMatchObject({ openedBy: 'owner', title: 'A harbour' });
  change({ action: 'rename', title: 'Coast' });
  change({ action: 'decide', decision: 'Keep the quay.' });
  change({ action: 'decide', decision: 'Keep the quay.' });
  expect(() => change({ action: 'retire', decisionId: 1 })).toThrow();
  change({ action: 'retire', decisionId: 2 });
  change({ action: 'close', summary: 'Finish the map.' });
  expect(read()).toMatchObject({
    title: 'Coast',
    state: 'closed',
    summary: 'Finish the map.',
    decisionRecords: [{ id: 3, author: 'owner' }],
    retiredDecisions: [{ id: 2, author: 'owner', retired: { author: 'owner', at: expect.any(Number) } }],
  });
  change({ action: 'reopen' });
  expect(read().history.map((e) => [e.kind, e.author])).toEqual([
    ['rename', 'owner'],
    ['close', 'owner'],
    ['reopen', 'owner'],
  ]);
  const tool = async (action: string, extra = {}) =>
    (await call('wiki_workstream', { action, workstream: uid, ...extra })).body;
  expect(await tool('show')).toMatchObject({ decisions: ['Keep the quay.'], retiredDecisions: [{ id: 2 }] });
  await tool('decide', { decision: 'A lighthouse.' });
  await tool('retire', { decisionId: 3 });
  expect(await tool('show')).toMatchObject({
    decisions: ['A lighthouse.'],
    decisionRecords: [{ author: 'mcp:Claude desktop/writer' }],
    retiredDecisions: [{ id: 2 }, { id: 3, retired: { author: 'mcp:Claude desktop/writer' } }],
  });
  expect((await call('wiki_workstream', { action: 'retire', workstream: uid, decisionId: 3 })).isError).toBe(
    true,
  );
});

it('groups each question, entity and linked report once, with quiet and recent streams in order', async () => {
  const quiet = svc.workstream(WIKI, 'Dormant');
  svc.db.prepare('UPDATE workstreams SET created_at=created_at-7*86400000 WHERE uid=?').run(quiet);
  const uid = (await call('wiki_workstream', { action: 'open', title: 'Ships' })).body.workstream as string;
  const a = svc.edit(WIKI, { ...AGENT, workstream: uid }, [
    { op: 'create_entity', ref: '$p', type: 'place', name: 'The Quay' },
  ]);
  const b = svc.edit(WIKI, { ...AGENT, workstream: uid }, [
    { op: 'open_question', text: 'Which harbour?', ref: '$q', items: [a.refs.$p!] },
  ]);
  const { Feedback } = await import('../../src/wiki/feedback.js');
  const log = new Feedback(svc, WIKI);
  log.report(
    {
      kind: 'defect',
      title: 'Links',
      severity: 'friction',
      items: [a.revision, b.revision],
      report: {
        did: { tool: 'wiki_read', steps: 'Open it.' },
        happened: 'A link failed.',
        expected: 'A link.',
        canon: { effect: 'none' },
        confidence: 'certain',
      },
    },
    AGENT,
  );
  expect(svc.workstreams(WIKI).workstreams).toMatchObject([
    { workstream: uid, connection: 'Claude desktop', quiet: false, revisions: 2, questions: 1, feedback: 1 },
    { workstream: quiet, quiet: true },
  ]);
  expect(svc.workstreamView(WIKI, uid)).toMatchObject({
    questions: [{ state: 'open' }],
    revisions: [{ uid: b.revision }, { uid: a.revision }],
    feedback: [{ entry: 'FB-001' }],
    entities: [{ name: 'The Quay' }],
  });
  svc.answerQuestion(WIKI, b.refs.$q!, { answer: 'West.' });
  expect(svc.workstreams(WIKI).workstreams[0]!.questions).toBe(0);
  await call('wiki_feedback', {
    action: 'report',
    workstream: uid,
    title: 'The map loses its scale',
    kind: 'defect',
    severity: 'friction',
    did: { tool: 'wiki_map', steps: 'Reopen a map.' },
    happened: 'Scale changed.',
    expected: 'Same scale.',
    canon: { effect: 'none' },
    confidence: 'certain',
  });
  expect(svc.workstreamView(WIKI, uid).feedback.map((f) => f.entry)).toEqual(['FB-002', 'FB-001']);
});
