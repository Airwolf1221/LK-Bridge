/**
 * W4f (ADR 0135): types can be changed, as revisions. A type (design 1A) is a versioned record per wiki; until W4f only
 * the import and code wrote one. Now a revision can:
 *
 * - add a type (`add_type`: its key, label, a line for agents, fields, whether its entities have lives, its lifecycle
 *   stages);
 * - add a field to a type (`add_field`, one at a time: key, label, value kind text, entity (of some types), date, number or
 *   vocabulary (its values), its level (the person or one life) for a type with lives, and a line for agents);
 * - change a field (`change_field`): add vocabulary values, reword its label or line, let it name more types, make it
 *   hold one value at a time or many; and reword a type (`change_type`: label, line, lifecycle stages added, and E1's
 *   enrichment checklist, ADR 0146);
 * - remove a field (`remove_field`).
 *
 * What would leave facts that no longer fit is refused, with the counts of facts and where: removing a field, changing
 * its value kind, narrowing the types it names, or removing a vocabulary value, while facts use them. A change applies at
 * once, as a new approved version of the type; `type_changes` keeps each type's whole definition before and after, so a
 * revert puts back exactly what was there. A revert never deletes facts: while facts use what the reverted revision
 * added, the revert leaves a `revert_overlap` question saying so instead, and changes no type. A later change to the
 * same type is reverted first (or together).
 *
 * A life-level field of a type with lives is held by the person's lives, which are entities of the type `incarnation`:
 * the field is added to `incarnation` too (and taken from it only when no other type with lives still has it).
 */
import * as z from 'zod';
import { checkColour, HEX } from './categories.js';
import { canonical, WikiError, type WikiStore } from './store.js';
import {
  CHECKLIST_MAX,
  commonFields,
  defaultInverse,
  fieldSchema,
  typeDefinitionSchema,
  type FieldDef,
  type TypeDefinition,
} from './types.js';

const key = z
  .string()
  .regex(/^[a-z][a-z0-9_]*$/, 'a key: lower-case letters, digits and _, starting with a letter');
const label = z.string().min(1).max(80);
const about = z.string().min(1).max(300);
/** R1.2 (ADR 0151): a vocabulary's colours by value, `#rrggbb`. */
const colours = z.record(z.string().min(1).max(60), z.string().toLowerCase().regex(HEX, 'a colour: #rrggbb'));

/** The value kinds as agents and the owner say them (`vocabulary` is stored as `enum`). */
// W4g.2 (ADR 0138): `recurring`, a date that comes round again.
export const FIELD_KINDS = ['text', 'entity', 'date', 'number', 'vocabulary', 'recurring'] as const;
export type FieldKind = (typeof FIELD_KINDS)[number];

/** A new field, as given. */
export const typeFieldInputSchema = z
  .object({
    key,
    label,
    value: z.enum(FIELD_KINDS),
    /** An entity field: the types its value may be (any when absent). */
    types: z.array(z.string().min(1)).min(1).max(20).optional(),
    /** A vocabulary field: its values. */
    values: z.array(z.string().min(1).max(60)).min(1).max(60).optional(),
    /** R1.2 (ADR 0151): a vocabulary field's colours by value (the event categories'). */
    colours: colours.optional(),
    /** A type with lives: whether a fact of it belongs to the person or to one life. */
    level: z.enum(['person', 'life']).optional(),
    /** It holds one value at a time (a second that overlaps is warned of); many when absent. */
    single: z.boolean().optional(),
    /** W4g (ADR 0138): it holds for the subject's whole life (an undated fact of it is true across the life). */
    lifelong: z.boolean().optional(),
    /**
     * FB-135: an entity field's reverse, the label its facts are listed under on the page they point at (“Holders”,
     * “Members”). A key with a usual one (office, member_of, allegiance…) gets it when none is given.
     */
    inverse: label.optional(),
    /** A line for agents: what the field holds and when to record it. */
    about,
  })
  .strict();
export type TypeFieldInput = z.infer<typeof typeFieldInputSchema>;

export const addTypeSchema = z
  .object({
    op: z.literal('add_type'),
    key,
    label,
    about,
    lives: z.boolean().optional(),
    lifecycle: z.array(z.string().min(1).max(40)).max(20).optional(),
    fields: z.array(typeFieldInputSchema).max(40).optional(),
  })
  .strict();
/**
 * FB-145 (ADR 0160): a type change makes the type's finished pages due again only when its checklist's words change,
 * or when whoever makes it asks for that here. Kept with the change in the journal (`type_changes.enrich_again`).
 */
const enrichAgain = z.boolean().optional();
/**
 * DASH-8 (#330): the type's version the change was made from (the Types page's, or `wiki_guide` topic types'). Given,
 * the change is refused (`CONFLICT`) once the type has changed since; left out, it applies to the type as it is.
 */
const version = z
  .number()
  .int()
  .positive()
  .optional()
  .describe('The type’s version you read (wiki_guide topic types): refused if the type has changed since.');
export const addFieldSchema = z
  .object({
    op: z.literal('add_field'),
    type: z.string().min(1),
    field: typeFieldInputSchema,
    enrichAgain,
    version,
  })
  .strict();
export const changeFieldSchema = z
  .object({
    op: z.literal('change_field'),
    type: z.string().min(1),
    field: key,
    label: label.optional(),
    about: about.optional(),
    addValues: z.array(z.string().min(1).max(60)).min(1).max(60).optional(),
    removeValues: z.array(z.string().min(1)).min(1).optional(),
    /** R1.2 (ADR 0151): colours set by value (a vocabulary's; each value one it has, or one added here). */
    colours: colours.optional(),
    /** R1.2: the vocabulary's values in a new order (every value, once). */
    order: z.array(z.string().min(1)).min(1).max(60).optional(),
    addTypes: z.array(z.string().min(1)).min(1).optional(),
    removeTypes: z.array(z.string().min(1)).min(1).optional(),
    value: z.enum(FIELD_KINDS).optional(),
    single: z.boolean().optional(),
    /** W4g (ADR 0138): it holds for the subject's whole life, or (false) no longer. */
    lifelong: z.boolean().optional(),
    /** FB-135: the label its facts are listed under on the page they point at; empty: not listed there. */
    inverse: z.string().max(80).optional(),
    enrichAgain,
    version,
  })
  .strict();
