/**
 * A package's ONE job (v3 F3a, ADR 0050): the plan (src/packs/engine/plan.ts) as steps, in this order, so a stop part-way
 * never leaves a page that claims more than it holds:
 *
 * 1. `bridge.expect`: the pack's governance is still the approved version (read again: "compare policy version/digest
 *    before writing"), and, for a new subject, nothing of its name appeared since it was planned (the name is reserved
 *    inside the job, atomically, then each planned parent is listed live: CHARACTER_EXISTS otherwise, before any write);
 *    for new pages under existing indexes, no page of their name appeared there (DOMAIN_EXISTS);
 * 2. the index, then the pages from their templates (`createResourceFromTemplate`), each with its computed tags and its
 *    facts (C2b's copy check, bound ids and If-Match chain);
 * 3. changes to existing pages: an upgraded Reference renamed, gate fixes and the Reference Type, the automatic
 *    relationship links, the index's routing lines (append to its section, with the in-lock re-plan);
 * 4. the pages' text (the template copy's body is filled inside the lock: what Markdown cannot express there, such as the
 *    index's Subpages collection, is kept);
 * 5. the images: folders found or created when the job runs, each image uploaded from the bridge's server and its stored
 *    bytes checked; then the Art page's text with each image block bound to its new asset's address;
 * 6. a moved Reference under its new index (last, so its place is worked out among the new pages);
 * 7. Last Major Revision, dated when the job runs, on every page created, and on an existing page the package changes
 *    when the owner's rule (ADR 0051) or the caller's `lastMajorRevision` says so (src/packs/engine/lmr.ts);
 * 8. `bridge.verify`: each page's parent and place, its six gated fields as six checks, its template rows (none added or
 *    dropped), its tags in order, its links, each image's asset; the text writes verify themselves as they go.
 */
import { rowStates, type FactsPlan, type LinkTarget } from '../../facts/plan.js';
import type { SidebarProperty } from '../../facts/sidebar.js';
import { expandFacts } from '../../facts/expand.js';
import { LMR_STEP, VERIFY_STEP, type ExpectCheck, type VerifyTarget } from '../../jobs/internal-steps.js';
import type { StepSpec } from '../../jobs/index.js';
import type { LkBlock } from '../../markdown/index.js';
import { stateHash } from '../../jobs/sidebar-state.js';
import { WRITE_PAGE_PLANNER } from '../../pages/index.js';
import { compareSiblings } from '../../registry/ordering.js';
import type { ResolveKind } from '../../registry/index.js';
import type { LmrMode } from '../../jobs/lmr-hook.js';
import { lmrConfigFrom, textUnits } from '../../lmr/index.js';
import { createMarker, planCreateJob, type Result } from '../../mcp/tools/create-support.js';
import { errorResult } from '../../mcp/tools/shape.js';
import {
  decisionOf,
  editOf,
  keyOf,
  noteFact,
  noteLinks,
  noteNameOrMove,
  type ExistingEdit,
  type LmrDecision,
} from './lmr.js';
import type { PackPlan, PlannedImage, PlannedPage } from './plan.js';
import { CORE_TEXT_FILLER, coreTextChanges, coreTextWords, type CoreTextInput } from './core.js';
import { mapArtRecordSteps } from '../../jobs/items.js';
import { roleBindingStep } from '../nations/records.js';
import type { PlanEnv } from './plan.js';

type Obj = Record<string, unknown>;

export const PACK_CHECKS = {
  governance: 'pack.governance',
  absent: 'pack.absent',
  page: 'pack.page',
  /** v3 F7 (ADR 0070, G2, G9): each loose piece an art job moves is still where the plan read it (read live). */
  art: 'pack.art_layout',
  /** R4 (A1-07, ADR 0072 D3): the Art page's images, read just before a Core upgrade removes the Core's copies. */
  coreImages: 'pack.core_images',
} as const;
export const PACK_FILLER = 'pack.body';
/** v3 F3b (ADR 0052): appends new image sections to an existing Art page inside the lock. */
export const PACK_ART_FILLER = 'pack.art_append';
/** v3 F7d (ADR 0077, A4): a groups call's one write to an existing Art page (every group under its own place). */
export const PACK_ART_GROUPS_FILLER = 'pack.art_groups';
/** v3 F7.1 (ADR 0072): the Compact → Core upgrade's text change (wording, images) inside the lock. */
export const PACK_CORE_FILLER = CORE_TEXT_FILLER;
export const PACK_RECORD_STORE = 'pack';

/** Adds `base` to every step number a step names (its bindings, and the bridge's own steps' references). */
export function shiftStep(s: StepSpec, base: number): StepSpec {
  if (base === 0) return s;
  const out: Record<string, unknown> = { ...s };
  const at = (o: { step: number } | undefined) => (o ? { ...o, step: o.step + base } : undefined);
  if (s.ifMatchFrom) out.ifMatchFrom = at(s.ifMatchFrom);
  if (s.bindIds) out.bindIds = at(s.bindIds);
  if (s.bindBody) out.bindBody = at(s.bindBody);
  if (s.bindFrom) out.bindFrom = at(s.bindFrom);
  if (s.decisionFrom) out.decisionFrom = at(s.decisionFrom);
  if (s.bindAssetUrls) out.bindAssetUrls = s.bindAssetUrls.map((b) => ({ ...b, step: b.step + base }));
  const body = (s.params?.body ?? null) as Obj | null;
  if (body && s.op === VERIFY_STEP && Array.isArray(body.targets)) {
    out.params = {
      ...s.params,
      body: {
        ...body,
        targets: (body.targets as Obj[]).map((t) => ({
          ...t,
          ...(isStepRef(t.assetFrom) ? { assetFrom: at(t.assetFrom) } : {}),
          ...(isStepRef(t.folderFrom) ? { folderFrom: at(t.folderFrom) } : {}),
          ...(Array.isArray(t.inputFrom)
            ? {
                inputFrom: (t.inputFrom as { step: number; as: string }[]).map((x) => ({
                  ...x,
                  step: x.step + base,
                })),
              }
            : isStepRef(t.inputFrom)
              ? { inputFrom: at(t.inputFrom) }
              : {}),
        })),
      },
    };
  } else if (body && s.op === LMR_STEP) {
    out.params = {
      ...s.params,
      body: {
        ...body,
        after: (body.after as number[]).map((n) => n + base),
        ...(typeof body.chainFrom === 'number' ? { chainFrom: body.chainFrom + base } : {}),
      },
    };
  } else if (body && s.op === 'upload_image.verify' && typeof body.assetStep === 'number') {
    out.params = { ...s.params, body: { ...body, assetStep: body.assetStep + base } };
  } else if (
    body &&
    s.op === 'bridge.record' &&
    ['art_outfit', 'art_groups'].includes(String((body.record as Obj | undefined)?.kind))
  ) {
    out.params = {
      ...s.params,
      body: { ...body, record: mapArtRecordSteps(body.record as Obj, (n) => n + base) },
    };
  }
  return out as unknown as StepSpec;
}

const isStepRef = (v: unknown): v is { step: number } =>
  typeof v === 'object' && v !== null && typeof (v as { step?: unknown }).step === 'number';

