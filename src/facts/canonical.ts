/**
 * The protected canonical facts guard (v2 C2a, ADR 0032; PLAN-v2 10.3 as refined by the owner). Canon never changes
 * without the owner's explicit canonical approval, by any route.
 *
 * `assessFactChange(rules, before, after)` is THE shared function (pure, no reads): given a page's facts before and
 * after a change, it lists every protected change the rules forbid without canonical approval. set_facts uses it for
 * its dry run; C2b's creation tools call it for a new page (`before` empty) before they write; and the engine's write
 * guard below uses it on EVERY write path.
 *
 * `CanonicalGuard` is the engine's write guard (src/jobs/write-guard.ts):
 * - at entry (every `run` / `submit`: set_facts, `lk_api_write`, `lk_api_batch`, every `lk_op_*`, an approved
 *   proposal's batch, and C2b's tools, whatever they submit), it simulates the request's sidebar writes in order on the
 *   page's sidebar as it is now and compares the facts after each write with those before it. A protected change
 *   becomes a proposal flagged `requiresCanonicalApproval`, whatever the caller's scope; an approved batch that carries
 *   one without the owner's canonical approval is refused, so nothing is written; the system principal is refused.
 * - inside the lock, before each sidebar write is sent, it checks again on what is there now. A versioned row write
 *   sent with an `If-Match` the bridge did not read in the lock is left to LegendKeeper's version check, which refuses
 *   it if the row changed since the entry check read it.
 */
import { isCanonicalApproval } from '../policy/approval.js';
import { isBlockIdSweepRequest } from '../blockids/guard.js';
import { CanonicalApprovalRequiredError, LkOperationError, type JobEngine } from '../jobs/index.js';
import type {
  WriteGuard,
  WriteGuardEntry,
  WriteGuardInLock,
  WriteGuardVerdict,
} from '../jobs/write-guard.js';
import { SYSTEM_PRINCIPAL, type OpParams } from '../jobs/types.js';
import { canonAccepted, ownerForcedProposal } from '../jobs/write-guard.js';
import { classifyName } from '../tree/classify.js';
import type { RestoreSet } from '../lifecycle/deleted.js';
import { canonConfigFrom, factKey, factValueKey, type CanonicalRule } from './rules.js';
import {
  isTemplateDefault,
  templateDefaultsOf,
  type TemplateDefaults,
  type TemplateOfPage,
} from './template-defaults.js';
import {
  SIDEBAR_WRITE_OPS,
  applySidebarWrite,
  factRows,
  rowsFrom,
  sidebarFrom,
  valueSignature,
  valueText,
  type Sidebar,
  type SidebarProperty,
  type SidebarRow,
} from './sidebar.js';

/** One protected change: which rule, which fact, and its values before and after. */
export interface ProtectedChange {
  readonly ruleId: string;
  readonly key: string;
  /**
   * `to`: set TO a protected value; `from`: changed FROM one; `change`: an existing non-empty value changed; `delete`
   * (v2 C2b): a page holding a protected value is deleted.
   */
  readonly direction: 'to' | 'from' | 'change' | 'delete';
  /** The protected value (`to` / `from`). */
  readonly value?: string;
  readonly before: readonly string[];
  readonly after: readonly string[];
  /** The page, when known. */
  readonly resourceId?: string;
  readonly page?: string;
  /** The operation of the request that makes it (0-based), when known. */
  readonly stepIndex?: number;
  /** One plain sentence. */
  readonly text: string;
}

/** A fact as the rules see it: its key and value. */
export interface FactValue {
  readonly key: string;
  readonly content: readonly Record<string, unknown>[];
}

const shown = (l: readonly string[]) => (l.length === 0 ? '(nothing)' : l.map((v) => `“${v}”`).join(', '));
const hasMention = (content: readonly Record<string, unknown>[]) =>
  content.some((r) => typeof r.mention === 'object' && r.mention !== null);

/**
 * The protected changes between a page's facts `before` and `after` (pure; the shared function with a clear contract).
 * Facts are every key-value row of the sidebar; a key may occur more than once and every occurrence counts.
 * - `value` rule: protected if the number of rows holding one of its values (without case) changes.
 * - `change` rule: protected if the fact had a non-empty value before and its non-empty values after differ (as a
 *   multiset of value signatures: text and mentioned pages; marks do not count). Setting a fact that was empty or
 *   absent is allowed. R4.1 (ADR 0066 amendment 1): so is replacing a value IDENTICAL to the page's template default
 *   for that fact (`defaults`, src/facts/template-defaults.ts): a first fill, not a change of an existing value. A
 *   value that differs from the default in any way is existing, and stays protected; `value` rules ignore defaults.
 */
export function assessFactChange(
  rules: readonly CanonicalRule[],
  before: readonly FactValue[],
  after: readonly FactValue[],
  defaults?: TemplateDefaults | null,
): ProtectedChange[] {
  const out: ProtectedChange[] = [];
  for (const rule of rules) {
    // Judged when a page or document is deleted (assessDelete, assessDeleteDocument), not on a fact change.
    // C2d: `statusTags` is the lifecycle guard's (src/lifecycle/guard.ts), judged on tags, never on facts.
    if (
      rule.kind === 'delete' ||
      rule.kind === 'deleteKind' ||
      rule.kind === 'deleteDocument' ||
      rule.kind === 'statusTags'
    )
      continue;
    const k = factKey(rule.key);
    const b = before.filter((f) => factKey(f.key) === k);
    const a = after.filter((f) => factKey(f.key) === k);
    const bt = b.map((f) => valueText(f.content)).filter((t) => t !== '');
    const at = a.map((f) => valueText(f.content)).filter((t) => t !== '');
    if (rule.kind === 'value') {
      // CR-2026-11 (CR-11): a page mention shows the mentioned page's name, which LegendKeeper fills in itself (a run's
      // `name` is read-only, and a mention without a label shows it) and which changes when that page is renamed. The
      // bridge cannot judge it, so a new mention in a protected fact is a protected change.
      const had = new Set(b.map((f) => valueSignature(f.content)));
      if (a.some((f) => hasMention(f.content) && !had.has(valueSignature(f.content)))) {
        out.push({
          ruleId: rule.id,
          key: rule.key,
          direction: 'to',
          value: '(a page mention)',
          before: bt,
          after: at,
          text: `${rule.key} would be set to a page mention, which shows that page’s name (write ${rule.key} as plain text)`,
        });
        continue;
      }
      for (const v of rule.values) {
        const vk = factValueKey(v);
        const nb = bt.filter((t) => factValueKey(t) === vk).length;
        const na = at.filter((t) => factValueKey(t) === vk).length;
        if (na > nb) {
          out.push({
            ruleId: rule.id,
            key: rule.key,
            direction: 'to',
            value: v,
            before: bt,
            after: at,
            text: `${rule.key} would be set to ${v} (it is ${shown(bt)})`,
          });
        } else if (na < nb) {
          out.push({
            ruleId: rule.id,
            key: rule.key,
            direction: 'from',
            value: v,
            before: bt,
            after: at,
            text: `${rule.key} would change from ${v} to ${shown(at)}`,
          });
        } else if (na > 0) {
          // v2 E4 (RV2-3): the fold reads a look-alike ("Authoritаtive", a Cyrillic а) as the protected value, so
          // it catches a disguised value being set; but the genuine spelling swapped for a disguise folds the same. The
          // same count with other exact spellings is a protected change too.
          const exact = (l: readonly string[]) =>
            l
              .filter((t) => factValueKey(t) === vk)
              .map((t) => t.trim())
              .sort()
              .join('\u0000');
          if (exact(bt) !== exact(at))
            out.push({
              ruleId: rule.id,
              key: rule.key,
              direction: 'from',
              value: v,
              before: bt,
              after: at,
              text: `${rule.key} would change from ${v} to a look-alike spelling (${shown(at)})`,
            });
        }
      }
      continue;
    }
    // R4.1: a template default counts as empty, before and after (a placeholder is no value of the page's own).
    const filled = (f: FactValue) =>
      valueText(f.content) !== '' && !isTemplateDefault(defaults, f.key, f.content);
    const sb = b.filter(filled).map((f) => valueSignature(f.content));
    if (sb.length === 0) continue; // empty, absent or the template's default before: setting it is allowed
    const sa = a.filter(filled).map((f) => valueSignature(f.content));
    if ([...sb].sort().join('\u0000') !== [...sa].sort().join('\u0000')) {
      out.push({
        ruleId: rule.id,
        key: rule.key,
        direction: 'change',
        before: bt,
        after: at,
        text: `${rule.key} would change from ${shown(bt)} to ${shown(at)}`,
      });
    }
  }
  return out;
}

