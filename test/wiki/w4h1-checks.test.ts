/**
 * W4h.1 (ADR 0147): the checks after the third round of agents (FB-059, FB-061, FB-067, FB-071), and the once-only
 * recheck. Each filed sentence raises nothing now, and each check still finds a real mismatch beside it, so nothing is
 * switched off.
 */
import { describe, expect, it } from 'vitest';
import { checkLifeSpans, checkProse } from '../../src/wiki/checks/live.js';
import { normName } from '../../src/wiki/checks/names.js';
import type { BlockContent, Inline } from '../../src/wiki/content.js';
import { cleanTextDate } from '../../src/wiki/written-dates.js';
import {
  NAMING_CULTURE,
  runUpgrades,
  W4H_CHECKS_REASON,
  W4H_CHECKS_RECHECK,
} from '../../src/wiki/upgrades.js';
import type { WikiService } from '../../src/wiki/service.js';
import { importTypedWiki, WIKI } from './helpers.js';
import { IMPORT } from './w5a-tools.js';

const t = (text: string): Inline => ({ type: 'text', text });
const m = (entity: string, words: string): Inline => ({ type: 'mention', entity, words });
const p = (...content: Inline[]): BlockContent => ({ type: 'paragraph', content });

function world(o: { sorayaBorn?: boolean } = {}) {
  const w = importTypedWiki();
  const d = (text: string) => {
    const r = cleanTextDate(w.calendar(WIKI), text);
    if (!r) throw new Error(`no date: ${text}`);
    return r;
  };
  const r = w.edit(WIKI, IMPORT, [
    // FB-059: Takamori Ayame, called Soraya bint al-Noor from 4A 30.
    {
      op: 'create_entity',
      ref: '$s',
      type: 'character',
      name: 'Takamori Ayame',
      firstLife: '$s1',
      nameStart: d('4A 1'),
    },
    { op: 'rename_entity', entity: '$s', name: 'Soraya bint al-Noor', start: d('4A 30') },
    ...(o.sorayaBorn === false
      ? []
      : [{ op: 'set_fact' as const, subject: '$s1', property: 'born', value: { date: d('4A 1') } }]),
    { op: 'create_entity', ref: '$kulu', type: 'character', name: 'Kulu Menkhet', firstLife: '$kulu1' },
    { op: 'create_entity', ref: '$fp', type: 'office', name: 'Flame Prophet' },
    // FB-061: Koenigreich Volkbirn, founded on Jehet 19th, 4A 30; the conflicts from 4A 23 to 4A 33.
    { op: 'create_entity', ref: '$v', type: 'polity', name: 'Koenigreich Volkbirn' },
    { op: 'create_entity', ref: '$vf', type: 'event', name: 'Founding of Koenigreich Volkbirn' },
    { op: 'set_fact', subject: '$vf', property: 'date', value: { date: d('Jehet 19th, 4A 30') } },
    { op: 'set_fact', subject: '$vf', property: 'participant', role: 'founded', value: { entity: '$v' } },
    { op: 'create_entity', ref: '$war', type: 'event', name: 'Kurostahl Fourth Age unification conflicts' },
    {
      op: 'set_fact',
      subject: '$war',
      property: 'date',
      value: { date: { kind: 'span', from: d('Isar 40th, 4A 23'), to: d('Malakh 26th, 4A 33') } as never },
    },
    // FB-067: Hinano, a Therian of Fujimatsuan naming culture; someone else's culture is called Therian.
    { op: 'create_entity', ref: '$h', type: 'character', name: 'Hinano', firstLife: '$h1' },
    { op: 'set_fact', subject: '$h1', property: 'species', value: { text: 'Therian' } },
    { op: 'set_fact', subject: '$h1', property: 'culture', value: { text: 'Fujimatsuan' } },
    { op: 'create_entity', ref: '$o', type: 'character', name: 'Okiku', firstLife: '$o1' },
    { op: 'set_fact', subject: '$o1', property: 'culture', value: { text: 'Therian' } },
    { op: 'set_fact', subject: '$o1', property: 'species', value: { text: 'Elven' } },
    { op: 'create_entity', ref: '$kumiko', type: 'character', name: 'Kumiko', firstLife: '$kumiko1' },
    // FB-071: two Salmas, a Sun Elf and a Vitra.
    { op: 'create_entity', ref: '$salma', type: 'character', name: 'Salma', firstLife: '$salma1' },
    { op: 'set_fact', subject: '$salma1', property: 'species', value: { text: 'Sun Elf' } },
    { op: 'create_entity', ref: '$sr', type: 'character', name: 'Salma al-Rimali', firstLife: '$sr1' },
    { op: 'set_fact', subject: '$sr1', property: 'species', value: { text: 'Vitra' } },
    { op: 'create_entity', ref: '$vitra', type: 'species', name: 'Vitra' },
    { op: 'create_entity', ref: '$narin', type: 'character', name: 'Narin al-Rimali', firstLife: '$narin1' },
    { op: 'create_document', ref: '$doc', entity: '$kumiko', name: 'Biography' },
    { op: 'create_document', ref: '$srdoc', entity: '$sr', name: 'Character Core' },
  ]).refs as Record<string, string>;
  const put = (doc: string, ...content: Inline[]) =>
    w.store.block(
      w.edit(WIKI, IMPORT, [{ op: 'insert_block', ref: '$x', document: doc, content: p(...content) }]).refs
        .$x!,
    );
  const check = (doc: string, ...content: Inline[]) =>
    checkProse(w.store, w.wiki(WIKI).id, [put(doc, ...content).id]).found.map((f) => f.text);
  const participate = (o: { start?: string; end?: string; role?: string }) => {
    const e = w.edit(WIKI, IMPORT, [
      {
        op: 'set_fact',
        ref: '$pf',
        subject: r.$war!,
        property: 'participant',
        role: o.role ?? 'kingdom from 4A 30, eventual victor',
        value: { entity: r.$v! },
        ...(o.start ? { start: d(o.start) } : {}),
        ...(o.end ? { end: d(o.end) } : {}),
      },
    ]);
    const fact = w.store.fact(e.refs.$pf!);
    return {
      fact,
      found: checkLifeSpans(w.store, w.wiki(WIKI).id, [
        { kind: 'fact', id: fact.id, before: null, after: {} },
      ]).found,
    };
  };
  return { w, r, d, put, check, participate };
}