export const removeFieldSchema = z
  .object({ op: z.literal('remove_field'), type: z.string().min(1), field: key, enrichAgain, version })
  .strict();
export const changeTypeSchema = z
  .object({
    op: z.literal('change_type'),
    type: z.string().min(1),
    label: label.optional(),
    about: about.optional(),
    addLifecycle: z.array(z.string().min(1).max(40)).min(1).max(20).optional(),
    /**
     * E1 (ADR 0146): the type's enrichment checklist, whole (up to 1,200 characters; Markdown bullets welcome). Empty
     * takes it away.
     */
    checklist: z
      .string()
      .max(CHECKLIST_MAX, `A checklist is at most ${CHECKLIST_MAX.toLocaleString('en-GB')} characters.`)
      .optional(),
    enrichAgain,
    version,
  })
  .strict();

/**
 * W4g.2 (ADR 0138, 2g): a text (or vocabulary) field made an entity field naming `types`; every fact of it converted
 * in place by `map`, each value to an entity (uid or $ref) or to a stub to create (stub: its type; name: the value
 * unless given). Refused while any value is unmapped. `preview` (wiki_type only) lists the values and the entities
 * proposed for them, and changes nothing.
 */
export const convertFieldSchema = z
  .object({
    op: z.literal('convert_field'),
    type: z.string().min(1),
    field: key,
    types: z.array(z.string().min(1)).min(1).max(20),
    map: z
      .array(
        z
          .object({
            value: z.string().min(1).max(300),
            entity: z.string().min(1).optional(),
            stub: z.string().min(1).optional(),
            name: z.string().min(1).max(300).optional(),
            distinct: z.literal(true).optional(),
          })
          .strict(),
      )
      .max(1000)
      .optional(),
    enrichAgain,
    version,
  })
  .strict();

export type TypeOp =
  | z.infer<typeof addTypeSchema>
  | z.infer<typeof convertFieldSchema>
  | z.infer<typeof addFieldSchema>
  | z.infer<typeof changeFieldSchema>
  | z.infer<typeof removeFieldSchema>
  | z.infer<typeof changeTypeSchema>;
export const TYPE_OPS: ReadonlySet<string> = new Set([
  'add_type',
  'add_field',
  'change_field',
  'remove_field',
  'change_type',
  'convert_field',
]);

const stored = (k: FieldKind): FieldDef['value'] => (k === 'vocabulary' ? 'enum' : k);
export const kindWords = (v: FieldDef['value']): FieldKind => (v === 'enum' ? 'vocabulary' : v);

// ---------------------------------------------------------------------------------------------- what uses a type

/** Something a change would take away that facts (or entities) still use, with how many and where. */
export interface TypeUse {
  /** What it is, in words: “the field pronouns”, “the value “lost” of service_status”, “the type vessel”. */
  readonly what: string;
  readonly facts: number;
  readonly entities: number;
  /** Up to five of the entities, by name. */
  readonly examples: readonly string[];
  /** Their uids (up to twenty), for a question's items. */
  readonly uids: readonly string[];
}

export function useWords(u: TypeUse): string {
  const where = `${u.examples.join(', ')}${u.entities > u.examples.length ? `, and ${u.entities - u.examples.length} more` : ''}`;
  return u.facts > 0
    ? `${u.what}: ${u.facts} fact${u.facts === 1 ? '' : 's'} on ${u.entities} entit${u.entities === 1 ? 'y' : 'ies'} (${where})`
    : `${u.what}: ${u.entities} entit${u.entities === 1 ? 'y is' : 'ies are'} of it (${where})`;
}

/** Facts on entities of `type` with `property`, narrowed by `extra` (SQL on `f` and `v`, the value's entity). */
function factUse(
  store: WikiStore,
  wikiId: number,
  type: string,
  property: string,
  what: string,
  extra = '',
  params: (string | number)[] = [],
  except: ReadonlySet<number> = new Set(),
): TypeUse | null {
  const rows = store.db
    .prepare<(string | number)[], { uid: string; name: string; n: number }>(
      `SELECT e.uid, e.display_name AS name, COUNT(*) AS n FROM facts f
         JOIN entities e ON e.id = f.subject_id AND e.deleted = 0
         LEFT JOIN entities v ON v.id = f.value_entity
        WHERE f.wiki_id = ? AND f.deleted = 0 AND e.type_key = ? AND f.property = ?${extra}
          ${except.size ? `AND f.id NOT IN (${[...except].join(', ')})` : ''}
        GROUP BY e.id ORDER BY n DESC, e.display_name`,
    )
    .all(wikiId, type, property, ...params);
  if (rows.length === 0) return null;
  return {
    what,
    facts: rows.reduce((t, r) => t + r.n, 0),
    entities: rows.length,
    examples: rows.slice(0, 5).map((r) => r.name),
    uids: rows.slice(0, 20).map((r) => r.uid),
  };
}

/**
 * What going from one definition of a type to another would take away that the wiki still uses: the type itself (its
 * entities), a field (its facts), a field's value kind, a vocabulary value, or a type a field may name.
 */
