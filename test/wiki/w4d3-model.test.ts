/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment -- tool JSON */
/**
 * W4d.3 (ADR 0130): the owner's model additions and schema discovery.
 *
 * - 11 (BR-003): ships are vessels, a type defined the way types are (an upgrade, once), with dated facts; an entity
 *   made as the wrong type is retyped by a revertible operation that moves the fields it can and refuses in words where
 *   it cannot.
 * - 12 (BR-020): a death may have an end (a resuscitation); a life ends at its last death without one.
 * - 13 (BR-022): a retrospective name is never a name lived under, and never "begins after death".
 * - 14 (BR-007, BR-008): wiki_guide topic types lists each type's fields from the wiki; refusals name what is allowed.
 * - 15 (BR-005, BR-006): an empty document takes an insert at its start; bridge_info says LegendKeeper's state apart
 *   from the wiki's.
 */
import { describe, expect, it } from 'vitest';
import type { McpToolProvider } from '../../src/mcp/server.js';
import { wikiAndLegendKeeper } from '../../src/mcp/tools/bridge.js';
import type { ToolDeps } from '../../src/mcp/tools/shape.js';
import { wikiTools } from '../../src/mcp/tools/wiki.js';
import { wikiWriteTools } from '../../src/mcp/tools/wiki-write.js';
import { entityPage, readDate } from '../../src/wiki/reader.js';
import type { BlockContent, Inline } from '../../src/wiki/content.js';
import { cleanTextDate } from '../../src/wiki/import/dates.js';
import type { TypeGuide } from '../../src/wiki/schema-guide.js';
import type { WikiService } from '../../src/wiki/service.js';
import { runUpgrades, VESSEL_TYPE } from '../../src/wiki/upgrades.js';
import { freshWiki, importTypedWiki, WIKI } from './helpers.js';

const t = (text: string): Inline => ({ type: 'text', text });
const p = (...content: Inline[]): BlockContent => ({ type: 'paragraph', content });
const AGENT = { author: 'mcp:Claude desktop/writer' };
const IMPORT = { author: 'importer' };

const deps = {
  selector: { select: () => ({ ok: true, project: { id: 'p1', name: WIKI, isDefault: true } }) },
  projects: { anyClient: () => undefined, agentDefault: () => ({ id: 'p1', name: WIKI }) },
} as unknown as ToolDeps;
const CTX = { principal: { principalId: 'grant_1', profile: 'writer', label: 'Claude desktop' } } as never;

function toolsOf(svc: WikiService): Map<string, McpToolProvider> {
  return new Map(
    [
      ...wikiTools(
        deps,
        () => svc,
        () => null,
        { mode: 'primary' },
      ),
      ...wikiWriteTools(
        deps,
        () => svc,
        () => null,
        { mode: 'primary', sweepCap: () => 50 },
      ),
    ].map((x) => [x.name, x]),
  );
}

async function call(tools: Map<string, McpToolProvider>, name: string, args: Record<string, unknown>) {
  const tool = tools.get(name)!;
  const r = await tool.handler(tool.inputSchema.parse(args), CTX);
  const text = (r.content[0] as { text: string }).text;
  return { body: JSON.parse(text.split('\n')[0]!), text, isError: r.isError === true };
}

function world() {
  const w = importTypedWiki();
  const d = (text: string) => cleanTextDate(w.calendar(WIKI), text)!;
  const r = w.edit(WIKI, IMPORT, [
    { op: 'create_entity', ref: '$cap', type: 'character', name: 'Elbert Vance', firstLife: '$cap1' },
    { op: 'create_entity', ref: '$port', type: 'place', name: 'Qianshi' },
    { op: 'create_entity', ref: '$navy', type: 'institution', name: 'Auchendan Admiralty' },
    { op: 'create_entity', ref: '$polity', type: 'polity', name: 'Tianluo' },
  ]).refs as Record<string, string>;
  return { w, d, r };
}

