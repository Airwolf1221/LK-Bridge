/**
 * A responder for chunk 1's mock LK that answers EVERY operation from the vendored OpenAPI spec: the route table
 * (method + path -> operationId) and the 2xx response schema come from spec/legendkeeper-openapi.json, and a
 * schema-valid example body is generated from it. Also generates example inputs from the registry's schemas.
 */
import { readFileSync } from 'node:fs';
import type { MockRequest, MockResponse } from '../contract/mock-lk.js';
import { operationInputSchema, operations, type OperationDef } from '../../src/lk/registry.js';
import { defs } from '../../src/lk/registry.defs.generated.js';

type Schema = Record<string, unknown>;
interface Spec {
  paths: Record<
    string,
    Record<
      string,
      { operationId: string; responses: Record<string, { content?: Record<string, { schema?: Schema }> }> }
    >
  >;
  components: { schemas: Record<string, Schema> };
}
const spec = JSON.parse(
  readFileSync(new URL('../../spec/legendkeeper-openapi.json', import.meta.url), 'utf8'),
) as Spec;

// ------------------------------------------------------------------------------------------------ examples

export interface ExampleOptions {
  /** Include optional properties one level deep (responses) or only required ones (inputs). */
  readonly all?: boolean;
}

function resolve(schema: Schema, pool: Record<string, Schema>): Schema {
  let cur = schema;
  for (let i = 0; i < 20 && typeof cur.$ref === 'string'; i++) {
    const name = cur.$ref.split('/').pop()!;
    cur = pool[name] ?? {};
  }
  return cur;
}

export function example(
  schema: Schema,
  pool: Record<string, Schema>,
  o: ExampleOptions = {},
  depth = 0,
  key = '',
): unknown {
  const s = resolve(schema, pool);
  if (s.const !== undefined) return s.const;
  if (Array.isArray(s.enum) && s.enum.length > 0) return s.enum[0];
  if (Array.isArray(s.allOf)) {
    return Object.assign({}, ...(s.allOf as Schema[]).map((x) => example(x, pool, o, depth, key) as object));
  }
  const alt = (s.anyOf ?? s.oneOf) as Schema[] | undefined;
  if (alt) {
    const first = alt.find((x) => resolve(x, pool).type !== 'null') ?? alt[0]!;
    return example(first, pool, o, depth, key);
  }
  let type = s.type;
  if (Array.isArray(type)) type = type.find((t) => t !== 'null') ?? 'null';
  if (type === undefined && s.properties) type = 'object';
  switch (type) {
    case 'object': {
      const props = (s.properties ?? {}) as Record<string, Schema>;
      const required = new Set((s.required ?? []) as string[]);
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(props)) {
        const want = required.has(k) || (o.all === true && depth < 2 && !k.startsWith('_'));
        if (want && depth < 12) out[k] = example(v, pool, o, depth + 1, k);
      }
      return out;
    }
    case 'array': {
      const min = typeof s.minItems === 'number' ? s.minItems : 0;
      if (min === 0 && !(o.all === true && depth < 2)) return [];
      if (depth > 10) return [];
      return [example((s.items ?? {}) as Schema, pool, o, depth + 1, key)];
    }
    case 'string': {
      if (s.format === 'date-time') return '2026-01-01T00:00:00.000Z';
      if (s.format === 'uri' || s.format === 'url') return 'https://example.test/x';
      if (s.format === 'email') return 'someone@example.test';
      const pattern = typeof s.pattern === 'string' ? s.pattern : '';
      if (pattern.includes('a-f0-9') && s.minLength === 64) return 'a'.repeat(64);
      const min = typeof s.minLength === 'number' ? s.minLength : 1;
      const base = key === 'id' || key.endsWith('Id') ? 'id' : 'x';
      return (base + 'x'.repeat(Math.max(0, min))).slice(0, Math.max(min, base.length));
    }
    case 'integer':
    case 'number': {
      if (typeof s.minimum === 'number')
        return Math.max(s.minimum, 1) <= (typeof s.maximum === 'number' ? s.maximum : Infinity)
          ? Math.max(s.minimum, 1)
          : s.minimum;
      if (typeof s.exclusiveMinimum === 'number') return s.exclusiveMinimum + 1;
      return 1;
    }
    case 'boolean':
      return false;
    case 'null':
      return null;
    default:
      return {};
  }
}

