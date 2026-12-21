/* eslint-disable @typescript-eslint/no-unsafe-member-access -- tool JSON */
/**
 * W4h.2 (ADR 0147, amendment 1): names and linking after the third round of agents.
 *
 * - FB-058: typographic variants are one character in every name lookup, and linking keeps the prose's own.
 * - FB-060: a call's names linked in place apply longest first; a short name swallowed by a longer one is reported.
 * - FB-064: linking in place keeps the words' marks, through Markdown and the editor's form; the once-only repair.
 * - FB-070: the change list names every mention change in a block.
 */
import { describe, expect, it } from 'vitest';
import type { BlockContent, Inline } from '../../src/wiki/content.js';
import { normalContent } from '../../src/wiki/content.js';
import { foldTypography, normName } from '../../src/wiki/checks/names.js';
import { blockMarkdown } from '../../src/wiki/markdown.js';
import { blocksToDoc, blocksToHtml, docToBlocks } from '../../src/wiki/schema.js';
import { canonical } from '../../src/wiki/store.js';
import { withoutMentionMarks } from '../../src/wiki/mention-marks.js';
import { MARKS_REPAIR_AUTHOR, MENTION_MARKS_REPAIRED, runUpgrades } from '../../src/wiki/upgrades.js';
import { importTypedWiki, WIKI } from './helpers.js';
import { call, IMPORT, toolsOf } from './w5a-tools.js';

const t = (text: string, ...marks: ('bold' | 'italic')[]): Inline =>
  marks.length ? { type: 'text', text, marks } : { type: 'text', text };
const p = (...content: Inline[]): BlockContent => ({ type: 'paragraph', content });
const agent = { author: 'mcp:claude-desktop/writer' };

function world() {
  const w = importTypedWiki();
  const r = w.edit(WIKI, IMPORT, [
    { op: 'create_entity', ref: '$ak', type: 'place', name: "Ak'thar" },
    { op: 'create_entity', ref: '$sh', type: 'place', name: 'Shi’ra Vale' },
    { op: 'create_entity', ref: '$k', type: 'event', name: 'Kurostahl - Fourth Age Unification Conflicts' },
    { op: 'create_entity', ref: '$rg', type: 'polity', name: 'Rangawan' },
    { op: 'create_entity', ref: '$rre', type: 'polity', name: 'restored Rangawan Empire' },
    { op: 'create_entity', ref: '$re', type: 'polity', name: 'Rangawan Empire' },
    { op: 'create_entity', ref: '$m', type: 'character', name: 'Mehrana al-Azraq', firstLife: '$m1' },
    { op: 'create_entity', ref: '$ay', type: 'character', name: 'Aydin al-Khalid', firstLife: '$ay1' },
    { op: 'set_fact', subject: '$ay', property: 'alias', value: { text: 'Aydin' } },
    { op: 'create_entity', ref: '$ta', type: 'character', name: 'Taraji al-Khalid', firstLife: '$ta1' },
    { op: 'set_fact', subject: '$ta', property: 'alias', value: { text: 'Taraji' } },
    { op: 'create_entity', ref: '$rey', type: 'character', name: 'Reyhan', firstLife: '$rey1' },
    { op: 'create_entity', ref: '$kb', type: 'artefact', name: 'Kurogane' },
    { op: 'create_entity', ref: '$ks', type: 'polity', name: 'Shogunate of Kurogane' },
    { op: 'create_entity', ref: '$st', type: 'place', name: 'Sternberg' },
    { op: 'create_document', ref: '$doc', entity: '$m', name: 'Character Art' },
  ]).refs as Record<string, string>;
  const put = (...content: Inline[]) =>
    w.edit(WIKI, IMPORT, [{ op: 'insert_block', ref: '$x', document: r.$doc!, content: p(...content) }]).refs
      .$x!;
  const content = (uid: string) => w.store.blockState(w.store.block(uid)).content;
  const link = (names: { name: string; entity: string; blocks: string[] }[]) =>
    w.edit(
      WIKI,
      agent,
      // As wiki_edit's names do: an entity given by name is resolved like a mention.
      names.map((n) => ({
        op: 'resolve_name',
        name: n.name,
        entity: n.entity.startsWith('e_') ? n.entity : w.resolveMention(WIKI, n.entity),
        blocks: n.blocks,
      })),
    );
  return { w, r, put, content, link };
}

