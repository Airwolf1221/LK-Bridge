/**
 * W2a (ADR 0105): the structural import. It reads the bridge's snapshots and stores (read-only, src/wiki/import/source.ts)
 * and writes only the wiki's database, as revisions authored by the importer. It makes no LegendKeeper request.
 *
 * Passes:
 * 1. **Plan.** Every page of the laid-over world is classified (its prefix, its lifecycle and area, its Reference Type,
 *    the registry, the index structure and its Subject fact; never its place in the tree alone) and given a
 *    disposition: canon (into an entity's documents), working (an unapplied draft in a workstream named after the
 *    page), governance (wiki-level documents), or not imported with its reason (archived, Legacy Canon Archive, Design
 *    References, navigation, generated, the root). Only each page's sidebar is read here.
 * 2. **Entities.** Every subject's entity (and each timeline event's) that the wiki does not have is created, in
 *    batched revisions, with uids derived from LegendKeeper's ids: the same snapshot always gives the same uids.
 * 3. **Content and facts.** Each subject, a batch at a time (never the whole world in memory): its pages' documents
 *    converted (src/wiki/import/blocks.ts), its sidebar facts mapped (src/wiki/import/mapping.ts), its names and life
 *    dates, compared with what the wiki holds; one revision writes the difference, or nothing when there is none.
 * 4. **Rulings, retired descriptions, workstreams.**
 *
 * Idempotent: each subject's target state is fingerprinted (`import_keys.source`); a re-run over the same snapshot finds
 * every fingerprint unchanged and writes nothing. A change snapshot re-imports only the subjects whose pages it took.
 * Nothing is dropped silently: whatever is not imported is in the report with its reason.
 */
import { createHash } from 'node:crypto';
import type { SnapshotSource } from '../../audits/reader.js';
import { isHiddenDocument } from '../../documents/hidden.js';
import { lifecycleFrom } from '../../lifecycle/settings.js';
import { labelContext, labelsOf } from '../../appraisal/scope.js';
import type { Working } from '../../appraisal/overlay.js';
import { schemaField } from '../../config/registry.js';
import { classifyName } from '../../tree/classify.js';
import { tablesOf } from '../../chronology/table.js';
import { blockContentSchema, type BlockContent } from '../content.js';
import { WikiCalendar, type DatePoint, type DateSpec } from '../dates.js';
import type { WikiService } from '../service.js';
import { WikiError } from '../store.js';
import { convertBlocks, derivedUid, newStats, type ConvertStats, type Resolver } from './blocks.js';
import { eventDate, readingDate, textPoint } from './dates.js';
import { fieldTarget, IMPORT_TYPES, normKey, typeOfReferenceType, type FieldTarget } from './mapping.js';
import {
  countPage,
  DEFAULT_GUARD,
  emptyPlan,
  governanceClaim,
  implausible,
  type GovernanceClaim,
  type GuardThresholds,
} from './plan.js';
import { emptyReport, finishReport, type ImportReport } from './report.js';
import { layWorld, type BridgeReader, type ProjectInfo, type World } from './source.js';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);

export const IMPORTER = 'importer';
/** Bumped when the mapping changes, so a re-run re-imports everything once. */
export const IMPORT_VERSION = 'w2a-2';
const NOTE = 'imported without dates';
const PLACEHOLDERS = new Set([
  'unestablished',
  'unknown',
  'unrecorded',
  'tbd',
  'tbc',
  'todo',
  'n/a',
  'na',
  '?',
  '??',
  '-',
  '--',
  '…',
  '...',
  'none',
]);

export interface ImportOptions {
  /** The wiki's slug (created when missing, with LegendKeeper's calendar). Default: the project's name. */
  readonly wiki?: string;
  readonly wikiName?: string;
  /** The bridge project (name or id); default the bridge's default project. */
  readonly project?: string;
  /** Pages per batch in the content pass (default 100). */
  readonly batch?: number;
  /** Lay the change snapshots over only up to this one. */
  readonly upTo?: string;
  /** Write only the subjects with one of these pages (a change snapshot's pages); everything else is planned only. */
  readonly only?: ReadonlySet<string>;
  /** Plan and compare only: write nothing (the drift check). */
  readonly dryRun?: boolean;
  readonly kind?: 'full' | 'change' | 'check';
  /** W2a.1: classify only (the plan): write nothing at all, not even the run's record. */
  readonly planOnly?: boolean;
  /** W2a.1: the sanity guard's thresholds (default DEFAULT_GUARD); false: no guard (tests only). */
  readonly guard?: GuardThresholds | false;
  readonly log?: (message: string) => void;
}

// ------------------------------------------------------------------------------------------------- the plan

interface Row {
  readonly key: string;
  readonly text: string;
  readonly runs: unknown[];
  readonly mentions: string[];
}

interface PagePlan {
  readonly id: string;
  readonly rawName: string;
  readonly display: string;
  readonly kind: string;
  disposition: string;
  reason: string;
  readonly parentId: string | null;
  readonly referenceType: string | null;
  readonly scope: string | null;
  readonly subjectText: string | null;
  readonly subjectMentions: string[];
  readonly canonicalName: string | null;
  readonly rows: Row[];
  /** Sidebar properties other than PROPERTIES, by kind (images listed for W2b). */
  readonly otherSidebar: { kind: string; title: string | null; url?: string }[];
  type: string | null;
  subject: string | null;
  docName: string;
  /** W2a.1: what claimed the page for governance (governance pages only). */
  claim?: GovernanceClaim;
}

interface Subject {
  readonly key: string;
  type: string;
  name: string;
  readonly pages: string[];
  /** The page it is anchored on (the subject index, or the page itself). */
  readonly anchor: string;
  readonly participants: string[];
  /** A timeline event's source (or, `row`, a chronology table row with no timeline event). */
  event?: {
    doc: string;
    id: string;
    date: DateSpec | null;
    uri: string | null;
    why?: string;
    note?: string;
    row?: boolean;
  };
}

const sha = (s: string) => createHash('sha256').update(s).digest('hex');

/** Sorted-keys JSON (for fingerprints and comparisons). */
function canonical(v: unknown): string {
  return JSON.stringify(v, (_k, x: unknown) =>
    isObj(x)
      ? Object.fromEntries(
          Object.keys(x)
            .sort()
            .map((k) => [k, x[k]]),
        )
      : x,
  );
}

const runsText = (runs: unknown[]): string =>
  runs
    .map((r) =>
      isObj(r)
        ? (str(r.text) ??
          (isObj(r.mention) ? (str(r.mention.text) ?? str(r.mention.name) ?? '') : r.break ? ' ' : ''))
        : '',
    )
    .join('')
    .replace(/\s+/g, ' ')
    .trim();

function readSidebar(piece: unknown, propertiesName: string): Pick<PagePlan, 'rows' | 'otherSidebar'> {
  const rows: Row[] = [];
  const otherSidebar: PagePlan['otherSidebar'] = [];
  const props = isObj(piece) && Array.isArray(piece.properties) ? (piece.properties as unknown[]) : [];
  for (const p of props) {
    if (!isObj(p)) continue;
    const kind = str(p.kind) ?? 'unknown';
    const title = str(p.title);
    if (kind === 'keyValue' && title !== null && normKey(title) === normKey(propertiesName)) {
      const list = (Array.isArray(p.rows) ? (p.rows as unknown[]) : []).filter(isObj);
      list.sort((a, b) => ((str(a.rank) ?? '') < (str(b.rank) ?? '') ? -1 : 1));
      for (const r of list) {
        const runs = Array.isArray(r.content) ? (r.content as unknown[]) : [];
        rows.push({
          key: str(r.key) ?? '',
          text: runsText(runs),
          runs,
          mentions: runs
            .map((x) => (isObj(x) && isObj(x.mention) ? str(x.mention.resourceId) : null))
            .filter((x): x is string => x !== null),
        });
      }
    } else {
      otherSidebar.push({
        kind,
        title,
        ...(kind === 'image' && isObj(p.image) && str(p.image.url) ? { url: str(p.image.url)! } : {}),
        ...(kind === 'image' && str(p.url) ? { url: str(p.url)! } : {}),
      });
    }
  }
  return { rows, otherSidebar };
}

const rowOf = (rows: readonly Row[], key: string): Row | undefined =>
  rows.find((r) => normKey(r.key) === normKey(key));

/** `<Subject> - <Role>`: the templated name's two parts (any dash, spaced). */
function templated(display: string): { subject: string; role: string } | null {
  const m = /^(.+?)\s+[-–—]\s+(.+)$/u.exec(display);
  return m ? { subject: m[1]!.trim(), role: m[2]!.trim() } : null;
}

// ------------------------------------------------------------------------------------------------- the import

export class Importer {
  private readonly report: ImportReport;
  private readonly wiki: string;
  private world!: World;
  private project!: ProjectInfo;
  private plans = new Map<string, PagePlan>();
  private subjects = new Map<string, Subject>();
  /** Page id → the entity uid its mentions resolve to. */
  private pageEntity = new Map<string, string>();
  private presentPoint: DatePoint | null = null;
  private categories = new Map<string, string>();
  private roleOfType = new Map<string, string>();
  private margin = 5;
  private eraMap: string | null = null;

  constructor(
    private readonly svc: WikiService,
    private readonly bridge: BridgeReader,
    private readonly source: SnapshotSource,
    private readonly o: ImportOptions = {},
  ) {
    this.wiki = o.wiki ?? 'arkona';
    this.report = emptyReport(this.wiki, o.kind ?? (o.dryRun ? 'check' : o.only ? 'change' : 'full'));
  }

  private log(m: string) {
    this.o.log?.(m);
  }

