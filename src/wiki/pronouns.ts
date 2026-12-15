/**
 * W4f (ADR 0135): pronouns. A character's pronouns are a fact of one life (`pronouns`, a vocabulary field of the
 * character type at the life level), dated like any fact: she/her, he/him, they/them, it/its, and what the owner adds
 * (a new value says its forms: subject/object/possessive, e.g. xe/xem/xyr). Agents record them where the prose
 * consistently uses them, as a plain fix; code never infers them. The reader's words about a person follow them:
 * "Every name she has had", "Hide her names". A character with none recorded reads "their"; any other type "its".
 */
import type { AsOf } from './service.js';
import type { TypeFieldInput } from './type-changes.js';
import { PRONOUNS_FIELD_DEF } from './types.js';

export const PRONOUN_VALUES: readonly string[] = PRONOUNS_FIELD_DEF.values!;

/** The field as a type change gives it (the W4f pass adds it so to a wiki made before; the starting types have it). */
export const PRONOUNS_FIELD: TypeFieldInput = {
  key: 'pronouns',
  label: 'Pronouns',
  value: 'vocabulary',
  values: [...PRONOUN_VALUES],
  level: 'life',
  single: true,
  about: PRONOUNS_FIELD_DEF.about!,
};

export interface PronounForms {
  /** The recorded value, or null when none is recorded (the forms are then the default for the type). */
  readonly value: string | null;
  /** she, he, they, it. */
  readonly subject: string;
  /** her, him, them, it. */
  readonly object: string;
  /** her, his, their, its. */
  readonly possessive: string;
  /** "has" or (they) "have". */
  readonly has: 'has' | 'have';
}

const KNOWN: Record<string, Omit<PronounForms, 'value'>> = {
  'she/her': { subject: 'she', object: 'her', possessive: 'her', has: 'has' },
  'he/him': { subject: 'he', object: 'him', possessive: 'his', has: 'has' },
  'they/them': { subject: 'they', object: 'them', possessive: 'their', has: 'have' },
  'it/its': { subject: 'it', object: 'it', possessive: 'its', has: 'has' },
};

/**
 * The forms of a recorded value; with none, a person's (a type with lives, or a life) are "they/their", anything
 * else's "it/its".
 */
export function pronounForms(value: string | null, person: boolean): PronounForms {
  if (value) {
    const known = KNOWN[value.toLowerCase()];
    if (known) return { value, ...known };
    const [subject = 'they', object = subject, possessive = object] = value.split('/').map((s) => s.trim());
    return { value, subject, object, possessive, has: subject.toLowerCase() === 'they' ? 'have' : 'has' };
  }
  return { value: null, ...(person ? KNOWN['they/them']! : KNOWN['it/its']!) };
}

/**
 * The pronouns recorded as of a date: on a life, its own; on a person, the preferred life's (the reader's: the life
 * the date falls in) else the latest life with one at that date. Null when none is recorded.
 */
export function pronounsAt(at: Pick<AsOf, 'facts' | 'incarnations'>, preferredLife?: string): string | null {
  const own = at.facts.find((f) => f.property === 'pronouns' && f.truth !== 'false');
  if (own && typeof own.value === 'string') return own.value;
  const lives = [...at.incarnations].sort(
    (a, b) => Number(b.uid === preferredLife) - Number(a.uid === preferredLife) || b.ordinal - a.ordinal,
  );
  for (const l of lives) {
    const f = l.facts.find((x) => x.property === 'pronouns' && x.truth !== 'false');
    if (f && typeof f.value === 'string') return f.value;
  }
  return null;
}
