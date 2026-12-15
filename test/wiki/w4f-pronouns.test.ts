/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call -- tool JSON */
/**
 * W4f (ADR 0135): pronouns, a dated fact of one life (src/wiki/pronouns.ts). The once-only pass gives the character
 * type of a wiki made before W4f the field (tested on the imported fixture world, its character type as it was), as
 * one revision by the import, and leaves a wiki that has it alone. The reader's page and `wiki_entity` follow what is
 * recorded, as of the date: "she/her" makes "she has", "her"; none recorded on a person makes "they have", "their";
 * any other type "it", "its". A value the owner adds gives its forms. The guide says to record them from the prose,
 * never to guess. Fixtures only.
 */
import { describe, expect, it } from 'vitest';
import type { McpToolProvider } from '../../src/mcp/server.js';
import type { ToolDeps } from '../../src/mcp/tools/shape.js';
import { WIKI_GUIDE, wikiWriteTools } from '../../src/mcp/tools/wiki-write.js';
import { wikiTools } from '../../src/mcp/tools/wiki.js';
import { runImport } from '../../src/wiki/import/importer.js';
import { BridgeReader } from '../../src/wiki/import/source.js';
import { pronounForms, PRONOUN_VALUES } from '../../src/wiki/pronouns.js';
import { entityPage, readDate } from '../../src/wiki/reader.js';
import { WikiService } from '../../src/wiki/service.js';
import type { TypeDefinition } from '../../src/wiki/types.js';
import { PRONOUNS, runUpgrades } from '../../src/wiki/upgrades.js';
import { buildFixture } from './import/fixture.js';
import { importTypedWiki, WIKI, yearOf } from './helpers.js';

const OWNER = { author: 'owner' };
const Y = 1250918; // 4A 611
const deps = {
  selector: { select: () => ({ ok: true, project: { id: 'p1', name: WIKI, isDefault: true } }) },
  projects: { anyClient: () => undefined, agentDefault: () => ({ id: 'p1', name: WIKI }) },
} as unknown as ToolDeps;

async function call(svc: WikiService, name: string, args: Record<string, unknown>) {
  const tools: McpToolProvider[] = [
    ...wikiTools(deps, () => svc, { mode: 'primary' }),
    ...wikiWriteTools(deps, () => svc, { mode: 'primary', sweepCap: () => 50 }),
  ];
  const tool = tools.find((t) => t.name === name)!;
  const r = await tool.handler(tool.inputSchema.parse(args), {} as never);
  const text = (r.content[0] as { text: string }).text;
  return { body: JSON.parse(text.split('\n')[0]!), text, isError: r.isError === true };
}

function world() {
  const w = importTypedWiki();
  const r = w.edit(WIKI, OWNER, [
    { op: 'create_entity', ref: '$m', type: 'character', name: 'Mehrana al-Khalid', firstLife: '$m1' },
    { op: 'create_entity', ref: '$t', type: 'character', name: 'Tarek Voss', firstLife: '$t1' },
    { op: 'create_entity', ref: '$arka', type: 'place', name: 'Arka' },
  ]);
  return { w, ...(r.refs as Record<'$m' | '$m1' | '$t' | '$t1' | '$arka', string>) };
}

const page = (w: WikiService, ref: string, asOf = '4A 700') =>
  entityPage(w, WIKI, ref, readDate(w, WIKI, asOf));

describe('the once-only pass', () => {
  it('gives a wiki imported before W4f the field, once, as a revision by the import; a wiki that has it is left alone', async () => {
    const f = buildFixture();
    const w = WikiService.open(':memory:');
    await runImport(w, new BridgeReader(f.db), f.world, { wiki: WIKI });
    const id = w.wiki(WIKI).id;
    // The character and incarnation types as they were before W4f: no pronouns.
    for (const key of ['character', 'incarnation']) {
      const def = w.store.typeDef(id, key)!;
      const was: TypeDefinition = { ...def, fields: def.fields.filter((x) => x.key !== 'pronouns') };
      w.store.defineType(id, key, was, true);
    }
    expect(w.store.typeDef(id, 'character')!.fields.some((x) => x.key === 'pronouns')).toBe(false);
    const facts = w.db.prepare('SELECT COUNT(*) AS n FROM facts').get();

    const ran = runUpgrades(w, [PRONOUNS]);
    expect(ran).toEqual([
      expect.objectContaining({ name: 'w4f-pronouns-field', counts: { wikis: 1, added: 1, had: 0 } }),
    ]);
    for (const key of ['character', 'incarnation'])
      expect(
        w.store.typeDef(id, key)!.fields.find((x) => x.key === 'pronouns'),
        key,
      ).toMatchObject({
        value: 'enum',
        values: [...PRONOUN_VALUES],
        level: 'incarnation',
        single: true,
        about: expect.stringContaining('where the prose consistently uses them'),
      });
    const rev = w.db
      .prepare<[], { author: string; summary: string }>(
        "SELECT author, summary FROM revisions WHERE summary LIKE 'Pronouns%'",
      )
      .all();
    expect(rev).toEqual([{ author: 'importer', summary: expect.stringContaining('(W4f, ADR 0135)') }]);
    // No fact is written: pronouns are recorded from the prose, never inferred.
    expect(w.db.prepare('SELECT COUNT(*) AS n FROM facts').get()).toEqual(facts);
    // Once only.
    expect(runUpgrades(w, [PRONOUNS])).toEqual([]);
    // A wiki made since has it from the starting types.
    const fresh = WikiService.open(':memory:');
    await runImport(fresh, new BridgeReader(buildFixture().db), f.world, { wiki: WIKI });
    expect(runUpgrades(fresh, [PRONOUNS])[0]!.counts).toEqual({ wikis: 1, added: 0, had: 1 });
    w.close();
    fresh.close();
  });
});

