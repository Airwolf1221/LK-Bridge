/**
 * W4d.3 (ADR 0130, item 14; BR-003, BR-007, BR-008): the wiki's types in words, read from its own type records, for
 * `wiki_guide` topic `types`: each type with its fields, what each holds (text, an entity of some types, a date, a
 * number, or one of a vocabulary), whether it holds one value at a time or many, and, for a type with lives, whether a
 * fact belongs to the person or to one life.
 */
import { SINGLE_VALUED } from './revisions.js';
import { WikiError, type WikiStore } from './store.js';
import { commonFields, type FieldDef } from './types.js';

export interface FieldGuide {
  readonly field: string;
  readonly label: string;
  readonly holds: string;
  readonly values?: readonly string[];
  readonly entityTypes?: readonly string[];
  /** “one at a time” (a second overlapping value is warned of) or “many”. */
  readonly count: 'one at a time' | 'many';
  /** For a type with lives: where a fact of it belongs. */
  readonly belongsTo?: 'the person' | 'one life' | 'the person or one life';
  /** W4f: a line for agents, what it holds and when to record it (when the type change gave one). */
  readonly about?: string;
}

export interface TypeGuide {
  readonly type: string;
  readonly label: string;
  /** Its entities are persons with lives (incarnations). */
  readonly lives: boolean;
  readonly lifecycle?: readonly string[];
  /** W4f: a line for agents (when the type change gave one). */
  readonly about?: string;
  readonly fields: readonly FieldGuide[];
}

const HOLDS: Record<FieldDef['value'], string> = {
  text: 'text',
  entity: 'an entity',
  date: 'a date',
  number: 'a number',
  enum: 'one of a vocabulary',
  recurring: 'a recurring date (every year on Azah 16th)',
};

export function typesGuide(store: WikiStore, wikiId: number): TypeGuide[] {
  return store.typeKeys(wikiId).flatMap((key) => {
    const def = store.typeDef(wikiId, key);
    if (!def) return [];
    const lives = def.incarnations === true || key === 'incarnation';
    const fields = [...commonFields(def), ...def.fields].map((f): FieldGuide => {
      // W4i (ADR 0150): a name is one at a time too (aliases and retrospective names aside).
      const single = f.single ?? SINGLE_VALUED.has(f.key);
      return {
        field: f.key,
        label: f.label,
        holds:
          f.value === 'entity' && f.entityTypes
            ? `an entity (${f.entityTypes.join(' or ')})`
            : HOLDS[f.value],
        ...(f.values ? { values: f.values } : {}),
        ...(f.entityTypes ? { entityTypes: f.entityTypes } : {}),
        count: single ? 'one at a time' : 'many',
        ...(lives
          ? {
              belongsTo:
                f.level === 'person'
                  ? 'the person'
                  : f.level === 'incarnation'
                    ? 'one life'
                    : 'the person or one life',
            }
          : {}),
        ...(f.about ? { about: f.about } : {}),
      };
    });
    return [
      {
        type: key,
        label: def.label,
        lives: def.incarnations === true,
        ...(def.lifecycle ? { lifecycle: def.lifecycle } : {}),
        ...(def.about ? { about: def.about } : {}),
        fields,
      },
    ];
  });
}

export const TYPES_GUIDE =
  'The wiki’s types, read from the wiki itself: each with its fields, what each holds (text, an entity of the types named, a date, a number, or one of a vocabulary: values), and whether it holds one value at a time (a second that overlaps is warned of; date each with start and end) or many. A type with lives (a character) keeps a fact on the person or on one life (an incarnation): belongsTo says which. A field not listed is refused, naming the type’s fields; a type not listed is refused, naming the types. An entity made as the wrong type (a ship made as equipment) becomes the right one with the retype operation ({op: "retype", entity, type, fields: {old: new}}), revertible, refused in words if a fact fits nowhere. A lifecycle stage (founded, reformed, dissolved…) is not a field: it is an event (with its date) whose participant fact names the entity with that stage as its role; a dissolved entity keeps its names. A type or field changes only when the owner asks in this conversation: wiki_type, with ownerWords.';

/** W4f: past this many characters the types topic lists the types, and each type is read on its own (`type`). */
export const TYPES_PAGE_CHARS = 24_000;

/** W4f: the types topic, whole when it fits, else a list of the types with a page for each (`type: character`). */
export function typesTopic(
  store: WikiStore,
  wikiId: number,
  type?: string,
):
  | { types: TypeGuide[] }
  | {
      types: { type: string; label: string; lives: boolean; fields: number; about?: string }[];
      next: string;
    } {
  const all = typesGuide(store, wikiId);
  if (type) {
    const one = all.find((t) => t.type === type);
    if (!one)
      throw new WikiError(
        'INVALID',
        `There is no type ${type}. The types: ${all.map((t) => t.type).join(', ')}.`,
      );
    return { types: [one] };
  }
  if (JSON.stringify(all).length <= TYPES_PAGE_CHARS) return { types: all };
  return {
    types: all.map((t) => ({
      type: t.type,
      label: t.label,
      lives: t.lives,
      fields: t.fields.length,
      ...(t.about ? { about: t.about } : {}),
    })),
    next: 'The types are too many to list whole: read one with wiki_guide topic types, type (its key, e.g. character).',
  };
}
