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

/** Version 2. Each match preserves its source spelling for the audit evidence. */
const wordChars = String.raw`\p{L}\p{M}\p{N}_`;
const word = `[${wordChars}]+`;
const gap = `[^${wordChars}.!?…！？。]+`;
const bounded = (pattern: string) => new RegExp(`(?<![${wordChars}])(?:${pattern})(?![${wordChars}])`, 'iu');
const dateWord = String.raw`(?<dateWord>dates?|days?|years?|month|timing|chronology)`;
const qualifier = String.raw`(?:(?:exact|precise|specific|actual|original)\s+)?`;
const negativeVerb = String.raw`(?:has|have)\s+not\s+been`;
const verb = String.raw`(?:is|are|was|were|remains?|${negativeVerb})`;
const status = String.raw`unknown|unestablished|uncertain|unrecorded|undetermined|unspecified|not\s+(?:established|recorded|known)`;

const EXPLICIT_PATTERNS_V2 = [
  bounded(
    String.raw`${qualifier}${dateWord}(?:${gap}${word}){0,6}?${gap}` +
      String.raw`(?:(?<negativeStatus>${negativeVerb}\s+(?:established|recorded|known))|(?:${verb}\s+)?(?<status>${status}))`,
  ),
  bounded(String.raw`(?<status>unknown|uncertain|no\s+recorded)\s+(?<dateWord>date)`),
  bounded(String.raw`of\s+(?<status>unestablished)\s+(?<dateWord>date)`),
  bounded(String.raw`at\s+an\s+(?<status>unrecorded)\s+(?<dateWord>date)`),
  bounded(String.raw`no\s+(?<dateWord>date)\s+(?:is|was)\s+recorded`),
];

export function explicitPhrase(text: string) {
  let first: RegExpExecArray | undefined;
  for (const pattern of EXPLICIT_PATTERNS_V2) {
    const match = pattern.exec(text);
    if (match && (!first || match.index < first.index)) first = match;
  }
  if (!first?.groups) return undefined;
  return {
    quote: first[0],
    dateWord: first.groups.dateWord!,
    statusPhrase: first.groups.negativeStatus ?? first.groups.status ?? first[0],
  };
}

const name = String.raw`\p{Lu}[\p{L}\p{M}'’\-]*`;
const namedAnchor = new RegExp(
  String.raw`\b(?:[Aa]fter|[Bb]efore|[Ff]ollowing)\s+(?:the\s+)?${name}(?:\s+(?:(?:of|the|and|at|in)\s+)*${name})*(?![\p{L}\p{N}_])`,
  'u',
);
const elapsed =
  /\b(?:later\s+that\s+year|(?:\d[\d,]*|one|two|three|four|five|six|seven|eight|nine|ten)\s+years?\s+(?:later|afterwards))\b/iu;

export const relativeAnchor = (text: string) => namedAnchor.exec(text)?.[0] ?? elapsed.exec(text)?.[0];
export const unknownSlot = (text: string) => /^(?:unknown|undated)$/iu.test(text.trim());
export const dateField = (field: string | null) =>
  /^(?:founded|born|died|date|temporal scope)$/iu.test(field?.split(' / ').at(-1)?.trim() ?? '');