/**
 * v2 C2b: what deleting a page holding these facts would remove that the `delete` rules protect (pure). `page` names
 * it in the sentence.
 */
export function assessDelete(
  rules: readonly CanonicalRule[],
  facts: readonly FactValue[],
  page: string,
  /** v2 C2c: the page's kind by its name's prefix, for `deleteKind` rules (unknown: null, which no rule names). */
  pageKind: string | null = null,
): ProtectedChange[] {
  const out: ProtectedChange[] = [];
  for (const rule of rules) {
    if (rule.kind === 'deleteKind') {
      if (pageKind === null || !(rule.kinds as readonly string[]).includes(pageKind)) continue;
      const label = `[${pageKind.toUpperCase()}]`;
      out.push({
        ruleId: rule.id,
        key: 'prefix',
        direction: 'delete',
        value: label,
        before: [label],
        after: [],
        page,
        text: `deleting “${page}”, a ${label} page`,
      });
      continue;
    }
    if (rule.kind !== 'delete') continue;
    const k = factKey(rule.key);
    const held = facts
      .filter((f) => factKey(f.key) === k)
      .map((f) => valueText(f.content))
      .filter((t) => t !== '');
    for (const v of rule.values) {
      if (!held.some((t) => factValueKey(t) === factValueKey(v))) continue;
      out.push({
        ruleId: rule.id,
        key: rule.key,
        direction: 'delete',
        value: v,
        before: held,
        after: [],
        page,
        text: `deleting “${page}”, whose ${rule.key} is ${v}`,
      });
    }
  }
  return out;
}

/**
 * v2 C2c (ADR 0035): what deleting a document of type `docType` from a page holding these facts would remove that the
 * `deleteDocument` rules protect (pure).
 */
export function assessDeleteDocument(
  rules: readonly CanonicalRule[],
  facts: readonly FactValue[],
  page: string,
  docType: string | null,
  docName: string,
): ProtectedChange[] {
  const out: ProtectedChange[] = [];
  for (const rule of rules) {
    if (rule.kind !== 'deleteDocument') continue;
    // A document whose type cannot be told counts as one of the protected types (the safe side).
    if (docType !== null && !rule.documentTypes.includes(docType)) continue;
    const k = factKey(rule.key);
    const held = facts
      .filter((f) => factKey(f.key) === k)
      .map((f) => valueText(f.content))
      .filter((t) => t !== '');
    for (const v of rule.values) {
      if (!held.some((t) => factValueKey(t) === factValueKey(v))) continue;
      out.push({
        ruleId: rule.id,
        key: rule.key,
        direction: 'delete',
        value: v,
        before: held,
        after: [],
        page,
        text: `deleting the ${docType ?? 'unknown-type'} document “${docName}” of “${page}”, whose ${rule.key} is ${v}`,
      });
    }
  }
  return out;
}

/** The reason line for a list of protected changes. */
export function canonicalReason(changes: readonly ProtectedChange[]): string {
  const parts = changes.slice(0, 5).map((c) => `${c.page ? `${c.page}: ` : ''}${c.text}`);
  return (
    `this makes a protected canonical change (${parts.join('; ')}${changes.length > 5 ? `; and ${changes.length - 5} more` : ''}), ` +
    'which needs the owner’s canonical approval'
  );
}

/**
 * ADR 0057 decision 5 (17 November 2026): renaming an Authoritative page is a canonical change, whatever the new name
 * (keeping its `[BSRC]` prefix included; dropping it is also the lifecycle guard's, R2-12). A page is Authoritative by
 * its `[BSRC]` prefix or by a Status the rules protect as Authoritative. A Working or Archived page's rename is not
 * judged here (the renames-and-moves rail still applies when it is on). Pure.
 */
export function assessRename(
  rules: readonly CanonicalRule[],
  facts: readonly FactValue[],
  from: string,
  to: string,
): ProtectedChange | null {
  if (from === to) return null;
  const authoritative =
    kindOfName(from) === 'bsrc' ||
    authoritativeKeys(rules).some(({ key, values }) =>
      facts.some(
        (f) =>
          factKey(f.key) === key &&
          values.some((v) => factValueKey(valueText(f.content)) === factValueKey(v)),
      ),
    );
  if (!authoritative) return null;
  return {
    ruleId: 'rename-authoritative',
    key: 'name',
    direction: 'change',
    before: [from],
    after: [to],
    page: from,
    text: `renaming “${from}”, an Authoritative page, to “${to}”`,
  };
}

/** The facts (and their values) that make a page Authoritative: the rules' Status Authoritative, else the default. */
function authoritativeKeys(rules: readonly CanonicalRule[]): { key: string; values: string[] }[] {
  const out = rules
    .filter(
      (r): r is Extract<CanonicalRule, { values: readonly string[] }> =>
        (r.kind === 'value' || r.kind === 'delete') &&
        r.values.some((v) => factValueKey(v) === factValueKey('Authoritative')),
    )
    .map((r) => ({
      key: factKey(r.key),
      values: r.values.filter((v) => factValueKey(v) === factValueKey('Authoritative')),
    }));
  return out.length > 0 ? out : [{ key: factKey('Status'), values: ['Authoritative'] }];
}

