/**
 * TOOL-5b (brief #401): an agent's uncited revision is enrichment when the agent held the handout for a page when it
 * made the revision, and the revision touches that page. The once-only pass `enrichment-handout-edits-marked` marks
 * those in past records; every other revision keeps its checks.
 */
import { describe, expect, it, vi } from 'vitest';
import { dueIndex } from '../../src/wiki/enrichment-due.js';
import {
  ENRICHMENT_HANDOUT_EDITS,
  handoutEditsLogLine,
  runHandoutEditsMarked,
  unmarkHandoutEdits,
} from '../../src/wiki/enrichment-handout-edits.js';
import { main as unmarkMain } from '../../src/wiki/enrichment-handout-edits-cli.js';
import { Enrichment } from '../../src/wiki/enrichment.js';
import { createWikiRuntime } from '../../src/wiki/runtime.js';
import type { WikiService } from '../../src/wiki/service.js';
import { freshWiki, WIKI } from './helpers.js';
import { AGENT, OWNER } from './w5a-tools.js';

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
const duePages = (svc: WikiService) =>
  svc.db
    .prepare<[], { id: number }>(
      'SELECT entity_id id FROM enrichment_due WHERE priority IS NOT NULL ORDER BY 1',
    )
    .all()
    .map((r) => r.id);

/** A world of four places, with a holder's queue; every page handed out once and the queue drained. */
async function world(n = 4) {
  const svc = freshWiki();
  const { pages, blocks } = ring(svc, n);
  const q = new Enrichment(svc, WIKI, AGENT.author, 'grant_1');
  await dueIndex(svc).drain();
  const handed = q.next({ type: 'place', limit: n }).entities;
  const handout = (page: string) => handed.find((h) => h.entity === page)!.handout;
  const edit = (i: number, words: string, principal = 'grant_1') =>
    svc.edit(WIKI, agent(principal), [
      {
        op: 'edit_block',
        block: blocks[i],
        content: mentioning(words, pages[(i + 1) % n]!, `Place ${(i + 1) % n}`),
      },
    ]).revision;
  const checksBy = () =>
    Object.fromEntries(pages.map((p) => [p, q.detail(p).checks.map((x) => x.revisions.join(','))]));
  return { svc, q, pages, blocks, handout, edit, checksBy };
}

describe('TOOL-5b uncited edits made during the handout', () => {
  it('TOOL-5b an agent’s uncited edit to its handed-out page is marked, and the page’s checks from it go', async () => {
    const { svc, q, pages, handout, edit, checksBy } = await world(3);
    const [a, b, c] = pages as [string, string, string];
    const uncited = edit(0, 'Enriched: it faces');
    await q.record({ handout: handout(a), outcome: 'enriched' });
    await dueIndex(svc).rebuild();
    // As before: the edit to Place 0 checks both pages beside it.
    expect(checksBy()).toEqual({ [a]: [], [b]: [uncited], [c]: [uncited] });
    expect(openChecks(svc)).toBe(2);

    const c1 = (await runHandoutEditsMarked(svc))!;
    expect(c1).toMatchObject({ handouts: 1, marked: 1, alreadyMarked: 0, openChecksBefore: 2 });
    await dueIndex(svc).rebuild();
    expect(checksBy()).toEqual({ [a]: [], [b]: [], [c]: [] });
    expect(openChecks(svc)).toBe(0);
  });

  it('TOOL-5b an edit by the same agent to another page during the handout keeps its checks', async () => {
    const { svc, q, pages, handout, edit, checksBy } = await world(4);
    const [a, b, c, d] = pages as [string, string, string, string];
    // Place 2 is handed out too, but its handout ends in no record: only Place 0's counts.
    const elsewhere = edit(2, 'Elsewhere: it faces');
    await q.record({ handout: handout(a), outcome: 'enriched' });
    q.release(handout(c), 'Not now');
    await dueIndex(svc).rebuild();
    const before = checksBy();
    expect(before).toEqual({ [a]: [], [b]: [elsewhere], [c]: [], [d]: [elsewhere] });

    const c1 = (await runHandoutEditsMarked(svc))!;
    expect(c1).toMatchObject({ handouts: 1, marked: 0, left: { notTouching: 1 } });
    await dueIndex(svc).rebuild();
    expect(checksBy()).toEqual(before);
  });

  it('TOOL-5b an edit after the record, or by another agent, keeps its checks', async () => {
    const { svc, q, pages, handout, edit, checksBy } = await world(3);
    const [a, b, c] = pages as [string, string, string];
    const other = edit(0, 'Another agent: it faces', 'grant_2');
    await q.record({ handout: handout(a), outcome: 'enriched' });
    const later = edit(0, 'Afterwards: it faces');
    await dueIndex(svc).rebuild();
    const before = checksBy();
    expect(before).toEqual({ [a]: [], [b]: [`${other},${later}`], [c]: [`${other},${later}`] });

    const c1 = (await runHandoutEditsMarked(svc))!;
    expect(c1).toMatchObject({
      handouts: 1,
      marked: 0,
      left: { anotherPrincipal: 1, outsideWindow: 1, mixed: 0, notTouching: 0 },
    });
    await dueIndex(svc).rebuild();
    expect(checksBy()).toEqual(before);
  });

  it('TOOL-5b a released handout marks nothing', async () => {
    const { svc, q, pages, handout, edit, checksBy } = await world(3);
    const [a, b, c] = pages as [string, string, string];
    const uncited = edit(0, 'Then let go: it faces');
    q.release(handout(a), 'Changed my mind');
    await dueIndex(svc).rebuild();
    const before = checksBy();
    expect(before).toEqual({ [a]: [], [b]: [uncited], [c]: [uncited] });

    const c1 = (await runHandoutEditsMarked(svc))!;
    expect(c1).toMatchObject({ handouts: 0, marked: 0 });
    await dueIndex(svc).rebuild();
    expect(checksBy()).toEqual(before);
  });
});