  async run(): Promise<ImportReport> {
    const t0 = Date.now();
    this.project = this.bridge.project(this.o.project);
    this.report.project = this.project.name;
    const world = await layWorld(this.source, this.project.id, this.o.upTo ? { upTo: this.o.upTo } : {});
    if (!world)
      throw new WikiError(
        'NOT_FOUND',
        `The bridge has no complete full snapshot of ${this.project.name} yet.`,
      );
    this.world = world;
    this.report.snapshot = {
      base: world.base.id,
      newest: world.newest.id,
      changes: world.changes.length,
      takenAt: new Date(world.newest.takenAt).toISOString(),
    };
    this.readPack();
    // The plan comes first, and writes nothing: its calendar is the wiki's when there is one, else the bridge's.
    this.planCal = this.svcCal() ?? this.bridgeCal();
    await this.plan();
    this.report.pages.total = this.plans.size;
    this.summarisePlan();
    const problems =
      this.o.guard === false ? [] : implausible(this.report.plan!, this.o.guard ?? guardFrom(this.bridge));
    if (this.o.planOnly) {
      this.report.refused = problems;
      finishReport(this.report, Date.now() - t0);
      return this.report;
    }
    if (problems.length && !this.o.dryRun) {
      // The sanity guard: an implausible plan writes nothing (not even the wiki or the run's record).
      this.report.refused = problems;
      finishReport(this.report, Date.now() - t0);
      return this.report;
    }
    if (problems.length) this.report.warnings.push(...problems.map((p) => `Implausible plan: ${p}.`));
    if (!this.o.dryRun) {
      this.ensureWiki();
      this.planCal = this.svcCal() ?? this.planCal;
    } else if (this.wikiExists()) this.presentPoint = this.svc.present(this.wiki)?.date ?? null;
    if (!this.o.dryRun) {
      this.ensureTypes();
      this.ensureEntities();
      await this.writeSubjects();
      await this.writeGovernance();
      await this.writeWorking();
      this.writeRulings();
      this.writeRetired();
      this.recordPages();
    } else {
      await this.compareOnly();
    }
    finishReport(this.report, Date.now() - t0);
    if (!this.o.dryRun || this.wikiExists()) this.recordRun();
    return this.report;
  }

  // ----------------------------------------------------------------------------------------- set-up

  private readPack() {
    const rules = this.project.pack?.rules ?? {};
    const rt = isObj(rules.referenceTypes) ? rules.referenceTypes : null;
    for (const c of Array.isArray(rt?.categories) ? (rt.categories as unknown[]) : [])
      if (isObj(c) && typeof c.category === 'string')
        for (const t of Array.isArray(c.types) ? (c.types as unknown[]) : [])
          if (isObj(t) && typeof t.name === 'string') {
            this.categories.set(normKey(t.name), c.category);
            if (typeof t.role === 'string') this.roleOfType.set(normKey(t.name), t.role);
          }
    const cons = isObj(rules.consistency) ? rules.consistency : null;
    if (typeof cons?.approxMargin === 'number') this.margin = cons.approxMargin;
    const em = this.bridge.setting('LEGACY_ERA_MAP');
    this.eraMap = typeof em === 'string' ? em : null;
  }

  private ensureWiki() {
    let exists = true;
    try {
      this.svc.wiki(this.wiki);
    } catch {
      exists = false;
    }
    if (!exists) {
      const cal = this.bridge.calendar(this.project.id);
      if (!cal?.definition)
        throw new WikiError(
          'NOT_FOUND',
          'The bridge holds no LegendKeeper calendar yet (chronology_calendars): the wiki needs one.',
        );
      this.svc.createWiki(
        this.wiki,
        this.o.wikiName ?? this.project.name.replace(/^./, (c) => c.toUpperCase()),
        cal.definition,
      );
      this.report.createdWiki = true;
    }
    const rules = this.project.pack?.rules ?? {};
    const cons = isObj(rules.consistency) ? rules.consistency : null;
    const present = str(cons?.present);
    if (present) {
      const p = textPoint(this.svc.store.calendar(this.svc.wiki(this.wiki).id), present);
      if ('date' in p) {
        this.presentPoint = p.date;
        const cur = this.svc.present(this.wiki);
        if (canonical(cur?.date ?? null) !== canonical(p.date)) this.svc.setPresent(this.wiki, p.date);
      } else this.report.warnings.push(`The pack's present (“${present}”) cannot be read: ${p.why}`);
    } else
      this.report.warnings.push('The pack names no present: facts imported without dates have no “by” date.');
  }

  private ensureTypes() {
    const w = this.svc.wiki(this.wiki);
    for (const [key, def] of Object.entries(IMPORT_TYPES)) {
      const cur = this.svc.store.typeDef(w.id, key);
      if (cur && canonical(cur) === canonical(def)) continue;
      const approved = this.svc.db
        .prepare('SELECT 1 FROM types WHERE wiki_id = ? AND key = ? AND approved = 1')
        .get(w.id, key);
      this.svc.store.defineType(w.id, key, def, false);
      this.report.types.push(
        `${key}: a draft version${cur ? ' with the fields the import needs' : ''}${approved ? ' (an approved version exists and still applies: approve the draft for its fields to be used)' : ''}`,
      );
    }
  }

  // ----------------------------------------------------------------------------------------- the plan

  private pathOf(id: string): { ids: string[]; names: string[]; kinds: string[] } {
    const ids: string[] = [];
    const names: string[] = [];
    const kinds: string[] = [];
    let cur: string | null = id;
    const seen = new Set<string>();
    while (cur && !seen.has(cur)) {
      seen.add(cur);
      const p = this.world.pages.get(cur);
      if (!p) break;
      const c = classifyName(p.name);
      ids.unshift(cur);
      names.unshift(c.displayName);
      kinds.unshift(cur === this.world.rootId ? 'root' : c.kind);
      cur = p.parentId;
    }
    return { ids, names, kinds };
  }

