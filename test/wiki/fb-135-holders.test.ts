/**
 * FB-135 (the owner's decisions of 22 December 2026): the reader's “Holders and members” tab, the reverse of other
 * pages' facts (src/wiki/reader.ts, `holdersTab`).
 *
 * - A rank lists its holders: the one holding at the reader's date, then the earlier ones under Former, by start date.
 * - An institution lists its members, and its offices each with their holders nested.
 * - Allegiance is direct: people sworn to a polity under “Sworn to it”, a polity sworn to it under “Sworn polities”,
 *   and never the vassal's own people.
 * - A life's fact shows as its person, with the life named.
 * - Deleted facts and deleted subjects never appear; the tab is absent when nothing points at the page.
 * - Each section pages 50 at a time.
 * - Every entity field has a reverse label (a field added with a usual key gets one; change_field names or removes
 *   one), and the once-only pass gives a wiki made before FB-135 its labels, as one revision Revert undoes.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { entityPage, holdersTab, readDate, type HolderEntry } from '../../src/wiki/reader.js';
import { WikiService } from '../../src/wiki/service.js';
import { seededRandom } from '../../src/wiki/ids.js';
import { IMPORT_TYPES, type TypeDefinition } from '../../src/wiki/types.js';
import { INVERSE_LABELS, runUpgrades } from '../../src/wiki/upgrades.js';
import { textDate } from '../../src/wiki/written-dates.js';
import type { DateSpec } from '../../src/wiki/dates.js';
import { ARKONA_CALENDAR } from './helpers.js';

const W = 'arkona';
const OWNER = { author: 'owner' };
let svc: WikiService;

function open(types: Record<string, TypeDefinition> = IMPORT_TYPES): void {
  let t = Date.UTC(2026, 11, 22);
  svc = WikiService.open(':memory:', {
    now: () => (t += 1000),
    random: seededRandom(135),
    liveChecks: false,
  });
  svc.createWiki(W, 'Arkona', ARKONA_CALENDAR);
  for (const [key, def] of Object.entries(types)) svc.defineType(W, key, def, { approved: true });
  svc.setPresent(W, d('5A 931') as Parameters<WikiService['setPresent']>[1]);
}
function d(text: string): DateSpec {
  const r = textDate(svc.calendar(W), text);
  if ('why' in r) throw new Error(r.why);
  return r.date;
}
const at = (text?: string) => readDate(svc, W, text);
const tab = (ref: string, date?: string, o: Parameters<typeof holdersTab>[4] = {}) =>
  holdersTab(svc, W, ref, at(date), o);
const section = (ref: string, label: string, date?: string) =>
  tab(ref, date).sections.find((s) => s.label === label);
const names = (es: readonly HolderEntry[]) => es.map((e) => e.name);
const current = (es: readonly HolderEntry[] | undefined) => names((es ?? []).filter((e) => e.current));
const former = (es: readonly HolderEntry[] | undefined) => names((es ?? []).filter((e) => !e.current));
const tabs = (ref: string) => entityPage(svc, W, ref, at(), { onPerson: true }).generated.map((g) => g.label);

/** A person with a first life, `$<ref>` and `$<ref>1`. */
const person = (ref: string, name: string) => ({
  op: 'create_entity' as const,
  ref: `$${ref}`,
  type: 'character',
  name,
  firstLife: `$${ref}1`,
});

/** Darussaade, an institution with an office (the Sultan) and three successive holders, and two members. */
function darussaade() {
  return svc.edit(W, OWNER, [
    { op: 'create_entity', ref: '$dar', type: 'institution', name: 'Darussaade' },
    { op: 'create_entity', ref: '$sultan', type: 'office', name: 'Sultan - Darussaade intimate dignity' },
    { op: 'link', from: '$sultan', property: 'of', to: '$dar' },
    person('a', 'Orhan'),
    person('b', 'Murad'),
    person('c', 'Selim'),
    // Listed out of order: the tab orders them by their start dates.
    { op: 'link', from: '$b1', property: 'office', to: '$sultan', start: d('5A 850'), end: d('5A 900') },
    { op: 'link', from: '$c1', property: 'office', to: '$sultan', start: d('5A 900') },
    { op: 'link', from: '$a1', property: 'office', to: '$sultan', start: d('5A 800'), end: d('5A 850') },
    person('m', 'Gülbahar'),
    person('n', 'Hürrem'),
    { op: 'link', from: '$m1', property: 'member_of', to: '$dar', start: d('5A 905') },
    { op: 'link', from: '$n1', property: 'member_of', to: '$dar', start: d('5A 880'), end: d('5A 899') },
  ]).refs;
}

