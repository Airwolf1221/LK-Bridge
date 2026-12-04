/**
 * A new map tab on a map page, as ONE job (M1, ADR 0093): the document made, given the page's base image and its place
 * among the tabs, and (optionally) every feature of another map tab copied into it, each read back.
 *
 * What LegendKeeper's contract allows (spec/legendkeeper-openapi.json, read 3 December 2026):
 * - `createDocument` takes `{ name, type: 'map' }` and appends the document after the page's others; a map starts with
 *   `mapImage` null. It takes no id of the caller's, so the job binds the new id into every later step.
 * - `updateDocument` sets the image by asset id (`mapImage: { assetId }`) and the tab's place (`rank`). The frame
 *   (`width`, `height`, `bounds`) follows from the image's pixel size: it cannot be chosen. Any image asset of the
 *   project may be given, so an existing map's asset is reused as is; a map whose `assetId` reads null (a deleted or
 *   hidden asset, a legacy tiled map) has nothing to reuse.
 * - No operation moves a document to another page (`updateDocument` has no parent; `moveResource` moves pages). A map is
 *   moved by recreating it: a new document, the same image, every feature copied (`createFeature` with ids the bridge
 *   mints, folders first, ranks kept), the original left in place.
 * - Features are not versioned: the job's first step confirms the source map is as the plan read it (each feature's
 *   hash) before anything is written. The job holds no job-level lock: its later steps write a document whose id only
 *   exists once `createDocument` has answered, and the engine lets a job either hold every lock it writes under from
 *   the start or take each step's own (src/jobs/engine.ts). Each step takes its own lock, so an edit made to the source
 *   in the app while the copy runs is not carried over; every copy is read back against the plan.
 */
import { requireOperation } from '../lk/registry.js';
import { defs } from '../lk/registry.defs.generated.js';
import { withWriteIcon, ICON_FIELDS } from '../lk/icons.js';
import { EXPECT_STEP, VERIFY_STEP } from '../jobs/internal-steps.js';
import type { StepSpec } from '../jobs/types.js';
import { featureHash, idOf, nameOf, normaliseFeatureBody, parentOf, typeOf, type Obj } from './features.js';
import type { VerifyInput } from './plan.js';

const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The body fields `createFeature` takes, from the vendored spec (so a copy never sends a read-only field). */
export function createFeatureFields(): Set<string> {
  const body = (
    requireOperation('createFeature').inputJsonSchema.properties as Record<string, Obj> | undefined
  )?.body;
  const ref = isObj(body) && typeof body.$ref === 'string' ? body.$ref.split('/').pop()! : null;
  const def = ref ? (defs[ref] as Obj | undefined) : body;
  const props = isObj(def) && isObj(def.properties) ? def.properties : {};
  return new Set(Object.keys(props));
}

/** The registered checker that confirms, inside the source map's lock, that its features are as the plan read them. */
export const COPY_SOURCE_CHECKER = 'maps.copySource';
/** The placeholder a new document's id stands in as until the job binds the id `createDocument` returned. */
export const NEW_DOCUMENT = 'newdocument';

export interface FeatureCopy {
  /** The bodies to send, folders before what they hold, each with a new id and its parent remapped. */
  readonly bodies: readonly Obj[];
  /** Source feature id → the copy's id. */
  readonly ids: ReadonlyMap<string, string>;
  /** What to read back: each copy present with the fields written (its icon and label size aside). */
  readonly verify: VerifyInput;
  /** Features whose label size could not be copied (LegendKeeper's API cannot round-trip it; its default applies). */
  readonly labelSizesLeftOut: number;
  /** The source's hashes, confirmed inside its lock before anything is written. */
  readonly hashes: Readonly<Record<string, string>>;
}

/** Plans copying `features` into a new map: new ids (`mint`), parents remapped, folders first, ranks kept. */
export function planFeatureCopy(features: readonly Obj[], mint: () => string): FeatureCopy {
  const fields = createFeatureFields();
  const byId = new Map(features.map((f) => [idOf(f), f]));
  const ids = new Map(features.map((f) => [idOf(f), mint()]));
  const depth = (f: Obj): number => {
    let n = 0;
    for (let p = parentOf(f); p !== null && byId.has(p) && n < 64; p = parentOf(byId.get(p)!)) n++;
    return n;
  };
  const sorted = [...features].sort((a, b) => depth(a) - depth(b));
  let labelSizesLeftOut = 0;
  const bodies: Obj[] = [];
  const present: { id: string; label: string; fields: Obj }[] = [];
  for (const f of sorted) {
    const picked: Obj = {};
    for (const [k, v] of Object.entries(f))
      if (fields.has(k) && k !== 'id' && k !== 'parentId' && v !== undefined && v !== null) picked[k] = v;
    const n = normaliseFeatureBody(picked);
    if (n.dropped) labelSizesLeftOut++;
    const id = ids.get(idOf(f))!;
    const parent = parentOf(f);
    const body: Obj = withWriteIcon({
      ...n.body,
      id,
      ...(parent !== null && ids.has(parent) ? { parentId: ids.get(parent)! } : {}),
    });
    bodies.push(body);
    // The icon goes back in the write form and is not read back alike (ADR 0042 decision 9): not compared.
    const { iconGlyph: _icon, id: _id, ...check } = body;
    present.push({ id, label: `${typeOf(f)} “${nameOf(f) || idOf(f)}”`, fields: check });
  }
  return {
    bodies,
    ids,
    verify: { present, gone: [] },
    labelSizesLeftOut,
    hashes: Object.fromEntries(features.map((f) => [idOf(f), featureHash(f)])),
  };
}

