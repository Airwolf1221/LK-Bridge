/**
 * W3b (ADR 0114; W3 part 7e): the identity-copy classification rebuilt from W2b.2's lessons, on copies shaped like the
 * twenty lines of the W2b.2 scratch-import report. The genuine disagreements (about ten) are findings; the
 * placeholders, deferrals and differences of wording are not.
 */
import { describe, expect, it } from 'vitest';
import { compareIdentityCopy, type CopyParticipant } from '../../../src/wiki/import/identity-copies.js';

const who = (
  participant: string,
  values: string[],
  former: string[] = [],
  aliases: string[] = [],
): CopyParticipant => ({
  participant,
  names: [participant, ...aliases, participant.split(/\s+/u)[0]!],
  values,
  former,
});

const soraya = who('Soraya bint al-Noor', ['Khayali'], ['Rangawan']);
const zayn = who('Zayn al-Mulk', ['Khayali']);
const thuraiya = who('Thuraiya al-Noor', ['Khayali']);
const emine = who('Emine Karahan', ['Menkheti']);
const miyuki = who('Kamigawa Miyuki', ['Kamigawan'], [], ['Miyuki']);
const kulu = who('Kulu Menkhet', ['Menkheti']);
const raiko = who('Raiko-no-Ichibane', ['Kamigawan']);
const nesrin = who('Nesrin Karahan', ['Menkheti']);
const fangyi = who('Zhuang Fangyi', ['Shenxian'], [], ['Fangyi']);
const xiuya = who('Wen Xiuya', ['Shenxian'], [], ['Xiuya']);
const mansur = who('Al-Mansur XII', ['Ancient Menkheti']);
const nahla = who('Nahla bint Rashid', ['Moon Elf']);
const titania = who('Queen Titania', ['Faerie'], ['Nakai'], ['Titania']);
const kumiko = who('Kawasaki Kumiko', ['Kawasaki'], [], ['Kumiko']);
const ophelia = who('Ophelia Vane', ['Rangawan']);
const trazgonar = who('Trazgonar', ['Draconic']);
const murad = who('Murad', ['Menkheti']);
const leyla = who('Leyla', ['Khayali']);
const mehrana = who('Mehrana al-Khalid', ['Khalidi']);
const nadira = who('Nadira al-Khalid', ['Khayali']);

/** [relationship, copy, participants, the participants it disagrees for ([] when it is not a finding)]. */
const LINES: [string, string, CopyParticipant[], string[]][] = [
  // The genuine disagreements.
  ['Emine & Soraya', 'Emine: Menkheti; Soraya: Rangawan', [emine, soraya], ['Soraya bint al-Noor']],
  ['Kamigawa Miyuki & Soraya', 'Kamigawan; Soraya Menkheti', [miyuki, soraya], ['Soraya bint al-Noor']],
  [
    'Kulu Menkhet & Soraya',
    'Kulu Menkhet: divine person; Soraya: Menkheti (formerly Rangawan)',
    [kulu, soraya],
    ['Kulu Menkhet', 'Soraya bint al-Noor'],
  ],
  [
    'Raiko-no-Ichibane & Soraya',
    'Joint relationship — Raiko-no-Ichibane is Kamigawan; Soraya is Menkheti',
    [raiko, soraya],
    ['Soraya bint al-Noor'],
  ],
  [
    'Soraya & Zayn',
    'Soraya and Zayn Menkheti; both raised at court',
    [soraya, zayn],
    ['Soraya bint al-Noor', 'Zayn al-Mulk'],
  ],
  [
    'Thuraiya & Zayn',
    'Thuraiya Khayali with Akashan Wishmaker heritage; Zayn Menkheti',
    [thuraiya, zayn],
    ['Zayn al-Mulk'],
  ],
  [
    'Nesrin & Zhuang Fangyi',
    'Nesrin: Ancient Menkheti; Zhuang Fangyi: Shenxian',
    [nesrin, fangyi],
    ['Nesrin Karahan'],
  ],
  [
    'Wen Xiuya & Al-Mansur XII',
    'Wen Xiuya: Shenxian; Al-Mansur XII: Menkheti',
    [xiuya, mansur],
    ['Al-Mansur XII'],
  ],
  [
    'Nahla & Titania',
    'Nahla: Faerie; Titania: Faerie (adopted), Nakai (original)',
    [nahla, titania],
    ['Nahla bint Rashid'],
  ],
  // Deferrals, placeholders and wording: not findings.
  ['Ophelia & Trazgonar', 'Unknown naming affiliation', [ophelia, trazgonar], []],
  ['Leyla & Murad', 'Not applicable to this relationship', [leyla, murad], []],
  ['Leyla & Murad (2)', 'Not applicable — shared relationship page', [leyla, murad], []],
  ['Leyla & Murad (3)', 'Not applicable - shared relationship (Murad: Menkheti)', [leyla, murad], []],
  ['Emine & Nesrin', 'Joint relationship — see each participant', [emine, nesrin], []],
  ['Emine & Kulu', "Separately owned by each participant's identity page", [emine, kulu], []],
  ['Fangyi & Xiuya', 'Not assigned by this source', [fangyi, xiuya], []],
  ['Miyuki & Raiko', 'Unestablished', [miyuki, raiko], []],
  ['Leyla & Murad (4)', 'Leyla and Murad retain individual naming cultures', [leyla, murad], []],
  ['Mehrana & Nadira', 'Mehrana: Khalidi; Nadira: governed by her own identity owner', [mehrana, nadira], []],
  ['Kumiko & Titania', 'Kawasaki; Nakai (historical)', [kumiko, titania], []],
  [
    'Thuraiya & Zayn (2)',
    'Thuraiya follows the Khayali naming culture; Zayn’s is Khayali',
    [thuraiya, zayn],
    [],
  ],
  [
    'Soraya & Thuraiya',
    'Soraya: Khayali (adopted), formerly Rangawan; Thuraiya: Khayali',
    [soraya, thuraiya],
    [],
  ],
];

describe('the identity copies, rebuilt (W3b part 7e)', () => {
  it.each(LINES)('%s: “%s”', (_rel, copy, participants, disagreeing) => {
    const v = compareIdentityCopy(copy, participants);
    if (disagreeing.length) expect(v).toEqual({ kind: 'disagree', who: disagreeing });
    else expect(v.kind).not.toBe('disagree');
  });

  it('finds about ten disagreements in the live-shaped lines, and none among the others', () => {
    const found = LINES.flatMap(([rel, copy, ps]) => {
      const v = compareIdentityCopy(copy, ps);
      return v.kind === 'disagree' ? v.who.map((w) => `${rel}: ${w}`) : [];
    });
    expect(found).toHaveLength(11);
  });

  it('classifies a placeholder lead-in, a deferral and a time qualifier', () => {
    expect(compareIdentityCopy('Not applicable to this relationship', [leyla, murad])).toEqual({
      kind: 'placeholder',
    });
    expect(compareIdentityCopy('Unknown naming affiliation', [ophelia, trazgonar])).toEqual({
      kind: 'deferral',
    });
    // A former value, marked as such, agrees; unmarked, it is not the current one.
    expect(compareIdentityCopy('Soraya: Rangawan (original)', [soraya]).kind).toBe('agree');
    expect(compareIdentityCopy('Soraya: Rangawan', [soraya]).kind).toBe('disagree');
    // A participant whose own value defers is not compared.
    expect(compareIdentityCopy('Rangawan', [who('Ilse', ['unknown'])]).kind).toBe('not_compared');
  });
});
