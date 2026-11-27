/**
 * The fields the vendored spec (spec/legendkeeper-openapi.json) defines for an object type, as the read-backs need
 * them: a field LegendKeeper returns that is not here is API drift, never a reason on its own to fail a verification.
 *
 * R4 A7-01: also for what a page holds, walked along the spec's own schemas from a list of blocks (`SPEC_BLOCKS`): a
 * block by its kind (the `Block` union's discriminator, with the read-only `version` of its versioned form), a run (the
 * fields of every form a run takes: a text run's marks, a mention, a break), a run's mention, and every object inside a
 * block (a key-value row, a collection item, an infobox's property by its own kind).
 */
import { defs } from './registry.defs.generated.js';

export type SpecObjectType = 'Resource' | 'Asset';

type Schema = Record<string, unknown>;
type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

const cache = new Map<string, ReadonlySet<string>>();

export function specFields(objectType: SpecObjectType): ReadonlySet<string> {
  let f = cache.get(objectType);
  if (!f) {
    const props = (defs[objectType] as { properties?: Record<string, unknown> } | undefined)?.properties;
    f = new Set(Object.keys(props ?? {}));
    cache.set(objectType, f);
  }
  return f;
}

// ============================================================================================ walking a page's blocks

/** A schema of the vendored spec as a walk reaches it, with the name a message gives it (`ParagraphBlock`, `Run`). */
export interface SpecNode {
  readonly schema: Schema;
  readonly name: string;
}

/** An object as the spec defines it at a node: its name, the fields its schema has, and each field's own node. */
export interface SpecObject {
  readonly name: string;
  readonly fields: ReadonlySet<string>;
  field(key: string): SpecNode | null;
}

/** A list of blocks (a document's `blocks`, a container's `children`): where a walk of a page starts. */
export const SPEC_BLOCKS: SpecNode = {
  schema: { type: 'array', items: { $ref: '#/$defs/Block' } },
  name: 'Block[]',
};

const refName = (s: Schema): string | null =>
  typeof s.$ref === 'string' ? (s.$ref.split('/').pop() ?? null) : null;

/** The node a schema stands for: its `$ref`s followed, named by the last definition reached (else as it was). */
function resolve(at: SpecNode): SpecNode {
  let cur = at;
  for (let i = 0; i < 32; i++) {
    const n = refName(cur.schema);
    if (n === null) break;
    const s = defs[n] as Schema | undefined;
    if (!s) break;
    cur = { schema: s, name: n };
  }
  return cur;
}

const objects = new WeakMap<Schema, SpecObject | null>();
const tagged = new WeakMap<Schema, Map<string, SpecObject | null>>();

/** The fields of every object form of a schema (one object, or a union's object forms), and each one's schema. */
function build(node: SpecNode): SpecObject | null {
  const props = new Map<string, Schema>();
  let any = false;
  const add = (s: Schema): void => {
    if (Array.isArray(s.oneOf) || Array.isArray(s.anyOf)) {
      for (const b of (s.oneOf ?? s.anyOf) as Schema[]) add(resolve({ schema: b, name: node.name }).schema);
      return;
    }
    if (!isObj(s.properties)) return;
    any = true;
    for (const [k, v] of Object.entries(s.properties)) if (!props.has(k) && isObj(v)) props.set(k, v);
  };
  add(node.schema);
  // A block's or a property's read-only `version` (and anything else) of its versioned form, `Versioned<Name>`.
  const versioned = defs[`Versioned${node.name}`] as Schema | undefined;
  if (versioned) add(versioned);
  if (!any) return null;
  const children = new Map<string, SpecNode | null>();
  return {
    name: node.name,
    fields: new Set(props.keys()),
    field(key) {
      if (!children.has(key)) {
        const s = props.get(key);
        children.set(key, s ? resolve({ schema: s, name: `${node.name}.${key}` }) : null);
      }
      return children.get(key) ?? null;
    },
  };
}

/**
 * The object `value` is at node `at` (null: no node, or the spec has no object there that it can be, such as a block of
 * a kind the spec does not know). A union with a discriminator is told apart by it (a block by its `kind`); one without
 * (a run's forms) gives the fields of every form.
 */
export function specObject(at: SpecNode | null, value: unknown): SpecObject | null {
  if (at === null || !isObj(value)) return null;
  const node = resolve(at);
  const s = node.schema;
  const d = s.discriminator as { propertyName?: string; mapping?: Record<string, string> } | undefined;
  if (d && typeof d.propertyName === 'string' && (Array.isArray(s.oneOf) || Array.isArray(s.anyOf))) {
    const tag = value[d.propertyName];
    if (typeof tag !== 'string') return null;
    let byTag = tagged.get(s);
    if (!byTag) tagged.set(s, (byTag = new Map<string, SpecObject | null>()));
    if (!byTag.has(tag)) {
      const ref = d.mapping?.[tag];
      byTag.set(tag, ref ? build(resolve({ schema: { $ref: ref }, name: node.name })) : null);
    }
    return byTag.get(tag) ?? null;
  }
  if (!objects.has(s)) objects.set(s, build(node));
  return objects.get(s) ?? null;
}

const itemNodes = new WeakMap<Schema, SpecNode | null>();

/** The node of an array's items at `at` (null: none, or not an array there). */
export function specItems(at: SpecNode | null): SpecNode | null {
  if (at === null) return null;
  const node = resolve(at);
  if (!itemNodes.has(node.schema)) {
    const items = node.schema.items;
    itemNodes.set(node.schema, isObj(items) ? resolve({ schema: items, name: `${node.name}[]` }) : null);
  }
  return itemNodes.get(node.schema) ?? null;
}

/**
 * R4 A7-01: `value` without the fields the spec does not define where they are (API drift), walked from `at` (a list
 * of blocks by default), and their names (`<schema>.<field>`). Everything the spec defines is kept as it is (a block's
 * `version` too), and so is an object the spec has nothing for there (a block of an unknown kind): the same objects,
 * copied only where something was taken out.
 */
export function withoutApiDrift(
  value: unknown,
  at: SpecNode | null = SPEC_BLOCKS,
): { readonly value: unknown; readonly drift: readonly string[] } {
  const drift = new Set<string>();
  const strip = (v: unknown, node: SpecNode | null, depth: number): unknown => {
    if (depth > 200 || node === null) return v;
    if (Array.isArray(v)) {
      const list = v as readonly unknown[];
      const items = specItems(node);
      let out: unknown[] | null = null;
      list.forEach((x, i) => {
        const y = strip(x, items, depth + 1);
        if (y !== x) (out ??= [...list])[i] = y;
      });
      return out ?? v;
    }
    const shape = specObject(node, v);
    if (!shape || !isObj(v)) return v;
    let out: Obj | null = null;
    for (const [k, x] of Object.entries(v)) {
      if (!shape.fields.has(k)) {
        drift.add(`${shape.name}.${k}`);
        out ??= { ...v };
        delete out[k];
        continue;
      }
      const y = strip(x, shape.field(k), depth + 1);
      if (y !== x) (out ??= { ...v })[k] = y;
    }
    return out ?? v;
  };
  const stripped = strip(value, at, 0);
  return { value: stripped, drift: [...drift].sort() };
}