/** FB-059's sentence, with “born” and a later clause's date. */
const sorayaSentence = (r: Record<string, string>, born: Inline) => [
  m(r.$s!, 'Soraya'),
  t(', born '),
  born,
  t(', is a nine-tailed Foxian Kitsune whom '),
  m(r.$kulu!, 'Kulu Menkhet'),
  t(' rescued from the burning shrine, when appointing her '),
  m(r.$fp!, 'Flame Prophet'),
  t(' in 4A 47.'),
];

describe('FB-059: “born X” is judged at birth, and a subordinate clause keeps its date', () => {
  it('the filed sentence raises nothing, with or without a birth date', () => {
    for (const sorayaBorn of [true, false]) {
      const { r, check } = world({ sorayaBorn });
      expect(check(r.$doc!, ...sorayaSentence(r, m(r.$s!, 'Takamori Ayame')))).toEqual([]);
      // Linked by name, not mention.
      expect(check(r.$doc!, ...sorayaSentence(r, t('Takamori Ayame')))).toEqual([]);
    }
  });

  it('a name not held at birth is still raised, judged at birth and not at 4A 47', () => {
    const { r, check } = world();
    const found = check(r.$doc!, ...sorayaSentence(r, m(r.$s!, 'Soraya bint al-Noor')));
    expect(found).toHaveLength(1);
    expect(found[0]).toMatch(/was called “Soraya bint al-Noor” at birth, a name not held then/u);
    expect(found[0]).toMatch(/then the name was “Takamori Ayame”/u);
  });

  it('with no birth date, the order of names decides: a name ordered after the first is raised', () => {
    const { w, r, check } = world({ sorayaBorn: false });
    expect(check(r.$doc!, ...sorayaSentence(r, m(r.$s!, 'Soraya bint al-Noor')))).toEqual([]);
    w.edit(WIKI, IMPORT, [
      { op: 'order_names', entity: r.$s!, names: ['Takamori Ayame', 'Soraya bint al-Noor'] },
    ]);
    expect(check(r.$doc!, ...sorayaSentence(r, m(r.$s!, 'Takamori Ayame')))).toEqual([]);
    const found = check(r.$doc!, ...sorayaSentence(r, m(r.$s!, 'Soraya bint al-Noor')));
    expect(found).toHaveLength(1);
    expect(found[0]).toMatch(
      /was born “Soraya bint al-Noor”, but .* names in order begin with “Takamori Ayame”/u,
    );
  });

  it('a date in a “when” clause is not lent to a naming in the main clause; one in the main clause still counts', () => {
    const { r, check } = world();
    // Soraya bint al-Noor from 4A 30: the date of the appointment is not the date of the calling.
    expect(
      check(
        r.$doc!,
        t('She was called '),
        m(r.$s!, 'Soraya bint al-Noor'),
        t(' by the shrine-keepers, when '),
        m(r.$kulu!, 'Kulu Menkhet'),
        t(' named her '),
        m(r.$fp!, 'Flame Prophet'),
        t(' in 4A 10.'),
      ),
    ).toEqual([]);
    const found = check(
      r.$doc!,
      t('In 4A 10 she was called '),
      m(r.$s!, 'Soraya bint al-Noor'),
      t(' by the shrine-keepers.'),
    );
    expect(found).toHaveLength(1);
    expect(found[0]).toMatch(/was called “Soraya bint al-Noor” in 4A 10, a name not held then/u);
  });
});

