/**
 * TOOL-1 (the December audit of the tools agents use, finding T-1): a tool refuses a setting it doesn't know, instead
 * of ignoring it.
 *
 * Most tools' schemas are plain `z.object`s, which drop a name they don't know: an agent sending `wiki_merge {preview:
 * true}` was told the merge was applied. Rather than make every schema strict (and every new tool remember to), the
 * server registers each tool's schema with the MCP SDK through {@link checkedInputSchema}, which parses as the tool's own
 * schema does and then compares what was sent with what came out: any name the parse dropped, at any depth, was not
 * known, and the call is refused before the tool runs, naming it, with the nearest valid name and the valid names.
 * Deliberately open maps (`z.record`, a `.loose()` object such as `renamedTool`'s) keep every name, so they are left
 * alone; a raw operation's own arguments are checked by the operation's schema (strict, src/wiki/revisions.ts).
 *
 * The listed JSON Schema is the tool's own, unchanged. `project` is always allowed: it is harmless and commonly sent.
 *
 * A tool with an `action` (or a `form`) also says which settings each action takes ({@link SettingsByAction}); a
 * setting the action does not use is refused, naming the actions that do.
 */
import type * as z from 'zod';
import type { McpToolResult } from './server.js';

/** Names every tool accepts, whatever its schema or action: harmless and commonly sent. */
export const ALWAYS_ALLOWED: readonly string[] = ['project'];

/**
 * TOOL-1: which settings each action of a tool takes (the tool's `action` or `form`, or another key naming it). The
 * key itself and {@link ALWAYS_ALLOWED} are always allowed.
 */
export interface SettingsByAction {
  /** The setting that names the action: `action`, or `form`. */
  readonly key: string;
  /** The action when the key is left out (the tool's default), if it has one. */
  readonly default?: string;
  /** For each action, the settings it takes. */
  readonly takes: Readonly<Record<string, readonly string[]>>;
}

/** One name a call sent that the tool doesn't know, with where it was and what was valid there. */
export interface UnknownSetting {
  /** Where, as written in a call: `preview`, `facts[0].workstream`. */
  readonly setting: string;
  /** The nearest valid name at that place, if one is close. */
  readonly nearest?: string;
  /** The valid names at that place, when the schema says. */
  readonly valid?: readonly string[];
}

type Path = readonly (string | number)[];

/** `facts[0].workstream` */
export function pathText(path: Path): string {
  let out = '';
  for (const p of path) out += typeof p === 'number' ? `[${p}]` : out === '' ? p : `.${p}`;
  return out;
}

const isPlain = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v);

/**
 * The names `raw` had that `parsed` lost (a plain object's unknown keys, stripped by the parse), at any depth. Where
 * the parse changed a value's kind (a transform, a preprocess), nothing below it is compared.
 */
export function droppedNames(raw: unknown, parsed: unknown, path: Path = []): Path[] {
  if (isPlain(raw) && isPlain(parsed)) {
    const out: Path[] = [];
    for (const [k, v] of Object.entries(raw)) {
      if (v === undefined) continue;
      if (!Object.hasOwn(parsed, k)) out.push([...path, k]);
      else out.push(...droppedNames(v, parsed[k], [...path, k]));
    }
    return out;
  }
  if (Array.isArray(raw) && Array.isArray(parsed) && raw.length === parsed.length)
    return raw.flatMap((v, i) => droppedNames(v, parsed[i], [...path, i]));
  return [];
}

interface Def {
  readonly type: string;
  readonly [k: string]: unknown;
}
const defOf = (s: unknown): Def | undefined => (s as { _zod?: { def?: Def } } | undefined)?._zod?.def;

/** The schemas a value may be checked against, wrappers unwrapped (a union's options each). */
function unwrap(schema: unknown, depth = 0): unknown[] {
  const d = defOf(schema);
  if (!d || depth > 20) return [];
  switch (d.type) {
    case 'optional':
    case 'nullable':
    case 'default':
    case 'prefault':
    case 'catch':
    case 'readonly':
    case 'nonoptional':
      return unwrap(d.innerType, depth + 1);
    case 'lazy':
      return unwrap((d.getter as () => unknown)(), depth + 1);
    case 'pipe':
      return unwrap(d.in, depth + 1);
    case 'union':
      return (d.options as unknown[]).flatMap((o) => unwrap(o, depth + 1));
    case 'intersection':
      return [...unwrap(d.left, depth + 1), ...unwrap(d.right, depth + 1)];
    default:
      return [schema];
  }
}

