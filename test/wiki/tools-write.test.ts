/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-argument -- tool JSON */
/**
 * W3a (ADR 0113; design 5D): the wiki's write tools, on a trial cloned from the imported fixture world. The live wiki
 * refuses writes (shadow mode); the trial takes them, every result says it is the trial, and the live wiki is never
 * changed. The tools get no LegendKeeper client at all.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { McpToolProvider } from '../../src/mcp/server.js';
import type { ToolDeps } from '../../src/mcp/tools/shape.js';
import { wikiTools } from '../../src/mcp/tools/wiki.js';
import { authorOf, WIKI_GUIDE, wikiWriteTools } from '../../src/mcp/tools/wiki-write.js';
import { runImport } from '../../src/wiki/import/importer.js';
import { BridgeReader } from '../../src/wiki/import/source.js';
import { WikiService } from '../../src/wiki/service.js';
import { TrialWiki } from '../../src/wiki/trial.js';
import { buildFixture, PROJECT } from './import/fixture.js';

const deps = {
  selector: { select: () => ({ ok: true, project: { id: PROJECT, name: 'arkona', isDefault: true } }) },
  projects: { anyClient: () => undefined, agentDefault: () => ({ id: PROJECT, name: 'arkona' }) },
} as unknown as ToolDeps;

const CTX = { principal: { principalId: 'grant_1', profile: 'writer', label: 'Claude desktop' } } as never;

let dir: string;
let live: WikiService;
let trial: TrialWiki;
let tools: Map<string, McpToolProvider>;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'w3a-tools-'));
  const f = buildFixture();
  live = WikiService.open(join(dir, 'wiki.db'));
  await runImport(live, new BridgeReader(f.db), f.world, { wiki: 'arkona' });
  trial = new TrialWiki(join(dir, 'wiki-trial.db'));
  await trial.clone(live, 'arkona');
  tools = new Map(
    [
      ...wikiTools(
        deps,
        () => live,
        () => trial.wiki(),
      ),
      ...wikiWriteTools(
        deps,
        () => live,
        () => trial.wiki(),
      ),
    ].map((t) => [t.name, t]),
  );
});

afterAll(() => {
  trial.close();
  live.close();
  rmSync(dir, { recursive: true, force: true });
});

async function call(
  name: string,
  args: Record<string, unknown>,
): Promise<{ body: any; text: string; isError: boolean }> {
  const t = tools.get(name)!;
  const input = t.inputSchema.parse(args);
  const r = await t.handler(input, CTX);
  const text = (r.content[0] as { text: string }).text;
  return { body: JSON.parse(text.split('\n')[0]!), text, isError: r.isError === true };
}

const readCore = async (which: 'live' | 'trial' = 'trial') =>
  (await call('wiki_read', { document: 'Mehrana al-Khalid', documentName: 'Character Core', wiki: which }))
    .body;

/** The first anchored paragraph of a document's Markdown: its anchor line and its text. */
function firstParagraph(md: string): { anchor: string; text: string } {
  const parts = md.split(/(?=<!-- b_)/);
  for (const p of parts) {
    const [anchor, ...rest] = p.split('\n');
    const text = rest.join('\n').trim();
    if (
      text &&
      !text.startsWith('#') &&
      !text.startsWith('>') &&
      !text.startsWith('|') &&
      !text.startsWith('!')
    )
      return { anchor: anchor!, text };
  }
  throw new Error('no paragraph');
}

