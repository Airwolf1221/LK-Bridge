/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-explicit-any -- tool JSON */
/**
 * W3b.2 (ADR 0117; the owner's trial of W3b): exact names win. A lookup or a mention whose name is exactly one entity's
 * name (or, failing that, alias) resolves to it; entities whose names only begin with it (the image entities
 * “Soraya bint al-Noor - Portrait”, “Zhuang Fangyi - Imperial Regalia”), or that once had it, are listed as “also”,
 * never as an ambiguity. A lookup of an image by its full name still finds it. A placeholder alias is no name.
 * wiki_entity on a folded, merged or deleted uid says what became of it.
 */
import { describe, expect, it } from 'vitest';
import type { ToolDeps } from '../../src/mcp/tools/shape.js';
import { wikiTools } from '../../src/mcp/tools/wiki.js';
import { cleanTextDate } from '../../src/wiki/written-dates.js';
import type { WikiService } from '../../src/wiki/service.js';
import { importTypedWiki, WIKI } from './helpers.js';

const deps = {
  selector: { select: () => ({ ok: true, project: { id: 'p1', name: 'arkona', isDefault: true } }) },
  projects: { anyClient: () => undefined, agentDefault: () => ({ id: 'p1', name: 'arkona' }) },
} as unknown as ToolDeps;

async function call(svc: WikiService, name: string, args: Record<string, unknown>) {
  const t = wikiTools(deps, () => svc).find((x) => x.name === name)!;
  // The bare test wiki has no present: every read names its date.
  const r = await t.handler(t.inputSchema.parse({ asOf: '5A 931', ...args }), {} as never);
  const text = (r.content[0] as { text: string }).text;
  const body: any = JSON.parse(text.split('\n')[0]!);
  return { body, isError: r.isError === true };
}

function world() {
  const w = importTypedWiki(1, { liveChecks: false });
  const d = (text: string) => cleanTextDate(w.calendar(WIKI), text)!;
  const r = w.edit(WIKI, { author: 'importer' }, [
    { op: 'create_entity', ref: '$s', type: 'character', name: 'Soraya bint al-Noor' },
    // An image page once named after her (renamed in LegendKeeper), and one whose name only begins with hers.
    { op: 'create_entity', ref: '$i1', type: 'image', name: 'Soraya bint al-Noor' },
    { op: 'rename_entity', entity: '$i1', name: 'Soraya bint al-Noor - Court Portrait', start: d('5A 900') },
    { op: 'create_entity', ref: '$i2', type: 'image', name: 'Soraya bint al-Noor - Riding Habit' },
    { op: 'create_entity', ref: '$z', type: 'character', name: 'Zhuang Fangyi' },
    { op: 'create_entity', ref: '$zi', type: 'image', name: 'Zhuang Fangyi - Imperial Regalia' },
    { op: 'create_entity', ref: '$f', type: 'species', name: 'Foxians' },
    { op: 'set_fact', subject: '$f', property: 'alias', value: { text: 'Fox-folk' } },
    // Placeholder aliases (the import made these until W3b.2): no name at all.
    { op: 'create_entity', ref: '$a', type: 'polity', name: 'Salma Emirate' },
    { op: 'set_fact', subject: '$a', property: 'alias', value: { text: 'None established' } },
    { op: 'create_entity', ref: '$b', type: 'polity', name: 'Rashad Sultanate' },
    { op: 'set_fact', subject: '$b', property: 'alias', value: { text: 'None established' } },
  ]).refs as Record<string, string>;
  return { w, r };
}