describe('FB-135: Holders and members', () => {
  beforeEach(() => open());

  it('FB-135 a rank lists its holders, current then former', () => {
    const r = darussaade();
    const holders = section(r.$sultan!, 'Holders');
    expect(current(holders?.entries)).toEqual(['Selim']);
    expect(former(holders?.entries)).toEqual(['Orhan', 'Murad']);
    expect(holders).toMatchObject({ key: 'holders', total: 3, currentTotal: 1, offset: 0 });
    expect(holders!.entries.map((e) => [e.name, e.start, e.end])).toEqual([
      ['Selim', '5A 900', null],
      ['Orhan', '5A 800', '5A 850'],
      ['Murad', '5A 850', '5A 900'],
    ]);
    expect(tabs(r.$sultan!)).toContain('Holders and members');
    // At an earlier date, Murad holds it; Selim, not yet, is not listed.
    const then = section(r.$sultan!, 'Holders', '5A 870');
    expect(current(then?.entries)).toEqual(['Murad']);
    expect(former(then?.entries)).toEqual(['Orhan']);
  });

  it('an institution lists its members, and its offices with their holders nested', () => {
    const r = darussaade();
    const t = tab(r.$dar!);
    // Only the sections with entries, in field order (a person's fields first).
    expect(t.sections.map((s) => s.label)).toEqual(['Members', 'Offices']);
    expect(current(t.sections[0]!.entries)).toEqual(['Gülbahar']);
    expect(former(t.sections[0]!.entries)).toEqual(['Hürrem']);
    const offices = t.sections[1]!.entries;
    expect(names(offices)).toEqual(['Sultan - Darussaade intimate dignity']);
    expect(offices[0]!.current).toBe(true);
    expect(names(offices[0]!.holders!.current)).toEqual(['Selim']);
    expect(names(offices[0]!.holders!.former)).toEqual(['Orhan', 'Murad']);
    expect(tabs(r.$dar!)).toContain('Holders and members');
  });

  it('allegiance is direct: people sworn to it, polities sworn to it apart, never a vassal’s people', () => {
    // A polity's allegiance: added with its usual reverse label.
    svc.edit(W, OWNER, [
      {
        op: 'add_field',
        type: 'polity',
        field: { key: 'allegiance', label: 'Allegiance', value: 'entity', about: 'Who it is sworn to.' },
      },
    ]);
    expect(
      svc.store.typeDef(svc.wiki(W).id, 'polity')!.fields.find((f) => f.key === 'allegiance'),
    ).toMatchObject({
      inverse: 'Sworn polities',
    });
    const r = svc.edit(W, OWNER, [
      { op: 'create_entity', ref: '$p', type: 'polity', name: 'Devlet-i Aliyye-i Mehraniye' },
      { op: 'create_entity', ref: '$v', type: 'polity', name: 'Khanate of Qirim' },
      person('x', 'Kemal'),
      person('y', 'Leyla'),
      person('z', 'Toqtamış'),
      { op: 'link', from: '$x1', property: 'allegiance', to: '$p' },
      { op: 'link', from: '$y1', property: 'allegiance', to: '$p', start: d('5A 920') },
      { op: 'link', from: '$v', property: 'allegiance', to: '$p', start: d('5A 900') },
      { op: 'link', from: '$z1', property: 'allegiance', to: '$v' },
    ]).refs;
    const t = tab(r.$p!);
    expect(t.sections.map((s) => s.label)).toEqual(['Sworn to it', 'Sworn polities']);
    expect(current(t.sections[0]!.entries).sort()).toEqual(['Kemal', 'Leyla']);
    expect(current(t.sections[1]!.entries)).toEqual(['Khanate of Qirim']);
    expect(JSON.stringify(t)).not.toContain('Toqtamış');
    // The vassal lists its own people.
    expect(current(section(r.$v!, 'Sworn to it')?.entries)).toEqual(['Toqtamış']);
  });

  it('a life’s fact shows as its person, with the life named', () => {
    const r = svc.edit(W, OWNER, [
      { op: 'create_entity', ref: '$ashar', type: 'polity', name: 'Kingdom of Ashar' },
      person('m', 'Mehrana al-Khalid'),
      { op: 'create_entity', ref: '$m2', type: 'incarnation', person: '$m', name: 'Mehrana' },
      { op: 'link', from: '$m2', property: 'member_of', to: '$ashar', start: d('5A 912') },
    ]).refs;
    const [m] = section(r.$ashar!, 'Members')!.entries;
    const life = svc.store.entity(r.$m2!);
    expect(m).toMatchObject({
      uid: r.$m!,
      name: 'Mehrana al-Khalid',
      life: { uid: r.$m2!, name: 'Mehrana' },
      href: `/ui/w/${life.slug}`,
      type: 'character',
      current: true,
      truth: 'true',
      start: '5A 912',
    });
  });

  it('never shows a deleted fact or a deleted subject, and is absent when nothing points at the page', () => {
    const r = svc.edit(W, OWNER, [
      { op: 'create_entity', ref: '$ashar', type: 'polity', name: 'Kingdom of Ashar' },
      { op: 'create_entity', ref: '$lone', type: 'polity', name: 'Lone Isle' },
      person('a', 'Arslan'),
      person('b', 'Berk'),
      { op: 'set_fact', ref: '$fa', subject: '$a1', property: 'member_of', value: { entity: '$ashar' } },
      { op: 'set_fact', ref: '$fb', subject: '$b1', property: 'member_of', value: { entity: '$ashar' } },
    ]).refs;
    expect(current(section(r.$ashar!, 'Members')?.entries).sort()).toEqual(['Arslan', 'Berk']);
    svc.edit(W, OWNER, [{ op: 'retract_fact', fact: r.$fa! }]);
    expect(names(section(r.$ashar!, 'Members')!.entries)).toEqual(['Berk']);
    // A deleted subject (its row kept, as a deletion keeps it).
    svc.db.prepare('UPDATE entities SET deleted = 1 WHERE uid = ?').run(r.$b1!);
    expect(tab(r.$ashar!).sections).toEqual([]);
    expect(tabs(r.$ashar!)).not.toContain('Holders and members');
    expect(tabs(r.$lone!)).not.toContain('Holders and members');
    expect(tab(r.$lone!).sections).toEqual([]);
  });

  it('pages a section 50 at a time', () => {
    const ops: Parameters<WikiService['edit']>[2][number][] = [
      { op: 'create_entity', ref: '$guild', type: 'institution', name: 'Guild of Lamplighters' },
    ];
    for (let i = 0; i < 60; i++)
      ops.push(person(`g${i}_`, `Lamplighter ${String(i).padStart(2, '0')}`), {
        op: 'link',
        from: `$g${i}_1`,
        property: 'member_of',
        to: '$guild',
        start: d(`5A ${800 + i}`),
      });
    const r = svc.edit(W, OWNER, ops).refs;
    const first = section(r.$guild!, 'Members')!;
    expect(first.entries).toHaveLength(50);
    expect(first).toMatchObject({ total: 60, currentTotal: 60, offset: 0 });
    expect(first.entries[0]!.name).toBe('Lamplighter 00');
    const next = tab(r.$guild!, undefined, { section: 'members', offset: 50 }).sections;
    expect(next).toHaveLength(1);
    expect(next[0]!.entries.map((e) => e.name)).toEqual(
      Array.from({ length: 10 }, (_, i) => `Lamplighter ${50 + i}`),
    );
    expect(next[0]).toMatchObject({ total: 60, offset: 50 });
    expect(() => tab(r.$guild!, undefined, { section: 'nothing-here' })).toThrow(/no section/);
  });
});

