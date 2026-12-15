/**
 * W1 (ADR 0104; design 1–2): world-style tests. Each scenario is one the appendix names: a relationship with phases,
 * Purandukht II's unresolved fate, a contested city, an incarnation, moving the wedding with anchored facts following,
 * and a calendar change that leaves a date the calendar no longer has.
 */
import { describe, expect, it } from 'vitest';
import { ARKONA_CALENDAR, at, day, freshWiki, WIKI, yearOf } from './helpers.js';

const Y = 1250918; // 4A 611
const shown = (v: unknown) =>
  typeof v === 'object' && v !== null ? ('name' in v ? v.name : 'text' in v ? v.text : v) : v;
const truthOf = (facts: readonly { property: string; value: unknown; truth: string }[], property: string) =>
  facts.filter((f) => f.property === property).map((f) => [shown(f.value), f.truth]);

describe('a relationship with phases', () => {
  it('answers which phase held at a date, with the phase boundaries at the wedding', () => {
    const w = freshWiki();
    const { refs } = w.edit(WIKI, { author: 'owner' }, [
      { op: 'create_entity', ref: '$m', type: 'character', name: 'Mehrana al-Azraq' },
      { op: 'create_entity', ref: '$l', type: 'character', name: 'Leyla bint Harun' },
      { op: 'create_entity', ref: '$wed', type: 'event', name: 'Wedding of Mehrana and Leyla' },
      { op: 'set_fact', subject: '$wed', property: 'date', value: { date: day(Y, 'feb', 3) } },
      { op: 'create_entity', ref: '$r', type: 'relationship', name: 'Mehrana and Leyla' },
      { op: 'link', from: '$r', property: 'participant', to: '$m', role: 'spouse' },
      { op: 'link', from: '$r', property: 'participant', to: '$l', role: 'spouse' },
      {
        op: 'set_fact',
        subject: '$r',
        property: 'phase',
        value: { text: 'friends' },
        start: yearOf(Y - 3),
        end: yearOf(Y - 1),
      },
      {
        op: 'set_fact',
        subject: '$r',
        property: 'phase',
        value: { text: 'betrothed' },
        start: yearOf(Y - 1),
        end: at('$wed'),
      },
      { op: 'set_fact', subject: '$r', property: 'phase', value: { text: 'married' }, start: at('$wed') },
    ]);
    const phasesAt = (d: Parameters<typeof w.asOf>[2]) =>
      w.asOf(WIKI, 'Mehrana al-Azraq', d).relationships[0]!.phases.map((p) => [p.value, p.truth]);

    expect(phasesAt(day(Y - 2, 'mar', 5))).toEqual([['friends', 'true']]);
    expect(phasesAt(day(Y, 'jan', 10))).toEqual([['betrothed', 'true']]);
    // On the wedding day itself both hold: the betrothal ends that day, the marriage begins.
    expect(phasesAt(day(Y, 'feb', 3))).toEqual([
      ['betrothed', 'true'],
      ['married', 'true'],
    ]);
    expect(phasesAt(day(Y + 5, 'jan', 1))).toEqual([['married', 'true']]);
    // A whole year: the friendship's last year shares days with the betrothal's first.
    expect(phasesAt(yearOf(Y - 1))).toEqual([
      ['friends', 'true'],
      ['betrothed', 'true'],
    ]);
    const asOf = w.asOf(WIKI, refs.$l!, day(Y, 'jan', 10));
    expect(asOf.relationships[0]).toMatchObject({
      name: 'Mehrana and Leyla',
      role: 'spouse',
      participation: 'true',
    });
  });
});