/** The names valid at `path` of a value checked by `schema` (a union's: every option's), or null if it can't say. */
export function validNamesAt(schema: unknown, path: Path): string[] | null {
  let here = unwrap(schema);
  for (const p of path) {
    const next: unknown[] = [];
    for (const s of here) {
      const d = defOf(s)!;
      if (d.type === 'object' && typeof p === 'string') {
        const child = (d.shape as Record<string, unknown>)[p];
        if (child) next.push(...unwrap(child));
      } else if (d.type === 'array' && typeof p === 'number') next.push(...unwrap(d.element));
      else if (d.type === 'tuple' && typeof p === 'number') {
        const item = (d.items as unknown[])[p] ?? d.rest;
        if (item) next.push(...unwrap(item));
      } else if (d.type === 'record') next.push(...unwrap(d.valueType));
    }
    here = next;
  }
  const names = new Set<string>();
  let objects = 0;
  for (const s of here) {
    const d = defOf(s)!;
    if (d.type !== 'object') continue;
    objects++;
    for (const k of Object.keys(d.shape as Record<string, unknown>)) names.add(k);
  }
  return objects > 0 ? [...names].sort() : null;
}

function editDistance(a: string, b: string): number {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++)
      cur[j] = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[b.length]!;
}

/** The valid name nearest `name` (same letters in another case, a slip of a letter or two, or one in the other). */
export function nearestName(name: string, valid: readonly string[]): string | undefined {
  const low = name.toLowerCase().replace(/[_\s-]/g, '');
  let best: { name: string; d: number } | undefined;
  for (const v of valid) {
    const vl = v.toLowerCase().replace(/[_\s-]/g, '');
    if (vl === low) return v;
    const d = editDistance(low, vl);
    const limit = Math.max(1, Math.min(3, Math.floor(Math.max(low.length, vl.length) / 3)));
    if (d <= limit && (!best || d < best.d)) best = { name: v, d };
  }
  if (best) return best.name;
  // A plural, a prefix (`questionId` for `question`) or the like.
  const contained = valid.filter((v) => {
    const vl = v.toLowerCase();
    return vl.length >= 4 && low.length >= 4 && (low.includes(vl) || vl.includes(low));
  });
  return contained.length === 1 ? contained[0] : undefined;
}

function describe(schema: unknown, paths: readonly Path[]): UnknownSetting[] {
  const seen = new Set<string>();
  const out: UnknownSetting[] = [];
  for (const p of paths) {
    const setting = pathText(p);
    if (seen.has(setting)) continue;
    seen.add(setting);
    const valid = validNamesAt(schema, p.slice(0, -1));
    const last = p[p.length - 1];
    const nearest = valid && typeof last === 'string' ? nearestName(last, valid) : undefined;
    out.push({ setting, ...(nearest ? { nearest } : {}), ...(valid ? { valid } : {}) });
  }
  return out;
}

/** The names a call sent that `schema` doesn't know (`project` aside, at the top), or none; and the parse's result. */
export async function checkSettings(
  schema: z.ZodObject,
  raw: unknown,
): Promise<{ readonly unknown: UnknownSetting[]; readonly parsed: z.ZodSafeParseResult<unknown> }> {
  const top = (p: Path) => !(p.length === 1 && ALWAYS_ALLOWED.includes(String(p[0])));
  const r = await schema.safeParseAsync(raw ?? {});
  if (r.success) return { unknown: describe(schema, droppedNames(raw ?? {}, r.data).filter(top)), parsed: r };
  // The call fails anyway: its unknown names are said first (at the top, and those a strict object refused), so an
  // agent with an older tool list is told what changed rather than what else is missing.
  const paths: Path[] = [];
  if (isPlain(raw)) for (const k of Object.keys(raw)) if (!Object.hasOwn(schema.shape, k)) paths.push([k]);
  for (const i of r.error.issues)
    if (i.code === 'unrecognized_keys')
      for (const k of i.keys) paths.push([...(i.path as (string | number)[]), k]);
  return { unknown: describe(schema, paths.filter(top)), parsed: r };
}

/** The names a call sent that `schema` doesn't know (`project` aside, at the top), or none. */
export async function unknownSettings(schema: z.ZodObject, raw: unknown): Promise<UnknownSetting[]> {
  return (await checkSettings(schema, raw)).unknown;
}