  private async plan() {
    const settings = this.project.settings;
    const propertiesName = str(settings.treePropertiesName) ?? 'PROPERTIES';
    const ctx = labelContext(this.world.rootId, lifecycleFrom(settings));
    // W2a.1 (ADR 0106): the pack's governance pages, each with the tabs it names. On Arkona every source sits on the
    // AI REPOSITORY root, so nothing may inherit governance from a listed page through the root, an area index or a
    // page that holds canon pages (`barrier`).
    const listed = new Map<string, Set<string>>();
    for (const g of this.project.pack?.governance ?? []) {
      const id = str(g.resourceId);
      if (!id) continue;
      const project = str(g.project);
      if (project && normKey(project) !== normKey(this.project.name)) continue;
      const tabs = listed.get(id) ?? new Set<string>();
      const doc = str(g.documentId);
      if (doc) tabs.add(doc);
      listed.set(id, tabs);
    }
    const holdsCanon = new Set<string>();
    for (const p of this.world.pages.values()) {
      const k = classifyName(p.name).kind;
      if (k !== 'bsrc' && k !== 'bwrk') continue;
      const seen = new Set<string>();
      for (let cur = p.parentId; cur && !seen.has(cur); cur = this.world.pages.get(cur)?.parentId ?? null) {
        seen.add(cur);
        holdsCanon.add(cur);
      }
    }
    const barrier = (id: string): boolean => {
      if (id === this.world.rootId || holdsCanon.has(id)) return true;
      const w = this.world.pages.get(id);
      if (!w || classifyName(w.name).kind !== 'index') return false;
      if (w.parentId === this.world.rootId) return true; // an area index (Main CANON and the like)
      const l = labelsOf(this.pathOf(id), ctx);
      return l.area !== null || l.lifecycle !== null;
    };
    const chronology = isObj(settings.chronology) ? settings.chronology : null;
    const chronologyId = str(chronology?.resourceId);
    const registryRoots = new Map(
      this.bridge
        .registryTypes(this.project.id)
        .filter((t) => t.rootIndexId)
        .map((t) => [t.rootIndexId!, t.singular]),
    );
    const children = new Map<string, string[]>();
    for (const p of this.world.pages.values())
      if (p.parentId) children.set(p.parentId, [...(children.get(p.parentId) ?? []), p.id]);

    // Each page's classification and sidebar.
    for (const p of this.world.pages.values()) {
      const c = classifyName(p.name);
      const path = this.pathOf(p.id);
      const labels = labelsOf(path, ctx);
      const sidebar = p.sidebarSha
        ? readSidebar(await this.source.piece(p.sidebarSha), propertiesName)
        : { rows: [], otherSidebar: [] };
      const rt = rowOf(sidebar.rows, str(settings.treeReferenceTypeRow) ?? 'Reference Type')?.text || null;
      const subj = rowOf(sidebar.rows, 'Subject');
      const plan: PagePlan = {
        id: p.id,
        rawName: p.name,
        display: c.displayName,
        kind: p.id === this.world.rootId ? 'root' : c.kind,
        disposition: 'canon',
        reason: '',
        parentId: p.parentId,
        referenceType: rt,
        scope:
          rowOf(sidebar.rows, str(settings.treeScopeRow) ?? 'Scope')?.text ||
          rowOf(sidebar.rows, 'Index Scope')?.text ||
          null,
        subjectText: subj?.text || null,
        subjectMentions: subj?.mentions ?? [],
        canonicalName: rowOf(sidebar.rows, 'Canonical Display Name')?.text || null,
        rows: sidebar.rows,
        otherSidebar: sidebar.otherSidebar,
        type: null,
        subject: null,
        docName: c.displayName,
      };
      const claim = governanceClaim({ path, listed, barrier, rootId: this.world.rootId });
      const kids = children.get(p.id) ?? [];
      if (claim) {
        plan.claim = claim;
        this.dispose(
          plan,
          'governance',
          claim.how === 'itself'
            ? claim.tabs
              ? `a governance page of the pack's: only the tabs it names (${claim.tabs.join(', ')})`
              : "a governance page of the pack's"
            : claim.how === 'index'
              ? `under the Repository Governance index (${claim.id})`
              : `under the pack's governance page ${claim.name} (${claim.id})`,
        );
      } else if (plan.kind === 'root') this.dispose(plan, 'root', 'the AI REPOSITORY’s root: navigation');
      else if (chronologyId && p.id === chronologyId)
        this.dispose(
          plan,
          'generated',
          'the confirmed Universal Chronology: its tables are generated from the timelines, not imported (its timeline events are, and any table row with no timeline event)',
        );
      else if (labels.area === 'legacy') this.dispose(plan, 'legacy', 'in the Legacy Canon Archive');
      else if (labels.area === 'design') this.dispose(plan, 'design', 'in the Design References');
      else if (labels.lifecycle === 'Archived') this.dispose(plan, 'archived', 'Archived');
      else if (c.kind === 'index' && c.role === 'nav') this.dispose(plan, 'navigation', 'a [NAV] index');
      else if (c.kind === 'index' && labels.lifecycle === 'Working')
        this.dispose(plan, 'navigation', 'the Working area’s index');
      else if (c.kind === 'index') {
        const pageKids = kids.filter((k) => classifyName(this.world.pages.get(k)!.name).kind !== 'index');
        if (pageKids.length === 0 || registryRoots.has(p.id))
          this.dispose(
            plan,
            'navigation',
            registryRoots.has(p.id)
              ? `the root index of the registry type ${registryRoots.get(p.id)}`
              : 'an index that only groups other indexes',
          );
        else plan.disposition = 'index';
      } else if (labels.lifecycle === 'Working') plan.disposition = 'working';
      else {
        const t = rt ? typeOfReferenceType(rt, this.categories) : null;
        if (t === 'generated')
          this.dispose(
            plan,
            'generated',
            `a ${rt}: generated from the chronology, not imported (its timeline events are)`,
          );
        else plan.type = t;
        if (rt && t === null)
          this.report.unknownReferenceTypes.set(rt, (this.report.unknownReferenceTypes.get(rt) ?? 0) + 1);
      }
      this.plans.set(p.id, plan);
    }

    // Subjects: a subject index and the pages that belong to it; every other canon page its own subject.
    const registryTypeOf = (id: string): string | null => {
      for (const anc of this.pathOf(id).ids) {
        const singular = registryRoots.get(anc);
        if (singular) return typeOfReferenceType(singular, new Map([[normKey(singular), singular]]));
      }
      return null;
    };
    const belongs = (plan: PagePlan): string | null => {
      // The Subject fact first: a mention of the page (or index) the page is about.
      for (const m of plan.subjectMentions) {
        const t = this.plans.get(m);
        if (!t) continue;
        if (t.disposition === 'index') return t.id;
        if (t.parentId && this.plans.get(t.parentId)?.disposition === 'index') return t.parentId;
      }
      const parent = plan.parentId ? this.plans.get(plan.parentId) : undefined;
      if (parent?.disposition !== 'index') return null;
      const want = normKey(parent.display);
      const tpl = templated(plan.display);
      if (tpl && normKey(tpl.subject) === want) return parent.id;
      if (plan.subjectText && normKey(plan.subjectText) === want) return parent.id;
      if (plan.canonicalName && normKey(plan.canonicalName) === want) return parent.id;
      if (normKey(plan.display) === want) return parent.id;
      return null;
    };
    // An index is a subject index only when a page confirms it belongs there (its name, its Subject or its Canonical
    // Display Name): an index whose pages are each about their own subject only groups them (navigation).
    const confirmed = new Set<string>();
    for (const plan of this.plans.values()) {
      if (plan.disposition !== 'canon' && plan.disposition !== 'working') continue;
      if (plan.type === 'relationship' || plan.type === 'event') continue;
      const into = belongs(plan);
      if (into) confirmed.add(into);
    }
    for (const plan of this.plans.values())
      if (plan.disposition === 'index' && !confirmed.has(plan.id))
        this.dispose(plan, 'navigation', 'an index none of whose pages says it is about it (it groups them)');
    for (const plan of this.plans.values()) {
      if (plan.disposition !== 'index') continue;
      const s: Subject = {
        key: plan.id,
        type: registryTypeOf(plan.id) ?? '',
        name: plan.display,
        pages: [plan.id],
        anchor: plan.id,
        participants: [],
      };
      this.subjects.set(plan.id, s);
      plan.subject = plan.id;
      plan.docName = 'Index';
    }
    for (const plan of this.plans.values()) {
      if (plan.disposition !== 'canon' && plan.disposition !== 'working') continue;
      const isOwnEntity = plan.type === 'relationship' || plan.type === 'event';
      const into = isOwnEntity ? null : belongs(plan);
      const tpl = templated(plan.display);
      plan.docName =
        (tpl && into && normKey(tpl.subject) === normKey(this.plans.get(into)!.display) ? tpl.role : null) ??
        (plan.referenceType
          ? (this.roleOfType.get(normKey(plan.referenceType)) ?? plan.referenceType)
          : null) ??
        plan.display;
      if (plan.disposition === 'working') {
        plan.subject = into;
        continue;
      }
      if (into) {
        plan.subject = into;
        const s = this.subjects.get(into)!;
        s.pages.push(plan.id);
        if (!s.type && plan.type) s.type = plan.type;
      } else {
        const parent = plan.parentId ? this.plans.get(plan.parentId) : undefined;
        if (parent?.disposition === 'index' && !isOwnEntity)
          this.report.enrichment.push({
            subject: plan.display,
            why: `under the index “${parent.display}” but neither its name nor its Subject says it is about “${parent.display}”: imported as its own entity`,
          });
        const s: Subject = {
          key: plan.id,
          type: plan.type ?? registryTypeOf(plan.id) ?? '',
          name:
            plan.canonicalName ??
            (isOwnEntity
              ? (plan.subjectText ?? tpl?.subject ?? plan.display)
              : (tpl?.subject ?? plan.display)),
          pages: [plan.id],
          anchor: plan.id,
          participants: [],
        };
        this.subjects.set(plan.id, s);
        plan.subject = plan.id;
        if (isOwnEntity)
          plan.docName = plan.referenceType
            ? (this.roleOfType.get(normKey(plan.referenceType)) ?? plan.referenceType)
            : plan.display;
      }
    }
    // Names, types and participants.
    for (const s of this.subjects.values()) {
      const pages = s.pages.map((id) => this.plans.get(id)!);
      const core = pages.find((p) => p.canonicalName) ?? null;
      if (core?.canonicalName) s.name = core.canonicalName;
      if (!s.type) {
        const t = pages.map((p) => p.type).find((x) => x);
        s.type = t ?? '';
      }
      if (!s.type || !(s.type in IMPORT_TYPES)) {
        this.report.unclassified.push({
          page: this.plans.get(s.anchor)!.rawName,
          why: pages.some((p) => p.referenceType)
            ? `its Reference Type (${pages
                .map((p) => p.referenceType)
                .filter(Boolean)
                .join(', ')}) is not in the mapping`
            : 'no Reference Type, and no registry type above it',
        });
        s.type = 'unclassified';
      }
      if (
        s.type === 'character' &&
        pages.some((p) =>
          /\b(first|second|third|previous|former)\s+(life|incarnation)\b/i.test(
            p.rows.map((r) => r.text).join(' '),
          ),
        )
      )
        this.report.enrichment.push({
          subject: s.name,
          why: 'its Temporal Scope or Life State names more than one life: imported as one person with one incarnation, for the owner to split',
        });
      for (const id of s.pages) this.pageEntity.set(id, derivedUid('e', `${this.wiki}|subject:${s.key}`));
    }
    // Relationship participants (after every page's entity is known).
    for (const s of this.subjects.values()) {
      if (s.type !== 'relationship') continue;
      const anchor = this.plans.get(s.anchor)!;
      const found = new Set<string>();
      for (const m of anchor.subjectMentions) {
        const e = this.pageEntity.get(m);
        if (e && e !== this.pageEntity.get(anchor.id)) found.add(e);
      }
      if (found.size === 0) {
        const text = anchor.subjectText ?? templated(anchor.display)?.subject ?? anchor.display;
        for (const part of text.split(/\s+(?:&|and)\s+/u)) {
          const hit = [...this.subjects.values()].find(
            (x) => x.type !== 'relationship' && normKey(x.name) === normKey(part.trim()),
          );
          if (hit) found.add(derivedUid('e', `${this.wiki}|subject:${hit.key}`));
        }
      }
      s.participants.push(...found);
      if (found.size < 2)
        this.report.enrichment.push({
          subject: s.name,
          why: `a relationship whose participants could be found for ${found.size} of its sides (from its Subject and its name)`,
        });
    }
    // Timeline events (from canon and generated pages' time documents), and the chronology tables' rows that have no
    // timeline event (W2a.1: an age table's undated or unsynchronised row would otherwise be lost with the table).
    const cal = this.planCal;
    const links = this.bridge.chronologyLinks(this.project.id);
    const linkedRows = new Set([...links.values()].map((l) => `${l.tableDocument}:${l.rowId}`));
    const cols = isObj(chronology?.columns) ? chronology.columns : {};
    const eventCol = normKey(str(cols.event) ?? 'Historical Event');
    const dateCol = normKey(str(cols.date) ?? 'Date');
    for (const plan of this.plans.values()) {
      if (!['canon', 'generated', 'index'].includes(plan.disposition)) continue;
      const w = this.world.pages.get(plan.id)!;
      const names = new Set<string>();
      let events = 0;
      for (const d of w.docs.values()) {
        if (d.type !== 'time') continue;
        const piece = await this.source.piece(d.sha256);
        const list =
          isObj(piece) && Array.isArray(piece.events) ? (piece.events as unknown[]).filter(isObj) : [];
        for (const ev of list) {
          const id = str(ev.id);
          if (!id) continue;
          const type = str(ev.type);
          if (type === 'placeholder' || type === 'invisible-placeholder') {
            this.report.events.placeholders++;
            continue;
          }
          const start = typeof ev.start === 'number' ? ev.start : null;
          let date: DateSpec | null = null;
          let why: string | undefined;
          if (start === null) why = 'no date';
          else if (!cal) why = 'the bridge holds no calendar to read it by';
          else
            try {
              date = eventDate(
                cal,
                start,
                typeof ev.end === 'number' ? ev.end : null,
                typeof ev.detail === 'number' ? ev.detail : 3,
              );
            } catch (e) {
              why = e instanceof Error ? e.message : String(e);
            }
          const key = `event:${d.id}:${id}`;
          const name = str(ev.name)?.trim() || `Event ${id}`;
          names.add(normKey(name));
          events++;
          this.subjects.set(key, {
            key,
            type: 'event',
            name,
            pages: [],
            anchor: plan.id,
            participants: [],
            event: { doc: d.id, id, date, uri: str(ev.uri), ...(why ? { why } : {}) },
          });
        }
      }
      if (plan.disposition !== 'generated') continue;
      // The age tables: a row linked to a timeline event (chronology_links), or one naming an event of this page, is
      // that event; any other row is an event of its own, dated by its Date cell where the calendar reads it.
      const rows: { doc: string; id: string; name: string; dateText: string; page: string | null }[] = [];
      let tableRows = 0;
      for (const d of w.docs.values()) {
        if (d.type !== 'page') continue;
        const piece = await this.source.piece(d.sha256);
        const blocks = isObj(piece) && Array.isArray(piece.blocks) ? (piece.blocks as unknown[]) : [];
        for (const t of tablesOf(blocks)) {
          const head = t.header.cells.map((c) => normKey(c.text));
          const ei = head.indexOf(eventCol);
          const di = head.indexOf(dateCol);
          if (ei < 0 || di < 0) continue;
          t.rows.forEach((r, i) => {
            tableRows++;
            const name = r.cells[ei]?.text ?? '';
            if (name === '') return;
            if (r.id && linkedRows.has(`${d.id}:${r.id}`)) return;
            if (names.has(normKey(name))) return;
            rows.push({
              doc: d.id,
              id: r.id ?? `#${t.index}.${i}`,
              name,
              dateText: r.cells[di]?.text ?? '',
              page: r.cells[ei]?.mentions[0]?.resourceId ?? null,
            });
          });
        }
      }
      if (rows.length === 0) continue;
      // Rows the timelines should hold but no event matched mean the matching failed: then no row is made an event.
      if (rows.length > Math.max(0, tableRows - events)) {
        this.report.warnings.push(
          `${plan.rawName}: ${rows.length} of its ${tableRows} chronology table rows match no timeline event, more than the ${Math.max(0, tableRows - events)} its ${events} events leave: the rows are not imported as events of their own (chronology_links may be out of date; run the chronology check).`,
        );
        continue;
      }
      for (const r of rows) {
        let date: DateSpec | null = null;
        let why: string | undefined;
        let note: string | undefined;
        if (r.dateText === '' || PLACEHOLDERS.has(r.dateText.toLowerCase())) why = 'no date in its table row';
        else if (!cal) why = 'the bridge holds no calendar to read it by';
        else {
          const tp = textPoint(cal, r.dateText, this.eraMap);
          if ('date' in tp) {
            date = tp.date;
            note = tp.legacy
              ? `from its chronology table row; converted from a legacy date: ${tp.legacy}`
              : 'from its chronology table row (no timeline event)';
          } else why = `its table row's date “${r.dateText}” cannot be read: ${tp.why}`;
        }
        const key = `row:${r.doc}:${r.id}`;
        this.subjects.set(key, {
          key,
          type: 'event',
          name: r.name,
          pages: [],
          anchor: plan.id,
          participants: [],
          event: {
            doc: r.doc,
            id: r.id,
            date,
            uri: r.page ? `lk://resources/${r.page}` : null,
            row: true,
            ...(why ? { why } : {}),
            ...(note ? { note } : {}),
          },
        });
        this.report.events.fromTableRows++;
      }
    }
    for (const plan of this.plans.values())
      this.report.pages.byDisposition[plan.disposition] =
        (this.report.pages.byDisposition[plan.disposition] ?? 0) + 1;
  }

