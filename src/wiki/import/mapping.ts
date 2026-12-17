/**
 * W2a (ADR 0105): the structural import's mapping, as data for the owner to review. Nothing here is guessed at run time:
 * a Reference Type or a sidebar field missing from these tables is listed in the import report, never mapped by a rule.
 *
 * 1. `REFERENCE_TYPE_CATEGORIES`: each primary category of the pack's Reference Type vocabulary to a wiki type, with
 *    `REFERENCE_TYPE_OVERRIDES` for the few types whose page is something else (a joint relationship page is a
 *    relationship; a chronology page is generated and not imported).
 * 2. `SIDEBAR_FIELDS`: each key of a page's PROPERTIES block to a world fact, to structure (grouping, type, scope, typed
 *    links, names), or dropped with its reason (repository metadata and lifecycle tags).
 * 3. `IMPORT_TYPES`: the wiki types the import needs beyond W1's starter types, and the fields it adds to those, as draft
 *    type versions for the owner to approve.
 */
import { STARTER_TYPES, type FieldDef, type TypeDefinition } from '../types.js';

/** The Reference Type vocabulary's primary categories (src/packs/arkona.ts) to wiki types. */
export const REFERENCE_TYPE_CATEGORIES: Readonly<Record<string, string>> = {
  Character: 'character',
  Polity: 'polity',
  Institution: 'institution',
  Military: 'institution',
  Culture: 'culture',
  Religion: 'religion',
  Event: 'event',
  Place: 'place',
  Magic: 'magic',
  Technology: 'technology',
  Programme: 'programme',
  Equipment: 'equipment',
  Material: 'material',
  Law: 'law',
  Species: 'species',
  Creature: 'creature',
  Condition: 'condition',
  Relationship: 'relationship',
  Education: 'institution',
  Ceremony: 'ceremony',
};

/** Reference Types whose pages are not what their category says. `generated`: not imported (Age tables, timelines). */
export const REFERENCE_TYPE_OVERRIDES: Readonly<Record<string, string>> = {
  'Joint Character Relationship Reference': 'relationship',
  'Political Relationship Reference': 'relationship',
  'Chronology Reference': 'generated',
};

/** What a sidebar field becomes. */
export type FieldTarget =
  /** A world fact of this property (a text value, or an entity when the row is one mention). */
  | { readonly as: 'fact'; readonly property: string; readonly value: 'text' | 'entity' | 'entity_or_text' }
  /** Read by the consistency check into birth and death facts (consistency_facts), not as a row of its own. */
  | { readonly as: 'dates' }
  /** The entity's name (Canonical Display Name). */
  | { readonly as: 'name' }
  /** Other names the entity goes by (not former names). */
  | { readonly as: 'alias' }
  /** Which entity the page belongs to. */
  | { readonly as: 'subject' }
  /** The page's type. */
  | { readonly as: 'type' }
  /** The document's scope. */
  | { readonly as: 'scope' }
  /** A typed link: Dependencies and Related Sources stay distinct. */
  | { readonly as: 'link'; readonly rel: 'depends_on' | 'related' }
  /** W2b: a Character Art page's "Visual State / Period": the period of the page's images (ADR 0108). */
  | { readonly as: 'image_period' }
  /** Not imported: repository metadata or a lifecycle tag. */
  | { readonly as: 'drop'; readonly why: string };

const META = 'repository metadata, not a fact about the world';
const LIFECYCLE = 'a lifecycle tag: the wiki does not carry LegendKeeper’s lifecycle';

/** Sidebar keys (as the PROPERTIES block writes them; case and spacing ignored) to their targets. */
export const SIDEBAR_FIELDS: Readonly<Record<string, FieldTarget>> = {
  // Structure.
  Subject: { as: 'subject' },
  'Reference Type': { as: 'type' },
  Scope: { as: 'scope' },
  'Index Scope': { as: 'scope' },
  Dependencies: { as: 'link', rel: 'depends_on' },
  'Related Sources': { as: 'link', rel: 'related' },
  'Canonical Display Name': { as: 'name' },
  Aliases: { as: 'alias' },
  // W2b: the period of a Character Art page's images.
  'Visual State / Period': { as: 'image_period' },
  // Dropped.
  Status: { as: 'drop', why: LIFECYCLE },
  'Continuity Type': { as: 'drop', why: LIFECYCLE },
  Continuity: { as: 'drop', why: LIFECYCLE },
  Inheritance: { as: 'drop', why: META },
  'Last Major Revision': { as: 'drop', why: META },
  // W2b (ADR 0108): where an index sits in LegendKeeper's navigation (113 rows on the first real import).
  'Navigation Context': {
    as: 'drop',
    why: 'page metadata: where the page sits in LegendKeeper’s navigation, not a fact about the world',
  },
  Supersedes: {
    as: 'drop',
    why: 'which page this one replaced: repository history, not a fact about the world',
  },
  // World facts.
  'Temporal Scope': { as: 'dates' },
  'Personal / Given Name': { as: 'fact', property: 'given_name', value: 'text' },
  'Family / Surname': { as: 'fact', property: 'surname', value: 'text' },
  'Race / Species': { as: 'fact', property: 'species', value: 'text' },
  'Naming Culture': { as: 'fact', property: 'culture', value: 'text' },
  'Life State': { as: 'fact', property: 'life_state', value: 'text' },
  Title: { as: 'fact', property: 'title', value: 'text' },
  Titles: { as: 'fact', property: 'title', value: 'text' },
  Office: { as: 'fact', property: 'office', value: 'entity' },
  Offices: { as: 'fact', property: 'office', value: 'entity' },
  Affiliation: { as: 'fact', property: 'member_of', value: 'entity' },
  Affiliations: { as: 'fact', property: 'member_of', value: 'entity' },
  Allegiance: { as: 'fact', property: 'allegiance', value: 'entity' },
  Nationality: { as: 'fact', property: 'nationality', value: 'entity' },
  Residence: { as: 'fact', property: 'residence', value: 'entity' },
  Capital: { as: 'fact', property: 'capital', value: 'entity' },
  Seat: { as: 'fact', property: 'seat', value: 'entity' },
  Location: { as: 'fact', property: 'contained_in', value: 'entity' },
  Region: { as: 'fact', property: 'contained_in', value: 'entity' },
  Sovereign: { as: 'fact', property: 'sovereign', value: 'entity' },
};

const norm = (s: string) => s.normalize('NFC').replace(/\s+/g, ' ').trim().toLowerCase();
const FIELD_BY_KEY = new Map(Object.entries(SIDEBAR_FIELDS).map(([k, v]) => [norm(k), v]));

export function fieldTarget(key: string): FieldTarget | null {
  return FIELD_BY_KEY.get(norm(key)) ?? null;
}

/** The wiki type a Reference Type maps to (`generated`: not imported), or null when it is not in the tables. */
export function typeOfReferenceType(
  referenceType: string,
  categories: ReadonlyMap<string, string>,
): string | null {
  const o = REFERENCE_TYPE_OVERRIDES[referenceType];
  if (o) return o;
  const c = categories.get(norm(referenceType));
  return c ? (REFERENCE_TYPE_CATEGORIES[c] ?? null) : null;
}

export const normKey = norm;

// ------------------------------------------------------------------------------------------------ types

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
 * The types the import uses: W1's starter types with the fields it adds (aliases everywhere; a person's given name,
 * surname and life state), and the types the vocabulary's other categories need. `unclassified` holds a page whose
 * type cannot be determined (listed in the report).
 */
export const IMPORT_TYPES: Readonly<Record<string, TypeDefinition>> = {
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
};