/** The new tab's job. */
export interface TabJobInput {
  readonly tool: string;
  readonly page: { readonly id: string; readonly name: string };
  readonly name: string;
  /** Its rank among the page's documents (the tab order). */
  readonly rank: string;
  /** The image: an asset of the project (its url, when known, for the read-back). */
  readonly image: { readonly assetId: string; readonly url: string | null };
  /** The features copied, and the map they come from. */
  readonly copy: {
    readonly from: {
      readonly resourceId: string;
      readonly documentId: string;
      readonly page: string;
      readonly document: string;
    };
    readonly plan: FeatureCopy;
  } | null;
}

export interface TabJob {
  readonly steps: StepSpec[];
  readonly labels: string[];
  /** Always empty: see the header (no job-level lock; each step takes its own). */
  readonly holdDocuments: string[];
}

/** check (when copying) → createDocument → image and place → each feature → verify. */
export function addTabJob(i: TabJobInput): TabJob {
  const steps: StepSpec[] = [];
  const labels: string[] = [];
  const journal = { tool: i.tool, page: i.page, document: { id: null, name: i.name } };
  if (i.copy) {
    steps.push({
      op: EXPECT_STEP,
      params: {
        body: {
          checks: [
            {
              label: `${i.copy.from.page} / ${i.copy.from.document}`,
              kind: 'map',
              resourceId: i.copy.from.resourceId,
              documentId: i.copy.from.documentId,
              checker: COPY_SOURCE_CHECKER,
              input: { hashes: i.copy.plan.hashes },
            },
          ],
        },
      },
    });
    labels.push(`check ${i.copy.from.page} / ${i.copy.from.document} is as read`);
  }
  steps.push({
    op: 'createDocument',
    params: { path: { resourceId: i.page.id }, body: { name: i.name, type: 'map' } },
    journalOperation: { ...journal, write: `map tab ${i.name}` },
  });
  const made = steps.length;
  labels.push(`add the map tab “${i.name}” to ${i.page.name}`);
  const bind = { step: made, to: 'path.documentId' as const };
  const path = { resourceId: i.page.id, documentId: NEW_DOCUMENT };
  steps.push({
    op: 'updateDocument',
    params: { path, body: { mapImage: { assetId: i.image.assetId }, rank: i.rank } },
    bindFrom: bind,
    journalOperation: { ...journal, write: 'image and place' },
  });
  labels.push(`give “${i.name}” the base image and its place among the tabs`);
  for (const body of i.copy?.plan.bodies ?? []) {
    const nm = typeof body.name === 'string' && body.name !== '' ? body.name : String(body.id);
    steps.push({
      op: 'createFeature',
      params: { path, body },
      bindFrom: bind,
      // A refused icon is sent again without it (LegendKeeper's default applies; the result lists it).
      dropIfRefused: [...ICON_FIELDS],
      journalOperation: {
        ...journal,
        write: `feature ${nm}`,
        feature: { id: String(body.id), type: String(body.type), name: nm },
      },
    });
    labels.push(`copy the ${String(body.type)} “${nm}”`);
  }
  steps.push({
    op: VERIFY_STEP,
    params: {
      body: {
        targets: [
          {
            kind: 'document',
            label: `${i.page.name} / ${i.name}`,
            resourceId: i.page.id,
            match: { name: i.name, type: 'map' },
            fields: { rank: i.rank },
          },
          {
            kind: 'mapChecked',
            label: `${i.page.name} / ${i.name} image`,
            resourceId: i.page.id,
            documentId: NEW_DOCUMENT,
            documentFrom: { step: made },
            checker: 'maps.image',
            input: { assetId: i.image.assetId, url: i.image.url },
            withDocument: true,
          },
          ...(i.copy
            ? [
                {
                  kind: 'mapChecked',
                  label: `${i.page.name} / ${i.name} features`,
                  resourceId: i.page.id,
                  documentId: NEW_DOCUMENT,
                  documentFrom: { step: made },
                  checker: 'maps.verify',
                  input: i.copy.plan.verify,
                },
              ]
            : []),
        ],
      },
    },
  });
  labels.push(i.copy ? `verify the tab and each of its ${i.copy.plan.bodies.length} features` : 'verify');
  return { steps, labels, holdDocuments: [] };
}

/** At the job's first step: the source map's features are exactly those the plan read (none changed, added or removed). */
export function copySourceDifferences(
  label: string,
  features: readonly Obj[],
  input: { readonly hashes: Readonly<Record<string, string>> } | null,
): { path: string; expected: unknown; actual: unknown }[] {
  if (!input) return [{ path: label, expected: 'a plan', actual: '(none)' }];
  const out: { path: string; expected: unknown; actual: unknown }[] = [];
  const now = new Map(features.map((f) => [idOf(f), f]));
  for (const [id, h] of Object.entries(input.hashes)) {
    const f = now.get(id);
    if (!f) out.push({ path: `${label} feature ${id}`, expected: 'present', actual: '(gone)' });
    else if (featureHash(f) !== h)
      out.push({
        path: `${label} ${typeOf(f)} “${nameOf(f) || id}”`,
        expected: 'as read',
        actual: 'changed meanwhile',
      });
  }
  for (const f of features)
    if (!Object.hasOwn(input.hashes, idOf(f)))
      out.push({
        path: `${label} ${typeOf(f)} “${nameOf(f) || idOf(f)}”`,
        expected: '(absent)',
        actual: 'added meanwhile',
      });
  return out;
}
