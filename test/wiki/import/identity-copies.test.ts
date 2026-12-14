/**
 * W3b.1 (ADR 0115): identity-copy findings from positive evidence only. The 36 copies are the ones the owner's live
 * import of 14 December 2026 reported as disagreeing (52 findings, about 25 of them false), with the participants'
 * values as that report gives them. On the rebuilt reading they make six findings (one per participant and field) and
 * the enrichment notes; nothing else.
 */
import { describe, expect, it } from 'vitest';
import {
  compareIdentityCopy,
  readIdentityCopies,
  readIdentityCopy,
  vocabulary,
  type CopyInput,
  type CopyParticipant,
} from '../../../src/wiki/import/identity-copies.js';

type P = CopyParticipant & { id: string };
/** A participant: display name, values (a string per fact), given name, aliases. */
const who = (participant: string, values: string[], given?: string, aliases: string[] = []): P => ({
  id: participant,
  participant,
  names: [participant, ...aliases, given ?? participant.split(/\s+/u)[0]!],
  values,
});

// The wiki's vocabulary, as its facts give it (the naming cultures, surnames and given names the wiki uses). Volkbirner
// and Mizuno are deliberately absent: an earlier value outside the vocabulary is still an enrichment note.
const CULTURES = [
  'Menkheti',
  'Ancient Menkheti',
  'Salahadic Menkheti',
  'Rangawan',
  'Canthan',
  'Falkenreicher',
  'Shahravi',
  'Khayali',
  'Fujimatsuan',
  'Draconic',
  'Vitran',
  'Velaran',
  'Orzheni',
  'Naglfari',
  'Faerie',
  'Moon Elven',
  'Kamigawan',
  'Shenxian',
];
const SURNAMES = ['al-Sabri', 'al-Khalid', 'Ishikawa', 'Karahan', 'Zhuang', 'Yue', 'al-Noor', 'Kaviyan'];
const GIVEN = [
  'Kumiko',
  'Isamu',
  'Himari',
  'Nesrin',
  'Fangyi',
  'Sakura',
  'Svetlana',
  'Yakov',
  'Soraya',
  'Zayn',
];
const VOCAB = {
  culture: vocabulary(CULTURES),
  surname: vocabulary(SURNAMES),
  given_name: vocabulary(GIVEN),
} as Record<string, ReturnType<typeof vocabulary>>;
const vocabOf = (property: string) => VOCAB[property]!;

// Participants, with their values for the copy's field.
const c = {
  miyabi: who('Asagiri Miyabi', ['Rangawan'], 'Miyabi'),
  rhelissa: who('Rhelissa Maerielle', ['Moon Elven']),
  remielle: who('Remielle', ['Vitran'], undefined, ['Saerynth']),
  bahram: who('Bahram Kaviyan', ['Shahravi']),
  aansiya: who('Aansiya al-Noor', ['Shahravi']),
  dilara: who('Dilara al-Khalid', ['Menkheti']),
  nahla: who('Nahla Abd al-Khalid', ['Menkheti (original); Menkheti (adopted)', 'Menkheti']),
  emine: who('Emine al-Noor', ['Khayali']),
  soraya: who('Soraya bint al-Noor', ['Khayali']),
  miyuki: who('Kamigawa Miyuki', ['Rangawan'], 'Miyuki'),
  haru: who('Kamigawa Haru', ['Rangawan'], 'Haru'),
  yamato: who('Katsuragi Yamato', ['Rangawan'], 'Yamato'),
  friedrich: who('Friedrich IV von Eisenwald', ['Falkenreicher']),
  kumiko: who('Kawasaki Kumiko', ['Fujimatsuan'], 'Kumiko'),
  isamu: who('Miyazaki Isamu', ['Fujimatsuan'], 'Isamu'),
  titania: who('Queen Titania', ['Faerie'], undefined, ['Titania']),
  kulu: who('Kulu Menkhet', ['Ancient Menkheti']),
  daryavan: who('Daryavan al-Khalid', ['Shahravi']),
  ulkun: who('Mehrana al-Ulkun', [
    "Early Ulkun name's naming culture unestablished; later Menkheti regnal identity",
    'Menkheti',
  ]),
  azraq: who('Mehrana al-Azraq', []),
  naeri: who('Naeri Abd al-Khalid', ['Vitran']),
  rashad: who('Rashad al-Khalid', ['Menkheti']),
  nesrin: who('Nesrin Karahan', ['Ancient Menkheti']),
  fangyi: who('Zhuang Fangyi', ['Canthan'], 'Fangyi'),
  sirin: who('Sirin I ir Osmanoglu', ['Velaran']),
  aayid: who('Aayid ar Osmanoglu', ['Orzheni']),
  zayn: who('Zayn al-Mulk', ['Khayali']),
  thuraiya: who('Thuraiya al-Noor', ['Khayali']),
  xiuya: who('Wen Xiuya', ['Canthan'], 'Xiuya'),
  mansur: who('Al-Mansur XII', ['Ancient Menkheti']),
  elyssarae: who('Elyssarae Thali', ['Vitran']),
  svetlana: who('Zapolyarna Svetlana Valerievna', ['Naglfari'], 'Svetlana'),
  yakov: who('Nozdryov Yakov Dmitrievich', ['Naglfari'], 'Yakov'),
};
const surnameOf = (p: P, values: string[]): P => ({ ...p, values });