describe('FB-061: a participant is judged by its own start and end', () => {
  it('a kingdom taking part from the day it was founded raises nothing', () => {
    const { participate } = world();
    expect(participate({ start: 'Jehet 19th, 4A 30' }).found).toEqual([]);
    expect(participate({ start: 'Jehet 19th, 4A 30', end: 'Malakh 26th, 4A 33' }).found).toEqual([]);
  });

  it('a participation that starts before the founding is still raised, in its own words', () => {
    const { participate } = world();
    const { found } = participate({ start: 'Isar 40th, 4A 25' });
    expect(found).toHaveLength(1);
    expect(found[0]!.text).toMatch(
      /^Koenigreich Volkbirn takes part in Kurostahl Fourth Age unification conflicts \(from Isar 40th, 4A 25\), possibly before Koenigreich Volkbirn’s founding/u,
    );
  });

  it('a participation that ends before the founding is certainly before it', () => {
    const { participate } = world();
    const { found } = participate({ start: 'Isar 40th, 4A 24', end: 'Isar 40th, 4A 26' });
    expect(found).toHaveLength(1);
    expect(found[0]!.text).toMatch(
      /\(from Isar 40th, 4A 24 to Isar 40th, 4A 26\), certainly before Koenigreich Volkbirn’s founding/u,
    );
  });

  it('without its own dates, the event’s whole span is used as before', () => {
    const { participate } = world();
    const { found } = participate({});
    expect(found).toHaveLength(1);
    expect(found[0]!.text).toMatch(/possibly before Koenigreich Volkbirn’s founding \(Jehet 19th, 4A 30\)/u);
  });
});

describe('FB-067: a vocabulary word is compared with every field it names', () => {
  it('“her Therian daughter” agrees with her race, though Therian is also a naming culture', () => {
    const { r, check } = world();
    expect(
      check(
        r.$doc!,
        m(r.$kumiko!, 'Kumiko'),
        t('’s Lunar Palace household is affectionate. '),
        m(r.$h!, 'Hinano'),
        t(' is her Therian daughter and head maid, bright and loving while holding the household together.'),
      ),
    ).toEqual([]);
  });

  it('a word agreeing with none of her values is still raised', () => {
    const { r, check } = world();
    // Elven is a race (Okiku's) and agrees with neither Hinano's race nor her culture.
    const found = check(r.$doc!, m(r.$h!, 'Hinano'), t(' is her Elven daughter.'));
    expect(found).toHaveLength(1);
    expect(found[0]).toMatch(/calls Hinano Elven, but Hinano’s race is Therian/u);
  });
});

describe('FB-071: the subject is the longest name written, and its own page prefers it', () => {
  const sentence = (r: Record<string, string>, race: Inline) => [
    t('Salma al-Rimali is a '),
    race,
    t(' of the al-Rimali family and one of '),
    m(r.$narin!, 'Narin al-Rimali'),
    t('’s closest confidantes.'),
  ];

  it('“Salma al-Rimali is a Vitra” raises nothing, on her page or another', () => {
    const { r, check } = world();
    expect(check(r.$srdoc!, ...sentence(r, m(r.$vitra!, 'Vitra')))).toEqual([]);
    expect(check(r.$doc!, ...sentence(r, t('Vitra')))).toEqual([]);
  });

  it('a real mismatch is found against Salma al-Rimali herself, never the other Salma', () => {
    const { r, check } = world();
    const found = check(r.$doc!, ...sentence(r, t('Sun Elf')));
    expect(found).toHaveLength(1);
    expect(found[0]).toMatch(/calls Salma al-Rimali Sun Elf, but Salma al-Rimali’s race is Vitra/u);
  });

  it('“Salma” on her own page is Salma al-Rimali; elsewhere it is the Salma it names', () => {
    const { r, check } = world();
    expect(check(r.$srdoc!, t('Salma is a Vitra of the al-Rimali family.'))).toEqual([]);
    const found = check(r.$doc!, t('Salma is a Vitra of the al-Rimali family.'));
    expect(found).toHaveLength(1);
    expect(found[0]).toMatch(/calls Salma Vitra, but Salma’s race is Sun Elf/u);
  });

  it('a shorter name inside a longer written one that names nothing is never read alone', () => {
    const { r, check } = world();
    expect(check(r.$doc!, t('Salma al-Qadir is a Vitra.'))).toEqual([]);
  });

  it('words that still name several entities, with nothing to prefer one, raise nothing', () => {
    const { w, r, check } = world();
    w.edit(WIKI, IMPORT, [
      { op: 'create_entity', ref: '$x', type: 'character', name: 'Salma', firstLife: '$x1' },
      { op: 'set_fact', subject: '$x1', property: 'species', value: { text: 'Sun Elf' } },
    ]);
    expect(check(r.$doc!, t('Salma is a Vitra of the al-Rimali family.'))).toEqual([]);
  });
});

