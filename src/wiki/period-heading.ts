/**
 * UI-4 (ADR 0134 amendment, the owner's decision of 24 December 2026): how a picture's period groups it, for an
 * entity's Gallery tab (src/wiki/gallery-page.ts) and a culture's clothes (src/wiki/dress.ts) alike.
 *
 * Pictures are grouped by outfit first (compared by uid). A period splits an outfit only when it says something:
 *
 * - dated (a start or an end): a heading giving the dates, never the words; the same dates go together, earliest first;
 * - a form (undated, at most {@link FORM_MAX} characters, “Vampiric”): a heading giving the form, compared without
 *   regard to capitals or spaces;
 * - anything else (an undated sentence) never makes a heading. It stays on the picture's own page.
 */
import { describer } from './asof.js';
import type { DateSpec } from './dates.js';
import type { WikiStore } from './store.js';

/** The longest undated period that is read as a form; a longer one is a sentence and never groups. */
export const FORM_MAX = 40;

/** A period fact, as stored. */
export interface PeriodFact {
  readonly value_text: string | null;
  readonly start_date: string | null;
  readonly end_date: string | null;
  readonly start_lo: number;
}

/** A period's smaller heading: its key (what groups), its words, and where it goes (dated earliest first, then forms). */
export interface PeriodHeading {
  readonly key: string;
  readonly label: string;
  readonly dated: boolean;
  readonly from: number;
}

const squash = (s: string) => s.normalize('NFKC').trim().replace(/\s+/gu, ' ');

/** Whether an undated period's words are a form (short enough to be one). */
export const isForm = (text: string | null): text is string =>
  !!text && squash(text).length > 0 && squash(text).length <= FORM_MAX;

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** Words for the dates of one period: the date, “From …”, “Until …”, or “… to …”. */
export function datesInWords(store: WikiStore, wikiId: number, p: PeriodFact): string {
  const say = describer(store, wikiId);
  const words = (json: string) => {
    try {
      return say.date(JSON.parse(json) as DateSpec);
    } catch {
      return json;
    }
  };
  const { start_date: start, end_date: end } = p;
  if (start && end)
    return start === end ? capital(words(start)) : `${capital(words(start))} to ${words(end)}`;
  if (start) return `From ${words(start)}`;
  return `Until ${words(end!)}`;
}

/** One period's heading, or null when it says nothing to group by. */
export function periodHeading(store: WikiStore, wikiId: number, p: PeriodFact): PeriodHeading | null {
  if (p.start_date !== null || p.end_date !== null)
    return {
      key: `d:${p.start_date ?? ''}|${p.end_date ?? ''}`,
      label: datesInWords(store, wikiId, p),
      dated: true,
      from: p.start_lo,
    };
  if (isForm(p.value_text)) {
    const label = squash(p.value_text);
    return { key: `f:${label.toLowerCase()}`, label: capital(label), dated: false, from: 0 };
  }
  return null;
}

/**
 * A picture's heading from all its periods: those that say something, together (usually one); null when none does,
 * so the picture goes first under its outfit, with no smaller heading.
 */
export function periodsHeading(
  store: WikiStore,
  wikiId: number,
  periods: readonly PeriodFact[],
): PeriodHeading | null {
  const hs = periods
    .map((p) => periodHeading(store, wikiId, p))
    .filter((h): h is PeriodHeading => h !== null)
    .filter((h, i, all) => all.findIndex((x) => x.key === h.key) === i)
    .sort(byHeading);
  if (!hs.length) return null;
  return {
    key: hs.map((h) => h.key).join('&'),
    label: hs.map((h) => h.label).join('; '),
    dated: hs[0]!.dated,
    from: hs[0]!.from,
  };
}

/** The order of headings under one outfit: none first, then dated earliest first, then forms by their words. */
export function byHeading(a: PeriodHeading | null, b: PeriodHeading | null): number {
  if (!a || !b) return Number(!!a) - Number(!!b);
  return (
    Number(!a.dated) - Number(!b.dated) ||
    (a.dated ? a.from - b.from : 0) ||
    a.label.localeCompare(b.label) ||
    a.key.localeCompare(b.key)
  );
}

/** An outfit heading: the outfits worn together, compared by uid; named by their names. */
export function outfitHeading(outfits: readonly { uid: string; name: string }[]): {
  key: string;
  label: string;
} {
  if (!outfits.length) return { key: '', label: 'No outfit given' };
  const sorted = [...outfits].sort((a, b) => a.name.localeCompare(b.name) || a.uid.localeCompare(b.uid));
  return { key: sorted.map((o) => o.uid).join('&'), label: sorted.map((o) => o.name).join(' & ') };
}

/** UI-4, part 5: the line a write's answer gives when it sets an undated period too long to be a form. */
export const LONG_PERIOD_NOTE = `An undated period of more than ${FORM_MAX} characters is saved, but never groups pictures. A period is a date or a form in a few words (“Vampiric”); if the picture is only undated, leave the period out.`;