const NC = (page: string, value: string, ps: P[]): CopyInput => ({
  page,
  key: 'Naming Culture',
  property: 'culture',
  value,
  participants: ps,
});
const SN = (page: string, value: string, ps: P[]): CopyInput => ({
  page,
  key: 'Family / Surname',
  property: 'surname',
  value,
  participants: ps,
});
const GN = (page: string, value: string, ps: P[]): CopyInput => ({
  page,
  key: 'Personal / Given Name',
  property: 'given_name',
  value,
  participants: ps,
});

/** The 36 copies of the live import of 14 December 2026, as its report lists them. */
const COPIES: CopyInput[] = [
  NC(
    'Asagiri Miyabi & Rhelissa Maerielle',
    'Draconic and Moon Elf original identities; Rangawan later name for Miyabi',
    [c.miyabi, c.rhelissa],
  ),
  NC('Asagiri Miyabi & Saerynth', 'Draconic original identities; later Rangawan naming for Miyabi', [
    c.miyabi,
    c.remielle,
  ]),
  NC('Bahram Kaviyan & Aansiya Kaviyan', 'Bahram: Volkbirner, adopted Shahravi; Aansiya: Shahravi', [
    c.bahram,
    c.aansiya,
  ]),
  NC(
    'Dilara al-Khalid & Nahla',
    'Participants: Menkheti (Dilara); Faerie (original) and Menkheti (adopted) (Nahla)',
    [c.dilara, c.nahla],
  ),
  NC('Emine al-Noor & Soraya bint al-Noor', 'Both adopted Menkheti; formerly House Takamori Rangawan', [
    c.emine,
    c.soraya,
  ]),
  SN('Halime al-Sabri & Nadira al-Khalid', 'al-Sabri (Halime); al-Khalid (Nadira, later surname)', [
    who('Halime al-Sabri', ['al-Sabri']),
    who('Nadira al-Khalid', ['al-Khalid']),
  ]),
  SN('Ishikawa Rei & Ishikawa Takamasa', 'Ishikawa (both spouses; Rei was born Mizuno)', [
    who('Ishikawa Rei', ['Ishikawa'], 'Rei'),
    who('Ishikawa Takamasa', ['Ishikawa'], 'Takamasa'),
  ]),
  NC('Kamigawa Miyuki & Kamigawa Haru', 'Both Rangawan; Haru is High Human, Miyuki is Foxian Kitsune', [
    c.miyuki,
    c.haru,
  ]),
  NC('Kamigawa Miyuki & Soraya bint al-Noor', 'Miyuki Rangawan; Soraya Menkheti (formerly Rangawan)', [
    c.miyuki,
    c.soraya,
  ]),
  NC(
    'Katsuragi Yamato & Friedrich IV von Eisenwald',
    'Multiple - Yamato Rangawan (formerly Falkenreicher); Friedrich Falkenreicher',
    [c.yamato, c.friedrich],
  ),
  NC(
    'Kawasaki Kumiko & Miyazaki Isamu',
    'Both participants: Fujimatsuan; Kumiko also has historical Vitran cultural inheritance',
    [c.kumiko, c.isamu],
  ),
  GN(
    'Kawasaki Kumiko & Miyazaki Isamu',
    'Not applicable - jointly owned relationship; Kumiko and Isamu are the participants',
    [
      { ...c.kumiko, values: ['Kumiko'] },
      { ...c.isamu, values: ['Isamu'] },
    ],
  ),
  NC('Kawasaki Kumiko & Queen Titania', 'Kumiko: Fujimatsuan; Himari: Fujimatsuan then Faerie sovereign', [
    c.kumiko,
    c.titania,
  ]),
  GN('Kawasaki Kumiko & Queen Titania', 'Kumiko; Himari (historical); Titania mantle', [
    { ...c.kumiko, values: ['Kumiko'] },
    { ...c.titania, values: ['Himari (original given name); Titania is the divine mantle'] },
  ]),
  NC('Kulu Menkhet & Soraya bint al-Noor', 'Soraya Menkheti (adopted); Kulu divine person', [
    c.kulu,
    c.soraya,
  ]),
  NC('Mehrana I al-Khalid & Daryavan Arshama', 'Menkheti and Shahravi', [c.daryavan, c.ulkun]),
  GN(
    'Miyubi Sakura & Masamune-no-Hitotachi',
    'Sakura for Miyubi; Masamune-no-Hitotachi is not parsed as a given name',
    [who('Miyubi Sakura', ['Sakura'], 'Sakura')],
  ),
  SN('Murket & Yue Bailu', 'Murket: none (mononym); Bailu: Yue (adopted 3A 235)', [
    who('Murket', [
      'None - Old Shenxian adopted mononym',
      'None - adopted Old Shenxian mononym; former Mekhbet component unresolved',
    ]),
    who('Yue Bailu', ['Yue'], 'Bailu'),
  ]),
  NC(
    'Naeri Abd al-Khalid & Mehrana II al-Khalid',
    'Naeri: Menkheti upbringing and Vitran provenance; Mehrana: Menkheti',
    [c.naeri, c.azraq],
  ),
  NC(
    'Nahla Abd al-Khalid & Mehrana II al-Khalid',
    'Faerie, Menkheti and adopted identities in shared historical context',
    [c.nahla, c.azraq],
  ),
  NC('Nahla Abd al-Khalid & Rashad al-Khalid', 'Faerie and Menkheti cultural contexts', [c.nahla, c.rashad]),
  NC('Nahla Abd al-Khalid & Titania', 'Faerie and Sidhe cultural context', [c.nahla, c.titania]),
  SN('Nesrin Karahan & Zhuang Fangyi', 'Karahan for Nesrin; Zhuang for Fangyi (formerly Reuna al-Awal)', [
    surnameOf(c.nesrin, ['Karahan']),
    surnameOf(c.fangyi, ['Zhuang']),
  ]),
  NC(
    'Nesrin Karahan & Zhuang Fangyi',
    "Menkheti for Nesrin; Fangyi's Menkheti and acquired Canthan cultural identity are separately established",
    [c.nesrin, c.fangyi],
  ),
  GN('Nesrin Karahan & Zhuang Fangyi', 'Nesrin; Fangyi (formerly Reuna)', [
    surnameOf(c.nesrin, ['Nesrin']),
    surnameOf(c.fangyi, ['Fangyi']),
  ]),
  NC(
    'Raiko-no-Ichibane & Soraya bint al-Noor',
    'Soraya Menkheti (formerly Rangawan); Raiko Sacred Blade individual identity',
    [c.soraya],
  ),
  NC(
    'Rashad al-Khalid, Mehrana II al-Khalid & Nahla Abd al-Khalid',
    'Menkheti and Faerie cultural contexts',
    [c.rashad, c.azraq, c.nahla],
  ),
  NC('Remielle & Elyssarae Thali', 'Participants retain their individual Draconic/Vitran naming histories', [
    c.remielle,
    c.elyssarae,
  ]),
  NC(
    'Sirin I ir Osmanoglu & Aayid ar Osmanoglu',
    'Sirin: Velaran; Aayid: Orzheni by birth, with adopted Velaran dynastic and sovereign naming.',
    [c.sirin, c.aayid],
  ),
  NC('Soraya bint al-Noor & Zayn al-Mulk', 'Soraya and Zayn Menkheti; Soraya formerly Rangawan', [
    c.soraya,
    c.zayn,
  ]),
  NC('Thuraiya al-Noor & Zayn al-Mulk', 'Thuraiya Khayali with Akashan Wishmaker heritage; Zayn Menkheti', [
    c.thuraiya,
    c.zayn,
  ]),
  NC('Wen Xiuya & Al-Mansur XII', 'Menkheti historical marriage; later Canthan name Wen Xiuya', [
    c.xiuya,
    c.mansur,
  ]),
  NC('Wen Xiuya & Zhuang Fangyi', 'Canthan present personal names; historical Menkheti identities', [
    c.xiuya,
    c.fangyi,
  ]),
  SN(
    'Zadi & Mehrana II al-Khalid',
    'Not applicable - joint relationship; Zadi is a mononym and Mehrana bears al-Khalid',
    [who('Zadi', ['None — mononym']), surnameOf(c.azraq, [])],
  ),
  NC(
    'Zapolyarna Svetlana Valerievna & Nozdryov Yakov Dmitrievich',
    "Naglfari (both social identities); Draconic (Lazzissath's native culture)",
    [c.svetlana, c.yakov],
  ),
  GN(
    'Zapolyarna Svetlana Valerievna & Nozdryov Yakov Dmitrievich',
    'Not applicable - jointly owned relationship (Svetlana; Yakov)',
    [
      { ...c.svetlana, values: ['Svetlana'] },
      { ...c.yakov, values: ['Yakov'] },
    ],
  ),
];