export function usesLost(
  store: WikiStore,
  wikiId: number,
  type: string,
  from: TypeDefinition | null,
  to: TypeDefinition | null,
  /** Facts not counted (W4g.2: a revert's own facts, which go back with it). */
  except: ReadonlySet<number> = new Set(),
): TypeUse[] {
  if (from === null) return [];
  const out: TypeUse[] = [];
  if (to === null) {
    const rows = store.db
      .prepare<[number, string], { uid: string; name: string }>(
        'SELECT uid, display_name AS name FROM entities WHERE wiki_id = ? AND type_key = ? AND deleted = 0 ORDER BY display_name',
      )
      .all(wikiId, type);
    if (rows.length)
      out.push({
        what: `the type ${type}`,
        facts: 0,
        entities: rows.length,
        examples: rows.slice(0, 5).map((r) => r.name),
        uids: rows.slice(0, 20).map((r) => r.uid),
      });
    return out;
  }
  for (const f of from.fields) {
    const g = to.fields.find((x) => x.key === f.key);
    const push = (u: TypeUse | null) => {
      if (u) out.push(u);
    };
    if (!g) {
      push(factUse(store, wikiId, type, f.key, `the field ${f.key}`, '', [], except));
      continue;
    }
    if (g.value !== f.value) {
      push(
        factUse(
          store,
          wikiId,
          type,
          f.key,
          `the field ${f.key} holding ${kindWords(f.value)}`,
          ' AND f.value_kind = ?',
          [f.value],
          except,
        ),
      );
      continue;
    }
    if (f.values && g.values) {
      const gone = f.values.filter((v) => !g.values!.includes(v));
      for (const v of gone)
        push(
          factUse(
            store,
            wikiId,
            type,
            f.key,
            `the value “${v}” of ${f.key}`,
            ' AND f.value_text = ?',
            [v],
            except,
          ),
        );
    }
    if (g.entityTypes && f.value === 'entity') {
      const allowed = g.entityTypes;
      const outside = ` AND v.type_key NOT IN (${allowed.map(() => '?').join(', ')})`;
      // Said by the types the facts in the way name.
      const named = store.db
        .prepare<(string | number)[], { t: string }>(
          `SELECT DISTINCT v.type_key AS t FROM facts f JOIN entities e ON e.id = f.subject_id AND e.deleted = 0
             JOIN entities v ON v.id = f.value_entity
            WHERE f.wiki_id = ? AND f.deleted = 0 AND e.type_key = ? AND f.property = ?${outside} ORDER BY t`,
        )
        .all(wikiId, type, f.key, ...allowed)
        .map((r) => r.t);
      if (named.length)
        push(
          factUse(
            store,
            wikiId,
            type,
            f.key,
            `${f.key} naming ${named.join(' or ')}`,
            outside,
            allowed,
            except,
          ),
        );
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------- applying

/**
 * Records a type's change in the revision and writes it (a new approved version, or every version removed).
 * `enrichAgain` (FB-145): whoever made the change asked for every page of the type to be enriched again.
 */
export function writeType(
  store: WikiStore,
  wikiId: number,
  rev: number,
  type: string,
  next: TypeDefinition | null,
  enrichAgain = false,
): void {
  const before = store.typeDef(wikiId, type);
  if (canonical(before) === canonical(next)) return;
  const seq =
    (store.db
      .prepare<[number], { n: number | null }>('SELECT MAX(seq) AS n FROM type_changes WHERE revision_id = ?')
      .get(rev)?.n ?? 0) + 1;
  store.db
    .prepare(
      'INSERT INTO type_changes (revision_id, seq, type_key, before, after, enrich_again) VALUES (?, ?, ?, ?, ?, ?)',
    )
    .run(
      rev,
      seq,
      type,
      before ? JSON.stringify(before) : null,
      next ? JSON.stringify(next) : null,
      enrichAgain ? 1 : 0,
    );
  store.scope?.add('types', type);
  if (next) store.defineType(wikiId, type, next, true);
  else store.removeType(wikiId, type);
}

function typeOf(store: WikiStore, wikiId: number, type: string): TypeDefinition {
  const def = store.typeDef(wikiId, type);
  if (!def)
    throw new WikiError(
      'NOT_FOUND',
      `This wiki has no type “${type}” (its types: ${store.typeKeys(wikiId).join(', ')}).`,
    );
  return def;
}

function fieldFrom(
  store: WikiStore,
  wikiId: number,
  type: string,
  def: TypeDefinition,
  f: TypeFieldInput,
): FieldDef {
  const lives = def.incarnations === true;
  if (f.value === 'vocabulary' && !f.values)
    throw new WikiError('INVALID', `The field ${f.key} is a vocabulary: give its values.`);
  if (f.value !== 'vocabulary' && f.values)
    throw new WikiError('INVALID', `Only a vocabulary field has values; ${f.key} holds ${f.value}.`);
  if (f.colours) checkColours(f.key, f.values ?? [], f.colours);
  if (f.value !== 'entity' && f.types)
    throw new WikiError('INVALID', `Only an entity field names types; ${f.key} holds ${f.value}.`);
  if (f.value !== 'entity' && f.inverse)
    throw new WikiError('INVALID', `Only an entity field has a reverse label; ${f.key} holds ${f.value}.`);
  if (lives && !f.level)
    throw new WikiError(
      'INVALID',
      `A ${def.label} has lives: say whether ${f.key} belongs to the person or to one life (level: person or life).`,
    );
  if (!lives && f.level)
    throw new WikiError('INVALID', `A ${def.label} has no lives: ${f.key} takes no level.`);
  if (f.types) checkTypes(store, wikiId, f.types);
  if (fieldOfAny(def, f.key))
    throw new WikiError('INVALID', `The type ${type} already has a field ${f.key}.`);
  // FB-135: a field with a usual reverse label (office: Holders) gets it unless one is given.
  const inverse =
    f.inverse ??
    (f.value === 'entity'
      ? defaultInverse(type, def, { key: f.key, label: f.label, value: 'entity' })
      : undefined);
  return fieldSchema.parse({
    key: f.key,
    label: f.label,
    value: stored(f.value),
    ...(f.values ? { values: [...new Set(f.values)] } : {}),
    ...(f.colours ? { colours: f.colours } : {}),
    ...(f.types ? { entityTypes: [...new Set(f.types)] } : {}),
    ...(f.level ? { level: f.level === 'life' ? 'incarnation' : 'person' } : {}),
    ...(f.single !== undefined ? { single: f.single } : {}),
    ...(f.lifelong ? { lifelong: true } : {}),
    ...(inverse ? { inverse } : {}),
    about: f.about,
  });
}

/**
 * R1.2 (ADR 0151): colours given by value: each value one the vocabulary has, each colour readable on a card in both
 * themes, with its chip's text (src/wiki/categories.ts).
 */
function checkColours(
  field: string,
  values: readonly string[],
  given: Readonly<Record<string, string>>,
): void {
  for (const [v, c] of Object.entries(given)) {
    if (!values.includes(v))
      throw new WikiError('INVALID', `“${v}” is not a value of ${field} (its values: ${values.join(', ')}).`);
    const k = checkColour(c);
    if (!k.ok) throw new WikiError('INVALID', `The colour ${c} for “${v}” is ${k.why}.`);
  }
}

/** The type's own field or one every type has (name, main portrait). */
function fieldOfAny(def: TypeDefinition, k: string): FieldDef | undefined {
  return [...commonFields(def), ...def.fields].find((x) => x.key === k);
}

function checkTypes(store: WikiStore, wikiId: number, types: readonly string[]) {
  const known = store.typeKeys(wikiId);
  const unknown = types.filter((t) => !known.includes(t));
  if (unknown.length)
    throw new WikiError(
      'NOT_FOUND',
      `This wiki has no type ${unknown.map((t) => `“${t}”`).join(', ')} (its types: ${known.join(', ')}).`,
    );
}

/** The other types with lives that hold a life-level field with this key. */
function livesTypesWith(store: WikiStore, wikiId: number, k: string, except: string): string[] {
  return store.typeKeys(wikiId).filter((t) => {
    if (t === except || t === 'incarnation') return false;
    const d = store.typeDef(wikiId, t);
    return d?.incarnations === true && d.fields.some((f) => f.key === k && f.level === 'incarnation');
  });
}

function refuseUses(type: string, uses: readonly TypeUse[], change: string): void {
  if (uses.length === 0) return;
  throw new WikiError(
    'TYPE_IN_USE',
    `${change} is refused: the wiki still uses it. ${uses.map(useWords).join('; ')}. Change or retract those facts first (a type change never deletes facts).`,
    { type, uses },
  );
}

/** Writes a type's next definition after checking that nothing in use is taken away. */
function commit(
  store: WikiStore,
  wikiId: number,
  rev: number,
  type: string,
  next: TypeDefinition,
  change: string,
  enrichAgain: boolean,
): void {
  const parsed = typeDefinitionSchema.parse(next);
  refuseUses(type, usesLost(store, wikiId, type, store.typeDef(wikiId, type), parsed), change);
  writeType(store, wikiId, rev, type, parsed, enrichAgain);
}

/**
 * DASH-8 (#330): a change naming the type's version it was made from is refused once the type has changed since, saying
 * what it holds now (its label, line, stages and checklist, and its version), so the form can show both and the agent
 * can read it again. The version is the type's before this revision: an earlier change of the same revision to it
 * (adding a life-level field writes `incarnation` too) does not count.
 */
export function checkTypeVersion(
  store: WikiStore,
  wikiId: number,
  rev: number,
  op: { type: string; version?: number | undefined },
): void {
  if (op.version === undefined) return;
  const now = store.typeVersion(wikiId, op.type);
  if (now === null) return; // typeOf says there is no such type
  const own =
    store.db
      .prepare<[number, string], { n: number }>(
        'SELECT COUNT(*) AS n FROM type_changes WHERE revision_id = ? AND type_key = ? AND after IS NOT NULL',
      )
      .get(rev, op.type)?.n ?? 0;
  if (now - own === op.version || now === op.version) return;
  const def = store.typeDef(wikiId, op.type)!;
  throw new WikiError(
    'CONFLICT',
    `Not changed: the type ${op.type} has changed since version ${op.version} was read (it is at version ${now}). Read it again (wiki_guide topic types, type ${op.type}) and make the change on what it says now.`,
    {
      type: op.type,
      version: now,
      label: def.label,
      ...(def.about ? { about: def.about } : {}),
      lifecycle: def.lifecycle ?? [],
      checklist: def.checklist ?? '',
    },
  );
}

export function applyTypeOp(store: WikiStore, wikiId: number, rev: number, op: TypeOp): void {
  if (op.op !== 'add_type') checkTypeVersion(store, wikiId, rev, op);
  // FB-145: a new type has no pages to enrich again.
  const again = op.op !== 'add_type' && op.enrichAgain === true;
  switch (op.op) {
    case 'convert_field':
      // It writes facts too: the revision's applier does it (src/wiki/revisions.ts, convertField).
      throw new WikiError('INVALID', 'convert_field is applied by a revision.');
    case 'add_type': {
      if (store.typeKeys(wikiId).includes(op.key))
        throw new WikiError('INVALID', `This wiki already has a type ${op.key}.`);
      const shell: TypeDefinition = {
        label: op.label,
        fields: [],
        about: op.about,
        ...(op.lives ? { incarnations: true } : {}),
        ...(op.lifecycle?.length ? { lifecycle: [...new Set(op.lifecycle)] } : {}),
      };
      writeType(store, wikiId, rev, op.key, typeDefinitionSchema.parse(shell));
      for (const f of op.fields ?? [])
        applyTypeOp(store, wikiId, rev, { op: 'add_field', type: op.key, field: f });
      return;
    }
    case 'add_field': {
      const def = typeOf(store, wikiId, op.type);
      const field = fieldFrom(store, wikiId, op.type, def, op.field);
      commit(
        store,
        wikiId,
        rev,
        op.type,
        { ...def, fields: [...def.fields, field] },
        `Adding ${op.field.key}`,
        again,
      );
      // A life-level field is held by the lives (entities of the type incarnation).
      if (field.level === 'incarnation' && op.type !== 'incarnation') {
        const inc = typeOf(store, wikiId, 'incarnation');
        const there = inc.fields.find((f) => f.key === field.key);
        if (!there)
          writeType(store, wikiId, rev, 'incarnation', { ...inc, fields: [...inc.fields, field] }, again);
        else if (there.value !== field.value)
          throw new WikiError(
            'INVALID',
            `A life already has a field ${field.key} holding ${kindWords(there.value)}: give this one another key.`,
          );
      }
      return;
    }
    case 'change_field':
    case 'remove_field': {
      const def = typeOf(store, wikiId, op.type);
      const old = def.fields.find((f) => f.key === op.field);
      if (!old) {
        const common = fieldOfAny(def, op.field);
        throw new WikiError(
          common ? 'INVALID' : 'NOT_A_FIELD',
          common
            ? `${op.field} is a field every type has; it cannot be changed here.`
            : `“${op.field}” is not a field of the type “${op.type}” (its fields: ${def.fields.map((f) => f.key).join(', ')}).`,
        );
      }
      const next = op.op === 'remove_field' ? null : changed(store, wikiId, old, op);
      const fields = next
        ? def.fields.map((f) => (f.key === old.key ? next : f))
        : def.fields.filter((f) => f !== old);
      const words =
        op.op === 'remove_field' ? `Removing the field ${op.field}` : `Changing the field ${op.field}`;
      // The lives' copy of a life-level field goes with it, unless another type with lives still has it.
      const mirror = old.level === 'incarnation' && op.type !== 'incarnation' ? 'incarnation' : null;
      if (mirror) {
        const inc = typeOf(store, wikiId, mirror);
        const there = inc.fields.find((f) => f.key === old.key);
        const shared = livesTypesWith(store, wikiId, old.key, op.type).length > 0;
        if (there && !(shared && next === null)) {
          const incFields = next
            ? inc.fields.map((f) => (f.key === old.key ? next : f))
            : inc.fields.filter((f) => f.key !== old.key);
          commit(store, wikiId, rev, mirror, { ...inc, fields: incFields }, words, again);
        }
      }
      commit(store, wikiId, rev, op.type, { ...def, fields }, words, again);
      return;
    }
    case 'change_type': {
      const def = typeOf(store, wikiId, op.type);
      const next: TypeDefinition = {
        ...def,
        ...(op.label ? { label: op.label } : {}),
        ...(op.about ? { about: op.about } : {}),
        ...(op.addLifecycle
          ? { lifecycle: [...new Set([...(def.lifecycle ?? []), ...op.addLifecycle])] }
          : {}),
      };
      // E1 (ADR 0146): the checklist is given whole; empty (or only spaces) takes it away.
      if (op.checklist !== undefined) {
        const text = op.checklist.replace(/\r\n?/g, '\n').trim();
        if (text) next.checklist = text;
        else delete next.checklist;
      }
      commit(store, wikiId, rev, op.type, next, `Changing the type ${op.type}`, again);
      return;
    }
  }
}

function changed(
  store: WikiStore,
  wikiId: number,
  old: FieldDef,
  op: z.infer<typeof changeFieldSchema>,
): FieldDef {
  const value = op.value ? stored(op.value) : old.value;
  if (op.addValues || op.removeValues || op.colours || op.order) {
    if (value !== 'enum')
      throw new WikiError(
        'INVALID',
        `Only a vocabulary field has values; ${old.key} holds ${kindWords(value)}.`,
      );
  }
  if ((op.addTypes || op.removeTypes) && value !== 'entity')
    throw new WikiError('INVALID', `Only an entity field names types; ${old.key} holds ${kindWords(value)}.`);
  if (op.inverse?.trim() && value !== 'entity')
    throw new WikiError(
      'INVALID',
      `Only an entity field has a reverse label; ${old.key} holds ${kindWords(value)}.`,
    );
  if (op.addTypes) checkTypes(store, wikiId, op.addTypes);
  let values = value === 'enum' ? (old.values ?? []) : undefined;
  if (values) {
    values = [...values, ...(op.addValues ?? []).filter((v) => !values!.includes(v))];
    if (op.removeValues) values = values.filter((v) => !op.removeValues!.includes(v));
    if (values.length === 0) throw new WikiError('INVALID', `A vocabulary keeps at least one value.`);
    if (op.order) {
      const given = op.order;
      const same = given.length === values.length && new Set(given).size === given.length;
      if (!same || values.some((v) => !given.includes(v)))
        throw new WikiError(
          'INVALID',
          `A new order names every value of ${old.key} once (its values: ${values.join(', ')}).`,
        );
      values = [...given];
    }
  }
  // R1.2 (ADR 0151): colours follow their values; a value removed takes its colour with it.
  let colourMap: Record<string, string> | undefined = old.colours ? { ...old.colours } : undefined;
  if (op.colours) {
    checkColours(old.key, values ?? [], op.colours);
    colourMap = { ...(colourMap ?? {}), ...op.colours };
  }
  if (colourMap && values) {
    const kept = values;
    colourMap = Object.fromEntries(Object.entries(colourMap).filter(([v]) => kept.includes(v)));
    if (Object.keys(colourMap).length === 0) colourMap = undefined;
  }
  let entityTypes = value === 'entity' ? old.entityTypes : undefined;
  if (op.addTypes && entityTypes) entityTypes = [...new Set([...entityTypes, ...op.addTypes])];
  if (op.removeTypes) {
    const from = entityTypes ?? store.typeKeys(wikiId);
    entityTypes = from.filter((t) => !op.removeTypes!.includes(t));
    if (entityTypes.length === 0)
      throw new WikiError('INVALID', `${old.key} must still name at least one type.`);
  }
  const { values: _v, entityTypes: _t, lifelong: _l, colours: _c, inverse: _i, ...rest } = old;
  const lifelong = op.lifelong ?? old.lifelong;
  // FB-135: the reverse label, kept while it holds entities; given empty, taken away.
  const inverse = value !== 'entity' ? undefined : op.inverse !== undefined ? op.inverse.trim() : old.inverse;
  return fieldSchema.parse({
    ...rest,
    value,
    ...(lifelong ? { lifelong: true } : {}),
    ...(inverse ? { inverse } : {}),
    ...(op.label ? { label: op.label } : {}),
    ...(op.about ? { about: op.about } : {}),
    ...(op.single !== undefined ? { single: op.single } : {}),
    ...(values ? { values } : {}),
    ...(colourMap && value === 'enum' ? { colours: colourMap } : {}),
    ...(entityTypes ? { entityTypes } : {}),
  });
}

// ---------------------------------------------------------------------------------------------- reverting

interface TypeRow {
  type_key: string;
  before: string | null;
  after: string | null;
}

/**
 * Puts back each type the target revision changed, as it was before, in two phases around the revert of its records.
 * `first` (before them): a type changed again since is refused, naming the later revisions (revert them first, or
 * together); when going back takes nothing in use away, every type goes back now, so the records the revert puts
 * back (facts of a field a revert of a revert adds again) fit it. `last` (after them, the target's own facts gone): the
 * rest go back, unless facts still use what the target added: then nothing more changes, and `ask` opens one question
 * saying what uses it.
 */
export function revertTypes(
  store: WikiStore,
  wikiId: number,
  rev: number,
  target: number,
  targetUid: string,
  phase: 'first' | 'last',
  ask: (text: string, details: object, items: string[]) => string,
): { restored: string[]; question?: { question: string; type: string; why: string } } {
  const rows = store.db
    .prepare<[number], TypeRow>(
      'SELECT type_key, before, after FROM type_changes WHERE revision_id = ? ORDER BY seq',
    )
    .all(target);
  if (rows.length === 0) return { restored: [] };
  const per = new Map<string, { before: TypeDefinition | null; after: TypeDefinition | null }>();
  const parse = (s: string | null) => (s ? typeDefinitionSchema.parse(JSON.parse(s)) : null);
  for (const r of rows) {
    const cur = per.get(r.type_key);
    if (cur) cur.after = parse(r.after);
    else per.set(r.type_key, { before: parse(r.before), after: parse(r.after) });
  }
  if (phase === 'last') {
    for (const [type, c] of per)
      if (canonical(store.typeDef(wikiId, type)) === canonical(c.before)) per.delete(type);
    if (per.size === 0) return { restored: [] };
  }
  for (const [type, c] of per) {
    if (phase === 'first' && canonical(store.typeDef(wikiId, type)) !== canonical(c.after)) {
      const later = store.db
        .prepare<[string, number, number], { uid: string }>(
          `SELECT DISTINCT r.uid FROM type_changes t JOIN revisions r ON r.id = t.revision_id
            WHERE t.type_key = ? AND r.application_seq > (SELECT application_seq FROM revisions WHERE id=?) AND r.wiki_id = ? AND r.state IN ('applied', 'verified')
            ORDER BY r.application_seq DESC LIMIT 5`,
        )
        .all(type, target, wikiId)
        .map((r) => r.uid);
      throw new WikiError(
        'CONFLICT',
        `The type ${type} has changed since${later.length ? ` (${later.join(', ')})` : ''}: revert ${later.length === 1 ? 'that' : 'those'} first, or together with ${targetUid}.`,
        { type, later },
      );
    }
  }
  // W4g.2 (ADR 0138, 2g): in the first phase, facts the target changed (not made) and untouched since go back with the
  // revert (a converted field's facts take their text again), so they do not hold its type back.
  const own = new Set<number>();
  if (phase === 'first')
    for (const c of store.db
      .prepare<[number], { item_id: number; after: string }>(
        "SELECT item_id, after FROM changes WHERE revision_id = ? AND item_kind = 'fact' AND before IS NOT NULL ORDER BY id",
      )
      .all(target))
      if (canonical(store.stateOf('fact', c.item_id)) === canonical(JSON.parse(c.after))) own.add(c.item_id);
  const uses = [...per].flatMap(([type, c]) =>
    usesLost(store, wikiId, type, c.after, c.before, own).map((u) => ({ type, u })),
  );
  if (phase === 'first') {
    // All of the revision's types or none: a life-level field goes from the type and its lives together.
    if (uses.length) return { restored: [] };
    for (const [type, c] of per) writeType(store, wikiId, rev, type, c.before);
    return { restored: [...per.keys()] };
  }
  if (uses.length) {
    const types = [...new Set(uses.map((x) => x.type))];
    const why = uses.map((x) => useWords(x.u)).join('; ');
    const question = ask(
      `Reverting ${targetUid} would take away what it gave the type ${types.join(' and ')}, and the wiki still uses it: ${why}. A type revert never deletes facts: change or retract them and revert again, or keep the change.`,
      {
        reverting: targetUid,
        kind: 'type',
        uid: types[0],
        types,
        uses: uses.map((x) => ({ type: x.type, ...x.u })),
      },
      [...new Set(uses.flatMap((x) => x.u.uids))].slice(0, 20),
    );
    return { restored: [], question: { question, type: types[0]!, why } };
  }
  // The lives' type last when it was added to, first when it was taken from: order does not matter to the records.
  for (const [type, c] of per) writeType(store, wikiId, rev, type, c.before);
  return { restored: [...per.keys()] };
}

// ---------------------------------------------------------------------------------------------- in words

function fieldWords(f: FieldDef): string {
  const kind =
    f.value === 'entity' && f.entityTypes
      ? `an entity (${f.entityTypes.join(' or ')})`
      : f.value === 'enum'
        ? `a vocabulary (${(f.values ?? []).join(', ')})`
        : kindWords(f.value);
  return `${f.key} “${f.label}”, ${kind}${f.level === 'person' ? ', of the person' : f.level === 'incarnation' ? ', of one life' : ''}`;
}

/** What one type change did, in words (for Review and a revision's changes). */
export function typeDiffWords(
  type: string,
  before: TypeDefinition | null,
  after: TypeDefinition | null,
): string[] {
  if (!before && after)
    return [
      `added the type ${type} “${after.label}”${after.incarnations ? ' (with lives)' : ''}${after.fields.length ? `, with ${after.fields.map((f) => f.key).join(', ')}` : ''}`,
    ];
  if (before && !after) return [`removed the type ${type} “${before.label}”`];
  if (!before || !after) return [];
  const out: string[] = [];
  if (before.label !== after.label)
    out.push(`renamed the type ${type} “${before.label}” to “${after.label}”`);
  if (before.about !== after.about) out.push(`reworded the line for the type ${type}`);
  const lc = (after.lifecycle ?? []).filter((s) => !(before.lifecycle ?? []).includes(s));
  if (lc.length) out.push(`gave the type ${type} the lifecycle stages ${lc.join(', ')}`);
  for (const f of after.fields) {
    const b = before.fields.find((x) => x.key === f.key);
    if (!b) {
      out.push(`added the field ${fieldWords(f)} to ${type}`);
      continue;
    }
    if (canonical(b) === canonical(f)) continue;
    const parts: string[] = [];
    if (b.label !== f.label) parts.push(`label “${b.label}” → “${f.label}”`);
    if (b.about !== f.about) parts.push('its line reworded');
    if (b.value !== f.value) parts.push(`holds ${kindWords(b.value)} → ${kindWords(f.value)}`);
    const addV = (f.values ?? []).filter((v) => !(b.values ?? []).includes(v));
    const goneV = (b.values ?? []).filter((v) => !(f.values ?? []).includes(v));
    if (addV.length) parts.push(`values added: ${addV.join(', ')}`);
    if (goneV.length) parts.push(`values removed: ${goneV.join(', ')}`);
    const kept = (f.values ?? []).filter((v) => (b.values ?? []).includes(v));
    if (kept.join('\n') !== (b.values ?? []).filter((v) => kept.includes(v)).join('\n'))
      parts.push(`values in the order ${(f.values ?? []).join(', ')}`);
    const recoloured = Object.entries(f.colours ?? {}).filter(([v, c]) => (b.colours ?? {})[v] !== c);
    if (recoloured.length) parts.push(`colours ${recoloured.map(([v, c]) => `${v} ${c}`).join(', ')}`);
    const addT = (f.entityTypes ?? []).filter((v) => !(b.entityTypes ?? []).includes(v));
    const goneT = (b.entityTypes ?? []).filter((v) => !(f.entityTypes ?? []).includes(v));
    if (addT.length && b.entityTypes) parts.push(`may name ${addT.join(', ')} too`);
    if (goneT.length || (!b.entityTypes && f.entityTypes))
      parts.push(`names only ${(f.entityTypes ?? []).join(', ')}`);
    if (b.single !== f.single) parts.push(f.single ? 'one value at a time' : 'many values');
    if (b.inverse !== f.inverse)
      parts.push(
        f.inverse
          ? `listed on the page it names as “${f.inverse}”${b.inverse ? ` (was “${b.inverse}”)` : ''}`
          : 'no longer listed on the page it names',
      );
    out.push(`changed the field ${type}.${f.key}: ${parts.join('; ') || 'reworded'}`);
  }
  for (const b of before.fields)
    if (!after.fields.some((f) => f.key === b.key)) out.push(`removed the field ${b.key} from ${type}`);
  return out;
}

export function typeChangeWords(store: WikiStore, revisionId: number): string[] {
  return store.db
    .prepare<[number], TypeRow>(
      'SELECT type_key, before, after FROM type_changes WHERE revision_id = ? ORDER BY seq',
    )
    .all(revisionId)
    .flatMap((r) =>
      typeDiffWords(
        r.type_key,
        r.before ? (JSON.parse(r.before) as TypeDefinition) : null,
        r.after ? (JSON.parse(r.after) as TypeDefinition) : null,
      ),
    );
}

/** A type operation in words, before it is applied (a draft's `show` and a preview). */
export function typeOpWords(op: TypeOp): string {
  // FB-145: said on Review, so the owner sees why the type's pages came due.
  const again =
    op.op !== 'add_type' && op.enrichAgain === true ? `, every ${op.type} to be enriched again` : '';
  return opWords(op) + again;
}

function opWords(op: TypeOp): string {
  switch (op.op) {
    case 'add_type':
      return `adds the type ${op.key} “${op.label}”${op.lives ? ' (with lives)' : ''}${op.fields?.length ? `, with ${op.fields.map((f) => f.key).join(', ')}` : ''}`;
    case 'add_field':
      return `adds the field ${op.field.key} “${op.field.label}” (${op.field.value}${op.field.level ? `, of ${op.field.level === 'life' ? 'one life' : 'the person'}` : ''}) to ${op.type}`;
    case 'change_field':
      return `changes the field ${op.type}.${op.field}${op.addValues ? `: values ${op.addValues.join(', ')} added` : ''}${op.removeValues ? `: values ${op.removeValues.join(', ')} removed` : ''}${op.order ? `: values in the order ${op.order.join(', ')}` : ''}${
        op.colours
          ? `: colours ${Object.entries(op.colours)
              .map(([v, c]) => `${v} ${c}`)
              .join(', ')}`
          : ''
      }${op.addTypes ? `: may name ${op.addTypes.join(', ')}` : ''}${op.label ? `: “${op.label}”` : ''}${op.lifelong === true ? ': lifelong' : op.lifelong === false ? ': no longer lifelong' : ''}${
        op.inverse === undefined
          ? ''
          : op.inverse.trim()
            ? `: listed on the page it names as “${op.inverse.trim()}”`
            : ': no longer listed on the page it names'
      }`;
    case 'remove_field':
      return `removes the field ${op.field} from ${op.type}`;
    case 'change_type':
      return `changes the type ${op.type}${op.label ? `: “${op.label}”` : ''}${op.checklist === undefined ? '' : op.checklist.trim() ? ': its enrichment checklist' : ': its enrichment checklist taken away'}`;
    case 'convert_field': {
      const stubs = (op.map ?? []).filter((m) => m.stub).length;
      return `converts the field ${op.type}.${op.field} from text to entities (${op.types.join(' or ')}): ${(op.map ?? []).length} value${(op.map ?? []).length === 1 ? '' : 's'} mapped${stubs ? `, ${stubs} to new stubs` : ''}`;
    }
  }
}

// ---------------------------------------------------------------------------------------------- the Types page

export interface TypeFieldRow {
  readonly key: string;
  readonly label: string;
  readonly kind: FieldKind;
  readonly values?: readonly string[];
  /** R1.2 (ADR 0151): a vocabulary's colours by value. */
  readonly colours?: Readonly<Record<string, string>>;
  readonly types?: readonly string[];
  /** For a type with lives: where a fact of it belongs. */
  readonly level?: 'person' | 'life' | 'either';
  readonly single: boolean;
  /** W4g (ADR 0138): it holds for the subject's whole life. */
  readonly lifelong: boolean;
  readonly about?: string;
  /** FB-135 (#261): an entity field's heading on the page it names; absent: not listed there. */
  readonly inverse?: string;
  /** R1.2 (ADR 0151): a vocabulary's facts by value (a value no fact uses: absent). */
  readonly valueUses?: Readonly<Record<string, number>>;
  /** How many facts use it, and on how many entities (for a life-level field: on the lives). */
  readonly facts: number;
  readonly entities: number;
  /** A field every type has (name; main portrait): shown, not changed here. */
  readonly common: boolean;
}

export interface TypesPageType {
  readonly key: string;
  /** DASH-8 (#330): its version, which every change the page makes names. */
  readonly version: number;
  readonly label: string;
  readonly about?: string;
  /** E1 (ADR 0146): the owner's enrichment checklist, when it has one. */
  readonly checklist?: string;
  readonly lives: boolean;
  readonly lifecycle: readonly string[];
  /** How many entities are of it. */
  readonly entities: number;
  /** FB-145: its finished (enriched) pages, which a change asking for every page to be enriched again makes due. */
  readonly enriched: number;
  readonly fields: readonly TypeFieldRow[];
}

/**
 * W4f (ADR 0135): every type of a wiki for the reader's Types page, with its fields, and the counts of the entities and
 * facts using each (what a change would have to respect).
 */
export function typesPage(
  store: WikiStore,
  wikiId: number,
  single: (key: string) => boolean,
): TypesPageType[] {
  const entities = new Map(
    store.db
      .prepare<[number], { t: string; n: number }>(
        'SELECT type_key AS t, COUNT(*) AS n FROM entities WHERE wiki_id = ? AND deleted = 0 GROUP BY type_key',
      )
      .all(wikiId)
      .map((r) => [r.t, r.n]),
  );
  // FB-145: the finished pages by type (as src/wiki/enrichment-changes.ts, finishedPages, counts them).
  const enriched = new Map(
    store.db
      .prepare<[number], { t: string; n: number }>(
        `SELECT e.type_key AS t, COUNT(*) AS n FROM entities e WHERE e.wiki_id = ? AND e.deleted = 0 AND e.person_id IS NULL
          AND EXISTS (SELECT 1 FROM enrichments WHERE entity_id = e.id AND outcome = 'enriched') GROUP BY e.type_key`,
      )
      .all(wikiId)
      .map((r) => [r.t, r.n]),
  );
  // Facts by the subject's type, and (for lives) by the life's person's type.
  const own = new Map<string, { facts: number; entities: number }>();
  for (const r of store.db
    .prepare<[number], { t: string; p: string; n: number; e: number }>(
      `SELECT e.type_key AS t, f.property AS p, COUNT(*) AS n, COUNT(DISTINCT e.id) AS e FROM facts f
         JOIN entities e ON e.id = f.subject_id AND e.deleted = 0
        WHERE f.wiki_id = ? AND f.deleted = 0 GROUP BY e.type_key, f.property`,
    )
    .all(wikiId))
    own.set(`${r.t}:${r.p}`, { facts: r.n, entities: r.e });
  const onLives = new Map<string, { facts: number; entities: number }>();
  for (const r of store.db
    .prepare<[number], { t: string; p: string; n: number; e: number }>(
      `SELECT pe.type_key AS t, f.property AS p, COUNT(*) AS n, COUNT(DISTINCT e.id) AS e FROM facts f
         JOIN entities e ON e.id = f.subject_id AND e.deleted = 0 AND e.person_id IS NOT NULL
         JOIN entities pe ON pe.id = e.person_id
        WHERE f.wiki_id = ? AND f.deleted = 0 GROUP BY pe.type_key, f.property`,
    )
    .all(wikiId))
    onLives.set(`${r.t}:${r.p}`, { facts: r.n, entities: r.e });
  // R1.2: a vocabulary's facts by value, by the subject's type.
  const byValue = new Map<string, Record<string, number>>();
  for (const r of store.db
    .prepare<[number], { t: string; p: string; v: string; n: number }>(
      `SELECT e.type_key AS t, f.property AS p, f.value_text AS v, COUNT(*) AS n FROM facts f
         JOIN entities e ON e.id = f.subject_id AND e.deleted = 0
        WHERE f.wiki_id = ? AND f.deleted = 0 AND f.value_kind = 'enum' GROUP BY e.type_key, f.property, f.value_text`,
    )
    .all(wikiId)) {
    const k = `${r.t}:${r.p}`;
    byValue.set(k, { ...(byValue.get(k) ?? {}), [r.v]: r.n });
  }
  return store.typeKeys(wikiId).flatMap((key) => {
    const def = store.typeDef(wikiId, key);
    if (!def) return [];
    const lives = def.incarnations === true;
    const common = commonFields(def);
    const fields = [...common, ...def.fields].map((f): TypeFieldRow => {
      const use = (lives && f.level === 'incarnation' ? onLives : own).get(`${key}:${f.key}`) ?? {
        facts: 0,
        entities: 0,
      };
      return {
        key: f.key,
        label: f.label,
        kind: kindWords(f.value),
        ...(f.values ? { values: f.values } : {}),
        ...(f.colours ? { colours: f.colours } : {}),
        ...(f.value === 'enum' && byValue.has(`${key}:${f.key}`)
          ? { valueUses: byValue.get(`${key}:${f.key}`)! }
          : {}),
        ...(f.entityTypes ? { types: f.entityTypes } : {}),
        ...(lives
          ? {
              level:
                f.level === 'person'
                  ? ('person' as const)
                  : f.level === 'incarnation'
                    ? ('life' as const)
                    : ('either' as const),
            }
          : {}),
        // W4i (ADR 0150): a name is one at a time too (aliases and retrospective names aside).
        single: f.single ?? single(f.key),
        lifelong: f.lifelong === true,
        ...(f.about ? { about: f.about } : {}),
        ...(f.value === 'entity' && f.inverse ? { inverse: f.inverse } : {}),
        facts: use.facts,
        entities: use.entities,
        common: common.includes(f),
      };
    });
    return [
      {
        key,
        version: store.typeVersion(wikiId, key) ?? 1,
        label: def.label,
        ...(def.about ? { about: def.about } : {}),
        ...(def.checklist ? { checklist: def.checklist } : {}),
        lives,
        lifecycle: def.lifecycle ?? [],
        entities: entities.get(key) ?? 0,
        enriched: enriched.get(key) ?? 0,
        fields,
      },
    ];
  });
}

/** The type operations as one schema (the Types page's change, the agents' tool). */
export const typeOpSchema = z.discriminatedUnion('op', [
  addTypeSchema,
  addFieldSchema,
  changeFieldSchema,
  removeFieldSchema,
  changeTypeSchema,
  convertFieldSchema,
]);
