/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return -- tool JSON */
/**
 * W4c.6 (ADR 0127): unresolved points are not questions. A point records what is not established about an entity; it
 * is recorded, edited, narrowed and settled in revisions, each revertible. A question asks the owner to decide: it may be
 * about a point, and the owner's answer can settle it. An explicitly unresolved fact cites a point. Agents see points and
 * questions apart (wiki_entity), and the guide says the difference. On the imported fixture world, primary.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { McpToolProvider } from '../../src/mcp/server.js';
import type { ToolDeps } from '../../src/mcp/tools/shape.js';
import { wikiTools } from '../../src/mcp/tools/wiki.js';
import { WIKI_GUIDE, wikiWriteTools } from '../../src/mcp/tools/wiki-write.js';
import { questionsTab } from '../../src/wiki/reader.js';
import type { WikiService } from '../../src/wiki/service.js';
import { frozenWiki, PROJECT } from './frozen/worlds.js';

const deps = {
  selector: { select: () => ({ ok: true, project: { id: PROJECT, name: 'arkona', isDefault: true } }) },
  projects: { anyClient: () => undefined, agentDefault: () => ({ id: PROJECT, name: 'arkona' }) },
} as unknown as ToolDeps;
const CTX = { principal: { principalId: 'grant_1', profile: 'writer', label: 'Claude desktop' } } as never;
const W = 'arkona';

let dir: string;
let svc: WikiService;
let tools: Map<string, McpToolProvider>;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'w4c6-'));
  svc = frozenWiki('fixture', { path: join(dir, 'wiki.db') });
  const primary = { mode: 'primary' as const };
  tools = new Map(
    [...wikiTools(deps, () => svc, primary), ...wikiWriteTools(deps, () => svc, primary)].map((t) => [
      t.name,
      t,
    ]),
  );
});

afterAll(() => {
  svc.close();
  rmSync(dir, { recursive: true, force: true });
});

async function call(name: string, args: Record<string, unknown>): Promise<{ body: any; isError: boolean }> {
  const t = tools.get(name)!;
  const r = await t.handler(t.inputSchema.parse(args), CTX);
  const text = (r.content[0] as { text: string }).text;
  return { body: JSON.parse(text.split('\n')[0]!), isError: r.isError === true };
}

const owner = { author: 'owner' };
const point = (uid: string) => svc.store.point(uid);
const itemsOf = (uid: string) => svc.points(W).points.find((p) => p.point === uid)!.items;

describe('points, in revisions', () => {
  it('records, rewords, narrows and settles a point; each revision reverts', async () => {
    const m = svc.entity(W, 'Mehrana al-Khalid');
    const [f1, f2] = svc.db
      .prepare<[number, number], { uid: string }>(
        'SELECT f.uid FROM facts f JOIN entities e ON e.id = f.subject_id WHERE (e.id = ? OR e.person_id = ?) AND f.deleted = 0 ORDER BY f.id LIMIT 2',
      )
      .all(svc.store.entity(m.uid).id, svc.store.entity(m.uid).id)
      .map((x) => x.uid);
    const rec = svc.edit(W, owner, [
      { op: 'record_point', ref: '$u', entity: m.uid, text: 'Where she was schooled.', items: [f1] },
    ]);
    const u = rec.refs.$u!;
    expect(u).toMatch(/^u_/);
    expect(point(u)).toMatchObject({ state: 'open', text: 'Where she was schooled.' });
    expect(itemsOf(u)).toEqual([f1]);
    // A point is not a question.
    expect(svc.questions(W).questions.map((q) => q.text)).not.toContain('Where she was schooled.');

    const reword = svc.edit(W, owner, [
      { op: 'edit_point', point: u, text: 'Where and by whom she was schooled.' },
    ]);
    const narrow = svc.edit(W, owner, [{ op: 'narrow_point', point: u, items: [f2] }]);
    expect(point(u).text).toBe('Where and by whom she was schooled.');
    expect(itemsOf(u)).toEqual([f2]);
    expect(svc.points(W).points.find((p) => p.point === u)).toMatchObject({
      recordedIn: rec.revision,
      narrowedIn: narrow.revision,
    });
    svc.revert(W, narrow.revision, owner);
    expect(itemsOf(u)).toEqual([f1]);
    svc.revert(W, reword.revision, owner);
    expect(point(u).text).toBe('Where she was schooled.');

    const settle = svc.edit(W, owner, [
      { op: 'settle_point', point: u, settlement: 'At the court school of Ashar.' },
    ]);
    expect(point(u)).toMatchObject({ state: 'settled', settlement: 'At the court school of Ashar.' });
    expect(svc.points(W).points.find((p) => p.point === u)).toMatchObject({ settledIn: settle.revision });
    const correction = svc.edit(W, owner, [
      { op: 'edit_point', point: u, text: 'Where she studied Draconic.' },
    ]);
    expect(svc.points(W).points.find((p) => p.point === u)).toMatchObject({
      text: 'Where she studied Draconic.',
      state: 'settled',
      recordedIn: rec.revision,
      settledIn: settle.revision,
    });
    expect(point(u).narrowed_rev).toBeNull();
    const history = { point: u, recordedIn: rec.revision, settledIn: settle.revision, state: 'settled' };
    expect(questionsTab(svc, W, m.uid).points).toContainEqual(expect.objectContaining(history));
    // WRITE-1 (ADR 0164): the read tools show a point with the moment of the read.
    expect((await call('wiki_entity', { entity: m.uid })).body.unresolvedPoints).toContainEqual(
      expect.objectContaining({ ...history, point: `${u}@${svc.readMark()}` }),
    );
    expect(svc.pointEdits(svc.revisionOf(W, correction.revision).id).join(' ')).toContain('Draconic');
    svc.revert(W, correction.revision, owner);
    expect(point(u)).toMatchObject({
      text: 'Where she was schooled.',
      state: 'settled',
      settlement: 'At the court school of Ashar.',
    });
    expect(() => svc.edit(W, owner, [{ op: 'narrow_point', point: u, items: [f1] }])).toThrow(
      /already settled/,
    );
    svc.revert(W, settle.revision, owner);
    expect(point(u)).toMatchObject({ state: 'open', settlement: null, settled_rev: null });

    // Reverting the revision that recorded it withdraws it; reverting that revert records it again.
    const undo = svc.revert(W, rec.revision, owner).revision;
    expect(point(u).state).toBe('withdrawn');
    expect(svc.points(W, { state: 'all' }).points.find((p) => p.point === u)).toMatchObject({
      recordedIn: rec.revision,
      withdrawnIn: undo,
    });
    expect(questionsTab(svc, W, m.uid).points).toContainEqual(
      expect.objectContaining({ point: u, withdrawnIn: undo }),
    );
    expect((await call('wiki_entity', { entity: m.uid })).body.unresolvedPoints).toContainEqual(
      expect.objectContaining({ point: `${u}@${svc.readMark()}`, withdrawnIn: undo }),
    );
    expect(() => svc.edit(W, owner, [{ op: 'edit_point', point: u, text: 'Again.' }])).toThrow(/withdrawn/);
    expect(svc.points(W).points.map((p) => p.point)).not.toContain(u);
    svc.revert(W, undo, owner);
    expect(point(u).state).toBe('open');
  });

  it('E-01 an unresolved fact cites a point; a question about no point gets one, as the migration gave them', () => {
    const life = svc.entity(W, 'Mehrana al-Khalid').incarnations[0]!.uid;
    expect(() =>
      svc.edit(W, owner, [
        { op: 'set_fact', subject: life, property: 'culture', value: { text: 'x' }, status: 'unresolved' },
      ]),
    ).toThrow(/cites its unresolved point/);
    // Written as before W4c.6: the fact cites a question. A point with its words is recorded, and the question is about it.
    const r = svc.edit(W, { author: 'mcp:Claude desktop/writer' }, [
      { op: 'open_question', ref: '$q', text: 'Which court did she favour?' },
      {
        op: 'set_fact',
        ref: '$f',
        subject: life,
        property: 'culture',
        value: { text: 'not established' },
        status: 'unresolved',
        question: '$q',
      },
    ]);
    const fact = svc.store.fact(r.refs.$f!);
    const p = svc.store.point(fact.point_id!);
    expect(p).toMatchObject({ text: 'Which court did she favour?', state: 'open' });
    expect(svc.questions(W).questions.find((q) => q.question === r.refs.$q)?.point?.uid).toBe(p.uid);
    // Reverting it takes back the point it recorded, and the question's tie to it.
    const undo = svc.revert(W, r.revision, owner);
    expect(undo.revert?.questions).toEqual([]);
    expect(undo.revert?.withdrawn).toEqual([r.refs.$q]);
    expect(svc.store.point(p.uid).state).toBe('withdrawn');
    expect(svc.store.question(r.refs.$q!).point_id).toBeNull();
    expect(svc.revert(W, undo.revision, owner).revert?.questions).toEqual([]);
    expect(svc.store.point(p.uid).state).toBe('open');
    expect(svc.questions(W).questions.find((q) => q.question === r.refs.$q)?.point?.uid).toBe(p.uid);
  });

  it('a question about a point: the owner’s answer settles it, and reverting the answer opens it again', () => {
    const m = svc.entity(W, 'Tarek Voss');
    const u = svc.edit(W, owner, [
      { op: 'record_point', ref: '$u', entity: m.uid, text: 'His mother’s name.' },
    ]).refs.$u!;
    const q = svc.edit(W, { author: 'mcp:Claude desktop/writer' }, [
      { op: 'open_question', ref: '$q', text: 'What was Tarek’s mother called?', point: u },
    ]).refs.$q!;
    // Its entity is what the question is about.
    expect(svc.questions(W).questions.find((x) => x.question === q)?.items).toContain(m.uid);
    const tab = questionsTab(svc, W, m.uid);
    expect(tab.points.map((p) => p.point)).toContain(u);
    expect(tab.questions.find((x) => x.question === q)).toMatchObject({ point: u });
    const a = svc.answerQuestion(W, q, { answer: 'Sabra.', settles: true });
    expect(point(u)).toMatchObject({ state: 'settled', settlement: 'Sabra.' });
    expect(svc.store.question(q).state).toBe('answered');
    svc.revert(W, a.revision, owner);
    expect(point(u).state).toBe('open');
    expect(svc.store.question(q).state).toBe('open');
    // An answer that does not say it settles the point leaves it open.
    svc.answerQuestion(W, q, { answer: 'Perhaps Sabra.' });
    expect(point(u).state).toBe('open');
  });
});

describe('agents', () => {
  it('wiki_set_facts records a point with pointText and cites it; wiki_entity gives points and questions apart', async () => {
    const life = svc.entity(W, 'Mehrana al-Khalid').incarnations[0]!.uid;
    const r = await call('wiki_set_facts', {
      entity: life,
      facts: [
        {
          property: 'fate',
          value: 'not established',
          status: 'unresolved',
          pointText: 'Her mother’s people.',
        },
      ],
    });
    expect(r.isError, JSON.stringify(r.body)).toBe(false);
    await call('wiki_ask', {
      question: 'Were her mother’s people from Ashar?',
      point: svc.points(W, { state: 'open' }).points.find((p) => p.text === 'Her mother’s people.')!.point,
    });
    const e = (await call('wiki_entity', { entity: 'Mehrana al-Khalid' })).body;
    const p = e.unresolvedPoints.find((x: any) => x.text === 'Her mother’s people.');
    // W4g (FB-045): an open point says so.
    expect(p).toMatchObject({ point: expect.stringMatching(/^u_/), on: expect.any(String), state: 'open' });
    expect(e.openQuestions.find((q: any) => q.text === 'Were her mother’s people from Ashar?')).toMatchObject(
      {
        point: p.point,
      },
    );
    expect(e.openQuestions.map((q: any) => q.text)).not.toContain('Her mother’s people.');
    // The fact's line names its point.
    const race = e.lives
      .flatMap((l: any) => l.facts)
      .find((x: any) => x.property === 'fate' && x.canon === 'unresolved');
    expect(race).toMatchObject({ point: p.point, truth: 'unresolved' });
  });

  it('the guide: a point is not a question; never invent past one; check the order of dates with calendar_date', () => {
    expect(WIKI_GUIDE.overview).toContain(
      'A point records what isn’t established; a question asks the owner to decide. Never invent past a point; ask when the work needs it settled.',
    );
    for (const t of ['nightly', 'enrichment']) {
      expect(WIKI_GUIDE[t]).toMatch(/unresolved point/);
      expect(WIKI_GUIDE[t]).toContain('calendar_date');
    }
    expect(WIKI_GUIDE.enrichment).toContain('Kumikas opens the year');
    expect(WIKI_GUIDE.operations).toMatch(/record_point .*settle_point/);
  });
});
