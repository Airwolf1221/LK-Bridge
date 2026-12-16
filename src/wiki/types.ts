/**
 * Types as data (W1, design 1A and 1F; ADR 0104 decision 4). A type is a versioned record per wiki: its fields (each a
 * property with a value kind), its lifecycle stages where it has them (each stage an event in that role), whether its
 * entities have incarnations, and room for export levels (topic 6, defined later). Adding a type or a field is an edit
 * (a new version), not a release; the owner approves a version as the pack's types are approved now.
 *
 * A fact's property must be a field of its subject's type (or `name`, which every type has), with the field's value
 * kind: the store refuses anything else, so a typo never becomes a new property silently.
 */
import * as z from 'zod';

// W4g.2 (ADR 0137): `recurring`, a date that comes round again (every year on Azah 16th; src/wiki/recurring.ts).
export const VALUE_KINDS = ['text', 'entity', 'date', 'number', 'enum', 'recurring'] as const;
export type ValueKind = (typeof VALUE_KINDS)[number];

export const fieldSchema = z
  .object({
    key: z.string().regex(/^[a-z][a-z0-9_]*$/),
    label: z.string().min(1),
    value: z.enum(VALUE_KINDS),
    /** An enum field's values. */
    values: z.array(z.string().min(1)).optional(),
    /** For an entity field: the types its value may be (any when absent). */
    entityTypes: z.array(z.string().min(1)).optional(),
    /** Where the fact belongs for a type with incarnations (design 1E): the person, one life, or either. */
    level: z.enum(['person', 'incarnation', 'any']).optional(),
    /** Roles a fact of this field may carry (a participant's role); any when absent. */
    roles: z.array(z.string().min(1)).optional(),
    /** W3a: it holds one value at a time (a merge contests two); absent: the default list (SINGLE_VALUED) decides. */
    single: z.boolean().optional(),
    /** W4f (ADR 0135): a line for agents saying what the field holds (wiki_guide topic types shows it). */
    about: z.string().min(1).max(300).optional(),
    /**
     * W4g (ADR 0137, the owner's decision 3 of 16 December 2026): it holds for the subject's whole life (a race, a
     * soul). An undated fact of it is true across the life, and never before its beginning or after its end; an
     * undated fact of any other field reads "possibly" before the present (not dated: known only by the present).
     */
    lifelong: z.boolean().optional(),
  })
  .strict();
export type FieldDef = z.infer<typeof fieldSchema>;

export const typeDefinitionSchema = z
  .object({
    label: z.string().min(1),
    fields: z.array(fieldSchema),
    /** Lifecycle stages (design 1F), in their usual order: each is an event in which the entity takes that role. */
    lifecycle: z.array(z.string().min(1)).optional(),
    /** Its entities are persons with incarnations (design 1E). */
    incarnations: z.boolean().optional(),
    /** What publishing scaffolding exports for this type (design topic 6; open, defined in a later stage). */
    exportLevels: z.record(z.string(), z.unknown()).optional(),
    /** W4f (ADR 0135): a line for agents saying what the type is for. */
    about: z.string().min(1).max(300).optional(),
  })
  .strict();
export type TypeDefinition = z.infer<typeof typeDefinitionSchema>;

/** The name field every type has: names are facts with the dates they apply (design 1C). */
export const NAME_FIELD: FieldDef = { key: 'name', label: 'Name', value: 'text', level: 'any' };

/** The four place relations (design 4A), each its own kind of fact. */
export const PLACE_RELATIONS = ['contained_in', 'controlled_by', 'sovereign', 'claimed_by'] as const;

const placeFields: FieldDef[] = [
  { key: 'contained_in', label: 'Physically within', value: 'entity', entityTypes: ['place'] },
  { key: 'controlled_by', label: 'Under the effective control of', value: 'entity' },
  { key: 'sovereign', label: 'Under the legal sovereignty of', value: 'entity' },
  { key: 'claimed_by', label: 'Claimed by', value: 'entity' },
];

/**
 * W4f (ADR 0135): a character's pronouns, a fact of one life, dated (src/wiki/pronouns.ts). A new value gives its forms:
 * subject/object/possessive.
 */
export const PRONOUNS_FIELD_DEF: FieldDef = {
  key: 'pronouns',
  label: 'Pronouns',
  value: 'enum',
  values: ['she/her', 'he/him', 'they/them', 'it/its'],
  level: 'incarnation',
  single: true,
  about:
    'The pronouns of this life, dated. Record them where the prose consistently uses them, as a plain fix; never guess. A new value gives its forms: subject/object/possessive (xe/xem/xyr).',
};