describe('FB-058: typographic variants are one character in every name lookup', () => {
  it('the fold: apostrophes, dashes and fixed spaces', () => {
    expect(foldTypography('Ak’thar Akʼthar Ak′thar Ak‘thar')).toBe("Ak'thar Ak'thar Ak'thar Ak'thar");
    expect(foldTypography('A – B — C ‐ D')).toBe('A - B - C - D');
    expect(foldTypography('Shi’ra\u00a0Vale\u202fNorth')).toBe("Shi'ra Vale North");
    expect(normName('Ak’thar')).toBe(normName("Ak'thar"));
    expect(normName('Akʼthar')).toBe(normName("Ak'thar"));
  });

  it('lookup, curly against straight and straight against curly, and dashes and spaces', () => {
    const { w, r } = world();
    const ak = w.store.entity(r.$ak!).uid;
    const sh = w.store.entity(r.$sh!).uid;
    const k = w.store.entity(r.$k!).uid;
    expect(w.resolveMention(WIKI, 'Ak’thar')).toBe(ak);
    expect(w.resolveMention(WIKI, 'Akʼthar')).toBe(ak);
    expect(w.resolveMention(WIKI, "Shi'ra Vale")).toBe(sh);
    expect(w.resolveMention(WIKI, 'Shi’ra\u00a0Vale')).toBe(sh);
    expect(w.resolveMention(WIKI, 'Kurostahl – Fourth Age Unification Conflicts')).toBe(k);
    expect(w.matches(WIKI, 'Ak’thar').map((m) => [m.uid, m.how])).toEqual([[ak, 'exact']]);
    expect(w.matches(WIKI, "Shi'ra Vale").map((m) => [m.uid, m.how])).toEqual([[sh, 'exact']]);
  });

  it('the names check knows a name however its apostrophe is written', () => {
    const { w, r } = world();
    for (const written of ['Akʼthar', 'Ak’thar'])
      expect(() =>
        w.edit(WIKI, agent, [
          {
            op: 'insert_block',
            ref: '$b',
            document: r.$doc!,
            content: p(t(`Mehrana al-Azraq rode to ${written}.`)),
          },
          { op: 'resolve_name', name: 'Mehrana al-Azraq', entity: r.$m! },
        ]),
      ).toThrow(new RegExp(`“${written}” \\(b_\\w+; it may be Ak'thar e_`, 'u'));
  });

  it("linking “Ak’thar” in prose that writes it curly, to “Ak'thar”, works and keeps the prose’s character", () => {
    const { w, r, put, content, link } = world();
    const b = put(t('Allutet Towers were historically present across southern Vu, near Ak’thar.'));
    // The reported call: entity and name both written curly.
    link([{ name: 'Ak’thar', entity: 'Ak’thar', blocks: [b] }]);
    expect((content(b) as { content: Inline[] }).content).toContainEqual({
      type: 'mention',
      entity: w.store.entity(r.$ak!).uid,
      words: 'Ak’thar',
    });
    // Straight in the call, curly in the prose; and the other way round.
    const b2 = put(t('Beyond Ak’thar lies the sea.'));
    link([{ name: "Ak'thar", entity: "Ak'thar", blocks: [b2] }]);
    expect(JSON.stringify(content(b2))).toContain('"words":"Ak’thar"');
    const b3 = put(t("Pilgrims walk Shi'ra Vale each spring."));
    link([{ name: 'Shi’ra Vale', entity: 'Shi’ra Vale', blocks: [b3] }]);
    expect(JSON.stringify(content(b3))).toContain(`"words":"Shi'ra Vale"`);
  });
});