const rowsOf = (sidebar: Sidebar): FactValue[] =>
  factRows(sidebar).map((r) => ({ key: r.key, content: r.content }));

export interface CanonicalGuardDeps {
  /** A project's settings (its `canonicalRules`). */
  readonly settings: (projectId: string) => Readonly<Record<string, unknown>> | undefined;
  /** Governed reads for the guard's own checks (the engine's `internalRead`). */
  readonly engine: Pick<JobEngine, 'internalRead'>;
  /** A page's name (for the reasons), from the repository tree. */
  readonly pageName?: (projectId: string, resourceId: string) => string | null;
  /**
   * v2 C2b: the pages under a page, from the repository tree (not the page itself), for a cascade delete. Undefined or
   * null: they cannot be listed, and a cascade counts as unchecked (so it needs canonical approval).
   */
  readonly descendants?: (projectId: string, resourceId: string) => readonly string[] | null;
  /**
   * v2 C2c: a page's kind by its name's prefix (`bsrc`, `bwrk`, `barc`, …), from the repository tree; null when the tree
   * does not hold it (the guard then reads the page's name).
   */
  readonly pageKind?: (projectId: string, resourceId: string) => string | null;
  /** v2 C2c: a document's type and name, from the repository tree; null when the tree does not know it. */
  readonly documentInfo?: (
    projectId: string,
    resourceId: string,
    documentId: string,
  ) => { readonly type: string | null; readonly name: string | null } | null;
  /**
   * v3 F2 (ADR 0049 decision 5): the sidebar rows a deleted page comes back with (`restoreResource`), from the newest
   * snapshot holding it, with its name; judged as a new page's facts (an Authoritative page comes back only with the
   * owner's canonical approval). Null when no snapshot holds it.
   */
  readonly restoredPage?: (
    projectId: string,
    resourceId: string,
  ) => Promise<{
    readonly name: string;
    readonly rows: readonly { readonly key: string; readonly content: readonly Record<string, unknown>[] }[];
  } | null>;
  /**
   * CR-2026-11-R2 (R2-10): the pages a restore of a page may bring back WITH it (LegendKeeper restores every page deleted by
   * the same delete), from the bridge's records (src/lifecycle/deleted.ts). Each is judged as a new page's facts; when
   * they cannot be known, the restore needs canonical approval. Absent: only the page itself is judged.
   */
  readonly restoreSet?: (projectId: string, resourceId: string) => Promise<RestoreSet>;
  /**
   * R4.1 (ADR 0066 amendment 1): the template a page was made from, when the bridge can tell (inside the lock, the
   * writing job's own copy of the page; else a narrative page's template by its kind); its sidebar's values are the
   * page's template defaults, which a write may replace as a first fill. Absent: only the request's own copies count.
   */
  readonly templateOf?: TemplateOfPage;
}

/**
 * CR-2026-11 (CR-09, CR-10): operations that can put pages under another page. A cascade delete, or a template copied
 * with its children, in the same request as one of them cannot be judged from a listing made at entry.
 */
const RESHAPING_OPS: ReadonlySet<string> = new Set([
  'moveResource',
  'restoreResource',
  'createResource',
  'createManyResources',
  'createResourceFromTemplate',
  'saveResourceAsTemplate',
]);

/** v2 C2b: at most this many pages of a cascade are read at entry; any beyond count as unchecked (protected). */
export const CASCADE_READ_LIMIT = 100;

/** Keys the rules protect, for the in-lock shortcut ("can this write touch a protected fact at all?"). */
function protectsAny(rules: readonly CanonicalRule[], rows: readonly SidebarRow[]): boolean {
  const keys = new Set(
    rules.flatMap((r) => (r.kind === 'value' || r.kind === 'change' ? [factKey(r.key)] : [])),
  );
  return rows.some((r) => keys.has(factKey(r.key)));
}

/** The engine's write guard for the protected canonical facts. */
export class CanonicalGuard implements WriteGuard {
  constructor(private readonly d: CanonicalGuardDeps) {}

  private rules(projectId: string): readonly CanonicalRule[] {
    return canonConfigFrom(this.d.settings(projectId)).active;
  }

