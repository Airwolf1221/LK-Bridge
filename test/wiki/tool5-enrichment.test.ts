/**
 * TOOL-5 (brief #338): enrichment comes to an end. Edits made with the everyday tools and cited in a record are
 * enrichment, and raise no checks; an event made for a page can be cited for it; a skipped or partly done page waits
 * until something about it changes, or an agent asks for it.
 */
import { describe, expect, it, vi } from 'vitest';
import { dueIndex } from '../../src/wiki/enrichment-due.js';
import { ENRICHMENT_CITATIONS_MARKED } from '../../src/wiki/enrichment-citations.js';
import { Enrichment } from '../../src/wiki/enrichment.js';
import { runUpgrades } from '../../src/wiki/upgrades.js';
import type { WikiService } from '../../src/wiki/service.js';
import { freshWiki, WIKI } from './helpers.js';
import { AGENT, OWNER, call, toolsOf } from './w5a-tools.js';

const agent = (principalId = 'grant_1') => ({ ...AGENT, principalId });
const text = (t: string) => ({ type: 'text', text: t });
const mentioning = (words: string, entity: string, name: string) => ({
  type: 'paragraph',
  content: [text(words + ' '), { type: 'mention', entity, words: name }],
});

/** n places in a ring, each with one block that mentions the next. */
function ring(svc: WikiService, n: number) {
  const ops: unknown[] = [];
  for (let i = 0; i < n; i++)
    ops.push({ op: 'create_entity', type: 'place', name: `Place ${i}`, ref: `$p${i}` });
  for (let i = 0; i < n; i++) {
    const next = (i + 1) % n;
    ops.push({ op: 'create_document', entity: `$p${i}`, name: 'Notes', ref: `$d${i}` });
    ops.push({
      op: 'insert_block',
      document: `$d${i}`,
      ref: `$b${i}`,
      content: mentioning('It looks towards', `$p${next}`, `Place ${next}`),
    });
  }
  const { refs } = svc.edit(WIKI, OWNER, ops);
  return {
    pages: Array.from({ length: n }, (_, i) => refs[`$p${i}`]!),
    blocks: Array.from({ length: n }, (_, i) => refs[`$b${i}`]!),
  };
}
const openChecks = (svc: WikiService) =>
  svc.db.prepare<[], { n: number }>('SELECT coalesce(sum(check_count),0) n FROM enrichment_due').get()!.n;

describe('TOOL-5 cited edits raise no checks', () => {
  it('200 connected pages enriched by direct edits and recorded raise no checks; an ordinary edit between still raises its own', async () => {
    const svc = freshWiki();
    const n = 200;
    const { pages, blocks } = ring(svc, n);
    const q = new Enrichment(svc, WIKI, AGENT.author, 'grant_1');
    await dueIndex(svc).drain();
    let owner: string | undefined;
    let round = 0;
    for (;;) {
      const batch = q.next({ type: 'place', limit: 20 }).entities;
      if (!batch.length) break;
      for (const h of batch) {
        const i = pages.indexOf(h.entity);
        const next = (i + 1) % n;
        const { revision } = svc.edit(WIKI, agent(), [
          {
            op: 'edit_block',
            block: blocks[i],
            content: mentioning(`Round ${round}: it faces`, pages[next]!, `Place ${next}`),
          },
        ]);
        await q.record({ handout: h.handout, outcome: 'enriched', revisions: [revision] });
      }
      if (round++ === 0)
        owner = svc.edit(WIKI, OWNER, [
          {
            op: 'edit_block',
            block: blocks[150],
            content: mentioning('The owner says it faces', pages[151]!, 'Place 151'),
          },
        ]).revision;
      expect(round).toBeLessThan(40);
    }
    await dueIndex(svc).drain();
    // The owner's edit to Place 150 checks both pages beside it; nothing else is left.
    expect(q.status('place')).toMatchObject({ due: 0, checks: 2 });
    expect(q.detail(pages[151]!).checks).toMatchObject([{ entity: pages[150], revisions: [owner] }]);
    expect(q.detail(pages[149]!).checks).toMatchObject([{ entity: pages[150], revisions: [owner] }]);
  }, 120_000);

  it('the write tools take a workstream, so an edit in an enrichment run raises none either', async () => {
    const svc = freshWiki();
    const { pages } = ring(svc, 3);
    const run = svc.workstream(WIKI, 'Enrichment: places', AGENT.author);
    await dueIndex(svc).drain();
    const tools = toolsOf(svc);
    const r = await call(tools, 'wiki_rename', {
      project: WIKI,
      entity: pages[1],
      name: 'Place One',
      correction: true,
      workstream: run,
    });
    expect(r.isError, r.text).toBe(false);
    expect(svc.revisionOf(WIKI, (r.body as { revision: string }).revision).workstream_id).not.toBeNull();
    await dueIndex(svc).drain();
    expect(openChecks(svc)).toBe(0);
    const draft = svc.openRevision(WIKI, { ...AGENT });
    const refused = await call(tools, 'wiki_create', {
      project: WIKI,
      type: 'place',
      name: 'Quay',
      revision: draft,
      workstream: run,
    });
    expect(refused.isError).toBe(true);
    expect(refused.text).toMatch(/keeps the workstream it was opened with/);
  });
});

