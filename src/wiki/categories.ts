/**
 * R1.2 (ADR 0151, amendment 1; the owner's decisions of 18 December 2026): event categories. Pure (no database), so the
 * reader shares it with the server.
 *
 * The categories are the event type's own `category` field: a vocabulary, one value at a time, whose values in order
 * are the list and whose `colours` give each its colour. Every change to the list (a category added, recoloured,
 * moved, removed) is a type change, so it is a revision on Review with Revert, refused while events use what it takes
 * away, and made from a chat only with the owner's words (`wiki_type`). An event's category is an ordinary fact.
 *
 * Colours: a category's colour marks its cards (a stripe and the line's marker) and fills its chip. It must stand out
 * against a card in both themes (3:1, as a graphic), and its chip's text is black or white, whichever reads better,
 * which must reach 4.5:1. A colour that falls short is refused, saying why.
 */

/** The event field that holds the category. */
export const CATEGORY_FIELD = 'category';

/** The list the bridge seeds once (the owner's decision), in order, with colours that pass in both themes. */
export const SEED_CATEGORIES: readonly { readonly name: string; readonly colour: string }[] = [
  { name: 'Historical', colour: '#9a6b2f' },
  { name: 'Political', colour: '#3d6fb0' },
  { name: 'Military', colour: '#c9432f' },
  { name: 'Personal', colour: '#3a7f49' },
  { name: 'Religious & Divine', colour: '#a8862a' },
  { name: 'Magical', colour: '#8a5cc2' },
  { name: 'Relationships', colour: '#c2477e' },
];

/** The neutral track of events without a category. */
export const UNCATEGORISED = { name: 'Uncategorised', colour: '#77746c' } as const;

/** What the category field says to agents (the Types page and `wiki_guide` topic types show it). */
export const CATEGORY_ABOUT =
  'What kind of event it is, one of the list. Set it from what the event is (a battle Military, a coronation Political, a marriage Relationships); the list is the owner’s.';

/** The cards' surfaces, light and dark (ui/src/styles.css `--panel`). */
export const SURFACES = { light: '#ffffff', dark: '#21201d' } as const;
const TEXT = { black: '#111111', white: '#ffffff' } as const;
/** A graphic against its surface (WCAG 1.4.11), and text on the chip (1.4.3). */
export const GRAPHIC_MIN = 3;
export const TEXT_MIN = 4.5;

export const HEX = /^#[0-9a-f]{6}$/;

function channel(c: number): number {
  const s = c / 255;
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

/** A colour's relative luminance (WCAG). */
export function luminance(hex: string): number {
  const n = parseInt(hex.slice(1), 16);
  return 0.2126 * channel((n >> 16) & 255) + 0.7152 * channel((n >> 8) & 255) + 0.0722 * channel(n & 255);
}

/** The contrast ratio of two colours (1 to 21). */
export function contrast(a: string, b: string): number {
  const x = luminance(a);
  const y = luminance(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

export interface ColourCheck {
  /** The chip's text colour. */
  readonly text: string;
  readonly textRatio: number;
  /** Against a card, light and dark. */
  readonly light: number;
  readonly dark: number;
  readonly ok: boolean;
  /** Why not, in words (empty when it passes). */
  readonly why: string;
}

/** How a colour reads: its chip's text and its contrast with the cards in both themes. */
export function checkColour(hex: string): ColourCheck {
  const c = hex.toLowerCase();
  const black = contrast(c, TEXT.black);
  const white = contrast(c, TEXT.white);
  const text = black >= white ? TEXT.black : TEXT.white;
  const textRatio = Math.max(black, white);
  const light = contrast(c, SURFACES.light);
  const dark = contrast(c, SURFACES.dark);
  const why: string[] = [];
  if (light < GRAPHIC_MIN) why.push(`too light against a light card (${light.toFixed(1)}:1, at least 3:1)`);
  if (dark < GRAPHIC_MIN) why.push(`too dark against a dark card (${dark.toFixed(1)}:1, at least 3:1)`);
  if (textRatio < TEXT_MIN)
    why.push(`its chip's text would be hard to read (${textRatio.toFixed(1)}:1, at least 4.5:1)`);
  return { text, textRatio, light, dark, ok: why.length === 0, why: why.join('; ') };
}

export interface Category {
  readonly name: string;
  readonly colour: string;
}

/** The categories a definition of the event type holds, in order (none: no `category` field). */
export function categoriesOf(
  event:
    | {
        readonly fields: readonly {
          readonly key: string;
          readonly values?: readonly string[] | undefined;
          readonly colours?: Readonly<Record<string, string>> | undefined;
        }[];
      }
    | null
    | undefined,
): Category[] {
  const f = event?.fields.find((x) => x.key === CATEGORY_FIELD);
  return (f?.values ?? []).map((name) => ({ name, colour: f?.colours?.[name] ?? UNCATEGORISED.colour }));
}