describe('TOOL-5b the pass', () => {
  it('runs once, logs its counts, can be undone, and makes nothing due that was not due before', async () => {
    const { svc, q, pages, handout, edit, checksBy } = await world(3);
    const [a, b, c] = pages as [string, string, string];
    const uncited = edit(0, 'Enriched: it faces');
    await q.record({ handout: handout(a), outcome: 'enriched' });
    const log = { info: vi.fn(), warn: vi.fn() };
    await dueIndex(svc).rebuild(log);
    const due = duePages(svc);
    const before = checksBy();

    const c1 = (await runHandoutEditsMarked(svc))!;
    const line = handoutEditsLogLine(c1);
    expect(line).toContain(`wiki upgrade ${ENRICHMENT_HANDOUT_EDITS}: 1 recorded handout(s) read`);
    expect(line).toMatch(/1 marked as enrichment/);
    expect(line).toMatch(/openChecksBefore 2/);
    log.info.mockClear();
    await dueIndex(svc).rebuild(log);
    expect(log.info).toHaveBeenCalledWith(
      expect.objectContaining({ openChecks: 0 }),
      'wiki: enrichment due state rebuilt',
    );
    // Nothing became due.
    expect(duePages(svc).filter((p) => !due.includes(p))).toEqual([]);
    // Recorded, with what it marked, and never again.
    const stored = JSON.parse(
      svc.db
        .prepare<[string], { report: string }>('SELECT report FROM wiki_upgrades WHERE name=?')
        .get(ENRICHMENT_HANDOUT_EDITS)!.report,
    ) as { markedRevisions: string[]; marked: number };
    expect(stored).toMatchObject({ marked: 1, markedRevisions: [uncited] });
    expect(await runHandoutEditsMarked(svc)).toBeNull();

    // Undone: the checks come back, and the pass does not run again.
    expect(unmarkHandoutEdits(svc.db)).toBe(1);
    expect(unmarkHandoutEdits(svc.db)).toBeNull();
    await dueIndex(svc).rebuild();
    expect(checksBy()).toEqual(before);
    expect({ [a]: before[a], [b]: before[b], [c]: before[c] }).toEqual({
      [a]: [],
      [b]: [uncited],
      [c]: [uncited],
    });
    expect(await runHandoutEditsMarked(svc)).toBeNull();
  });

  it('runs when the bridge attaches the wiki, logs its line, then the rebuild logs openChecks', async () => {
    const { svc, q, pages, handout, edit } = await world(3);
    edit(0, 'Enriched: it faces');
    await q.record({ handout: handout(pages[0]!), outcome: 'enriched' });
    await dueIndex(svc).rebuild();
    const logged: { o: Record<string, unknown>; m: string }[] = [];
    const rt = createWikiRuntime({
      mode: 'primary',
      log: {
        info: (o, m) => logged.push({ o: o as Record<string, unknown>, m }),
        warn: (o, m) => logged.push({ o: o as Record<string, unknown>, m }),
      },
    });
    rt.attach(svc);
    const rebuilt = () => logged.findIndex((l) => l.m === 'wiki: enrichment due state rebuilt');
    for (let i = 0; i < 200 && rebuilt() < 0; i++) await new Promise((r) => setTimeout(r, 10));
    const pass = logged.findIndex((l) => l.m.startsWith(`wiki upgrade ${ENRICHMENT_HANDOUT_EDITS}:`));
    expect(pass).toBeGreaterThanOrEqual(0);
    expect(logged[pass]!.o).toMatchObject({
      upgrade: ENRICHMENT_HANDOUT_EDITS,
      marked: 1,
      openChecksBefore: 2,
    });
    expect(rebuilt()).toBeGreaterThan(pass);
    expect(logged[rebuilt()]!.o).toMatchObject({ openChecks: 0 });
    rt.attach(null);
  });

  it('the undo script refuses without a file and says what it did', () => {
    const out: string[] = [];
    expect(
      unmarkMain(
        [],
        (s) => out.push(s),
        (s) => out.push(s),
      ),
    ).toBe(2);
    expect(
      unmarkMain(
        ['/no/such/wiki.db'],
        (s) => out.push(s),
        (s) => out.push(s),
      ),
    ).toBe(2);
    expect(out.join('\n')).toMatch(/There is no wiki database/);
  });
});
