/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return -- tool JSON */
/**
 * FB-133: a name that was never an in-world name (a LegendKeeper page-title label such as “Grimmlstahl - Fifth Age
 * Reclamation”, a typo) is corrected in place with `wiki_rename correction: true` (and the `rename_entity` operation's
 * `correction`): the current name fact takes the new words, keeping its uid, dates, nameKind and history; no date, no new
 * name, and the old words kept as neither a former name nor an alias. Revert restores them.
 */
import { describe, expect, it } from 'vitest';
import type { McpToolProvider } from '../../src/mcp/server.js';
import type { ToolDeps } from '../../src/mcp/tools/shape.js';
import { wikiTools } from '../../src/mcp/tools/wiki.js';
import { wikiWriteTools } from '../../src/mcp/tools/wiki-write.js';
import type { WikiService } from '../../src/wiki/service.js';
import { day, importTypedWiki, WIKI } from './helpers.js';

const AGENT = { author: 'mcp:claude-desktop/writer' };
const OWNER = { author: 'owner' };
const deps = {
  selector: { select: () => ({ ok: true, project: { id: 'p1', name: WIKI, isDefault: true } }) },
  projects: { anyClient: () => undefined, agentDefault: () => ({ id: 'p1', name: WIKI }) },
} as unknown as ToolDeps;
const CTX = { principal: { principalId: 'grant_1', profile: 'writer', label: 'Claude desktop' } } as never;

const LABEL = 'Grimmlstahl - Fifth Age Reclamation';
const NAME = 'Fifth Age Reclamation of Grimmlstahl';

const namesOf = (w: WikiService, uid: string, property = 'name') =>
  w.db
    .prepare<[string, string], { uid: string; text: string; start: string | null; end: string | null }>(
      `SELECT f.uid, f.value_text AS text, f.start_date AS start, f.end_date AS end FROM facts f
         JOIN entities e ON e.id = f.subject_id
        WHERE e.uid = ? AND f.property = ? AND f.deleted = 0 ORDER BY f.id`,
    )
    .all(uid, property);

function setup() {
  const w = importTypedWiki(1, { liveChecks: false });
  w.setPresent(WIKI, day(5410, 'jan', 1));
  const tools = new Map<string, McpToolProvider>(
    [
      ...wikiTools(deps, () => w, { mode: 'primary' }),
      ...wikiWriteTools(deps, () => w, { mode: 'primary' }),
    ].map((t) => [t.name, t]),
  );
  const call = async (name: string, args: Record<string, unknown>) => {
    const t = tools.get(name)!;
    const r = await t.handler(t.inputSchema.parse(args), CTX);
    const text = (r.content[0] as { text: string }).text;
    let body: any;
    try {
      body = JSON.parse(text.split('\n')[0]!);
    } catch {
      body = undefined;
    }
    return { isError: r.isError === true, text, body };
  };
  return { w, call };
}