describe('TOOL-5 the pass marks past citations once', () => {
  it('marks what past records cite, logs its counts, and keeps an uncited ordinary edit’s check', async () => {
    const svc = freshWiki();
    const { pages, blocks } = ring(svc, 3);
    const [a, b, c] = pages as [string, string, string];
    const q = new Enrichment(svc, WIKI, AGENT.author, 'grant_1');
    await dueIndex(svc).drain();
    const h = q.next({ type: 'place', limit: 3 }).entities.find((p) => p.entity === a)!;
    const cited = svc.edit(WIKI, agent(), [
      { op: 'edit_block', block: blocks[0], content: mentioning('Cited: it faces', b, 'Place 1') },
    ]);
    await q.record({ handout: h.handout, outcome: 'enriched', revisions: [cited.revision] });
    // As before TOOL-5: record left its citations unmarked.
    svc.db.prepare('DELETE FROM enrichment_fixes WHERE id=?').run(svc.revisionOf(WIKI, cited.revision).id);
    const uncited = svc.edit(WIKI, agent(), [
      { op: 'edit_block', block: blocks[2], content: mentioning('Uncited: it faces', a, 'Place 0') },
    ]);
    await dueIndex(svc).rebuild();
    // Each edit checks both pages beside it.
    const checksBy = () =>
      Object.fromEntries(pages.map((p) => [p, q.detail(p).checks.map((x) => x.revisions.join(','))]));
    expect(checksBy()).toEqual({
      [a]: [uncited.revision],
      [b]: [cited.revision, uncited.revision],
      [c]: [cited.revision],
    });
    expect(openChecks(svc)).toBe(4);

    svc.db.prepare('DELETE FROM wiki_upgrades WHERE name=?').run(ENRICHMENT_CITATIONS_MARKED.name);
    const [report] = runUpgrades(svc, [ENRICHMENT_CITATIONS_MARKED]);
    expect(report!.counts).toEqual({
      records: 1,
      cited: 1,
      alreadyMarked: 0,
      marked: 1,
      refused: 0,
      openChecksBefore: 4,
    });
    const log = { info: vi.fn(), warn: vi.fn() };
    await dueIndex(svc).rebuild(log);
    expect(log.info).toHaveBeenCalledWith(
      expect.objectContaining({ openChecks: 2 }),
      'wiki: enrichment due state rebuilt',
    );
    expect(checksBy()).toEqual({ [a]: [uncited.revision], [b]: [uncited.revision], [c]: [] });
    expect(runUpgrades(svc, [ENRICHMENT_CITATIONS_MARKED])).toEqual([]);
  });
});