describe('the words that follow them', () => {
  it('reads she/her where recorded, they/their on a person with none, it/its on anything else', async () => {
    const { w, $m1 } = world();
    expect(page(w, 'Tarek Voss').pronouns).toMatchObject({
      value: null,
      subject: 'they',
      possessive: 'their',
      has: 'have',
    });
    expect(page(w, 'Arka').pronouns).toMatchObject({
      value: null,
      subject: 'it',
      possessive: 'its',
      has: 'has',
    });
    w.edit(WIKI, OWNER, [{ op: 'set_fact', subject: $m1, property: 'pronouns', value: { enum: 'she/her' } }]);
    expect(page(w, 'Mehrana al-Khalid').pronouns).toEqual({
      value: 'she/her',
      subject: 'she',
      object: 'her',
      possessive: 'her',
      has: 'has',
    });
    // The life's own page too.
    expect(page(w, $m1).pronouns.subject).toBe('she');
    // wiki_entity returns them; a person with none, null; a place, no pronouns at all.
    const me = await call(w, 'wiki_entity', { entity: 'Mehrana al-Khalid', asOf: '4A 700' });
    expect(me.body.pronouns).toBe('she/her');
    expect((await call(w, 'wiki_entity', { entity: 'Tarek Voss', asOf: '4A 700' })).body.pronouns).toBeNull();
    expect('pronouns' in (await call(w, 'wiki_entity', { entity: 'Arka', asOf: '4A 700' })).body).toBe(false);
  });

  it('follows the date: recorded from a year on, the page before it says their', async () => {
    const { w, $m1 } = world();
    w.edit(WIKI, OWNER, [
      { op: 'set_fact', subject: $m1, property: 'pronouns', value: { enum: 'she/her' }, start: yearOf(Y) },
    ]);
    expect(page(w, 'Mehrana al-Khalid', '4A 600').pronouns.possessive).toBe('their');
    expect(page(w, 'Mehrana al-Khalid', '4A 620').pronouns.possessive).toBe('her');
    expect(
      (await call(w, 'wiki_entity', { entity: 'Mehrana al-Khalid', asOf: '4A 600' })).body.pronouns,
    ).toBeNull();
  });

  it('takes a value the owner adds, with its forms; refuses one not in the vocabulary', () => {
    const { w, $t1 } = world();
    expect(() =>
      w.edit(WIKI, OWNER, [
        { op: 'set_fact', subject: $t1, property: 'pronouns', value: { enum: 'xe/xem/xyr' } },
      ]),
    ).toThrow(/“pronouns” is one of she\/her, he\/him, they\/them, it\/its/);
    w.edit(WIKI, OWNER, [
      { op: 'change_field', type: 'character', field: 'pronouns', addValues: ['xe/xem/xyr'] },
    ]);
    w.edit(WIKI, OWNER, [
      { op: 'set_fact', subject: $t1, property: 'pronouns', value: { enum: 'xe/xem/xyr' } },
    ]);
    expect(page(w, 'Tarek Voss').pronouns).toEqual({
      value: 'xe/xem/xyr',
      subject: 'xe',
      object: 'xem',
      possessive: 'xyr',
      has: 'has',
    });
    expect(pronounForms('he/him', true)).toMatchObject({ subject: 'he', object: 'him', possessive: 'his' });
    expect(pronounForms('it/its', true)).toMatchObject({ subject: 'it', possessive: 'its' });
  });
});

describe('the guide', () => {
  it('says to record pronouns from the prose, never to guess, in enrichment and the nightly sweep; the types topic shows the field', async () => {
    expect(WIKI_GUIDE.enrichment).toMatch(/pronouns.*where the prose consistently uses them.*never guess/);
    expect(WIKI_GUIDE.nightly).toMatch(/pronouns the prose consistently uses/);
    for (const t of ['enrichment', 'nightly'] as const) expect(WIKI_GUIDE[t]!.length).toBeLessThan(1600);
    const { w } = world();
    const g = await call(w, 'wiki_guide', { topic: 'types', type: 'character' });
    expect(g.body.types[0].fields.find((x: { field: string }) => x.field === 'pronouns')).toMatchObject({
      holds: 'one of a vocabulary',
      values: [...PRONOUN_VALUES],
      count: 'one at a time',
      belongsTo: 'one life',
      about: expect.stringContaining('never guess'),
    });
  });
});