  async entry(input: WriteGuardEntry): Promise<WriteGuardVerdict> {
    // v3 F3.5 (ADR 0056 decision 6): the block-id sweep's own jobs (system principal, maintenance origin, nothing but
    // assignBlockIds and the bridge's checks) change no content, so they pass on Authoritative pages. Narrow and
    // explicit: anything else, an agent's assignBlockIds through lk_api_write included, is judged below as before.
    if (isBlockIdSweepRequest(input)) return { decision: 'allow' };
    const rules = this.rules(input.project);
    if (rules.length === 0) return { decision: 'allow' };
    const guarded = input.items
      .map((it, i) => ({ ...it, i }))
      // v3 F2 (ADR 0049): the Last Major Revision write is not a protected fact; its row and date are bound when the job
      // runs, and the guard judges it then, inside the lock, like any row write.
      .filter((it) => it.options.decisionFrom === undefined)
      .filter(
        (it) =>
          SIDEBAR_WRITE_OPS.has(it.op) ||
          it.op === 'createResourceFromTemplate' ||
          it.op === 'saveResourceAsTemplate' ||
          (it.op === 'deleteResource' && rules.some((r) => r.kind === 'delete' || r.kind === 'deleteKind')) ||
          (it.op === 'deleteDocument' && rules.some((r) => r.kind === 'deleteDocument')) ||
          // ADR 0057 decision 5: a rename (a lifecycle tool's included: those are canonical proposals already).
          (it.op === 'updateResource' && renames(it.params)),
      );
    const restores =
      (this.d.restoredPage !== undefined || this.d.restoreSet !== undefined) &&
      input.items.some((it) => it.op === 'restoreResource');
    if (!restores && !guarded.some((it) => it.op !== 'saveResourceAsTemplate')) return { decision: 'allow' };
    const priority = input.origin.approval !== undefined ? 'P0' : 'P1';
    const changes: ProtectedChange[] = [];
    const unchecked: { i: number; why: string }[] = [];
    // CR-2026-11 (CR-08): the steps of an `onError: continue` batch may fail one by one while the rest still run, so
    // each write is judged on the page as it is now as well as on the request's simulation (which assumes every step
    // before it succeeded, and seeds a template copy's id with the template's sidebar).
    const each = input.jobKind === 'batch_ops' && input.onError === 'continue';
    // CR-2026-11 (CR-09, CR-10): pages that a move, restore or create earlier in the same request may put under a page
    // the request deletes with a cascade, or under a template it copies with its children, cannot be listed at entry.
    const reshapes = (i: number) => input.items.some((x, j) => j !== i && RESHAPING_OPS.has(x.op));
    const live = new Map<string, SidebarProperty[] | null>();
    const readLive = async (resourceId: string): Promise<SidebarProperty[] | null> => {
      if (live.has(resourceId)) return live.get(resourceId)!;
      const pre = input.prefetched?.find(
        (p) => (p.op === 'listProperties' || p.op === 'getResource') && p.path.resourceId === resourceId,
      );
      let sb: SidebarProperty[] | null;
      if (pre) sb = sidebarFrom(pre.body);
      else {
        try {
          sb = sidebarFrom(
            await this.d.engine.internalRead(
              input.project,
              'listProperties',
              { path: { resourceId } },
              { priority, notFoundIsAnswer: true },
            ),
          );
        } catch (e) {
          // Not there: LegendKeeper refuses the write itself (404), so there is nothing to protect.
          if (e instanceof LkOperationError && e.lk.status === 404) {
            live.set(resourceId, []);
            return [];
          }
          sb = null;
          unchecked.push({
            i: -1,
            why: `the sidebar of ${resourceId} could not be read (${e instanceof Error ? e.message : String(e)})`,
          });
        }
      }
      live.set(resourceId, sb);
      return sb;
    };
    const sidebars = new Map<string, SidebarProperty[] | null>();
    const read = async (resourceId: string): Promise<SidebarProperty[] | null> => {
      if (sidebars.has(resourceId)) return sidebars.get(resourceId)!;
      const sb = await readLive(resourceId);
      sidebars.set(resourceId, sb);
      return sb;
    };
    // R4.1 (ADR 0066 amendment 1): the template each page was made from (this request's own copies first), and its
    // defaults, read only when a write would otherwise be a protected change.
    const copiedFrom = new Map<string, string>();
    const defaultsOf = new Map<string, TemplateDefaults | null>();
    const defaultsFor = async (resourceId: string): Promise<TemplateDefaults | null> => {
      if (defaultsOf.has(resourceId)) return defaultsOf.get(resourceId)!;
      const tid = copiedFrom.get(resourceId) ?? this.templateOf(input.project, resourceId);
      const d = tid ? templateDefaultsOf(await read(tid)) : null;
      defaultsOf.set(resourceId, d);
      return d;
    };
    const factChanges = async (
      resourceId: string,
      before: SidebarProperty[],
      after: SidebarProperty[],
    ): Promise<ProtectedChange[]> => {
      const found = assessFactChange(rules, rowsOf(before), rowsOf(after));
      // Only a `change` rule reads defaults: no template read for anything else.
      if (!found.some((c) => c.direction === 'change')) return found;
      return assessFactChange(rules, rowsOf(before), rowsOf(after), await defaultsFor(resourceId));
    };
    // v3 F2 (ADR 0049 decision 5): a deleted page restored comes back with its sidebar, judged as a new page's facts.
    for (const it of input.items.map((x, i) => ({ ...x, i }))) {
      if (it.op !== 'restoreResource') continue;
      const rid = it.params.path?.resourceId;
      if (!rid) continue;
      const back = this.d.restoredPage
        ? await this.d.restoredPage(input.project, rid).catch(() => null)
        : null;
      if (back) {
        const rows: SidebarRow[] = back.rows.map((r) => ({ id: null, key: r.key, content: r.content }));
        for (const c of assessFactChange(rules, [], rows))
          changes.push({
            ...c,
            stepIndex: it.i,
            resourceId: rid,
            page: `${back.name} (restored from a snapshot)`,
          });
      }
      // CR-2026-11-R2 (R2-10): LegendKeeper restores every page deleted by the same delete with it; each of them is judged
      // as a new page's facts too (as CR-09 judges every page of a cascade delete).
      if (this.d.restoreSet) {
        if (reshapes(it.i))
          unchecked.push({
            i: it.i,
            why: 'a restore in a request that also moves, creates or restores pages, so what it brings back cannot be told',
          });
        const found = await this.restoredWith(input.project, rid, back?.name ?? rid, async (id) => {
          try {
            await this.d.engine.internalRead(
              input.project,
              'getResource',
              { path: { resourceId: id } },
              { priority, notFoundIsAnswer: true },
            );
            return false;
          } catch {
            return true; // gone (404), or it cannot be told: judged as coming back
          }
        });
        changes.push(...found.changes.map((c) => ({ ...c, stepIndex: it.i })));
        unchecked.push(...found.unchecked.map((why) => ({ i: it.i, why })));
      }
    }
    for (const it of guarded) {
      if (it.op === 'saveResourceAsTemplate') {
        // CR-2026-11 (CR-17): a template saved from a page in the same request carries that page's sidebar, so a copy
        // of it later in the request is judged on it.
        const src = it.params.path?.resourceId;
        const tid = (it.params.body as { id?: unknown } | undefined)?.id;
        if (src && typeof tid === 'string') sidebars.set(tid, await read(src));
        continue;
      }
      if (it.op === 'createResourceFromTemplate') {
        const body = (it.params.body ?? {}) as {
          templateId?: unknown;
          id?: unknown;
          name?: unknown;
          includeChildren?: unknown;
        };
        const templateId = typeof body.templateId === 'string' ? body.templateId : null;
        if (!templateId) continue;
        const template = await read(templateId);
        if (!template) {
          unchecked.push({ i: it.i, why: `the template ${templateId} could not be read` });
          continue;
        }
        for (const c of assessFactChange(rules, [], rowsOf(template))) {
          changes.push({
            ...c,
            stepIndex: it.i,
            ...(typeof body.id === 'string' ? { resourceId: body.id } : {}),
            page:
              typeof body.name === 'string'
                ? `${body.name} (new, from a template)`
                : 'a new page from a template',
          });
        }
        // CR-2026-11 (CR-10): with its children, LegendKeeper copies every page under the template too, each with its
        // sidebar: each is judged as a new page.
        if (body.includeChildren === true) {
          if (reshapes(it.i)) {
            unchecked.push({
              i: it.i,
              why: 'the template is copied with its children, and the same request moves, restores or creates pages, which may change what is under it',
            });
          }
          const below = await this.listDescendants(input.project, templateId, priority);
          if (below === null) {
            unchecked.push({
              i: it.i,
              why: `the pages under the template ${templateId} could not be listed`,
            });
          } else {
            if (below.length > CASCADE_READ_LIMIT) {
              unchecked.push({
                i: it.i,
                why: `the template has ${below.length} pages under it, more than the ${CASCADE_READ_LIMIT} the guard reads`,
              });
            }
            for (const d of below.slice(0, CASCADE_READ_LIMIT)) {
              const sb = await readLive(d.id);
              if (!sb) {
                unchecked.push({
                  i: it.i,
                  why: `the sidebar of ${d.id} (under the template) could not be read`,
                });
                continue;
              }
              for (const c of assessFactChange(rules, [], rowsOf(sb)))
                changes.push({
                  ...c,
                  stepIndex: it.i,
                  page: `${d.name ?? d.id} (new, copied with the template)`,
                });
            }
          }
        }
        // v2 C2b: the new page starts as a copy of its template, so the facts the same request writes to it (with the
        // template's ids, bound to the copy's in the job) are judged on that copy; R4.1: its values are the page's
        // template defaults.
        if (typeof body.id === 'string') {
          sidebars.set(body.id, template);
          copiedFrom.set(body.id, templateId);
        }
        continue;
      }
      if (it.op === 'deleteResource') {
        const rid = it.params.path?.resourceId;
        if (!rid) continue;
        const cascade = it.params.query?.cascade === true || it.params.query?.cascade === 'true';
        const pages: { id: string; name: string | null }[] = [{ id: rid, name: null }];
        if (cascade) {
          // CR-2026-11 (CR-09): the subtree as LegendKeeper holds it now (the repository tree may not have seen pages
          // added or moved under it in the app), and none of it may change earlier in the same request.
          if (reshapes(it.i)) {
            unchecked.push({
              i: it.i,
              why: 'a cascade delete in a request that also moves, restores or creates pages, which may put pages under it first',
            });
          }
          const below = await this.listDescendants(input.project, rid, priority);
          if (below === null) {
            unchecked.push({ i: it.i, why: `the pages under ${rid} could not be listed` });
          } else {
            pages.push(...below.slice(0, CASCADE_READ_LIMIT));
            if (below.length > CASCADE_READ_LIMIT) {
              unchecked.push({
                i: it.i,
                why: `the cascade holds ${below.length + 1} pages, more than the ${CASCADE_READ_LIMIT + 1} the guard reads`,
              });
            }
          }
        }
        const byKind = rules.some((r) => r.kind === 'deleteKind');
        for (const p of pages) {
          const id = p.id;
          const name = p.name ?? this.d.pageName?.(input.project, id) ?? id;
          let kind: string | null | undefined = null;
          if (byKind) {
            kind =
              p.name !== null
                ? kindOfName(p.name)
                : (this.d.pageKind?.(input.project, id) ??
                  (await this.kindLive(input.project, id, priority)));
            if (kind === undefined) {
              unchecked.push({ i: it.i, why: `the name of ${id} could not be read` });
              continue;
            }
          }
          for (const sb of each ? [await read(id), await readLive(id)] : [await read(id)]) {
            if (!sb) {
              unchecked.push({ i: it.i, why: `the sidebar of ${id} could not be read` });
              continue;
            }
            for (const c of assessDelete(rules, rowsOf(sb), name, kind))
              changes.push({ ...c, stepIndex: it.i, resourceId: id });
          }
        }
        continue;
      }
      if (it.op === 'deleteDocument') {
        // v2 C2c: a map, timeline or board of a page that holds a protected value (Status Authoritative).
        const rid = it.params.path?.resourceId;
        const did = it.params.path?.documentId;
        if (!rid || !did) continue;
        const doc =
          this.d.documentInfo?.(input.project, rid, did) ??
          (await this.documentLive(input.project, rid, did, priority));
        const name = this.d.pageName?.(input.project, rid) ?? rid;
        for (const sb of each ? [await read(rid), await readLive(rid)] : [await read(rid)]) {
          if (!sb) {
            unchecked.push({ i: it.i, why: `the sidebar of ${rid} could not be read` });
            continue;
          }
          for (const c of assessDeleteDocument(rules, rowsOf(sb), name, doc?.type ?? null, doc?.name ?? did))
            changes.push({ ...c, stepIndex: it.i, resourceId: rid });
        }
        continue;
      }
      if (it.op === 'updateResource') {
        // ADR 0057 decision 5: renaming an Authoritative page, judged on its name and facts as they are now.
        const rid = it.params.path?.resourceId;
        const to = (it.params.body as { name: string }).name;
        if (!rid) continue;
        const page = await this.pageLive(input, rid, priority);
        if (page === undefined) {
          unchecked.push({ i: it.i, why: `the page ${rid} could not be read` });
          continue;
        }
        if (page === null || page.name === to) continue; // not there (LegendKeeper refuses it), or not a rename
        const now = page.name;
        const sb = kindOfName(now) === 'bsrc' ? [] : (page.sidebar ?? (await read(rid)));
        if (!sb) {
          unchecked.push({ i: it.i, why: `the sidebar of ${rid} could not be read` });
          continue;
        }
        const c = assessRename(rules, rowsOf(sb), now, to);
        if (c) changes.push({ ...c, stepIndex: it.i, resourceId: rid });
        continue;
      }
      const rid = it.params.path?.resourceId;
      if (!rid) continue;
      const before = await read(rid);
      if (!before) {
        unchecked.push({ i: it.i, why: `the sidebar of ${rid} could not be read` });
        continue;
      }
      const name = this.d.pageName?.(input.project, rid) ?? rid;
      const after = applySidebarWrite(before, it.op, it.params);
      if (after) {
        sidebars.set(rid, after);
        for (const c of await factChanges(rid, before, after))
          changes.push({ ...c, stepIndex: it.i, resourceId: rid, page: name });
      }
      if (each) {
        // The same write on the page as it is now, as if every step before it had failed.
        const now = await readLive(rid);
        const alone = now ? applySidebarWrite(now, it.op, it.params) : null;
        if (now && alone)
          for (const c of await factChanges(rid, now, alone))
            changes.push({ ...c, stepIndex: it.i, resourceId: rid, page: name });
      }
    }
    if (changes.length === 0 && unchecked.length === 0) return { decision: 'allow' };
    const reason =
      changes.length > 0
        ? canonicalReason(changes)
        : `the protected canonical facts could not be checked (${unchecked[0]!.why}), so this needs the owner’s canonical approval`;
    // The owner's canonical approval of this very proposal: the protected changes are what was accepted as canon.
    if (isCanonicalApproval(input.origin.approval)) return { decision: 'allow' };
    // v3 F12 (ADR 0081): an agent at scope `write`, or the owner's confirmed dashboard action, makes it directly (on the
    // owner's Review page, with Revert): allow, never a proposal. Its refusals above still refuse.
    if (input.direct === true) return { decision: 'allow' };
    const first = changes[0]?.stepIndex ?? unchecked[0]?.i ?? 0;
    const opId = input.items[Math.max(0, first)]?.op ?? 'operation';
    if (input.origin.approval !== undefined) {
      return {
        decision: 'deny',
        opId,
        ...(input.jobKind === 'batch_ops' ? { stepIndex: Math.max(0, first) } : {}),
        reason: `refused at execution: ${reason}, and this proposal was not approved as canon; nothing was written`,
      };
    }
    // v2 E1a (ADR 0042): a proposal the owner asked for on the dashboard becomes a canonical proposal (see
    // `ownerForcedProposal`); anything else the bridge would make on its own is refused.
    if (input.principal.principalId === SYSTEM_PRINCIPAL.principalId && !ownerForcedProposal(input)) {
      return { decision: 'deny', opId, reason: `${reason}; the bridge never makes it on its own` };
    }
    const all: unknown[] = [...changes, ...unchecked.map((u) => ({ unchecked: u.why, stepIndex: u.i }))];
    return { decision: 'propose_canonical', reason, changes: all };
  }