describe('exact names win', () => {
  it('a mention by a person’s exact name is the person, not the image that once had or begins with it', () => {
    const { w, r } = world();
    expect(w.resolveMention(WIKI, 'Soraya bint al-Noor')).toBe(r.$s);
    expect(w.resolveMention(WIKI, 'Zhuang Fangyi')).toBe(r.$z);
    // An image by its full name still works.
    expect(w.resolveMention(WIKI, 'Soraya bint al-Noor - Riding Habit')).toBe(r.$i2);
    expect(w.resolveMention(WIKI, 'Zhuang Fangyi - Imperial Regalia')).toBe(r.$zi);
    // An alias when no entity has the name; a placeholder alias is no name.
    expect(w.resolveMention(WIKI, 'Fox-folk')).toBe(r.$f);
    expect(() => w.resolveMention(WIKI, 'None established')).toThrow(/No entity is or was called/);
  });

  it('wiki_entity: the exact name answers, the rest are “also”; the image by its full name', async () => {
    const { w, r } = world();
    const s = await call(w, 'wiki_entity', { entity: 'Soraya bint al-Noor' });
    expect(s.body.matches).toBeUndefined();
    expect(s.body.entity).toBe(r.$s);
    expect(s.body.also.map((a: any) => a.entity).sort()).toEqual([r.$i1, r.$i2].sort());
    const z = await call(w, 'wiki_entity', { entity: 'Zhuang Fangyi' });
    expect(z.body).toMatchObject({ entity: r.$z, also: [expect.objectContaining({ entity: r.$zi })] });
    const img = await call(w, 'wiki_entity', { entity: 'Zhuang Fangyi - Imperial Regalia' });
    expect(img.body.entity).toBe(r.$zi);
    expect(img.body.also).toBeUndefined();
    // Two entities whose current name it is are still an ambiguity.
    w.edit(WIKI, { author: 'importer' }, [{ op: 'create_entity', type: 'place', name: 'Zhuang Fangyi' }]);
    const two = await call(w, 'wiki_entity', { entity: 'Zhuang Fangyi' });
    expect(two.body.matches).toHaveLength(2);
    expect(two.body.also).toEqual([expect.objectContaining({ entity: r.$zi })]);
  });

  it('wiki_entity on a folded, merged or deleted uid says so', async () => {
    const { w } = world();
    const c = w.edit(WIKI, { author: 'owner' }, [
      { op: 'create_entity', ref: '$c', type: 'polity', name: 'Canthan' },
      { op: 'create_document', entity: '$c', name: 'Culture' },
      { op: 'create_entity', ref: '$x', type: 'polity', name: 'Canthan Culture - Foundations & Identity' },
      { op: 'create_document', entity: '$x', name: 'Culture' },
      { op: 'create_entity', ref: '$m', type: 'polity', name: 'Canthan Realm' },
      { op: 'create_entity', ref: '$g', type: 'polity', name: 'Old Canth' },
      { op: 'create_entity', ref: '$h', type: 'polity', name: 'Empty Shell' },
    ]).refs as Record<string, string>;
    const fold = w.edit(WIKI, { author: 'owner' }, [{ op: 'fold_entity', from: c.$x, into: c.$c }]);
    const merge = w.edit(WIKI, { author: 'owner' }, [{ op: 'merge_entities', from: c.$m, into: c.$c }]);
    const del = w.edit(WIKI, { author: 'owner' }, [{ op: 'delete_entity', entity: c.$g, redirect: c.$c }]);
    const gone = w.edit(WIKI, { author: 'owner' }, [{ op: 'delete_entity', entity: c.$h }]);
    const folded = await call(w, 'wiki_entity', { entity: c.$x });
    expect(folded.body.entity).toBe(c.$c);
    expect(folded.body.note).toBe(
      `Canthan Culture - Foundations & Identity (${c.$x}) was folded into Canthan by ${fold.revision}: its uid and addresses lead to Canthan (${c.$c}).`,
    );
    expect(folded.body.asked).toEqual({
      entity: c.$x,
      name: 'Canthan Culture - Foundations & Identity',
      was: 'folded',
      by: fold.revision,
    });
    expect((await call(w, 'wiki_entity', { entity: c.$m })).body.note).toMatch(
      new RegExp(`was merged into Canthan by ${merge.revision}`),
    );
    expect((await call(w, 'wiki_entity', { entity: c.$g })).body.note).toMatch(
      new RegExp(`was deleted by ${del.revision}; its uid redirects to Canthan`),
    );
    expect((await call(w, 'wiki_entity', { entity: c.$h })).body.note).toBe(
      `Empty Shell (${c.$h}) was deleted by ${gone.revision}.`,
    );
    expect((await call(w, 'wiki_entity', { entity: c.$c })).body.note).toBeUndefined();
  });
});