describe('the once-only recheck (w4h-checks-recheck)', () => {
  /** A finding as the checks before W4h raised it. */
  function stored(w: WikiService, o: { key: string; entity: string; item: ['block' | 'fact', number] }) {
    const uid = `fi_w4h${o.key.length}${Math.random().toString(36).slice(2, 8)}`;
    w.db
      .prepare(
        `INSERT INTO findings (uid, wiki_id, kind, key, entity_id, item_kind, item_id, text, details, state, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'as filed', '{}', 'open', 1)`,
      )
      .run(
        uid,
        w.wiki(WIKI).id,
        o.key.split(':')[0],
        o.key,
        w.store.entity(o.entity).id,
        o.item[0],
        o.item[1],
      );
    return uid;
  }

  it('resolves the four filed findings on their sentences, keeps a real one open, and does nothing twice', () => {
    const { w, r, put, participate } = world();
    const uidOf = (id: string) => w.store.entity(id).uid;
    // fi_x7n89wzbdaa299ry (FB-059).
    const b59 = put(r.$doc!, ...sorayaSentence(r, m(r.$s!, 'Takamori Ayame')));
    const f59 = stored(w, {
      key: `prose:${b59.uid}:${uidOf(r.$s!)}:name:${normName('Takamori Ayame')}:4A 47`,
      entity: r.$s!,
      item: ['block', b59.id],
    });
    // fi_y051nkp3by4mreby (FB-061).
    const { fact } = participate({ start: 'Jehet 19th, 4A 30' });
    const f61 = stored(w, { key: `lifespan:${fact.uid}:before`, entity: r.$v!, item: ['fact', fact.id] });
    // fi_6tcwgykzqry49w85 (FB-067).
    const b67 = put(r.$doc!, m(r.$h!, 'Hinano'), t(' is her Therian daughter and head maid.'));
    const f67 = stored(w, {
      key: `prose:${b67.uid}:${uidOf(r.$h!)}:culture:therian`,
      entity: r.$h!,
      item: ['block', b67.id],
    });
    // fi_7hqqk1f0nwxcpg3z (FB-071).
    const b71 = put(
      r.$srdoc!,
      t('Salma al-Rimali is a '),
      m(r.$vitra!, 'Vitra'),
      t(' of the al-Rimali family and one of '),
      m(r.$narin!, 'Narin al-Rimali'),
      t('’s closest confidantes.'),
    );
    const f71 = stored(w, {
      key: `prose:${b71.uid}:${uidOf(r.$salma!)}:species:vitra`,
      entity: r.$salma!,
      item: ['block', b71.id],
    });
    // A real one, still found.
    const real = put(r.$doc!, m(r.$h!, 'Hinano'), t(' is her Elven daughter.'));
    const found = checkProse(w.store, w.wiki(WIKI).id, [real.id]).found;
    expect(found).toHaveLength(1);
    const fReal = stored(w, { key: found[0]!.key, entity: r.$h!, item: ['block', real.id] });

    const [report] = runUpgrades(w, [W4H_CHECKS_RECHECK]);
    expect(report!.counts).toMatchObject({ checked: 5, resolved: 4, prose: 3, lifespan: 1, stillOpen: 1 });
    const state = (uid: string) =>
      w.db
        .prepare<[string], { state: string; reason: string | null }>(
          'SELECT state, reason FROM findings WHERE uid = ?',
        )
        .get(uid)!;
    for (const uid of [f59, f61, f67, f71])
      expect(state(uid)).toEqual({ state: 'resolved', reason: W4H_CHECKS_REASON });
    expect(state(fReal).state).toBe('open');
    expect(W4H_CHECKS_REASON).toMatch(/W4h/u);
    expect(runUpgrades(w, [W4H_CHECKS_RECHECK])).toEqual([]);
  });
});

