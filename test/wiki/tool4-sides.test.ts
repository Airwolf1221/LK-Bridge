/**
 * TOOL-4 (brief #337): agents can see sides, and the sweep's handout shows roles, notes and points. A participant's
 * side reaches wiki_entity and wiki_as_of; the sweep's next and handed give role, side, note, kind of name and point;
 * wiki_impact and a draft's preview say the role and side too. One function makes the fact's details for every read.
 */
import { describe, expect, it } from 'vitest';
import type { DatePoint } from '../../src/wiki/dates.js';
import { cleanTextDate } from '../../src/wiki/written-dates.js';
import { operationWords, type OpNamer } from '../../src/wiki/op-words.js';
import type { Op } from '../../src/wiki/revisions.js';
import { HANDOUT_NOTE_CHARS } from '../../src/wiki/fact-details.js';
import { freshWiki, WIKI } from './helpers.js';
import { AGENT, OWNER, call, toolsOf } from './w5a-tools.js';

/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-explicit-any -- tool JSON */

const LONG_NOTE = `Dated from the river annals, which disagree. ${'The annalist hedges. '.repeat(30)}`.trim();

function world() {
  const w = freshWiki();
  const d = (t: string) => cleanTextDate(w.calendar(WIKI), t)!;
  w.setPresent(WIKI, d('5A 931') as DatePoint);
  const r = w.edit(WIKI, OWNER, [
    { op: 'create_entity', ref: '$b', type: 'event', name: 'Battle of the Reed Ford' },
    { op: 'set_fact', subject: '$b', property: 'date', value: { date: d('Azah 16th, 4A 640') } },
    { op: 'create_entity', ref: '$dev', type: 'polity', name: 'Devlet' },
    { op: 'create_entity', ref: '$m', type: 'character', name: 'Mehrana' },
    { op: 'create_entity', ref: '$t', type: 'character', name: 'Tarek' },
  ]).refs as Record<string, string>;
  const f = w.edit(WIKI, AGENT, [
    {
      op: 'set_fact',
      ref: '$p1',
      subject: r.$b!,
      property: 'participant',
      value: { entity: r.$m! },
      role: 'attacker',
      side: { entity: r.$dev! },
      note: LONG_NOTE,
    },
    {
      op: 'set_fact',
      ref: '$p2',
      subject: r.$b!,
      property: 'participant',
      value: { entity: r.$t! },
      role: 'defender',
      side: { text: 'the river clans' },
    },
  ]).refs as Record<string, string>;
  return { w, r, f, tools: toolsOf(w) };
}

const bare = (uid: string) => uid.split('@')[0];
const byFact = (facts: any[], uid: string) => facts.find((x) => bare(x.fact) === uid);

