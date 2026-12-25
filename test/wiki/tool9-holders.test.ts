/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return -- tool JSON */
/**
 * TOOL-9 (brief #342, ADR 0170): agents can't undo or end each other's work, and can recover their own (findings T-12,
 * T-14 and T-17 of the December audit of the agents' tools). Fixtures only.
 */
import { describe, expect, it, vi } from 'vitest';
import type { McpToolProvider } from '../../src/mcp/server.js';
import type { ToolDeps } from '../../src/mcp/tools/shape.js';
import { wikiTools } from '../../src/mcp/tools/wiki.js';
import { wikiWriteTools } from '../../src/mcp/tools/wiki-write.js';
import { collectionRow, stateOf } from '../../src/wiki/collection-store.js';
import { dueIndex } from '../../src/wiki/enrichment-due.js';
import { Enrichment } from '../../src/wiki/enrichment.js';
import { DRAFT_STALE_MS } from '../../src/wiki/holders.js';
import type { WikiService } from '../../src/wiki/service.js';
import { Sweeps } from '../../src/wiki/sweep.js';
import { freshWiki, WIKI } from './helpers.js';
import { OWNER } from './w5a-tools.js';

const A = { principalId: 'grant_a', profile: 'writer', label: 'Chat A' };
const B = { principalId: 'grant_b', profile: 'writer', label: 'Chat B' };
type Who = typeof A;

function toolsFor(svc: WikiService, removed: readonly string[] = []) {
  const deps = {
    selector: { select: () => ({ ok: true, project: { id: 'p1', name: WIKI, isDefault: true } }) },
    projects: { anyClient: () => undefined, agentDefault: () => ({ id: 'p1', name: WIKI }) },
    principalNames: (ids: Iterable<string>) =>
      new Map(
        [...ids].map((id) => [id, { name: id, type: removed.includes(id) ? 'removed' : 'pat' }] as const),
      ),
  } as unknown as ToolDeps;
  const tools = new Map<string, McpToolProvider>(
    [
      ...wikiTools(deps, () => svc, { mode: 'primary' }),
      ...wikiWriteTools(deps, () => svc, { mode: 'primary', sweepCap: () => 50 }),
    ].map((x) => [x.name, x]),
  );
  return async (who: Who, name: string, args: Record<string, unknown>) => {
    const tool = tools.get(name)!;
    const r = await tool.handler(tool.inputSchema.parse(args), { principal: who } as never);
    const text = (r.content[0] as { text: string }).text;
    return JSON.parse(text.split('\nbudget')[0]!);
  };
}

const itemsOf = (svc: WikiService, co: string) =>
  stateOf(collectionRow(svc.store, co)).items.map((i) => i.entity);
const paragraph = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] });

function world() {
  const svc = freshWiki();
  const { refs } = svc.edit(WIKI, OWNER, [
    { op: 'create_entity', type: 'place', name: 'Mehrana Keep', ref: '$keep' },
    { op: 'create_entity', type: 'place', name: 'the Ward', ref: '$ward' },
    { op: 'create_entity', type: 'place', name: 'Thornbury', ref: '$thorn' },
    { op: 'create_document', entity: '$keep', name: 'Notes', ref: '$kd' },
    { op: 'insert_block', document: '$kd', content: paragraph('The keep stands over the harbour.') },
  ]);
  return { svc, keep: refs.$keep!, ward: refs.$ward!, thorn: refs.$thorn! };
}