describe('11. vessels', () => {
  it('the upgrade defines the vessel type once, approved, where a wiki lacks it', () => {
    const w = freshWiki();
    expect(w.store.typeDef(w.wiki(WIKI).id, 'vessel')).toBeNull();
    const [report] = runUpgrades(w, [VESSEL_TYPE]);
    expect(report!.counts).toEqual({ wikis: 1, defined: 1 });
    const row = w.db
      .prepare<[], { approved: number }>("SELECT approved FROM types WHERE key = 'vessel'")
      .get();
    expect(row!.approved).toBe(1);
    expect(runUpgrades(w, [VESSEL_TYPE])).toEqual([]);
    // An imported wiki made before W4d.3 (no vessel type): the same, and its data untouched.
    const old = importTypedWiki();
    old.db.prepare("DELETE FROM types WHERE key = 'vessel'").run();
    const before = old.db.prepare('SELECT COUNT(*) AS n FROM entities').get();
    expect(runUpgrades(old, [VESSEL_TYPE])[0]!.counts).toEqual({ wikis: 1, defined: 1 });
    expect(old.db.prepare('SELECT COUNT(*) AS n FROM entities').get()).toEqual(before);
  });

  it('a vessel’s facts are dated where they change, and refused in words when they do not fit', () => {
    const { w, d, r } = world();
    const v = w.edit(WIKI, AGENT, [
      { op: 'create_entity', ref: '$v', type: 'vessel', name: 'Victory' },
      { op: 'set_fact', subject: '$v', property: 'class', value: { text: 'first-rate ship of the line' } },
      { op: 'set_fact', subject: '$v', property: 'armament', value: { text: '104 guns' }, end: d('3A 20') },
      { op: 'set_fact', subject: '$v', property: 'armament', value: { text: '98 guns' }, start: d('3A 20') },
      {
        op: 'set_fact',
        subject: '$v',
        property: 'commander',
        value: { entity: r.$cap1! },
        start: d('3A 10'),
      },
      {
        op: 'set_fact',
        subject: '$v',
        property: 'home_port',
        value: { entity: r.$port! },
        start: d('3A 12'),
      },
      { op: 'set_fact', subject: '$v', property: 'operator', value: { entity: r.$navy! } },
      {
        op: 'set_fact',
        subject: '$v',
        property: 'service_status',
        value: { enum: 'in service' },
        start: d('3A 10'),
      },
    ]);
    expect(w.revisions.revision(v.revision).state).toBe('verified');
    const at = w.asOf(WIKI, v.refs.$v!, d('3A 15'));
    expect(at.facts.filter((f) => f.truth === 'true').map((f) => f.property)).toEqual(
      expect.arrayContaining(['armament', 'commander', 'home_port', 'operator', 'service_status']),
    );
    expect(() =>
      w.edit(WIKI, AGENT, [
        { op: 'set_fact', subject: v.refs.$v!, property: 'service_status', value: { enum: 'sunk' } },
      ]),
    ).toThrow(/“service_status” is one of building, in service, in reserve, laid up/);
    expect(() =>
      w.edit(WIKI, AGENT, [
        { op: 'set_fact', subject: v.refs.$v!, property: 'home_port', value: { entity: r.$polity! } },
      ]),
    ).toThrow(/“home_port” points at a place, not a polity/);
  });

  it('retype: an equipment entity becomes a vessel, revertible', () => {
    const { w } = world();
    const e = w.edit(WIKI, IMPORT, [
      { op: 'create_entity', ref: '$s', type: 'equipment', name: 'Tarihm’s Honour' },
      { op: 'set_fact', subject: '$s', property: 'alias', value: { text: 'the Honour' } },
    ]).refs as Record<string, string>;
    const rt = w.edit(WIKI, AGENT, [{ op: 'retype', entity: e.$s!, type: 'vessel' }]);
    expect(w.store.entity(e.$s!).type_key).toBe('vessel');
    expect(w.revisions.revision(rt.revision).state).toBe('verified');
    w.revert(WIKI, rt.revision, AGENT);
    expect(w.store.entity(e.$s!).type_key).toBe('equipment');
  });

  it('retype moves a field it is told to, and refuses in words what fits nowhere; nothing is changed then', () => {
    const { w, r } = world();
    const e = w.edit(WIKI, IMPORT, [
      { op: 'create_entity', ref: '$s', type: 'artefact', name: 'HMS Viceroy' },
      { op: 'set_fact', ref: '$h', subject: '$s', property: 'held_by', value: { entity: r.$cap1! } },
    ]).refs as Record<string, string>;
    expect(() => w.edit(WIKI, AGENT, [{ op: 'retype', entity: e.$s!, type: 'vessel' }])).toThrow(
      /HMS Viceroy \(e_\w+\) cannot become a Vessel as it is: its held_by fact f_\w+: “held_by” is not a field of the type “vessel”.*fields: \{old: new\}.*Nothing was changed\./s,
    );
    expect(w.store.entity(e.$s!).type_key).toBe('artefact');
    // To operator: a person is not an institution or polity.
    expect(() =>
      w.edit(WIKI, AGENT, [{ op: 'retype', entity: e.$s!, type: 'vessel', fields: { held_by: 'operator' } }]),
    ).toThrow(/“operator” points at a institution or polity, not a incarnation/);
    const ok = w.edit(WIKI, AGENT, [
      { op: 'retype', entity: e.$s!, type: 'vessel', fields: { held_by: 'commander' } },
    ]);
    expect(w.store.fact(e.$h!).property).toBe('commander');
    w.revert(WIKI, ok.revision, AGENT);
    expect(w.store.fact(e.$h!).property).toBe('held_by');
    expect(w.store.entity(e.$s!).type_key).toBe('artefact');
  });

  it('retype refuses a reference the new type no longer suits, an unknown type, and a type with lives', () => {
    const { w, r } = world();
    const e = w.edit(WIKI, IMPORT, [
      { op: 'create_entity', ref: '$dock', type: 'place', name: 'Old Dock' },
      { op: 'create_entity', ref: '$ship', type: 'place', name: 'Hulk Seraph' },
      { op: 'set_fact', subject: '$dock', property: 'contained_in', value: { entity: '$ship' } },
    ]).refs as Record<string, string>;
    expect(() => w.edit(WIKI, AGENT, [{ op: 'retype', entity: e.$ship!, type: 'vessel' }])).toThrow(
      /Old Dock's contained_in fact f_\w+ points at it: “contained_in” points at a place, not a vessel/,
    );
    expect(() => w.edit(WIKI, AGENT, [{ op: 'retype', entity: e.$ship!, type: 'ship' }])).toThrow(
      /This wiki has no type “ship” \(its types: .*vessel/,
    );
    expect(() => w.edit(WIKI, AGENT, [{ op: 'retype', entity: r.$cap!, type: 'vessel' }])).toThrow(
      /a Character has lives and a Vessel does not/,
    );
  });
});

describe('12. a death with an end', () => {
  function life() {
    const w = importTypedWiki();
    const d = (text: string) => cleanTextDate(w.calendar(WIKI), text)!;
    const r = w.edit(WIKI, IMPORT, [
      { op: 'create_entity', ref: '$m', type: 'character', name: 'Mehrana al-Azraq', firstLife: '$m1' },
      { op: 'set_fact', subject: '$m1', property: 'born', value: { date: d('4A 900') } },
      {
        op: 'set_fact',
        ref: '$d1',
        subject: '$m1',
        property: 'died',
        value: { date: d('Isar 1st, 4A 950') },
        end: d('Isar 9th, 4A 950'),
      },
    ]).refs as Record<string, string>;
    return { w, d, r };
  }

  it('a life goes on after a resuscitation; facts within the death, or after the last one, are found', () => {
    const { w, d, r } = life();
    const after = w.edit(WIKI, AGENT, [
      { op: 'set_fact', subject: r.$m1!, property: 'title', value: { text: 'Sultana' }, start: d('5A 905') },
    ]);
    expect(after.findings ?? []).toEqual([]);
    const during = w.edit(WIKI, AGENT, [
      {
        op: 'set_fact',
        subject: r.$m1!,
        property: 'title',
        value: { text: 'Regent' },
        start: d('Isar 5th, 4A 950'),
      },
    ]);
    expect(during.findings!.map((f) => f.text)).toEqual([
      expect.stringMatching(
        /^Mehrana al-Azraq’s title \(from Isar 5th, 4A 950\) begins certainly while dead \(died Isar 1st, 4A 950, resuscitated Isar 9th, 4A 950\)\./,
      ),
    ]);
    // A second death with no end ends the life.
    const end = w.edit(WIKI, AGENT, [
      { op: 'set_fact', subject: r.$m1!, property: 'died', value: { date: d('5A 925') } },
      { op: 'set_fact', subject: r.$m1!, property: 'title', value: { text: 'Saint' }, start: d('5A 930') },
    ]);
    const texts = end.findings!.map((f) => f.text);
    expect(texts).toContainEqual(
      expect.stringMatching(/title \(from 5A 930\) begins certainly after death \(5A 925\)/),
    );
    // The title from 5A 905 falls between the two deaths: nothing about it.
    expect(texts.filter((t) => t.includes('5A 905'))).toEqual([]);
  });

  it('a resuscitation follows its death; the reader says both', () => {
    const { w, d, r } = life();
    expect(() =>
      w.edit(WIKI, AGENT, [
        {
          op: 'set_fact',
          subject: r.$m1!,
          property: 'died',
          value: { date: d('5A 920') },
          end: d('5A 905'),
        },
      ]),
    ).toThrow(/A death’s end is the resuscitation, and comes after the death/);
    // As of a date after it, the death still happened.
    expect(w.asOf(WIKI, r.$m1!, d('5A 905')).facts.map((f) => f.property)).toContain('died');
    const page = entityPage(w, WIKI, r.$m!, readDate(w, WIKI, '5A 905'));
    const died = page.lives[0]!.facts.find((f) => f.property === 'died')!;
    expect(died.value).toBe('Isar 1st, 4A 950 (resuscitated Isar 9th, 4A 950)');
    expect(died.end).toBeNull();
    expect(page.lives[0]!.current).toBe(true);
  });
});

describe('13. retrospective names', () => {
  it('no “after death” finding; never the name lived under; the reader says “later known as”', async () => {
    const w = importTypedWiki();
    const d = (text: string) => cleanTextDate(w.calendar(WIKI), text)!;
    const r = w.edit(WIKI, IMPORT, [
      {
        op: 'create_entity',
        ref: '$m',
        type: 'character',
        name: 'Mehrana al-Khalid',
        firstLife: '$m1',
        nameStart: d('4A 200'),
      },
      { op: 'set_fact', subject: '$m1', property: 'died', value: { date: d('Camue 33rd, 4A 325') } },
    ]).refs as Record<string, string>;
    const tools = toolsOf(w);
    const named = await call(tools, 'wiki_rename', {
      entity: r.$m1!,
      name: 'Mehrana I al-Khalid',
      from: 'Isar 1st, 4A 600',
      retrospective: true,
    });
    expect(named.isError, named.text).toBe(false);
    expect(w.findings(WIKI, { kind: 'lifespan' }).total).toBe(0);
    const at = w.asOf(WIKI, r.$m!, d('4A 700'));
    expect(at.names.map((n) => n.name)).not.toContain('Mehrana I al-Khalid');
    // It finds her, but never heads her page or makes her address.
    expect(w.entity(WIKI, 'Mehrana I al-Khalid').uid).toBe(r.$m1);
    expect(w.entity(WIKI, r.$m1!).name).toBe('Mehrana al-Khalid');
    // A plain rename after death is still found.
    w.edit(WIKI, AGENT, [{ op: 'rename_entity', entity: r.$m1!, name: 'The Founder', start: d('4A 650') }]);
    expect(w.findings(WIKI, { kind: 'lifespan' }).total).toBe(1);
    const view = w.entity(WIKI, r.$m1!);
    expect(view.names.find((n) => n.name === 'Mehrana I al-Khalid')).toMatchObject({ retrospective: true });
  });
});

describe('13. retrospective names: marking one already recorded', () => {
  it('a name recorded as lived under is marked retrospective with wiki_set_facts; the name it ended reopens', async () => {
    const w = importTypedWiki();
    const d = (text: string) => cleanTextDate(w.calendar(WIKI), text)!;
    const r = w.edit(WIKI, IMPORT, [
      {
        op: 'create_entity',
        ref: '$m',
        type: 'character',
        name: 'Mehrana al-Khalid',
        firstLife: '$m1',
        nameStart: d('4A 200'),
      },
      { op: 'set_fact', subject: '$m1', property: 'died', value: { date: d('Camue 33rd, 4A 325') } },
    ]).refs as Record<string, string>;
    // As the live wiki has it (BR-022): a plain rename after death heads the life and is found.
    w.edit(WIKI, AGENT, [
      { op: 'rename_entity', entity: r.$m1!, name: 'Mehrana I al-Khalid', start: d('Isar 1st, 4A 600') },
    ]);
    expect(w.entity(WIKI, r.$m1!).name).toBe('Mehrana I al-Khalid');
    expect(w.findings(WIKI, { kind: 'lifespan' }).total).toBe(1);
    const names = w.store.db
      .prepare<[string], { uid: string; value_text: string }>(
        "SELECT f.uid, f.value_text FROM facts f JOIN entities e ON e.id = f.subject_id WHERE e.uid = ? AND f.property = 'name' AND f.deleted = 0",
      )
      .all(r.$m1!);
    const later = names.find((n) => n.value_text === 'Mehrana I al-Khalid')!.uid;
    const lived = names.find((n) => n.value_text === 'Mehrana al-Khalid')!.uid;
    const fixed = await call(toolsOf(w), 'wiki_set_facts', {
      entity: r.$m1!,
      facts: [
        { fact: later, role: 'retrospective' },
        { fact: lived, end: null },
      ],
    });
    expect(fixed.isError, fixed.text).toBe(false);
    expect(w.entity(WIKI, r.$m1!).name).toBe('Mehrana al-Khalid');
    expect(w.entity(WIKI, r.$m1!).names.find((n) => n.name === 'Mehrana I al-Khalid')).toMatchObject({
      retrospective: true,
    });
    expect(w.entity(WIKI, 'Mehrana I al-Khalid').uid).toBe(r.$m1);
    expect(w.findings(WIKI, { kind: 'lifespan' }).total).toBe(0);
  });
});

describe('14. schema discovery', () => {
  it('wiki_guide topic types lists each type’s fields from the wiki', async () => {
    const { w } = world();
    const g = await call(toolsOf(w), 'wiki_guide', { topic: 'types' });
    expect(g.isError, g.text).toBe(false);
    const types = g.body.types as TypeGuide[];
    const field = (t: TypeGuide, key: string) => t.fields.find((f) => f.field === key)!;
    const vessel = types.find((x) => x.type === 'vessel')!;
    expect(vessel.lives).toBe(false);
    expect(field(vessel, 'service_status')).toMatchObject({
      holds: 'one of a vocabulary',
      values: expect.arrayContaining(['in service', 'lost', 'decommissioned']),
      count: 'one at a time',
    });
    expect(field(vessel, 'armament').count).toBe('many');
    expect(field(vessel, 'home_port').holds).toBe('an entity (place)');
    const character = types.find((x) => x.type === 'character')!;
    expect(field(character, 'died').belongsTo).toBe('one life');
    expect(field(character, 'soul').belongsTo).toBe('the person');
    // The overview names the topic.
    expect((await call(toolsOf(w), 'wiki_guide', {})).body.topics).toContain('types');
  });

  it('refusals name what is allowed', () => {
    const { w } = world();
    expect(() => w.edit(WIKI, AGENT, [{ op: 'create_entity', type: 'ship', name: 'Seraph' }])).toThrow(
      /This wiki has no type “ship” \(its types: .*vessel.*wiki_guide topic types/,
    );
    const v = w.edit(WIKI, AGENT, [{ op: 'create_entity', ref: '$v', type: 'vessel', name: 'Seraph' }]).refs
      .$v!;
    expect(() =>
      w.edit(WIKI, AGENT, [{ op: 'set_fact', subject: v, property: 'guns', value: { text: '40' } }]),
    ).toThrow(
      /“guns” is not a field of the type “vessel” \(its fields: name, alias, class, .*wiki_guide topic types/,
    );
  });
});

describe('15. small fixes', () => {
  it('an empty document takes an insert at its start without an anchor (BR-005)', async () => {
    const w = freshWiki();
    const docs = w.edit(WIKI, { author: 'owner' }, [
      { op: 'create_entity', ref: '$e', type: 'place', name: 'Qadir' },
      { op: 'create_document', ref: '$a', entity: '$e', name: 'One' },
    ]).refs as Record<string, string>;
    const r = await call(toolsOf(w), 'wiki_edit', { document: docs.$a, markdown: 'Words at last.' });
    expect(r.isError, r.text).toBe(false);
    expect(w.document(docs.$a!).blocks.map((b) => b.text)).toEqual(['Words at last.']);
    // A document with blocks still needs a place.
    const again = await call(toolsOf(w), 'wiki_edit', { document: docs.$a, markdown: 'More words.' });
    expect(again.isError).toBe(true);
    expect(again.text).toMatch(/Blocks without anchors need a place/);
  });

  it('the operations guide shows a raw block’s content shape (BR-017)', async () => {
    const w = freshWiki();
    const g = await call(toolsOf(w), 'wiki_guide', { topic: 'operations' });
    expect(g.body.guide).toMatch(/A block’s content is a node, never a string: \{"type": "paragraph"/);
    expect(g.body.guide).toMatch(/retype \{entity, type, fields/);
    // And that shape is what insert_block takes.
    const e = w.edit(WIKI, { author: 'owner' }, [
      { op: 'create_entity', ref: '$e', type: 'place', name: 'Qadir' },
      { op: 'create_document', ref: '$a', entity: '$e', name: 'One' },
      { op: 'insert_block', document: '$a', content: p(t('Words.')) },
    ]);
    expect(e.revision).toMatch(/^r_/);
  });

  it('bridge_info says LegendKeeper is frozen apart from the wiki, which is live and takes writes (BR-006)', () => {
    const primary = wikiAndLegendKeeper(
      { wikiState: () => ({ enabled: true, mode: 'primary', primarySince: null }) },
      'write',
    );
    expect(primary).toMatchObject({
      legendKeeper: { state: 'frozen', canWrite: false },
      wiki: { state: 'live', primary: true, canWrite: true },
    });
    expect(primary.legendKeeper!.note).toMatch(
      /^LegendKeeper is frozen since the switch-over: the wiki is primary\./,
    );
    expect(
      wikiAndLegendKeeper(
        { wikiState: () => ({ enabled: true, mode: 'shadow', primarySince: null }) },
        'read',
      ),
    ).toMatchObject({ legendKeeper: { state: 'live' }, wiki: { state: 'shadow', canWrite: false } });
    expect(wikiAndLegendKeeper({}, 'write')).toEqual({});
  });
});
