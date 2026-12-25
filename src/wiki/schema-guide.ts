/**
 * W4d.3 (ADR 0130, item 14; BR-003, BR-007, BR-008): the wiki's types in words, read from its own type records, for
 * `wiki_guide` topic `types`: each type with its fields, what each holds (text, an entity of some types, a date, a
 * number, or one of a vocabulary), whether it holds one value at a time or many, and, for a type with lives, whether a
 * fact belongs to the person or to one life.
 *
 * E1 (ADR 0146): the same description, in lines, is the generated part of `wiki_guide` topic `enrichment` with a type,
 * after the owner's checklist for it (`enrichmentTopic`), so that part can never fall behind the schema.
 */
import { SINGLE_VALUED } from './revisions.js';
import { WikiError, type WikiStore } from './store.js';
import { commonFields, hasPreFoundingStages, PRE_FOUNDING_ROLES, type FieldDef } from './types.js';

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
  /** W4g (ADR 0138): it holds for the subject's whole life (an undated fact of it is true across the life). */
  readonly lifelong?: true;
  /** W4f: a line for agents, what it holds and when to record it (when the type change gave one). */
  readonly about?: string;
}

export interface TypeGuide {
  readonly type: string;
  /** DASH-8 (#330): its version; a wiki_type change giving it is refused once the type has changed since. */
  readonly version: number;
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
  recurring:
    'a recurring date (every year on Azah 16th; every week on Naelia; every year in Azah, every month or every week when the day is not known)',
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
        ...(f.lifelong ? { lifelong: true as const } : {}),
        ...(f.about ? { about: f.about } : {}),
      };
    });
    return [
      {
        type: key,
        version: store.typeVersion(wikiId, key) ?? 1,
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
  'The wiki’s types, read from the wiki itself: each with its fields, what each holds (text, an entity of the types named, a date, a number, or one of a vocabulary: values), and whether it holds one value at a time (a second that overlaps is warned of; date each with start and end) or many. A type with lives (a character) keeps a fact on the person or on one life (an incarnation): belongsTo says which. A life’s culture records belonging. Its naming_culture names one culture entity at a time for naming customs. The two can coexist. Use culture for names only if naming_culture is absent. A field not listed is refused, naming the type’s fields; a type not listed is refused, naming the types. An entity made as the wrong type (a ship made as equipment) becomes the right one with the retype operation ({op: "retype", entity, type, fields: {old: new}}), revertible, refused in words if a fact fits nowhere. A lifecycle stage (founded, reformed, dissolved…) is not a field: it is an event (with its date) whose participant fact names the entity with that stage as its role; a dissolved entity keeps its names. A type or field changes only when the owner asks in this conversation: wiki_type, with ownerWords.';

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

// ---------------------------------------------------------------------------------------- E1: topic enrichment, a type

/**
 * E1 (ADR 0146): a page of topic `enrichment` with a type is exempt from the 1,600 characters other topics keep to (it
 * carries the owner's checklist of up to 1,200 and every field of the type) but never longer than this; a type whose
 * fields do not fit goes on over further pages (`page: 2`). A field's line is never split.
 */
export const ENRICHMENT_PAGE_CHARS = 4_000;

/** One field as a line: its label and key, what it holds, one at a time or many, whose, lifelong, and its line for agents. */
export function fieldLine(f: FieldGuide): string {
  const holds = f.values ? `${f.holds}: ${f.values.join(', ')}` : f.holds;
  const parts = [
    holds,
    f.count,
    ...(f.belongsTo ? [`of ${f.belongsTo}`] : []),
    ...(f.lifelong ? ['lifelong'] : []),
  ];
  return `- ${f.label} (${f.field}): ${parts.join('; ')}.${f.about ? ` ${f.about}` : ''}`;
}

export interface EnrichmentPage {
  readonly topic: 'enrichment';
  readonly type: string;
  readonly label: string;
  /** DASH-8 (#330): the type's version, for a wiki_type change to its checklist. */
  readonly version: number;
  readonly page: number;
  readonly pages: number;
  /** The page: the checklist (page 1), then the type's levels, stages and fields as its definition gives them. */
  readonly guide: string;
  readonly next?: string;
}

/** E1 (ADR 0146): topic enrichment for one type: the owner's checklist, then the type's definition in lines. */
/** UI-4: an image's period, for agents enriching images. */
export const IMAGE_PERIOD_GUIDE =
  'A date, or a form in a few words (vampiric); left out when neither is known, never a sentence that it is undated.';

export function enrichmentTopic(store: WikiStore, wikiId: number, type: string, page = 1): EnrichmentPage {
  const all = typesGuide(store, wikiId);
  const t = all.find((x) => x.type === type);
  if (!t)
    throw new WikiError(
      'INVALID',
      `There is no type ${type}. The types: ${all.map((x) => x.type).join(', ')}.`,
    );
  // The checklist stays off topic types (it would crowd the whole list); it is this topic's own.
  const checklist = store.typeDef(wikiId, type)?.checklist;
  const head = [
    `Enriching a ${t.label} (${t.type}): work through the owner’s checklist, then every field below (from the type’s definition: a field not listed is refused).`,
    checklist
      ? `The owner’s checklist:\n${checklist}`
      : 'The owner has given this type no checklist: the fields below are the list.',
    ...(t.lives
      ? [
          `Levels: a ${t.label} is a person with lives (incarnations). A field of the person holds across every life; a field of one life is recorded on the life it belongs to, each life with its own birth, death, names and facts; the person or one life: either, as the canon says.`,
        ]
      : []),
    t.lifecycle?.length
      ? `Lifecycle stages: ${t.lifecycle.join(', ')}. Each is an event, dated, whose participant fact names the entity with that stage as its role; never a field.`
      : 'Lifecycle stages: none defined.',
    ...(hasPreFoundingStages(type)
      ? [
          `Before founding, use the participant role ${PRE_FOUNDING_ROLES.join(' or ')} when the event records that stage. Neither stage establishes the ${type}.`,
        ]
      : []),
    'Fields (what each holds; one at a time or many; whose; lifelong where it holds for the whole life):',
  ].join('\n\n');
  const pages: string[][] = [[]];
  let size = head.length;
  // UI-4 (ADR 0134): what an image's period holds, said here rather than in the live type (which would re-queue
  // every picture for enrichment).
  const lineOf = (f: FieldGuide) =>
    t.type === 'image' && f.field === 'period' ? `${fieldLine(f)} ${IMAGE_PERIOD_GUIDE}` : fieldLine(f);
  for (const line of t.fields.map(lineOf)) {
    if (size + line.length + 1 > ENRICHMENT_PAGE_CHARS && pages[pages.length - 1]!.length) {
      pages.push([]);
      size = 0;
    }
    pages[pages.length - 1]!.push(line);
    size += line.length + 1;
  }
  if (!Number.isInteger(page) || page < 1 || page > pages.length)
    throw new WikiError(
      'INVALID',
      `The ${t.type} page${pages.length === 1 ? ' is one page' : `s are ${pages.length}`}: page 1${pages.length > 1 ? ` to ${pages.length}` : ''}.`,
    );
  const lines = pages[page - 1]!.join('\n');
  return {
    topic: 'enrichment',
    type: t.type,
    label: t.label,
    version: t.version,
    page,
    pages: pages.length,
    guide: page === 1 ? `${head}\n${lines}` : `${t.label} (${t.type}), fields continued:\n${lines}`,
    ...(page < pages.length
      ? { next: `More fields: wiki_guide topic enrichment, type ${t.type}, page ${page + 1}.` }
      : {}),
  };
}