describe('TOOL-9 an older list is refused', () => {
  it('a whole list, a query and a delete sent on an older version are refused, showing what changed since', async () => {
    const { svc, keep, ward, thorn } = world();
    const as = toolsFor(svc);
    const made = await as(A, 'wiki_collection', {
      action: 'make',
      title: 'Harbour',
      list: [{ entity: keep }],
    });
    const co = made.created.$collection as string;
    const read = (await as(A, 'wiki_collection', { action: 'list' })).collections[0];
    expect(read).toMatchObject({ uid: co, version: 1 });
    // B adds the Ward; A, on its older read, sends its whole list plus Thornbury.
    expect(
      (await as(B, 'wiki_collection', { action: 'change', collection: co, add: [{ entity: ward }] })).applied,
    ).toBe(true);
    const stale = await as(A, 'wiki_collection', {
      action: 'change',
      collection: co,
      list: [{ entity: keep }, { entity: thorn }],
      version: read.version,
    });
    expect(stale.error).toMatchObject({
      code: 'CONFLICT',
      changedSince: {
        read: 1,
        now: 2,
        addedSince: [{ entity: ward, name: 'the Ward' }],
        removedSince: [],
        revisions: [expect.objectContaining({ revision: expect.stringMatching(/^r_/) })],
      },
    });
    // Without a version a whole list is refused too, and the Ward is still there.
    expect(
      (await as(A, 'wiki_collection', { action: 'change', collection: co, list: [{ entity: keep }] })).error,
    ).toMatchObject({ code: 'INVALID', message: expect.stringContaining('version you read') });
    expect(itemsOf(svc, co)).toEqual([keep, ward]);
    // On the current version the whole list goes through.
    const fresh = await as(A, 'wiki_collection', {
      action: 'change',
      collection: co,
      list: [{ entity: keep }, { entity: ward }, { entity: thorn }],
      version: 2,
    });
    expect(fresh.applied).toBe(true);

    // A query: B renames it, A's older query is refused.
    const q = (await as(A, 'wiki_collection', { action: 'make', title: 'Places', query: { type: 'place' } }))
      .created.$collection as string;
    await as(B, 'wiki_collection', { action: 'change', collection: q, title: 'Every place' });
    expect(
      (
        await as(A, 'wiki_collection', {
          action: 'change',
          collection: q,
          query: { text: 'keep' },
          version: 1,
        })
      ).error,
    ).toMatchObject({ code: 'CONFLICT', changedSince: { read: 1, now: 2, titleWas: 'Places' } });

    // A delete on an older version is refused; on the current one it deletes.
    expect(
      (await as(A, 'wiki_collection', { action: 'change', collection: co, delete: true, version: 2 })).error,
    ).toMatchObject({
      code: 'CONFLICT',
    });
    expect(
      (await as(A, 'wiki_collection', { action: 'change', collection: co, delete: true })).error,
    ).toMatchObject({ code: 'INVALID' });
    expect(
      (await as(A, 'wiki_collection', { action: 'change', collection: co, delete: true, version: 3 }))
        .applied,
    ).toBe(true);
  });

  it('add in the same race keeps both entries', async () => {
    const { svc, keep, ward, thorn } = world();
    const as = toolsFor(svc);
    const co = (
      await as(A, 'wiki_collection', { action: 'make', title: 'Harbour', list: [{ entity: keep }] })
    ).created.$collection as string;
    await as(B, 'wiki_collection', { action: 'change', collection: co, add: [{ entity: ward }] });
    expect(
      (await as(A, 'wiki_collection', { action: 'change', collection: co, add: [{ entity: thorn }] }))
        .applied,
    ).toBe(true);
    expect(itemsOf(svc, co)).toEqual([keep, ward, thorn]);
  });
});