/** Per-operation fixes where a required-only example is not what LK needs (or not valid on its own). */
const INPUT_OVERRIDES: Record<string, (base: Record<string, unknown>) => Record<string, unknown>> = {
  // The schema allows an empty list, but the items tiers cannot cost it.
  createManyResources: (base) => ({ ...base, body: { resources: [{ name: 'One' }, { name: 'Two' }] } }),
};

/** A valid caller-facing input `{ path?, query?, ifMatch?, body? }` for an operation. */
export function exampleInput(op: OperationDef): Record<string, unknown> {
  const raw = example(op.inputJsonSchema, defs) as Record<string, unknown>;
  const input = INPUT_OVERRIDES[op.operationId]?.(raw) ?? raw;
  const parsed = operationInputSchema(op.operationId).safeParse(input);
  if (!parsed.success) {
    throw new Error(
      `example input for ${op.operationId} is invalid: ${JSON.stringify(parsed.error.issues.slice(0, 3))}`,
    );
  }
  return input;
}

// ------------------------------------------------------------------------------------------------ routes

interface Route {
  readonly operationId: string;
  readonly method: string;
  readonly pattern: RegExp;
  readonly literals: number;
  readonly status: number;
  readonly schema: Schema | undefined;
}

function buildRoutes(): Route[] {
  const routes: Route[] = [];
  for (const [path, item] of Object.entries(spec.paths)) {
    for (const [method, opDef] of Object.entries(item)) {
      const statuses = Object.keys(opDef.responses)
        .filter((c) => c.startsWith('2'))
        .sort();
      const status = Number(statuses[0] ?? '200');
      const schema = opDef.responses[String(status)]?.content?.['application/json']?.schema;
      const segments = path.split('/').filter(Boolean);
      routes.push({
        operationId: opDef.operationId,
        method: method.toUpperCase(),
        pattern: new RegExp(`^/${segments.map((s) => (s.startsWith('{') ? '[^/]+' : s)).join('/')}$`),
        literals: segments.filter((s) => !s.startsWith('{')).length,
        status,
        schema,
      });
    }
  }
  return routes.sort((a, b) => b.literals - a.literals);
}

const ROUTES = buildRoutes();

export function routeFor(method: string, path: string): Route | undefined {
  const clean = path.replace(/\/$/, '');
  return ROUTES.find((r) => r.method === method && r.pattern.test(clean));
}

// ------------------------------------------------------------------------------------------------ drift (R4 A7-04)

/**
 * R4 A7-04 (`MockLkOptions.drift`): fields LegendKeeper returns that the vendored spec does not define, by the name of
 * the spec schema whose objects carry them: `Resource`, `Asset`, `Document`, `Run`, a block kind's (`ParagraphBlock`;
 * its versioned form, `VersionedParagraphBlock`, the single-block routes' answer, takes the same fields) and so on. A
 * field's value is copied into each object; a function is called with the object (as the body holds it) and gives the
 * value, or `undefined` to leave that object without the field.
 */
export type Drift = Readonly<Record<string, Readonly<Record<string, DriftValue>>>>;

/** A drift field: a value (copied into each object), or a function of the object that gives it. */
export type DriftValue =
  | string
  | number
  | boolean
  | null
  | readonly unknown[]
  | { readonly [key: string]: unknown }
  | ((o: Record<string, unknown>) => unknown);

const POOL = spec.components.schemas;
const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const refName = (s: Schema): string | null => (typeof s.$ref === 'string' ? s.$ref.split('/').pop()! : null);

/** Whether a value can be of a (resolved) schema: its type, and an object's required fields. */
function fits(s: Schema, v: unknown): boolean {
  if (s.oneOf !== undefined || s.anyOf !== undefined) return true;
  const types: unknown[] =
    s.type === undefined ? (s.properties ? ['object'] : []) : Array.isArray(s.type) ? s.type : [s.type];
  const t = v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v;
  if (types.length > 0 && !types.some((x) => x === t || (x === 'integer' && t === 'number'))) return false;
  return !isRecord(v) || ((s.required ?? []) as string[]).every((k) => k in v);
}

