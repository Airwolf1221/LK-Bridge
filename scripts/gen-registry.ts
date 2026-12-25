/**
 * Generates the operation registry from the vendored LegendKeeper OpenAPI spec.
 *
 *   npm run gen:registry            write src/lk/registry.generated.ts
 *   npm run gen:registry -- --check exit 1 if the committed file is stale
 *
 * LEFT-1 (ADR 0145, the owner's agreement of 24 December 2026): the registry is the operation list only (id, method,
 * path template, kind, costs, lock, `versioned`, `paged`, risk), which the governor, `lk_read` and `lk_draft` use. The
 * operations' input schemas (and `registry.defs.generated.ts`) described the withdrawn LegendKeeper tools' inputs and
 * went; they can be made again from spec/legendkeeper-openapi.json, which stays vendored and checked for drift.
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type {
  Concurrency,
  HttpMethod,
  JsonSchema,
  OperationDef,
  OperationKind,
  Risk,
  TierId,
} from '../src/lk/registry-types.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const SPEC_PATH = resolve(root, 'spec/legendkeeper-openapi.json');
export const REGISTRY_PATH = resolve(root, 'src/lk/registry.generated.ts');

const METHODS = ['get', 'put', 'post', 'patch', 'delete'] as const;
const API_PREFIX = '/api/v3';

/** Operations whose draw on the upload tier is reactive-only (LK publishes no numbers). */
const UPLOAD_OPS = new Set(['createImageUpload', 'createImageAsset']);
/** Member and invite management: disabled by default (LK_ALLOW_MEMBER_ADMIN). */
const ADMIN_OPS = new Set(['inviteMember', 'removeMember', 'revokeInvite']);
/** Destructive regardless of HTTP method (PLAN §4). */
const DESTRUCTIVE_OPS = new Set([
  'replaceDocumentBlocks',
  'replaceBoardContent',
  'updateCalendar',
  'deleteBoardShapes', // POST, but deletes
]);
/** `createManyResources` draws on the items tiers, one unit per array entry. */
const ITEMS_FROM: Record<string, string> = { createManyResources: 'body.resources' };

interface OpenApiParameter {
  name: string;
  in: 'path' | 'query' | 'header';
  required?: boolean;
  description?: string;
  schema: JsonSchema;
}
interface OpenApiOperation {
  operationId: string;
  tags: string[];
  summary?: string;
  parameters?: OpenApiParameter[];
}
interface OpenApiSpec {
  paths: Record<string, Partial<Record<(typeof METHODS)[number], OpenApiOperation>>>;
  info: { version: string };
}

function classify(
  opId: string,
  method: HttpMethod,
  path: string,
): {
  kind: OperationKind;
  concurrency: Concurrency;
  risk: Risk;
} {
  const kind: OperationKind = UPLOAD_OPS.has(opId) ? 'upload' : method === 'GET' ? 'read' : 'write';
  let concurrency: Concurrency = 'none';
  if (kind !== 'read') {
    if (path.includes('{documentId}')) concurrency = 'document';
    else if (path.includes('{resourceId}')) concurrency = 'resource';
  }
  let risk: Risk = 'safe';
  if (ADMIN_OPS.has(opId)) risk = 'admin';
  else if (method === 'DELETE' || DESTRUCTIVE_OPS.has(opId)) risk = 'destructive';
  return { kind, concurrency, risk };
}

function costsFor(kind: OperationKind, itemsFrom: string | undefined): TierId[] {
  const tiers: TierId[] = [];
  if (kind !== 'read') tiers.push('write-min', 'write-hour');
  tiers.push('key-min', 'key-hour', 'key-day', 'project-hour');
  if (itemsFrom) tiers.push('items-min', 'items-hour');
  if (kind === 'upload') tiers.push('upload');
  return tiers;
}

/** Whether an operation takes `cursor` (paged) and `If-Match` (versioned); `projectId` and `Idempotency-Key` are the bridge's. */
function flagsFor(op: OpenApiOperation): { paged: boolean; versioned: boolean } {
  let versioned = false;
  let paged = false;
  for (const p of op.parameters ?? []) {
    if (p.in === 'query' && p.name === 'cursor') paged = true;
    else if (p.in === 'header' && p.name.toLowerCase() === 'if-match') versioned = true;
  }
  return { paged, versioned };
}

export function buildOperations(spec: OpenApiSpec): OperationDef[] {
  const ops: OperationDef[] = [];
  for (const [fullPath, item] of Object.entries(spec.paths)) {
    if (!fullPath.startsWith(API_PREFIX)) throw new Error(`Unexpected path prefix: ${fullPath}`);
    const pathTemplate = fullPath.slice(API_PREFIX.length);
    for (const m of METHODS) {
      const op = item[m];
      if (!op) continue;
      const method = m.toUpperCase() as HttpMethod;
      const { kind, concurrency, risk } = classify(op.operationId, method, pathTemplate);
      const itemsFrom = ITEMS_FROM[op.operationId];
      const { paged, versioned } = flagsFor(op);
      ops.push({
        operationId: op.operationId,
        method,
        pathTemplate,
        tag: op.tags[0] ?? 'Untagged',
        summary: op.summary ?? op.operationId,
        kind,
        costs: costsFor(kind, itemsFrom),
        ...(itemsFrom ? { itemsFrom } : {}),
        concurrency,
        versioned,
        paged,
        risk,
      });
    }
  }
  const ids = new Set(ops.map((o) => o.operationId));
  if (ids.size !== ops.length) throw new Error('Duplicate operationId in spec');
  return ops;
}

export function generate(specText: string): { registry: string } {
  const spec = JSON.parse(specText) as OpenApiSpec;
  const sha = createHash('sha256').update(specText).digest('hex');
  const ops = buildOperations(spec);
  const header =
    '// GENERATED by scripts/gen-registry.ts from spec/legendkeeper-openapi.json. Do not edit.\n';
  const registry =
    header +
    `import type { OperationDef } from './registry-types.js';\n\n` +
    `export const SPEC_API_VERSION = ${JSON.stringify(spec.info.version)};\n` +
    `export const SPEC_SHA256 = ${JSON.stringify(sha)};\n\n` +
    `export const operations: readonly OperationDef[] = ${JSON.stringify(ops, null, 2)};\n`;
  return { registry };
}

function main(): void {
  const check = process.argv.includes('--check');
  const { registry } = generate(readFileSync(SPEC_PATH, 'utf8'));
  if (check) {
    if (readFileSync(REGISTRY_PATH, 'utf8') !== registry) {
      console.error('Generated registry is stale. Run: npm run gen:registry');
      process.exit(1);
    }
    console.log('Generated registry is up to date.');
    return;
  }
  writeFileSync(REGISTRY_PATH, registry);
  console.log(`Wrote ${REGISTRY_PATH}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