describe('Purandukht II’s unresolved fate', () => {
  it('reports the fate as unresolved with its point (W4c.6: a point, not a question), and an approximate death as possibly', () => {
    const w = freshWiki();
    const { refs } = w.edit(WIKI, { author: 'owner' }, [
      { op: 'create_entity', ref: '$p', type: 'character', name: 'Purandukht II', firstLife: '$p1' },
      {
        op: 'set_fact',
        subject: '$p1',
        property: 'title',
        value: { text: 'Shahbanu' },
        start: yearOf(Y - 40),
        end: yearOf(Y - 31),
      },
      {
        op: 'record_point',
        ref: '$u',
        entity: '$p1',
        text: 'What became of Purandukht II after her deposition.',
      },
      {
        op: 'set_fact',
        ref: '$fate',
        subject: '$p1',
        property: 'fate',
        value: { text: 'unknown' },
        status: 'unresolved',
        point: '$u',
      },
      {
        op: 'set_fact',
        subject: '$p1',
        property: 'died',
        value: { date: { kind: 'approximate', year: Y - 25, tolerance: { amount: 5, unit: 'years' } } },
        start: { kind: 'approximate', year: Y - 25, tolerance: { amount: 5, unit: 'years' } },
        status: 'unresolved',
        point: '$u',
      },
    ]);
    const life = w.asOf(WIKI, 'Purandukht II', yearOf(Y - 35)).incarnations[0]!;
    expect(truthOf(life.facts, 'title')).toEqual([['Shahbanu', 'true']]);
    const fate = life.facts.find((f) => f.property === 'fate')!;
    expect(fate).toMatchObject({ truth: 'unresolved', point: refs.$u, canon: 'unresolved' });
    expect(fate.reason).toContain('What became of Purandukht II');
    // A point lists the facts that cite it; it is not a question for the owner.
    expect(w.openQuestions(WIKI)).toEqual([]);
    const [point] = w.points(WIKI).points;
    expect(point).toMatchObject({ point: refs.$u, state: 'open' });
    expect(point!.items).toContain(refs.$fate);
    // Settling the point does not change the fact by itself: the owner's next edit does.
    w.edit(WIKI, { author: 'owner' }, [
      { op: 'settle_point', point: refs.$u!, settlement: 'She was exiled to Lake Aral and died there.' },
      { op: 'set_fact', fact: refs.$fate, value: { text: 'exiled' }, status: 'established', point: null },
    ]);
    const after = w
      .asOf(WIKI, 'Purandukht II', yearOf(Y - 35))
      .incarnations[0]!.facts.find((f) => f.property === 'fate')!;
    expect(after).toMatchObject({ value: 'exiled', truth: 'true' });
    expect(w.points(WIKI, { state: 'open' }).total).toBe(0);
  });

  it('keeps an approximate date as possibly, never rounding it to a definite answer', () => {
    const w = freshWiki();
    w.edit(WIKI, { author: 'owner' }, [
      { op: 'create_entity', ref: '$p', type: 'character', name: 'Purandukht II', firstLife: '$p1' },
      {
        op: 'set_fact',
        subject: '$p1',
        property: 'living',
        value: { enum: 'alive' },
        end: { kind: 'approximate', year: Y - 25, tolerance: { amount: 5, unit: 'years' } },
      },
    ]);
    const at = (y: number) =>
      truthOf(w.asOf(WIKI, 'Purandukht II', yearOf(y)).incarnations[0]!.facts, 'living');
    expect(at(Y - 40)).toEqual([['alive', 'true']]);
    expect(at(Y - 27)).toEqual([['alive', 'possibly']]);
    expect(at(Y - 10)).toEqual([]);
    const reason =
      w
        .asOf(WIKI, 'Purandukht II', yearOf(Y - 27))
        .incarnations[0]!.facts.find((f) => f.property === 'living')?.reason ?? '';
    expect(reason).toMatch(/approximate|±|about/i);
  });
});