export interface PackJob {
  readonly steps: StepSpec[];
  readonly labels: string[];
  readonly operations: Obj[];
  readonly summary: string;
  readonly writes: number;
  /** Each image's createImageAsset step, by staged id (for the staged rows). */
  readonly assetSteps: ReadonlyMap<string, number>;
  /** Each new page's parent and final neighbours (for the preview). */
  readonly placement: ReadonlyMap<string, { parentId: string; after: string | null; before: string | null }>;
  readonly marker: ReturnType<typeof createMarker>;
  /**
   * v3 F3b with ADR 0051 (ADR 0052 decision 14): Last Major Revision. Every page the package makes is dated; each
   * existing page it changes is decided by the owner's rule or the caller's `lastMajorRevision`, and why.
   */
  readonly lmr: {
    readonly mode: LmrMode;
    readonly newPages: readonly string[];
    readonly existing: readonly LmrDecision[];
  };
}

export function buildPackJob(env: PlanEnv, plan: PackPlan): Result<PackJob> {
  const { ctx, tool, pack, type } = env;
  const steps: StepSpec[] = [];
  const labels: string[] = [];
  const operations: Obj[] = [];
  const targets: VerifyTarget[] = [];
  const lmrKey = env.lifecycle.fields.lastMajorRevision;
  const lmrCfg = env.lmr?.config ?? lmrConfigFrom({}, lmrKey);
  const lmrMode: LmrMode = env.lmr?.mode ?? 'auto';
  // The existing pages the package changes, with what the Last Major Revision rule needs to judge each.
  const edits = new Map<string, ExistingEdit>();
  const hasLmrRow = (rows: readonly { readonly key: string }[]) =>
    rows.some((r) => keyOf(r.key) === keyOf(lmrKey));
  /** Whether a page has the row, as the tree last read its sidebar (null: not read). */
  const treeHasRow = (id: string): boolean | null => {
    const sb = ctx.tree.sidebars(ctx.projectId, [id]).data.get(id);
    if (!sb) return null;
    return sb.some((p) => p.kind === 'keyValue' && hasLmrRow(p.rows ?? []));
  };
  const journal = (page: { id: string; name: string } | null, write: string): Obj => ({
    tool,
    pack: pack.id,
    ...(page ? { page } : {}),
    write,
  });

  // 1. The checks inside the job.
  const checks: ExpectCheck[] = [
    {
      label: 'governance',
      kind: 'registered',
      checker: PACK_CHECKS.governance,
      input: {
        packId: pack.id,
        version: pack.version,
        sources: pack.approved?.sources ?? [],
        // CR-2026-11-R2 (R2-29): the tool, so a direct job re-reads its switch when it checks (again) before writing.
        tool,
      },
    },
  ];
  if (
    plan.absent.reservation ||
    plan.absent.under.length > 0 ||
    (plan.absent.reservations?.length ?? 0) > 0 ||
    (plan.absent.present?.length ?? 0) > 0 ||
    (plan.absent.images?.length ?? 0) > 0
  ) {
    checks.push({
      label: 'absent',
      kind: 'registered',
      checker: PACK_CHECKS.absent,
      input: {
        reservation: plan.absent.reservation,
        subject: plan.subject,
        mode: plan.mode,
        under: plan.absent.under,
        type: type.name,
        // v3 F3b (ADR 0052): the owner tools' run-time re-checks (design section 5).
        ...(plan.absent.reservations?.length ? { reservations: plan.absent.reservations } : {}),
        ...(plan.absent.present?.length ? { present: plan.absent.present } : {}),
        ...(plan.absent.kind ? { kind: plan.absent.kind } : {}),
        ...(plan.absent.images?.length ? { images: plan.absent.images } : {}),
        // CR-2026-11-R2 (R2-34): each image's own pending placement proposal this package takes over (a direct job runs
        // before that proposal is withdrawn: it is withdrawn once the job has succeeded).
        ...(plan.takeovers?.length ? { takeovers: plan.takeovers } : {}),
        // v3 F3d (ADR 0058): the pages this package makes are its own when the job is resumed.
        ...(plan.pages.length > 0 ? { ownIds: plan.pages.map((p) => p.id) } : {}),
      },
    });
  }
  // v3 F7 (ADR 0070, G2, G9): the loose pieces the job moves are read live again before any write. R4 (A1-06): every
  // outfit's, so a groups call's moves (`art.outfits`; its `outfit` is null) are checked as the single form's are, each
  // with its group (an outfit the owner leaves out of the approval is not checked: src/packs/art-items.ts).
  const moves = [
    ...(plan.art?.outfit?.moves ?? []).map((m) => ({ m, group: null as string | null })),
    ...(plan.art?.outfits ?? []).flatMap((o) => o.moves.map((m) => ({ m, group: o.key }))),
  ];
  if (moves.length > 0)
    checks.push({
      label: 'art layout',
      kind: 'registered',
      checker: PACK_CHECKS.art,
      input: {
        moves: moves.map(({ m, group }) => ({
          assetId: m.assetId,
          name: m.name,
          folderId: m.fromFolderId,
          ...(group !== null ? { group } : {}),
        })),
      },
    });
  steps.push({ op: 'bridge.expect', params: { body: { checks } } });
  labels.push('check');
  // v3 F7d (ADR 0077, A8): a new Art page copies its character's identity values: the identity page's rows must still be
  // the ones the plan copied (read live inside the job), else nothing is written (plan it again). Its own step, so a
  // resumed job (whose upgrade may have changed that page) does not check it again.
  const idCheck = plan.art?.identityCheck;
  const lateFacts = plan.existing.some((c) => c.kind === 'facts' && c.late === true);
  if (idCheck && !lateFacts) {
    steps.push({
      op: 'bridge.expect',
      params: {
        body: {
          checks: [
            {
              label: `${idCheck.page.rawName}: identity`,
              kind: 'propertyRows',
              resourceId: idCheck.page.id,
              propertyId: idCheck.propertyId,
              rows: rowStates(idCheck.rows),
            },
          ],
        },
      },
    });
    labels.push(`check ${idCheck.page.rawName}'s identity values`);
  }

  // 2. The creates, tags and facts (C2b's job, whose step numbers start at 1: shifted after the check).
  const created = plan.pages;
  let placement: PackJob['placement'] = new Map();
  if (created.length > 0) {
    const cj = planCreateJob(ctx, created, {
      batch: false,
      tool,
      ...(plan.factsLast === true ? { factsLast: true } : {}),
    });
    if (!cj.ok) return cj;
    placement = cj.value.plan.placement;
    const base = steps.length;
    for (const [i, s] of cj.value.job.steps.entries()) {
      if (s.op === VERIFY_STEP) {
        const body = (s.params?.body ?? {}) as { targets?: VerifyTarget[] };
        for (const t of body.targets ?? []) if (t.kind === 'resource') targets.push(t);
        continue;
      }
      steps.push(withPack(shiftStep(s, base), pack.id));
      labels.push(cj.value.job.labels[i] ?? s.op);
    }
  }
  const createStepOf = new Map<string, number>();
  steps.forEach((s, i) => {
    const b = (s.params?.body ?? {}) as Obj;
    if (s.op === 'createResourceFromTemplate' && typeof b.id === 'string') createStepOf.set(b.id, i + 1);
  });

  // 3. Changes to existing pages.
  // An existing page's facts: verified by its own plan's checks, or, when this job dates the page, by the pack's row
  // check (its other rows as planned, Last Major Revision as dated when the job runs).
  const factChecks: {
    id: string;
    name: string;
    plan: FactsPlan;
    sidebar: readonly SidebarProperty[];
    targets: VerifyTarget[];
  }[] = [];
  for (const c of plan.existing) {
    if (c.kind === 'rename') {
      const node = ctx.tree.node(ctx.projectId, c.page.id).data;
      steps.push({
        op: 'updateResource',
        params: { path: { resourceId: c.page.id }, body: { name: c.to } },
        expectCurrent: {
          state: 'resource',
          hash: stateHash({ name: c.from, tags: node?.tags ?? [] }),
          label: c.from,
        },
        deferTreeReread: true,
        journalOperation: journal({ id: c.page.id, name: c.from }, `rename to ${c.to}`),
      });
      labels.push(`rename ${c.from} to ${c.to}`);
      const at = steps.length;
      steps.push({
        op: 'bridge.record',
        params: {
          body: {
            action: 'complete',
            store: 'pack',
            record: {
              kind: 'set_template',
              resourceId: c.page.id,
              templateId: c.coreTemplateId,
              // v3 F7.1 (ADR 0072): what it had, so a revert of this job records the Compact template again.
              ...(c.compactTemplateId ? { previousTemplateId: c.compactTemplateId } : {}),
            },
          },
        },
      });
      labels.push('record the template');
      const e = editOf(edits, c.page.id, c.to);
      e.name = c.to;
      e.after.push(at);
      noteNameOrMove(e, lmrCfg, 'a new name');
      e.hasRow ??= treeHasRow(c.page.id);
      targets.push(pageTarget(`${c.to}: name`, c.page.id, { check: 'name', name: c.to }));
      operations.push({
        tool,
        pack: pack.id,
        page: { id: c.page.id, name: c.from },
        pageParts: [
          `renamed to ${c.to}`,
          'Reference Type Character Core',
          `the ${type.name} Core template recorded`,
        ],
        summaryLabel: `${c.from}: upgraded to ${c.to} (id, documents, facts, links and text kept)${c.automatic ? ': the character now has an index and several owners' : ''}`,
      });
    } else if (c.kind === 'facts' && c.late !== true) {
      const fx = expandFacts(c.plan, { id: c.page.id, name: c.page.rawName }, c.sidebar, {
        facts: c.why,
        links: null,
      });
      const base = steps.length;
      const firstWrite = base + 2;
      for (const s of fx.steps) {
        if (s.op === VERIFY_STEP) {
          const body = (s.params?.body ?? {}) as { targets?: VerifyTarget[] };
          factChecks.push({
            id: c.page.id,
            name: c.page.rawName,
            plan: c.plan,
            sidebar: c.sidebar,
            targets: body.targets ?? [],
          });
          continue;
        }
        const shifted = shiftStep(s, base);
        steps.push(
          s.op === 'bridge.expect'
            ? shifted
            : { ...shifted, journalOperation: { ...(shifted.journalOperation ?? {}), tool, pack: pack.id } },
        );
        const write = (s.journalOperation as Obj | undefined)?.write;
        labels.push(
          s.op === 'bridge.expect'
            ? 'check'
            : `${c.page.rawName}: ${typeof write === 'string' ? write : s.op}`,
        );
      }
      // The rule's evidence: each fact as it was and as planned, each link collection's additions and removals.
      const e = editOf(edits, c.page.id, c.page.rawName);
      for (let n = firstWrite; n <= steps.length; n++) e.after.push(n);
      for (const f of c.plan.facts)
        if (f.change === 'added' || f.change === 'changed' || f.change === 'removed')
          noteFact(e, lmrCfg, f.key, f.before, f.after);
      for (const l of c.plan.links) noteLinks(e, lmrCfg, l.title, l.added.length, l.removed.length);
      e.hasRow = c.sidebar.some((p) => hasLmrRow(p.rows ?? []));
      operations.push({
        tool,
        pack: pack.id,
        page: { id: c.page.id, name: c.page.rawName },
        pageParts: ['sidebar', ...c.why],
        summaryLabel: `${c.page.rawName}: ${c.why.join('; ')}`,
      });
    } else if (c.kind === 'routing') {
      // v3 F3d (ADR 0053): a line rewritten in place (the Polities line of a promoted nation) or lines appended (F3a).
      const said = c.what ?? `${c.section}: ${c.lines.length} line(s) added`;
      steps.push({
        op: 'replaceDocumentBlocks',
        params: {
          path: { resourceId: c.page.id, documentId: c.documentId },
          ifMatch: c.version,
          body: { blocks: c.planned },
        },
        verifyAfterWrite: true,
        replan: {
          planner: WRITE_PAGE_PLANNER,
          input: {
            mode: c.mode ?? 'append_to_section',
            section: c.section,
            markdown: c.markdown,
            sectionHash: c.sectionHash,
          },
        },
        journalOperation: journal({ id: c.page.id, name: c.page.rawName }, said),
      });
      labels.push(
        c.what ? `${c.page.rawName}: ${c.what}` : `${c.page.rawName}: ${c.section} +${c.lines.length}`,
      );
      const e = editOf(edits, c.page.id, c.page.rawName);
      e.after.push(steps.length);
      e.evidence.push({ kind: 'text', before: textUnits(c.blocks), after: textUnits(c.planned) });
      e.hasRow ??= treeHasRow(c.page.id);
      operations.push({
        tool,
        pack: pack.id,
        page: { id: c.page.id, name: c.page.rawName },
        pageParts: [said],
        summaryLabel: c.what
          ? `${c.page.rawName}: ${c.what}`
          : `${c.page.rawName}: ${c.section} gains ${c.lines.length} line(s)`,
        lines: c.lines,
      });
    }
  }

  // 4. The pages' text (all but the image page, whose blocks name assets uploaded below).
  const imagePage = created.find((p) => p.images.length > 0) ?? null;
  const bodyStep = (p: PlannedPage, extra: Partial<StepSpec> = {}) => {
    const createStep = createStepOf.get(p.id);
    if (!createStep || !p.blocks) return;
    steps.push({
      op: 'replaceDocumentBlocks',
      params: { path: { resourceId: p.id, documentId: 'pending' }, body: { blocks: p.blocks } },
      bindFrom: { step: createStep, to: 'path.documentId', from: 'documents.main.id' },
      fill: {
        filler: PACK_FILLER,
        input: {
          // The template's sections the plan names but leaves empty keep the template's own content (the collection).
          keepSections: p.kind === 'index' ? [type.index.collection] : [],
          // v3 F7d (ADR 0077): the headings a groups call made, each gone with the last image it was made for.
          ...(p.prune?.length ? { prune: p.prune } : {}),
        },
      },
      verifyAfterWrite: true,
      ...extra,
      journalOperation: journal({ id: p.id, name: p.rawName }, 'text'),
    });
    labels.push(`text of ${p.rawName}`);
  };
  for (const p of created) if (p !== imagePage) bodyStep(p);

  // 5. The images, then the image page's text.
  const assetSteps = new Map<string, number>();
  /** v3 F7: each image's destination: the step that makes its folder (0: none), else the folder's id. */
  const folderOf = new Map<string, { step: number; id: string | null; first: number }>();
  // v3 F7d (ADR 0077, A4): a groups call: each image's steps withdraw it (with why) instead of failing the job, and a
  // step of an image withdrawn earlier is not sent.
  const groupOf = plan.art?.groupOf;
  const soft = (stagedId: string, folder = false): Partial<StepSpec> =>
    groupOf
      ? { withdrawWith: [stagedId], withdrawAs: folder ? [stagedId, `folder:${stagedId}`] : [stagedId] }
      : {};
  for (const im of plan.images) {
    const first = steps.length + 1;
    im.creates.forEach((c, i) => {
      steps.push({
        ...soft(im.stagedId, true),
        op: 'createAssetFolder',
        params: {
          body: { name: c.name, ...(i === 0 && c.parentFolderId ? { folderId: c.parentFolderId } : {}) },
        },
        ...(i > 0 ? { bindFrom: { step: first + i - 1, to: 'body.folderId' as const } } : {}),
        findOrCreate: true,
        journalOperation: journal(
          null,
          `folder ${im.path.slice(0, im.path.length - im.creates.length + i + 1).join(' / ')}`,
        ),
      });
      labels.push(`folder ${c.name}`);
    });
    const lastFolder = im.creates.length > 0 ? steps.length : 0;
    folderOf.set(im.stagedId, { step: lastFolder, id: im.folderId, first });
    const contentHash = im.row.webp.sha256;
    // v3 F7c (ADR 0075, Z4): an archive entry not staged when planned: its file's length and hash are bound when the
    // job runs (after it waited for the entry), or the image is withdrawn (its entry refused or discarded meanwhile).
    const bindStaged = im.pending ? { bindStaged: { stagedId: im.stagedId } } : {};
    steps.push({
      op: 'createImageUpload',
      params: { body: { contentType: 'image/webp', contentLength: im.row.webp.bytes, contentHash } },
      ...bindStaged,
      ...soft(im.stagedId),
    });
    labels.push(`upload ${im.name}`);
    steps.push({
      op: 'upload_image.put',
      params: {
        body: {
          contentType: 'image/webp',
          contentLength: im.row.webp.bytes,
          contentHash,
          stagedSha256: im.row.serverSha256!,
        },
      },
      ...bindStaged,
      ...soft(im.stagedId),
    });
    labels.push(`send ${im.name} (from the bridge’s server)`);
    const assetStep = steps.length + 1;
    steps.push({
      op: 'createImageAsset',
      params: {
        body: {
          uploadKey: 'pending',
          name: im.name,
          folderId: lastFolder > 0 ? 'pending' : im.folderId!,
        },
      },
      ...(lastFolder > 0 ? { bindFrom: { step: lastFolder, to: 'body.folderId' as const } } : {}),
      journalOperation: { ...journal(null, `image “${im.name}”`), stagedId: im.stagedId },
      ...bindStaged,
      ...soft(im.stagedId),
    });
    labels.push(`image ${im.name} in ${im.path.join(' / ')}`);
    steps.push({
      op: 'upload_image.verify',
      params: { body: { assetStep, contentLength: im.row.webp.bytes, contentHash } },
      ...bindStaged,
      ...soft(im.stagedId),
    });
    labels.push(`verify the stored file of ${im.name}`);
    assetSteps.set(im.stagedId, assetStep);
    targets.push({
      kind: 'asset',
      label: `image “${im.name}”`,
      assetFrom: { step: assetStep },
      fields: { isHidden: false, name: im.name, ...(lastFolder === 0 ? { folderId: im.folderId } : {}) },
      ...(lastFolder > 0 ? { folderFrom: { step: lastFolder } } : {}),
    });
    operations.push({
      kind: 'place_image',
      tool,
      pack: pack.id,
      stagedId: im.stagedId,
      name: im.name,
      to: im.path,
      createsFolders: im.creates.map((c) => c.name),
    });
  }
  // v3 F7 (ADR 0070, G2): the loose pieces moved into the outfit's new folder (made with the first image), then the
  // outfit record (G3), before the Art page's text. v3 F7d (ADR 0077): a groups call does this for each of its outfits,
  // each from its own group's first image; a move is withdrawn (with why) rather than failing the job.
  const art = plan.art;
  const outfitPlans = art?.outfits
    ? art.outfits
    : art?.outfit
      ? [{ ...art.outfit, key: null as string | null }]
      : [];
  const moveStepOf = new Map<string, number>();
  for (const o of outfitPlans) {
    const firstImage =
      o.key === null ? plan.images[0] : plan.images.find((im) => groupOf?.[im.stagedId] === o.key);
    const dest = firstImage ? folderOf.get(firstImage.stagedId) : undefined;
    if (!art || !firstImage || !dest) continue;
    const moveSteps: number[] = [];
    for (const m of o.moves) {
      steps.push({
        op: 'updateAsset',
        params: { path: { assetId: m.assetId }, body: { folderId: dest.step > 0 ? 'pending' : dest.id! } },
        ...(dest.step > 0 ? { bindFrom: { step: dest.step, to: 'body.folderId' as const } } : {}),
        journalOperation: journal(null, `move “${m.name}” into ${o.toPath}`),
        ...(groupOf
          ? { withdrawWith: [`folder:${firstImage.stagedId}`], withdrawAs: [`move:${m.assetId}`] }
          : {}),
      });
      moveSteps.push(steps.length);
      moveStepOf.set(m.assetId, steps.length);
      labels.push(`move ${m.name} into ${o.toPath}`);
      operations.push({
        kind: 'move_asset',
        tool,
        pack: pack.id,
        assetId: m.assetId,
        name: m.name,
        from: m.fromPath,
        to: o.toPath,
        summaryLabel: `move “${m.name}” from ${m.fromPath ?? 'Wardrobe'} into ${o.toPath} (the outfit’s second piece arrives)`,
      });
    }
    // The character's folder, when this job makes it: its place in the first image's chain of folders.
    const subLen = o.into === 'folder' ? 2 : 1;
    const charIndex = firstImage.creates.length - 1 - subLen;
    const mine = plan.images.filter(
      (im) => assetSteps.has(im.stagedId) && (o.key === null || groupOf?.[im.stagedId] === o.key),
    );
    const record: Obj = {
      kind: 'art_outfit',
      characterName: art.characterName,
      ...(art.characterFolderId
        ? { characterFolderId: art.characterFolderId }
        : charIndex >= 0
          ? { characterFolderStep: dest.first + charIndex }
          : {}),
      outfit: o.name,
      ...(o.into === 'folder' ? (dest.step > 0 ? { folderStep: dest.step } : { folderId: dest.id }) : {}),
      pieces: mine.map((im) => ({ assetStep: assetSteps.get(im.stagedId)!, name: im.name })),
      moved: o.moves.map((m, i) => ({
        assetId: m.assetId,
        name: m.name,
        ...(groupOf ? { moveStep: moveSteps[i] } : {}),
      })),
      // G5: lines naming a moved piece, listed for the owner in the job's result (never edited).
      ...(o.linesForOwner?.length ? { linesForOwner: o.linesForOwner } : {}),
    };
    steps.push({
      op: 'bridge.record',
      params: { body: { action: 'complete', store: PACK_RECORD_STORE, record } },
    });
    labels.push(`record outfit ${o.name}`);
    o.moves.forEach((m) =>
      targets.push({
        kind: 'asset',
        label: `moved “${m.name}”`,
        assetId: m.assetId,
        fields: dest.step > 0 ? { name: m.name } : { name: m.name, folderId: dest.id },
        ...(dest.step > 0 ? { folderFrom: { step: dest.step } } : {}),
        ...(groupOf ? { withdrawnWith: [`move:${m.assetId}`, `folder:${firstImage.stagedId}`] } : {}),
      }),
    );
  }
  if (imagePage) {
    bodyStep(imagePage, {
      bindAssetUrls: plan.images
        .filter((im) => assetSteps.has(im.stagedId))
        .map((im) => ({
          step: assetSteps.get(im.stagedId)!,
          placeholder: im.placeholder,
          ...dropOf(im, imagePage.blocks ?? [], groupOf !== undefined),
        })),
    });
  }
  // v3 F3b (ADR 0052): new images on an existing Art page, appended under its images section inside the lock.
  for (const c of plan.existing) {
    if (c.kind !== 'images') continue;
    const at = steps.length + 1;
    steps.push({
      op: 'replaceDocumentBlocks',
      params: { path: { resourceId: c.page.id, documentId: c.documentId }, body: { blocks: [...c.blocks] } },
      fill: c.groups
        ? // v3 F7d (ADR 0077, A4): one write for every group, each under its own place, in the order given.
          { filler: PACK_ART_GROUPS_FILLER, input: { boundaries: c.boundaries, groups: c.groups } }
        : {
            filler: PACK_ART_FILLER,
            input: {
              section: c.section,
              boundaries: c.boundaries,
              ...(c.outfit ? { outfit: c.outfit } : {}),
            },
          },
      judgedInLock: true,
      verifyAfterWrite: true,
      bindAssetUrls: c.images
        .filter((im) => assetSteps.has(im.stagedId))
        .map((im) => ({
          step: assetSteps.get(im.stagedId)!,
          placeholder: im.placeholder,
          ...dropOf(im, c.blocks, c.groups !== undefined),
        })),
      journalOperation: journal(
        { id: c.page.id, name: c.page.rawName },
        `${c.section}: ${c.images.length} image(s) added`,
      ),
    });
    labels.push(`${c.page.rawName}: ${c.section} +${c.images.length} image(s)`);
    // The new sections are appended: each image's label (a heading) and its interpretation are new page text. The
    // images section's own heading is left out: the filler makes it only when the page lacks it.
    const e = editOf(edits, c.page.id, c.page.rawName);
    e.after.push(at);
    e.evidence.push({
      kind: 'text',
      before: [],
      after: textUnits(c.blocks).filter((u) => !(u.kind === 'heading' && keyOf(u.text) === keyOf(c.section))),
    });
    e.hasRow ??= treeHasRow(c.page.id);
    operations.push({
      tool,
      pack: pack.id,
      page: { id: c.page.id, name: c.page.rawName },
      pageParts: [`${c.section}: ${c.images.length} image(s) added, each with its label and interpretation`],
      summaryLabel: `${c.page.rawName}: ${c.section} gains ${c.images.map((im) => `“${im.name}”`).join(', ')}`,
    });
  }

  // v3 F7.1 (ADR 0072): the upgrade's text change, the Art page's first (it receives the Core's images it lacked), then
  // the Core's (its wording; its images removed only while each still shows the planned file). R4 (A1-07): and only
  // while an existing Art page still holds that file, read just before the Core's write.
  for (const c of [
    ...plan.existing.filter((x) => x.kind === 'core_text' && x.role === 'art'),
    ...plan.existing.filter((x) => x.kind === 'core_text' && x.role === 'core'),
  ]) {
    if (c.kind !== 'core_text') continue;
    const check = coreImagesCheckStep(c);
    if (check) {
      steps.push(check);
      labels.push(`check the images ${c.artPage?.rawName ?? 'the Art page'} holds now`);
    }
    const at = steps.length + 1;
    steps.push(coreTextStep(c, journal({ id: c.page.id, name: c.page.rawName }, coreTextWords(c))));
    labels.push(`${c.page.rawName}: ${coreTextWords(c)}`);
    const e = editOf(edits, c.page.id, c.page.rawName);
    e.after.push(at);
    e.evidence.push({
      kind: 'text',
      before: textUnits(c.replacements.map((r) => para(r.before))),
      after: textUnits([...c.replacements.map((r) => para(r.after)), ...c.append]),
    });
    e.hasRow ??= treeHasRow(c.page.id);
    operations.push({
      tool,
      pack: pack.id,
      page: { id: c.page.id, name: c.page.rawName },
      pageParts: [coreTextWords(c)],
      summaryLabel: `${c.page.rawName}: ${coreTextWords(c)}`,
      ...(c.replacements.length
        ? {
            replacements: c.replacements.map((r) => ({ before: r.before, after: r.after })),
            textChanges: coreTextChanges(c),
          }
        : {}),
    });
  }

  // v3 F7d (ADR 0077, A4, A8, A9): the Art page's sidebar, after its images, its text and the outfit records: the
  // identity copies and the agent's fields, governed as set_facts is (its rows read again inside the lock and compared
  // with the plan, If-Match chained, journalled, read back), and the identity page's rows checked as planned. It is
  // withdrawn (with why) rather than failing the job: what is placed stays placed.
  for (const c of plan.existing) {
    if (c.kind !== 'facts' || c.late !== true) continue;
    const fx = expandFacts(c.plan, { id: c.page.id, name: c.page.rawName }, c.sidebar, {
      facts: c.why,
      links: null,
    });
    const base = steps.length;
    const sidebarSoft = { withdrawWith: ['sidebar'], withdrawAs: ['sidebar'] };
    for (const s0 of fx.steps) {
      let st = shiftStep(s0, base);
      if (st.op === 'bridge.expect' && c.identityCheck) {
        const body = (st.params?.body ?? {}) as { checks?: ExpectCheck[] };
        st = {
          ...st,
          params: {
            ...st.params,
            body: {
              ...body,
              checks: [
                ...(body.checks ?? []),
                {
                  label: `${c.identityCheck.page.rawName}: identity`,
                  kind: 'propertyRows',
                  resourceId: c.identityCheck.page.id,
                  propertyId: c.identityCheck.propertyId,
                  rows: rowStates(c.identityCheck.rows),
                },
              ],
            },
          },
        };
      }
      steps.push(
        st.op === 'bridge.expect' || st.op === VERIFY_STEP
          ? { ...st, ...sidebarSoft }
          : {
              ...st,
              ...sidebarSoft,
              journalOperation: { ...(st.journalOperation ?? {}), tool, pack: pack.id },
            },
      );
      const write = (s0.journalOperation as Obj | undefined)?.write;
      labels.push(
        st.op === 'bridge.expect'
          ? 'check'
          : st.op === VERIFY_STEP
            ? 'verify'
            : `${c.page.rawName}: ${typeof write === 'string' ? write : st.op}`,
      );
    }
    operations.push({
      tool,
      pack: pack.id,
      page: { id: c.page.id, name: c.page.rawName },
      pageParts: ['sidebar', ...c.why],
      summaryLabel: `${c.page.rawName}: ${c.why.join('; ')}`,
    });
  }

  // v3 F3b (design 1.1a): a character navigation index made here is recorded in the Character taxonomy (one entry).
  for (const t of plan.taxonomy ?? []) {
    steps.push({
      op: 'bridge.record',
      params: {
        body: {
          action: 'complete',
          store: PACK_RECORD_STORE,
          record: {
            kind: 'taxonomy_entry',
            resourceId: t.resourceId,
            plural: t.plural,
            parentNodeId: t.parentNodeId,
            ...(t.kind ? { taxonomyKind: t.kind } : {}),
            ...(t.shortName ? { shortName: t.shortName } : {}),
          },
        },
      },
    });
    const typeName = (k: string | undefined) =>
      k === undefined
        ? 'Character taxonomy'
        : `${k === 'divine_realm' ? 'Divine Realm' : k.charAt(0).toUpperCase() + k.slice(1).replace('_', ' ')} type`;
    labels.push(`add ${t.plural} to the ${typeName(t.kind)}`);
    operations.push({
      tool,
      pack: pack.id,
      kind: 'taxonomy_entry',
      summaryLabel: t.kind
        ? `${t.plural}: added to the ${typeName(t.kind)} (Repository Mappings), so placement finds it by its entry`
        : `${t.plural}: added to the Character taxonomy (Repository Mappings), so characters of it can be placed`,
    });
  }

  // 5b. v3 F13 (ADR 0083, C4): existing pages re-placed in their parents' order, after every create, each in sorted order
  // after its sorted predecessor (so the pages left in place and those moved end up in order).
  const places = plan.existing.filter((c): c is Extract<typeof c, { kind: 'place' }> => c.kind === 'place');
  for (const parentId of [...new Set(places.map((c) => c.parentId))]) {
    const cmp = ctx.types.orderFor?.(parentId) ?? compareSiblings;
    const all = [
      ...ctx.tree.children(ctx.projectId, parentId).data.map((n) => ({
        id: n.id,
        displayName: n.displayName,
        kind: n.kind as ResolveKind,
        rawName: n.rawName,
      })),
      ...created
        .filter((p) => 'existing' in p.parent && p.parent.existing === parentId)
        .map((p) => ({
          id: p.id,
          displayName: p.displayName,
          kind: p.kind as ResolveKind,
          rawName: p.rawName,
        })),
    ].sort((a, b) => cmp(a, b));
    const moving = new Set(places.filter((c) => c.parentId === parentId).map((c) => c.page.id));
    all.forEach((sib, i) => {
      if (!moving.has(sib.id)) return;
      const c = places.find((x) => x.page.id === sib.id)!;
      const prev = i > 0 ? all[i - 1]!.id : null;
      const next = all[i + 1]?.id ?? null;
      steps.push({
        op: 'moveResource',
        params: {
          path: { resourceId: sib.id },
          body: { parentId, ...(prev ? { after: prev } : next ? { before: next } : {}) },
        },
        deferTreeReread: true,
        journalOperation: journal({ id: sib.id, name: c.page.rawName }, `re-placed in ${c.parentName}`),
      });
      labels.push(`re-place ${c.page.rawName} in ${c.parentName}’s order`);
      targets.push(pageTarget(`${c.page.rawName}: place`, sib.id, { check: 'parent', parentId }));
      operations.push({
        tool,
        pack: pack.id,
        page: { id: sib.id, name: c.page.rawName },
        pageParts: ['place'],
        summaryLabel: `${c.page.rawName}: re-placed in ${c.parentName}’s order`,
      });
    });
  }

  // 6. A Reference moved under its new index, placed among the new pages there.
  for (const c of plan.existing) {
    if (c.kind !== 'move') continue;
    const index = created.find((p) => p.key === c.to.item);
    if (!index) continue;
    const siblings = created
      .filter((p) => 'item' in p.parent && p.parent.item === c.to.item)
      .map((p) => ({ id: p.id, displayName: p.displayName, kind: p.kind }));
    const me = { displayName: c.name.replace(/^\[[A-Z]{4,5}\]\s*/, ''), kind: c.page.kind as ResolveKind };
    let after: string | undefined;
    let before: string | undefined;
    for (const s of siblings.sort(compareSiblings)) {
      if (compareSiblings(s, me) <= 0) after = s.id;
      else if (before === undefined) before = s.id;
    }
    const node = ctx.tree.node(ctx.projectId, c.page.id).data;
    steps.push({
      op: 'moveResource',
      params: {
        path: { resourceId: c.page.id },
        body: { parentId: index.id, ...(after ? { after } : before ? { before } : {}) },
      },
      deferTreeReread: true,
      journalOperation: journal({ id: c.page.id, name: c.page.rawName }, `moved under ${c.toName}`),
    });
    labels.push(`move ${c.page.rawName} under ${c.toName}`);
    const moved = editOf(edits, c.page.id, c.name);
    moved.after.push(steps.length);
    noteNameOrMove(moved, lmrCfg, 'a move');
    moved.hasRow ??= treeHasRow(c.page.id);
    targets.push(pageTarget(`${c.name}: place`, c.page.id, { check: 'parent', parentId: index.id }));
    // The new pages under that index now stand beside the moved page: their expected neighbours, in sibling order.
    const order = [...siblings, { id: c.page.id, displayName: me.displayName, kind: me.kind }].sort(
      compareSiblings,
    );
    for (let i = 0; i < targets.length; i++) {
      const t = targets[i]!;
      if (t.kind !== 'resource' || !t.placement || t.placement.parentId !== index.id) continue;
      const at = order.findIndex((o) => o.id === t.resourceId);
      if (at < 0) continue;
      targets[i] = {
        ...t,
        placement: {
          parentId: index.id,
          after: at > 0 ? order[at - 1]!.id : null,
          before: at + 1 < order.length ? order[at + 1]!.id : null,
        },
      };
    }
    // v3 F3b (ADR 0052): the pages made beside the moved page (the new index itself, in the moved page's old parent)
    // stand beside whatever was on the moved page's other side once it has gone: their expected neighbours are worked
    // out again from the old parent's order (its pages as the tree has them, the new ones in their planned places).
    const oldParent = node?.parentId ?? null;
    if (oldParent) {
      const list = ctx.tree.children(ctx.projectId, oldParent).data.map((x) => x.id);
      for (const p of created) {
        const w = placement.get(p.id);
        if (!w || w.parentId !== oldParent) continue;
        const ia = w.after ? list.indexOf(w.after) : -1;
        const ib = w.before ? list.indexOf(w.before) : -1;
        list.splice(ia >= 0 ? ia + 1 : ib >= 0 ? ib : w.after ? list.length : 0, 0, p.id);
      }
      const remaining = list.filter((id) => id !== c.page.id);
      for (let i = 0; i < targets.length; i++) {
        const t = targets[i]!;
        if (t.kind !== 'resource' || !t.placement || t.placement.parentId !== oldParent) continue;
        if (t.placement.after !== c.page.id && t.placement.before !== c.page.id) continue;
        const at = remaining.indexOf(t.resourceId);
        if (at < 0) continue;
        targets[i] = {
          ...t,
          placement: {
            parentId: oldParent,
            after: at > 0 ? remaining[at - 1]! : null,
            before: at + 1 < remaining.length ? remaining[at + 1]! : null,
          },
        };
      }
    }
    operations.push({
      tool,
      pack: pack.id,
      page: { id: c.page.id, name: c.page.rawName },
      pageParts: [`moved under ${c.toName} (id, name, documents, facts, links and text kept)`],
      summaryLabel: `${c.page.rawName}: moved from ${node?.parentId ? (ctx.tree.node(ctx.projectId, node.parentId).data?.rawName ?? '?') : '?'} under ${c.toName}`,
    });
  }

  // 7. Last Major Revision, dated when the job runs: every page made; an existing page as the rule or the caller says.
  const lmrStepOf = new Map<string, number>();
  const addLmr = (pageId: string, name: string, after: number[], why: string) => {
    const stepNo = steps.length + 1;
    steps.push({
      op: LMR_STEP,
      params: {
        body: { resourceId: pageId, key: lmrKey, after, page: name.slice(0, 500), why: why.slice(0, 500) },
      },
      followUp: 'lmr_failed',
    });
    labels.push(`${lmrKey} of ${name}`);
    steps.push({
      op: 'updatePropertyRow',
      params: {
        path: { resourceId: pageId, propertyId: pageId, rowId: pageId },
        body: { content: [{ text: 'date of approval' }] },
      },
      decisionFrom: { step: stepNo },
      ifMatchFrom: { step: stepNo, key: 'lmr' },
      followUp: 'lmr_failed',
      judgedInLock: true,
      deferTreeReread: true,
      journalOperation: { tool, pack: pack.id, page: { id: pageId, name }, write: `${lmrKey}: today` },
    });
    labels.push(`${lmrKey} of ${name}: today`);
    lmrStepOf.set(pageId, stepNo);
  };
  const newPages: string[] = [];
  for (const p of created) {
    if (!p.templateKeys?.some((k) => k.trim().toLowerCase() === lmrKey.trim().toLowerCase())) continue;
    const at = createStepOf.get(p.id);
    if (!at) continue;
    addLmr(p.id, p.rawName, [at], 'a page this package makes (always dated)');
    newPages.push(p.rawName);
  }
  // v3 F3b with ADR 0051: each existing page by the owner's rule, or the caller's lastMajorRevision. A page known to
  // have no such row is left out (nothing to set, nothing to say).
  const decisions: LmrDecision[] = [];
  for (const e of edits.values()) {
    if (e.hasRow === false) continue;
    const d = decisionOf(e, lmrCfg, lmrMode);
    decisions.push(d);
    if (d.set) addLmr(e.id, e.name, e.after, d.why);
    // The page's line in the proposal (its first operation's label) says what was decided, and why.
    const first = operations.find((o) => (o.page as { id?: string } | undefined)?.id === e.id);
    if (first) {
      if (Array.isArray(first.pageParts)) (first.pageParts as string[]).push(d.note);
      if (typeof first.summaryLabel === 'string') first.summaryLabel = `${first.summaryLabel}; ${d.note}`;
    }
  }

  // 8. Verify: each new page's own checks (one target per gated field), then everything else gathered above.
  for (const p of created) {
    if (p.kind === 'index') continue;
    const lmr = lmrStepOf.get(p.id);
    for (const k of p.gatedKeys) {
      const v = p.factValues.find((f) => f.key.toLowerCase() === k.toLowerCase())?.value ?? null;
      targets.push(
        pageTarget(`${p.rawName}: ${k}`, p.id, {
          check: 'field',
          property: env.pack.rules.sidebar.property,
          key: k,
          value: v,
        }),
      );
    }
    if (p.templateKeys) {
      targets.push(
        pageTarget(
          `${p.rawName}: sidebar rows`,
          p.id,
          {
            check: 'rows',
            property: env.pack.rules.sidebar.property,
            keys: p.templateKeys,
            values: Object.fromEntries(p.factValues.map((f) => [f.key, f.value])),
            lmrKey,
          },
          lmr ? [{ step: lmr, as: 'lmr' }] : undefined,
        ),
      );
    }
    targets.push(pageTarget(`${p.rawName}: tags`, p.id, { check: 'tags', tags: p.tags ?? [] }));
    const links = p.linkTargets.filter((l) => l.targets.length > 0);
    if (links.length > 0) {
      targets.push(
        pageTarget(`${p.rawName}: links`, p.id, {
          check: 'links',
          collections: links.map((l) => ({
            title: l.title,
            ids: l.targets.map((t: LinkTarget) => t.resourceId),
          })),
        }),
      );
    }
  }
  for (const x of factChecks) {
    const lmr = lmrStepOf.get(x.id);
    // Not dated by this job: its facts plan's own checks (Last Major Revision as it was).
    if (lmr === undefined) {
      targets.push(...x.targets);
      continue;
    }
    // A change of links only plans no rows: the rows are then the page's as read, only Last Major Revision checked.
    const rows =
      x.plan.rowsAfter.length > 0
        ? x.plan.rowsAfter
        : (x.sidebar.find(
            (p) => p.kind === 'keyValue' && keyOf(p.title) === keyOf(env.pack.rules.sidebar.property),
          )?.rows ?? []);
    targets.push(
      pageTarget(
        `${x.name}: sidebar rows`,
        x.id,
        {
          check: 'rows',
          property: env.pack.rules.sidebar.property,
          keys: rows.map((r) => r.key),
          // The planned values (none for a change of links only: rows it did not write are not judged).
          values: Object.fromEntries(
            x.plan.rowsAfter
              .filter((r) => r.key.trim().toLowerCase() !== lmrKey.trim().toLowerCase())
              .map((r) => [r.key, r.content.map((c) => (typeof c.text === 'string' ? c.text : '')).join('')]),
          ),
          lmrKey,
        },
        [{ step: lmr, as: 'lmr' }],
      ),
    );
    const added = x.plan.links.filter((l) => l.added.length > 0);
    if (added.length > 0) {
      targets.push(
        pageTarget(`${x.name}: links`, x.id, {
          check: 'links',
          collections: added.map((l) => ({ title: l.title, ids: l.added.map((a) => a.resourceId) })),
        }),
      );
    }
  }
  steps.push({ op: VERIFY_STEP, params: { body: { targets } } });
  labels.push('verify');
  // v3 F7d (ADR 0077, A4): what each group placed and what it did not (withdrawn, with why; or left out of the approval),
  // worked out from the job's own steps when it runs (the bridge's record; nothing is sent).
  if (plan.art?.report) {
    steps.push({
      op: 'bridge.record',
      params: {
        body: {
          action: 'complete',
          store: PACK_RECORD_STORE,
          record: {
            kind: 'art_groups',
            groups: plan.art.report.map((g) => ({
              key: g.key,
              label: g.label,
              images: g.images.map((im) => ({
                stagedId: im.stagedId,
                name: im.name,
                ...(assetSteps.has(im.stagedId) ? { assetStep: assetSteps.get(im.stagedId) } : {}),
              })),
              moves: g.moves.map((m) => ({
                assetId: m.assetId,
                name: m.name,
                ...(moveStepOf.has(m.assetId) ? { moveStep: moveStepOf.get(m.assetId) } : {}),
              })),
            })),
          },
        },
      },
    });
    labels.push('record what each group placed');
  }
  // R4 B15 (ADR 0080's deferred item): a national subindex the package made, bound as its nation's role once every step
  // before succeeded (the last steps, as create_index's role form records it).
  for (const r of plan.roles ?? []) {
    steps.push(roleBindingStep({ ownerNodeId: r.ownerNodeId, role: r.role, nodeId: r.nodeId }));
    labels.push(`bind ${r.name} as ${r.ownerName}’s ${r.role}`);
    operations.push({
      tool,
      pack: pack.id,
      kind: 'role_binding',
      summaryLabel: `${r.name}: bound as ${r.ownerName}’s ${r.role} (Repository Mappings) once it is made`,
    });
  }

  // The proposal's page-level summary: one operation per new page, in creation order.
  for (const p of created) {
    const facts = p.factValues;
    const parts = [
      `under ${p.parentName}`,
      `from ${p.templateName}`,
      ...(facts.length ? [`${facts.length} facts`] : []),
      ...(p.tags && p.tags.length ? [`tags ${p.tags.join(', ')}`] : p.kind === 'index' ? ['no tags'] : []),
      ...(p.blocks ? [`text (${p.blocks.length} blocks)`] : []),
      ...(p.images.length ? [`${p.images.length} image${p.images.length === 1 ? '' : 's'}`] : []),
      ...(p.notes ?? []),
    ];
    operations.unshift({
      tool,
      pack: pack.id,
      page: { id: p.id, name: p.rawName },
      isNew: true,
      pageParts: parts,
      summaryLabel: `New page ${p.rawName} under ${p.parentName}: ${parts.slice(1).join(', ')}`,
      templateId: p.templateId,
      role: p.role,
      facts: facts.map((f) => ({ key: f.key, value: f.value })),
      tags: p.tags ?? [],
      links: p.linkTargets.map((l) => ({ title: l.title, added: l.targets.map((t) => t.name) })),
      ...(p.markdown ? { markdown: p.markdown.slice(0, 20_000) } : {}),
    });
  }
  operations.reverse();

  const writes = steps.filter((s) => !s.op.startsWith('bridge.') && !s.op.startsWith('upload_image.')).length;
  const created0 = createMarker(tool, [
    ...created.filter((p) => p.status).map((p) => ({ id: p.id, to: p.status! })),
    ...created.filter((p) => p.kind === 'index').map((p) => ({ id: p.id, to: null })),
  ]);
  // v3 F3b (ADR 0052): a package that moves an Authoritative page (promoteNation) is a canonical proposal, as always.
  const marker: ReturnType<typeof createMarker> = plan.canonical
    ? {
        tool,
        canonical: true,
        reason: created0?.canonical
          ? `${created0.reason ?? ''}; ${plan.canonical.reason}`
          : plan.canonical.reason,
        pages: created0?.pages ?? [],
      }
    : created0;
  const summary = `${tool}: ${plan.mode === 'new' ? '' : 'extend '}${plan.subject} (${plan.status === 'working' ? 'Working' : 'Authoritative'}): ${created.length} new page${created.length === 1 ? '' : 's'}${plan.images.length ? `, ${plan.images.length} image${plan.images.length === 1 ? '' : 's'}` : ''}${plan.existing.length ? `, ${plan.existing.length} change${plan.existing.length === 1 ? '' : 's'} to existing pages` : ''}${plan.summaryNote ? `; ${plan.summaryNote}` : ''}`;
  return {
    ok: true,
    value: {
      steps,
      labels,
      operations,
      summary,
      writes,
      assetSteps,
      placement,
      marker,
      lmr: { mode: lmrMode, newPages, existing: decisions },
    },
  };
}