describe('identity copies from positive evidence (W3b.1): the live import of 14 December', () => {
  const r = readIdentityCopies(COPIES, vocabOf);

  it('holds all 36 copies of the report', () => {
    expect(COPIES).toHaveLength(36);
  });

  it('makes one finding per participant and field, with every page behind it, and nothing else', () => {
    expect(
      r.findings.map((f) => [f.participant, f.key, f.terms.map((t) => t.term), f.pages.map((p) => p.page)]),
    ).toEqual([
      ['Al-Mansur XII', 'Naming Culture', ['Menkheti'], ['Wen Xiuya & Al-Mansur XII']],
      ['Emine al-Noor', 'Naming Culture', ['Menkheti'], ['Emine al-Noor & Soraya bint al-Noor']],
      [
        'Nahla Abd al-Khalid',
        'Naming Culture',
        ['Faerie'],
        [
          'Dilara al-Khalid & Nahla',
          'Nahla Abd al-Khalid & Mehrana II al-Khalid',
          'Nahla Abd al-Khalid & Rashad al-Khalid',
          'Nahla Abd al-Khalid & Titania',
          'Rashad al-Khalid, Mehrana II al-Khalid & Nahla Abd al-Khalid',
        ],
      ],
      ['Nesrin Karahan', 'Naming Culture', ['Menkheti'], ['Nesrin Karahan & Zhuang Fangyi']],
      [
        'Soraya bint al-Noor',
        'Naming Culture',
        ['Menkheti'],
        [
          'Emine al-Noor & Soraya bint al-Noor',
          'Kamigawa Miyuki & Soraya bint al-Noor',
          'Kulu Menkhet & Soraya bint al-Noor',
          'Raiko-no-Ichibane & Soraya bint al-Noor',
          'Soraya bint al-Noor & Zayn al-Mulk',
        ],
      ],
      [
        'Zayn al-Mulk',
        'Naming Culture',
        ['Menkheti'],
        ['Soraya bint al-Noor & Zayn al-Mulk', 'Thuraiya al-Noor & Zayn al-Mulk'],
      ],
    ]);
  });

  it('gives Nahla’s as her original culture, made by Dilara & Nahla and supported by the four pages that name nobody', () => {
    const nahla = r.findings.find((f) => f.participant === 'Nahla Abd al-Khalid')!;
    expect(nahla.terms).toEqual([{ term: 'Faerie', canon: 'faerie', vocab: true, mark: 'earlier' }]);
    expect(nahla.pages.filter((p) => !p.support).map((p) => p.page)).toEqual(['Dilara al-Khalid & Nahla']);
    expect(nahla.text).toBe(
      '5 relationship pages “Dilara al-Khalid & Nahla”, “Nahla Abd al-Khalid & Mehrana II al-Khalid”, “Nahla Abd al-Khalid & Rashad al-Khalid”, “Nahla Abd al-Khalid & Titania” and “Rashad al-Khalid, Mehrana II al-Khalid & Nahla Abd al-Khalid” give Nahla Abd al-Khalid’s Naming Culture as “Faerie” (as an earlier value), but Nahla Abd al-Khalid’s own is “Menkheti (original); Menkheti (adopted)” and “Menkheti”.',
    );
    const emine = r.findings.find((f) => f.participant === 'Emine al-Noor')!;
    expect(emine.terms).toEqual([{ term: 'Menkheti', canon: 'menkheti', vocab: true, mark: 'adopted' }]);
  });

  it('records earlier and adopted values the facts do not hold as enrichment notes, never findings', () => {
    expect(r.notes.map((n) => [n.participant, n.key, n.value, n.mark, n.pages])).toEqual([
      [
        'Aayid ar Osmanoglu',
        'Naming Culture',
        'Velaran',
        'adopted',
        ['Sirin I ir Osmanoglu & Aayid ar Osmanoglu'],
      ],
      ['Bahram Kaviyan', 'Naming Culture', 'Volkbirner', 'earlier', ['Bahram Kaviyan & Aansiya Kaviyan']],
      ['Ishikawa Rei', 'Family / Surname', 'Mizuno', 'earlier', ['Ishikawa Rei & Ishikawa Takamasa']],
      [
        'Katsuragi Yamato',
        'Naming Culture',
        'Falkenreicher',
        'earlier',
        ['Katsuragi Yamato & Friedrich IV von Eisenwald'],
      ],
      // Naeri's “Menkheti upbringing” reads as an earlier value: a note, not a finding.
      [
        'Naeri Abd al-Khalid',
        'Naming Culture',
        'Menkheti',
        'earlier',
        ['Naeri Abd al-Khalid & Mehrana II al-Khalid'],
      ],
      ['Remielle', 'Naming Culture', 'Draconic', 'earlier', ['Asagiri Miyabi & Saerynth']],
      [
        'Soraya bint al-Noor',
        'Naming Culture',
        'Rangawan',
        'earlier',
        [
          'Kamigawa Miyuki & Soraya bint al-Noor',
          'Raiko-no-Ichibane & Soraya bint al-Noor',
          'Soraya bint al-Noor & Zayn al-Mulk',
        ],
      ],
      ['Zhuang Fangyi', 'Family / Surname', 'Reuna al-Awal', 'earlier', ['Nesrin Karahan & Zhuang Fangyi']],
      ['Zhuang Fangyi', 'Personal / Given Name', 'Reuna', 'earlier', ['Nesrin Karahan & Zhuang Fangyi']],
    ]);
    expect(r.notes.find((n) => n.participant === 'Katsuragi Yamato')!.text).toBe(
      'The relationship page “Katsuragi Yamato & Friedrich IV von Eisenwald” names an earlier naming culture, Falkenreicher, that Katsuragi Yamato’s facts don’t record.',
    );
  });

  it('reads the placeholders and the parts that only describe or defer as agreeing', () => {
    const kind = (page: string, key: string) =>
      r.readings.find((x) => x.copy.page === page && x.copy.key === key)!.reading.kind;
    expect(kind('Kawasaki Kumiko & Miyazaki Isamu', 'Personal / Given Name')).toBe('placeholder');
    expect(kind('Zapolyarna Svetlana Valerievna & Nozdryov Yakov Dmitrievich', 'Personal / Given Name')).toBe(
      'placeholder',
    );
    expect(kind('Zadi & Mehrana II al-Khalid', 'Family / Surname')).toBe('placeholder');
    expect(kind('Remielle & Elyssarae Thali', 'Naming Culture')).toBe('deferral');
  });
});