describe('TOOL-4 a participant’s role, side and note reach the agent', () => {
  it('through wiki_entity, wiki_as_of and the sweep’s next and handed; a side as words and as an entity', async () => {
    const { r, f, tools } = world();
    const attacker = { role: 'attacker', side: { entity: r.$dev, name: 'Devlet' } };
    const defender = { role: 'defender', side: 'the river clans' };

    const entity = await call(tools, 'wiki_entity', { entity: r.$b, asOf: '4A 640' });
    expect(entity.isError).toBe(false);
    expect(byFact(entity.body.facts, f.$p1!)).toMatchObject({ ...attacker, note: LONG_NOTE });
    expect(byFact(entity.body.facts, f.$p2!)).toMatchObject(defender);
    expect(byFact(entity.body.facts, f.$p2!)).not.toHaveProperty('note');

    const asOf = await call(tools, 'wiki_as_of', { entity: r.$b, date: '4A 640' });
    expect(asOf.isError).toBe(false);
    expect(byFact(asOf.body.facts, f.$p1!)).toMatchObject({ ...attacker, note: LONG_NOTE });
    expect(byFact(asOf.body.facts, f.$p2!)).toMatchObject(defender);

    const next = await call(tools, 'wiki_sweep', { action: 'next', limit: 10 });
    expect(next.isError).toBe(false);
    const battle = (next.body.entities as any[]).find((e) => e.entity === r.$b);
    const p1 = byFact(battle.facts, f.$p1!);
    expect(p1).toMatchObject(attacker);
    // The note is cut in the handout only, and says so.
    expect(p1.note.length).toBe(HANDOUT_NOTE_CHARS);
    expect(p1.note.endsWith('…')).toBe(true);
    expect(LONG_NOTE.startsWith(p1.note.slice(0, -1))).toBe(true);
    expect(p1.noteCut).toMatch(new RegExp(`first ${HANDOUT_NOTE_CHARS} of ${LONG_NOTE.length} characters`));
    const p2 = byFact(battle.facts, f.$p2!);
    expect(p2).toMatchObject(defender);
    expect(p2).not.toHaveProperty('note');
    expect(p2).not.toHaveProperty('noteCut');
    // A field that isn't set adds nothing: the date has no role or side.
    const date = (battle.facts as any[]).find((x) => x.property === 'date');
    expect(Object.keys(date)).not.toEqual(expect.arrayContaining(['role']));
    expect(date).not.toHaveProperty('side');

    const handed = await call(tools, 'wiki_sweep', { action: 'handed', run: next.body.run });
    const again = (handed.body.entities as any[]).find((e) => e.entity === r.$b);
    expect(byFact(again.facts, f.$p1!)).toMatchObject({ ...attacker, noteCut: p1.noteCut });
    expect(byFact(again.facts, f.$p2!)).toMatchObject(defender);
  });

  it('wiki_impact gives the side of each event an entity took part in, and of each fact', async () => {
    const { r, f, tools } = world();
    const m = await call(tools, 'wiki_impact', { item: r.$m });
    expect(m.body.events).toEqual([
      expect.objectContaining({
        name: 'Battle of the Reed Ford',
        role: 'attacker',
        side: { entity: r.$dev, name: 'Devlet' },
      }),
    ]);
    const t = await call(tools, 'wiki_impact', { item: r.$t });
    expect(t.body.events[0]).toMatchObject({ role: 'defender', side: 'the river clans' });
    const dev = await call(tools, 'wiki_impact', { item: r.$dev });
    expect((dev.body.entries as any[]).find((e) => e.uid === f.$p1)).toMatchObject({
      kind: 'fact',
      role: 'attacker',
      side: { entity: r.$dev, name: 'Devlet' },
    });
  });

  it('a draft’s preview says the side a fact is given or loses', () => {
    const say: OpNamer = {
      entity: (x) => (x === 'e_dev' ? 'Devlet' : x),
      document: (x) => x,
      descriptionOwner: () => undefined,
      fact: (x) => x,
      block: (x) => x,
      other: (x) => x,
    };
    const op = (o: Record<string, unknown>) => ({ op: 'set_fact', ...o }) as unknown as Op;
    expect(
      operationWords(
        op({
          subject: 'e_bat',
          property: 'participant',
          role: 'attacker',
          value: { entity: 'e_m' },
          side: { entity: 'e_dev' },
        }),
        say,
      ),
    ).toMatch(/\(attacker\): e_m, on the side of Devlet/);
    expect(operationWords(op({ fact: 'f_1', side: { text: 'the river clans' } }), say)).toMatch(
      /on the side of “the river clans”/,
    );
    expect(operationWords(op({ fact: 'f_1', side: null, role: 'mediator' }), say)).toMatch(
      /, as mediator, no longer on a side/,
    );
  });
});

describe('TOOL-4 an alias in a handout is marked as one', () => {
  it('gives the alias its role, and a name its kind, so an alias never looks like a second current name', async () => {
    const w = freshWiki();
    const r = w.edit(WIKI, OWNER, [
      { op: 'create_entity', ref: '$m', type: 'character', name: 'Mehrana al-Khalid' },
    ]).refs as Record<string, string>;
    const a = w.edit(WIKI, OWNER, [
      { op: 'set_fact', ref: '$a', subject: r.$m, property: 'name', role: 'alias', value: { text: 'Mehra' } },
      {
        op: 'set_fact',
        ref: '$t',
        subject: r.$m,
        property: 'name',
        role: 'alias',
        nameKind: 'title',
        value: { text: 'the Grey Widow' },
      },
    ]).refs as Record<string, string>;
    const tools = toolsOf(w);
    const next = await call(tools, 'wiki_sweep', { action: 'next', limit: 5 });
    const m = (next.body.entities as any[]).find((e) => e.entity === r.$m);
    expect(byFact(m.facts, a.$a!)).toMatchObject({ property: 'name', role: 'alias', value: 'Mehra' });
    expect(byFact(m.facts, a.$t!)).toMatchObject({
      role: 'alias',
      nameKind: 'title',
      value: 'the Grey Widow',
    });
    const current = (m.facts as any[]).find((x) => x.property === 'name' && x.value === 'Mehrana al-Khalid');
    expect(current).not.toHaveProperty('role');
  });
});