  private svcCal(): WikiCalendar | null {
    try {
      return this.svc.store.calendar(this.svc.wiki(this.wiki).id);
    } catch {
      return null;
    }
  }

  /** The calendar the wiki would be created with (the bridge's copy of LegendKeeper's), for a plan before any wiki. */
  private bridgeCal(): WikiCalendar | null {
    const cal = this.bridge.calendar(this.project.id);
    if (!cal?.definition) return null;
    try {
      return new WikiCalendar(0, cal.definition);
    } catch {
      return null;
    }
  }

  /** The calendar of the plan and of the dates: the wiki's, else the bridge's. */
  private planCal: WikiCalendar | null = null;
  private cal(): WikiCalendar | null {
    return this.svcCal() ?? this.planCal;
  }

  /** W2a.1: the plan in counts, before anything is written (`--plan` prints it; the sanity guard reads it). */
  private summarisePlan() {
    const p = emptyPlan();
    for (const plan of this.plans.values()) {
      countPage(p, plan.disposition, this.pageType(plan), plan.rawName);
      if (plan.claim) p.governance.push({ page: plan.rawName, id: plan.id, claimedBy: plan.claim });
    }
    p.governance.sort((a, b) => a.page.localeCompare(b.page));
    for (const s of this.subjects.values()) {
      if (s.event) {
        p.events.total++;
        if (s.event.date) p.events.dated++;
        if (s.event.row) p.events.fromTableRows++;
        continue;
      }
      p.entities.total++;
      p.entities.byType[s.type] = (p.entities.byType[s.type] ?? 0) + 1;
    }
    p.events.placeholders = this.report.events.placeholders;
    this.report.plan = p;
  }

  /** A page's type in the plan: its entity's for a canon or index page, else what its Reference Type maps to. */
  private pageType(plan: PagePlan): string {
    if ((plan.disposition === 'canon' || plan.disposition === 'index') && plan.subject)
      return this.subjects.get(plan.subject)?.type || 'unclassified';
    if (plan.referenceType) return typeOfReferenceType(plan.referenceType, this.categories) ?? 'unmapped';
    return 'none';
  }

  private dispose(plan: PagePlan, disposition: string, reason: string) {
    plan.disposition = disposition;
    plan.reason = reason;
  }

  private entityUid(subjectKey: string) {
    return derivedUid('e', `${this.wiki}|subject:${subjectKey}`);
  }

  private resolver(): Resolver {
    return (resourceId) => {
      const e = this.pageEntity.get(resourceId);
      if (!e) return null;
      const s = this.subjects.get(this.plans.get(resourceId)?.subject ?? '');
      return { entity: e, name: s?.name ?? '' };
    };
  }

  // ----------------------------------------------------------------------------------------- entities

  private wanted(s: Subject): boolean {
    if (!this.o.only) return true;
    if (s.pages.some((p) => this.o.only!.has(p))) return true;
    return s.event !== undefined && this.o.only.has(s.anchor);
  }

  private ensureEntities() {
    const missing = [...this.subjects.values()].filter(
      (s) => this.svc.store.versionOf('entity', this.entityUid(s.key)) === null,
    );
    const ops: unknown[] = [];
    const flush = () => {
      if (!ops.length) return;
      this.svc.edit(
        this.wiki,
        { author: IMPORTER, summary: `Import: ${ops.length} entities from snapshot ${this.world.newest.id}` },
        ops.splice(0),
      );
      this.report.revisions++;
    };
    const keys: [string, string][] = [];
    for (const s of missing) {
      const uid = this.entityUid(s.key);
      ops.push({
        op: 'create_entity',
        type: s.type,
        name: s.name,
        uid,
        nameUid: derivedUid('f', `${this.wiki}|name:${s.key}`),
        ...(this.presentPoint ? { nameStart: { kind: 'unknown', by: this.presentPoint } } : {}),
        nameNote: NOTE,
        ...(IMPORT_TYPES[s.type]?.incarnations
          ? {
              firstLifeUid: derivedUid('e', `${this.wiki}|life:${s.key}`),
              firstLifeNameUid: derivedUid('f', `${this.wiki}|lifename:${s.key}`),
            }
          : {}),
      });
      keys.push([`subject:${s.key}`, uid]);
      this.report.entities.created++;
      this.report.entities.byType[s.type] = (this.report.entities.byType[s.type] ?? 0) + 1;
      if (ops.length >= 400) flush();
    }
    flush();
    const w = this.svc.wiki(this.wiki).id;
    const put = this.svc.db.prepare(
      "INSERT OR IGNORE INTO import_keys (wiki_id, key, item_kind, item_uid, source) VALUES (?, ?, 'entity', ?, '')",
    );
    this.svc.db.transaction(() => {
      for (const [k, u] of keys) put.run(w, k, u);
    })();
  }

  // ----------------------------------------------------------------------------------------- content and facts

  private async writeSubjects() {
    const batch = this.o.batch ?? 100;
    const list = [...this.subjects.values()].filter((s) => this.wanted(s));
    let pagesInBatch = 0;
    for (const s of list) {
      await this.writeSubject(s);
      pagesInBatch += Math.max(1, s.pages.length);
      if (pagesInBatch >= batch) {
        pagesInBatch = 0;
        this.log(
          `… ${this.report.entities.updated + this.report.entities.unchanged} of ${list.length} subjects`,
        );
        await new Promise((r) => setImmediate(r));
      }
    }
  }

  /** The target state of one subject: its documents (blocks) and facts. */
  private async targetOf(s: Subject) {
    const resolve = this.resolver();
    const documents: {
      key: string;
      uid: string;
      name: string;
      scope: string[];
      blocks: {
        uid: string;
        key: string;
        content: BlockContent;
        parts: readonly { key: string; path: string }[];
      }[];
      lkDoc: string;
      page: string;
    }[] = [];
    const names = new Set<string>();
    const uniqueName = (n: string) => {
      let x = n;
      for (let i = 2; names.has(normKey(x)); i++) x = `${n} (${i})`;
      names.add(normKey(x));
      return x;
    };
    for (const pageId of s.pages) {
      const plan = this.plans.get(pageId)!;
      const w = this.world.pages.get(pageId)!;
      const docs = [...w.docs.values()].filter((d) => {
        if (isHiddenDocument(d.name)) {
          this.notImportedContent(plan, 'hidden document', "the bridge's own hidden document");
          return false;
        }
        if (d.type === 'page') return true;
        if (d.type === 'time') return false; // its events are entities
        this.notImportedContent(
          plan,
          `${d.type} document`,
          d.type === 'map'
            ? 'a map tab: maps arrive in W5'
            : `a ${d.type} document: the wiki has no such document yet`,
        );
        return false;
      });
      docs.sort((a, b) => (a.id < b.id ? -1 : 1));
      const ordered = await this.orderDocs(docs);
      for (const [i, d] of ordered.entries()) {
        const piece = d.piece;
        const blocks = isObj(piece) && Array.isArray(piece.blocks) ? (piece.blocks as unknown[]) : null;
        if (blocks === null) {
          if (d.unreadable)
            this.report.warnings.push(
              `${plan.rawName}: document ${d.entry.id} could not be read from the store (${d.unreadable}).`,
            );
        }
        const stats = this.statsOf(plan);
        const converted = convertBlocks(
          blocks ?? [],
          resolve,
          stats,
          (u) => this.world.assets.get(u) ?? null,
        );
        const tab =
          d.entry.name && ordered.length > 1 && i > 0 ? `${plan.docName}: ${d.entry.name}` : plan.docName;
        const docUid = derivedUid('d', `${this.wiki}|doc:${d.entry.id}`);
        const used = new Set<string>();
        documents.push({
          key: d.entry.id,
          uid: docUid,
          name: uniqueName(tab),
          scope: plan.scope ? [plan.scope] : [],
          lkDoc: d.entry.id,
          page: pageId,
          blocks: converted.map((b) => {
            let uid = derivedUid('b', `${this.wiki}|${d.entry.id}|${b.key}`);
            for (let n = 2; used.has(uid); n++)
              uid = derivedUid('b', `${this.wiki}|${d.entry.id}|${b.key}|${n}`);
            used.add(uid);
            return { uid, key: b.key, content: blockContentSchema.parse(b.content), parts: b.parts };
          }),
        });
      }
      this.noteSidebar(plan);
    }
    const f = this.factsOf(s);
    return { documents, facts: f.facts, links: f.links };
  }