describe('the wiki write tools', () => {
  it('are thirteen, then W4b.1’s fiction tools and W4b.2’s sweep; all but the guide and the fiction readers write; each with a short description', () => {
    const names = wikiWriteTools(
      deps,
      () => null,
      () => null,
    ).map((t) => t.name);
    expect(names).toEqual([
      'wiki_revision',
      'wiki_edit',
      'wiki_set_facts',
      'wiki_create',
      'wiki_rename',
      'wiki_rehome',
      'wiki_merge',
      'wiki_delete',
      'wiki_revert',
      'wiki_workstream',
      'wiki_ask',
      'wiki_ruling',
      'wiki_guide',
      // W4b.1 (ADR 0120)
      'wiki_story',
      'wiki_story_create',
      'wiki_chapter_plan',
      'wiki_chapter_save',
      'wiki_chapter_insert',
      'wiki_chapter_move',
      'wiki_chapter_context',
      'wiki_chapter_check',
      'wiki_promote_from_chapter',
      // W4b.2 (ADR 0121)
      'wiki_sweep',
      // W4c.3 (ADR 0124)
      'wiki_collection',
      // W4d.4 (ADR 0131)
      'wiki_feedback',
    ]);
    const readers = ['wiki_guide', 'wiki_story', 'wiki_chapter_context', 'wiki_chapter_check'];
    for (const n of names) {
      const t = tools.get(n)!;
      expect(t.access).toBe(readers.includes(n) ? 'read' : 'write');
      expect(t.description.length).toBeLessThan(900);
    }
  });

  it('the live wiki refuses writes in shadow mode; without a trial the trial answers that there is none', async () => {
    const r = await call('wiki_rename', { entity: 'Tarek Voss', name: 'X', from: '5A 931', wiki: 'live' });
    expect(r.isError).toBe(true);
    expect(r.body.error.code).toBe('WIKI_SHADOW');
    const none = wikiWriteTools(
      deps,
      () => live,
      () => null,
    ).find((t) => t.name === 'wiki_rename')!;
    const r2 = await none.handler(
      none.inputSchema.parse({ entity: 'Tarek Voss', name: 'X', from: '5A 931' }),
      CTX,
    );
    expect((r2.content[0] as { text: string }).text).toContain('WIKI_NO_TRIAL');
  });

  it('wiki_edit: one block, applied as a revision of its own, in words, in the trial only, ending with the footer', async () => {
    const before = await readCore();
    const p = firstParagraph(before.markdown);
    const changed = p.text.replace(/(\p{L}+)/u, 'Truly $1');
    // W3b.2: only a name the edit adds is asked about (refused, with what it may be); the block's names that were there
    // before and are still not mentions are information only.
    const refused = await call('wiki_edit', {
      document: before.document,
      markdown: `${p.anchor}\n${changed} So said Tarek Voss.`,
    });
    expect(refused.body.error.code).toBe('NAMES_UNRESOLVED');
    expect(refused.body.error.message).toContain('“Tarek Voss”');
    expect(refused.body.error.message).toMatch(/it may be Tarek Voss e_/);
    expect(refused.body.error.message).toMatch(
      // W4a (ADR 0119, L4): with the entity a name already finds.
      /Not asked \(already in the words before, still unlinked\): also unlinked in b_\w+: “Mehrana al-Khalid” \(e_\w+, character\), “Archive of Tides”/,
    );
    const r = await call('wiki_edit', {
      document: before.document,
      markdown: `${p.anchor}\n${changed}`,
      names: [
        { name: 'Mehrana al-Khalid', entity: 'Mehrana al-Khalid' },
        { name: 'Archive of Tides', stub: 'institution' },
      ],
    });
    expect(r.isError, r.text).toBe(false);
    expect(r.body).toMatchObject({
      wiki: 'arkona-trial',
      applied: true,
      planned: { edited: 1, inserted: 0 },
    });
    expect(r.body.trial).toMatch(/trial wiki/i);
    expect(r.body.changes.join('\n')).toContain('{+Truly +}');
    expect(r.body.state).toBe('verified');
    expect(Object.keys(r.body.created)).toEqual(['$archive-of-tides']);
    expect(r.text.split('\n').at(-1)).toMatch(/^budget \(arkona\)/);
    const rev = trial.wiki()!.revisionInWords(r.body.revision);
    expect(rev.author).toBe('mcp:Claude desktop/writer');
    // The live wiki is untouched.
    expect((await readCore('live')).markdown).toBe(before.markdown);
    expect((await readCore()).markdown).toContain('Truly ');
    // The names are mentions now; sending back what is there changes nothing.
    const now = firstParagraph((await readCore()).markdown);
    expect(now.text).toMatch(/\[\[[^\]]*Mehrana al-Khalid\]\]/);
    // A name written as a link's text keeps its link (resolved by the stub, never turned into a mention).
    expect(now.text).toContain('[Archive of Tides](https://example.org/tides)');
    const same = await call('wiki_edit', {
      document: before.document,
      markdown: `${now.anchor}\n${now.text}`,
    });
    expect(same.body.applied).toBe(false);
  });

  it('wiki_edit: a mention by a name no entity has ever had is refused, naming it', async () => {
    const doc = await readCore();
    const p = firstParagraph(doc.markdown);
    const r = await call('wiki_edit', {
      document: doc.document,
      markdown: `${p.anchor}\n${p.text} See [[Nobody Atall|him]].`,
    });
    expect(r.isError).toBe(true);
    expect(r.body.error.message).toContain('Nobody Atall');
  });

  it('wiki_revision: open, add Markdown, preview in words (keeping nothing), apply; a conflict names the block and shows it', async () => {
    const doc = await readCore();
    const p = firstParagraph(doc.markdown);
    const open = await call('wiki_revision', { action: 'open', summary: 'Tighten the overview' });
    const a = open.body.revision;
    const add = await call('wiki_revision', {
      action: 'add',
      revision: a,
      markdown: [{ document: doc.document, markdown: `${p.anchor}\n${p.text} Indeed.` }],
    });
    expect(add.body.added).toBe(1);
    // W3b.2: a name already in the block's words is not asked about: the preview lists it as information.
    const early = await call('wiki_revision', { action: 'preview', revision: a });
    // (Mehrana is a mention since the wiki_edit above; the link's text names the stub made there.)
    expect(early.body.namesToResolve).toBeUndefined();
    expect(early.body.alsoUnlinked).toEqual([
      {
        block: p.anchor.match(/b_\w+/)![0],
        names: ['Archive of Tides'],
        // W4a (ADR 0119, L4): the entity the name already finds, so that linking it is one step.
        entities: [expect.objectContaining({ name: 'Archive of Tides', uid: expect.stringMatching(/^e_/) })],
      },
    ]);
    expect(early.body.alsoUnlinkedNote).toMatch(/Information only, not refused/);
    await call('wiki_revision', {
      action: 'add',
      revision: a,
      names: [{ name: 'Archive of Tides', entity: 'Archive of Tides' }],
    });
    const prev = await call('wiki_revision', { action: 'preview', revision: a });
    expect(prev.body.namesToResolve).toBeUndefined();
    expect(prev.body.wouldChange.join('\n')).toContain('{+ Indeed.+}');
    expect((await readCore()).markdown).not.toContain('Indeed.');

    // A second draft read the same block; the first applies, then the second is refused with the block as it is now.
    const b = (await call('wiki_revision', { action: 'open' })).body.revision;
    await call('wiki_edit', {
      revision: b,
      document: doc.document,
      markdown: `${p.anchor}\n${p.text} Otherwise.`,
    });
    const applied = await call('wiki_revision', { action: 'apply', revision: a });
    expect(applied.body).toMatchObject({ applied: true, revision: a });
    const refused = await call('wiki_revision', { action: 'apply', revision: b });
    expect(refused.isError).toBe(true);
    expect(refused.body.error.code).toBe('CONFLICT');
    expect(refused.body.error.message).toContain(p.anchor.slice(5, 23));
    expect(refused.body.error.message).toContain('Indeed.');
    await call('wiki_revision', { action: 'abandon', revision: b });
    expect((await call('wiki_revision', { action: 'show', revision: b })).body.state).toBe('abandoned');
  });

  it('wiki_create with a document in Markdown, wiki_set_facts, wiki_rename', async () => {
    const r = await call('wiki_create', {
      type: 'character',
      name: 'Ilyas Merrow',
      documents: [
        {
          name: 'Biography',
          markdown: '## Early life\n\nA cousin of [[Tarek Voss|the duellist]].\n\nHe left young.',
        },
      ],
      summary: 'A new cousin',
    });
    expect(r.isError, r.text).toBe(false);
    const uid = r.body.created['$ilyas-merrow'];
    expect(uid).toMatch(/^e_/);
    const e = await call('wiki_entity', { entity: 'Ilyas Merrow', wiki: 'trial' });
    expect(e.body.documents.map((d: any) => d.name)).toEqual(['Biography']);
    const bio = await call('wiki_read', {
      document: 'Ilyas Merrow',
      documentName: 'Biography',
      wiki: 'trial',
    });
    expect(bio.body.markdown).toContain('[[Tarek Voss|the duellist]]');
    expect(bio.body.markdown).toContain('He left young.');

    const onPerson = await call('wiki_set_facts', {
      entity: uid,
      facts: [{ property: 'species', value: 'Human' }],
    });
    expect(onPerson.isError).toBe(true);
    const life = /set it on a life \((e_[0-9a-z]{16})\)/.exec(onPerson.body.error.message)![1]!;
    const f = await call('wiki_set_facts', {
      entity: life,
      facts: [{ property: 'species', value: 'Human' }],
    });
    expect(f.isError, f.text).toBe(false);
    expect(f.body.changes.join('\n')).toContain('Human');

    const n = await call('wiki_rename', { entity: 'Ilyas Merrow', name: 'Ilyas the Elder', from: '5A 931' });
    expect(n.isError, n.text).toBe(false);
    const again = await call('wiki_entity', { entity: 'Ilyas Merrow', wiki: 'trial' });
    expect(again.body.uid ?? again.body.entity).toBeDefined();
    expect(again.body.foundBy).toMatch(/formerly/);
  });

  it('wiki_merge then wiki_revert, and a revert of the revert', async () => {
    await call('wiki_create', { type: 'character', name: 'Tarek the Younger' });
    const m = await call('wiki_merge', { from: 'Tarek the Younger', into: 'Tarek Voss' });
    expect(m.isError, m.text).toBe(false);
    const found = await call('wiki_entity', { entity: 'Tarek the Younger', wiki: 'trial' });
    expect(found.body.name).toBe('Tarek Voss');
    const back = await call('wiki_revert', { revision: m.body.revision });
    expect(back.isError, back.text).toBe(false);
    expect((await call('wiki_entity', { entity: 'Tarek the Younger', wiki: 'trial' })).body.name).toBe(
      'Tarek the Younger',
    );
    const again = await call('wiki_revert', { revision: back.body.revision });
    expect(again.isError, again.text).toBe(false);
    expect((await call('wiki_entity', { entity: 'Tarek the Younger', wiki: 'trial' })).body.name).toBe(
      'Tarek Voss',
    );
  });

  it('wiki_rehome to a new entity created in the same revision', async () => {
    const e = await call('wiki_entity', { entity: 'Kingdom of Ashar', wiki: 'trial' });
    const doc = e.body.documents.at(-1);
    const r = await call('wiki_rehome', {
      document: doc.uid ?? doc.document,
      to: { type: 'place', name: 'Ashar Uplands' },
    });
    expect(r.isError, r.text).toBe(false);
    const up = await call('wiki_entity', { entity: 'Ashar Uplands', wiki: 'trial' });
    expect(up.body.documents.map((d: any) => d.name)).toEqual([doc.name]);
  });

  it('wiki_ask keeps to its limits; wiki_workstream records decisions; wiki_ruling records the owner’s words', async () => {
    expect(() => tools.get('wiki_ask')!.inputSchema.parse({ question: 'x'.repeat(201) })).toThrow();
    expect(() =>
      tools.get('wiki_ask')!.inputSchema.parse({ question: 'q', sides: ['y'.repeat(81)] }),
    ).toThrow();
    expect(() =>
      tools.get('wiki_ask')!.inputSchema.parse({ question: 'q', context: 'z'.repeat(301) }),
    ).toThrow();
    const q = await call('wiki_ask', {
      question: 'Is Tarek older than Mehrana?',
      sides: ['older', 'younger'],
      context: 'The biographies disagree.',
      about: ['Tarek Voss'],
    });
    expect(q.isError, q.text).toBe(false);
    const qs = await call('wiki_open_questions', { wiki: 'trial' });
    const asked = qs.body.questions.find((x: any) => x.text === 'Is Tarek older than Mehrana?');
    expect(asked).toMatchObject({ sides: ['older', 'younger'], context: 'The biographies disagree.' });
    // W3b: the owner answers on the Wiki questions page, and the agent sees the answer (and the ruling it became).
    const ans = trial.wiki()!.answerQuestion('arkona-trial', asked.question, {
      answer: 'Tarek is older, by four years.',
      ruling: { summary: 'Tarek is the elder' },
    });
    const after = await call('wiki_open_questions', { wiki: 'trial' });
    expect(after.body.questions.map((x: any) => x.question)).not.toContain(asked.question);
    expect(after.body.answered).toEqual([
      expect.objectContaining({
        question: asked.question,
        answer: 'Tarek is older, by four years.',
        ruling: ans.ruling,
      }),
    ]);

    const w = await call('wiki_workstream', { action: 'open', title: 'Tarek’s family' });
    const d = await call('wiki_workstream', {
      action: 'decide',
      workstream: w.body.workstream,
      decision: 'Tarek is the elder.',
    });
    expect(d.body.decisions).toEqual(['Tarek is the elder.']);

    const ru = await call('wiki_ruling', {
      summary: 'Tarek is the elder',
      words: 'Tarek is older, yes.',
      decidedOn: '2026-12-13',
    });
    expect(ru.isError, ru.text).toBe(false);
    expect(ru.body.created.$ruling).toMatch(/^ru_/);
  });

  it('wiki_guide answers by topic; authors name the connection and profile', async () => {
    const g = await call('wiki_guide', { topic: 'markdown' });
    expect(g.body.guide).toContain('<!-- b_');
    // W3b part 11 and the amendment: what the short guide covers, topic by topic.
    const topic = async (t: string): Promise<string> =>
      (await call('wiki_guide', { topic: t })).body.guide as string;
    expect(await topic('operations')).toContain('ref: "$desert"');
    expect(await topic('operations')).toMatch(/fold_entity.*delete_entity \{entity, redirect\}/s);
    const structure = await topic('structure');
    for (const w of ['Devlet', 'Kulu Menkhet', 'as: documents', 'wiki_impact', 'contained_in'])
      expect(structure).toContain(w);
    const revisions = await topic('revisions');
    for (const w of [
      're-read it and redo',
      'nothing is applied',
      'reverting a revert is safe',
      'original uids',
      'together',
    ])
      expect(revisions).toContain(w);
    expect(await topic('names')).toContain('After a split');
    expect(await topic('canon')).toMatch(/established.*deduction.*unresolved/s);
    expect(await topic('enrichment')).toMatch(/Mehrana and Yue Bailu.*stubs.*backlog/s);
    expect(await topic('finding')).toContain('asOf');
    for (const t of ['findings', 'workstreams']) expect((await topic(t)).length).toBeGreaterThan(100);
    // Short: no topic runs past a long paragraph.
    for (const t of Object.keys(WIKI_GUIDE)) expect(WIKI_GUIDE[t]!.length, t).toBeLessThan(1600);
    expect(authorOf(CTX)).toBe('mcp:Claude desktop/writer');
    expect(authorOf(undefined)).toBe('mcp');
  });

  it('FB-026, FB-035: names link in place in named blocks; wiki_read shows a document’s scope', async () => {
    const core = await readCore();
    // The owner's words, with the name left plain (the owner is never refused an open name).
    const block = trial.wiki()!.edit('arkona-trial', { author: 'owner' }, [
      {
        op: 'insert_block',
        ref: '$b',
        document: core.document,
        content: {
          type: 'paragraph',
          content: [{ type: 'text', text: 'She wrote to Mehrana al-Khalid often.' }],
        },
      },
    ]).refs.$b!;
    const r = (await call('wiki_revision', { action: 'open' })).body.revision;
    const added = await call('wiki_revision', {
      action: 'add',
      revision: r,
      names: [{ name: 'Mehrana al-Khalid', entity: 'Mehrana al-Khalid', blocks: [block] }],
    });
    expect(added.isError, added.text).toBe(false);
    const shown = await call('wiki_revision', { action: 'show', revision: r });
    expect(shown.body.operations.join('\n')).toMatch(
      /links the name “Mehrana al-Khalid” to .* in block b_\w+ .*, in place/,
    );
    expect((await call('wiki_revision', { action: 'apply', revision: r })).isError).toBe(false);
    expect(trial.wiki()!.store.blockState(trial.wiki()!.store.block(block)).content).toMatchObject({
      content: [
        { text: 'She wrote to ' },
        { type: 'mention', words: 'Mehrana al-Khalid' },
        { text: ' often.' },
      ],
    });
    const t = (await call('wiki_revision', { action: 'open' })).body.revision;
    const refused = await call('wiki_revision', {
      action: 'add',
      revision: t,
      names: [{ name: 'Tea', notEntity: 'a drink', blocks: [block] }],
    });
    expect(refused).toMatchObject({
      isError: true,
      text: expect.stringMatching(/blocks go with entity or stub/),
    });
    await call('wiki_revision', {
      action: 'add',
      revision: t,
      operations: [{ op: 'update_document', document: core.document, scope: ['Who she is, in brief.'] }],
    });
    expect((await call('wiki_revision', { action: 'apply', revision: t })).isError).toBe(false);
    expect((await readCore()).scope).toEqual(['Who she is, in brief.']);
  });

  it('the trial can be thrown away and cloned again (the bridge reopens it)', async () => {
    const before = trial.wiki()!;
    expect(trial.discard()).toBe(true);
    expect(trial.wiki()).toBeNull();
    await trial.clone(live, 'arkona');
    const after = trial.wiki()!;
    expect(after).not.toBe(before);
    expect(() => after.entity('arkona-trial', 'Ilyas Merrow')).toThrow();
  });
});