  /**
   * CR-2026-11-R2 (R2-10): the protected changes of the pages a restore of `rid` may bring back with it, each judged as a new
   * page's facts (its newest snapshot's rows), and what could not be told. A page the tree still holds is read live
   * (`gone`), as it may not be deleted at all. A page the bridge's own delete took is not judged: that delete was judged
   * page by page (canon in it needed the owner's canonical approval), and restoring brings back what was approved (the
   * owner's decision of 10 November 2026, ADR 0032 / C2b). A page deleted outside the bridge is judged by its newest
   * snapshot; when none holds its facts it cannot be judged, so it needs canonical approval.
   */
  private async restoredWith(
    project: string,
    rid: string,
    name: string,
    gone: (id: string) => Promise<boolean>,
  ): Promise<{ changes: ProtectedChange[]; unchecked: string[] }> {
    const rules = this.rules(project);
    const changes: ProtectedChange[] = [];
    const unchecked: string[] = [];
    let set: RestoreSet;
    try {
      set = await this.d.restoreSet!(project, rid);
    } catch (e) {
      return {
        changes,
        unchecked: [
          `the pages deleted with ${name} could not be told (${e instanceof Error ? e.message : String(e)})`,
        ],
      };
    }
    if (!set.known)
      unchecked.push(
        `the pages deleted with ${name} (which a restore brings back with it) cannot be told from the bridge’s records`,
      );
    for (const p of set.pages) {
      if (p.recorded) continue; // the bridge's own delete took it: restoring brings back what was approved
      if (p.inTree && !(await gone(p.id))) continue; // still there: a restore does not touch it
      if (p.rows === null) {
        unchecked.push(
          `${p.name ?? p.id}, deleted with ${name}, would come back, and no snapshot holds its facts`,
        );
        continue;
      }
      const rows: SidebarRow[] = p.rows.map((r) => ({ id: null, key: r.key, content: r.content }));
      for (const c of assessFactChange(rules, [], rows))
        changes.push({ ...c, resourceId: p.id, page: `${p.name ?? p.id} (restored with ${name})` });
    }
    return { changes, unchecked };
  }