describe('TOOL-5 an event made for a page can be cited for it', () => {
  it('cites the event that names the page, makes no page due, and refuses an unrelated revision by name', async () => {
    const svc = freshWiki();
    const { refs } = svc.edit(WIKI, OWNER, [
      { op: 'create_entity', type: 'place', name: 'The Ward', ref: '$ward' },
      { op: 'create_entity', type: 'place', name: 'Elsewhere', ref: '$other' },
    ]);
    const ward = refs.$ward!;
    const q = new Enrichment(svc, WIKI, AGENT.author, 'grant_1');
    await dueIndex(svc).drain();
    const h = q.next({ type: 'place', limit: 2 }).entities.find((p) => p.entity === ward)!;
    const founding = svc.edit(WIKI, agent(), [
      { op: 'create_entity', type: 'event', name: 'Founding of the Ward', ref: '$e' },
      { op: 'link', from: '$e', property: 'participant', to: ward },
    ]);
    const unrelated = svc.edit(WIKI, agent(), [
      { op: 'create_document', entity: refs.$other, name: 'Aside' },
    ]);
    let refusal = '';
    try {
      await q.record({
        handout: h.handout,
        outcome: 'enriched',
        revisions: [founding.revision, unrelated.revision],
      });
    } catch (e) {
      refusal = (e as Error).message;
    }
    expect(refusal).toContain(`Revision ${unrelated.revision} did not touch this page`);
    expect(refusal).not.toContain(founding.revision);
    expect(refusal).toMatch(/Leave it out and send the rest \(1 can be cited\)/);
    await q.record({ handout: h.handout, outcome: 'enriched', revisions: [founding.revision] });
    await dueIndex(svc).drain();
    expect(q.detail(ward)).toMatchObject({ state: 'enriched', reasons: [], checks: [] });
    expect(openChecks(svc)).toBe(0);
  });
});

describe('TOOL-5 a skipped page waits', () => {
  async function skipped() {
    const svc = freshWiki();
    const { refs } = svc.edit(WIKI, OWNER, [
      { op: 'create_entity', type: 'place', name: 'Arch', ref: '$a' },
      { op: 'create_document', entity: '$a', name: 'Notes', ref: '$d' },
      {
        op: 'insert_block',
        document: '$d',
        ref: '$b',
        content: { type: 'paragraph', content: [text('Stone.')] },
      },
    ]);
    const q = new Enrichment(svc, WIKI, AGENT.author, 'grant_1');
    await dueIndex(svc).drain();
    const skip = async (revisions: string[] = []) => {
      const [h] = q.next({ type: 'place' }).entities;
      expect(h?.entity).toBe(refs.$a);
      await q.record({ handout: h!.handout, outcome: 'skipped', note: 'Awaiting a ruling.', revisions });
      await dueIndex(svc).drain();
    };
    const waits = () => {
      const r = q.next({ type: 'place' });
      expect(r.entities).toEqual([]);
      expect(r).toMatchObject({ waiting: 1 });
      expect((r as { nothing?: string }).nothing).toMatch(/^1 page waiting .*retry: true/);
    };
    return { svc, q, a: refs.$a!, block: refs.$b!, skip, waits };
  }

  it('is not handed out again until something about it changes, or retry', async () => {
    const { svc, q, a, block, skip, waits } = await skipped();
    await skip();
    waits();
    expect(q.detail(a).state).toBe('waiting');

    // The agent's own cited edit doesn't wake it.
    const [h] = q.next({ type: 'place', retry: true }).entities;
    expect(h?.entity).toBe(a);
    const own = svc.edit(WIKI, agent(), [
      { op: 'edit_block', block, content: { type: 'paragraph', content: [text('Grey stone.')] } },
    ]);
    await q.record({
      handout: h!.handout,
      outcome: 'skipped',
      note: 'Still waiting.',
      revisions: [own.revision],
    });
    await dueIndex(svc).drain();
    waits();

    // An edit by someone else.
    svc.edit(WIKI, OWNER, [{ op: 'create_document', entity: a, name: 'History' }]);
    await dueIndex(svc).drain();
    await skip();
    waits();

    // A checklist change.
    svc.edit(WIKI, OWNER, [{ op: 'change_type', type: 'place', checklist: 'Check the coast.' }]);
    await dueIndex(svc).drain();
    await skip();
    waits();

    // The owner's flag; a flag already there when it was skipped doesn't wake it again.
    q.flag({ entity: a }, true);
    await dueIndex(svc).drain();
    await skip();
    waits();

    // An answer to a question about it.
    const asked = svc.edit(WIKI, OWNER, [
      { op: 'open_question', ref: '$q', text: 'Who built it?', items: [a] },
    ]);
    await dueIndex(svc).drain();
    if (q.next({ type: 'place' }).entities.length) {
      // Asking touched the page: release and skip again, so only the answer is left to wake it.
      const [held] = q.recover().handouts;
      await q.record({ handout: held!.handout, outcome: 'skipped', note: 'Asked.' });
      await dueIndex(svc).drain();
    }
    waits();
    svc.edit(WIKI, OWNER, [{ op: 'answer_question', question: asked.refs.$q, answer: 'The guild.' }]);
    await dueIndex(svc).drain();
    await skip();
    waits();

    // And retry, oldest attempt first.
    expect(q.next({ type: 'place', retry: true }).entities.map((p) => p.entity)).toEqual([a]);
  });

  it('says why next has nothing: finished, waiting, or held by other connections and until when', async () => {
    const { svc, q, skip } = await skipped();
    await skip();
    const other = new Enrichment(svc, WIKI, AGENT.author, 'grant_2');
    const [held] = other.next({ type: 'place', retry: true }).entities;
    expect(held).toBeDefined();
    const r = q.next({ type: 'place', retry: true });
    expect(r.entities).toEqual([]);
    expect((r as { nothing?: string }).nothing).toMatch(
      /^1 page held by other connections, the first until \d{4}-/,
    );
    await other.record({ handout: held!.handout, outcome: 'enriched' });
    await dueIndex(svc).drain();
    expect(q.next({ type: 'place' })).toMatchObject({
      entities: [],
      nothing: 'Finished: no page is due here.',
    });
  });
});