describe('TOOL-9 another connection can’t end a run or a draft', () => {
  it('a sweep run: another connection can’t hand out, record in or summarise it; its own and the owner can', async () => {
    const { svc, keep } = world();
    const as = toolsFor(svc);
    const first = await as(A, 'wiki_sweep', { action: 'next', limit: 2 });
    const run = first.run as string;
    for (const args of [
      { action: 'summary', run },
      { action: 'next', run },
      { action: 'record', run, entity: keep, outcome: 'clean' },
    ]) {
      const r = await as(B, 'wiki_sweep', args);
      expect(r.error, JSON.stringify(args)).toMatchObject({
        code: 'ANOTHER_CONNECTION',
        message: expect.stringMatching(/Chat A \(writer\)’s: only that connection or the owner/),
      });
    }
    // Reading what it handed out is not ending it.
    expect((await as(B, 'wiki_sweep', { action: 'handed', run })).outstanding).toBe(2);
    expect(
      (await as(A, 'wiki_sweep', { action: 'record', run, entity: keep, outcome: 'clean' })).error,
    ).toBeUndefined();
    expect((await as(A, 'wiki_sweep', { action: 'summary', run })).report).toContain('1 reviewed');
    // The report of a finished run may be read again by anyone.
    expect((await as(B, 'wiki_sweep', { action: 'summary', run })).run).toBe(run);
    // The owner may end another's run.
    const second = (await as(A, 'wiki_sweep', { action: 'next', limit: 1 })).run as string;
    expect(new Sweeps(svc, WIKI, OWNER.author).summary(second).run).toBe(second);
    // A run from before connections were recorded may be used by anyone, as before.
    const legacy = new Sweeps(svc, WIKI).next({ limit: 1, cap: 50 }).run;
    expect((await as(B, 'wiki_sweep', { action: 'summary', run: legacy })).run).toBe(legacy);
  });

  it('a draft: another connection can’t add to, change, apply or abandon it, but may show and preview it', async () => {
    const { svc, keep } = world();
    const as = toolsFor(svc);
    const revision = (await as(A, 'wiki_revision', { action: 'open', summary: 'Notes' })).revision as string;
    const op = { op: 'create_document', entity: keep, name: 'History' };
    expect((await as(A, 'wiki_revision', { action: 'add', revision, operations: [op] })).added).toBe(1);
    for (const args of [
      { action: 'add', revision, operations: [{ ...op, name: 'More' }] },
      { action: 'remove', revision, index: 1 },
      { action: 'replace', revision, index: 1, operations: [op] },
      { action: 'apply', revision },
      { action: 'abandon', revision },
    ]) {
      const r = await as(B, 'wiki_revision', args);
      expect(r.error, JSON.stringify(args)).toMatchObject({
        code: 'ANOTHER_CONNECTION',
        message: expect.stringContaining('Chat A (writer)’s'),
      });
    }
    // Every other write tool that takes a revision is refused the same way.
    expect((await as(B, 'wiki_create', { type: 'place', name: 'Saltmarsh', revision })).error).toMatchObject({
      code: 'ANOTHER_CONNECTION',
    });
    // Taking it over is refused while it is fresh and its connection live.
    expect(
      (await as(B, 'wiki_revision', { action: 'abandon', revision, takeOver: true })).error,
    ).toMatchObject({ code: 'ANOTHER_CONNECTION', message: expect.stringContaining('only once') });
    expect((await as(B, 'wiki_revision', { action: 'preview', revision })).kept).toBe('nothing (a preview)');
    expect((await as(B, 'wiki_revision', { action: 'show', revision })).state).toBe('draft');
    expect(svc.revisionOf(WIKI, revision).state).toBe('draft');
    // Its own connection may, and so may the owner.
    expect((await as(A, 'wiki_revision', { action: 'apply', revision })).applied).toBe(true);
    const other = (await as(A, 'wiki_revision', { action: 'open' })).revision as string;
    svc.abandon(WIKI, other);
    expect(svc.revisionOf(WIKI, other).state).toBe('abandoned');
  });

  it('taking over a stale draft, or one whose connection was removed, is recorded', async () => {
    const { svc, keep } = world();
    const as = toolsFor(svc);
    const revision = (await as(A, 'wiki_revision', { action: 'open' })).revision as string;
    await as(A, 'wiki_revision', {
      action: 'add',
      revision,
      operations: [{ op: 'create_document', entity: keep, name: 'History' }],
    });
    let t = svc.store.now() + DRAFT_STALE_MS;
    vi.spyOn(svc.store, 'now').mockImplementation(() => (t += 1000));
    const stale = await as(B, 'wiki_revision', { action: 'remove', revision, index: 1 });
    expect(stale.error.message).toContain('takeOver: true');
    const taken = await as(B, 'wiki_revision', {
      action: 'add',
      revision,
      takeOver: true,
      operations: [{ op: 'create_document', entity: keep, name: 'Legends' }],
    });
    expect(taken.takenOver).toMatchObject({ from: 'Chat A (writer)', why: 'stale' });
    // B holds it now: B carries on without saying so again, and A is refused.
    expect((await as(B, 'wiki_revision', { action: 'remove', revision, index: 1 })).removed).toBe(1);
    expect((await as(A, 'wiki_revision', { action: 'remove', revision, index: 1 })).error.code).toBe(
      'ANOTHER_CONNECTION',
    );
    expect((await as(A, 'wiki_revision', { action: 'show', revision })).takenOver).toEqual([
      expect.objectContaining({ by: 'Chat B (writer)', why: 'untouched for a day' }),
    ]);
    vi.restoreAllMocks();

    // A connection removed: its fresh draft may be taken over at once.
    const removedTools = toolsFor(svc, [A.principalId]);
    const fresh = (await removedTools(A, 'wiki_revision', { action: 'open' })).revision as string;
    const abandoned = await removedTools(B, 'wiki_revision', {
      action: 'abandon',
      revision: fresh,
      takeOver: true,
    });
    expect(abandoned).toMatchObject({ state: 'abandoned', takenOver: { why: 'removed' } });

    // A draft from before connections were recorded may be used by anyone, as before.
    const legacy = svc.openRevision(WIKI, { author: 'mcp:old' });
    expect((await as(B, 'wiki_revision', { action: 'abandon', revision: legacy })).state).toBe('abandoned');
  });
});