it('FB-073 distinguishes a culture predicated of someone from the object of a verb', () => {
  const { check, r } = world();
  for (const words of [
    ' was cultivating Fujimatsuan political relations.',
    ' was required to adopt Fujimatsuan institutions.',
  ])
    expect(check(r.$doc!, m(r.$o!, 'Okiku'), t(words))).toEqual([]);
  expect(check(r.$doc!, m(r.$o!, 'Okiku'), t(' was Fujimatsuan.'))).toHaveLength(1);
  expect(check(r.$doc!, t('The Fujimatsuan '), m(r.$o!, 'Okiku'), t(' arrived.'))).toHaveLength(1);
});
it('FB-080 uses a birth date in the naming clause instead of the first birth', () => {
  const { check, r } = world();
  expect(
    check(r.$doc!, t('She was born '), m(r.$s!, 'Soraya bint al-Noor'), t(', Camue 1st, 4A 49.')),
  ).toEqual([]);
});

it('FB-080 checks a dated birth in a later life against that life and still catches the wrong name', () => {
  const { w, r, d, check } = world();
  w.edit(WIKI, IMPORT, [
    { op: 'set_fact', subject: r.$s1, property: 'died', value: { date: d('4A 29') } },
    {
      op: 'create_entity',
      type: 'incarnation',
      person: r.$s,
      name: 'Soraya bint al-Noor',
      nameStart: d('Camue 1st, 4A 49'),
      ref: '$second',
    },
    { op: 'set_fact', subject: '$second', property: 'born', value: { date: d('Camue 1st, 4A 49') } },
  ]);
  const born = (name: string) =>
    check(r.$doc!, t('She was born '), m(r.$s!, name), t(' on Camue 1st, 4A 49.'));
  expect(born('Soraya bint al-Noor')).toEqual([]);
  expect(born('Takamori Ayame')).toHaveLength(1);
});

it('FB-096 seeds one naming culture per life without moving belonging and uses it for prose', () => {
  const { w, r, check } = world();
  const claim = (word: string) => check(r.$doc!, m(r.$o!, 'Okiku'), t(' was ' + word + '.'));
  expect(claim('Fujimatsuan')).toHaveLength(1);
  const report = runUpgrades(w, [NAMING_CULTURE])[0]!;
  expect(report.counts).toMatchObject({ seeded: 1, revisions: [expect.any(String)] });
  expect(runUpgrades(w, [NAMING_CULTURE])).toEqual([]);
  for (const type of ['character', 'incarnation'])
    expect(w.store.typeDef(w.wiki(WIKI).id, type)?.fields).toContainEqual(
      expect.objectContaining({
        key: 'naming_culture',
        value: 'entity',
        entityTypes: ['culture'],
        level: 'incarnation',
        single: true,
      }),
    );
  expect(claim('Fujimatsuan')).toHaveLength(1);
  const set = w.edit(WIKI, IMPORT, [
    { op: 'create_entity', type: 'culture', name: 'Fujimatsuan', ref: '$c' },
    { op: 'set_fact', subject: r.$o1, property: 'naming_culture', value: { entity: '$c' }, ref: '$n' },
  ]);
  expect(set.overlaps ?? []).toEqual([]);
  expect(claim('Fujimatsuan')).toEqual([]);
  expect(claim('Therian')).toContainEqual(expect.stringContaining('naming culture is Fujimatsuan'));
  const second = w.edit(WIKI, { author: 'owner' }, [
    { op: 'create_entity', type: 'culture', name: 'Menkheti', ref: '$c' },
    { op: 'set_fact', subject: r.$o1, property: 'naming_culture', value: { entity: '$c' } },
  ]);
  expect(second.overlaps?.map((pair) => pair.property)).toEqual(['naming_culture']);
  w.revert(WIKI, second.revision, { author: 'owner' });
  w.revert(WIKI, set.revision, { author: 'owner' });
  expect(claim('Fujimatsuan')).toHaveLength(1);
  w.revert(WIKI, (report.counts.revisions as string[])[0]!, { author: 'owner' });
  expect(w.store.typeDef(w.wiki(WIKI).id, 'character')?.fields.some((f) => f.key === 'naming_culture')).toBe(
    false,
  );
});
