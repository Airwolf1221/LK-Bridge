/**
 * W3b (ADR 0114; W3 part 8): prose shaped like Arkona's, hand-labelled for the names check's false-positive rate. Each
 * proper name a reader would expect to be its own entity is written ⟦so⟧; everything else capitalised (sentence starts,
 * titles alone, months and eras, acronyms, “I”) is not a name. Written for the measurement, from the shapes of the
 * real pages (biographies, chronologies, relationship and culture pages); no text is copied from the live world.
 */
export const ARKONA_PROSE: readonly string[] = [
  'Born in the harbour quarter of ⟦Qadir⟧, ⟦Soraya bint al-Noor⟧ was raised among the ⟦Rangawan⟧ fisher-clans before her adoption into ⟦Khayali⟧ society.',
  'She later served ⟦Sultan Al-Mansur XII⟧ as an envoy to the court of ⟦Shenxia⟧.',
  'In Isar 5A 810 the ⟦Siege of Qadir⟧ broke the old sea-walls, and the city fell within the month.',
  'Her mother, ⟦Thuraiya al-Noor⟧, kept the household accounts and never trusted the ⟦Menkheti⟧ factors.',
  'When the treaty was signed, ⟦Zayn al-Mulk⟧ refused to set his seal beside that of ⟦Lady Emine⟧.',
  'The ⟦Archive of Tides⟧ holds the only copy of the charter, sealed under the authority of the ⟦Court of Dawn⟧.',
  '⟦Mehrana⟧ studied at the ⟦House of Lamps⟧ for nine years before returning to ⟦Jannat al-Khayal⟧.',
  'Some say the Sultan himself ordered the burning; others blame the harbour guilds.',
  'Under the terms of the ⟦Treaty of Seven Rivers⟧, ⟦ibn Rashid⟧ ceded the port and its revenues.',
  'The goddess ⟦Kulu Menkhet⟧ is honoured at every crossing of the river, though few still know her older rites.',
  'After 5A 830 she took the name ⟦Soraya bint al-Noor⟧ and gave up the title of envoy.',
  'Neither the Vizier nor the Emir would speak of it again.',
  '⟦Raiko-no-Ichibane⟧ crossed the strait in the spring, carrying letters from ⟦Kamigawa Miyuki⟧.',
  'The letters spoke of famine in the north and of unrest along the ⟦Jade Road⟧.',
  'By Selaphos the fleet had reached ⟦Port Vael⟧, where ⟦Wen Xiuya⟧ waited with the imperial seal.',
  'It is not known whether ⟦Nesrin⟧ ever met ⟦Zhuang Fangyi⟧ in person.',
  'I record here only what the chronicles of the ⟦Ninth Library⟧ say.',
  'The AI REPOSITORY notes on this page follow the owner’s ruling of 13 December.',
  'Every spring the ⟦Khayali⟧ and the ⟦Menkheti⟧ traded salt and cedar at the border markets.',
  'Queen ⟦Titania⟧ granted ⟦Nahla⟧ safe passage through the ⟦Silver Wood⟧.',
  'Their friendship cooled after the death of ⟦Prince Ludwig von Arnsberg⟧ in the winter campaign.',
  'Rumours of a second marriage were never confirmed by any surviving record.',
  'The ⟦Yue Bailu⟧ estates passed to her cousin, who sold them within a generation.',
  'Later that year, ⟦Ophelia Vane⟧ arrived at court with the dragon ⟦Trazgonar⟧ at her heels.',
  'Few at court welcomed the dragon, and fewer still the woman who had tamed it.',
  'On Kumikas 3rd, 5A 850, ⟦Soraya⟧ died at sea; her body was never recovered.',
  'Her daughter carried the ashes of the house shrine to the ⟦Temple of the Nine Winds⟧.',
  'In the histories of the ⟦Ancient Menkheti⟧, the river is a god and the city its bride.',
  'However, the ⟦Al-Khalid⟧ claim to the harbour rests on a forged deed.',
  'The deed bears the seal of ⟦Al-Mansur XII⟧ but the hand of a later scribe.',
  'North of the river lie the salt flats, and beyond them the hill forts of the ⟦Akashan⟧ clans.',
  'The ⟦Akashan Wishmaker⟧ heritage of the family was spoken of only in private.',
  'Grand Vizier ⟦Hamid⟧ kept a ledger of every debt owed to the throne.',
  'It was said that no debt in that ledger was ever forgiven.',
  'The war ended, as such wars do, with a marriage and a lie.',
  'Under ⟦Shahbanu Leyla⟧ the eastern provinces were reorganised into three satrapies.',
  'Each satrapy sent its tribute in grain, in silver and in sons.',
  'Two years later the plague reached ⟦Qadir⟧ again.',
  'Of the twelve ships that sailed, only the ⟦Morning Gull⟧ returned.',
  'The chronicle ends here; the remaining pages were lost in the fire.',
];

/** The labelled names of a sentence, and the sentence without its marks. */
export function labelled(s: string): { text: string; names: string[] } {
  const names = [...s.matchAll(/⟦([^⟧]+)⟧/gu)].map((m) => m[1]!);
  return { text: s.replace(/[⟦⟧]/gu, ''), names };
}
