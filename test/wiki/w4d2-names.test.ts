/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-return -- tool JSON */
/**
 * W4d.2 (ADR 0129): fewer false names, better candidates. From the first enrichment's feedback log:
 *
 * - BR-021: two names side by side (“told Alvina Su's name”) are two references, not one invented person;
 * - BR-017: a name with a possessive inside it keeps its apostrophe (“Tarihm's Honour”), matches with or without it,
 *   and is linked in the words as written;
 * - BR-002 and BR-010: a rank alone (“Lieutenant”), a document's label (“Biography”), a culture's or polity's adjective
 *   (“Tianluan”) and an Age are not offered; nor is part of a longer term (“Age Collapse” in “Third Age Collapse”);
 *   real new names still are;
 * - BR-001 and BR-009: the document's subject, then what it mentions, come first among the candidates (a shortened
 *   name: “Viceroy”, “Aurelia”), each with its type and why; the choice stays explicit;
 * - BR-016: a lookup by name never answers with an image whose title only begins with it.
 */
import { describe, expect, it } from 'vitest';
import type { ToolDeps } from '../../src/mcp/tools/shape.js';
import { wikiTools } from '../../src/mcp/tools/wiki.js';
import type { BlockContent, Inline } from '../../src/wiki/content.js';
import { namesIn, normName, type NameContext } from '../../src/wiki/checks/names.js';
import { Findings } from '../../src/wiki/checks/findings.js';
import type { WikiService } from '../../src/wiki/service.js';
import { NAMES_RECHECKED, runUpgrades } from '../../src/wiki/upgrades.js';
import { importTypedWiki, WIKI } from './helpers.js';

const t = (text: string): Inline => ({ type: 'text', text });
const m = (entity: string, words: string): Inline => ({ type: 'mention', entity, words });
const p = (...content: Inline[]): BlockContent => ({ type: 'paragraph', content });
const importer = { author: 'importer' };
const agent = { author: 'mcp:claude-desktop/writer' };

/** The recogniser with a made-up wiki: `known` names (exact), people's words (`people`: word → entity id). */
function names(text: string, o: Partial<NameContext> & { known?: string[] } = {}) {
  const known = (o.known ?? []).map(normName);
  return namesIn(p(t(text)), {
    inDictionary: (n) => known.includes(n),
    calendarWords: new Set(['isar', 'age', 'fourth']),
    ...o,
  }).map((h) => h.name);
}