  /**
   * CR-2026-11-R2 (R2-10): a restore, judged again inside its lock: the page and every page it may bring back with it, as
   * the records and LegendKeeper say now (a page the tree holds may have been deleted with it since the entry check).
   */
  private async restoreInLock(input: WriteGuardInLock): Promise<void> {
    if (canonAccepted(input.job)) return;
    const project = input.job.projectId;
    const rules = this.rules(project);
    const rid = input.params.path?.resourceId;
    if (rules.length === 0 || !rid) return;
    const ref = { jobId: input.job.id, stepNo: input.step.stepNo };
    const changes: ProtectedChange[] = [];
    const back = this.d.restoredPage ? await this.d.restoredPage(project, rid).catch(() => null) : null;
    if (back)
      for (const c of assessFactChange(
        rules,
        [],
        back.rows.map((r) => ({ id: null, key: r.key, content: r.content })),
      ))
        changes.push({ ...c, resourceId: rid, page: `${back.name} (restored from a snapshot)` });
    if (this.d.restoreSet) {
      const found = await this.restoredWith(
        project,
        rid,
        back?.name ?? rid,
        async (id) => (await input.read('getResource', { path: { resourceId: id } })) === undefined,
      );
      if (found.unchecked.length > 0 && changes.length === 0 && found.changes.length === 0)
        throw new CanonicalApprovalRequiredError(
          input.opId,
          `${found.unchecked[0]!} (checked inside the lock), so the restore needs the owner’s canonical approval`,
          [],
          ref,
        );
      changes.push(...found.changes);
    }
    if (changes.length > 0)
      throw new CanonicalApprovalRequiredError(input.opId, canonicalReason(changes), changes, ref);
  }

  /**
   * ADR 0057 decision 5: a page as it is now, its name and sidebar (`getResource` holds both: the tool's own read, else
   * one read); undefined when it cannot be read, null when it is gone.
   */
  private async pageLive(
    input: WriteGuardEntry,
    resourceId: string,
    priority: 'P0' | 'P1',
  ): Promise<{ readonly name: string; readonly sidebar: SidebarProperty[] | null } | null | undefined> {
    const of = (r: unknown) => {
      const o = r as { name?: unknown; properties?: unknown } | undefined;
      return typeof o?.name === 'string'
        ? { name: o.name, sidebar: Array.isArray(o.properties) ? sidebarFrom(o.properties) : null }
        : null;
    };
    const pre = input.prefetched?.find((p) => p.op === 'getResource' && p.path.resourceId === resourceId);
    const fromPre = pre ? of(pre.body) : null;
    if (fromPre) return fromPre;
    try {
      return of(
        await this.d.engine.internalRead(
          input.project,
          'getResource',
          { path: { resourceId } },
          { priority, notFoundIsAnswer: true },
        ),
      );
    } catch (e) {
      if (e instanceof LkOperationError && e.lk.status === 404) return null;
      return undefined;
    }
  }

  /**
   * ADR 0057 decision 5: a rename, judged again inside the lock on the page as it is now (it may have become
   * Authoritative since the entry check).
   */
  private async renameInLock(input: WriteGuardInLock): Promise<void> {
    if (canonAccepted(input.job)) return;
    if (!renames(input.params)) return;
    const project = input.job.projectId;
    const rules = this.rules(project);
    const rid = input.params.path?.resourceId;
    if (rules.length === 0 || !rid) return;
    const ref = { jobId: input.job.id, stepNo: input.step.stepNo };
    let entity = input.current?.entity as { name?: unknown; properties?: unknown } | undefined;
    if (typeof entity?.name !== 'string')
      entity = (await input.read('getResource', { path: { resourceId: rid } })) as
        { name?: unknown; properties?: unknown } | undefined;
    if (typeof entity?.name !== 'string') return; // gone: LegendKeeper refuses the write itself
    const to = (input.params.body as { name: string }).name;
    if (entity.name === to) return;
    const facts =
      kindOfName(entity.name) === 'bsrc'
        ? []
        : rowsOf(
            sidebarFrom(
              Array.isArray(entity.properties)
                ? entity.properties
                : await input.read('listProperties', { path: { resourceId: rid } }),
            ),
          );
    const c = assessRename(rules, facts, entity.name, to);
    if (c)
      throw new CanonicalApprovalRequiredError(
        input.opId,
        `${canonicalReason([{ ...c, resourceId: rid }])} (checked inside the lock)`,
        [{ ...c, resourceId: rid }],
        ref,
      );
  }

  /** v2 C2c: a page's kind from its name, read live (undefined when it cannot be read; null when it is gone). */
  private async kindLive(
    project: string,
    resourceId: string,
    priority: 'P0' | 'P1',
  ): Promise<string | null | undefined> {
    try {
      const r = (await this.d.engine.internalRead(
        project,
        'getResource',
        { path: { resourceId } },
        { priority, notFoundIsAnswer: true },
      )) as { name?: unknown } | undefined;
      return typeof r?.name === 'string' ? kindOfName(r.name) : null;
    } catch (e) {
      if (e instanceof LkOperationError && e.lk.status === 404) return null;
      return undefined;
    }
  }