  private async orderDocs(docs: { id: string; type: string; name: string | null; sha256: string }[]) {
    const out: { entry: (typeof docs)[number]; piece: unknown; rank: string; unreadable?: string }[] = [];
    for (const d of docs) {
      const piece = await this.source.piece(d.sha256);
      const settings = isObj(piece) && isObj(piece.settings) ? piece.settings : {};
      out.push({
        entry: d,
        piece,
        rank: str(settings.rank) ?? '',
        ...(piece === null ? { unreadable: 'missing or damaged' } : {}),
      });
    }
    return out.sort((a, b) =>
      a.rank < b.rank ? -1 : a.rank > b.rank ? 1 : a.entry.id < b.entry.id ? -1 : 1,
    );
  }

  private statsOf(plan: PagePlan): ConvertStats {
    let st = this.pageStats.get(plan.id);
    if (!st) {
      st = newStats();
      this.pageStats.set(plan.id, st);
    }
    return st;
  }
  private pageStats = new Map<string, ConvertStats>();

  private notImportedContent(plan: PagePlan, kind: string, reason: string) {
    const st = this.statsOf(plan);
    const had = st.notImported.get(kind);
    st.notImported.set(kind, { reason, count: (had?.count ?? 0) + 1 });
  }

  private noteSidebar(plan: PagePlan) {
    for (const o of plan.otherSidebar) {
      if (o.kind === 'image')
        this.report.sidebarImages.push({
          page: plan.rawName,
          url: o.url ?? null,
          asset: o.url ? (this.world.assets.get(o.url) ?? null) : null,
        });
      else
        this.notImportedContent(
          plan,
          `sidebar ${o.kind}`,
          `a sidebar ${o.kind}: only the PROPERTIES block's rows are facts`,
        );
    }
  }

  /** A subject's facts: sidebar rows mapped by the table, life dates, former names; a timeline event's date and participants. */
  private factsOf(s: Subject) {
    const facts = new Map<
      string,
      {
        property: string;
        subject: 'entity' | 'life';
        value: unknown;
        start?: DateSpec;
        end?: DateSpec;
        note?: string;
      }
    >();
    const links: { rel: 'depends_on' | 'related'; to: string }[] = [];
    const aliases = new Set<string>();
    const isPerson = IMPORT_TYPES[s.type]?.incarnations === true;
    const def = IMPORT_TYPES[s.type]!;
    const undated = () => ({
      ...(this.presentPoint ? { start: { kind: 'unknown', by: this.presentPoint } as DateSpec } : {}),
      note: NOTE,
    });
    const add = (
      property: string,
      value: unknown,
      extra: Partial<{ start: DateSpec; end: DateSpec; note: string }> = {},
    ) => {
      const field = def.fields.find((f) => f.key === property);
      const where: 'entity' | 'life' = isPerson && field?.level === 'incarnation' ? 'life' : 'entity';
      facts.set(`${property}:${sha(canonical(value)).slice(0, 16)}`, {
        property,
        subject: where,
        value,
        ...extra,
      });
    };
    if (s.event) {
      if (s.event.date) add('date', { date: s.event.date }, s.event.note ? { note: s.event.note } : {});
      else this.report.events.undated.push({ event: s.name, why: s.event.why ?? 'no date' });
      const page = this.pageOfUri(s.event.uri);
      const p = page ? this.pageEntity.get(page) : undefined;
      if (p) add('participant', { entity: p });
      return { facts, links, aliases };
    }
    for (const p of s.participants) add('participant', { entity: p }, undated());
    for (const pageId of s.pages) {
      const plan = this.plans.get(pageId)!;
      for (const r of plan.rows) {
        if (r.key.trim() === '') continue;
        const t: FieldTarget | null = fieldTarget(r.key);
        if (!t) {
          const u = this.report.facts.unknownFields.get(r.key) ?? { count: 0, pages: [] as string[] };
          u.count++;
          if (u.pages.length < 5) u.pages.push(plan.rawName);
          this.report.facts.unknownFields.set(r.key, u);
          continue;
        }
        if (t.as === 'drop') {
          this.report.facts.dropped.set(r.key, (this.report.facts.dropped.get(r.key) ?? 0) + 1);
          continue;
        }
        if (
          t.as === 'subject' ||
          t.as === 'type' ||
          t.as === 'scope' ||
          t.as === 'name' ||
          t.as === 'dates'
        ) {
          this.report.facts.structure++;
          continue;
        }
        if (r.text === '' || PLACEHOLDERS.has(r.text.toLowerCase())) {
          this.report.facts.unestablished++;
          continue;
        }
        if (t.as === 'alias') {
          for (const a of r.text.split(/\s*[;,]\s*/u)) if (a) aliases.add(a);
          continue;
        }
        if (t.as === 'link') {
          for (const m of r.mentions) {
            const e = this.pageEntity.get(m);
            if (e && e !== this.entityUid(s.key)) links.push({ rel: t.rel, to: e });
            else if (!e)
              this.report.facts.unmapped.push({
                page: plan.rawName,
                key: r.key,
                value: r.text,
                why: 'it links to a page that is not imported',
              });
          }
          if (r.mentions.length === 0)
            this.report.facts.unmapped.push({
              page: plan.rawName,
              key: r.key,
              value: r.text,
              why: 'no page is linked (only text)',
            });
          continue;
        }
        if (!def.fields.some((f) => f.key === t.property)) {
          this.report.facts.unmapped.push({
            page: plan.rawName,
            key: r.key,
            value: r.text,
            why: `a ${s.type} has no “${t.property}” field`,
          });
          continue;
        }
        if (t.value === 'entity') {
          const es = r.mentions.map((m) => this.pageEntity.get(m)).filter((x): x is string => !!x);
          if (es.length === 0) {
            this.report.facts.unmapped.push({
              page: plan.rawName,
              key: r.key,
              value: r.text,
              why: 'it names no imported page (an entity fact needs one)',
            });
            continue;
          }
          for (const e of es) add(t.property, { entity: e }, undated());
        } else add(t.property, { text: r.text }, undated());
        this.report.facts.mapped++;
      }
    }
    for (const a of aliases) add('alias', { text: a }, undated());
    // Life dates (the consistency check's readings of this subject's own pages).
    if (isPerson) {
      const cal = this.cal();
      for (const kind of ['birth', 'death'] as const) {
        if (!cal) break;
        const rs = (this.lifeDates.get(s.key) ?? []).filter((r) => r.kind === kind);
        if (rs.length === 0) continue;
        const dates = new Map<string, { date: DateSpec; text: string; legacy?: string }>();
        const bad: string[] = [];
        for (const r of rs) {
          if (r.unreadable || r.start === null) {
            // A legacy era date (1E–4E) the check left unread: converted through LEGACY_ERA_MAP, to the year (the
            // conversion's precision), and recorded as converted. Anything else is listed as unreadable.
            const l = textPoint(cal, r.valueText, this.eraMap);
            if ('date' in l && l.legacy) {
              dates.set(canonical(l.date), { date: l.date, text: r.valueText, legacy: l.legacy });
              this.report.lifeDates.legacy.push({ subject: s.name, kind, converted: l.legacy });
            } else bad.push(`“${r.valueText}”: ${r.unreadable ?? 'no date was read'}`);
            continue;
          }
          const d = readingDate(cal, r, this.margin);
          if ('why' in d) bad.push(`“${r.valueText}”: ${d.why}`);
          else dates.set(canonical(d.date), { date: d.date, text: r.valueText });
        }
        for (const b of bad) this.report.lifeDates.unreadable.push({ subject: s.name, kind, value: b });
        if (dates.size === 1) {
          const only = [...dates.values()][0]!;
          add(
            kind === 'birth' ? 'born' : 'died',
            { date: only.date },
            only.legacy ? { note: `converted from a legacy date: ${only.legacy}` } : {},
          );
          this.report.lifeDates.imported++;
        } else if (dates.size > 1)
          this.report.lifeDates.conflicting.push({
            subject: s.name,
            kind,
            values: [...dates.values()].map((d) => d.text),
          });
      }
    }
    // Former names (renames carry real-world times, never in-world dates: undated, ended by the present).
    for (const old of this.formerNames(s)) {
      add(
        'name',
        { text: old },
        {
          start: { kind: 'unknown' },
          ...(this.presentPoint ? { end: { kind: 'unknown', by: this.presentPoint } as DateSpec } : {}),
          note: NOTE,
        },
      );
      this.report.names.former++;
    }
    return { facts, links, aliases };
  }

  /**
   * The page an `lk://` link names: `lk://resources/<page>`, `lk://resources/<page>/docs/<document>`, or (W2a.1)
   * `lk://documents/<document>`, the page that holds that document.
   */
  private pageOfUri(uri: string | null): string | null {
    if (!uri) return null;
    const r = /^lk:\/\/resources?\/([A-Za-z0-9_-]+)/i.exec(uri);
    if (r) return r[1]!;
    const d = /^lk:\/\/documents?\/([A-Za-z0-9_-]+)/i.exec(uri);
    if (d) {
      if (!this.docPage) {
        this.docPage = new Map();
        for (const w of this.world.pages.values()) for (const id of w.docs.keys()) this.docPage.set(id, w.id);
      }
      return this.docPage.get(d[1]!) ?? null;
    }
    return /^lk:\/\/([A-Za-z0-9_-]+)$/i.exec(uri)?.[1] ?? null;
  }
  private docPage: Map<string, string> | null = null;