describe('FB-060: the names of one call apply longest first in each block', () => {
  it('the longer link takes its words; the shorter links only its other occurrences', () => {
    const { w, r, put, content, link } = world();
    const b = put(
      t('Foxian court ritual passed from the restored Rangawan Empire to every Rangawan shrine.'),
    );
    // Shorter first, as the filed call sent them.
    const e = link([
      { name: 'Rangawan', entity: r.$rg!, blocks: [b] },
      { name: 'restored Rangawan Empire', entity: r.$rre!, blocks: [b] },
    ]);
    const mentions = (content(b) as { content: Inline[] }).content.filter((i) => i.type === 'mention');
    expect(mentions).toEqual([
      { type: 'mention', entity: w.store.entity(r.$rre!).uid, words: 'restored Rangawan Empire' },
      { type: 'mention', entity: w.store.entity(r.$rg!).uid, words: 'Rangawan' },
    ]);
    expect(e.taken).toBeUndefined();
  });

  it('a name left with no occurrence for that reason is reported, never a refusal of the whole call', () => {
    const { w, r, put, content, link } = world();
    const b = put(t('The restored Rangawan Empire honoured the Kami.'));
    const other = put(t('Rangawan pilgrims came every year.'));
    const e = link([
      { name: 'Rangawan', entity: r.$rg!, blocks: [b, other] },
      { name: 'restored Rangawan Empire', entity: r.$rre!, blocks: [b] },
    ]);
    expect(e.taken).toEqual([{ name: 'Rangawan', block: b, by: 'restored Rangawan Empire' }]);
    expect(JSON.stringify(content(b))).toContain(`"entity":"${w.store.entity(r.$rre!).uid}"`);
    expect(JSON.stringify(content(other))).toContain(`"entity":"${w.store.entity(r.$rg!).uid}"`);
  });

  it('a refusal caused by an earlier name of the call names that operation', () => {
    const { r, put, link } = world();
    const b = put(t('The restored Rangawan Empire honoured the Kami.'));
    // “restored Rangawan” (longer) links first; “Rangawan Empire” overlaps it without lying inside it.
    expect(() =>
      link([
        { name: 'Rangawan Empire', entity: r.$re!, blocks: [b] },
        { name: 'restored Rangawan', entity: r.$rre!, blocks: [b] },
      ]),
    ).toThrow(
      /“Rangawan Empire” is not in the plain words of .*an earlier name of this call linked words there first: operation 2 \(resolve_name “restored Rangawan”\)/u,
    );
  });
});

describe('FB-064: linking in place keeps the words’ marks', () => {
  it('the filed cases: start, middle, end and the whole of a bold run', () => {
    const { w, r, put, content, link } = world();
    const uid = (x: string) => w.store.entity(x).uid;
    const start = put(t('Aydin gave Mehrana the ensemble permanently', 'bold'), t('.'));
    const whole = put(t('In the revised relationship, Yasmin courts '), t('Taraji', 'bold'), t('.'));
    const middle = put(t('The black ensemble is for '), t('both Aydin and Reyhan', 'bold'), t('.'));
    const end = put(t('Dilara has affection for his beloved '), t('Mehrana al-Azraq', 'bold'), t('.'));
    link([
      { name: 'Aydin', entity: r.$ay!, blocks: [start, middle] },
      { name: 'Taraji', entity: r.$ta!, blocks: [whole] },
      { name: 'Reyhan', entity: r.$rey!, blocks: [middle] },
      { name: 'Mehrana al-Azraq', entity: r.$m!, blocks: [end] },
    ]);
    expect(content(start)).toEqual(
      p(
        { type: 'mention', entity: uid(r.$ay!), words: 'Aydin', marks: ['bold'] },
        t(' gave Mehrana the ensemble permanently', 'bold'),
        t('.'),
      ),
    );
    expect(content(whole)).toEqual(
      p(
        t('In the revised relationship, Yasmin courts '),
        { type: 'mention', entity: uid(r.$ta!), words: 'Taraji', marks: ['bold'] },
        t('.'),
      ),
    );
    expect(content(middle)).toEqual(
      p(
        t('The black ensemble is for '),
        t('both ', 'bold'),
        { type: 'mention', entity: uid(r.$ay!), words: 'Aydin', marks: ['bold'] },
        t(' and ', 'bold'),
        { type: 'mention', entity: uid(r.$rey!), words: 'Reyhan', marks: ['bold'] },
        t('.'),
      ),
    );
    expect(content(end)).toEqual(
      p(
        t('Dilara has affection for his beloved '),
        { type: 'mention', entity: uid(r.$m!), words: 'Mehrana al-Azraq', marks: ['bold'] },
        t('.'),
      ),
    );
  });

  it('a name across marks carries only the marks all its words had', () => {
    const { put, content, link, r } = world();
    const b = put(t('Mehrana '), t('al-Azraq', 'bold'), t(' wept.'));
    link([{ name: 'Mehrana al-Azraq', entity: r.$m!, blocks: [b] }]);
    const m = (content(b) as { content: Inline[] }).content.find((i) => i.type === 'mention')!;
    expect(m).not.toHaveProperty('marks');
  });

  it('round trips through Markdown and the editor’s form', () => {
    const { w, r, put, content, link } = world();
    const blocks = [
      put(t('Aydin gave Mehrana the ensemble permanently', 'bold'), t('.')),
      put(t('Yasmin courts '), t('Taraji', 'bold', 'italic'), t(' smiles.')),
      put(t('for '), t('both Aydin and Reyhan', 'bold'), t('.')),
    ];
    link([
      { name: 'Aydin', entity: r.$ay!, blocks: [blocks[0]!, blocks[2]!] },
      { name: 'Taraji', entity: r.$ta!, blocks: [blocks[1]!] },
    ]);
    const ctx = w.markdownContext(WIKI);
    const doc = w.store.document(r.$doc!).uid;
    for (const b of blocks) {
      const c = content(b);
      const md = blockMarkdown({ uid: b, content: c }, ctx);
      expect(md.exact, md.markdown).toBe(true);
      // Read back through an edit: the Markdown says what the block already says.
      expect(w.planMarkdown(WIKI, { document: doc, markdown: md.markdown }).ops).toEqual([]);
      // The editor's form.
      const back = docToBlocks(blocksToDoc([{ uid: b, content: c }]));
      expect(canonical(normalContent(back[0]!.content))).toBe(canonical(normalContent(c)));
    }
    // The reader's HTML: the marks wrap the mention.
    expect(blocksToHtml([{ uid: blocks[1]!, content: content(blocks[1]!) }])).toMatch(
      /<strong><em><a class="wiki-mention" data-entity="e_\w+"[^>]*>Taraji<\/a><\/em><\/strong>/u,
    );
    expect(blockMarkdown({ uid: blocks[0]!, content: content(blocks[0]!) }, ctx).markdown).toContain(
      '**[[Aydin al-Khalid|Aydin]] gave Mehrana the ensemble permanently**',
    );
  });
});