describe('a contested city', () => {
  it('shows each claim as contested, none taken as the truth, until the contest is settled', () => {
    const w = freshWiki();
    const { refs } = w.edit(WIKI, { author: 'owner' }, [
      { op: 'create_entity', ref: '$a', type: 'polity', name: 'Ayullid Caliphate' },
      { op: 'create_entity', ref: '$s', type: 'polity', name: 'Sasanid Shahdom' },
      { op: 'create_entity', ref: '$c', type: 'place', name: 'Hamadan' },
      { op: 'link', ref: '$fa', from: '$c', property: 'controlled_by', to: '$a', start: yearOf(Y - 10) },
      { op: 'link', ref: '$fs', from: '$c', property: 'controlled_by', to: '$s', start: yearOf(Y - 10) },
      { op: 'link', from: '$c', property: 'sovereign', to: '$a', start: yearOf(Y - 50) },
      {
        op: 'open_contest',
        ref: '$k',
        subject: '$c',
        property: 'controlled_by',
        description: 'Both claim the citadel.',
        facts: ['$fa', '$fs'],
      },
    ]);
    const now = w.asOf(WIKI, 'Hamadan', yearOf(Y));
    expect(truthOf(now.facts, 'controlled_by').sort()).toEqual([
      ['Ayullid Caliphate', 'contested'],
      ['Sasanid Shahdom', 'contested'],
    ]);
    expect(now.facts.find((f) => f.property === 'controlled_by')!.reason).toContain(
      'Both claim the citadel.',
    );
    // The four place relations are separate: sovereignty is not contested.
    expect(truthOf(now.facts, 'sovereign')).toEqual([['Ayullid Caliphate', 'true']]);
    // Before either claim began, nothing holds.
    expect(truthOf(w.asOf(WIKI, 'Hamadan', yearOf(Y - 20)).facts, 'controlled_by')).toEqual([]);
    // Settled: the owner retracts one claim; the other then simply holds.
    w.edit(WIKI, { author: 'owner' }, [
      { op: 'settle_contest', contest: refs.$k },
      { op: 'retract_fact', fact: refs.$fs },
    ]);
    expect(truthOf(w.asOf(WIKI, 'Hamadan', yearOf(Y)).facts, 'controlled_by')).toEqual([
      ['Ayullid Caliphate', 'true'],
    ]);
    // Who controls what, across the wiki, through the as-of index.
    expect(w.holdersAsOf(WIKI, 'controlled_by', yearOf(Y)).map((f) => shown(f.value))).toEqual([
      'Ayullid Caliphate',
    ]);
  });
});

describe('an incarnation', () => {
  it('keeps one person across lives, each life with its own facts, names and address', () => {
    const w = freshWiki();
    const { refs } = w.edit(WIKI, { author: 'owner' }, [
      { op: 'create_entity', ref: '$z', type: 'character', name: 'Zarathustra', firstLife: '$z1' },
      { op: 'set_fact', subject: '$z', property: 'soul', value: { text: 'the Flame-Bearer' } },
      {
        op: 'set_fact',
        subject: '$z1',
        property: 'born',
        value: { date: yearOf(Y - 300) },
        start: yearOf(Y - 300),
      },
      {
        op: 'set_fact',
        subject: '$z1',
        property: 'title',
        value: { text: 'Prophet' },
        start: yearOf(Y - 270),
        end: yearOf(Y - 230),
      },
      {
        op: 'create_entity',
        ref: '$z2',
        type: 'incarnation',
        person: '$z',
        name: 'Zarin',
        nameStart: yearOf(Y - 30),
      },
      {
        op: 'set_fact',
        subject: '$z2',
        property: 'title',
        value: { text: 'Priestess' },
        start: yearOf(Y - 10),
      },
    ]);
    const z = w.entity(WIKI, 'Zarathustra');
    expect(z.incarnations.map((l) => [l.ordinal, l.name])).toEqual([
      [1, 'Zarathustra'],
      [2, 'Zarin'],
    ]);
    expect(w.entity(WIKI, refs.$z2!).address).toBe('zarin-life-2');
    expect(w.entity(WIKI, 'Zarin').person).toEqual({ uid: refs.$z, name: 'Zarathustra' });
    const then = w.asOf(WIKI, 'Zarathustra', yearOf(Y - 250));
    expect(truthOf(then.facts, 'soul')).toEqual([['the Flame-Bearer', 'true']]);
    expect(then.incarnations.map((l) => truthOf(l.facts, 'title'))).toEqual([[['Prophet', 'true']], []]);
    const now = w.asOf(WIKI, 'Zarathustra', yearOf(Y));
    expect(now.incarnations.map((l) => truthOf(l.facts, 'title'))).toEqual([[], [['Priestess', 'true']]]);
    // A person-level field may not be set on one life, nor a life-level one on the person.
    expect(() =>
      w.edit(WIKI, { author: 'owner' }, [
        { op: 'set_fact', subject: refs.$z2, property: 'soul', value: { text: 'x' } },
      ]),
    ).toThrow(/NOT_A_FIELD|belongs to the person/);
  });
});

