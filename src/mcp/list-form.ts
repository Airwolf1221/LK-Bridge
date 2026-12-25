/**
 * TOOL-11 (#344): the form of the advertised tool list. Every chat pays for the whole list, so `tools/list` leaves out
 * what tells an agent nothing; what a call is checked against does not change (the zod schemas validate every call as
 * before, and a refusal names the limit it broke).
 *
 * Left out of each tool's input schema:
 * - `$schema` (MCP takes JSON Schema 2020-12 when it is absent, which is what the SDK writes);
 * - `minLength: 1` (an empty string is refused, in words);
 * - the safe-integer bounds zod writes for `.int()` (±9007199254740991);
 * - `maxLength` on a string an agent cannot sensibly fill (an id, a name, a date, a type: under 500 characters), and on
 *   one no agent meets (10,000 or more: a whole document's Markdown). The limit of prose an agent writes and could
 *   overrun (a summary, a note, a reason, the owner's words: 500 to 9,999 characters, and `summary`, `title`, `text`,
 *   `label`, `note` and `question` at any length) stays advertised;
 * - the descriptions inside an argument that another tool explains in full (`briefArgs`): the argument says where.
 *
 * Kept: every property, type, `enum`, `const`, `required`, `pattern`, `minItems`, `maxItems`, other bounds, and
 * `additionalProperties: false` (TOOL-1: unknown settings are refused and advertised as such).
 */

/** Bumped when the form changes, so the tools version (src/mcp/tools-version.ts) changes with it. */
export const LIST_FORM = 'TOOL-11';

const SAFE = Number.MAX_SAFE_INTEGER;
/** Strings whose limit stays advertised at any length: prose an agent writes. */
const PROSE = new Set(['summary', 'title', 'text', 'label', 'note', 'question']);
/** Below this, a string's `maxLength` is an identifier's or a name's (unless it is prose by name). */
const PROSE_FROM = 500;
/** From this, no agent meets the limit. */
const NEVER_MET = 10_000;

type Json = Record<string, unknown>;

const isObject = (v: unknown): v is Json => v !== null && typeof v === 'object' && !Array.isArray(v);

/** The schema as advertised (a copy; the input is not changed). `key` is the property name it is the schema of. */
export function listedSchema(schema: unknown, key?: string): unknown {
  if (Array.isArray(schema)) return schema.map((s) => listedSchema(s, key));
  if (!isObject(schema)) return schema;
  const out: Json = {};
  for (const [k, v] of Object.entries(schema)) {
    if (k === '$schema') continue;
    if (k === 'minLength' && v === 1) continue;
    if (k === 'maximum' && v === SAFE) continue;
    if (k === 'minimum' && v === -SAFE) continue;
    if (k === 'maxLength' && typeof v === 'number' && !advertisedLength(v, key)) continue;
    if (k === 'properties' && isObject(v)) {
      out[k] = Object.fromEntries(Object.entries(v).map(([p, s]) => [p, listedSchema(s, p)]));
      continue;
    }
    // Every other subschema (items, anyOf, oneOf, prefixItems, …) is of the same property.
    out[k] = listedSchema(v, key);
  }
  return out;
}

function advertisedLength(max: number, key: string | undefined): boolean {
  if (max >= NEVER_MET) return false;
  return max >= PROSE_FROM || (key !== undefined && PROSE.has(key));
}

/**
 * The argument at `path` (dot-separated property names; an array's items are passed through) loses every description
 * inside it, and is described by `words` (null: its own description stays).
 */
export function briefArgument(schema: unknown, path: string, words: string | null): unknown {
  if (!isObject(schema)) return schema;
  const [head, ...rest] = path.split('.');
  const props = schema.properties;
  if (isObject(props) && head !== undefined && head in props) {
    const target = props[head];
    const next =
      rest.length > 0
        ? briefArgument(target, rest.join('.'), words)
        : withDescription(withoutDescriptions(target), words ?? descriptionOf(target));
    return { ...schema, properties: { ...props, [head]: next } };
  }
  if (isObject(schema.items)) return { ...schema, items: briefArgument(schema.items, path, words) };
  return schema;
}

function descriptionOf(s: unknown): string | undefined {
  return isObject(s) && typeof s.description === 'string' ? s.description : undefined;
}

function withDescription(s: unknown, words: string | undefined): unknown {
  return isObject(s) && words !== undefined ? { description: words, ...s } : s;
}

function withoutDescriptions(s: unknown): unknown {
  if (Array.isArray(s)) return s.map(withoutDescriptions);
  if (!isObject(s)) return s;
  const out: Json = {};
  for (const [k, v] of Object.entries(s)) {
    if (k === 'description' && typeof v === 'string') continue;
    out[k] =
      k === 'properties' && isObject(v)
        ? Object.fromEntries(Object.entries(v).map(([p, x]) => [p, withoutDescriptions(x)]))
        : withoutDescriptions(v);
  }
  return out;
}

/** One listed tool as advertised. `brief`: the tool's `briefArgs`. */
export function listedTool<T extends { inputSchema?: unknown }>(
  tool: T,
  brief?: Readonly<Record<string, string | null>>,
): T {
  let schema = tool.inputSchema;
  for (const [path, words] of Object.entries(brief ?? {})) schema = briefArgument(schema, path, words);
  return { ...tool, inputSchema: listedSchema(schema) };
}