describe('FB-064: the once-only repair (w4h-mention-marks-repaired)', () => {
  /** A names-with-blocks revision as it was stored before W4h: the mentions' marks taken off. */
  function asBeforeW4h(w: ReturnType<typeof world>['w'], revision: string) {
    const rev = w.db
      .prepare<[string], { id: number }>('SELECT id FROM revisions WHERE uid = ?')
      .get(revision)!;
    for (const c of w.db
      .prepare<[number], { id: number; item_id: number; after: string }>(
        "SELECT id, item_id, after FROM changes WHERE revision_id = ? AND item_kind = 'block'",
      )
      .all(rev.id)) {
      const after = JSON.parse(c.after) as { content: BlockContent };
      const stripped = { ...after, content: withoutMentionMarks(after.content) };
      w.db.prepare('UPDATE changes SET after = ? WHERE id = ?').run(JSON.stringify(stripped), c.id);
      w.db
        .prepare('UPDATE blocks SET content = ? WHERE id = ?')
        .run(JSON.stringify(stripped.content), c.item_id);
    }
  }

  it('puts back exactly what one revision dropped, leaves a block changed since, and runs once', () => {
    const { w, r, put, content, link } = world();
    const a = put(t('Dilara has affection for his beloved '), t('Mehrana al-Azraq', 'bold'), t('.'));
    const b = put(t('Aydin gave Mehrana the ensemble permanently', 'bold'), t('.'));
    const c = put(t('Ayame’s reign: '), t('Taraji', 'bold'), t(' and the court.'));
    const plain = put(t('Mehrana al-Azraq smiled.'));
    const e = link([
      { name: 'Mehrana al-Azraq', entity: r.$m!, blocks: [a, plain] },
      { name: 'Aydin', entity: r.$ay!, blocks: [b] },
      { name: 'Taraji', entity: r.$ta!, blocks: [c] },
    ]);
    const kept = { a: content(a), b: content(b) };
    asBeforeW4h(w, e.revision);
    expect(canonical(content(a))).not.toBe(canonical(kept.a));
    // c changes again after the revision.
    w.edit(WIKI, agent, [
      {
        op: 'edit_block',
        block: c,
        content: {
          ...(content(c) as object),
          content: [...(content(c) as { content: Inline[] }).content, t(' Later words.')],
        } as BlockContent,
      },
    ]);
    const [report] = runUpgrades(w, [MENTION_MARKS_REPAIRED]);
    expect(report!.counts).toMatchObject({ revisions: 1, blocks: 2, mentions: 2, repairRevisions: 1 });
    expect((report!.counts.notExact as string[]).join()).toMatch(
      new RegExp(`${c} \\(${e.revision}\\): changed since`),
    );
    expect(content(a)).toEqual(kept.a);
    expect(content(b)).toEqual(kept.b);
    const fix = w.db
      .prepare<[string], { uid: string; housekeeping: number; state: string }>(
        'SELECT uid, housekeeping, state FROM revisions WHERE author = ? ORDER BY id DESC LIMIT 1',
      )
      .get(MARKS_REPAIR_AUTHOR)!;
    expect(fix.housekeeping).toBe(1);
    expect(['applied', 'verified']).toContain(fix.state);
    // On Review, as formatting; revertible.
    expect(w.revisionInWords(fix.uid).changes).toEqual(
      expect.arrayContaining([expect.stringMatching(/formatting of/u)]),
    );
    w.revert(WIKI, fix.uid, { author: 'owner' });
    expect(canonical(content(a))).toBe(canonical(withoutMentionMarks(kept.a)));
    expect(runUpgrades(w, [MENTION_MARKS_REPAIRED])).toEqual([]);
  });
});

