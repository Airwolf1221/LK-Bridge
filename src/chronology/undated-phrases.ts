/** Version 1. Each entry describes a date. Bare markers are reserved for structural date slots. */
const states = ['unknown', 'unestablished', 'uncertain', 'not recorded', 'unrecorded'] as const;
export const EXPLICIT_PHRASES_V1 = [
  ...states.flatMap((state) =>
    ['date', 'date is', 'date was', 'date remains'].map((start) => `${start} ${state}`),
  ),
  'date not known',
  'date is not known',
  'date was not known',
  'no recorded date',
  'no date is recorded',
  'no date was recorded',
  'date not established',
  'date is not established',
  'date was not established',
  'date has not been established',
  'date has not been recorded',
  'unknown date',
  'uncertain date',
  'of unestablished date',
  'at an unrecorded date',
] as const;

const explicit = new RegExp(
  `(?<![\\p{L}\\p{N}_])(?:${EXPLICIT_PHRASES_V1.join('|').replaceAll(' ', '\\s+')})(?![\\p{L}\\p{N}_])`,
  'iu',
);
const name = String.raw`\p{Lu}[\p{L}\p{M}'’\-]*`;
const namedAnchor = new RegExp(
  String.raw`\b(?:[Aa]fter|[Bb]efore|[Ff]ollowing)\s+(?:the\s+)?${name}(?:\s+(?:(?:of|the|and|at|in)\s+)*${name})*(?![\p{L}\p{N}_])`,
  'u',
);
const elapsed =
  /\b(?:later\s+that\s+year|(?:\d[\d,]*|one|two|three|four|five|six|seven|eight|nine|ten)\s+years?\s+(?:later|afterwards))\b/iu;

export const explicitPhrase = (text: string) => explicit.exec(text)?.[0];
export const relativeAnchor = (text: string) => namedAnchor.exec(text)?.[0] ?? elapsed.exec(text)?.[0];
export const unknownSlot = (text: string) => /^(?:unknown|undated)$/iu.test(text.trim());
export const dateField = (field: string | null) =>
  /^(?:founded|born|died|date|temporal scope)$/iu.test(field?.split(' / ').at(-1)?.trim() ?? '');