describe('TOOL-9 everything lost can be recovered', () => {
  async function enrichWorld() {
    const w = world();
    await dueIndex(w.svc).drain();
    return w;
  }

  it('a page’s handout: recover gives what next gave, and says when and in which workstream', async () => {
    const { svc } = await enrichWorld();
    const workstream = svc.workstream(WIKI, 'Coast', 'mcp:Chat A/writer');
    const as = toolsFor(svc);
    const given = await as(A, 'wiki_enrichment', { action: 'next', type: 'place', workstream, limit: 1 });
    const other = await as(A, 'wiki_enrichment', { action: 'next', type: 'place', limit: 1 });
    const page = given.entities[0];
    const all = await as(A, 'wiki_enrichment', { action: 'recover' });
    expect(all.handouts).toHaveLength(2);
    expect(all.handouts).toContainEqual(
      expect.objectContaining({ handout: page.handout, workstream, given: expect.any(String) }),
    );
    // Two chats on one connection: each may ask for its own workstream's.
    const mine = await as(A, 'wiki_enrichment', { action: 'recover', workstream });
    expect(mine.handouts.map((h: { handout: string }) => h.handout)).toEqual([page.handout]);
    const one = await as(A, 'wiki_enrichment', { action: 'recover', handout: page.handout });
    const { expires: _e, given: _g, workstream: ws, project: _p, ...again } = one.page;
    expect(ws).toBe(workstream);
    expect(again).toEqual(page);
    // Another connection can't read it.
    expect((await as(B, 'wiki_enrichment', { action: 'recover', handout: page.handout })).error.code).toBe(
      'NOT_FOUND',
    );
    expect(other.entities).toHaveLength(1);
  });

  it('a check: recover gives the change to compare, as checks gave it', async () => {
    const { svc, keep } = await enrichWorld();
    const { refs } = svc.edit(WIKI, OWNER, [
      { op: 'create_entity', type: 'place', name: 'Gull Rock', ref: '$rock' },
      { op: 'create_document', entity: '$rock', name: 'Notes', ref: '$rd' },
      {
        op: 'insert_block',
        document: '$rd',
        ref: '$rb',
        content: {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'Seen from ' },
            { type: 'mention', entity: keep, words: 'Mehrana Keep' },
          ],
        },
      },
    ]);
    svc.edit(WIKI, OWNER, [
      { op: 'create_document', entity: refs.$rock!, name: 'Later', ref: '$later' },
      { op: 'insert_block', document: '$later', content: paragraph('The rock was charted in spring.') },
    ]);
    await dueIndex(svc).drain();
    const as = toolsFor(svc);
    const checks = await as(A, 'wiki_enrichment', { action: 'checks', limit: 1 });
    const check = checks.checks[0];
    expect(check).toBeDefined();
    const one = await as(A, 'wiki_enrichment', { action: 'recover', handout: check.handout });
    const { expires: _e, given: _g, ...again } = one.check;
    expect(again).toEqual(check);
  });

  it('a sweep run id: wiki_sweep handed without a run, and wiki_enrichment recover, list this connection’s open runs', async () => {
    const { svc } = world();
    const as = toolsFor(svc);
    const run = (await as(A, 'wiki_sweep', { action: 'next', limit: 2 })).run as string;
    await as(B, 'wiki_sweep', { action: 'next', limit: 1 });
    const listed = await as(A, 'wiki_sweep', { action: 'handed' });
    expect(listed).toMatchObject({
      total: 1,
      runs: [{ run, handedOut: 2, outstanding: 2, holding: true, started: expect.any(String) }],
    });
    expect((await as(A, 'wiki_enrichment', { action: 'recover' })).runs).toEqual(listed.runs);
    await as(A, 'wiki_sweep', { action: 'summary', run });
    expect((await as(A, 'wiki_sweep', { action: 'handed' })).runs).toEqual([]);
  });

  it('a draft: wiki_revision show without a revision lists this connection’s open drafts', async () => {
    const { svc, keep } = world();
    const as = toolsFor(svc);
    const workstream = svc.workstream(WIKI, 'Coast', 'mcp:Chat A/writer');
    const mine = (await as(A, 'wiki_revision', { action: 'open', summary: 'Keep notes', workstream }))
      .revision as string;
    await as(A, 'wiki_revision', {
      action: 'add',
      revision: mine,
      operations: [{ op: 'create_document', entity: keep, name: 'History' }],
    });
    await as(B, 'wiki_revision', { action: 'open', summary: 'Theirs' });
    const gone = (await as(A, 'wiki_revision', { action: 'open' })).revision as string;
    await as(A, 'wiki_revision', { action: 'abandon', revision: gone });
    expect(await as(A, 'wiki_revision', { action: 'show' })).toMatchObject({
      total: 1,
      drafts: [{ revision: mine, summary: 'Keep notes', operations: 1, workstream }],
    });
  });
});