describe('FB-070: the change list names every mention change in a block', () => {
  it('FB-070: wiki_revision shows prose edits alongside links, re-pointing and unlinks', async () => {
    const { w, r, put } = world();
    const tools = toolsOf(w);
    const bay: Inline = { type: 'mention', entity: w.store.entity(r.$st!).uid, words: 'Bay' };
    const other = { ...bay, entity: w.store.entity(r.$sh!).uid };
    const block = put(t('Visit Bay.'));
    const where = `in “Character Art” (${block})`;
    const show = async (...content: Inline[]) => {
      const { revision } = w.edit(WIKI, IMPORT, [{ op: 'edit_block', block, content: p(...content) }]);
      const result = await call(tools, 'wiki_revision', { action: 'show', revision });
      expect(result.isError, result.text).toBe(false);
      return result.body.changes as string[];
    };

    expect(await show(t('Leave '), bay, t('.'))).toEqual([
      `${where}: [-Visit-]{+Leave+} Bay.; links 1 name ${where}: “Bay”`,
    ]);
    expect(await show(t('Enter '), other, t('.'))).toEqual([
      `${where}: [-Leave-]{+Enter+} Bay.; re-points 1 mention ${where} to Shi’ra Vale`,
    ]);
    expect(await show(t('Visit Bay.'))).toEqual([
      `${where}: [-Enter-]{+Visit+} Bay.; unlinks 1 mention ${where}: “Bay”`,
    ]);
    expect(await show(t('Visit Bay.', 'bold'))).toEqual([`formatting of ${block} in “Character Art”`]);
  });

  it('FB-070: counts repeated identical mentions once per changed occurrence', () => {
    const { w, r, put } = world();
    const bay: Inline = { type: 'mention', entity: w.store.entity(r.$st!).uid, words: 'Bay' };
    const block = put(t('Visit '), bay, t(' and Bay.'));
    const edit = (verb: string) =>
      w.edit(WIKI, IMPORT, [{ op: 'edit_block', block, content: p(t(verb), bay, t(' and '), bay, t('.')) }]);
    const where = `in “Character Art” (${block})`;
    expect(w.revisionInWords(edit('Leave ').revision).changes).toEqual([
      `${where}: [-Visit-]{+Leave+} Bay and Bay.; links 1 name ${where}: “Bay”`,
    ]);
    expect(w.revisionInWords(edit('Enter ').revision).changes).toEqual([
      `${where}: [-Leave-]{+Enter+} Bay and Bay.`,
    ]);
  });

  it('a new link and a re-pointed mention in one block are both listed; a removed one too', () => {
    const { w, r, put } = world();
    const uid = (x: string) => w.store.entity(x).uid;
    const b = put(
      t('The Volkbirn Diplomatic Union recognised '),
      { type: 'mention', entity: uid(r.$kb!), words: 'Kurogane' },
      t(' and Sternberg.'),
    );
    const e = w.edit(WIKI, agent, [
      {
        op: 'edit_block',
        block: b,
        content: p(
          t('The Volkbirn Diplomatic Union recognised '),
          { type: 'mention', entity: uid(r.$ks!), words: 'Kurogane' },
          t(' and '),
          { type: 'mention', entity: uid(r.$st!), words: 'Sternberg' },
          t('.'),
        ),
      },
    ]);
    const words = w.revisionInWords(e.revision).changes;
    expect(words.join('\n')).toMatch(
      /links 1 name in “Character Art” \(b_\w+\): “Sternberg”; re-points 1 mention in “Character Art” \(b_\w+\) to Shogunate of Kurogane/u,
    );
    const e2 = w.edit(WIKI, agent, [
      {
        op: 'edit_block',
        block: b,
        content: p(
          t('The Volkbirn Diplomatic Union recognised '),
          { type: 'mention', entity: uid(r.$ks!), words: 'Kurogane' },
          t(' and Sternberg.'),
        ),
      },
      { op: 'resolve_name', name: 'Sternberg', notEntity: 'the family here, not the town' },
    ]);
    expect(w.revisionInWords(e2.revision).changes.join('\n')).toMatch(
      /unlinks 1 mention in “Character Art” \(b_\w+\): “Sternberg”/u,
    );
  });
});

