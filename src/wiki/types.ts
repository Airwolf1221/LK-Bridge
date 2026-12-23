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
import { CREDIT_FIELD_DEFS } from './images/credits.js';

// W4g.2 (ADR 0138): `recurring`, a date that comes round again (every year on Azah 16th; src/wiki/recurring.ts).
export const VALUE_KINDS = ['text', 'entity', 'date', 'number', 'enum', 'recurring'] as const;
export type ValueKind = (typeof VALUE_KINDS)[number];

export const fieldSchema = z
  .object({
    key: z.string().regex(/^[a-z][a-z0-9_]*$/),
    label: z.string().min(1),
    value: z.enum(VALUE_KINDS),
    /** An enum field's values. */
    values: z.array(z.string().min(1)).optional(),
    /** R1.2 (ADR 0151): a vocabulary's colours by value (`#rrggbb`), as the event categories have them. */
    colours: z.record(z.string(), z.string().regex(/^#[0-9a-f]{6}$/)).optional(),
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
     * W4g (ADR 0138, the owner's decision 3 of 16 December 2026): it holds for the subject's whole life (a race, a
     * soul). An undated fact of it is true across the life, and never before its beginning or after its end; an
     * undated fact of any other field reads "possibly" before the present (not dated: known only by the present).
     */
    lifelong: z.boolean().optional(),
    /**
     * FB-135 (the owner's decisions of 22 December 2026): an entity field's reverse, the label its facts are listed
     * under on the page they point at (the reader's “Holders and members” tab): `office` lists “Holders”, `member_of`
     * “Members”. A field without one is not listed there.
     */
    inverse: z.string().min(1).max(80).optional(),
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
    /**
     * E1 (ADR 0146): the owner's enrichment checklist for an entity of this type, what a full write-up of one covers
     * (Markdown bullets welcome). `wiki_guide` topic `enrichment` with the type gives it, then the type's fields.
     */
    checklist: z.string().min(1).max(1200).optional(),
  })
  .strict();
/** E1 (ADR 0146): the longest a type's enrichment checklist may be, in characters. */
export const CHECKLIST_MAX = 1200;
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

export const AFTER_FIELD: FieldDef = {
  key: 'after',
  label: 'After',
  value: 'entity',
  entityTypes: ['event'],
  single: false,
  about:
    'This event began after the other ended or happened. Record each predecessor only where the prose (“then”, “after the battle”, “following”) or the owner gives the order. Never guess.',
};

// The owner's explicit participant roles for events before a polity or institution exists.
export const PRE_FOUNDING_ROLES: readonly string[] = ['conceived', 'planned'];
export const hasPreFoundingStages = (type: string): boolean => type === 'polity' || type === 'institution';

/**
 * FB-135 (the owner's decisions of 22 December 2026): each entity field's reverse label by its key, in the same plain
 * style. Fields whose reverse has a place of its own on the page are left out: an event's or a relationship's
 * participants (Lived timeline, Relationships), an image's `depicts` and the main portrait (Gallery, the portrait) and
 * an event's `after` (the sidebar's “Followed by”). The owner's follow-up of the same day labels the fields the live
 * types gained through `add_field` (`practises`, `part_of`, `founder`…) and makes `operator` “Operates”, as it is on
 * equipment and vehicles too; `religion` depends on who holds it ({@link defaultInverse}).
 */
export const DEFAULT_INVERSES: Readonly<Record<string, string>> = {
  nationality: 'Nationals',
  residence: 'Residents',
  allegiance: 'Sworn to it',
  office: 'Holders',
  member_of: 'Members',
  of: 'Offices',
  contained_in: 'Within it',
  controlled_by: 'Under its control',
  sovereign: 'Under its sovereignty',
  claimed_by: 'Claimed by it',
  capital: 'Capital of',
  seat: 'Seat of',
  place: 'Events here',
  held_by: 'Holds',
  commander: 'Vessels commanded',
  home_port: 'Home port of',
  operator: 'Operates',
  outfit: 'Shown in',
  worn_by: 'Outfits',
  practises: 'Practitioners',
  part_of: 'Belonging to it',
  jurisdiction: 'Laws in force here',
  enacted_by: 'Laws enacted',
  founder: 'Founded',
  origin_place: 'Arose here',
  homeland: 'Cultures from here',
  peoples: 'Its cultures',
  derived_from: 'Derived from it',
  descends_from: 'Descendants',
  maker: 'Made',
  commissioned_by: 'Commissioned',
  made_from: 'Used to make',
  located_at: 'Kept here',
  kind_of: 'Kinds of it',
  naming_culture: 'Named by its customs',
};

/**
 * FB-135 (decision 3): allegiance is listed by who swore it: people under “Sworn to it”; a polity sworn to another under
 * “Sworn polities” (an institution under “Sworn institutions”, anything else under “Others sworn to it”), so a vassal's
 * own people stay on its own page.
 */
const SWORN_BY_TYPE: Readonly<Record<string, string>> = {
  polity: 'Sworn polities',
  institution: 'Sworn institutions',
};

/**
 * FB-135 (the owner's follow-up of 22 December 2026): a faith lists who holds it by what they are: people (a type with
 * lives, or a life) under “Followers”, cultures under “Cultures of this faith”, anything else under “Of this faith”.
 */
const RELIGION_BY_TYPE: Readonly<Record<string, string>> = { culture: 'Cultures of this faith' };

/** FB-135: the reverse label an entity field of this type has by default, or undefined (not listed). */
export function defaultInverse(typeKey: string, def: Pick<TypeDefinition, 'incarnations'>, f: FieldDef) {
  if (f.value !== 'entity') return undefined;
  const person = def.incarnations === true || typeKey === 'incarnation';
  if (f.key === 'allegiance' && !person) return SWORN_BY_TYPE[typeKey] ?? 'Others sworn to it';
  if (f.key === 'religion') return person ? 'Followers' : (RELIGION_BY_TYPE[typeKey] ?? 'Of this faith');
  return DEFAULT_INVERSES[f.key];
}

/** FB-135: a type with every entity field that has a default reverse label given it (one it has already is kept). */
export function withDefaultInverses(typeKey: string, def: TypeDefinition): TypeDefinition {
  return {
    ...def,
    fields: def.fields.map((f) => {
      if (f.inverse) return f;
      const inverse = defaultInverse(typeKey, def, f);
      return inverse ? { ...f, inverse } : f;
    }),
  };
}

const withInverses = (types: Record<string, TypeDefinition>): Record<string, TypeDefinition> =>
  Object.fromEntries(Object.entries(types).map(([k, d]) => [k, withDefaultInverses(k, d)]));

/**
 * The starting types of a new wiki: a draft for the owner to approve and change, never fixed in code. Everything about
 * Arkona specifically arrives with the structural import (W2).
 */
export const STARTER_TYPES: Readonly<Record<string, TypeDefinition>> = withInverses({
  character: { label: 'Character', incarnations: true, fields: personFields },
  incarnation: { label: 'Incarnation', fields: personFields },
  polity: {
    label: 'Polity',
    fields: [...placeFields, { key: 'capital', label: 'Capital', value: 'entity', entityTypes: ['place'] }],
    lifecycle: [...PRE_FOUNDING_ROLES, 'founded', 'reformed', 'dissolved'],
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
      AFTER_FIELD,
      { key: 'participant', label: 'Participant', value: 'entity' },
      { key: 'place', label: 'Place', value: 'entity' },
    ],
  },
  institution: {
    label: 'Institution',
    fields: [...placeFields, { key: 'seat', label: 'Seat', value: 'entity' }],
    lifecycle: [...PRE_FOUNDING_ROLES, 'established', 'activated', 'relocated', 'reformed', 'dissolved'],
  },
  artefact: { label: 'Artefact', fields: [{ key: 'held_by', label: 'Held by', value: 'entity' }] },
});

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

// ------------------------------------------------------------------------------------------------ the imported types

/*
 * W7a.3 (ADR 0145, decision 4): moved here from the importer's mapping (`src/wiki/import/mapping.ts`), which has gone.
 * The owner's wiki was imported with these definitions, and the once-only passes and the tests' worlds still use them.
 */

const alias: FieldDef = { key: 'alias', label: 'Also known as', value: 'text', level: 'any' };
const simple = (label: string, more: FieldDef[] = []): TypeDefinition => ({
  label,
  fields: [alias, ...more],
});
const placeLike: FieldDef[] = [
  { key: 'contained_in', label: 'Physically within', value: 'entity' },
  { key: 'sovereign', label: 'Under the legal sovereignty of', value: 'entity' },
];

/** The states a vessel's service passes through (W4d.3). */
export const SERVICE_STATUSES = [
  'building',
  'in service',
  'in reserve',
  'laid up',
  'under repair',
  'captured',
  'lost',
  'wrecked',
  'decommissioned',
  'scrapped',
];

/**
 * W4d.3 (ADR 0130): a ship. Each field holds one value at a time but armament (a list); each is dated where it changes
 * (a refit, a new captain, a transfer to another navy).
 */
export const VESSEL: TypeDefinition = {
  label: 'Vessel',
  fields: [
    alias,
    { key: 'class', label: 'Class', value: 'text', single: true },
    { key: 'armament', label: 'Armament', value: 'text' },
    { key: 'complement', label: 'Complement', value: 'text', single: true },
    {
      key: 'commander',
      label: 'Commander',
      value: 'entity',
      entityTypes: ['character', 'incarnation'],
      single: true,
    },
    { key: 'home_port', label: 'Home port', value: 'entity', entityTypes: ['place'], single: true },
    { key: 'service_status', label: 'Service status', value: 'enum', values: SERVICE_STATUSES, single: true },
    {
      key: 'operator',
      label: 'Operator',
      value: 'entity',
      entityTypes: ['institution', 'polity'],
      single: true,
    },
  ],
};

/** An image's authority levels (design topic 7): approved reference, alternative, mood, retired, and unreviewed. */
export const AUTHORITIES = ['approved_reference', 'alternative', 'mood', 'retired', 'unreviewed'] as const;
export type Authority = (typeof AUTHORITIES)[number];

/**
 * W2b (ADR 0108; design topic 7): an image is an entity; its file is a record (`images`) and these are its facts. W5a
 * (ADR 0133): its outfit is an outfit entity (it was free text), and a period (or form: mortal, vampiric) is dated where
 * the dates are known, so the image applies only within them.
 */
/**
 * W5c.1 (ADR 0142): a map, an entity whose record (src/wiki/maps/model.ts) holds its base image, place, scale and
 * features; its name and aliases are its facts, searched like any other.
 */
export const MAP: TypeDefinition = simple('Map');

export const IMAGE: TypeDefinition = {
  label: 'Image',
  fields: [
    // W4g.2 (ADR 0138, FB-055): an image's old catalogue titles, kept undated when it is retitled.
    alias,
    { key: 'depicts', label: 'Depicts', value: 'entity' },
    { key: 'authority', label: 'Authority', value: 'enum', values: [...AUTHORITIES], single: true },
    { key: 'outfit', label: 'Outfit', value: 'entity', entityTypes: ['outfit'] },
    { key: 'period', label: 'Period or form', value: 'text' },
    // FB-148: its credits (src/wiki/images/credits.ts): the artist, the source and a note, all undated.
    ...CREDIT_FIELD_DEFS,
  ],
};

/**
 * W5a (ADR 0133; design topic 7, "Outfits and artefacts are entities with the dates they apply"): an outfit, worn by
 * someone (dated: when it was worn), with documents for how it is made and worn.
 */
export const OUTFIT: TypeDefinition = {
  label: 'Outfit',
  fields: [alias, { key: 'worn_by', label: 'Worn by', value: 'entity' }],
};

const personExtras: FieldDef[] = [
  alias,
  { key: 'given_name', label: 'Personal / given name', value: 'text', level: 'incarnation' },
  { key: 'surname', label: 'Family / surname', value: 'text', level: 'incarnation' },
  { key: 'life_state', label: 'Life state', value: 'text', level: 'incarnation' },
];

const withFields = (def: TypeDefinition, extra: FieldDef[]): TypeDefinition => ({
  ...def,
  fields: [...def.fields, ...extra.filter((f) => !def.fields.some((g) => g.key === f.key))],
});

/**
 * The types the import used: W1's starter types with the fields it adds (aliases everywhere; a person's given name,
 * surname and life state), and the types the vocabulary's other categories need. `unclassified` holds a page whose
 * type cannot be determined (listed in the report).
 */
export const IMPORT_TYPES: Readonly<Record<string, TypeDefinition>> = withInverses({
  character: withFields(STARTER_TYPES.character!, personExtras),
  incarnation: withFields(STARTER_TYPES.incarnation!, personExtras),
  polity: withFields(STARTER_TYPES.polity!, [alias]),
  place: withFields(STARTER_TYPES.place!, [alias]),
  office: withFields(STARTER_TYPES.office!, [alias]),
  relationship: withFields(STARTER_TYPES.relationship!, [alias]),
  event: withFields(STARTER_TYPES.event!, [alias]),
  institution: withFields(STARTER_TYPES.institution!, [alias]),
  artefact: withFields(STARTER_TYPES.artefact!, [alias]),
  culture: simple('Culture'),
  religion: simple('Religion'),
  magic: simple('Magic'),
  technology: simple('Technology'),
  programme: simple('Programme'),
  equipment: simple('Equipment'),
  material: simple('Material'),
  law: simple('Law'),
  species: simple('Species'),
  creature: simple('Creature', placeLike),
  condition: simple('Condition'),
  ceremony: simple('Ceremony'),
  unclassified: simple('Unclassified (type not yet determined)'),
  // W4d.3 (ADR 0130; the owner's decision of 15 December 2026): ships are vessels, with dated facts where they change.
  vessel: VESSEL,
  // W2b (ADR 0108; design topic 7): an image is an entity. Its file is a record (images); these are its facts.
  // W5a (ADR 0133): its outfit is an outfit entity.
  image: IMAGE,
  // W5a (ADR 0133; design topic 7): outfits are entities, with the dates they were worn.
  outfit: OUTFIT,
});