describe('fewer false names', () => {
  it('FB-078: a possessive ends a given name before a place', () => {
    expect(
      names("During Mehrana's Binbir residence, she slept.", {
        knownAs: (t) => new Set(['Mehrana', 'Binbir'].includes(t) ? [1] : []),
      }),
    ).toEqual(['Mehrana', 'Binbir']);
  });
  it('BR-021: adjacent names of different people are two references; one name stays one', () => {
    const people: Record<string, number> = { alvina: 1, su: 2, lin: 2, keating: 1 };
    const knownAs = (raw: string) => {
      const id = people[normName(raw)];
      return new Set(id === undefined ? [] : [id]);
    };
    const sentence =
      'The source does not establish whether he told Alvina Su’s name in this particular reunion.';
    expect(names(sentence, { knownAs, withinName: () => false })).toEqual(['Alvina', 'Su']);
    // Without the dictionary's word, or when one entity's name holds both words, it stays one name.
    expect(names(sentence)).toEqual(['Alvina Su']);
    expect(names(sentence, { knownAs, withinName: () => true })).toEqual(['Alvina Su']);
    // Two words of one person (“Alvina Keating”) are that person's name, not two.
    expect(names('Later Elbert wrote to Alvina Keating.', { knownAs, withinName: () => false })).toEqual([
      'Elbert',
      'Alvina Keating',
    ]);
  });

  it('BR-017: a possessive ends a name, but one written into a name keeps its apostrophe', () => {
    expect(names('Kulu was rescued aboard Tarihm’s Honour off the coast.')).toEqual(['Tarihm’s Honour']);
    expect(names('Kulu was rescued aboard Tarihm’s Honour.', { known: ['Tarihm’s Honour'] })).toEqual([
      'Tarihm’s Honour',
    ]);
    // The words before the possessive already a name: it ends there (“Mehrana's Navy” is Mehrana, then Navy).
    expect(names('The fleet joined Mehrana’s Navy at dawn.', { known: ['Mehrana'] })).toEqual([
      'Mehrana',
      'Navy',
    ]);
    expect(names('She read Mehrana’s letters.')).toEqual(['Mehrana']);
  });

  it('BR-002: a rank alone, a document’s label and a culture’s adjective are not names; the person after a rank is', () => {
    expect(names('The report reached the Lieutenant and the Admiral before dawn.')).toEqual([]);
    expect(names('The orders went to Lieutenant Harrow at Duskcairn.')).toEqual(['Harrow', 'Duskcairn']);
    expect(names('See her Biography for the voyage.', { isDocumentLabel: (n) => n === 'biography' })).toEqual(
      [],
    );
    const isAdjective = (w: string, adjectival: boolean) =>
      normName(w) === 'auchendan' || (adjectival && normName(w) === 'tianluan');
    expect(names('She took a Tianluan frigate and an Auchendan pilot.', { isAdjective })).toEqual([]);
    // A demonym standing as a noun is still vocabulary; a polity's adjective standing alone is not judged one.
    expect(names('The pilot was an Auchendan.', { isAdjective })).toEqual([]);
    expect(names('The pilot was a Tianluan.', { isAdjective })).toEqual(['Tianluan']);
    // Real new names are still caught.
    expect(names('They crossed the Swanguard Sea to Duskcairn.', { isAdjective })).toEqual([
      'Swanguard Sea',
      'Duskcairn',
    ]);
  });

  it('BR-010: never part of a longer term; an Age is the calendar’s', () => {
    expect(names('It was lost in the Third Age Collapse.')).toEqual(['Third Age Collapse']);
    expect(names('Third Age Collapse records are few.')).toEqual([]);
    expect(names('It was built during the Third Age.')).toEqual([]);
    expect(names('Her ships joined the Fifth Shahrastan Fleet.')).toEqual(['Fifth Shahrastan Fleet']);
  });
});

function world() {
  const w = importTypedWiki();
  const r = w.edit(WIKI, importer, [
    { op: 'create_entity', ref: '$alvina', type: 'character', name: 'Alvina Keating' },
    { op: 'create_entity', ref: '$su', type: 'character', name: 'Lin Su' },
    { op: 'create_entity', ref: '$elbert', type: 'character', name: 'Elbert Vance' },
    { op: 'create_document', ref: '$ebio', entity: '$elbert', name: 'Biography' },
    {
      op: 'insert_block',
      document: '$ebio',
      content: p(
        t('He married '),
        m('$su', 'Lin Su'),
        t(' and later met '),
        m('$alvina', 'Alvina Keating'),
        t('.'),
      ),
    },
    { op: 'create_entity', ref: '$queen', type: 'character', name: 'Aurelia Auchenath' },
    { op: 'create_document', ref: '$qbio', entity: '$queen', name: 'Biography' },
    { op: 'create_entity', ref: '$aurelia', type: 'place', name: 'Aurelia' },
    { op: 'create_entity', ref: '$tianluo', type: 'polity', name: 'Tianluo' },
    { op: 'create_entity', ref: '$viceroy', type: 'artefact', name: 'HMS Viceroy' },
    { op: 'create_document', ref: '$vdoc', entity: '$viceroy', name: 'Vessel Profile' },
    { op: 'create_entity', ref: '$victory', type: 'artefact', name: 'HMS Victory' },
    { op: 'create_document', ref: '$vic', entity: '$victory', name: 'Vessel Profile' },
    {
      op: 'insert_block',
      document: '$vic',
      content: p(t('She sailed in company with '), m('$viceroy', 'HMS Viceroy'), t('.')),
    },
    { op: 'create_entity', ref: '$map', type: 'image', name: 'Arkona - Vague World Map' },
  ]).refs as Record<string, string>;
  return { w, r };
}