describe('TOOL-5 status, Overview and rows agree', () => {
  it('counts waiting pages apart, and as due, the same everywhere', async () => {
    const svc = freshWiki();
    const { refs } = svc.edit(WIKI, OWNER, [
      { op: 'create_entity', type: 'place', name: 'Arch', ref: '$a' },
      { op: 'create_entity', type: 'place', name: 'Bay', ref: '$b' },
      { op: 'create_entity', type: 'place', name: 'Cape', ref: '$c' },
    ]);
    const q = new Enrichment(svc, WIKI, AGENT.author, 'grant_1');
    await dueIndex(svc).drain();
    const batch = q.next({ type: 'place', limit: 2 }).entities;
    await q.record({ handout: batch[0]!.handout, outcome: 'skipped', note: 'No sources.' });
    await q.record({ handout: batch[1]!.handout, outcome: 'enriched' });
    await dueIndex(svc).drain();
    const status = q.status('place');
    expect(status).toMatchObject({ total: 3, due: 2, states: { never: 1, due: 0, waiting: 1, enriched: 1 } });
    expect(q.overview().find((t) => t.type === 'place')).toMatchObject({
      due: 2,
      never: 1,
      waiting: 1,
      enriched: 1,
    });
    const rows = q.list('place', [refs.$a!, refs.$b!, refs.$c!]).pages;
    expect(rows.map((p) => p.state).sort()).toEqual(['enriched', 'never', 'waiting']);
    expect(q.detail(batch[0]!.entity)).toMatchObject({ state: 'waiting', reasons: [{ kind: 'never' }] });
  });
});

describe('TOOL-5 three agents finish 200 pages, some skipped', () => {
  it('ends', async () => {
    const svc = freshWiki();
    const ops = Array.from({ length: 200 }, (_, i) => ({
      op: 'create_entity',
      type: 'place',
      name: `Isle ${i}`,
    }));
    svc.edit(WIKI, OWNER, ops);
    await dueIndex(svc).drain();
    const agents = ['grant_1', 'grant_2', 'grant_3'].map((p) => new Enrichment(svc, WIKI, AGENT.author, p));
    let handed = 0;
    let rounds = 0;
    for (let empty = 0; empty < agents.length; rounds++) {
      expect(rounds).toBeLessThan(50);
      empty = 0;
      for (const q of agents) {
        const r = q.next({ type: 'place', limit: 20 });
        if (!r.entities.length) empty++;
        for (const h of r.entities) {
          const skip = handed++ % 10 === 0;
          await q.record({
            handout: h.handout,
            outcome: skip ? 'skipped' : 'enriched',
            ...(skip ? { note: 'Nothing to go on.' } : {}),
          });
        }
      }
    }
    expect(handed).toBe(200);
    expect(agents[0]!.status('place')).toMatchObject({
      due: 20,
      states: { waiting: 20, enriched: 180, never: 0, due: 0 },
    });
  }, 60_000);
});