  private renamesByName: Map<string, string[]> | null = null;
  private formerNames(s: Subject): string[] {
    if (!this.renamesByName) {
      this.renamesByName = new Map();
      for (const r of this.bridge.renames(this.project.id)) {
        const to = normKey(classifyName(r.to).displayName);
        const from = classifyName(r.from).displayName;
        this.renamesByName.set(to, [...(this.renamesByName.get(to) ?? []), from]);
      }
    }
    const current = new Set([
      normKey(s.name),
      ...s.pages.map((p) => normKey(this.plans.get(p)!.display)),
      ...s.pages.map((p) => normKey(templated(this.plans.get(p)!.display)?.subject ?? '')),
    ]);
    const roles = new Set(
      s.pages.map((p) => normKey(templated(this.plans.get(p)!.display)?.role ?? '')).filter((r) => r !== ''),
    );
    const out = new Set<string>();
    const queue = [...current];
    const seen = new Set(queue);
    while (queue.length) {
      const n = queue.shift()!;
      for (const old of this.renamesByName.get(n) ?? []) {
        // A templated former name (`<Subject> - <Role>`) gave the subject's former name when its role is one of the
        // subject's pages' roles (or the subject has several pages); otherwise it is kept whole.
        const tpl = templated(old);
        const name = tpl && (s.pages.length > 1 || roles.has(normKey(tpl.role))) ? tpl.subject : old;
        if (!current.has(normKey(name))) out.add(name);
        if (!seen.has(normKey(old))) {
          seen.add(normKey(old));
          queue.push(normKey(old));
        }
      }
    }
    return [...out].sort();
  }

  private lifeDatesCache: Map<string, ReturnType<BridgeReader['lifeDates']>> | null = null;
  private get lifeDates() {
    if (!this.lifeDatesCache) {
      this.lifeDatesCache = new Map();
      for (const r of this.bridge.lifeDates(this.project.id)) {
        if (r.matchedAs !== 'page') continue;
        // A gap ("born: unestablished") is the consistency check's note of a missing date, not a reading.
        if (r.gap) {
          this.report.lifeDates.gaps++;
          continue;
        }
        const subject = this.plans.get(r.pageId)?.subject;
        if (!subject) continue;
        this.lifeDatesCache.set(subject, [...(this.lifeDatesCache.get(subject) ?? []), r]);
      }
    }
    return this.lifeDatesCache;
  }

  private async writeSubject(s: Subject) {
    const target = await this.targetOf(s);
    const fp = sha(
      canonical({
        v: IMPORT_VERSION,
        name: s.name,
        type: s.type,
        d: target.documents.map((d) => [d.uid, d.name, d.scope, d.blocks.map((b) => [b.uid, b.content])]),
        f: [...target.facts.entries()].sort(),
        l: target.links,
      }),
    );
    const w = this.svc.wiki(this.wiki).id;
    const key = `subject:${s.key}`;
    const had = this.svc.db
      .prepare('SELECT source FROM import_keys WHERE wiki_id = ? AND key = ?')
      .get(w, key) as { source: string } | undefined;
    this.countContent(s, target);
    if (had?.source === fp) {
      this.report.entities.unchanged++;
      return;
    }
    const entity = this.entityUid(s.key);
    const life = IMPORT_TYPES[s.type]?.incarnations ? derivedUid('e', `${this.wiki}|life:${s.key}`) : null;
    const ops: unknown[] = [];
    const blockMap: [string, string, string, string][] = [];
    // The entity's name and type.
    const row = this.svc.store.entity(entity);
    if (row.deleted)
      this.report.warnings.push(
        `${s.name}: its entity was deleted in the wiki; the import does not bring it back.`,
      );
    if (row.display_name !== s.name) {
      const nameUid = derivedUid('f', `${this.wiki}|name:${s.key}`);
      if (this.svc.store.versionOf('fact', nameUid) !== null)
        ops.push({ op: 'set_fact', fact: nameUid, value: { text: s.name } });
    }
    // Documents.
    const keep = new Set<string>();
    for (const d of target.documents) {
      keep.add(d.uid);
      const exists = this.svc.store.versionOf('document', d.uid) !== null;
      const docRef = exists ? d.uid : `$d${ops.length}`;
      if (!exists)
        ops.push({ op: 'create_document', ref: docRef, entity, name: d.name, scope: d.scope, uid: d.uid });
      else {
        const cur = this.svc.store.documentState(this.svc.store.document(d.uid));
        if (cur.name !== d.name || canonical(cur.scope) !== canonical(d.scope) || cur.deleted)
          ops.push({ op: 'update_document', document: d.uid, name: d.name, scope: d.scope, deleted: false });
      }
      ops.push(...this.blockOps(docRef, exists, d.blocks));
      for (const b of d.blocks) {
        blockMap.push([d.lkDoc, b.key, b.uid, '']);
        for (const p of b.parts) blockMap.push([d.lkDoc, p.key, b.uid, p.path]);
      }
    }
    // Documents imported before whose LegendKeeper document is gone.
    const prior = this.svc.db
      .prepare(
        "SELECT item_uid FROM import_keys WHERE wiki_id = ? AND key >= ? AND key < ? AND item_kind = 'document'",
      )
      .all(w, `doc:${s.key}:`, `doc:${s.key};`) as { item_uid: string }[];
    for (const p of prior)
      if (
        !keep.has(p.item_uid) &&
        this.svc.store.versionOf('document', p.item_uid) !== null &&
        !this.svc.store.document(p.item_uid).deleted
      ) {
        ops.push({ op: 'update_document', document: p.item_uid, deleted: true });
        this.report.documents.deleted++;
      }
    // Facts.
    const priorFacts = new Map(
      (
        this.svc.db
          .prepare(
            "SELECT key, item_uid, source FROM import_keys WHERE wiki_id = ? AND key >= ? AND key < ? AND item_kind = 'fact'",
          )
          .all(w, `fact:${s.key}:`, `fact:${s.key};`) as { key: string; item_uid: string; source: string }[]
      ).map((r) => [r.key, r]),
    );
    const factKeys: [string, string, string][] = [];
    for (const [k, f] of target.facts) {
      const fkey = `fact:${s.key}:${k}`;
      const uid = derivedUid('f', `${this.wiki}|${fkey}`);
      const src = sha(canonical(f));
      factKeys.push([fkey, uid, src]);
      const prev = priorFacts.get(fkey);
      priorFacts.delete(fkey);
      const subject = f.subject === 'life' && life ? life : entity;
      const body = {
        value: f.value,
        start: f.start ?? null,
        end: f.end ?? null,
        note: f.note ?? null,
      };
      if (!prev || this.svc.store.versionOf('fact', uid) === null) {
        ops.push({
          op: 'set_fact',
          subject,
          property: f.property,
          ...body,
          uid,
          ...(f.note ? { note: f.note } : { note: undefined }),
        });
        this.report.facts.written++;
      } else if (prev.source !== src) {
        ops.push({ op: 'set_fact', fact: uid, ...body });
        this.report.facts.written++;
      }
    }
    for (const gone of priorFacts.values())
      if (
        this.svc.store.versionOf('fact', gone.item_uid) !== null &&
        !this.svc.store.fact(gone.item_uid).deleted
      )
        ops.push({ op: 'retract_fact', fact: gone.item_uid });
    const clean = ops.map((o) => JSON.parse(JSON.stringify(o)) as unknown);
    if (clean.length) {
      try {
        this.svc.edit(
          this.wiki,
          { author: IMPORTER, summary: `Import: ${s.name} from snapshot ${this.world.newest.id}` },
          clean,
        );
        this.report.revisions++;
      } catch (e) {
        this.report.failures.push({ subject: s.name, why: e instanceof Error ? e.message : String(e) });
        return;
      }
    }
    // The import's own records: keys, the block map, links.
    const db = this.svc.db;
    db.transaction(() => {
      db.prepare(
        "INSERT INTO import_keys (wiki_id, key, item_kind, item_uid, source) VALUES (?, ?, 'entity', ?, ?) ON CONFLICT (wiki_id, key) DO UPDATE SET source = excluded.source",
      ).run(w, key, entity, fp);
      for (const d of target.documents)
        db.prepare(
          "INSERT OR REPLACE INTO import_keys (wiki_id, key, item_kind, item_uid, source) VALUES (?, ?, 'document', ?, '')",
        ).run(w, `doc:${s.key}:${d.key}`, d.uid);
      db.prepare('DELETE FROM import_keys WHERE wiki_id = ? AND key >= ? AND key < ? AND item_kind = ?').run(
        w,
        `fact:${s.key}:`,
        `fact:${s.key};`,
        'fact',
      );
      const putFact = db.prepare(
        "INSERT INTO import_keys (wiki_id, key, item_kind, item_uid, source) VALUES (?, ?, 'fact', ?, ?)",
      );
      for (const [k, u, src] of factKeys) putFact.run(w, k, u, src);
      for (const d of target.documents)
        db.prepare('DELETE FROM import_blocks WHERE wiki_id = ? AND lk_document = ?').run(w, d.lkDoc);
      const putBlock = db.prepare(
        'INSERT OR REPLACE INTO import_blocks (wiki_id, lk_document, lk_block, block_uid, path) VALUES (?, ?, ?, ?, ?)',
      );
      for (const [doc, k, u, p] of blockMap) putBlock.run(w, doc, k, u, p);
      const eid = this.svc.store.entity(entity).id;
      db.prepare('DELETE FROM links WHERE wiki_id = ? AND from_entity = ?').run(w, eid);
      const putLink = db.prepare(
        'INSERT OR IGNORE INTO links (wiki_id, from_entity, rel, to_entity) VALUES (?, ?, ?, ?)',
      );
      for (const l of target.links) putLink.run(w, eid, l.rel, this.svc.store.entity(l.to).id);
    })();
    if (had) this.report.entities.updated++;
    else this.report.entities.written++;
  }

  private countContent(s: Subject, target: Awaited<ReturnType<Importer['targetOf']>>) {
    if (s.event) {
      this.report.events.total++;
      if (s.event.date) this.report.events.dated++;
      return;
    }
    this.report.documents.total += target.documents.length;
    for (const d of target.documents) this.report.blocks.total += d.blocks.length;
    this.report.links += target.links.length;
  }

