/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return -- tool JSON */
/**
 * TOOL-3 (the December audit of the agents' tools, finding T-3): `wiki_create` gives a character's name to the person
 * and to its first life, and a rename changed only the entity it was given, so the life went on bearing the old name.
 * Renaming a person from a date now renames the life certainly in force then, in the same revision, where the life's
 * open name is the very name ending on the person (and the other way, a current life's person). A life with a name of
 * its own is left alone, and the answer says so; so is a person with no life certainly in force, or more than one that
 * could be. A correction corrects the same words on the current life; a retrospective name is the person's only.
 */
import { describe, expect, it } from 'vitest';
import type { McpToolProvider } from '../../src/mcp/server.js';
import type { ToolDeps } from '../../src/mcp/tools/shape.js';
import { wikiTools } from '../../src/mcp/tools/wiki.js';
import { wikiWriteTools } from '../../src/mcp/tools/wiki-write.js';
import type { BlockContent, Inline } from '../../src/wiki/content.js';
import type { WikiService } from '../../src/wiki/service.js';
import { cleanTextDate } from '../../src/wiki/written-dates.js';
import { day, importTypedWiki, WIKI } from './helpers.js';

const AGENT = { author: 'mcp:claude-desktop/writer' };
const OWNER = { author: 'owner' };
const deps = {
  selector: { select: () => ({ ok: true, project: { id: 'p1', name: WIKI, isDefault: true } }) },
  projects: { anyClient: () => undefined, agentDefault: () => ({ id: 'p1', name: WIKI }) },
} as unknown as ToolDeps;
const CTX = { principal: { principalId: 'grant_1', profile: 'writer', label: 'Claude desktop' } } as never;

const t = (text: string): Inline => ({ type: 'text', text });
const m = (entity: string, words: string): Inline => ({ type: 'mention', entity, words });
const p = (...content: Inline[]): BlockContent => ({ type: 'paragraph', content });

type Name = { uid: string; text: string; start: string | null; end: string | null };
const namesOf = (w: WikiService, uid: string, property = 'name'): Name[] =>
  w.db
    .prepare<[string, string], Name>(
      `SELECT f.uid, f.value_text AS text, f.start_date AS start, f.end_date AS end FROM facts f
         JOIN entities e ON e.id = f.subject_id
        WHERE e.uid = ? AND f.property = ? AND f.deleted = 0 ORDER BY f.id`,
    )
    .all(uid, property);
const firstLife = (w: WikiService, person: string): string =>
  w.db
    .prepare<[string], { uid: string }>(
      'SELECT l.uid FROM entities l JOIN entities p ON p.id = l.person_id WHERE p.uid = ? AND l.deleted = 0 ORDER BY l.ordinal',
    )
    .get(person)!.uid;

function setup(o: { liveChecks?: boolean } = {}) {
  const w = importTypedWiki(1, { liveChecks: o.liveChecks ?? false });
  w.setPresent(WIKI, day(5410, 'jan', 1));
  const d = (text: string) => cleanTextDate(w.calendar(WIKI), text)!;
  const tools = new Map<string, McpToolProvider>(
    [
      ...wikiTools(deps, () => w, { mode: 'primary' }),
      ...wikiWriteTools(deps, () => w, { mode: 'primary' }),
    ].map((x) => [x.name, x]),
  );
  const call = async (name: string, args: Record<string, unknown>) => {
    const x = tools.get(name)!;
    const r = await x.handler(x.inputSchema.parse(args), CTX);
    const text = (r.content[0] as { text: string }).text;
    let body: any;
    try {
      body = JSON.parse(text.split('\n')[0]!);
    } catch {
      body = undefined;
    }
    return { isError: r.isError === true, text, body };
  };
  const create = async (name: string) => {
    const made = await call('wiki_create', { type: 'character', name });
    expect(made.isError, made.text).toBe(false);
    const person = Object.values(made.body.created as Record<string, string>).find(
      (u) => w.store.entity(u).person_id === null,
    )!;
    return { person, life: firstLife(w, person) };
  };
  return { w, d, call, create };
}