function pageTarget(
  label: string,
  resourceId: string,
  input: Obj,
  inputFrom?: { step: number; as: string }[],
): VerifyTarget {
  return {
    kind: 'registered',
    label: label.slice(0, 300),
    checker: PACK_CHECKS.page,
    resourceId,
    input: { ...input, resourceId },
    ...(inputFrom ? { inputFrom } : {}),
  };
}

/** The journal of a create step names the pack (so the Last Major Revision rule and the journal know it). */
function withPack(s: StepSpec, packId: string): StepSpec {
  if (!s.journalOperation) return s;
  return { ...s, journalOperation: { ...s.journalOperation, pack: packId } };
}

export function packFail(env: PlanEnv, code: string, message: string) {
  return { ok: false as const, result: errorResult({ code, message }, env.pd) };
}

/** A paragraph of `text` (for the Last Major Revision evidence of a phrase replaced). */
function para(text: string): LkBlock {
  return { id: 'x', kind: 'paragraph', content: [{ text }] };
}

/**
 * v3 F7.1 (ADR 0072): the write of one `core_text` change: the page's document, filled inside the lock by
 * `pack.core_text` on the document as it is then (the split runs it after its own verification).
 */
export function coreTextStep(
  c: Extract<PackPlan['existing'][number], { kind: 'core_text' }>,
  journalOperation: Record<string, unknown>,
): StepSpec {
  const input: CoreTextInput = {
    role: c.role,
    subject: c.subject,
    ...(c.names ? { names: c.names } : {}),
    ...(c.others ? { others: c.others } : {}),
    reword: [...new Set(c.replacements.map((r) => r.blockId))],
    expect: c.replacements.map((r) => ({ blockId: r.blockId, before: r.before, after: r.after })),
    remove: c.remove,
    section: c.section,
    boundaries: c.boundaries,
    ...(coreImagesChecked(c) ? { artCheck: { label: coreImagesLabel(c), page: c.artPage.rawName } } : {}),
  };
  return {
    op: 'replaceDocumentBlocks',
    params: { path: { resourceId: c.page.id, documentId: c.documentId }, body: { blocks: [...c.append] } },
    fill: { filler: PACK_CORE_FILLER, input },
    judgedInLock: true,
    verifyAfterWrite: true,
    journalOperation,
  };
}

