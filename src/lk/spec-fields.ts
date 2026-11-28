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

/** R4 A7-03: also a calendar, a board's content and a document (the whole-entity writes and the snapshot pieces). */
export type SpecObjectType = 'Resource' | 'Asset' | 'Calendar' | 'BoardContent' | 'Document';

type Schema = Record<string, unknown>;
type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

const cache = new Map<string, ReadonlySet<string>>();

/**
 * R4 A7-03: the fields of `o` the spec does not define for its object type (API drift), with their values; undefined
 * when there are none.
 */
export function unknownFields(o: unknown, objectType: SpecObjectType): Record<string, unknown> | undefined {
  if (!isObj(o)) return undefined;
  const known = specFields(objectType);
  let out: Record<string, unknown> | undefined;
  for (const [k, v] of Object.entries(o)) if (v !== undefined && !known.has(k)) (out ??= {})[k] = v;
  return out;
}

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

/** A run (the fields of every form a run takes: a text run's marks, a mention, a break). */
export const SPEC_RUN: SpecNode = { schema: { $ref: '#/$defs/Run' }, name: 'Run' };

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

// ============================================================================================ the write shape (R4 A7-02)

/** R4 A7-02: one field the write shape left out (API drift): how often, and on which blocks. */
export interface DroppedField {
  /** `<schema>.<field>`: `ParagraphBlock.pos`, `Run.color`, `Run.mention.kind`. */
  readonly field: string;
  readonly count: number;
  /** A run's field (or its mention's): Markdown shows such a block as a keep region (ADR 0022 decision 6). */
  readonly run: boolean;
  /** The ids of the blocks it was on (the innermost block), at most 20. */
  readonly blocks: readonly string[];
}

export interface BlocksForWrite {
  readonly blocks: unknown[];
  /** What was left out, by field (sorted). Empty: the blocks were already in the write form. */
  readonly dropped: readonly DroppedField[];
  /** Every block a run's (or a run's mention's) field was taken from (the innermost block's id). */
  readonly runBlocks: ReadonlySet<string>;
}

const isTextless = (r: Obj): boolean => typeof r.text !== 'string' && !isObj(r.mention) && r.break !== true;

/**
 * R4 A7-02: blocks as LegendKeeper's write format takes them back, the one write shape every path that writes blocks it
 * read uses: each block's read-only `version` left out, and every field the vendored spec does not define where it is
 * (API drift: named in `dropped`), at any depth, as the registry would refuse it (`additionalProperties: false`). What
 * the spec defines is kept as it is, and so is an object the spec has nothing for (a block of a kind it does not know).
 * A run with text, a mention or a break whose only unknown part is a mark keeps its text: the mark goes. A run with
 * none of them is an inline icon and is kept exactly as it is, so it stays what the write format cannot take (it is
 * never sent: the callers hold such a block, or leave it out with a note). A copy: the blocks given are not changed.
 */
export function blocksForWrite(blocks: readonly unknown[]): BlocksForWrite {
  const dropped = new Map<string, { count: number; run: boolean; blocks: Set<string> }>();
  const runBlocks = new Set<string>();
  const drop = (field: string, run: boolean, blockId: string | null): void => {
    let d = dropped.get(field);
    if (!d) dropped.set(field, (d = { count: 0, run, blocks: new Set() }));
    d.count++;
    if (blockId !== null) {
      if (d.blocks.size < 20) d.blocks.add(blockId);
      if (run) runBlocks.add(blockId);
    }
  };
  /** `label`: the name a run (`Run`) or its mention (`Run.mention`) is reported under, wherever the spec defines it. */
  const walk = (
    v: unknown,
    node: SpecNode | null,
    blockId: string | null,
    label: string | null,
    depth: number,
  ): unknown => {
    if (depth > 200) return structuredClone(v);
    if (Array.isArray(v)) {
      const items = specItems(node);
      return (v as readonly unknown[]).map((x) => walk(x, items, blockId, label, depth + 1));
    }
    if (!isObj(v)) return v;
    const own = typeof v.kind === 'string' && typeof v.id === 'string' ? v.id : blockId;
    const shape = specObject(node, v);
    const name = label ?? shape?.name ?? '';
    const out: Obj = {};
    for (const [k, x] of Object.entries(v)) {
      if (x === undefined) continue;
      if (k === 'version' && typeof x === 'string') continue;
      if (shape && !shape.fields.has(k)) {
        drop(`${name}.${k}`, label !== null, own);
        continue;
      }
      const child = shape?.field(k) ?? null;
      if (k === 'content' && Array.isArray(x) && x.every((r) => isObj(r) && typeof r.kind !== 'string')) {
        const run = specItems(child);
        out[k] = (x as Obj[]).map((r) =>
          isTextless(r) ? structuredClone(r) : walk(r, run, own, 'Run', depth + 1),
        );
        continue;
      }
      out[k] = walk(x, child, own, label === 'Run' && k === 'mention' ? 'Run.mention' : null, depth + 1);
    }
    return out;
  };
  const shaped = walk(blocks, SPEC_BLOCKS, null, null, 0) as unknown[];
  return {
    blocks: shaped,
    dropped: [...dropped.entries()]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([field, d]) => ({ field, count: d.count, run: d.run, blocks: [...d.blocks] })),
    runBlocks,
  };
}

/** R4 A7-02: one run in the write shape (`blocksForWrite`'s rule for a run: an unknown mark goes, the text stays). */
export function runForWrite(run: unknown): unknown {
  const shaped = blocksForWrite([{ kind: 'paragraph', content: [run] }]).blocks[0] as Obj;
  return (shaped.content as unknown[])[0];
}

/** R4 A7-02: the fields a write shape left out, in words (`ParagraphBlock.pos (12), Run.color (3)`). */
export function droppedWords(dropped: readonly DroppedField[], max = 10): string {
  const shown = dropped.slice(0, max).map((d) => `${d.field} (${d.count})`);
  return dropped.length > max ? `${shown.join(', ')} and ${dropped.length - max} more` : shown.join(', ');
}