  /** v2 C2c: a document's type and name, read live (null when it cannot be read: judged as a protected type). */
  private async documentLive(
    project: string,
    resourceId: string,
    documentId: string,
    priority: 'P0' | 'P1',
  ): Promise<{ type: string | null; name: string | null } | null> {
    try {
      const r = (await this.d.engine.internalRead(
        project,
        'getDocument',
        { path: { resourceId, documentId } },
        { priority, notFoundIsAnswer: true },
      )) as { type?: unknown; name?: unknown } | undefined;
      return {
        type: typeof r?.type === 'string' ? r.type : null,
        name: typeof r?.name === 'string' ? r.name : null,
      };
    } catch {
      return null;
    }
  }

  /**
   * v2 C2b: the pages under `resourceId`, listed live level by level (`listResources` by parent, 100 a page), up to one
   * more than the guard reads; null when a listing fails (the cascade then counts as unchecked).
   */
  private async listDescendants(
    project: string,
    resourceId: string,
    priority: 'P0' | 'P1',
    read: (opId: string, params: OpParams) => Promise<unknown> = (opId, params) =>
      this.d.engine.internalRead(project, opId, params, { priority }),
  ): Promise<{ id: string; name: string | null }[] | null> {
    return listSubtree(read, resourceId, CASCADE_READ_LIMIT);
  }

  async inLock(input: WriteGuardInLock): Promise<void> {
    if (input.opId === 'deleteResource') return this.deleteInLock(input);
    if (input.opId === 'deleteDocument') return this.deleteDocumentInLock(input);
    if (input.opId === 'createResourceFromTemplate') return this.copyInLock(input);
    if (input.opId === 'restoreResource') return this.restoreInLock(input);
    if (input.opId === 'updateResource') return this.renameInLock(input);
    if (!SIDEBAR_WRITE_OPS.has(input.opId)) return; // a template copy is checked at entry (the template is not locked)
    if (canonAccepted(input.job)) return; // approved as canon (checked at entry)
    const rules = this.rules(input.job.projectId);
    if (rules.length === 0) return;
    const rid = input.params.path?.resourceId;
    const pid = input.params.path?.propertyId;
    if (!rid) return;
    const ref = { jobId: input.job.id, stepNo: input.step.stepNo };
    // The one property the write touches, as it is now: the read made in the lock, or one more read.
    let prop: SidebarProperty | undefined;
    // A row write whose If-Match the engine chained from this job's own previous write (or its bridge.expect check):
    // LegendKeeper's If-Match refuses it if the rows changed since. CR-2026-11 (CR-08): only such a chain; a version
    // the CALLER gave proves nothing about what the entry check judged (a step before it may have failed), so that
    // write is read and judged here like any other. Checked before the read the lock made: since v3 F12 a row write
    // keeps a pre-image (its rows read in the lock), which must not turn a chained write into a judged one (one more
    // read of the whole sidebar per row).
    if (
      input.params.ifMatch !== undefined &&
      input.opId.endsWith('PropertyRow') &&
      input.step.options.ifMatchFrom !== undefined
    )
      return;
    if (input.opId === 'createProperty') {
      prop = undefined;
    } else if (input.current) {
      const c = input.current;
      const body = c.body as { data?: unknown } | undefined;
      if (Array.isArray(body?.data)) {
        prop = {
          id: pid ?? '',
          kind: 'keyValue',
          title: '',
          rows: rowsFrom(body.data),
          raw: {},
          propertyVersion: '',
        };
      } else if (c.entity && typeof c.entity === 'object') {
        prop = sidebarFrom([c.entity])[0];
      }
    } else if (pid) {
      const got = await input.read('getProperty', { path: { resourceId: rid, propertyId: pid } });
      prop = got ? sidebarFrom([got])[0] : undefined;
    }
    const one: Sidebar = prop ? [prop] : [];
    const afterOne = applySidebarWrite(one, input.opId, input.params);
    if (!afterOne) return;
    if (!protectsAny(rules, [...factRows(one), ...factRows(afterOne)])) return;
    // The write touches a protected fact: judge it on the whole sidebar as it is now.
    const whole = sidebarFrom(await input.read('listProperties', { path: { resourceId: rid } }));
    const after = applySidebarWrite(whole, input.opId, input.params);
    if (!after) return;
    let changes = assessFactChange(rules, rowsOf(whole), rowsOf(after));
    if (changes.some((c) => c.direction === 'change')) {
      // R4.1 (ADR 0066 amendment 1): a value identical to the page's template default is replaced as a first fill. The
      // page's template: this job's own copy of it (its stored step, so also after a restart), or a narrative page's
      // template; read now (one more read, only for a Continuity-like change that would be refused).
      const tid = this.templateOf(input.job.projectId, rid, input.job.id);
      if (tid) {
        let tpl: Sidebar | null;
        try {
          tpl = sidebarFrom(await input.read('listProperties', { path: { resourceId: tid } }));
        } catch {
          tpl = null; // the template cannot be read: no defaults (the safe side)
        }
        if (tpl) changes = assessFactChange(rules, rowsOf(whole), rowsOf(after), templateDefaultsOf(tpl));
      }
    }
    if (changes.length > 0) {
      throw new CanonicalApprovalRequiredError(input.opId, canonicalReason(changes), changes, ref);
    }
  }

  /** R4.1: a page's template, when the bridge can tell (an error reads as unknown). */
  private templateOf(projectId: string, resourceId: string, jobId?: string): string | null {
    try {
      return this.d.templateOf?.(projectId, resourceId, jobId) ?? null;
    } catch {
      return null;
    }
  }