  /** The operations that make a document's blocks the target's, in order (insert, edit, delete, move). */
  private blockOps(
    doc: string,
    exists: boolean,
    target: { uid: string; content: BlockContent }[],
  ): unknown[] {
    const ops: unknown[] = [];
    const cur = exists
      ? (this.svc.db
          .prepare(
            'SELECT b.uid, b.content FROM blocks b JOIN documents d ON d.id = b.document_id WHERE d.uid = ? AND b.deleted = 0 ORDER BY b.position',
          )
          .all(doc) as { uid: string; content: string }[])
      : [];
    const curBy = new Map(cur.map((c) => [c.uid, c.content]));
    const want = new Set(target.map((t) => t.uid));
    for (const c of cur) if (!want.has(c.uid)) ops.push({ op: 'delete_block', block: c.uid });
    // Kept blocks out of order are moved after their predecessor; new ones inserted after theirs.
    const keptOrder = cur.map((c) => c.uid).filter((u) => want.has(u));
    const targetKept = target.map((t) => t.uid).filter((u) => curBy.has(u));
    const inOrder = keptOrder.join() === targetKept.join();
    let prev: string | null = null;
    let n = 0;
    for (const t of target) {
      const had = curBy.get(t.uid);
      if (had === undefined) {
        const gone = this.svc.store.versionOf('block', t.uid) !== null;
        const ref = `$${doc.replace(/^\$/, '')}_b${n++}`;
        if (gone) {
          // A block deleted before whose LegendKeeper block is back: a fresh uid (a uid is never reused).
          this.report.blocks.reborn++;
        }
        ops.push({
          op: 'insert_block',
          ref,
          document: doc,
          ...(prev ? { after: prev } : { after: null }),
          content: t.content,
          ...(gone ? {} : { uid: t.uid }),
        });
        prev = ref;
        this.report.blocks.written++;
        continue;
      }
      if (canonical(JSON.parse(had)) !== canonical(t.content)) {
        ops.push({ op: 'edit_block', block: t.uid, content: t.content });
        this.report.blocks.written++;
      }
      if (!inOrder)
        ops.push({ op: 'move_block', block: t.uid, ...(prev ? { after: prev } : { after: null }) });
      prev = t.uid;
    }
    return ops;
  }

  // ----------------------------------------------------------------------------------------- governance and working

  private async writeGovernance() {
    const w = this.svc.wiki(this.wiki).id;
    const resolve = this.resolver();
    for (const plan of this.plans.values()) {
      if (plan.disposition !== 'governance') continue;
      if (this.o.only && !this.o.only.has(plan.id)) continue;
      const page = this.world.pages.get(plan.id)!;
      // A listed page that is also a barrier (Arkona's root) gives only the tabs the pack names (W2a.1).
      const tabs = plan.claim?.tabs ? new Set(plan.claim.tabs) : null;
      const docs = await this.orderDocs(
        [...page.docs.values()].filter((d) => {
          if (d.type !== 'page' || isHiddenDocument(d.name)) return false;
          if (tabs && !tabs.has(d.id)) {
            this.notImportedContent(
              plan,
              'unlisted tab',
              'a tab of a page whose governance is only the tabs the pack names (this one it does not name)',
            );
            return false;
          }
          return true;
        }),
      );
      for (const d of docs) {
        const blocks = isObj(d.piece) && Array.isArray(d.piece.blocks) ? (d.piece.blocks as unknown[]) : [];
        const converted = convertBlocks(
          blocks,
          resolve,
          this.statsOf(plan),
          (u) => this.world.assets.get(u) ?? null,
        );
        const name = d.entry.name && (docs.length > 1 || tabs) ? d.entry.name : plan.display;
        const uid = derivedUid('d', `${this.wiki}|doc:${d.entry.id}`);
        const target = converted.map((b) => ({
          uid: derivedUid('b', `${this.wiki}|${d.entry.id}|${b.key}`),
          content: blockContentSchema.parse(b.content),
        }));
        const fp = sha(canonical({ v: IMPORT_VERSION, name, target }));
        const key = `gov:${d.entry.id}`;
        const had = this.svc.db
          .prepare('SELECT source FROM import_keys WHERE wiki_id = ? AND key = ?')
          .get(w, key) as { source: string } | undefined;
        this.report.governance.push(name);
        this.report.blocks.total += target.length;
        if (had?.source === fp) continue;
        const exists = this.svc.store.versionOf('document', uid) !== null;
        let docName = name;
        for (
          let i = 2;
          !exists &&
          this.svc.db
            .prepare(
              'SELECT 1 FROM documents WHERE wiki_id = ? AND entity_id IS NULL AND name = ? AND deleted = 0',
            )
            .get(w, docName);
          i++
        )
          docName = `${name} (${i})`;
        const ops: unknown[] = exists
          ? []
          : [{ op: 'create_document', ref: '$gov', kind: 'governance', name: docName, uid }];
        ops.push(...this.blockOps(exists ? uid : '$gov', exists, target));
        if (ops.length) {
          try {
            this.svc.edit(this.wiki, { author: IMPORTER, summary: `Import: governance “${name}”` }, ops);
            this.report.revisions++;
          } catch (e) {
            this.report.failures.push({ subject: name, why: e instanceof Error ? e.message : String(e) });
            continue;
          }
        }
        this.svc.db
          .prepare(
            "INSERT INTO import_keys (wiki_id, key, item_kind, item_uid, source) VALUES (?, ?, 'document', ?, ?) ON CONFLICT (wiki_id, key) DO UPDATE SET source = excluded.source",
          )
          .run(w, key, uid, fp);
      }
    }
  }

  private async writeWorking() {
    const w = this.svc.wiki(this.wiki).id;
    const resolve = this.resolver();
    for (const plan of this.plans.values()) {
      if (plan.disposition !== 'working') continue;
      if (this.o.only && !this.o.only.has(plan.id)) continue;
      const page = this.world.pages.get(plan.id)!;
      const docs = await this.orderDocs(
        [...page.docs.values()].filter((d) => d.type === 'page' && !isHiddenDocument(d.name)),
      );
      const converted = docs.map((d) => ({
        d,
        blocks: convertBlocks(
          isObj(d.piece) && Array.isArray(d.piece.blocks) ? (d.piece.blocks as unknown[]) : [],
          resolve,
          this.statsOf(plan),
          (u) => this.world.assets.get(u) ?? null,
        ),
      }));
      const fp = sha(
        canonical({
          v: IMPORT_VERSION,
          n: plan.rawName,
          s: plan.subject,
          c: converted.map((c) => [c.d.entry.id, c.blocks.map((b) => b.content)]),
        }),
      );
      const wkey = `work:${plan.id}`;
      const dkey = `draft:${plan.id}`;
      const ws = this.svc.db
        .prepare('SELECT item_uid FROM import_keys WHERE wiki_id = ? AND key = ?')
        .get(w, wkey) as { item_uid: string } | undefined;
      const draft = this.svc.db
        .prepare('SELECT item_uid, source FROM import_keys WHERE wiki_id = ? AND key = ?')
        .get(w, dkey) as { item_uid: string; source: string } | undefined;
      this.report.working.push({
        page: plan.rawName,
        subject: plan.subject ? (this.subjects.get(plan.subject)?.name ?? null) : null,
      });
      if (draft?.source === fp) continue;
      const workstream = ws?.item_uid ?? this.svc.workstream(this.wiki, plan.display);
      if (!ws)
        this.svc.db
          .prepare(
            "INSERT INTO import_keys (wiki_id, key, item_kind, item_uid) VALUES (?, ?, 'workstream', ?)",
          )
          .run(w, wkey, workstream);
      if (draft)
        this.svc.db
          .prepare("UPDATE revisions SET state = 'abandoned' WHERE uid = ? AND state = 'draft'")
          .run(draft.item_uid);
      const ops: unknown[] = [];
      const subjectUid = plan.subject ? this.entityUid(plan.subject) : null;
      let entityRef: string;
      if (subjectUid && this.svc.store.versionOf('entity', subjectUid) !== null) entityRef = subjectUid;
      else {
        const t = plan.referenceType ? typeOfReferenceType(plan.referenceType, this.categories) : null;
        ops.push({
          op: 'create_entity',
          ref: '$e',
          type: t && t in IMPORT_TYPES ? t : 'unclassified',
          name: templated(plan.display)?.subject ?? plan.display,
        });
        entityRef = '$e';
      }
      converted.forEach((c, i) => {
        const ref = `$d${i}`;
        ops.push({
          op: 'create_document',
          ref,
          entity: entityRef,
          name: `${plan.docName}${c.d.entry.name && converted.length > 1 && i > 0 ? `: ${c.d.entry.name}` : ''} (working)`,
        });
        let prev: string | null = null;
        c.blocks.forEach((b, j) => {
          const bref = `$b${i}_${j}`;
          ops.push({ op: 'insert_block', ref: bref, document: ref, after: prev, content: b.content });
          prev = bref;
        });
      });
      try {
        const rev = this.svc.openRevision(this.wiki, {
          author: IMPORTER,
          summary: `Working page “${plan.display}” (unapplied)`,
          workstream,
        });
        this.svc.addOperations(rev, ops);
        this.svc.db
          .prepare(
            "INSERT INTO import_keys (wiki_id, key, item_kind, item_uid, source) VALUES (?, ?, 'revision', ?, ?) ON CONFLICT (wiki_id, key) DO UPDATE SET item_uid = excluded.item_uid, source = excluded.source",
          )
          .run(w, dkey, rev, fp);
        this.report.drafts++;
      } catch (e) {
        this.report.failures.push({ subject: plan.rawName, why: e instanceof Error ? e.message : String(e) });
      }
    }
  }

  // ----------------------------------------------------------------------------------------- rulings and retired descriptions

  private entityByName(name: string): string | null {
    const k = normKey(name);
    for (const s of this.subjects.values())
      if (!s.event && normKey(s.name) === k) return this.entityUid(s.key);
    return null;
  }