const personFields: FieldDef[] = [
  { key: 'species', label: 'Race', value: 'text', level: 'incarnation', lifelong: true },
  { key: 'culture', label: 'Culture', value: 'text', level: 'incarnation' },
  { key: 'nationality', label: 'Nationality', value: 'entity', level: 'incarnation' },
  { key: 'residence', label: 'Residence', value: 'entity', level: 'incarnation' },
  { key: 'allegiance', label: 'Allegiance', value: 'entity', level: 'incarnation' },
  { key: 'title', label: 'Title', value: 'text', level: 'incarnation' },
  { key: 'office', label: 'Office held', value: 'entity', level: 'incarnation' },
  { key: 'member_of', label: 'Member of', value: 'entity', level: 'incarnation' },
  { key: 'divinity', label: 'Divinity', value: 'text', level: 'person' },
  { key: 'soul', label: 'Soul', value: 'text', level: 'person', lifelong: true },
  { key: 'living', label: 'Living', value: 'enum', values: ['alive'], level: 'incarnation' },
  { key: 'fate', label: 'Fate', value: 'text', level: 'incarnation' },
  { key: 'born', label: 'Born', value: 'date', level: 'incarnation' },
  { key: 'died', label: 'Died', value: 'date', level: 'incarnation' },
  PRONOUNS_FIELD_DEF,
];

/**
 * The starting types of a new wiki: a draft for the owner to approve and change, never fixed in code. Everything about
 * Arkona specifically arrives with the structural import (W2).
 */
export const STARTER_TYPES: Readonly<Record<string, TypeDefinition>> = {
  character: { label: 'Character', incarnations: true, fields: personFields },
  incarnation: { label: 'Incarnation', fields: personFields },
  polity: {
    label: 'Polity',
    fields: [...placeFields, { key: 'capital', label: 'Capital', value: 'entity', entityTypes: ['place'] }],
    lifecycle: ['founded', 'reformed', 'dissolved'],
  },
  place: { label: 'Place', fields: placeFields },
  office: { label: 'Office', fields: [{ key: 'of', label: 'Office of', value: 'entity' }] },
  relationship: {
    label: 'Relationship',
    fields: [
      { key: 'participant', label: 'Participant', value: 'entity' },
      { key: 'phase', label: 'Phase', value: 'text' },
    ],
  },
  event: {
    label: 'Event',
    fields: [
      { key: 'date', label: 'Date', value: 'date' },
      { key: 'participant', label: 'Participant', value: 'entity' },
      { key: 'place', label: 'Place', value: 'entity' },
    ],
  },
  institution: {
    label: 'Institution',
    fields: [...placeFields, { key: 'seat', label: 'Seat', value: 'entity' }],
    lifecycle: ['conceived', 'planned', 'established', 'activated', 'relocated', 'reformed', 'dissolved'],
  },
  artefact: { label: 'Artefact', fields: [{ key: 'held_by', label: 'Held by', value: 'entity' }] },
};

/**
 * W5a (ADR 0133; design 4D): the main portrait, a field every type but `image` has: the approved reference the owner
 * chose to head the entity's page, a fact with the dates it applies (so it follows the as-of date like everything else).
 * Without one the header shows the first approved reference that applies at the date.
 */
export const MAIN_PORTRAIT_FIELD: FieldDef = {
  key: 'main_portrait',
  label: 'Main portrait',
  value: 'entity',
  entityTypes: ['image'],
  level: 'any',
  single: true,
};

/** The fields every type has besides its own: the name, and (but on an image) the main portrait. */
export function commonFields(def: TypeDefinition): FieldDef[] {
  return def.fields.some((f) => f.key === 'depicts') ? [NAME_FIELD] : [NAME_FIELD, MAIN_PORTRAIT_FIELD];
}

/** A type's field by key (`name` on every type; W5a: `main_portrait` on every type but an image), or null. */
export function fieldOf(def: TypeDefinition, key: string): FieldDef | null {
  if (key === 'name') return NAME_FIELD;
  const own = def.fields.find((f) => f.key === key);
  if (own) return own;
  if (key === MAIN_PORTRAIT_FIELD.key && commonFields(def).includes(MAIN_PORTRAIT_FIELD))
    return MAIN_PORTRAIT_FIELD;
  return null;
}