describe('the reading, rule by rule', () => {
  const soraya: P = { ...c.soraya, former: ['Rangawan'] };
  it('needs a vocabulary term attributed to the participant', () => {
    // Lacking their value is no finding; a term outside the vocabulary is none either.
    expect(compareIdentityCopy('Soraya: court-raised', [soraya], VOCAB.culture)).toEqual({ kind: 'agree' });
    expect(compareIdentityCopy('Soraya: Menkheti', [soraya], VOCAB.culture)).toEqual({
      kind: 'disagree',
      who: ['Soraya bint al-Noor'],
    });
    // Every attribution form.
    for (const v of [
      'Menkheti (Soraya)',
      'Menkheti for Soraya',
      'Soraya Menkheti',
      'Soraya bint al-Noor: Menkheti',
    ])
      expect(compareIdentityCopy(v, [soraya, c.zayn], VOCAB.culture)).toEqual({
        kind: 'disagree',
        who: ['Soraya bint al-Noor'],
      });
    for (const v of [
      'Both Menkheti',
      'Menkheti (both)',
      'Both participants: Menkheti',
      'Menkheti (both spouses)',
    ])
      expect(compareIdentityCopy(v, [soraya, c.zayn], VOCAB.culture)).toEqual({
        kind: 'disagree',
        who: ['Soraya bint al-Noor', 'Zayn al-Mulk'],
      });
  });

  it('lets a part naming nobody agree, never find, unless the copy names the others', () => {
    expect(compareIdentityCopy('Menkheti', [soraya, c.zayn], VOCAB.culture)).toEqual({ kind: 'agree' });
    expect(compareIdentityCopy('Menkheti; Zayn: Khayali', [soraya, c.zayn], VOCAB.culture)).toEqual({
      kind: 'disagree',
      who: ['Soraya bint al-Noor'],
    });
  });

  it('compares an earlier value with every value held, and finds only against a recorded original', () => {
    expect(compareIdentityCopy('Soraya: Khayali, formerly Rangawan', [soraya], VOCAB.culture).kind).toBe(
      'agree',
    );
    const r = readIdentityCopy('Soraya: Khayali, formerly Shahravi', [soraya], VOCAB.culture);
    expect(r.kind === 'read' && r.disagree).toEqual([]);
    expect(r.kind === 'read' && r.notes.map((n) => n.claim.term)).toEqual(['Shahravi']);
    expect(compareIdentityCopy('Faerie (original)', [c.nahla], VOCAB.culture).kind).toBe('agree');
    expect(compareIdentityCopy('Nahla: Faerie (original)', [c.nahla], VOCAB.culture).kind).toBe('disagree');
  });

  it('keeps a placeholder lead-in a placeholder unless a later part attributes a term', () => {
    expect(compareIdentityCopy('Not applicable to this relationship', [soraya], VOCAB.culture)).toEqual({
      kind: 'placeholder',
    });
    expect(
      compareIdentityCopy('Joint relationship — see each participant', [soraya], VOCAB.culture).kind,
    ).toBe('placeholder');
    expect(
      compareIdentityCopy(
        'Not applicable - shared relationship (Zayn: Menkheti)',
        [soraya, c.zayn],
        VOCAB.culture,
      ),
    ).toEqual({ kind: 'disagree', who: ['Zayn al-Mulk'] });
    expect(compareIdentityCopy('Unknown naming affiliation', [soraya], VOCAB.culture).kind).toBe('deferral');
  });

  it('lists a copy with nobody to compare with apart', () => {
    expect(compareIdentityCopy('Khalidi', [], VOCAB.culture)).toEqual({
      kind: 'not_compared',
      why: 'the relationship has no resolved participant',
    });
    expect(
      compareIdentityCopy('Soraya: Khalidi', [{ ...soraya, values: [], former: [] }], VOCAB.culture),
    ).toEqual({
      kind: 'not_compared',
      why: 'no participant has a value of their own',
    });
  });

  it('joins a term to its aliases', () => {
    const v = vocabulary(['Moon Elven', 'Khayali'], [['Moon Elves', 'Moon Elven', 'Moon Elf']]);
    const ilse = who('Ilse', ['Moon Elven']);
    expect(compareIdentityCopy('Ilse: Moon Elf', [ilse], v).kind).toBe('agree');
    expect(compareIdentityCopy('Ilse: Khayali', [ilse], v).kind).toBe('disagree');
  });
});
