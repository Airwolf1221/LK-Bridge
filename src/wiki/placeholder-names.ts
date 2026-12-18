/**
 * W3b.2 (ADR 0117): whether a name field's value is a placeholder, not a name.
 *
 * W7a.3 (ADR 0145, decision 4): moved here unchanged from the importer's identity copies
 * (`src/wiki/import/identity-copies.ts`), which have gone; the name checks and the write path use it.
 */
const hasWords = (s: string) => /[\p{L}\p{N}]/u.test(s);

/** A placeholder lead-in: the copy is a placeholder unless a later part attributes a vocabulary term to a participant. */
const LEAD_IN =
  /^\s*(?:not applicable(?:\s+to\s+[^;:()[\]{}—–-]*)?|n\/a|multiple|joint(?:ly)?(?:\s+(?:relationship|owned|held|shared))?|shared(?:\s+(?:relationship|between\s+(?:both|the participants|them)|by both))?)\b/iu;
/** A part that only describes or defers: it agrees with anything. */
const DESCRIBE =
  /\b(?:separately (?:owned|established)|owned separately|not assigned(?: by this source)?|unassigned|unestablished|not established|not yet established|unknown|undetermined|unspecified|unrecorded|not recorded|to be determined|tbd|not parsed as|retains? (?:their |her |his )?(?:individual|own|separate)\b[^;]*?\bnaming\b|individual naming (?:cultures?|histor(?:y|ies))|governed by (?:her|his|their|its) own identity(?: owner)?|own identity owner|see (?:her|his|their|its|each|both)? ?(?:own )?(?:page|identity|record|participants?)|(?:is )?the divine mantle|divine person|mononym)\b/iu;
/** Words that, beside a placeholder or a deferral, carry no name of their own (“None established”, “none yet”). */
const NAME_FILLER =
  /\b(?:established|yet|so far|currently|at present|given|known|recorded|assigned|specified|determined|confirmed|noted|listed|applicable|this|source|none|no|nil|not|n\/a|na)\b/giu;
/** A placeholder written as punctuation alone (“?”, “—”, “…”). */
const NO_NAME = /^[\s?\-–—…./]*$/u;

/**
 * W3b.2 (ADR 0117), on W3b.1's recognisers (ADR 0116): whether a name field's value (an alias, a former name, a
 * surname, a given name) is a placeholder, not a name. It is one when nothing is left once the identity copies' own
 * placeholder lead-in (`LEAD_IN`: “Not applicable”, “n/a” …) and describe-or-defer phrases (`DESCRIBE`: “Unestablished”,
 * “Unknown”, “not assigned by this source”, “see her own page” …) are set aside, with the filler words a name field
 * adds to them (“None established”, “None yet”, “None recorded”), brackets and punctuation. A name that only contains
 * such a word (“Unknown Soldier”, “Nonesuch”, “Established One”) is a name.
 */
export function isPlaceholderName(value: string): boolean {
  const v = value.trim();
  if (barePlaceholder(v)) return true;
  // W4a (ADR 0119, L1): a placeholder followed only by a scope or time qualifier (“None established for the
  // relationship as a whole”, “Unknown in this source”, “None at present”) is still a placeholder.
  const q = QUALIFIER.exec(v);
  return q !== null && q.index > 0 && barePlaceholder(v.slice(0, q.index));
}

function barePlaceholder(v: string): boolean {
  if (NO_NAME.test(v)) return true;
  NAME_FILLER.lastIndex = 0;
  const rest = v
    .replace(LEAD_IN, ' ')
    .replace(new RegExp(DESCRIBE.source, 'giu'), ' ')
    .replace(NAME_FILLER, ' ');
  NAME_FILLER.lastIndex = 0;
  return !hasWords(rest);
}

/**
 * W4a (ADR 0119, L1): where a scope or time qualifier begins (“for …”, “in this source”, “at present”, “as a whole”,
 * “until …”), after a word and a space, so that what comes before it can be read on its own.
 */
const QUALIFIER =
  /\s[([]?(?:for|in (?:this|the|that|each|either|both|any)|at (?:present|this|the)|as (?:a whole|yet|of)|until|during|so far|currently|presently|to date|yet)\b/iu;