describe('FB-133: correcting a name that was never a name', () => {
  it('FB-133 a page-title label is corrected without a date', async () => {
    const { w, call } = setup();
    const ev = w.edit(WIKI, AGENT, [{ op: 'create_entity', ref: '$e', type: 'event', name: LABEL }]).refs.$e!;
    const before = namesOf(w, ev);
    expect(before).toEqual([{ uid: expect.stringMatching(/^f_/), text: LABEL, start: null, end: null }]);

    const r = await call('wiki_rename', { entity: ev, name: NAME, correction: true });
    expect(r.isError, r.text).toBe(false);
    const rev = r.body.revision as string;

    // The same name fact, its dates unchanged; no former name and no alias.
    expect(namesOf(w, ev)).toEqual([{ uid: before[0]!.uid, text: NAME, start: null, end: null }]);
    expect(namesOf(w, ev, 'alias')).toEqual([]);
    expect(w.store.entity(ev).display_name).toBe(NAME);
    const e = await call('wiki_entity', { entity: NAME });
    expect(e.isError, e.text).toBe(false);
    expect(e.body.name).toBe(NAME);
    expect(e.body.names).toEqual([{ name: NAME }]);
    expect(JSON.stringify(e.body.names)).not.toContain(LABEL);
    expect(w.operationsInWords(rev).join(' ')).toMatch(
      /corrects the name of .* to “Fifth Age Reclamation of Grimmlstahl”/,
    );

    // Revert restores the old value, on the same fact.
    w.revert(WIKI, rev, OWNER);
    expect(namesOf(w, ev)).toEqual(before);
    expect(w.store.entity(ev).display_name).toBe(LABEL);
  });

  it('FB-133 correction with from, or retrospective, is refused; the operation likewise', async () => {
    const { w, call } = setup();
    const ev = w.edit(WIKI, AGENT, [{ op: 'create_entity', ref: '$e', type: 'event', name: LABEL }]).refs.$e!;
    const withFrom = await call('wiki_rename', { entity: ev, name: NAME, correction: true, from: '5A 931' });
    expect(withFrom.isError).toBe(true);
    expect(withFrom.text).toMatch(/correction changes the current name in place: give no from/);
    const retro = await call('wiki_rename', {
      entity: ev,
      name: NAME,
      correction: true,
      retrospective: true,
    });
    expect(retro.isError).toBe(true);
    expect(retro.text).toMatch(/no retrospective/);
    expect(() =>
      w.edit(WIKI, AGENT, [
        { op: 'rename_entity', entity: ev, name: NAME, correction: true, start: { kind: 'year', year: 931 } },
      ]),
    ).toThrow(/takes no from \(start\)/);
    expect(namesOf(w, ev).map((n) => n.text)).toEqual([LABEL]);

    // The operation on its own corrects in place, as the tool does.
    const rev = w.edit(WIKI, AGENT, [
      { op: 'rename_entity', entity: ev, name: NAME, correction: true },
    ]).revision;
    expect(rev).toMatch(/^r_/);
    expect(namesOf(w, ev).map((n) => n.text)).toEqual([NAME]);
  });

  // FB-144 (issue #270): an event's title is undated now, so this is a place's rename (an event's needs no from).
  it('FB-133 without correction and without from, a place’s rename is still refused with today’s message', async () => {
    const { w, call } = setup();
    const ev = w.edit(WIKI, AGENT, [{ op: 'create_entity', ref: '$e', type: 'place', name: LABEL }]).refs.$e!;
    const r = await call('wiki_rename', { entity: ev, name: NAME });
    expect(r.isError).toBe(true);
    expect(r.text).toContain('An entity’s new name needs from: when it begins, in the world’s calendar.');
    expect(namesOf(w, ev).map((n) => n.text)).toEqual([LABEL]);
  });

  it('FB-133 a person’s dated name corrected in place keeps its start date', async () => {
    const { w, call } = setup();
    const made = await call('wiki_create', { type: 'character', name: 'Ilyas Merrow' });
    expect(made.isError, made.text).toBe(false);
    const p = made.body.created['$ilyas-merrow'] as string;
    const typo = await call('wiki_rename', { entity: p, name: 'Ilyas the Eldre', from: '5A 931' });
    expect(typo.isError, typo.text).toBe(false);
    const dated = namesOf(w, p);
    expect(dated.map((n) => n.text)).toEqual(['Ilyas Merrow', 'Ilyas the Eldre']);
    expect(dated[1]!.start).not.toBeNull();

    const r = await call('wiki_rename', { entity: p, name: 'Ilyas the Elder', correction: true });
    expect(r.isError, r.text).toBe(false);
    const after = namesOf(w, p);
    expect(after).toEqual([dated[0], { ...dated[1]!, text: 'Ilyas the Elder' }]);
    const e = await call('wiki_entity', { entity: p });
    expect(e.body.name).toBe('Ilyas the Elder');
    expect(e.body.names.map((n: any) => n.name)).toEqual(['Ilyas Merrow', 'Ilyas the Elder']);
    expect(JSON.stringify(e.body.names)).not.toContain('Eldre');
  });
});