  /**
   * v2 C2b: the page a delete removes, read again inside its lock (one read): a page that became protected since the
   * entry check (an edit in the app) is not deleted without canonical approval. The pages under it were judged at entry.
   */
  private async deleteInLock(input: WriteGuardInLock): Promise<void> {
    if (canonAccepted(input.job)) return;
    const rules = this.rules(input.job.projectId).filter(
      (r) => r.kind === 'delete' || r.kind === 'deleteKind',
    );
    const rid = input.params.path?.resourceId;
    if (rules.length === 0 || !rid) return;
    const got = await input.read('listProperties', { path: { resourceId: rid } });
    if (got === undefined) return; // already gone: LegendKeeper answers the delete itself
    const name = this.d.pageName?.(input.job.projectId, rid) ?? rid;
    // v2 C2c: the page's kind as read in the lock (the engine's own read of it), else the tree's.
    const entity = input.current?.entity ?? input.current?.body;
    const liveName = (entity as { name?: unknown } | undefined)?.name;
    const kind =
      typeof liveName === 'string'
        ? kindOfName(liveName)
        : (this.d.pageKind?.(input.job.projectId, rid) ?? null);
    const changes = assessDelete(rules, rowsOf(sidebarFrom(got)), name, kind).map((c) => ({
      ...c,
      resourceId: rid,
    }));
    // CR-2026-11 (CR-09): with a cascade, every page under it as LegendKeeper holds it now (pages may have been added or
    // moved under it since the entry check, by the same request or in the app); more than the guard reads, or one that
    // cannot be read, is refused.
    const cascade = input.params.query?.cascade === true || input.params.query?.cascade === 'true';
    if (cascade && changes.length === 0) {
      const below = await this.listDescendants(input.job.projectId, rid, 'P1', (op, prm) =>
        input.read(op, prm),
      );
      const ref = { jobId: input.job.id, stepNo: input.step.stepNo };
      if (below === null || below.length > CASCADE_READ_LIMIT) {
        throw new CanonicalApprovalRequiredError(
          input.opId,
          `the pages under ${rid} could not all be checked inside the lock (${below === null ? 'they could not be listed' : `${below.length} pages, more than ${CASCADE_READ_LIMIT}`}), so the cascade needs the owner’s canonical approval`,
          [],
          ref,
        );
      }
      for (const d of below) {
        const sb = await input.read('listProperties', { path: { resourceId: d.id } });
        if (sb === undefined) continue;
        for (const c of assessDelete(
          rules,
          rowsOf(sidebarFrom(sb)),
          d.name ?? d.id,
          d.name ? kindOfName(d.name) : null,
        ))
          changes.push({ ...c, resourceId: d.id });
      }
    }
    if (changes.length > 0) {
      throw new CanonicalApprovalRequiredError(input.opId, canonicalReason(changes), changes, {
        jobId: input.job.id,
        stepNo: input.step.stepNo,
      });
    }
  }

  /**
   * CR-2026-11 (CR-10): a template copied with its children, judged again inside the lock: the template and every page
   * under it as LegendKeeper holds them now, each as a new page (pages may have been moved under the template since the
   * entry check, by the same request or in the app).
   */
  private async copyInLock(input: WriteGuardInLock): Promise<void> {
    if (canonAccepted(input.job)) return;
    const body = (input.params.body ?? {}) as { templateId?: unknown; includeChildren?: unknown };
    if (body.includeChildren !== true || typeof body.templateId !== 'string') return;
    const rules = this.rules(input.job.projectId);
    if (rules.length === 0) return;
    const ref = { jobId: input.job.id, stepNo: input.step.stepNo };
    const below = await this.listDescendants(input.job.projectId, body.templateId, 'P1', (op, prm) =>
      input.read(op, prm),
    );
    if (below === null || below.length > CASCADE_READ_LIMIT) {
      throw new CanonicalApprovalRequiredError(
        input.opId,
        `the pages under the template ${body.templateId} could not all be checked inside the lock, so copying it with its children needs the owner’s canonical approval`,
        [],
        ref,
      );
    }
    const changes: ProtectedChange[] = [];
    for (const d of [{ id: body.templateId, name: null as string | null }, ...below]) {
      const sb = await input.read('listProperties', { path: { resourceId: d.id } });
      if (sb === undefined) continue;
      for (const c of assessFactChange(rules, [], rowsOf(sidebarFrom(sb))))
        changes.push({ ...c, resourceId: d.id, page: `${d.name ?? d.id} (copied)` });
    }
    if (changes.length > 0)
      throw new CanonicalApprovalRequiredError(input.opId, canonicalReason(changes), changes, ref);
  }

  /** v2 C2c: a document delete, judged again inside its lock on the page's facts as they are now. */
  private async deleteDocumentInLock(input: WriteGuardInLock): Promise<void> {
    if (canonAccepted(input.job)) return;
    const rules = this.rules(input.job.projectId).filter((r) => r.kind === 'deleteDocument');
    const rid = input.params.path?.resourceId;
    const did = input.params.path?.documentId;
    if (rules.length === 0 || !rid || !did) return;
    const got = await input.read('listProperties', { path: { resourceId: rid } });
    if (got === undefined) return;
    const entity = (input.current?.entity ?? input.current?.body) as
      { type?: unknown; name?: unknown } | undefined;
    const info = this.d.documentInfo?.(input.job.projectId, rid, did) ?? null;
    const type = typeof entity?.type === 'string' ? entity.type : (info?.type ?? null);
    const docName = typeof entity?.name === 'string' ? entity.name : (info?.name ?? did);
    const name = this.d.pageName?.(input.job.projectId, rid) ?? rid;
    const changes = assessDeleteDocument(rules, rowsOf(sidebarFrom(got)), name, type, docName).map((c) => ({
      ...c,
      resourceId: rid,
    }));
    if (changes.length > 0) {
      throw new CanonicalApprovalRequiredError(input.opId, canonicalReason(changes), changes, {
        jobId: input.job.id,
        stepNo: input.step.stepNo,
      });
    }
  }
}

/** v2 C2c: a page's kind from its raw name (`bsrc`, `bwrk`, `barc`, `index`, `unclassified`). */
/** ADR 0057 decision 5: an `updateResource` that sets a name. */
function renames(params: OpParams): boolean {
  const body = params.body as { name?: unknown } | undefined;
  return typeof body?.name === 'string';
}

function kindOfName(name: string): string {
  return classifyName(name).kind;
}

/**
 * v2 C2b, CR-2026-11: the pages under `resourceId` as LegendKeeper holds them now (not the page itself), with their
 * names: listed level by level (`listResources` by parent, 100 a page), up to one more than `limit`; null when a listing
 * fails. Shared by the canon and lifecycle guards (cascade deletes, template copies with their children).
 */
export async function listSubtree(
  read: (opId: string, params: OpParams) => Promise<unknown>,
  resourceId: string,
  limit: number,
): Promise<{ id: string; name: string | null; parentId: string; tags: string[] }[] | null> {
  const out: { id: string; name: string | null; parentId: string; tags: string[] }[] = [];
  let level = [resourceId];
  try {
    while (level.length > 0 && out.length <= limit) {
      const next: string[] = [];
      for (const parentId of level) {
        let cursor: string | undefined;
        for (let page = 0; page < 50; page++) {
          const body = (await read('listResources', {
            query: { parentId, limit: 100, ...(cursor ? { cursor } : {}) },
          })) as { data?: unknown; hasMore?: unknown; nextCursor?: unknown } | undefined;
          for (const r of Array.isArray(body?.data)
            ? (body.data as { id?: unknown; name?: unknown; tags?: unknown }[])
            : []) {
            if (typeof r.id === 'string' && r.id !== resourceId) {
              out.push({
                id: r.id,
                name: typeof r.name === 'string' ? r.name : null,
                parentId,
                // CR-2026-11-R2 (R2-13): a template's pages are copied with their tags.
                tags: Array.isArray(r.tags) ? r.tags.filter((t): t is string => typeof t === 'string') : [],
              });
              next.push(r.id);
            }
          }
          if (body?.hasMore !== true || typeof body.nextCursor !== 'string') break;
          cursor = body.nextCursor;
        }
        if (out.length > limit) break;
      }
      level = next;
    }
    return out;
  } catch {
    return null;
  }
}