type CoreTextChange = Extract<PackPlan['existing'][number], { kind: 'core_text' }>;

/** R4 (A1-07): whether a Core's text change removes images an existing Art page holds (read again in the job). */
function coreImagesChecked(
  c: CoreTextChange,
): c is CoreTextChange & { artPage: NonNullable<CoreTextChange['artPage']> } {
  return c.role === 'core' && c.remove.length > 0 && c.artPage !== undefined;
}

const coreImagesLabel = (c: CoreTextChange & { artPage: { rawName: string } }) =>
  `${c.artPage.rawName}: images`;

/**
 * R4 (A1-07, ADR 0072 D3): the check that runs just before a Core's `core_text` write which removes images an existing
 * Art page holds: that page's images read inside the job (`pack.core_images`), so the Core's filler keeps any planned
 * removal whose file the Art page no longer holds. Null when the change removes none (or the Art page is new: the same
 * job writes it just before). The check carries the Core's id, so it goes with the Core's item.
 */
export function coreImagesCheckStep(c: CoreTextChange): StepSpec | null {
  if (!coreImagesChecked(c)) return null;
  const check: ExpectCheck = {
    label: coreImagesLabel(c),
    kind: 'registered',
    checker: PACK_CHECKS.coreImages,
    resourceId: c.page.id,
    input: {
      resourceId: c.artPage.id,
      documentId: c.artPage.documentId,
      remove: c.remove.map((r) => ({ blockId: r.blockId, url: r.url })),
    },
  };
  return { op: 'bridge.expect', params: { body: { checks: [check] } } };
}

/**
 * v3 F7c (ADR 0075, Z4): the blocks that show a not-yet-staged archive image (its label heading, its image block and its
 * interpretation, as `withImages` lays them out), left out of the page if the image is withdrawn when the job runs.
 */
function dropOf(im: PlannedImage, blocks: readonly LkBlock[], always = false): { drop?: string[] } {
  // v3 F7d (ADR 0077, A3, A4): in a groups call every image can be left out (withdrawn, or its group not approved).
  if (!im.pending && !always) return {};
  const all = blocks as readonly { id?: unknown; kind?: unknown; url?: unknown }[];
  const at = all.findIndex((b) => b.kind === 'image' && b.url === im.placeholder);
  if (at < 0) return {};
  const ids: string[] = [];
  const add = (b: { id?: unknown } | undefined) => {
    if (b && typeof b.id === 'string') ids.push(b.id);
  };
  if (all[at - 1]?.kind === 'heading') add(all[at - 1]);
  add(all[at]);
  for (let k = at + 1; k < all.length && all[k]!.kind !== 'heading' && all[k]!.kind !== 'image'; k++)
    add(all[k]);
  return ids.length > 0 ? { drop: ids } : {};
}
