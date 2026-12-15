/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call -- tool JSON */
/**
 * W4d.4 (ADR 0131): the feedback log.
 *
 * - 16: an entry per issue, numbered FB-001 …, with its report, linked items checked, the server's stamp; never canon (no
 *   revision, no finding, the wiki's content unchanged); no secrets (credential-named keys redacted, the bridge's own
 *   values replaced, a credential's shape refused); size limits.
 * - 17: `wiki_feedback`: report returns the similar open entries first and files nothing; a note, or differentFrom;
 *   agents set reproduced or retested only, with a note; the owner sets the rest (fixed with its version); list and read
 *   by status, kind, tool and item. The live wiki's log is the default, in shadow too.
 * - 18: the guide's feedback topic, and the nightly topic sending tool faults there.
 * - 19: the brief for a build (Markdown); a change says so on the wiki's event stream; a clone's trial starts empty.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { McpToolProvider } from '../../src/mcp/server.js';
import { STAGES, TOOL_STAGES } from '../../src/mcp/tool-stages.js';
import type { ToolDeps } from '../../src/mcp/tools/shape.js';
import { WIKI_FEEDBACK_DESCRIPTION } from '../../src/mcp/tools/wiki-feedback.js';
import { WIKI_GUIDE, wikiWriteTools } from '../../src/mcp/tools/wiki-write.js';
import { onWikiChange, type WikiChange } from '../../src/wiki/events.js';
import { Feedback, type FeedbackReport } from '../../src/wiki/feedback.js';
import { WikiService } from '../../src/wiki/service.js';
import { cloneWiki } from '../../src/wiki/trial.js';
import type { BlockContent, Inline } from '../../src/wiki/content.js';
import { ARKONA_CALENDAR, importTypedWiki, WIKI } from './helpers.js';

const t = (text: string): Inline => ({ type: 'text', text });
const p = (...content: Inline[]): BlockContent => ({ type: 'paragraph', content });
const IMPORT = { author: 'importer' };
const AGENT = { author: 'mcp:Claude desktop/writer', toolsHash: 'a1b2c3d4', build: '1.0.2+abc1234' };
const OWNER = { author: 'owner', build: '1.0.3' };

const deps = {
  selector: { select: () => ({ ok: true, project: { id: 'p1', name: WIKI, isDefault: true } }) },
  projects: { anyClient: () => undefined, agentDefault: () => ({ id: 'p1', name: WIKI }) },
} as unknown as ToolDeps;
const CTX = {
  principal: { principalId: 'grant_1', profile: 'writer', label: 'Claude desktop' },
  toolsVersion: { version: { id: 'f00dcafe', tools: 40, build: '1.0.2+abc1234' }, listed: null },
} as never;

function toolsOf(svc: WikiService, mode: 'primary' | 'shadow' = 'primary', trial: WikiService | null = null) {
  return new Map<string, McpToolProvider>(
    wikiWriteTools(
      deps,
      () => svc,
      () => trial,
      { mode, sweepCap: () => 50 },
    ).map((x) => [x.name, x]),
  );
}

async function call(tools: Map<string, McpToolProvider>, args: Record<string, unknown>) {
  const tool = tools.get('wiki_feedback')!;
  const r = await tool.handler(tool.inputSchema.parse(args), CTX);
  const text = (r.content[0] as { text: string }).text;
  return { body: JSON.parse(text.split('\n')[0]!), text, isError: r.isError === true };
}

function world() {
  const w = importTypedWiki();
  const r = w.edit(WIKI, IMPORT, [
    { op: 'create_entity', ref: '$v', type: 'equipment', name: 'HMS Viceroy' },
    { op: 'create_document', ref: '$d', entity: '$v', name: 'Vessel Profile' },
    { op: 'insert_block', ref: '$b', document: '$d', content: p(t('A first-rate ship of the line.')) },
  ]);
  const refs = r.refs as Record<string, string>;
  return { w, refs, revision: r.revision };
}

const empty: FeedbackReport = {
  did: { tool: 'wiki_edit', args: { document: 'd_x', markdown: 'A paragraph.' } },
  happened:
    'Inserting the first paragraph into an empty document was refused: blocks without anchors need a place.',
  expected: 'An empty document takes its first paragraph at its start.',
  canon: { effect: 'prevented' },
  workaround: 'Used section with the document id.',
  confidence: 'certain',
};

const counts = (w: WikiService) => ({
  revisions: (w.db.prepare('SELECT COUNT(*) AS n FROM revisions').get() as { n: number }).n,
  findings: (w.db.prepare('SELECT COUNT(*) AS n FROM findings').get() as { n: number }).n,
  facts: (w.db.prepare('SELECT COUNT(*) AS n FROM facts').get() as { n: number }).n,
  blocks: (w.db.prepare('SELECT COUNT(*) AS n FROM blocks').get() as { n: number }).n,
});

describe('16. the log: entries, items, stamps; never canon; no secrets', () => {
  it('files FB-001 with its report, checked items and the server’s stamp, and changes nothing in the wiki', () => {
    const { w, refs, revision } = world();
    const before = counts(w);
    const log = new Feedback(w, WIKI);
    const r = log.report(
      {
        title: 'An empty document needs an anchor for its first block',
        kind: 'ergonomics',
        severity: 'friction',
        report: empty,
        items: [refs.$d!, refs.$v!],
      },
      AGENT,
    );
    expect(r).toEqual({ filed: true, entry: 'FB-001', status: 'observed' });
    const e = log.read('fb-001');
    expect(e).toMatchObject({
      entry: 'FB-001',
      kind: 'ergonomics',
      severity: 'friction',
      status: 'observed',
      tool: 'wiki_edit',
      author: AGENT.author,
      toolsHash: AGENT.toolsHash,
      build: AGENT.build,
      report: empty,
      notes: [],
    });
    expect(e.items.map((i) => [i.kind, i.label, i.href, i.exists]).sort()).toEqual([
      ['document', 'HMS Viceroy: Vessel Profile', `/w/doc/${refs.$d}`, true],
      ['entity', 'HMS Viceroy', `/w/${refs.$v}`, true],
    ]);
    // Never canon: no revision, no finding, no fact or block changed.
    expect(counts(w)).toEqual(before);
    // A block, a fact's entity, a revision: each opens where it belongs.
    const more = log.report(
      {
        title: 'A mention in a vessel profile was offered the wrong place',
        kind: 'defect',
        severity: 'blocks work',
        report: {
          did: { tool: 'wiki_revision', steps: 'Previewed a revision adding “Viceroy” to the profile.' },
          happened: 'The names to resolve offered the place Viceroy Bay first.',
          expected: 'The ship the profile is about first.',
          canon: { effect: 'changed', revisions: [revision] },
          confidence: 'likely',
        },
        items: [refs.$b!],
      },
      AGENT,
    );
    expect(more).toMatchObject({ filed: true, entry: 'FB-002' });
    const two = log.read('FB-002');
    expect(two.items.map((i) => [i.kind, i.href])).toEqual(
      expect.arrayContaining([
        ['block', `/w/doc/${refs.$d}#${refs.$b}`],
        ['revision', '/review'],
      ]),
    );
  });

  it('refuses items that are not this wiki’s, an effect “changed” without revisions, and oversized parts', () => {
    const { w } = world();
    const log = new Feedback(w, WIKI);
    const base = {
      title: 'Something',
      kind: 'defect' as const,
      severity: 'friction' as const,
      report: empty,
    };
    expect(() => log.report({ ...base, items: ['x_123'] }, AGENT)).toThrow(/not an item the log links to/);
    expect(() => log.report({ ...base, items: ['e_0000000000000000'] }, AGENT)).toThrow(
      /there is no entity e_0000000000000000 in this wiki/,
    );
    expect(() => log.report({ ...base, report: { ...empty, canon: { effect: 'changed' } } }, AGENT)).toThrow(
      /needs the revisions that changed it/,
    );
    expect(() =>
      log.report(
        { ...base, report: { ...empty, did: { tool: 'wiki_edit', args: { markdown: 'x'.repeat(9000) } } } },
        AGENT,
      ),
    ).toThrow(/at most 8192\. Give the smallest arguments/);
    expect(() => log.report({ ...base, title: 'x'.repeat(201) }, AGENT)).toThrow(/title is at most 200/);
    expect(log.list().total).toBe(0);
  });

  it('keeps secrets out: credential-named keys redacted, the bridge’s own values replaced, a credential’s shape refused', () => {
    const { w } = world();
    const SECRET = 'lkb_live_value_0123456789';
    const log = new Feedback(w, WIKI, { secrets: () => [SECRET] });
    const r = log.report(
      {
        title: 'A refusal quoted the request',
        kind: 'defect',
        severity: 'friction',
        report: {
          ...empty,
          did: { tool: 'bridge_info', args: { apiKey: 'abc', nested: { authorization: 'x', fine: 'y' } } },
          happened: `The message quoted ${SECRET} back.`,
        },
      },
      AGENT,
    );
    expect(r.filed).toBe(true);
    const e = log.read('FB-001');
    expect(e.report.did.args).toEqual({
      apiKey: '[redacted]',
      nested: { authorization: '[redacted]', fine: 'y' },
    });
    expect(e.report.happened).toBe('The message quoted [redacted] back.');
    for (const bad of [
      'It sent Authorization: Bearer abcdefghijklmnopqrstuvwx12345',
      'The key was sk-ant-abcdefghijklmnopqrstuvwxyz0123',
      'password=hunter2hunter2',
      'ghp_abcdefghijklmnopqrstuvwxyz0123456789',
    ])
      expect(
        () =>
          log.report(
            { title: 'Leak', kind: 'defect', severity: 'friction', report: { ...empty, happened: bad } },
            AGENT,
          ),
        bad,
      ).toThrow(/shaped like a credential.*Nothing was filed/);
    expect(log.list().total).toBe(1);
  });
});

describe('17. wiki_feedback: search first, notes, statuses, list and read', () => {
  it('returns the similar open entries and files nothing; a note joins it; differentFrom files apart', async () => {
    const { w, refs } = world();
    const tools = toolsOf(w);
    const report = {
      action: 'report',
      title: 'An empty document needs an anchor for its first block',
      kind: 'ergonomics',
      severity: 'friction',
      did: { tool: 'wiki_edit', args: { document: refs.$d, markdown: 'A paragraph.' } },
      happened: empty.happened,
      expected: empty.expected,
      canon: { effect: 'prevented' },
      confidence: 'certain',
      items: [refs.$d],
    };
    const first = await call(tools, report);
    expect(first.isError, first.text).toBe(false);
    expect(first.body).toMatchObject({ filed: true, entry: 'FB-001', status: 'observed' });
    expect(new Feedback(w, WIKI).read('FB-001')).toMatchObject({
      author: 'mcp:Claude desktop/writer',
      toolsHash: 'f00dcafe',
      build: '1.0.2+abc1234',
    });

    // The same issue, in other words: found by its words and its item; nothing filed.
    const again = await call(tools, {
      ...report,
      title: 'First block into an empty document refused without an anchor',
      happened:
        'wiki_edit refused the first paragraph of an empty document: blocks without anchors need a place.',
    });
    expect(again.body.filed).toBe(false);
    expect(again.body.similar).toEqual([
      expect.objectContaining({ entry: 'FB-001', sharedItems: [refs.$d], status: 'observed' }),
    ]);
    expect(again.body.next).toMatch(/^Nothing was filed/);
    expect(new Feedback(w, WIKI).list().total).toBe(1);

    // By words alone (no shared item), with the same tool.
    const words = await call(tools, { ...report, items: undefined });
    expect(words.body.similar.map((s: { entry: string }) => s.entry)).toEqual(['FB-001']);

    const noted = await call(tools, {
      action: 'note',
      entry: 'FB-001',
      text: 'Seen again on HMS Audacious’s empty profile.',
    });
    expect(noted.body).toMatchObject({ entry: 'FB-001', status: 'observed', notes: 1 });

    // Judged different: filed, with a note naming the one it differs from.
    const apart = await call(tools, { ...report, differentFrom: ['FB-001'] });
    expect(apart.body).toMatchObject({ filed: true, entry: 'FB-002' });
    expect(new Feedback(w, WIKI).read('FB-002').notes[0]!.text).toBe(
      'Filed apart from FB-001: judged a different issue.',
    );

    // A different issue altogether is filed at once.
    const other = await call(tools, {
      action: 'report',
      title: 'bridge_info says writes are off while the wiki takes them',
      kind: 'documentation',
      severity: 'blocks work',
      did: { tool: 'bridge_info' },
      happened: 'readOnly true and canWrite false, though wiki revisions applied.',
      expected: 'LegendKeeper’s state apart from the wiki’s.',
      canon: { effect: 'none' },
      confidence: 'certain',
    });
    expect(other.body).toMatchObject({ filed: true, entry: 'FB-003' });
  });

  it('agents set reproduced or retested with a note; the owner sets the rest, fixed with its version', async () => {
    const { w } = world();
    const tools = toolsOf(w);
    new Feedback(w, WIKI).report(
      { title: 'Something wrong', kind: 'defect', severity: 'blocks work', report: empty },
      AGENT,
    );
    const owners = await call(tools, { action: 'status', entry: 'FB-001', status: 'fixed', text: 'Done.' });
    expect(owners.isError).toBe(true);
    expect(owners.text).toMatch(/fixed is the owner’s to set, on the dashboard’s Feedback page/);
    const early = await call(tools, {
      action: 'status',
      entry: 'FB-001',
      status: 'retested',
      text: 'Works now.',
    });
    expect(early.text).toMatch(/FB-001 is observed: retested follows fixed/);
    const noNote = await call(tools, { action: 'status', entry: 'FB-001', status: 'reproduced' });
    expect(noNote.text).toMatch(/status needs text: the evidence for the status/);
    const rep = await call(tools, {
      action: 'status',
      entry: 'FB-001',
      status: 'reproduced',
      text: 'Smallest case: an empty document, one paragraph, no section.',
    });
    expect(rep.body).toMatchObject({ entry: 'FB-001', status: 'reproduced', notes: 1 });

    const log = new Feedback(w, WIKI);
    expect(() => log.note('FB-001', { text: 'Fixed.', status: 'fixed' }, OWNER, 'owner')).toThrow(
      /fixed needs the version it was fixed in/,
    );
    expect(
      log.note('FB-001', { text: 'Fixed in W4d.3.', status: 'fixed', fixedIn: '1.0.3' }, OWNER, 'owner'),
    ).toEqual({
      entry: 'FB-001',
      status: 'fixed',
      notes: 2,
    });
    const ok = await call(tools, {
      action: 'status',
      entry: 'FB-001',
      status: 'retested',
      text: 'Inserted fine on 1.0.3.',
    });
    expect(ok.body.status).toBe('retested');
    const e = log.read('FB-001');
    expect(e).toMatchObject({ status: 'retested', fixedIn: '1.0.3' });
    expect(e.notes.map((n) => [n.statusFrom, n.statusTo, n.author])).toEqual([
      ['observed', 'reproduced', 'mcp:Claude desktop/writer'],
      ['reproduced', 'fixed', 'owner'],
      ['fixed', 'retested', 'mcp:Claude desktop/writer'],
    ]);
    // The owner may set any status: won’t fix.
    expect(log.note('FB-001', { text: 'Leaving it.', status: 'won’t fix' }, OWNER, 'owner').status).toBe(
      'won’t fix',
    );
  });

  it('lists by status, kind, tool and item, newest first, with the counts; reads one', async () => {
    const { w, refs } = world();
    const log = new Feedback(w, WIKI);
    log.report(
      { title: 'Edit refused', kind: 'ergonomics', severity: 'friction', report: empty, items: [refs.$d!] },
      AGENT,
    );
    log.report(
      {
        title: 'Vessels have no type',
        kind: 'schema request',
        severity: 'blocks work',
        report: {
          did: { tool: 'wiki_set_facts', args: { property: 'armament' } },
          happened: 'NOT_A_FIELD for armament on equipment.',
          expected: 'A vessel type with armament.',
          canon: { effect: 'prevented' },
          confidence: 'certain',
        },
      },
      AGENT,
    );
    log.note('FB-002', { text: 'Done.', status: 'fixed', fixedIn: '1.0.3' }, OWNER, 'owner');
    log.note('FB-002', { text: 'Confirmed.', status: 'retested' }, AGENT, 'agent');
    const tools = toolsOf(w);
    const all = await call(tools, { action: 'list' });
    expect(all.body.entries.map((e: { entry: string }) => e.entry)).toEqual(['FB-002', 'FB-001']);
    expect(all.body.counts).toMatchObject({ observed: 1, retested: 1, fixed: 0 });
    expect(all.body.open).toBe(1);
    expect((await call(tools, { action: 'list', open: true })).body.total).toBe(1);
    expect((await call(tools, { action: 'list', kind: 'schema request' })).body.entries[0].entry).toBe(
      'FB-002',
    );
    expect((await call(tools, { action: 'list', tool: 'wiki_edit' })).body.entries[0].entry).toBe('FB-001');
    expect((await call(tools, { action: 'list', item: refs.$d })).body.total).toBe(1);
    expect((await call(tools, { action: 'list', status: 'retested' })).body.total).toBe(1);
    const read = await call(tools, { action: 'read', entry: 'FB-002' });
    expect(read.body).toMatchObject({ entry: 'FB-002', status: 'retested', fixedIn: '1.0.3' });
    expect((await call(tools, { action: 'read', entry: 'FB-9' })).text).toMatch(/There is no entry FB-9/);
    expect((await call(tools, { action: 'read', entry: 'BR-001' })).text).toMatch(/entries are named FB-001/);
  });

  it('reports to the live wiki by default, in shadow too (it is not canon); the trial’s log on asking', async () => {
    const { w } = world();
    const trial = importTypedWiki(2);
    trial.createWiki(`${WIKI}-trial`, 'Arkona (trial)', ARKONA_CALENDAR);
    const tools = toolsOf(w, 'shadow', trial);
    const r = await call(tools, {
      action: 'report',
      title: 'Something',
      kind: 'defect',
      severity: 'friction',
      did: { tool: 'wiki_search' },
      happened: 'It happened.',
      expected: 'It should not.',
      canon: { effect: 'none' },
      confidence: 'unsure',
    });
    expect(r.isError, r.text).toBe(false);
    expect(new Feedback(w, WIKI).list().total).toBe(1);
    const inTrial = await call(tools, { action: 'list', wiki: 'trial' });
    expect(inTrial.body.total).toBe(0);
  });

  it('describes itself as for the tools, never canon, within the description limit', () => {
    expect(WIKI_FEEDBACK_DESCRIPTION).toMatch(
      /never canon: a disagreement in canon is wiki_ask, a gap .* unresolved point/,
    );
    expect(WIKI_FEEDBACK_DESCRIPTION.length).toBeLessThan(900);
    expect(TOOL_STAGES.wiki_feedback).toBe('W4d');
    // W4e (ADR 0132) came later: W4d stays a stage, no longer the newest.
    expect(STAGES).toContain('W4d');
  });
});

describe('18. the guide', () => {
  it('has a feedback topic, and the nightly topic sends tool faults there', () => {
    const f = WIKI_GUIDE.feedback!;
    for (const w of [
      'never canon',
      'wiki_ask',
      'unresolved point',
      'Your own mistake counts only when the error could have been clearer',
      'One issue per entry',
      'Search first',
      'smallest reproduction',
      'Never a key, token or password',
      'Never change canon to work around a defect without saying so',
    ])
      expect(f).toContain(w);
    expect(f.length).toBeLessThan(1600);
    expect(WIKI_GUIDE.nightly).toContain('report it with wiki_feedback');
    expect(WIKI_GUIDE.nightly!.length).toBeLessThan(1600);
    expect(WIKI_GUIDE.overview).toContain('topic feedback');
  });
});

describe('19. the brief, the event stream, the clone', () => {
  it('writes chosen entries as Markdown for a build brief', () => {
    const { w, refs } = world();
    const log = new Feedback(w, WIKI);
    log.report(
      { title: 'Edit refused', kind: 'ergonomics', severity: 'friction', report: empty, items: [refs.$d!] },
      AGENT,
    );
    log.note('FB-001', { text: 'Smaller case.', status: 'reproduced' }, AGENT, 'agent');
    const md = log.brief(['FB-001']);
    expect(md).toContain('# Feedback from the wiki (1)');
    expect(md).toContain('## FB-001 — Edit refused');
    expect(md).toContain('**Kind**: ergonomics. **Severity**: friction. **Status**: reproduced.');
    expect(md).toContain('"markdown": "A paragraph."');
    expect(md).toContain(`**Items**: ${refs.$d} (document: HMS Viceroy: Vessel Profile)`);
    expect(md).toMatch(/\(observed → reproduced\): Smaller case\./);
  });

  it('says on the wiki’s event stream when an entry is filed or noted', () => {
    const { w } = world();
    const seen: WikiChange[] = [];
    const off = onWikiChange((c) => seen.push(c));
    try {
      const log = new Feedback(w, WIKI);
      log.report({ title: 'Edit refused', kind: 'ergonomics', severity: 'friction', report: empty }, AGENT);
      log.note('FB-001', { text: 'Again.' }, AGENT, 'agent');
    } finally {
      off();
    }
    expect(seen).toEqual([
      { wiki: WIKI, change: 'feedback' },
      { wiki: WIKI, change: 'feedback' },
    ]);
  });

  const dir = mkdtempSync(join(tmpdir(), 'w4d4-clone-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('a clone’s trial wiki starts with an empty log; the live wiki keeps its own', async () => {
    const { w } = world();
    new Feedback(w, WIKI).report(
      { title: 'Edit refused', kind: 'ergonomics', severity: 'friction', report: empty },
      AGENT,
    );
    new Feedback(w, WIKI).note('FB-001', { text: 'Again.' }, AGENT, 'agent');
    const path = join(dir, 'trial.db');
    await cloneWiki(w.db, path, WIKI);
    const trial = WikiService.open(path);
    try {
      expect(new Feedback(trial, `${WIKI}-trial`).list().total).toBe(0);
      expect(trial.db.prepare('SELECT COUNT(*) AS n FROM feedback_notes').get()).toEqual({ n: 0 });
    } finally {
      trial.close();
    }
    expect(new Feedback(w, WIKI).list().total).toBe(1);
  });
});