/** The branch of a union a value takes: by its discriminator (a block by `kind`), else the first it fits. */
function branchOf(s: Schema, v: unknown): Schema | undefined {
  const d = s.discriminator as { propertyName: string; mapping?: Record<string, string> } | undefined;
  if (d && isRecord(v)) {
    const ref = d.mapping?.[String(v[d.propertyName])];
    return ref ? { $ref: ref } : undefined;
  }
  return ((s.oneOf ?? s.anyOf) as Schema[]).find((b) => fits(resolve(b, POOL), v));
}

function addDrift(o: Record<string, unknown>, name: string, drift: Drift): void {
  const fields = {
    ...(name.startsWith('Versioned') ? drift[name.slice('Versioned'.length)] : undefined),
    ...drift[name],
  };
  for (const [k, f] of Object.entries(fields)) {
    const value = typeof f === 'function' ? f(o) : structuredClone(f);
    if (value !== undefined) o[k] = value;
  }
}

/** Walks `v` along schema `s`, adding each named schema's drift fields to its objects (inner objects first). */
function walkDrift(v: unknown, s: Schema, drift: Drift, depth: number): void {
  if (depth > 100 || typeof v !== 'object' || v === null) return;
  const names: string[] = [];
  let cur = s;
  for (let i = 0; i < 20; i++) {
    const n = refName(cur);
    if (n === null) break;
    names.push(n);
    cur = POOL[n] ?? {};
  }
  if (Array.isArray(cur.allOf)) for (const x of cur.allOf as Schema[]) walkDrift(v, x, drift, depth + 1);
  if (cur.oneOf !== undefined || cur.anyOf !== undefined) {
    const b = branchOf(cur, v);
    if (b) walkDrift(v, b, drift, depth + 1);
  } else if (Array.isArray(v)) {
    const prefix = (cur.prefixItems ?? []) as Schema[];
    v.forEach((x, i) => {
      const item = (prefix[i] ?? cur.items) as Schema | undefined;
      if (item) walkDrift(x, item, drift, depth + 1);
    });
  } else {
    const o = v as Record<string, unknown>;
    const props = (cur.properties ?? {}) as Record<string, Schema>;
    for (const [k, ps] of Object.entries(props)) if (k in o) walkDrift(o[k], ps, drift, depth + 1);
    const more = cur.additionalProperties;
    if (isRecord(more))
      for (const k of Object.keys(o)) if (!(k in props)) walkDrift(o[k], more, drift, depth + 1);
  }
  if (isRecord(v)) for (const n of names) addDrift(v, n, drift);
}

/**
 * R4 A7-04: a 2xx answer's body with the drift fields added, walking it along its operation's response schema (a copy:
 * the body handed in, and so a state model's own objects, are never changed). A route the spec lacks: as it is.
 */
export function driftBody(method: string, path: string, body: unknown, drift: Drift): unknown {
  const route = routeFor(method, path);
  if (!route?.schema || typeof body !== 'object' || body === null) return body;
  const out = structuredClone(body);
  walkDrift(out, route.schema, drift, 0);
  return out;
}

/** Answers any LK request from the spec. `overrides` lets a test replace the body for an operation. */
export function specRespond(overrides: Record<string, (req: MockRequest) => MockResponse | undefined> = {}) {
  return (req: MockRequest): MockResponse | undefined => {
    const route = routeFor(req.method, req.path);
    if (!route)
      return {
        status: 404,
        body: { message: 'no such route in the spec', code: 'NOT_FOUND', requestId: 'spec-mock' },
      };
    const custom = overrides[route.operationId]?.(req);
    if (custom) return custom;
    // v2 A1: a project key sees exactly its own project, which the bridge checks at start-up (the spec's example would
    // be a project with the id "id"). Tests that need another answer override listProjects.
    if (route.operationId === 'listProjects') {
      return {
        status: 200,
        body: { data: [{ id: 'proj_mock', name: 'Mock project' }], hasMore: false, nextCursor: null },
      };
    }
    if (route.status === 204 || !route.schema) return { status: route.status };
    return {
      status: route.status,
      body: example(route.schema, spec.components.schemas, { all: true }),
    };
  };
}

export const allOperations = operations;