describe('TOOL-3: a rename reaches the life the name was borne in', () => {
  it('TOOL-3 a renamed person no longer bears the old name', async () => {
    const { w, d, call, create } = setup({ liveChecks: true });
    const { person, life } = await create('Maria Vale');
    const r = await call('wiki_rename', { entity: person, name: 'Koharu Senn', from: 'Isar 2nd, 4A 190' });
    expect(r.isError, r.text).toBe(false);
    expect(r.body.lifeNames).toEqual([
      expect.stringMatching(
        /life 1 \(e_\w+\) is renamed too, in the same revision: “Maria Vale” ends there and “Koharu Senn” begins\./,
      ),
    ]);
    // Both halves are one revision.
    const ops = w.operationsInWords(r.body.revision as string);
    expect(ops.join(' ')).toMatch(/renames .* “Koharu Senn” from a date/);

    // The life's names: the old one ends the day before, the new one begins on the day.
    expect(namesOf(w, life).map((n) => [n.text, n.end === null])).toEqual([
      ['Maria Vale', false],
      ['Koharu Senn', true],
    ]);
    expect(namesOf(w, life)[0]!.end).toEqual(namesOf(w, person)[0]!.end);
    for (const [date, name] of [
      ['Isar 1st, 4A 190', 'Maria Vale'],
      ['Isar 2nd, 4A 190', 'Koharu Senn'],
      ['4A 240', 'Koharu Senn'],
    ] as const) {
      for (const uid of [person, life])
        expect(
          w.asOf(WIKI, uid, d(date)).names.map((n) => n.name),
          `${uid} ${date}`,
        ).toEqual([name]);
      const e = await call('wiki_entity', { entity: person, asOf: date });
      expect(e.isError, e.text).toBe(false);
      expect(e.body.nameAsOf, date).toBe(name);
      expect(e.body.namesAsOf, date).toBeUndefined();
    }

    // The prose check now catches the old name used after it ended.
    const doc = w.edit(WIKI, AGENT, [
      { op: 'create_document', ref: '$doc', entity: person, name: 'Biography' },
    ]).refs.$doc!;
    const said = w.edit(WIKI, AGENT, [
      {
        op: 'insert_block',
        document: doc,
        content: p(
          t('In 4A 240 '),
          m(person, 'Koharu Senn'),
          t(' was called '),
          m(person, 'Maria Vale'),
          t('.'),
        ),
      },
    ]);
    expect((said.findings ?? []).map((f) => f.text)).toEqual([
      expect.stringMatching(/was called “Maria Vale” in 4A 240, a name not held then/),
    ]);
  });

  it('TOOL-3 a life with a name of its own keeps it', async () => {
    const { w, call, create } = setup();
    const { person, life } = await create('Maria Vale');
    const lifeName = namesOf(w, life)[0]!.uid;
    w.edit(WIKI, OWNER, [{ op: 'set_fact', fact: lifeName, value: { text: 'Mari of the Vale' } }]);
    const before = namesOf(w, life);
    const r = await call('wiki_rename', { entity: person, name: 'Koharu Senn', from: '4A 190' });
    expect(r.isError, r.text).toBe(false);
    expect(namesOf(w, life)).toEqual(before);
    expect(namesOf(w, person).map((n) => n.text)).toEqual(['Maria Vale', 'Koharu Senn']);
    expect(r.body.lifeNames).toEqual([
      expect.stringMatching(/life 1 \(e_\w+\) keeps its own name “Mari of the Vale”: only .* is renamed\./),
    ]);
  });

  it('TOOL-3 a name borne again in a later life is left alone', async () => {
    const { w, d, call } = setup();
    const r = w.edit(WIKI, OWNER, [
      {
        op: 'create_entity',
        ref: '$p',
        type: 'character',
        name: 'Aster Moon',
        firstLife: '$l1',
        nameStart: d('4A 1'),
      },
      { op: 'set_fact', subject: '$l1', property: 'born', value: { date: d('4A 1') } },
      { op: 'set_fact', subject: '$l1', property: 'died', value: { date: d('4A 50') } },
      {
        op: 'create_entity',
        ref: '$l2',
        type: 'incarnation',
        person: '$p',
        name: 'Aster Moon',
        nameStart: d('4A 80'),
      },
      { op: 'set_fact', subject: '$l2', property: 'born', value: { date: d('4A 80') } },
    ]).refs as Record<string, string>;
    // Life 1 bore the name until its end.
    const n1 = namesOf(w, r.$l1!)[0]!.uid;
    w.edit(WIKI, OWNER, [{ op: 'set_fact', fact: n1, end: d('4A 50') }]);
    const life1 = namesOf(w, r.$l1!);
    const out = await call('wiki_rename', { entity: r.$p!, name: 'Aster of the Moon', from: '4A 120' });
    expect(out.isError, out.text).toBe(false);
    expect(namesOf(w, r.$l1!)).toEqual(life1);
    expect(namesOf(w, r.$l2!).map((n) => [n.text, n.end === null])).toEqual([
      ['Aster Moon', false],
      ['Aster of the Moon', true],
    ]);

    // Two lives that could both be in force (no dates): the person only, and the answer says so.
    const two = w.edit(WIKI, OWNER, [
      { op: 'create_entity', ref: '$q', type: 'character', name: 'Ilse Varn', firstLife: '$m1' },
      { op: 'create_entity', ref: '$m2', type: 'incarnation', person: '$q', name: 'Ilse Varn' },
    ]).refs as Record<string, string>;
    const lives = [namesOf(w, two.$m1!), namesOf(w, two.$m2!)];
    const amb = await call('wiki_rename', { entity: two.$q!, name: 'Ilse Arden', from: '4A 120' });
    expect(amb.isError, amb.text).toBe(false);
    expect([namesOf(w, two.$m1!), namesOf(w, two.$m2!)]).toEqual(lives);
    expect(amb.body.lifeNames).toEqual([
      expect.stringMatching(
        /^More than one of Ilse Varn’s lives could be in force then .* so only Ilse Varn is renamed\./,
      ),
    ]);
  });

  it('TOOL-3 renaming the life in force renames its person; a retrospective name stays on the person', async () => {
    const { w, call, create } = setup();
    const { person, life } = await create('Maria Vale');
    const r = await call('wiki_rename', { entity: life, name: 'Koharu Senn', from: '4A 190' });
    expect(r.isError, r.text).toBe(false);
    expect(namesOf(w, person).map((n) => n.text)).toEqual(['Maria Vale', 'Koharu Senn']);
    expect(w.store.entity(person).display_name).toBe('Koharu Senn');
    const retro = await call('wiki_rename', {
      entity: person,
      name: 'Koharu the Elder',
      from: '4A 400',
      retrospective: true,
    });
    expect(retro.isError, retro.text).toBe(false);
    expect(namesOf(w, life).map((n) => n.text)).toEqual(['Maria Vale', 'Koharu Senn']);
    expect(retro.body.lifeNames).toBeUndefined();
  });

  it('TOOL-3 a correction reaches the life', async () => {
    const { w, call, create } = setup();
    const { person, life } = await create('Maria Vael');
    const before = namesOf(w, life);
    const r = await call('wiki_rename', { entity: person, name: 'Maria Vale', correction: true });
    expect(r.isError, r.text).toBe(false);
    expect(namesOf(w, person).map((n) => n.text)).toEqual(['Maria Vale']);
    expect(namesOf(w, life)).toEqual([{ ...before[0]!, text: 'Maria Vale' }]);
    expect(namesOf(w, life, 'alias')).toEqual([]);
    expect(r.body.lifeNames).toEqual([
      expect.stringMatching(/is corrected too: “Maria Vael” becomes “Maria Vale”/),
    ]);
    w.revert(WIKI, r.body.revision as string, OWNER);
    expect(namesOf(w, life)).toEqual(before);
  });

  it('TOOL-3 revert undoes both', async () => {
    const { w, d, call, create } = setup();
    const { person, life } = await create('Maria Vale');
    const before = [namesOf(w, person), namesOf(w, life)];
    // The preview lists both changes, and the answer says what happened to the life.
    const draft = w.openRevision(WIKI, AGENT);
    w.addOperations(draft, [
      { op: 'rename_entity', entity: person, name: 'Koharu Senn', start: d('4A 190') },
    ]);
    const preview = w.previewInWords(draft);
    const said = preview.changes.join('\n');
    for (const uid of [person, life]) expect(said, said).toContain(uid);
    expect(preview.result.lifeNames?.map((n) => n.words)).toEqual([expect.stringMatching(/is renamed too/)]);
    w.abandon(WIKI, draft);
    const r = await call('wiki_rename', { entity: person, name: 'Koharu Senn', from: '4A 190' });
    expect(r.isError, r.text).toBe(false);
    expect(namesOf(w, life).map((n) => n.text)).toEqual(['Maria Vale', 'Koharu Senn']);
    w.revert(WIKI, r.body.revision as string, OWNER);
    expect([namesOf(w, person), namesOf(w, life)]).toEqual(before);
    expect(w.store.entity(life).display_name).toBe('Maria Vale');
    expect(w.store.entity(person).display_name).toBe('Maria Vale');
  });
});