describe('TOOL-9 status of one page', () => {
  it('says whether one page is enriched, due or waiting, and why', async () => {
    const { svc, keep } = world();
    await dueIndex(svc).drain();
    const as = toolsFor(svc);
    expect(await as(A, 'wiki_enrichment', { action: 'status', entity: 'Mehrana Keep' })).toMatchObject({
      entity: keep,
      state: 'never',
      why: 'Due: never enriched.',
    });
    const q = new Enrichment(svc, WIKI, 'mcp:Chat A/writer', A.principalId);
    const handed = q.next({ type: 'place', limit: 20 }).entities.find((e) => e.entity === keep)!;
    expect(await as(B, 'wiki_enrichment', { action: 'status', entity: keep })).toMatchObject({
      state: 'inProgress',
      why: expect.stringContaining('Handed to'),
    });
    await q.record({ handout: handed.handout, outcome: 'skipped', note: 'No sources yet.' });
    expect(await as(A, 'wiki_enrichment', { action: 'status', entity: keep })).toMatchObject({
      state: 'waiting',
      why: expect.stringContaining('retry: true'),
      lastAttempt: { outcome: 'skipped', note: 'No sources yet.' },
    });
    expect((await as(A, 'wiki_enrichment', { action: 'status' })).error.message).toContain('or an entity');
  });
});
