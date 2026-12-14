/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-explicit-any -- tool JSON */
/**
 * W4b.2 (ADR 0121): the nightly sweeps. wiki_sweep hands out the next entities (changed since their last review first,
 * then never reviewed, then the least recently reviewed) up to the nightly cap, each with its documents and facts;
 * records each review at the revision the entity stood at; turns what was left into a finding of kind `sweep`, never
 * again once the owner dismissed it; and sums the night up as the run report. Fixtures only.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import type { McpToolProvider } from '../../src/mcp/server.js';
import type { ToolDeps } from '../../src/mcp/tools/shape.js';
import { wikiWriteTools } from '../../src/mcp/tools/wiki-write.js';
import type { BlockContent } from '../../src/wiki/content.js';
import type { WikiService } from '../../src/wiki/service.js';
import { freshWiki, WIKI } from './helpers.js';

const deps = {
  selector: { select: () => ({ ok: true, project: { id: 'p1', name: WIKI, isDefault: true } }) },
  projects: { anyClient: () => undefined, agentDefault: () => ({ id: 'p1', name: WIKI }) },
} as unknown as ToolDeps;
const CTX = { principal: { principalId: 'grant_1', profile: 'writer', label: 'Claude desktop' } } as never;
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
    wikiWriteTools(
      deps,
      () => svc,
      () => null,
      { mode: 'primary', sweepCap: () => cap },
    ).map((t) => [t.name, t]),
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

  it('in shadow, works on the trial wiki (the live one refuses)', async () => {
    const shadow = new Map(
      wikiWriteTools(
        deps,
        () => svc,
        () => null,
      ).map((t) => [t.name, t]),
    );
    const t = shadow.get('wiki_sweep')!;
    const r = await t.handler(t.inputSchema.parse({ action: 'next' }), CTX);
    expect(r.isError).toBe(true);
    expect((r.content[0] as { text: string }).text).toMatch(/WIKI_NO_TRIAL/);
  });
});
