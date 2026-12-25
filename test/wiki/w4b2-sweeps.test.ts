/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-explicit-any -- tool JSON */
/**
 * W4b.2 (ADR 0121): the nightly sweeps. wiki_sweep hands out the next entities (changed since their last review first,
 * then never reviewed, then the least recently reviewed) up to the nightly cap, each with its documents and facts;
 * records each review at the revision the entity stood at; turns what was left into a finding of kind `sweep`, never
 * again once the owner dismissed it; and sums the night up as the run report. Fixtures only.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { McpToolProvider } from '../../src/mcp/server.js';
import type { ToolDeps } from '../../src/mcp/tools/shape.js';
import { wikiWriteTools } from '../../src/mcp/tools/wiki-write.js';
import type { BlockContent } from '../../src/wiki/content.js';
import type { WikiService } from '../../src/wiki/service.js';
import { Sweeps } from '../../src/wiki/sweep.js';
import { blocksToMarkdown } from '../../src/wiki/markdown.js';
import { call, toolsOf } from './w5a-tools.js';
import { freshWiki, WIKI } from './helpers.js';

const deps = {
  selector: { select: () => ({ ok: true, project: { id: 'p1', name: WIKI, isDefault: true } }) },
  projects: { anyClient: () => undefined, agentDefault: () => ({ id: 'p1', name: WIKI }) },
} as unknown as ToolDeps;
const CTX = { principal: { principalId: 'grant_1', profile: 'writer', label: 'claude-desktop' } } as never;
const para = (text: string): BlockContent => ({ type: 'paragraph', content: [{ type: 'text', text }] });

let svc: WikiService;
let refs: Record<string, string>;
let cap = 10;
let tools: Map<string, McpToolProvider>;

beforeEach(() => {
  svc = freshWiki();
  refs = svc.edit(WIKI, { author: 'mcp:claude-desktop/writer' }, [
    { op: 'create_entity', ref: '$m', type: 'character', name: 'Mehrana al-Azraq', firstLife: '$m1' },
    { op: 'create_entity', ref: '$q', type: 'place', name: 'Al-Qudah' },
    { op: 'create_entity', ref: '$y', type: 'place', name: 'Yue Bailu' },
    { op: 'set_fact', subject: '$m1', property: 'title', value: { text: 'Sultana' } },
    { op: 'create_document', ref: '$bio', entity: '$m', name: 'Biography' },
    { op: 'insert_block', document: '$bio', content: para('Mehrana rode north in spring.') },
  ]).refs;
  cap = 10;
  tools = new Map(
    wikiWriteTools(deps, () => svc, { mode: 'primary', sweepCap: () => cap }).map((t) => [t.name, t]),
  );
});

async function sweep(args: Record<string, unknown>): Promise<{ body: any; isError: boolean }> {
  const t = tools.get('wiki_sweep')!;
  const r = await t.handler(t.inputSchema.parse({ ...args }), CTX);
  const text = (r.content[0] as { text: string }).text;
  return { body: JSON.parse(text.split('\n')[0]!), isError: r.isError === true };
}

const names = (b: any) => (b.entities as any[]).map((e) => e.name as string);

describe('wiki_sweep next', () => {
  it('hands out never-reviewed entities first, each with its documents and facts, and never one twice a night', async () => {
    const first = await sweep({ action: 'next', limit: 2 });
    expect(first.isError).toBe(false);
    expect(first.body.run).toMatch(/^sw_/);
    expect(first.body.entities).toHaveLength(2);
    const m = (first.body.entities as any[]).find((e) => e.name === 'Mehrana al-Azraq');
    expect(m.why).toBe('never reviewed');
    expect(m.documents[0].markdown).toContain('Mehrana rode north in spring.');
    expect((m.facts as any[]).some((f) => f.property === 'title' && f.life)).toBe(true);
    const second = await sweep({ action: 'next', run: first.body.run, limit: 5 });
    expect(names(second.body)).toEqual(['Yue Bailu']);
    expect(second.body.done).toMatch(/Every entity has been handed out/);
  });

  it('stops at the nightly cap', async () => {
    cap = 2;
    const a = await sweep({ action: 'next', limit: 5 });
    expect(a.body.entities).toHaveLength(2);
    expect(a.body.remaining).toBe(0);
    expect(a.body.done).toMatch(/cap \(2\) is reached/);
    const b = await sweep({ action: 'next', run: a.body.run });
    expect(b.body.entities).toHaveLength(0);
  });

  it('next night: changed since their last review first, then the least recently reviewed', async () => {
    const night1 = await sweep({ action: 'next', limit: 5 });
    const run1 = night1.body.run as string;
    // Reviewed in this order: Al-Qudah, Yue Bailu, Mehrana.
    for (const n of ['Al-Qudah', 'Yue Bailu', 'Mehrana al-Azraq'])
      expect((await sweep({ action: 'record', run: run1, entity: n, outcome: 'clean' })).isError).toBe(false);
    await sweep({ action: 'summary', run: run1 });
    // Then Mehrana's biography changes.
    const bio = svc.entity(WIKI, refs.$m!).documents[0]!.uid;
    svc.edit(WIKI, { author: 'mcp:claude-desktop/writer' }, [
      { op: 'insert_block', document: bio, content: para('She returned in autumn.') },
    ]);
    const night2 = await sweep({ action: 'next', limit: 5 });
    expect(names(night2.body)).toEqual(['Mehrana al-Azraq', 'Al-Qudah', 'Yue Bailu']);
    expect(night2.body.entities[0].why).toMatch(/^changed since its last review/);
    expect(night2.body.entities[1].why).toMatch(/^least recently reviewed/);
  });

  it('refuses a finished run', async () => {
    const a = await sweep({ action: 'next', limit: 1 });
    await sweep({ action: 'summary', run: a.body.run });
    const b = await sweep({ action: 'next', run: a.body.run });
    expect(b.isError).toBe(true);
    expect(b.body.error.message).toMatch(/is finished/);
  });
});

describe('wiki_sweep record and summary', () => {
  it('records each review at its revision, and needs what each outcome names', async () => {
    const run = (await sweep({ action: 'next', limit: 5 })).body.run as string;
    const r = await sweep({ action: 'record', run, entity: 'Mehrana al-Azraq', outcome: 'clean' });
    expect(r.body.reviewedAt).toMatch(/^r_/);
    const row = svc.db
      .prepare('SELECT outcome, revision_id FROM sweep_reviews WHERE entity_id = ?')
      .get(svc.store.entity(refs.$m!).id) as { outcome: string; revision_id: number };
    expect(row.outcome).toBe('clean');
    expect(row.revision_id).toBeGreaterThan(0);
    expect(
      (await sweep({ action: 'record', run, entity: 'Al-Qudah', outcome: 'fixed' })).body.error.message,
    ).toMatch(/names the revisions/);
    expect(
      (await sweep({ action: 'record', run, entity: 'Al-Qudah', outcome: 'asked' })).body.error.message,
    ).toMatch(/questions/);
    expect(
      (await sweep({ action: 'record', run, entity: 'Al-Qudah', outcome: 'left' })).body.error.message,
    ).toMatch(/what could not be fixed/);
    const other = (await sweep({ action: 'next', limit: 1 })).body.run as string;
    expect(
      (await sweep({ action: 'record', run: other, entity: 'Yue Bailu', outcome: 'clean' })).body.error
        .message,
    ).toMatch(/was not handed out/);
  });

  it('leaves a sweep finding, and never raises it again once the owner dismissed it', async () => {
    const run = (await sweep({ action: 'next', limit: 5 })).body.run as string;
    const left = 'The biography gives no year for the ride north; the facts hold none either.';
    const r = await sweep({ action: 'record', run, entity: 'Mehrana al-Azraq', outcome: 'left', left });
    expect(r.body.finding).toMatch(/^fi_/);
    const open = svc.findings(WIKI, { kind: 'sweep', state: 'open' }).findings;
    expect(open).toHaveLength(1);
    expect(open[0]!.text).toBe(left);
    svc.dismissFinding(WIKI, r.body.finding as string, 'Deliberately vague.');
    const run2 = (await sweep({ action: 'next', limit: 5 })).body.run as string;
    const again = await sweep({
      action: 'record',
      run: run2,
      entity: 'Mehrana al-Azraq',
      outcome: 'left',
      left,
    });
    expect(again.body.finding).toBeUndefined();
    expect(again.body.note).toMatch(/dismissed this before/);
    expect(svc.findings(WIKI, { kind: 'sweep', state: 'open' }).findings).toHaveLength(0);
  });

  it('sums the night up: reviewed, fixed, asked and left, as the run report', async () => {
    const run = (await sweep({ action: 'next', limit: 5 })).body.run as string;
    const bio = svc.entity(WIKI, refs.$m!).documents[0]!.uid;
    const fix = svc.edit(WIKI, { author: 'mcp:claude-desktop/writer' }, [
      { op: 'insert_block', document: bio, content: para('She was crowned in Al-Qudah.') },
    ]).revision;
    const q = svc.edit(WIKI, { author: 'mcp:claude-desktop/writer' }, [
      { op: 'open_question', ref: '$q1', text: 'Which year did Yue Bailu fall?' },
    ]).refs.$q1!;
    await sweep({ action: 'record', run, entity: 'Mehrana al-Azraq', outcome: 'fixed', revisions: [fix] });
    await sweep({ action: 'record', run, entity: 'Yue Bailu', outcome: 'asked', questions: [q] });
    await sweep({
      action: 'record',
      run,
      entity: 'Al-Qudah',
      outcome: 'left',
      left: 'Its founding is undated.',
    });
    const s = await sweep({ action: 'summary', run });
    expect(s.body.counts).toEqual({ reviewed: 3, clean: 0, fixed: 1, asked: 1, left: 1 });
    expect(s.body.fixed[0]).toMatchObject({ name: 'Mehrana al-Azraq', revisions: [fix] });
    expect(s.body.asked[0]).toMatchObject({ name: 'Yue Bailu', questions: [q] });
    expect(s.body.left[0].finding).toMatch(/^fi_/);
    expect(s.body.report).toBe(`Sweep ${run}: 3 reviewed (0 clean), 1 fixed, 1 asked, 1 left.`);
  });

  it('in shadow, the wiki refuses it', async () => {
    const shadow = new Map(wikiWriteTools(deps, () => svc).map((t) => [t.name, t]));
    const t = shadow.get('wiki_sweep')!;
    const r = await t.handler(t.inputSchema.parse({ action: 'next' }), CTX);
    expect(r.isError).toBe(true);
    expect((r.content[0] as { text: string }).text).toMatch(/WIKI_SHADOW/);
  });
});

const writer = { author: 'mcp:claude-desktop/writer' };
const owner = { author: 'owner' };

it('E-07 freezes a finished report and refuses invented questions, foreign references and unapplied fixes', async () => {
  const s = new Sweeps(svc, WIKI, writer.author);
  const { run } = s.next({ cap: 1 });
  const entity = refs.$m!;
  const asked = { run, entity, outcome: 'asked' as const, questions: ['q_0000000000000000'] };
  expect(() => s.record(asked)).toThrow(/No question/);
  svc.createWiki('other', 'Other', svc.calendar(WIKI).definition);
  const foreign = svc.edit('other', writer, [{ op: 'open_question', ref: '$q', text: 'Whose story?' }]);
  expect(() => s.record({ ...asked, questions: [foreign.refs.$q!] })).toThrow(/No question/);
  const draft = svc.openRevision(WIKI, writer);
  const fix = (revision: string) => s.record({ run, entity, outcome: 'fixed', revisions: [revision] });
  expect(() => fix(draft)).toThrow(/applied/);
  svc.abandon(WIKI, draft);
  expect(() => fix(draft)).toThrow(/applied/);
  expect(svc.revisionOf(WIKI, draft).sweep).toBe(0);
  expect(s.latest()?.counts.reviewed).toBe(0);
  s.record({ run, entity, outcome: 'clean' });
  const summary = s.summary(run);
  const retry = await sweep({ action: 'record', ...asked });
  expect(retry.body.error.message).toMatch(/finished.*summary/);
  expect(() => s.record({ run, entity, outcome: 'left', left: 'Too late' })).toThrow(/finished/);
  expect(s.summary(run)).toEqual(summary);
  expect(svc.findings(WIKI, { kind: 'sweep' }).total).toBe(0);
});

it('E-07 rolls back the finding, review and attribution together on a late failure', () => {
  const s = new Sweeps(svc, WIKI, writer.author);
  const { run } = s.next({ cap: 1 });
  const fix = svc.edit(WIKI, writer, [
    { op: 'insert_block', document: refs.$bio, content: para('A fix.') },
  ]).revision;
  svc.db.exec(
    "CREATE TRIGGER fail BEFORE UPDATE OF sweep ON revisions BEGIN SELECT RAISE(ABORT,'test fault'); END",
  );
  expect(() => s.record({ run, entity: refs.$m!, outcome: 'left', left: 'A gap', revisions: [fix] })).toThrow(
    /test fault/,
  );
  expect(s.latest()?.counts.reviewed).toBe(0);
  expect(svc.revisionOf(WIKI, fix).sweep).toBe(0);
  expect(svc.findings(WIKI, { kind: 'sweep' }).total).toBe(0);
});

it('E-08 a failed first read leaves both reservations, activity and the cap untouched', () => {
  const s = new Sweeps(svc, WIKI);
  const run = s.start(5);
  const fault = vi.spyOn(svc, 'document').mockImplementationOnce(() => {
    throw Error('unreadable');
  });
  const next = () => s.next({ run: run.uid, cap: 5, limit: 2 });
  expect(next).toThrow('unreadable');
  fault.mockRestore();
  expect(svc.db.prepare('SELECT * FROM sweep_runs WHERE id=?').get(run.id)).toEqual(run);
  expect(svc.db.prepare('SELECT * FROM sweep_handed').all()).toEqual([]);
  const retry = next();
  expect(retry.entities.map((e) => e.entity)).toEqual([refs.$m, refs.$q]);
  expect(retry).toMatchObject({ handedOut: 2, remaining: 3 });
});

it('E-09 life-only prose, edits and deletions bring the person back first, just once', () => {
  const s = new Sweeps(svc, WIKI);
  const entity = refs.$m!;
  const review = () => {
    const night = s.next({ cap: 1 });
    expect(night.entities[0]!.entity).toBe(entity);
    s.record({ run: night.run, entity, outcome: 'clean' });
    s.summary(night.run);
    return night.entities[0]!;
  };
  review();
  const made = svc.edit(WIKI, owner, [
    { op: 'create_document', entity: refs.$m1, ref: '$d', name: 'Another' },
    { op: 'insert_block', document: '$d', ref: '$b', content: para('First life.') },
  ]);
  expect(review().documents).toContainEqual(
    expect.objectContaining({
      life: refs.$m1,
      document: made.refs.$d,
      markdown: expect.stringContaining('First life.'),
    }),
  );
  const block = made.refs.$b!;
  const edit = svc.edit(WIKI, owner, [{ op: 'edit_block', block, content: para('Changed words.') }]);
  expect(review()).toMatchObject({ revision: edit.revision, why: expect.stringMatching(/^changed/) });
  const removed = svc.edit(WIKI, owner, [{ op: 'delete_block', block }]);
  const after = s.next({ cap: 5 });
  expect(after.entities[0]).toMatchObject({
    entity,
    revision: removed.revision,
    why: expect.stringMatching(/^changed/),
  });
  expect(after.entities.map((e) => e.entity)).toEqual([entity, refs.$q, refs.$y]);
  expect(JSON.stringify(after)).not.toContain('Changed words.');
});

it('E-20 / P-12 keeps a clean handout at its version after another writer adds a document', () => {
  const s = new Sweeps(svc, WIKI);
  const { run, entities } = s.next({ cap: 1 });
  const entity = refs.$m!;
  const x = svc.edit(WIKI, owner, [{ op: 'create_document', entity, name: 'Letters' }]).revision;
  expect(s.record({ run, entity, outcome: 'clean', note: 'Read the biography.' })).toMatchObject({
    reviewedAt: entities[0]!.revision,
    warning: 'Changed during review',
    changes: [{ revision: x, link: '/ui/review?revision=' + x }],
  });
  expect(s.latest()?.reviewed[0]).toMatchObject({ note: 'Read the biography.', unread: [x] });
  s.summary(run);
  expect(s.next({ cap: 1 }).entities[0]).toMatchObject({
    entity,
    revision: x,
    why: expect.stringMatching(/^changed/),
  });
});

it.each([true, false])(
  'E-20 / P-12 credits only fully accounted-for fixes in application order (interleaved %s)',
  (interleaved) => {
    const s = new Sweeps(svc, WIKI, writer.author);
    vi.spyOn(svc.store, 'now').mockReturnValue(1900000000000);
    const draft = svc.openRevision(WIKI, writer);
    const entity = refs.$m!;
    const made = svc.edit(WIKI, owner, [
      { op: 'create_document', entity: refs.$m1, name: 'Another', ref: '$d' },
      { op: 'create_document', entity: refs.$q, name: 'Notes', ref: '$other' },
    ]);
    const { run } = s.next({ cap: 1 });
    const x = svc.edit(WIKI, owner, [
      {
        op: 'insert_block',
        document: interleaved ? made.refs.$d : made.refs.$other,
        content: para('Other writer.'),
      },
    ]).revision;
    const fix = svc.edit(WIKI, writer, [
      { op: 'insert_block', document: refs.$bio, content: para('A correction.') },
    ]).revision;
    svc.addOperations(draft, [
      { op: 'insert_block', document: made.refs.$d, content: para('A further correction.') },
    ]);
    svc.apply(draft);
    expect(() => s.record({ run, entity, outcome: 'fixed', revisions: [x] })).toThrow(/your own/);
    const result = s.record({ run, entity, outcome: 'fixed', revisions: [draft, fix] });
    expect(result.reviewedAt).toBe(interleaved ? made.revision : draft);
    expect(result.changes?.map((c) => c.revision)).toEqual(interleaved ? [x] : undefined);
    expect(svc.revisionOf(WIKI, fix).sweep).toBe(1);
    expect(svc.revisionOf(WIKI, x).sweep).toBe(0);
    s.summary(run);
    expect(s.next({ cap: 1 }).entities[0]!.entity).toBe(interleaved ? entity : refs.$q);
  },
);

it('P-12 leaves a pre-migration handout visibly unverified', () => {
  const s = new Sweeps(svc, WIKI);
  const { run } = s.next({ cap: 1 });
  svc.db.exec('UPDATE sweep_handed SET handed_seq=NULL');
  const result = s.record({ run, entity: refs.$m!, outcome: 'clean' });
  expect(result.warning).toMatch(/Unverified/);
  expect(result.reviewedAt).toBeUndefined();
  expect(s.latest()?.reviewed[0]?.unverified).toBe(true);
  expect(s.next({ cap: 1 }).entities[0]!.why).toMatch(/^changed/);
});

interface Page {
  markdown: string;
  nextBlock?: string;
  nextChar?: number;
  nextRow?: number;
}
async function readOn(document: string, first: Page) {
  const pages = [first];
  let page = first;
  const all = toolsOf(svc);
  while (page.nextBlock) {
    const r = await call(all, 'wiki_read', {
      document,
      from: page.nextBlock,
      fromChar: page.nextChar,
      fromRow: page.nextRow,
    });
    expect(r.isError, r.text).toBe(false);
    page = r.body as Page;
    pages.push(page);
    expect(pages.length).toBeLessThan(20);
  }
  return pages
    .map((p) =>
      p.markdown
        .replace(/^<!-- b_\w+ continued from character .*? -->\n/, '')
        .replace(/\n<!-- b_\w+ continues at character .*? -->$/, ''),
    )
    .join('');
}

it('E-13 bounds a 50,000-character first block and many documents together, preserving anchors and descriptions', async () => {
  const entity = refs.$m!;
  const made = svc.edit(WIKI, owner, [
    { op: 'create_document', entity, ref: '$desc', name: 'Description', description: true },
    { op: 'insert_block', document: '$desc', content: para('A musician.') },
    { op: 'create_document', entity, ref: '$big', name: 'A ledger' },
    { op: 'insert_block', document: '$big', ref: '$first', content: para('x[🌙]'.repeat(10000)) },
    ...Array.from({ length: 20 }, (_, i) => [
      { op: 'create_document', entity: i % 2 ? refs.$q : refs.$m1, ref: '$d' + i, name: 'Notes ' + i },
      { op: 'insert_block', document: '$d' + i, content: para('a'.repeat(500)) },
    ]).flat(),
    ...Array.from({ length: 83 }, (_, i) => ({
      op: 'set_fact',
      subject: refs.$m1,
      property: 'title',
      value: { text: 'Title ' + i },
    })),
  ]);
  const { entities } = new Sweeps(svc, WIKI).next({ cap: 2 });
  expect(entities[0]).toMatchObject({ description: 'A musician.', moreFacts: 6 });
  expect(entities[0]!.facts).toHaveLength(80);
  expect(entities[1]!.description).toBeNull();
  const docs = entities.flatMap((e) => e.documents);
  expect(docs).toHaveLength(22);
  expect(docs.reduce((sum, d) => sum + d.markdown.length, 0)).toBeLessThanOrEqual(6000);
  const first = docs[0]!;
  expect(first).toMatchObject({ nextBlock: made.refs.$first, nextChar: expect.any(Number) });
  // WRITE-1 (ADR 0164): wiki_read marks each anchor with the moment of the read.
  const whole = blocksToMarkdown(svc.document(first.document).blocks, {
    ...svc.markdownContext(),
    readMark: svc.readMark(),
  });
  expect(await readOn(first.document, first)).toBe(whole);
  for (const d of docs.slice(1)) {
    expect(d.markdown).toBe('');
    expect(d.nextBlock).toBe(svc.document(d.document).blocks[0]!.uid);
  }
});

it('E-13 pages tables by row and continues even an oversized single row without losing the next one', async () => {
  const row = (text: string) => [[{ type: 'text', text }]];
  const long = 'z'.repeat(25000);
  const made = svc.edit(WIKI, owner, [
    { op: 'create_document', entity: refs.$m, ref: '$d', name: 'A table' },
    {
      op: 'insert_block',
      document: '$d',
      ref: '$t',
      content: { type: 'table', headerRow: true, rows: [row('Name'), row('First'), row(long), row('Last')] },
    },
  ]);
  const first = new Sweeps(svc, WIKI).next({ cap: 1 }).entities[0]!.documents[0]!;
  expect(first).toMatchObject({ nextBlock: made.refs.$t, nextRow: 1 });
  const text = await readOn(first.document, first);
  expect(text).toContain(long);
  expect(text.match(/First|Last/g)).toEqual(['First', 'Last']);
});

it('E-14 seeks active holds past 100 completed runs and 10,000 reviews, before and after ANALYZE', () => {
  svc.edit(
    WIKI,
    owner,
    Array.from({ length: 100 }, (_, i) => ({ op: 'create_entity', type: 'place', name: 'Place ' + i })),
  );
  const db = svc.db;
  db.exec(`WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<100)
    INSERT INTO sweep_runs(uid,wiki_id,cap,handed,started_at,finished_at)
      SELECT 'past'||i,1,100,100,i,i+1 FROM n;
    INSERT INTO sweep_handed(run_id,entity_id)
      SELECT r.id,e.id FROM sweep_runs r CROSS JOIN (SELECT id FROM entities WHERE person_id IS NULL LIMIT 100) e;
    INSERT INTO sweep_reviews(wiki_id,run_id,entity_id,outcome,reviewed_at)
      SELECT 1,run_id,entity_id,'clean',run_id FROM sweep_handed;`);
  const s = new Sweeps(svc, WIKI);
  const spy = vi.spyOn(db, 'prepare');
  const held = [...s.next({ cap: 5 }).entities, ...s.next({ cap: 5 }).entities];
  // FB-146 (#272): the queue opens with the pages holding an open loose end.
  const sql = spy.mock.calls.find(([q]) => q.includes('cand AS MATERIALIZED'))![0];
  spy.mockRestore();
  const run = s.start(5);
  const plan = () =>
    db
      .prepare<number[], { detail: string }>('EXPLAIN QUERY PLAN ' + sql)
      .all(run.wiki_id, run.wiki_id, run.id, run.id, run.started_at - 21600000, 5)
      .map((x) => x.detail)
      .join('\n');
  expect(plan()).toContain('active_run');
  db.exec('ANALYZE');
  expect(plan()).toContain('active_run');
  const picked = s.next({ run: run.uid, cap: 5 }).entities;
  expect(new Set([...held, ...picked].map((e) => e.entity)).size).toBe(15);
  expect(db.prepare("SELECT name FROM sqlite_master WHERE name='sweep_runs_wiki'").get()).toBeDefined();
});

describe('wiki_sweep handed', () => {
  type Handed = { entity: string };
  const listed = (b: any): Handed[] => b.entities as Handed[];
  const uids = (b: any): string[] => listed(b).map((e) => e.entity);

  it('FB-134 a lost sweep handout can be listed again', async () => {
    cap = 20;
    svc.edit(
      WIKI,
      { author: 'mcp:claude-desktop/writer' },
      Array.from({ length: 10 }, (_, i) => ({
        op: 'create_entity' as const,
        ref: `$p${i}`,
        type: 'place',
        name: `Waystation ${i + 1}`,
      })),
    );
    const first = await sweep({ action: 'next', limit: 5 });
    const run = first.body.run as string;
    const second = await sweep({ action: 'next', run, limit: 5 });
    expect(second.body.handedOut).toBe(10);
    for (const e of listed(first.body).slice(0, 3))
      expect((await sweep({ action: 'record', run, entity: e.entity, outcome: 'clean' })).isError).toBe(
        false,
      );

    const handed = await sweep({ action: 'handed', run });
    expect(handed.isError).toBe(false);
    const outstanding = [...listed(first.body).slice(3), ...listed(second.body)];
    expect(handed.body.outstanding).toBe(7);
    expect(uids(handed.body).sort()).toEqual(outstanding.map((e) => e.entity).sort());
    // The same shape next gave: each entity exactly as it was handed out.
    for (const e of outstanding) expect(listed(handed.body).find((h) => h.entity === e.entity)).toEqual(e);
    // Listing hands out nothing new.
    expect(handed.body.handedOut).toBe(10);
    expect(handed.body.remaining).toBe(10);
    expect((svc.db.prepare('SELECT handed FROM sweep_runs WHERE uid = ?').get(run) as any).handed).toBe(10);
    expect(
      (
        svc.db
          .prepare(
            'SELECT COUNT(*) AS n FROM sweep_handed h JOIN sweep_runs r ON r.id = h.run_id WHERE r.uid = ?',
          )
          .get(run) as any
      ).n,
    ).toBe(10);
    // A limit lists the first ones and counts the rest.
    const some = await sweep({ action: 'handed', run, limit: 2 });
    expect(some.body.entities).toHaveLength(2);
    expect(some.body.more).toBe(5);

    // Another run's handouts never appear, and a run with nothing outstanding lists nothing.
    const other = await sweep({ action: 'next', limit: 3 });
    const otherRun = other.body.run as string;
    expect(other.body.entities).toHaveLength(3);
    const mine = new Set(uids(handed.body));
    for (const e of uids(other.body)) expect(mine.has(e)).toBe(false);
    expect((await sweep({ action: 'handed', run })).body.outstanding).toBe(7);
    const theirs = await sweep({ action: 'handed', run: otherRun });
    expect(uids(theirs.body).sort()).toEqual(uids(other.body).sort());
    for (const e of uids(other.body))
      await sweep({ action: 'record', run: otherRun, entity: e, outcome: 'clean' });
    const none = await sweep({ action: 'handed', run: otherRun });
    expect(none.isError).toBe(false);
    expect(none.body.entities).toEqual([]);
    expect(none.body.outstanding).toBe(0);
    expect(none.body.more).toBeUndefined();
  });

  // TOOL-9 (brief #342): without a run, handed now lists this connection's open runs (it used to refuse).
  it('without the run lists this connection’s open runs, and refuses a finished one', async () => {
    expect((await sweep({ action: 'handed' })).body).toMatchObject({ runs: [], total: 0 });
    const run = (await sweep({ action: 'next', limit: 1 })).body.run as string;
    await sweep({ action: 'summary', run });
    expect((await sweep({ action: 'handed', run })).body.error.message).toMatch(/is finished/);
  });
});