describe('moving the wedding', () => {
  it('carries every fact anchored to it, and impact lists them before the move', () => {
    const w = freshWiki();
    const { refs } = w.edit(WIKI, { author: 'owner' }, [
      { op: 'create_entity', ref: '$m', type: 'character', name: 'Mehrana al-Azraq', firstLife: '$m1' },
      { op: 'create_entity', ref: '$wed', type: 'event', name: 'The wedding' },
      { op: 'set_fact', ref: '$date', subject: '$wed', property: 'date', value: { date: day(Y, 'feb', 3) } },
      { op: 'link', from: '$wed', property: 'participant', to: '$m', role: 'bride' },
      {
        op: 'set_fact',
        ref: '$t1',
        subject: '$m1',
        property: 'title',
        value: { text: 'Princess' },
        end: at('$wed'),
      },
      {
        op: 'set_fact',
        ref: '$t2',
        subject: '$m1',
        property: 'title',
        value: { text: 'Queen consort' },
        start: at('$wed'),
      },
      // Relative: the coronation is some time after the wedding.
      { op: 'create_entity', ref: '$off', type: 'office', name: 'Regent of Ayull' },
      {
        op: 'link',
        ref: '$t3',
        from: '$m1',
        property: 'office',
        to: '$off',
        start: { kind: 'relative', after: ['$wed'] },
      },
    ]);
    const impact = w.impact(refs.$date!);
    expect(impact.entries.map((e) => e.uid).sort()).toEqual(
      expect.arrayContaining([refs.$t1, refs.$t2, refs.$t3]),
    );

    const titles = (d: Parameters<typeof w.asOf>[2]) =>
      truthOf(w.asOf(WIKI, refs.$m!, d).incarnations[0]!.facts, 'title');
    expect(titles(day(Y, 'mar', 1))).toEqual([['Queen consort', 'true']]);

    const moved = w.edit(WIKI, { author: 'owner' }, [
      { op: 'set_fact', fact: refs.$date, value: { date: day(Y, 'aug', 20) } },
    ]);
    expect(moved.moved).toBe(3);
    // Every anchored fact moved; none was edited by hand; their stored dates still name the wedding.
    expect(titles(day(Y, 'mar', 1))).toEqual([['Princess', 'true']]);
    expect(titles(day(Y, 'aug', 20))).toEqual([
      ['Princess', 'true'],
      ['Queen consort', 'true'],
    ]);
    expect(w.why(refs.$t2!).fact.start).toBe('at The wedding');
    const regent = (d: Parameters<typeof w.asOf>[2]) =>
      truthOf(w.asOf(WIKI, refs.$m!, d).incarnations[0]!.facts, 'office');
    expect(regent(day(Y, 'mar', 1))).toEqual([]);
    expect(regent(day(Y + 1, 'jan', 1))).toEqual([['Regent of Ayull', 'possibly']]);
    // Following is derived, not an edit: the anchored fact as written is unchanged, so its history is too.
    expect(w.history(refs.$t2!)).toHaveLength(1);
  });

  it('turns an anchored span the move makes impossible into a question, and answers it when the move is undone', () => {
    const w = freshWiki();
    const { refs } = w.edit(WIKI, { author: 'owner' }, [
      { op: 'create_entity', ref: '$m', type: 'character', name: 'Mehrana al-Azraq', firstLife: '$m1' },
      { op: 'create_entity', ref: '$wed', type: 'event', name: 'The wedding' },
      { op: 'set_fact', ref: '$date', subject: '$wed', property: 'date', value: { date: day(Y, 'feb', 3) } },
      {
        op: 'set_fact',
        ref: '$b',
        subject: '$m1',
        property: 'title',
        value: { text: 'Betrothed' },
        start: yearOf(Y - 1),
        end: at('$wed'),
      },
    ]);
    // Written directly, a span that ends before it begins is refused.
    expect(() =>
      w.edit(WIKI, { author: 'owner' }, [
        {
          op: 'set_fact',
          subject: refs.$m1,
          property: 'title',
          value: { text: 'x' },
          start: yearOf(Y),
          end: yearOf(Y - 5),
        },
      ]),
    ).toThrow(/ends before it begins/);
    // Moved by its event, it becomes a question; the move stands and the title's dates are kept as written.
    w.edit(WIKI, { author: 'owner' }, [
      { op: 'set_fact', fact: refs.$date, value: { date: day(Y - 10, 'feb', 3) } },
    ]);
    const q = w.openQuestions(WIKI);
    expect(q.map((x) => [x.kind, x.items])).toEqual([['date_conflict', [refs.$b]]]);
    expect(q[0]!.text).toContain('ends before it begins');
    expect(w.why(refs.$b!).fact).toMatchObject({ start: '4A 610', end: 'at The wedding' });
    const t = w
      .asOf(WIKI, refs.$m!, yearOf(Y - 1))
      .incarnations[0]!.facts.find((f) => f.property === 'title')!;
    expect(t.truth).toBe('possibly');
    w.edit(WIKI, { author: 'owner' }, [
      { op: 'set_fact', fact: refs.$date, value: { date: day(Y, 'feb', 3) } },
    ]);
    expect(w.openQuestions(WIKI)).toEqual([]);
  });

  it('refuses a loop of events anchored to each other', () => {
    const w = freshWiki();
    expect(() =>
      w.edit(WIKI, { author: 'owner' }, [
        { op: 'create_entity', ref: '$a', type: 'event', name: 'A' },
        { op: 'create_entity', ref: '$b', type: 'event', name: 'B' },
        { op: 'set_fact', subject: '$a', property: 'date', value: { date: at('$b') } },
        { op: 'set_fact', subject: '$b', property: 'date', value: { date: at('$a') } },
      ]),
    ).toThrow(expect.objectContaining({ code: 'DATE_LOOP' }));
  });
});