function preview(w: WikiService, ops: unknown[]) {
  const rev = w.openRevision(WIKI, agent);
  w.addOperations(rev, ops);
  return w.previewInWords(rev).result.names ?? [];
}

describe('names in a revision', () => {
  it('BR-021: “told Alvina Su’s name” asks about Alvina and Su, each offered its person first', () => {
    const { w, r } = world();
    const names = preview(w, [
      {
        op: 'insert_block',
        document: r.$ebio!,
        content: p(
          t('The source does not establish whether he told Alvina Su’s name in this particular reunion.'),
        ),
      },
    ]);
    expect(names.map((n) => n.name)).toEqual(['Alvina', 'Su']);
    expect(names[0]!.candidates[0]).toMatchObject({
      uid: r.$alvina,
      type: 'character',
      why: 'mentioned in this document',
    });
    expect(names[1]!.candidates[0]).toMatchObject({ uid: r.$su, why: 'mentioned in this document' });
  });

  it('BR-017: “Tarihm’s Honour” is resolved and linked as written, with the possessive or without it', () => {
    for (const asked of ['Tarihm’s Honour', 'Tarihm Honour']) {
      const { w, r } = world();
      const e = w.edit(WIKI, agent, [
        { op: 'create_entity', ref: '$ship', type: 'artefact', name: 'Tarihm’s Honour' },
        {
          op: 'insert_block',
          ref: '$b',
          document: r.$ebio!,
          content: p(t('Kulu was carried home aboard Tarihm’s Honour.')),
        },
        { op: 'resolve_name', name: asked, entity: '$ship' },
      ]);
      const content = JSON.parse(w.store.block(e.refs.$b!).content) as { content: Inline[] };
      expect(content.content.filter((i) => i.type === 'mention')).toEqual([
        { type: 'mention', entity: e.refs.$ship, words: 'Tarihm’s Honour' },
      ]);
      expect(w.revisions.revision(e.revision).state).toBe('verified');
    }
  });

  it('BR-002, BR-010: no rank, label, adjective or fragment is asked about; a real new name is', () => {
    const { w, r } = world();
    const names = preview(w, [
      {
        op: 'insert_block',
        document: r.$vic!,
        content: p(
          t(
            'In 3A 20 the Lieutenant reported to the Admiral; the Biography of her captain tells of a Tianluan frigate lost in the Third Age Collapse near Duskcairn.',
          ),
        ),
      },
    ]);
    expect(names.map((n) => n.name)).toEqual(['Third Age Collapse', 'Duskcairn']);
  });

  // FB-139 (issue #263, the owner's rule 5) changed this on purpose: only a person's or a life's page offers its subject
  // for a part of its name, so a ship's own profile no longer offers the ship for “Viceroy” (it did under BR-001). Where
  // another document mentions her, she is still offered for it.
  it('BR-001, as FB-139 amends it: a shortened name offers a ship where it is mentioned, not as its own page’s subject; still asked about', () => {
    const { w, r } = world();
    const ops = [
      { op: 'insert_block', document: r.$vdoc!, content: p(t('In 3A 20 the Viceroy was refitted.')) },
    ];
    const own = preview(w, ops);
    expect(own.map((n) => n.name)).toEqual(['Viceroy']);
    expect(own[0]!.candidates).toEqual([]);
    // In another ship's profile that mentions her: offered as mentioned there.
    const other = preview(w, [
      { op: 'insert_block', document: r.$vic!, content: p(t('In 3A 21 the Viceroy was lost.')) },
    ]);
    expect(other[0]!.candidates).toEqual([
      { uid: r.$viceroy, name: 'HMS Viceroy', type: 'artefact', why: 'mentioned in this document' },
    ]);
    // Never linked silently.
    expect(() => w.edit(WIKI, agent, ops)).toThrow(/Every named thing is its own entity.*“Viceroy”/s);
  });

  it('BR-009: the subject comes before a same-named entity of another type', () => {
    const { w, r } = world();
    const names = preview(w, [
      { op: 'insert_block', document: r.$qbio!, content: p(t('In 3A 30 the court of Aurelia was quiet.')) },
    ]);
    expect(names[0]!.candidates).toEqual([
      { uid: r.$queen, name: 'Aurelia Auchenath', type: 'character', why: 'the document’s subject' },
      { uid: r.$aurelia, name: 'Aurelia', type: 'place', why: 'same name' },
    ]);
  });
});