describe('FB-135: reverse labels on the types', () => {
  it('every entity field of the starting types has one, but those shown elsewhere on the page', () => {
    const shownElsewhere = new Set(['participant', 'depicts', 'after', 'main_portrait']);
    for (const [type, def] of Object.entries(IMPORT_TYPES))
      for (const f of def.fields)
        if (f.value === 'entity' && !shownElsewhere.has(f.key))
          expect(f.inverse, `${type}.${f.key}`).toBeTruthy();
    const person = IMPORT_TYPES.character!.fields;
    expect(
      ['office', 'member_of', 'allegiance', 'nationality', 'residence'].map(
        (k) => person.find((f) => f.key === k)!.inverse,
      ),
    ).toEqual(['Holders', 'Members', 'Sworn to it', 'Nationals', 'Residents']);
    expect(IMPORT_TYPES.office!.fields.find((f) => f.key === 'of')!.inverse).toBe('Offices');
  });

  it('change_field names one, renames it, or takes it away; a text field has none', () => {
    open();
    const field = () =>
      svc.store.typeDef(svc.wiki(W).id, 'artefact')!.fields.find((f) => f.key === 'held_by');
    expect(field()!.inverse).toBe('Holds');
    svc.edit(W, OWNER, [
      { op: 'change_field', type: 'artefact', field: 'held_by', inverse: 'Artefacts held' },
    ]);
    expect(field()!.inverse).toBe('Artefacts held');
    svc.edit(W, OWNER, [{ op: 'change_field', type: 'artefact', field: 'held_by', inverse: '' }]);
    expect(field()!.inverse).toBeUndefined();
    expect(() =>
      svc.edit(W, OWNER, [{ op: 'change_field', type: 'character', field: 'title', inverse: 'Titled' }]),
    ).toThrow(/Only an entity field has a reverse label/);
  });

  it('the once-only pass gives a wiki made before FB-135 its labels, as one revision Revert undoes', () => {
    const bare = Object.fromEntries(
      Object.entries(IMPORT_TYPES).map(([k, def]) => [
        k,
        { ...def, fields: def.fields.map(({ inverse: _i, ...f }) => f) },
      ]),
    );
    open(bare);
    const wid = svc.wiki(W).id;
    const r = svc.edit(W, OWNER, [
      { op: 'create_entity', ref: '$ashar', type: 'polity', name: 'Kingdom of Ashar' },
      person('a', 'Arslan'),
      { op: 'link', from: '$a1', property: 'member_of', to: '$ashar' },
    ]).refs;
    expect(tabs(r.$ashar!)).not.toContain('Holders and members');
    const revisions = () => svc.db.prepare('SELECT COUNT(*) AS n FROM revisions').get() as { n: number };
    const before = revisions().n;

    const [report] = runUpgrades(svc, [INVERSE_LABELS]);
    expect(report).toMatchObject({ name: 'fb-135-inverse-labels' });
    // Unnamed: the participants of events and relationships, an image's depicts and an event's after (shown elsewhere).
    expect(report!.counts).toMatchObject({ wikis: 1, had: 0, unnamed: 4 });
    expect(report!.counts.named).toBeGreaterThan(10);
    expect(revisions().n).toBe(before + 1);
    // FB-135 `named` counts the changes made: a life-level field mirrored on `incarnation` is not counted twice.
    const pass = svc.db.prepare('SELECT ops FROM revisions ORDER BY id DESC LIMIT 1').get() as {
      ops: string;
    };
    const issued = (JSON.parse(pass.ops) as { op: string; type: string }[]).filter(
      (o) => o.op === 'change_field',
    );
    expect(issued.some((o) => o.type === 'incarnation')).toBe(false);
    expect(report!.counts.named).toBe(issued.length);
    expect(svc.store.typeDef(wid, 'character')!.fields.find((f) => f.key === 'office')!.inverse).toBe(
      'Holders',
    );
    expect(svc.store.typeDef(wid, 'incarnation')!.fields.find((f) => f.key === 'member_of')!.inverse).toBe(
      'Members',
    );
    expect(tabs(r.$ashar!)).toContain('Holders and members');
    // Once only.
    expect(runUpgrades(svc, [INVERSE_LABELS])).toEqual([]);

    const last = svc.db.prepare('SELECT uid FROM revisions ORDER BY id DESC LIMIT 1').get() as {
      uid: string;
    };
    svc.revert(W, last.uid, OWNER);
    expect(
      svc.store.typeDef(wid, 'character')!.fields.find((f) => f.key === 'office')!.inverse,
    ).toBeUndefined();
    expect(tabs(r.$ashar!)).not.toContain('Holders and members');
  });
});