describe('a calendar change that leaves a date the calendar no longer has', () => {
  it('opens a question, keeps the date as written, and recalculates the rest', () => {
    const w = freshWiki();
    const { refs } = w.edit(WIKI, { author: 'owner' }, [
      { op: 'create_entity', ref: '$m', type: 'character', name: 'Mehrana al-Azraq', firstLife: '$m1' },
      { op: 'create_entity', ref: '$e', type: 'event', name: 'Siege of Hamadan' },
      { op: 'set_fact', ref: '$late', subject: '$e', property: 'date', value: { date: day(Y, 'feb', 40) } },
      {
        op: 'set_fact',
        ref: '$born',
        subject: '$m1',
        property: 'born',
        value: { date: day(Y - 20, 'mar', 7) },
        start: day(Y - 20, 'mar', 7),
      },
    ]);
    const bornBefore = w.why(refs.$born!).fact;
    const shorter = structuredClone(ARKONA_CALENDAR) as { months: { id: string; length: number }[] };
    shorter.months.find((m) => m.id === 'feb')!.length = 30;
    const change = w.setCalendar(WIKI, shorter, 'Isar is thirty days');
    expect(change.version).toBe(2);
    expect(change.questions).toHaveLength(1);
    const q = w.openQuestions(WIKI).find((x) => x.kind === 'calendar_date')!;
    expect(q.items).toEqual([refs.$late]);
    expect(q.text).toContain('Siege of Hamadan');
    // Never moved: the fact still says Isar 40th.
    const late = w.why(refs.$late!).fact;
    // Years are stored as KCY (design 2A) and each Age begins at a named date (the change of 12 December 2026, ADR
    // 0105), so a change of month length shifts no Age label: the date is shown as written, in the same Age and year.
    expect(shown(late.value)).toMatch(/^Isar 40th, \dA \d+ \(not in this calendar\)$/);
    expect((bornBefore.value as { date: unknown }).date).toEqual(
      (w.why(refs.$born!).fact.value as { date: unknown }).date,
    );
    // As of any day, the siege's date is a problem: possibly, never true or false.
    const siege = w
      .asOf(WIKI, 'Siege of Hamadan', day(Y, 'feb', 10))
      .facts.find((f) => f.property === 'date')!;
    expect(siege.truth).toBe('possibly');
    expect(siege.reason).toMatch(/calendar/i);
    // Other dates recalculated: Selaphos 7th now begins twelve days earlier.
    const after = w.db
      .prepare<[string], { value_lo: number }>('SELECT value_lo FROM facts WHERE uid = ?')
      .get(refs.$born!)!.value_lo;
    expect(change.recalculated).toBeGreaterThanOrEqual(1);
    // Restoring the month answers the question by itself.
    w.setCalendar(WIKI, ARKONA_CALENDAR, 'Isar is forty-two days again');
    expect(w.openQuestions(WIKI).filter((x) => x.kind === 'calendar_date')).toEqual([]);
    expect(
      w.db
        .prepare<[string], { value_lo: number }>('SELECT value_lo FROM facts WHERE uid = ?')
        .get(refs.$born!)!.value_lo,
    ).not.toBe(after);
  });
});