describe('the tools: wiki_entity and wiki_edit', () => {
  it('FB-058: wiki_entity finds a name written curly or straight, and with either dash', async () => {
    const { w } = world();
    const tools = toolsOf(w);
    for (const name of ["Ak'thar", 'Ak’thar', 'Akʼthar', "Shi'ra Vale", 'Shi’ra Vale']) {
      const r = await call(tools, 'wiki_entity', { entity: name, asOf: '4A 50' });
      expect(r.isError, `${name}: ${r.text}`).toBe(false);
      expect(foldTypography(r.body.name as string)).toBe(foldTypography(name));
    }
    const k = await call(tools, 'wiki_entity', {
      entity: 'Kurostahl – Fourth Age Unification Conflicts',
      asOf: '4A 50',
    });
    expect(k.isError, k.text).toBe(false);
    expect(k.body.name).toBe('Kurostahl - Fourth Age Unification Conflicts');
  });

  it('FB-066: wiki_edit with names and no Markdown links them; Markdown that changes nothing keeps the names', async () => {
    const { w, r, put, content } = world();
    const tools = toolsOf(w);
    const doc = w.store.document(r.$doc!).uid;
    const b = put(t('Mehrana al-Azraq crossed to Ak’thar.'));
    const only = await call(tools, 'wiki_edit', {
      document: doc,
      names: [{ name: "Ak'thar", entity: "Ak'thar", blocks: [b] }],
    });
    expect(only.isError, only.text).toBe(false);
    expect(only.body.note).toMatch(/only the names were applied/u);
    expect(JSON.stringify(content(b))).toContain('"words":"Ak’thar"');

    // The Markdown as read, unchanged, with a name: the name is still applied.
    const b2 = put(t('Mehrana al-Azraq wept.'));
    const md = blockMarkdown({ uid: b2, content: content(b2) }, w.markdownContext(WIKI)).markdown;
    const same = await call(tools, 'wiki_edit', {
      document: doc,
      markdown: md,
      names: [{ name: 'Mehrana al-Azraq', entity: w.store.entity(r.$m!).uid, blocks: [b2] }],
    });
    expect(same.isError, same.text).toBe(false);
    expect(same.body.note).toMatch(/the names were applied/u);
    expect(JSON.stringify(content(b2))).toContain('"words":"Mehrana al-Azraq"');

    // With neither, refused as before.
    const none = await call(tools, 'wiki_edit', { document: doc });
    expect(none.isError).toBe(true);
    expect(none.text).toMatch(/Give markdown/u);
  });

  it('FB-060: the call’s report says which name was taken by a longer one', async () => {
    const { w, r: refs, put } = world();
    const tools = toolsOf(w);
    const b = put(t('The restored Rangawan Empire rose.'));
    const r = await call(tools, 'wiki_edit', {
      document: w.store.document(refs.$doc!).uid,
      names: [
        { name: 'Rangawan Empire', entity: 'Rangawan Empire', blocks: [b] },
        { name: 'restored Rangawan Empire', entity: 'restored Rangawan Empire', blocks: [b] },
      ],
    });
    expect(r.isError, r.text).toBe(false);
    expect(r.body.namesTaken).toEqual([
      expect.stringMatching(
        /^“Rangawan Empire” in b_\w+: taken by “restored Rangawan Empire” in the same call$/u,
      ),
    ]);
  });
});