  private writeRulings() {
    if (this.o.only) return;
    const w = this.svc.wiki(this.wiki).id;
    const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
    const items: { key: string; summary: string; words: string; at: number; subject: string }[] = [];
    for (const r of this.bridge.answers(this.project.id)) {
      const a = (() => {
        try {
          return JSON.parse(String(r.answer)) as Obj;
        } catch {
          return {};
        }
      })();
      const note = str(a.note)?.trim();
      const words =
        note || [str(r.question), str(a.side) ? `Answer: ${str(a.side)}` : null].filter(Boolean).join(' — ');
      if (!words) {
        this.report.rulings.skipped.push({ item: String(r.id), why: 'an answer with no words' });
        continue;
      }
      const at = typeof a.at === 'number' ? a.at : Date.parse(str(a.at) ?? '') || Number(r.created_at);
      items.push({
        key: `ruling:report:${String(r.id)}`,
        summary: `${String(r.subject)}: ${String(r.aspect)}`,
        words,
        at,
        subject: String(r.subject),
      });
    }
    for (const d of this.bridge.decisions(this.project.id)) {
      const note = str(d.note)?.trim();
      if (!note) {
        this.report.rulings.skipped.push({
          item: String(d.item_key),
          why: `a decision (${String(d.decision)}) with no words of the owner's`,
        });
        continue;
      }
      items.push({
        key: `ruling:decision:${String(d.item_key)}`,
        summary: `${String(d.subject) || String(d.item_key)}: ${String(d.decision)}${str(d.summary) ? ` (${str(d.summary)})` : ''}`,
        words: note,
        at: Number(d.decided_at),
        subject: String(d.subject),
      });
    }
    const ops: unknown[] = [];
    const keys: [string, string][] = [];
    for (const it of items) {
      const uid = derivedUid('w', `${this.wiki}|${it.key}`).replace(/^w_/, 'ru_');
      if (this.svc.db.prepare('SELECT 1 FROM rulings WHERE uid = ?').get(uid)) continue;
      const scope = it.subject ? this.entityByName(it.subject) : null;
      ops.push({
        op: 'create_ruling',
        summary: it.summary.slice(0, 500),
        words: it.words,
        decidedOn: day(it.at),
        uid,
        ...(scope ? { scope: [scope] } : {}),
      });
      keys.push([it.key, uid]);
    }
    if (ops.length) {
      this.svc.edit(
        this.wiki,
        { author: IMPORTER, summary: `Import: ${ops.length} rulings (the owner's answers and decisions)` },
        ops,
      );
      this.report.revisions++;
      const put = this.svc.db.prepare(
        "INSERT OR IGNORE INTO import_keys (wiki_id, key, item_kind, item_uid) VALUES (?, ?, 'ruling', ?)",
      );
      for (const [k, u] of keys) put.run(w, k, u);
    }
    this.report.rulings.imported = items.length;
  }

  private writeRetired() {
    if (this.o.only) return;
    const w = this.svc.wiki(this.wiki).id;
    const put = this.svc.db.prepare(
      `INSERT INTO retired_descriptions (wiki_id, source_id, subject, entity_id, terms, aliases, replacement_term, explanation, note, active, origin, created_at)
       VALUES (@w, @id, @subject, @entity, @terms, @aliases, @replacement, @explanation, @note, @active, @origin, @at)
       ON CONFLICT (wiki_id, source_id) DO UPDATE SET subject = excluded.subject, entity_id = excluded.entity_id, terms = excluded.terms,
         aliases = excluded.aliases, replacement_term = excluded.replacement_term, explanation = excluded.explanation, note = excluded.note,
         active = excluded.active, origin = excluded.origin`,
    );
    let n = 0;
    this.svc.db.transaction(() => {
      for (const r of this.bridge.retiredDescriptions(this.project.id)) {
        const page = str(r.identity_page_id);
        const e = page ? this.pageEntity.get(page) : this.entityByName(String(r.subject));
        put.run({
          w,
          id: String(r.id),
          subject: String(r.subject),
          entity: e && this.svc.store.versionOf('entity', e) !== null ? this.svc.store.entity(e).id : null,
          terms: str(r.terms) || '[]',
          aliases: str(r.aliases) || '[]',
          replacement: str(r.replacement_term) || str(r.replacement) || null,
          explanation: str(r.explanation) || null,
          note: str(r.note) ?? '',
          active: r.active === 0 ? 0 : 1,
          origin: str(r.origin) || 'owner',
          at: Number(r.created_at),
        });
        n++;
      }
    })();
    this.report.retired = n;
  }

  // ----------------------------------------------------------------------------------------- the record

  private recordPages() {
    const w = this.svc.wiki(this.wiki).id;
    const now = Date.now();
    const put = this.svc.db.prepare(
      `INSERT INTO import_pages (wiki_id, page_id, name, disposition, reason, entity_id, fingerprint, snapshot_id, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (wiki_id, page_id) DO UPDATE SET name = excluded.name, disposition = excluded.disposition, reason = excluded.reason,
         entity_id = excluded.entity_id, fingerprint = excluded.fingerprint, snapshot_id = excluded.snapshot_id, updated_at = excluded.updated_at
       WHERE import_pages.fingerprint != excluded.fingerprint OR import_pages.disposition != excluded.disposition`,
    );
    this.svc.db.transaction(() => {
      for (const p of this.plans.values()) {
        const wk: Working = this.world.pages.get(p.id)!;
        const fp = sha(
          canonical([
            wk.name,
            wk.resourceSha,
            wk.sidebarSha,
            [...wk.docs.values()].map((d) => d.sha256).sort(),
          ]),
        );
        const e =
          p.subject && (p.disposition === 'canon' || p.disposition === 'index')
            ? this.entityUid(p.subject)
            : null;
        const eid = e && this.svc.store.versionOf('entity', e) !== null ? this.svc.store.entity(e).id : null;
        put.run(w, p.id, p.rawName, p.disposition, p.reason, eid, fp, wk.sourceSnapshotId, now);
      }
      for (const [id, d] of this.world.deleted)
        put.run(
          w,
          id,
          d.name,
          'deleted',
          `deleted in LegendKeeper (snapshot ${d.snapshotId})`,
          null,
          'deleted',
          d.snapshotId,
          now,
        );
    })();
    this.collectReport();
  }

  private collectReport() {
    // One row per disposition and reason (each page under its own reason).
    const notImported = new Map<string, { disposition: string; reason: string; pages: string[] }>();
    for (const p of this.plans.values()) {
      if (['canon', 'index', 'working', 'governance'].includes(p.disposition)) continue;
      const k = `${p.disposition}\u0000${p.reason}`;
      const had = notImported.get(k) ?? { disposition: p.disposition, reason: p.reason, pages: [] };
      had.pages.push(p.rawName);
      notImported.set(k, had);
    }
    this.report.notImported = [...notImported.values()]
      .sort((a, b) => a.disposition.localeCompare(b.disposition) || a.reason.localeCompare(b.reason))
      .map((v) => ({
        disposition: v.disposition,
        reason: v.reason,
        count: v.pages.length,
        pages: v.pages.sort(),
      }));
    for (const [id, st] of this.pageStats) {
      const plan = this.plans.get(id)!;
      for (const [kind, v] of st.notImported)
        this.report.content.notImported.push({ page: plan.rawName, kind, reason: v.reason, count: v.count });
      for (const [k, n] of st.droppedMarks)
        this.report.content.droppedMarks[k] = (this.report.content.droppedMarks[k] ?? 0) + n;
      for (const [k, n] of st.flattened)
        this.report.content.flattened[k] = (this.report.content.flattened[k] ?? 0) + n;
      this.report.content.mergedCells += st.mergedCells;
      this.report.content.images += st.images;
      this.report.content.links += st.links;
      this.report.content.pageLinks += st.pageLinks;
      this.report.mentions.total += st.mentions;
      this.report.mentions.resolved += st.mentionsResolved;
      for (const u of st.unresolved) {
        const t = this.plans.get(u.resourceId);
        this.report.mentions.unresolved.push({
          page: plan.rawName,
          words: u.words,
          target: t ? `${t.rawName} (${t.disposition})` : `${u.resourceId} (not in the snapshot)`,
        });
      }
    }
    this.report.images = {
      inDocuments: this.report.content.images,
      inSidebars: this.report.sidebarImages.length,
      library: this.world.libraryAssets,
    };
    this.report.lifeDates.other = this.bridge.otherConsistencyFacts(this.project.id);
  }

  private wikiExists(): boolean {
    try {
      this.svc.wiki(this.wiki);
      return true;
    } catch {
      return false;
    }
  }

  private recordRun() {
    const w = this.svc.wiki(this.wiki).id;
    this.svc.db
      .prepare(
        'INSERT INTO import_runs (wiki_id, project_id, kind, base_snapshot, last_snapshot, started_at, finished_at, revisions, pages, report) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .run(
        w,
        this.project.id,
        this.report.kind,
        this.world.base.id,
        this.world.newest.id,
        Date.parse(this.report.startedAt),
        Date.now(),
        this.report.revisions,
        this.report.pages.total,
        JSON.stringify(this.report),
      );
  }

  /** The drift check: what the import would write, without writing (each subject's fingerprint against the wiki's). */
  private async compareOnly() {
    const w = (() => {
      try {
        return this.svc.wiki(this.wiki).id;
      } catch {
        return null;
      }
    })();
    for (const s of this.subjects.values()) {
      if (!this.wanted(s)) continue;
      const target = await this.targetOf(s);
      const fp = sha(
        canonical({
          v: IMPORT_VERSION,
          name: s.name,
          type: s.type,
          d: target.documents.map((d) => [d.uid, d.name, d.scope, d.blocks.map((b) => [b.uid, b.content])]),
          f: [...target.facts.entries()].sort(),
          l: target.links,
        }),
      );
      this.countContent(s, target);
      const had =
        w === null
          ? undefined
          : (this.svc.db
              .prepare('SELECT source FROM import_keys WHERE wiki_id = ? AND key = ?')
              .get(w, `subject:${s.key}`) as { source: string } | undefined);
      if (had?.source === fp) this.report.entities.unchanged++;
      else
        this.report.drift.push({
          subject: s.name,
          why: had ? 'its pages changed since the wiki was imported' : 'not in the wiki yet',
        });
    }
    this.collectReport();
  }
}

/**
 * The sanity guard's thresholds as the bridge would use them (the Settings page's value, else the environment's, else
 * the default), each read by its schema field: a value out of range falls back to the default.
 */
export function guardFrom(bridge: Pick<BridgeReader, 'setting'>): GuardThresholds {
  const read = (key: string, dflt: number): number => {
    const raw = bridge.setting(key);
    const field = schemaField('tools', key);
    const text = typeof raw === 'string' ? raw : typeof raw === 'number' ? String(raw) : null;
    if (text === null || !field) return dflt;
    const r = field.safeParse(text);
    return r.success && typeof r.data === 'number' ? r.data : dflt;
  };
  return {
    minPages: read('WIKI_IMPORT_GUARD_MIN_PAGES', DEFAULT_GUARD.minPages),
    maxGovernanceShare: read('WIKI_IMPORT_MAX_GOVERNANCE_SHARE', DEFAULT_GUARD.maxGovernanceShare),
    maxDispositionShare: read('WIKI_IMPORT_MAX_DISPOSITION_SHARE', DEFAULT_GUARD.maxDispositionShare),
  };
}

/** Runs the import (see the module comment). */
export async function runImport(
  svc: WikiService,
  bridge: BridgeReader,
  source: SnapshotSource,
  o: ImportOptions = {},
): Promise<ImportReport> {
  return new Importer(svc, bridge, source, o).run();
}