const listed = (xs: readonly string[]) =>
  xs.length <= 1 ? (xs[0] ?? '') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`;

function refusal(error: Record<string, unknown>): McpToolResult {
  return { isError: true, content: [{ type: 'text', text: JSON.stringify({ error }) }] };
}

/** The refusal of a call that sent names the tool doesn't know. Nothing was done. */
export function unknownSettingRefusal(tool: string, unknown: readonly UnknownSetting[]): McpToolResult {
  const first = unknown[0]!;
  const names = unknown.map((u) => `“${u.setting}”`);
  const near = unknown.filter((u) => u.nearest).map((u) => `${u.nearest} for ${u.setting}`);
  return refusal({
    code: 'UNKNOWN_SETTING',
    message: `${tool} has no setting ${listed(names)}. Nothing was done.`,
    unknown: unknown.map((u) => u.setting),
    ...(near.length
      ? { nearest: Object.fromEntries(unknown.flatMap((u) => (u.nearest ? [[u.setting, u.nearest]] : []))) }
      : {}),
    ...(first.valid ? { valid: first.valid } : {}),
    hint:
      `Nothing was done.${near.length ? ` Did you mean ${listed(near)}?` : ''} ` +
      'Call again with only the settings the tool lists; if you expected this one, your tool list may be out of date (refresh the connector).',
  });
}

/**
 * The refusal of a setting the call's action doesn't take (TOOL-1 fix 3), or null when every setting given belongs to
 * the action. Only settings with a value count (`undefined` is not sent).
 */
export function actionSettingRefusal(
  tool: string,
  table: SettingsByAction,
  args: Readonly<Record<string, unknown>>,
): McpToolResult | null {
  const given = args[table.key];
  const action = typeof given === 'string' ? given : table.default;
  if (action === undefined) return null;
  const takes = table.takes[action];
  if (!takes) return null;
  const allowed = new Set([table.key, ...ALWAYS_ALLOWED, ...takes]);
  const stray = Object.keys(args).filter((k) => args[k] !== undefined && !allowed.has(k));
  if (stray.length === 0) return null;
  const takenBy = (k: string) =>
    Object.entries(table.takes)
      .filter(([, names]) => names.includes(k))
      .map(([a]) => a);
  const first = stray[0]!;
  const by = Object.fromEntries(stray.map((k) => [k, takenBy(k)]));
  const where = stray.map((k) => {
    const actions = by[k]!;
    return actions.length
      ? `${k} is a setting of ${listed(actions)}`
      : `${k} is not a setting of any ${table.key}`;
  });
  return refusal({
    code: 'SETTING_OF_ANOTHER_ACTION',
    message: `${tool} ${table.key} ${action} does not take ${listed(stray)}: ${where.join('; ')}. Nothing was done.`,
    [table.key]: action,
    setting: first,
    takenBy: by,
    valid: [...allowed].sort(),
    hint: `Nothing was done. Leave ${listed(stray)} out for ${action}, or use the ${table.key} that takes ${stray.length === 1 ? 'it' : 'them'}.`,
  });
}

/** The marker of a call refused while its arguments were checked (see {@link checkedInputSchema}). */
const refused = new WeakMap<object, McpToolResult>();

/** The refusal {@link checkedInputSchema} gave these arguments, if it refused them. */
export function refusalOf(args: unknown): McpToolResult | undefined {
  return args !== null && typeof args === 'object' ? refused.get(args) : undefined;
}

/**
 * The schema the server registers with the MCP SDK for a tool: the tool's own JSON Schema in `tools/list`, its own
 * parse, and then the check for names it doesn't know. A call with one is let through to the server's handler as a
 * marker ({@link refusalOf}), which answers the refusal without running the tool: the SDK's own validation message
 * would be an input-validation error, not the helpful refusal.
 */
export function checkedInputSchema(tool: string, schema: z.ZodObject): z.ZodObject {
  const std = schema['~standard'];
  const checked = {
    '~standard': {
      ...std,
      validate: async (raw: unknown) => {
        const { unknown, parsed } = await checkSettings(schema, raw);
        if (unknown.length > 0) {
          const marker = {};
          refused.set(marker, unknownSettingRefusal(tool, unknown));
          return { value: marker };
        }
        // The tool's own answer (its issues, worded by the SDK as ever), from the one parse.
        return parsed.success ? { value: parsed.data } : std.validate(raw);
      },
    },
  };
  // Typed as the tool's schema: the SDK reads only `~standard` (validate, and jsonSchema for the list).
  return checked as unknown as z.ZodObject;
}