describe('the open name findings, once at start', () => {
  it('resolves those the recogniser no longer finds and keeps the real names', () => {
    const { w, r } = world();
    const b = w.store.block(
      w.edit(WIKI, importer, [
        {
          op: 'insert_block',
          ref: '$b',
          document: r.$vic!,
          content: p(t('Her captain, the Lieutenant, was lost in the Third Age Collapse near Duskcairn.')),
        },
      ]).refs.$b!,
    );
    const findings = new Findings(w.store);
    const raised = findings.reconcile(
      w.wiki(WIKI).id,
      null,
      { kinds: [], items: new Set() },
      ['Lieutenant', 'Age Collapse', 'Duskcairn'].map((name) => ({
        kind: 'unlinked_name' as const,
        key: `unlinked_name:${b.uid}:${normName(name)}`,
        entity: null,
        item: { kind: 'block' as const, id: b.id },
        text: `“${name}” is not linked to an entity.`,
        details: { name, norm: normName(name), block: b.uid, candidates: [] },
      })),
    ).raised;
    const [report] = runUpgrades(w, [NAMES_RECHECKED]);
    expect(report!.counts).toEqual({ checked: 3, resolved: 2 });
    expect(raised.map((f) => findings.finding(f.uid).state)).toEqual(['resolved', 'resolved', 'open']);
    // Once only.
    expect(runUpgrades(w, [NAMES_RECHECKED])).toEqual([]);
  });
});

const deps = {
  selector: { select: () => ({ ok: true, project: { id: 'p1', name: 'arkona', isDefault: true } }) },
  projects: { anyClient: () => undefined, agentDefault: () => ({ id: 'p1', name: 'arkona' }) },
} as unknown as ToolDeps;

async function call(svc: WikiService, name: string, args: Record<string, unknown>) {
  const tool = wikiTools(deps, () => svc).find((x) => x.name === name)!;
  const r = await tool.handler(tool.inputSchema.parse({ asOf: '5A 931', ...args }), {} as never);
  const text = (r.content[0] as { text: string }).text;
  return JSON.parse(text.split('\n')[0]!);
}

describe('BR-016: a lookup by name', () => {
  it('says no entity bears the name rather than answering with an image that begins with it', async () => {
    const { w, r } = world();
    const none = await call(w, 'wiki_entity', { entity: 'Arkona' });
    expect(none.entity).toBeUndefined();
    expect(none.matches).toEqual([]);
    expect(none.note).toMatch(/^No entity is named exactly “Arkona”/);
    expect(none.also).toEqual([expect.objectContaining({ entity: r.$map, type: 'image' })]);
    // The image by its title; and once a world entity exists, it is the answer and the image “also”.
    expect((await call(w, 'wiki_entity', { entity: 'Arkona - Vague World Map' })).entity).toBe(r.$map);
    const world2 = w.edit(WIKI, importer, [{ op: 'create_entity', ref: '$w', type: 'place', name: 'Arkona' }])
      .refs as Record<string, string>;
    const found = await call(w, 'wiki_entity', { entity: 'Arkona' });
    expect(found.entity).toBe(world2.$w);
    expect(found.also).toEqual([expect.objectContaining({ entity: r.$map })]);
  });
});
