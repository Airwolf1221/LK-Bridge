/**
 * I1 (ADR 0094): inconsistencies in free prose.
 *
 * - **Part 1, retired descriptions** (`retiredItems`, the nightly audits' `retired_descriptions` category): the owner's
 *   declarations (./store.ts) and every sentence governed by the subject that still uses a retired term
 *   (./retired.ts, arkona_consistency's attribution). Free: the consistency world and the full-text index.
 * - **Part 2, agents' reports and sweeps** (`queue`, `context`, `report`, `markChecked`, `agentDecisions`): agents read
 *   a subject's authority pages and every passage that mentions it, report one inconsistency from that evidence, and
 *   mark the subject checked. No LegendKeeper request, no budget. No agent can fix or decide anything.
 * - **Part 3, the Inconsistencies pane** (`items`, `decide`, `reopen`, `fix`): the consistency findings, the retired-
 *   description findings and the agents' reports in one list; Fix is one job the owner confirms (./fix.ts), Intentional
 *   and Dismiss are recorded and suppress re-reports. Every decision is audited.
 *
 * I1.1 (ADR 0096): the sweeps no longer hold the event loop. The world and the subjects are kept per project while
 * nothing they depend on changes (the consistency world's stamp, the declarations, the scope); each subject's passages
 * are cached by a fingerprint of what they depend on (its names, the pages holding them, each page's content and scope),
 * bounded by INCONSISTENCY_CACHE_MAX_PASSAGES; each subject's digest is stored (migration 5720) and precomputed in the
 * background after the full-text index changes, so the queue compares stored digests with the checks. The work is steps
 * run by `runSliced` (never a stretch much past SLICE_MS), and one inconsistency computation runs per project at a time.
 */
import { createHash, randomUUID } from 'node:crypto';
import type { Db } from '../db/open.js';
import { pageUnits } from '../appraisal/fts.js';
import { FullText } from '../appraisal/fts.js';
import type { TextUnit } from '../appraisal/extract.js';
import type { Consistency, World } from '../consistency/service.js';
import { MAIN } from '../consistency/service.js';
import { isNonCurrent, type MatchedAs, type NameIndex } from '../consistency/extract.js';
import { nameKeyOf } from '../packs/naming/namesakes.js';
import { textKey } from '../packs/engine/text.js';
import { runSliced, Slicer, type Steps } from '../observability/slices.js';
import { ProjectLock, WeighedCache } from './cache.js';
import type { AuditStore } from '../audits/store.js';
import type { Finding } from '../audits/types.js';
import {
  findTerms,
  folded,
  isRetirementStatement,
  mayHoldTerms,
  retiredMentions,
  type MentionKind,
} from './retired.js';
import {
  InconsistencyError,
  InconsistencyStore,
  type Decision,
  type DeclarationInput,
  type ReportPassage,
  type RetiredDeclaration,
  type StoredDecision,
  type StoredDigest,
  type StoredReport,
} from './store.js';

type Obj = Record<string, unknown>;

export const RETIRED_CODES = ['retired_description', 'retired_description_negated'] as const;
export type RetiredCode = (typeof RETIRED_CODES)[number];
/** `INCONSISTENCY_REPORTS_PER_RUN_MAX`' default. */
export const DEFAULT_REPORTS_PER_RUN = 20;
export const QUEUE_MAX = 50;
export const CONTEXT_MAX = 500;
export const MARK_MAX = 50;
/** The most terms one declaration holds. */
export const TERMS_MAX = 20;
/** I1.1: `INCONSISTENCY_CACHE_MAX_PASSAGES`' default (about 25 MB of cached passages). */
export const DEFAULT_CACHE_MAX_PASSAGES = 50_000;
/**
 * I1.1: the version of the passages' computation, part of every generation and fingerprint (a change here recomputes the
 * stored digests; the digests themselves are computed as before, so the agents' checks stay valid).
 */
const PASSAGES_VERSION = 1;
/** I1.1: passages handled between two places a sliced pass may stop. */
const STEP_PASSAGES = 32;

const sha1 = (s: string) => createHash('sha1').update(s).digest('hex');
const tidy = (s: string) => s.replace(/\s+/g, ' ').trim();
const clip = (s: string, n = 400) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** A passage's stable id: its page, its place (document and block, or sidebar field) and its text. */
export function passageId(
  projectId: string,
  pageId: string,
  documentId: string | null,
  blockId: string | null,
  field: string | null,
  text: string,
): string {
  return `ps_${sha1([projectId, pageId, documentId ?? '', blockId ?? '', field ?? '', tidy(text)].join('\u0001')).slice(0, 16)}`;
}

/**
 * A text's sentences, each with its closing punctuation (as it reads on the page; the Fix finds it there again). The
 * same breaks as arkona_consistency's `sentences` (a "c." or "ca." never ends one).
 */
export function passageSentences(text: string): string[] {
  return text
    .split(/(?<!\b(?:c|ca|approx|St|Dr|Mr|Mrs|Ms)[.!?]+["”’)]*)(?<=[.!?]+["”’)]*)\s+(?=\S)/u)
    .map(tidy)
    .filter((s) => s !== '');
}

/** One passage: a sentence of a block, or a sidebar field's value. */
export interface Passage {
  readonly id: string;
  readonly pageId: string;
  readonly pageName: string;
  readonly lifecycle: string | null;
  readonly documentId: string | null;
  readonly blockId: string | null;
  readonly field: string | null;
  readonly section: string | null;
  readonly text: string;
  /** On one of the subject's authority pages. */
  readonly authority: boolean;
  /** Names the subject (by one of its names). */
  readonly mentions: boolean;
}

/** Why a page or passage is left out (as arkona_consistency leaves them out). */
export type Exclusion = 'archived' | 'legacy' | 'design' | 'pre-rewrite' | 'narrative' | 'other continuity';
export const INCLUDABLE = ['archived', 'legacy', 'design', 'pre-rewrite'] as const;
export type Includable = (typeof INCLUDABLE)[number];

/** A subject: a current character (by its identity page), or a subject of a retired description that is none. */
export interface Subject {
  readonly key: string;
  readonly name: string;
  readonly identityPageId: string | null;
  /** The texts of its names (full names, aliases, and the given name when no one else of its continuity has it). */
  readonly names: readonly string[];
  /** The keys a mention may be governed by. */
  readonly keys: ReadonlySet<string>;
  /** Keys that count only on its own pages (a given name another character shares, a title). */
  readonly ownOnly: ReadonlySet<string>;
  readonly authorityPageIds: ReadonlySet<string>;
  readonly declarations: readonly RetiredDeclaration[];
}

/** One finding of Part 1, as the audits receive it. */
export interface RetiredAuditItem {
  readonly code: RetiredCode;
  readonly key: string;
  readonly pageId: string;
  readonly documentId: string | null;
  readonly blockId: string | null;
  readonly message: string;
  readonly evidence: Readonly<Record<string, unknown>>;
}

/** One item of the Inconsistencies pane. */
export interface PaneItem {
  readonly key: string;
  readonly source: 'rule' | 'agent';
  readonly kind: 'consistency' | 'retired' | 'report';
  readonly subject: string;
  readonly subjectKey: string;
  readonly state: 'open' | Decision;
  readonly summary: string;
  readonly code: string | null;
  readonly findingId: number | null;
  readonly reportId: string | null;
  readonly authority: { readonly id: string; readonly name: string } | null;
  /** The passages involved, side by side (a stale one carries its suggested correction). */
  readonly passages: readonly (Obj & { readonly role: 'authority' | 'stale' })[];
  readonly reasoning: string | null;
  readonly agent: string | null;
  readonly decision: StoredDecision | null;
  /** What the pane offers: `fix` (Fix), `pick` (arkona_consistency's "Pick the right value"). */
  readonly fix: 'fix' | 'pick' | null;
  readonly negated?: boolean;
  readonly createdAt: string | null;
}

/** What a Fix does (./fix.ts, set by the runtime with the tool layer). */
export type InconsistencyFixer = (
  projectId: string,
  target: {
    readonly pageId: string;
    readonly pageName: string;
    readonly documentId: string | null;
    readonly blockId: string | null;
    readonly field: string | null;
    readonly before: string;
    readonly after: string;
    readonly title: string;
  },
) => Promise<{ readonly jobId?: string; readonly proposalId?: string; readonly summary: string | null }>;

/** I1.1: what a page's entry in the overlay says of its content (the hashes of its pieces). */
interface PageContent {
  readonly resourceSha?: string | null;
  readonly sidebarSha?: string | null;
  readonly documents?: readonly { readonly sha256?: string }[];
}

export interface InconsistencyDeps {
  readonly db: Db;
  readonly consistency: Pick<Consistency, 'world'> & {
    /**
     * I1.1: what the consistency world is built from, brought up to date (the index caught up); null when it cannot be
     * built or is not to be kept. Absent: the world is built for every call.
     */
    readonly worldStamp?: (projectId: string) => Promise<string | null>;
    readonly d: {
      readonly appraisal: {
        readonly index: {
          pages(projectId: string): ReadonlyMap<string, unknown>;
          /** The index's state: its build time is part of every fingerprint. */
          state?(projectId: string): { readonly builtAt: number } | null;
        };
      };
    };
  };
  readonly audits?: () => { readonly store: AuditStore } | null;
  readonly reportsPerRunMax: () => number;
  /** I1.1: INCONSISTENCY_CACHE_MAX_PASSAGES (read on each use). Absent: the default. */
  readonly cacheMaxPassages?: () => number;
  /** P1 (ADR 0095): whether background work may run for the project (not for a sandbox project). Absent: yes. */
  readonly runsFor?: (projectId: string) => boolean;
  readonly now: () => number;
  readonly audit?: (
    actor: string,
    action: string,
    target: string | null,
    before?: unknown,
    after?: unknown,
  ) => void;
}

/** I1.1: a subject's passages and what was left out (one scope), cached by the subject's fingerprint. */
interface SubjectResult {
  readonly passages: readonly Passage[];
  readonly excluded: Partial<Record<Exclusion, number>>;
  /** The passages as the context lists them (authority pages first, then by page), made once. */
  sorted?: readonly Passage[];
}

/** I1.1: one passage of a page as the sweeps read it (cached per page content), with its text folded in lower case. */
interface PagePassage {
  readonly unit: TextUnit;
  readonly text: string;
  readonly id: string;
  readonly nonCurrent: boolean;
  readonly lower: string;
}

/** I1.1: a subject's digest and passage count (the default scope). */
interface SubjectDigest {
  readonly digest: string;
  readonly passages: number;
}

/**
 * I1.1: everything a sweep works from while nothing it depends on changes: the consistency world, the subjects and the
 * scope, with what was learnt of them (each subject's candidate pages, fingerprint and digest).
 */
interface Generation {
  /** What it was built from (the world's stamp, the declarations, the scope); unique when it cannot be kept. */
  readonly key: string;
  readonly kept: boolean;
  readonly w: World;
  readonly subjects: readonly Subject[];
  readonly inScope: ReadonlyMap<string, unknown>;
  /** What every fingerprint shares: the computation's version, the index's build, the pre-rewrite rule. */
  readonly env: string;
  readonly candidates: Map<string, readonly string[]>;
  readonly fingerprints: Map<string, string>;
  readonly digests: Map<string, SubjectDigest>;
  /** Each page's full-text rows (first, last, count), read once. */
  readonly rows: Map<string, string>;
}

/** A principal reporting or marking (from the connection's token). */
export interface Reporter {
  readonly principalId: string;
  readonly label: string;
}

export interface ReportInput {
  readonly subject: string;
  readonly aspect: string;
  readonly conflict: string;
  readonly reasoning: string;
  readonly authorityPageId: string;
  readonly passages: readonly {
    readonly passageId: string;
    readonly role: 'authority' | 'stale';
    readonly correction?: string | undefined;
  }[];
  readonly run?: string;
}

const encodeCursor = (o: Obj) => Buffer.from(JSON.stringify(o)).toString('base64url');
const decodeCursor = (s: string): { n: string; k: string } => {
  try {
    const o = JSON.parse(Buffer.from(s, 'base64url').toString('utf8')) as { n?: unknown; k?: unknown };
    if (typeof o.n === 'string' && typeof o.k === 'string') return { n: o.n, k: o.k };
  } catch {
    // fall through
  }
  throw new InconsistencyError(
    400,
    'INVALID_CURSOR',
    'That cursor is not one the sweep queue gave; start again without one.',
  );
};

/** The run a report or a check belongs to: the agent's own label, or the principal and today's date. */
export const runOf = (r: Reporter, run: string | undefined, now: number): string =>
  run && run.trim() !== ''
    ? run.trim().slice(0, 64)
    : `${r.principalId}:${new Date(now).toISOString().slice(0, 10)}`;

/** The pane's item key of a retired-description finding (from its evidence). */
const retiredItemKey = (key: string) => `rd:${key}`;

export class Inconsistencies {
  readonly store: InconsistencyStore;
  private readonly fts: FullText;
  private fixer: InconsistencyFixer | null = null;
  /** I1.1: one inconsistency computation per project at a time. */
  private readonly lock = new ProjectLock();
  /** I1.1: each project's current generation. */
  private readonly generations = new Map<string, Generation>();
  /** I1.1: subjects' passages by fingerprint and scope, bounded by INCONSISTENCY_CACHE_MAX_PASSAGES. */
  private readonly results: WeighedCache<SubjectResult | readonly PagePassage[]>;
  private readonly scopeKeys = new WeakMap<object, string>();
  private scheduler: ((projectId: string) => void) | null = null;
  private unitsReader: ReturnType<typeof pageUnits> | null = null;
  private rowsQuery: { get(...args: unknown[]): unknown } | null = null;
  /** How many subjects' passages were worked out (not found in the cache): the precompute's account. */
  private workedOut = 0;

  constructor(readonly d: InconsistencyDeps) {
    this.store = new InconsistencyStore(d.db, d.now);
    this.fts = new FullText(d.db);
    this.results = new WeighedCache(() => d.cacheMaxPassages?.() ?? DEFAULT_CACHE_MAX_PASSAGES);
    // A declaration names subjects and their pages: the generation goes, and the digests are worked out again.
    this.store.onDeclarationsChanged = (projectId) => {
      this.generations.delete(projectId);
      this.schedulePrecompute(projectId);
    };
  }

  /** I1.1: who runs the background precompute (the runtime's background runner, debounced). */
  setScheduler(fn: ((projectId: string) => void) | null): void {
    this.scheduler = fn;
  }

  /** I1.1: the background precompute asked for (after the full-text index changed); nothing without a scheduler. */
  schedulePrecompute(projectId: string): void {
    if (this.d.runsFor?.(projectId) === false) return;
    this.scheduler?.(projectId);
  }

  /** I1.1: what is cached now (the measurements and the tests). */
  cacheStats(): { readonly results: number; readonly passages: number; readonly generations: number } {
    return { results: this.results.size, passages: this.results.weight, generations: this.generations.size };
  }

  setFixer(f: InconsistencyFixer): void {
    this.fixer = f;
  }

  // ============================================================================================ subjects

  /** The name index `resolveName` reads: every character's names and given names, and the declarations' own subjects. */
  private nameIndex(w: World, extra: readonly Subject[]): NameIndex {
    const more = new Set<string>();
    for (const s of extra) if (!s.identityPageId) for (const k of s.keys) more.add(k);
    return {
      lookup: (k: string): MatchedAs | null =>
        w.names.has(k) || more.has(k) ? 'name' : w.given.has(k) ? 'given' : null,
    };
  }

  /** Every subject: the current characters of Main CANON, and each declaration's subject that is no character. */
  subjects(w: World, decls: readonly RetiredDeclaration[]): Subject[] {
    const byIdentity = new Map<string, RetiredDeclaration[]>();
    const others = new Map<string, RetiredDeclaration[]>();
    for (const d of decls) {
      // Stored without one (before the pack's rules were approved): resolved as a new declaration is.
      const named = [...(w.names.get(nameKeyOf(d.subject)) ?? [])];
      const id =
        d.identityPageId ??
        d.authorityPageIds.map((p) => w.ownerOf(p)).find((x): x is string => typeof x === 'string') ??
        (named.length === 1 ? named[0]! : null);
      if (id && w.byIdentity.has(id)) byIdentity.set(id, [...(byIdentity.get(id) ?? []), d]);
      else {
        const k = nameKeyOf(d.subject);
        others.set(k, [...(others.get(k) ?? []), d]);
      }
    }
    const out: Subject[] = [];
    for (const c of w.characters) {
      const id = c.identity.id;
      if (w.continuityOf(id) !== MAIN) continue;
      const keys = new Set<string>();
      const ownOnly = new Set<string>();
      const names: string[] = [];
      const add = (t: string | null | undefined, only = false) => {
        if (!t || t.trim() === '') return;
        const k = nameKeyOf(t);
        if (k === '') return;
        const sharing = new Set([...(w.names.get(k) ?? []), ...(w.given.get(k) ?? [])]);
        keys.add(k);
        if (only || sharing.size > 1 || w.titleLike(k)) ownOnly.add(k);
        else if (!names.includes(t)) names.push(t);
      };
      for (const n of [...c.names.full, ...c.names.aliases]) add(n);
      if (c.names.given && c.names.surname) {
        add(`${c.names.given} ${c.names.surname}`);
        add(`${c.names.surname} ${c.names.given}`);
      }
      // I1 (ADR 0094 decision 3): a given name alone counts on another page only when no one else of the continuity has
      // it (arkona_consistency counts it on the character's own pages only); a declaration's terms are the owner's.
      add(c.names.given);
      const ds = byIdentity.get(id) ?? [];
      // I1 (ADR 0094 decision 3): the names a declaration lists are the owner's word that they mean this subject, on
      // every page, even one another character shares (Mehrana I and II share "Mehrana" and "Mehrana al-Khalid").
      for (const a of ds.flatMap((d) => d.aliases)) {
        const k = nameKeyOf(a);
        if (k === '') continue;
        keys.add(k);
        ownOnly.delete(k);
        if (!names.includes(a)) names.push(a);
      }
      out.push({
        key: `page:${id}`,
        name: c.subject || c.identity.name,
        identityPageId: id,
        names,
        keys,
        ownOnly,
        authorityPageIds: new Set([id, ...ds.flatMap((d) => d.authorityPageIds)]),
        declarations: ds,
      });
    }
    for (const [k, ds] of others) {
      const keys = new Set<string>();
      const ownOnly = new Set<string>();
      const names: string[] = [];
      for (const n of [ds[0]!.subject, ...ds.flatMap((d) => d.aliases)]) {
        const nk = nameKeyOf(n);
        if (nk === '') continue;
        keys.add(nk);
        // A name a character has counts only on the subject's own (authority) pages.
        if (w.names.has(nk) || w.given.has(nk)) ownOnly.add(nk);
        else if (!names.includes(n)) names.push(n);
      }
      out.push({
        key: `name:${k}`,
        name: ds[0]!.subject,
        identityPageId: null,
        names,
        keys,
        ownOnly,
        authorityPageIds: new Set(ds.flatMap((d) => d.authorityPageIds)),
        declarations: ds,
      });
    }
    return out.sort((a, b) => textKey(a.name).localeCompare(textKey(b.name)) || a.key.localeCompare(b.key));
  }

  /** The subject a caller named: an identity page id, `page:<id>`, `name:<key>`, or a name (refused when ambiguous). */
  resolveSubject(subjects: readonly Subject[], q: string): Subject {
    const t = q.trim();
    const exact = subjects.find((s) => s.key === t || s.identityPageId === t || s.key === `page:${t}`);
    if (exact) return exact;
    const k = nameKeyOf(t);
    const hits = subjects.filter((s) => s.keys.has(k) && !s.ownOnly.has(k));
    const loose = hits.length > 0 ? hits : subjects.filter((s) => s.keys.has(k));
    if (loose.length === 1) return loose[0]!;
    if (loose.length > 1)
      throw new InconsistencyError(
        409,
        'SUBJECT_AMBIGUOUS',
        `“${q}” names several subjects: pass one’s key.`,
        {
          candidates: loose.slice(0, 20).map((s) => ({ key: s.key, name: s.name })),
        },
      );
    throw new InconsistencyError(
      404,
      'SUBJECT_NOT_FOUND',
      `No current Main CANON character or retired-description subject is named “${q}”.`,
    );
  }

  /** Whether a mention governed by `key` on `pageId` is the subject's. */
  private acceptor(w: World, s: Subject, pageId: string): (key: string, as: MatchedAs) => boolean {
    const own =
      s.authorityPageIds.has(pageId) || (s.identityPageId !== null && w.ownerOf(pageId) === s.identityPageId);
    return (key) => s.keys.has(key) && (own || !s.ownOnly.has(key));
  }

  /** A page's own subject is this subject (its sidebar facts describe it). */
  private ownPage(w: World, s: Subject, pageId: string): boolean {
    return (
      s.authorityPageIds.has(pageId) || (s.identityPageId !== null && w.ownerOf(pageId) === s.identityPageId)
    );
  }

  // ============================================================================================ scope and passages

  /** Why a page is left out, or null. Working pages stay in (labelled), as arkona_consistency keeps them. */
  private pageExclusion(w: World, inScope: ReadonlyMap<string, unknown>, pageId: string): Exclusion | null {
    if (!inScope.has(pageId)) return 'narrative';
    const p = w.page(pageId);
    if (p.area === 'legacy') return 'legacy';
    if (p.area === 'design') return 'design';
    if (p.lifecycle === 'Archived') return 'archived';
    if (w.continuityOf(pageId) !== MAIN) return 'other continuity';
    return null;
  }

  private leaveOutPreRewrite(w: World): boolean {
    return w.rules.nonCurrent?.exclude === true;
  }

  /** A page's passages: each sentence of its text blocks, and each sidebar field. */
  private passagesOf(
    w: World,
    units: readonly TextUnit[],
    pageId: string,
  ): { unit: TextUnit; text: string; id: string; nonCurrent: boolean }[] {
    const out: { unit: TextUnit; text: string; id: string; nonCurrent: boolean }[] = [];
    for (const u of units) {
      if (u.unit !== 'text' && u.unit !== 'fact') continue;
      const nonCurrent = isNonCurrent(u.section, w.compiled.nonCurrent);
      const texts = u.unit === 'fact' ? [tidy(u.text)] : passageSentences(u.text);
      for (const text of texts) {
        if (text === '') continue;
        out.push({
          unit: u,
          text,
          id: passageId(
            w.projectId,
            pageId,
            u.documentId,
            u.blockId,
            u.unit === 'fact' ? u.field : null,
            text,
          ),
          nonCurrent,
        });
      }
    }
    return out;
  }

  /** The pages whose text holds any of the phrases (the full-text index; a phrase's words in order). */
  private *pagesHolding(projectId: string, phrases: readonly string[]): Steps<Set<string>> {
    const out = new Set<string>();
    for (const p of phrases) {
      const value = p
        .split(/[\s\p{Pd}]+/u)
        .filter((x) => x !== '')
        .join(' ');
      if (value === '') continue;
      // One query at a time, its rows read whole: a turn between two never leaves a statement open.
      for (const id of this.fts.pagesFor(projectId, { value, phrase: true }).keys()) out.add(id);
      yield;
    }
    return out;
  }

  /** The texts a subject is found by: its names, and on its own pages the names it shares too. */
  private nameTexts(s: Subject): string[] {
    return [...new Set([...s.names, ...[...s.keys].filter((k) => s.ownOnly.has(k))])];
  }

  /** The pages that may hold a subject's passages (holding one of its names, and its authority pages), in order. */
  private *candidatePages(g: Generation, s: Subject): Steps<readonly string[]> {
    const hit = g.candidates.get(s.key);
    if (hit) return hit;
    const pages = yield* this.pagesHolding(g.w.projectId, [...s.names, ...this.nameTexts(s)]);
    for (const id of s.authorityPageIds) pages.add(id);
    const sorted = [...pages].sort();
    g.candidates.set(s.key, sorted);
    return sorted;
  }

  /** A page's full-text rows (first, last and count): they change whenever the page is indexed again. */
  private pageRows(g: Generation, pageId: string): string {
    let r = g.rows.get(pageId);
    if (r === undefined) {
      this.rowsQuery ??= this.d.db.prepare(
        `SELECT MIN(fts_rowid) AS lo, MAX(fts_rowid) AS hi, COUNT(*) AS n FROM appraisal_fts_rows
         WHERE project_id = ? AND page_id = ?`,
      );
      const x = this.rowsQuery.get(g.w.projectId, pageId) as {
        lo: number | null;
        hi: number | null;
        n: number;
      };
      r = `${x.lo ?? ''}-${x.hi ?? ''}-${x.n}`;
      g.rows.set(pageId, r);
    }
    return r;
  }

  /** What a page's passages are made from: its pieces' hashes in the overlay and its rows in the full-text index. */
  private contentOf(g: Generation, pageId: string): string {
    const c = g.inScope.get(pageId) as PageContent | undefined;
    const pieces = c
      ? `${c.resourceSha ?? ''}/${c.sidebarSha ?? ''}/${(c.documents ?? []).map((d) => d.sha256 ?? '').join(',')}`
      : '';
    return `${pieces}|${this.pageRows(g, pageId)}`;
  }

  /**
   * I1.1: a page's passages (its sentences and sidebar fields, with their ids), worked out once per content and shared by
   * every subject the page names (kept in the passages' cache, by the page's content).
   */
  private pagePassages(g: Generation, pageId: string): readonly PagePassage[] {
    const key = `page|${g.env}|${g.w.projectId}|${pageId}|${this.contentOf(g, pageId)}`;
    const hit = this.results.get(key);
    if (hit) return hit as readonly PagePassage[];
    this.unitsReader ??= pageUnits(this.d.db, 'indexed');
    const units = this.unitsReader(g.w.projectId, pageId);
    const out: PagePassage[] = this.passagesOf(g.w, units, pageId).map((p) => ({
      ...p,
      lower: folded(p.text).flat.toLowerCase(),
    }));
    this.results.set(key, out, Math.max(1, out.length));
    return out;
  }

  /**
   * I1.1: the fingerprint of everything a subject's passages depend on: its names and keys, its authority pages, and
   * each page that may hold them with its scope (why it is left out), whether it is the subject's own, its name and
   * lifecycle, and its content; with the computation's version, the index's build and the pre-rewrite rule. Equal
   * fingerprints, equal passages: a change elsewhere in the world leaves the subject's cached passages and digest valid.
   */
  private *fingerprintSteps(g: Generation, s: Subject): Steps<string> {
    const hit = g.fingerprints.get(s.key);
    if (hit) return hit;
    const pages = yield* this.candidatePages(g, s);
    const rows: unknown[] = [];
    let n = 0;
    for (const pageId of pages) {
      if (++n % 64 === 0) yield;
      const info = g.w.page(pageId);
      rows.push([
        pageId,
        this.pageExclusion(g.w, g.inScope, pageId),
        this.ownPage(g.w, s, pageId),
        s.authorityPageIds.has(pageId),
        info.name,
        info.lifecycle,
        this.contentOf(g, pageId),
      ]);
    }
    const fp = sha1(
      JSON.stringify([
        g.env,
        s.key,
        s.names,
        [...s.keys].sort(),
        [...s.ownOnly].sort(),
        [...s.authorityPageIds].sort(),
        rows,
      ]),
    ).slice(0, 24);
    g.fingerprints.set(s.key, fp);
    return fp;
  }

  /**
   * Every passage of a subject: on its authority pages (and its own pages) every passage, elsewhere every sentence that
   * names it; with what was left out, by reason. As steps: a page at a time, and within a long page every few passages.
   */
  private *passageSteps(
    g: Generation,
    s: Subject,
    include: ReadonlySet<Includable>,
  ): Steps<{ passages: Passage[]; excluded: Partial<Record<Exclusion, number>> }> {
    const w = g.w;
    const nameTexts = this.nameTexts(s);
    const pages = yield* this.candidatePages(g, s);
    const excluded: Partial<Record<Exclusion, number>> = {};
    const passages: Passage[] = [];
    for (const pageId of pages) {
      const why = this.pageExclusion(w, g.inScope, pageId);
      if (why && !(include as ReadonlySet<string>).has(why)) {
        excluded[why] = (excluded[why] ?? 0) + 1;
        continue;
      }
      const own = this.ownPage(w, s, pageId);
      const authority = s.authorityPageIds.has(pageId);
      const accept = this.acceptor(w, s, pageId);
      const info = w.page(pageId);
      const names = own ? nameTexts : s.names;
      let n = 0;
      // The page's units are read whole (`all`): a turn inside the loop never leaves a statement open.
      for (const p of this.pagePassages(g, pageId)) {
        if (++n % STEP_PASSAGES === 0) yield;
        // A quick test first (no name's first word in it: no mention), then the names' patterns.
        const mentions =
          mayHoldTerms(p.lower, names) &&
          findTerms(p.text, names).some((m) => accept(nameKeyOf(m.text), 'name'));
        if (!own && !mentions) continue;
        if (p.nonCurrent && this.leaveOutPreRewrite(w) && !include.has('pre-rewrite')) {
          excluded['pre-rewrite'] = (excluded['pre-rewrite'] ?? 0) + 1;
          continue;
        }
        passages.push({
          id: p.id,
          pageId,
          pageName: info.name,
          lifecycle: info.lifecycle,
          documentId: p.unit.documentId,
          blockId: p.unit.blockId,
          field: p.unit.unit === 'fact' ? p.unit.field : null,
          section: p.unit.section,
          text: p.text,
          authority,
          mentions,
        });
      }
      yield;
    }
    return { passages, excluded };
  }

  /** A subject's passages in a scope: from the cache when its fingerprint is unchanged, else worked out (and kept). */
  private *resultSteps(g: Generation, s: Subject, include: ReadonlySet<Includable>): Steps<SubjectResult> {
    const fp = yield* this.fingerprintSteps(g, s);
    const key = `subject|${fp}|${[...include].sort().join(',')}`;
    let r = this.results.get(key) as SubjectResult | undefined;
    if (!r) {
      r = yield* this.passageSteps(g, s, include);
      this.workedOut++;
      this.results.set(key, r, Math.max(1, r.passages.length));
    }
    if (include.size === 0 && !g.digests.has(s.key)) {
      const d = { digest: Inconsistencies.digestOf(r.passages), passages: r.passages.length };
      g.digests.set(s.key, d);
      this.store.saveDigest(g.w.projectId, { subjectKey: s.key, generation: g.key, fingerprint: fp, ...d });
    }
    return r;
  }

  /**
   * I1.1: a subject's digest (the default scope): known in this generation, stored for it, stored at an unchanged
   * fingerprint, or worked out (and stored).
   */
  private *digestSteps(
    g: Generation,
    s: Subject,
    stored: ReadonlyMap<string, StoredDigest>,
  ): Steps<SubjectDigest> {
    const known = g.digests.get(s.key);
    if (known) return known;
    const row = stored.get(s.key);
    if (row && g.kept && row.generation === g.key) {
      const d = { digest: row.digest, passages: row.passages };
      g.digests.set(s.key, d);
      return d;
    }
    const fp = yield* this.fingerprintSteps(g, s);
    if (row && row.fingerprint === fp) {
      const d = { digest: row.digest, passages: row.passages };
      g.digests.set(s.key, d);
      if (g.kept)
        this.store.saveDigest(g.w.projectId, { subjectKey: s.key, generation: g.key, fingerprint: fp, ...d });
      return d;
    }
    yield* this.resultSteps(g, s, new Set());
    return g.digests.get(s.key)!;
  }

  /** The digest of a subject's passages: it changes when a passage changes, comes or goes. */
  static digestOf(passages: readonly Passage[]): string {
    return sha1(
      passages
        .map((p) => p.id)
        .sort()
        .join(','),
    ).slice(0, 16);
  }

  // ============================================================================================ Part 1: retired

  /** The owner's retired descriptions, with each one's subject as it resolves now. */
  declarations(projectId: string): RetiredDeclaration[] {
    return this.store.declarations(projectId);
  }

  /** Checks and normalises a declaration (the owner's dashboard input). */
  checkDeclaration(d: DeclarationInput): DeclarationInput {
    const terms = [...new Set(d.terms.map(tidy).filter((t) => t !== ''))];
    if (terms.length === 0)
      throw new InconsistencyError(400, 'NO_TERMS', 'Name at least one retired term (for example “blonde”).');
    if (terms.length > TERMS_MAX)
      throw new InconsistencyError(
        400,
        'TOO_MANY_TERMS',
        `At most ${TERMS_MAX} terms in one retired description.`,
      );
    const bad = terms.filter((t) => !/[\p{L}\p{N}]/u.test(t));
    if (bad.length > 0)
      throw new InconsistencyError(
        400,
        'INVALID_TERM',
        `${bad.join(', ')}: a term needs a letter or a digit.`,
      );
    const authorityPageIds = [...new Set(d.authorityPageIds.map((x) => x.trim()).filter((x) => x !== ''))];
    if (authorityPageIds.length === 0)
      throw new InconsistencyError(
        400,
        'NO_AUTHORITY',
        'Name at least one authority page: a page that says the description is retired.',
      );
    if (tidy(d.subject) === '') throw new InconsistencyError(400, 'NO_SUBJECT', 'Name the subject.');
    return {
      ...d,
      subject: tidy(d.subject),
      terms,
      authorityPageIds,
      replacement: tidy(d.replacement ?? ''),
      aliases: [...new Set((d.aliases ?? []).map(tidy).filter((x) => x !== ''))],
      note: (d.note ?? '').trim(),
    };
  }

  /**
   * The subject a new declaration names: the character whose identity page or set holds an authority page (its own
   * subject), else a character of that name, else the name itself (with its aliases).
   */
  async resolveDeclarationSubject(
    projectId: string,
    d: DeclarationInput,
  ): Promise<{ subject: string; identityPageId: string | null }> {
    let w: World;
    try {
      w = (await this.lock.run(projectId, () => this.generation(projectId))).w;
    } catch {
      // The pack's consistency rules are not approved yet: kept as the owner wrote it, resolved when the audit reads it.
      return { subject: d.subject, identityPageId: d.identityPageId ?? null };
    }
    if (d.identityPageId && w.byIdentity.has(d.identityPageId))
      return { subject: d.subject, identityPageId: d.identityPageId };
    for (const p of d.authorityPageIds) {
      const owner = w.ownerOf(p);
      if (owner) return { subject: d.subject, identityPageId: owner };
    }
    const k = nameKeyOf(d.subject);
    const ids = [...(w.names.get(k) ?? [])];
    return { subject: d.subject, identityPageId: ids.length === 1 ? ids[0]! : null };
  }

  /** Part 1: every finding of the active declarations (the audit's `retired_descriptions` category). Free. */
  async retiredItems(projectId: string): Promise<RetiredAuditItem[] | null> {
    if (this.store.declarations(projectId, { activeOnly: true }).length === 0) return [];
    return this.lock.run(projectId, () => this.retiredItemsOf(projectId));
  }

  private async retiredItemsOf(projectId: string): Promise<RetiredAuditItem[]> {
    // I1.1: the generation the sweeps keep (the world, the subjects of the active declarations, the scope).
    const { w, subjects, inScope } = await this.generation(projectId);
    const names = this.nameIndex(w, subjects);
    const suppressed = this.store.suppressed(projectId);
    const read = pageUnits(this.d.db, 'indexed');
    const slicer = new Slicer();
    const out: RetiredAuditItem[] = [];
    const seen = new Set<string>();
    for (const s of subjects) {
      for (const decl of s.declarations) {
        const authorities = decl.authorityPageIds.map((id) => ({ id, name: w.page(id).name }));
        const holding = await runSliced(this.pagesHolding(projectId, decl.terms), slicer);
        for (const pageId of [...holding].sort()) {
          if (slicer.due()) await slicer.turn();
          if (this.pageExclusion(w, inScope, pageId)) continue;
          const own = this.ownPage(w, s, pageId);
          const authority = s.authorityPageIds.has(pageId);
          const accept = this.acceptor(w, s, pageId);
          const info = w.page(pageId);
          // The page's units are read whole (`all`): a turn inside the loop never leaves a statement open.
          for (const p of this.passagesOf(w, read(projectId, pageId), pageId)) {
            if (slicer.due()) await slicer.turn();
            if (p.nonCurrent && this.leaveOutPreRewrite(w)) continue;
            const found: { term: string; text: string; kind: MentionKind; start: number }[] =
              p.unit.unit === 'fact'
                ? // A sidebar field describes the page's own subject: on the subject's own pages only.
                  own
                  ? findTerms(p.text, decl.terms).map((m) => ({
                      ...m,
                      kind:
                        isRetirementStatement(p.text) || isRetirementStatement(p.unit.field ?? '')
                          ? ('retirement' as const)
                          : /\b(?:not|never|no longer)\b[^,;]{0,30}$/iu.test(p.text.slice(0, m.start))
                            ? ('negated' as const)
                            : ('plain' as const),
                    }))
                  : []
                : retiredMentions(p.text, decl.terms, names, accept, w.compiled.words);
            for (const m of found) {
              // The authority pages' own statements that the term is retired are what the declaration rests on.
              if (authority && m.kind === 'retirement') continue;
              const key = `${decl.id}:${p.id}:${textKey(m.term)}`;
              if (seen.has(key) || suppressed.has(retiredItemKey(key))) continue;
              seen.add(key);
              const code: RetiredCode =
                m.kind === 'plain' ? 'retired_description' : 'retired_description_negated';
              const where = p.unit.section
                ? ` (${p.unit.section})`
                : p.unit.field
                  ? ` (${p.unit.field})`
                  : '';
              const how =
                m.kind === 'negated'
                  ? ' (negated: check that the sentence still reads right)'
                  : m.kind === 'retirement'
                    ? ' (it says the term is retired: check whether this page should)'
                    : '';
              out.push({
                code,
                key,
                pageId,
                documentId: p.unit.documentId,
                blockId: p.unit.blockId,
                message: `${info.name}${where} describes ${s.name} as “${m.text}”, a retired description${decl.replacement ? ` (now: ${decl.replacement})` : ''}${how}: “${clip(p.text, 200)}”`,
                evidence: {
                  itemKey: retiredItemKey(key),
                  declarationId: decl.id,
                  subject: s.name,
                  subjectKey: s.key,
                  term: m.term,
                  text: m.text,
                  kind: m.kind,
                  passageId: p.id,
                  excerpt: clip(p.text, 1000),
                  section: p.unit.section,
                  field: p.unit.unit === 'fact' ? p.unit.field : null,
                  lifecycle: info.lifecycle,
                  pageName: info.name,
                  authorityPages: authorities,
                  replacement: decl.replacement,
                  onAuthorityPage: authority,
                },
              });
            }
          }
        }
      }
    }
    return out;
  }

  // -------------------------------------------------------------------------------------------- I1.1: generations

  /** The key of a scope (the pages in scope), made once per map. */
  private scopeKey(inScope: ReadonlyMap<string, unknown>): string {
    let k = this.scopeKeys.get(inScope);
    if (k === undefined) {
      k = sha1([...inScope.keys()].join(',')).slice(0, 16);
      this.scopeKeys.set(inScope, k);
    }
    return k;
  }

  /**
   * The project's generation: kept while the consistency world's stamp, the active declarations and the scope are
   * unchanged, else built again (the world, then the subjects). Called holding the project's lock.
   */
  private async generation(projectId: string): Promise<Generation> {
    const stamp = this.d.consistency.worldStamp ? await this.d.consistency.worldStamp(projectId) : null;
    const decls = this.store.declarations(projectId, { activeOnly: true });
    const index = this.d.consistency.d.appraisal.index;
    const inScope = index.pages(projectId);
    const key =
      stamp === null
        ? `once:${randomUUID()}`
        : sha1(
            [PASSAGES_VERSION, stamp, sha1(JSON.stringify(decls)), this.scopeKey(inScope)].join('\u0001'),
          ).slice(0, 24);
    const kept = this.generations.get(projectId);
    if (kept && kept.key === key) return kept;
    const w = await this.d.consistency.world(projectId);
    const subjects = this.subjects(w, decls);
    const g: Generation = {
      key,
      kept: stamp !== null,
      w,
      subjects,
      inScope,
      env: sha1(
        JSON.stringify([
          PASSAGES_VERSION,
          index.state?.(projectId)?.builtAt ?? null,
          this.leaveOutPreRewrite(w),
          w.compiled.nonCurrent,
        ]),
      ).slice(0, 16),
      candidates: new Map(),
      fingerprints: new Map(),
      digests: new Map(),
      rows: new Map(),
    };
    if (g.kept) this.generations.set(projectId, g);
    else this.generations.delete(projectId);
    return g;
  }

  /**
   * I1.1: every subject's digest worked out and stored, in the background after the full-text index changed (or a
   * declaration did): a subject at a time, each holding the project's lock only for itself (a tool call waits for one
   * subject at most), sliced. A subject whose fingerprint is unchanged keeps its stored digest. Stops when `signal` is
   * aborted. Never for a sandbox project.
   */
  async precompute(
    projectId: string,
    o: { readonly signal?: AbortSignal } = {},
  ): Promise<{
    readonly subjects: number;
    /** Subjects whose passages were worked out (the others kept their digest: fingerprint unchanged, or cached). */
    readonly computed: number;
    readonly ms: number;
  } | null> {
    if (this.d.runsFor?.(projectId) === false) return null;
    const t0 = Date.now();
    let keys: string[];
    try {
      keys = await this.lock.run(projectId, async () =>
        (await this.generation(projectId)).subjects.map((s) => s.key),
      );
    } catch {
      // No world (no snapshot yet, the pack's consistency rules not approved): nothing to work out.
      return null;
    }
    let computed = 0;
    const slicer = new Slicer();
    for (const key of keys) {
      if (o.signal?.aborted) break;
      await this.lock.run(projectId, async () => {
        const g = await this.generation(projectId);
        const s = g.subjects.find((x) => x.key === key);
        if (!s || g.digests.has(s.key)) return;
        const before = this.workedOut;
        await runSliced(this.digestSteps(g, s, this.store.digests(projectId)), slicer);
        computed += this.workedOut - before;
      });
    }
    if (!o.signal?.aborted)
      await this.lock.run(projectId, async () => {
        const g = await this.generation(projectId);
        this.store.pruneDigests(projectId, new Set(g.subjects.map((s) => s.key)));
      });
    return { subjects: keys.length, computed, ms: Date.now() - t0 };
  }

  // ============================================================================================ Part 2: sweeps

  /** The next subjects due for checking (never checked, or their passages changed since), after the cursor. */
  async queue(projectId: string, o: { readonly limit: number; readonly cursor?: string }): Promise<Obj> {
    // P1 (ADR 0095): a sandbox project has no sweep queue, even while the owner has made it visible to agents.
    if (this.d.runsFor?.(projectId) === false)
      return {
        subjects: [],
        nextCursor: null,
        scanned: 0,
        totalSubjects: 0,
        note: 'This project is a sandbox kept in the background: it has no sweep queue.',
      };
    const after = o.cursor ? decodeCursor(o.cursor) : null;
    return this.lock.run(projectId, async () => {
      const g = await this.generation(projectId);
      const subjects = g.subjects;
      const checks = this.store.checks(projectId);
      // I1.1: the stored digests (worked out in the background) compared with the checks; one missing or outdated is
      // worked out here, sliced.
      const stored = this.store.digests(projectId);
      const slicer = new Slicer();
      const due: Obj[] = [];
      let last: Subject | null = null;
      let scanned = 0;
      const ordered = subjects.filter(
        (s) =>
          !after ||
          textKey(s.name).localeCompare(after.n) > 0 ||
          (textKey(s.name) === after.n && s.key.localeCompare(after.k) > 0),
      );
      for (const s of ordered) {
        if (due.length >= o.limit) break;
        if (slicer.due()) await slicer.turn();
        last = s;
        scanned++;
        const { digest, passages } = await runSliced(this.digestSteps(g, s, stored), slicer);
        const c = checks.get(s.key);
        if (c && c.digest === digest) continue;
        due.push({
          subject: s.name,
          key: s.key,
          ...(s.identityPageId ? { identityPageId: s.identityPageId } : {}),
          digest,
          passages,
          retiredDescriptions: s.declarations.length,
          why: c ? 'its passages changed since it was checked' : 'never checked',
          ...(c ? { lastChecked: { at: c.checkedAt, by: c.principalLabel, run: c.run } } : {}),
        });
      }
      const more = last !== null && ordered.indexOf(last) < ordered.length - 1;
      return {
        subjects: due,
        nextCursor: more && last ? encodeCursor({ n: textKey(last.name), k: last.key }) : null,
        scanned,
        totalSubjects: subjects.length,
        note:
          due.length === 0
            ? more
              ? 'None due in this stretch: call again with nextCursor.'
              : 'Nothing is due: every subject was checked since its passages last changed.'
            : 'Read each with inconsistency_subject_context, report only from evidence, then inconsistency_mark_checked with the digest you read.',
      };
    });
  }

  /** A subject's whole context for a sweep: authority pages, every passage that mentions it, the owner's decisions. */
  async context(
    projectId: string,
    q: string,
    o: { readonly limit: number; readonly offset: number; readonly include?: readonly Includable[] },
  ): Promise<Obj> {
    return this.lock.run(projectId, () => this.contextOf(projectId, q, o));
  }

  private async contextOf(
    projectId: string,
    q: string,
    o: { readonly limit: number; readonly offset: number; readonly include?: readonly Includable[] },
  ): Promise<Obj> {
    const g = await this.generation(projectId);
    const w = g.w;
    const s = this.resolveSubject(g.subjects, q);
    const include = new Set(o.include ?? []);
    const slicer = new Slicer();
    // I1.1: each page of offset paging reads the cached passages, worked out once per fingerprint and scope.
    const r = await runSliced(this.resultSteps(g, s, include), slicer);
    const { passages, excluded } = r;
    // The digest is always of the default scope (what the queue compares), whatever `include` asked for.
    const { digest } = await runSliced(this.digestSteps(g, s, this.store.digests(projectId)), slicer);
    r.sorted ??= [...passages].sort(
      (a, b) => Number(b.authority) - Number(a.authority) || a.pageName.localeCompare(b.pageName),
    );
    const page = r.sorted.slice(o.offset, o.offset + o.limit);
    const decisions = this.store.decisions(projectId, { subjectKey: s.key });
    const reports = this.store.reports(projectId, { subjectKey: s.key });
    return {
      subject: {
        key: s.key,
        name: s.name,
        ...(s.identityPageId ? { identityPageId: s.identityPageId } : {}),
        names: s.names,
      },
      digest,
      authorityPages: [...s.authorityPageIds].map((id) => {
        const p = w.page(id);
        return {
          id,
          name: p.name,
          lifecycle: p.lifecycle,
          why: id === s.identityPageId ? 'identity page' : 'declared in a retired description',
        };
      }),
      retiredDescriptions: s.declarations.map((d) => ({
        id: d.id,
        terms: d.terms,
        replacement: d.replacement,
        authorityPageIds: d.authorityPageIds,
        note: d.note,
      })),
      passages: page.map((p) => ({
        passageId: p.id,
        page: { id: p.pageId, name: p.pageName },
        lifecycle: p.lifecycle,
        ...(p.section ? { section: p.section } : {}),
        ...(p.field ? { field: p.field } : {}),
        excerpt: p.text,
        ...(p.authority ? { authority: true } : {}),
        ...(!p.mentions ? { namesSubject: false } : {}),
      })),
      total: passages.length,
      nextOffset: o.offset + page.length < passages.length ? o.offset + page.length : null,
      excluded,
      ownerDecisions: decisions.map(decisionView),
      reports: reports.map((r) => ({
        id: r.id,
        state: r.state,
        aspect: r.aspect,
        conflict: r.conflict,
        passages: r.passages.map((p) => ({ passageId: p.passageId, role: p.role })),
      })),
      rules:
        'Report only what these passages show: a stale passage against an authority passage. Never edit pages; mark the subject checked with this digest when done.',
    };
  }

  /** Part 2: one agent's report, checked and deduplicated, recorded for the owner. Never changes a page. */
  async report(projectId: string, who: Reporter, i: ReportInput): Promise<StoredReport> {
    const now = this.d.now();
    const run = runOf(who, i.run, now);
    const max = this.d.reportsPerRunMax();
    const used = this.store.countInRun(projectId, who.principalId, run);
    if (used >= max)
      throw new InconsistencyError(
        429,
        'REPORT_CAP_REACHED',
        `This run (${run}) has made ${used} reports, the most one run may make (INCONSISTENCY_REPORTS_PER_RUN_MAX, ${max}). Nothing was recorded: stop reporting and mark what you checked.`,
        { run, max },
      );
    const aspect = tidy(i.aspect);
    const conflict = tidy(i.conflict);
    const reasoning = i.reasoning.trim();
    if (aspect === '' || conflict === '' || reasoning === '')
      throw new InconsistencyError(
        400,
        'INVALID_REPORT',
        'A report needs its aspect, the conflict and the reasoning.',
      );
    const { w, s, passages } = await this.lock.run(projectId, async () => {
      const g = await this.generation(projectId);
      const s = this.resolveSubject(g.subjects, i.subject);
      const r = await runSliced(this.resultSteps(g, s, new Set()));
      return { w: g.w, s, passages: r.passages };
    });
    const byId = new Map(passages.map((p) => [p.id, p]));
    const missing = i.passages.filter((p) => !byId.has(p.passageId)).map((p) => p.passageId);
    if (missing.length > 0)
      throw new InconsistencyError(
        409,
        'PASSAGE_NOT_FOUND',
        `${missing.join(', ')}: not a current passage of ${s.name} (a page changed, or it is out of scope). Nothing was recorded: read inconsistency_subject_context again.`,
        { missing },
      );
    const ids = i.passages.map((p) => p.passageId);
    if (new Set(ids).size !== ids.length)
      throw new InconsistencyError(400, 'INVALID_REPORT', 'A passage is named twice.');
    const authority = i.passages.filter((p) => p.role === 'authority');
    const stale = i.passages.filter((p) => p.role === 'stale');
    if (authority.length === 0 || stale.length === 0)
      throw new InconsistencyError(
        400,
        'INVALID_REPORT',
        'A report names at least one authority passage and one stale passage (report only from evidence).',
      );
    const wrongPage = authority.filter((p) => byId.get(p.passageId)!.pageId !== i.authorityPageId);
    if (wrongPage.length > 0)
      throw new InconsistencyError(
        400,
        'AUTHORITY_MISMATCH',
        `${wrongPage.map((p) => p.passageId).join(', ')}: an authority passage is on the authority page only (${i.authorityPageId}).`,
      );
    const authorityInfo = w.page(i.authorityPageId);
    if (authorityInfo.lifecycle !== null && authorityInfo.lifecycle !== 'Authoritative')
      throw new InconsistencyError(
        400,
        'AUTHORITY_NOT_CANON',
        `${authorityInfo.name} is ${authorityInfo.lifecycle}: an authority page is Authoritative.`,
      );
    for (const p of stale) {
      const text = byId.get(p.passageId)!.text;
      if (p.correction === undefined || tidy(p.correction) === '')
        throw new InconsistencyError(
          400,
          'NO_CORRECTION',
          `${p.passageId}: a stale passage carries its suggested correction (the passage rewritten).`,
        );
      if (tidy(p.correction) === tidy(text))
        throw new InconsistencyError(
          400,
          'NO_CORRECTION',
          `${p.passageId}: the correction is the passage as it stands.`,
        );
      if (
        byId.get(p.passageId)!.pageId === i.authorityPageId &&
        authority.some((a) => a.passageId === p.passageId)
      )
        throw new InconsistencyError(
          400,
          'INVALID_REPORT',
          'A passage is either the authority or stale, not both.',
        );
    }
    const aspectKey = textKey(aspect);
    const staleIds = stale.map((p) => p.passageId).sort();
    const dedupeKey = sha1([s.key, aspectKey, ...staleIds].join('\u0001')).slice(0, 24);
    // Deduplicated by the passages and the conflict: the same stale passage reported for the same aspect, open,
    // intentional or dismissed, is refused.
    const standing = this.store
      .reports(projectId, { subjectKey: s.key, states: ['open', 'intentional', 'dismissed'] })
      .find(
        (r) =>
          r.dedupeKey === dedupeKey ||
          (textKey(r.aspect) === aspectKey &&
            r.passages.some((p) => p.role === 'stale' && staleIds.includes(p.passageId))),
      );
    if (standing)
      throw new InconsistencyError(
        409,
        'DUPLICATE_REPORT',
        `This matches report ${standing.id} (${standing.state}${standing.state === 'open' ? ', awaiting the owner' : ', decided by the owner'}): nothing was recorded.`,
        { report: standing.id, state: standing.state },
      );
    // A retired-description item on the same passage: the rule already reports it, or the owner decided it.
    const ruleKeys = [...this.store.suppressed(projectId)].filter((k) => k.startsWith('rd:'));
    const ruleHit = staleIds.find((id) => ruleKeys.some((k) => k.includes(`:${id}:`)));
    if (ruleHit)
      throw new InconsistencyError(
        409,
        'DECIDED_BY_OWNER',
        `${ruleHit}: the owner marked the retired-description finding on this passage intentional or dismissed; nothing was recorded.`,
      );
    const auditStore = this.d.audits?.()?.store;
    if (auditStore) {
      const open = auditStore.list(projectId, {
        code: [...RETIRED_CODES],
        state: 'open',
        acknowledged: 'include',
        limit: 1000,
      }).findings;
      const dup = open.find(
        (f) => typeof f.evidence.passageId === 'string' && staleIds.includes(f.evidence.passageId),
      );
      if (dup)
        throw new InconsistencyError(
          409,
          'DUPLICATE_OF_RULE',
          `The retired-description check already reports ${String(dup.evidence.passageId)} (finding ${dup.id}): nothing was recorded.`,
        );
    }
    const stored: ReportPassage[] = i.passages.map((x) => {
      const p = byId.get(x.passageId)!;
      return {
        passageId: p.id,
        role: x.role,
        pageId: p.pageId,
        pageName: p.pageName,
        lifecycle: p.lifecycle,
        documentId: p.documentId,
        blockId: p.blockId,
        field: p.field,
        section: p.section,
        text: p.text,
        ...(x.role === 'stale' && x.correction ? { correction: x.correction.trim() } : {}),
      };
    });
    const r = this.store.addReport(projectId, {
      subject: s.name,
      subjectKey: s.key,
      aspect,
      conflict,
      reasoning,
      authorityPageId: i.authorityPageId,
      passages: stored,
      dedupeKey,
      principalId: who.principalId,
      principalLabel: who.label,
      run,
    });
    this.d.audit?.(who.principalId, 'inconsistency.report', r.id, undefined, {
      projectId,
      subject: s.key,
      aspect,
      passages: staleIds,
      run,
    });
    return r;
  }

  /** Part 2: marks subjects checked at the digest the agent read (a later change makes them due again). */
  async markChecked(
    projectId: string,
    who: Reporter,
    list: readonly { readonly subject: string; readonly digest?: string | undefined }[],
    runIn?: string,
  ): Promise<Obj[]> {
    const run = runOf(who, runIn, this.d.now());
    const out = await this.lock.run(projectId, async () => {
      const g = await this.generation(projectId);
      const stored = this.store.digests(projectId);
      const slicer = new Slicer();
      const marked: Obj[] = [];
      for (const x of list) {
        const s = this.resolveSubject(g.subjects, x.subject);
        const now = (await runSliced(this.digestSteps(g, s, stored), slicer)).digest;
        const digest = x.digest ?? now;
        this.store.markChecked(projectId, s.key, digest, {
          principalId: who.principalId,
          label: who.label,
          run,
        });
        marked.push({
          subject: s.name,
          key: s.key,
          digest,
          ...(digest !== now
            ? { dueAgain: true, why: 'its passages changed after you read them: it stays in the queue' }
            : {}),
        });
      }
      return marked;
    });
    this.d.audit?.(who.principalId, 'inconsistency.mark_checked', null, undefined, {
      projectId,
      run,
      subjects: out.map((o) => o.key),
    });
    return out;
  }

  /** The owner's decisions, as agents read them (intentional and dismissed items are never reported again). */
  agentDecisions(projectId: string, o: { readonly subject?: string; readonly decision?: Decision }): Obj {
    const list = this.store.decisions(projectId, {
      ...(o.decision ? { decisions: [o.decision] } : {}),
    });
    const filtered = o.subject
      ? list.filter(
          (d) =>
            d.subjectKey === o.subject ||
            textKey(d.subject) === textKey(o.subject!) ||
            d.subjectKey === `page:${o.subject}`,
        )
      : list;
    return { decisions: filtered.slice(0, 500).map(decisionView), total: filtered.length };
  }

  // ============================================================================================ Part 3: the pane

  private findings(projectId: string, categories: string[]): Finding[] {
    const s = this.d.audits?.()?.store;
    if (!s) return [];
    return s.list(projectId, {
      category: categories,
      state: 'open',
      acknowledged: 'include',
      limit: 5000,
    }).findings;
  }

  /** Every item: the consistency findings, the retired-description findings and the agents' reports. */
  items(
    projectId: string,
    f: {
      readonly subject?: string;
      readonly source?: 'rule' | 'agent';
      readonly state?: 'open' | Decision | 'all';
      readonly limit: number;
      readonly offset: number;
    },
  ): { items: PaneItem[]; total: number; counts: Obj; subjects: { key: string; name: string }[] } {
    const decisions = new Map(this.store.decisions(projectId).map((d) => [d.itemKey, d]));
    const all: PaneItem[] = [];
    for (const x of this.findings(projectId, ['consistency'])) {
      const cid = typeof x.evidence.consistencyId === 'string' ? x.evidence.consistencyId : null;
      if (!cid) continue;
      const key = `cf:${cid}`;
      const d = decisions.get(key) ?? null;
      const ref = x.evidence.reference as Obj | undefined;
      const rest = (x.evidence.restatements as Obj[] | undefined) ?? [];
      const subject = typeof x.evidence.subject === 'string' ? x.evidence.subject : (x.pageName ?? '');
      all.push({
        key,
        source: 'rule',
        kind: 'consistency',
        subject,
        subjectKey: x.pageId ? `page:${x.pageId}` : '',
        state: d?.decision ?? 'open',
        summary: x.message,
        code: x.code,
        findingId: x.id,
        reportId: null,
        authority: ref && typeof ref.page === 'object' ? (ref.page as { id: string; name: string }) : null,
        passages: [
          ...(ref ? [{ ...ref, role: 'authority' as const }] : []),
          ...rest.map((r) => ({ ...r, role: 'stale' as const })),
        ],
        reasoning: null,
        agent: null,
        decision: d,
        fix: 'pick',
        createdAt: new Date(x.firstSeenAt).toISOString(),
      });
    }
    for (const x of this.findings(projectId, ['retired_descriptions'])) {
      const e = x.evidence;
      const key = typeof e.itemKey === 'string' ? e.itemKey : `rd:${x.fingerprint}`;
      const d = decisions.get(key) ?? null;
      const excerpt = typeof e.excerpt === 'string' ? e.excerpt : '';
      const replacement = typeof e.replacement === 'string' ? e.replacement : '';
      const authorities = (e.authorityPages as { id: string; name: string }[] | undefined) ?? [];
      all.push({
        key,
        source: 'rule',
        kind: 'retired',
        subject: typeof e.subject === 'string' ? e.subject : '',
        subjectKey: typeof e.subjectKey === 'string' ? e.subjectKey : '',
        state: d?.decision ?? 'open',
        summary: x.message,
        code: x.code,
        findingId: x.id,
        reportId: null,
        authority: authorities[0] ?? null,
        passages: [
          ...authorities.map((a) => ({ page: a, role: 'authority' as const, excerpt: '' })),
          {
            role: 'stale' as const,
            passageId: e.passageId,
            page: { id: x.pageId, name: e.pageName ?? x.pageName },
            lifecycle: e.lifecycle ?? null,
            section: e.section ?? null,
            field: e.field ?? null,
            documentId: x.documentId,
            blockId: x.blockId,
            excerpt,
            term: e.text ?? e.term,
            correction: suggestCorrection(
              excerpt,
              typeof e.text === 'string' ? e.text : typeof e.term === 'string' ? e.term : '',
              replacement,
              e.kind as MentionKind,
            ),
          },
        ],
        reasoning: replacement ? `Retired; now: ${replacement}.` : 'Retired.',
        agent: null,
        decision: d,
        fix: 'fix',
        negated: e.kind !== 'plain',
        createdAt: new Date(x.firstSeenAt).toISOString(),
      });
    }
    for (const r of this.store.reports(projectId)) {
      const key = `ir:${r.id}`;
      const d = decisions.get(key) ?? null;
      all.push({
        key,
        source: 'agent',
        kind: 'report',
        subject: r.subject,
        subjectKey: r.subjectKey,
        state: r.state,
        summary: `${r.aspect}: ${r.conflict}`,
        code: null,
        findingId: null,
        reportId: r.id,
        authority: {
          id: r.authorityPageId,
          name: r.passages.find((p) => p.pageId === r.authorityPageId)?.pageName ?? r.authorityPageId,
        },
        passages: r.passages.map((p) => ({
          role: p.role,
          passageId: p.passageId,
          page: { id: p.pageId, name: p.pageName },
          lifecycle: p.lifecycle,
          section: p.section,
          field: p.field,
          documentId: p.documentId,
          blockId: p.blockId,
          excerpt: p.text,
          ...(p.correction ? { correction: p.correction } : {}),
        })),
        reasoning: r.reasoning,
        agent: r.principalLabel,
        decision: d,
        fix: 'fix',
        createdAt: r.createdAt,
      });
    }
    // A rule's item the owner decided whose finding is gone since (the nightly run no longer reports it: suppressed,
    // or fixed): kept from the decision, so it can be read and reopened.
    const listed = new Set(all.map((i) => i.key));
    for (const d of decisions.values()) {
      if (listed.has(d.itemKey) || d.source !== 'rule') continue;
      all.push({
        key: d.itemKey,
        source: 'rule',
        kind: d.itemKey.startsWith('cf:') ? 'consistency' : 'retired',
        subject: d.subject,
        subjectKey: d.subjectKey,
        state: d.decision,
        summary: d.summary,
        code: null,
        findingId: null,
        reportId: null,
        authority: null,
        passages: [],
        reasoning: null,
        agent: null,
        decision: d,
        fix: null,
        createdAt: d.decidedAt,
      });
    }
    const subjects = new Map<string, string>();
    for (const i of all) if (i.subjectKey) subjects.set(i.subjectKey, i.subject);
    const want = f.state ?? 'open';
    const q = f.subject ? textKey(f.subject) : null;
    const filtered = all.filter(
      (i) =>
        (want === 'all' || i.state === want) &&
        (!f.source || i.source === f.source) &&
        (!q || i.subjectKey === f.subject || textKey(i.subject).includes(q)),
    );
    const counts: Obj = { open: 0, intentional: 0, dismissed: 0, fixed: 0, rule: 0, agent: 0 };
    for (const i of all) {
      counts[i.state] = Number(counts[i.state] ?? 0) + 1;
      if (i.state === 'open') counts[i.source] = Number(counts[i.source]) + 1;
    }
    return {
      items: filtered.slice(f.offset, f.offset + f.limit),
      total: filtered.length,
      counts,
      subjects: [...subjects]
        .map(([key, name]) => ({ key, name }))
        .sort((a, b) => a.name.localeCompare(b.name)),
    };
  }

  /** One item by its key (any state). */
  item(projectId: string, key: string): PaneItem {
    const found = this.items(projectId, { state: 'all', limit: 100_000, offset: 0 }).items.find(
      (i) => i.key === key,
    );
    if (!found)
      throw new InconsistencyError(404, 'ITEM_NOT_FOUND', `No inconsistency ${key} (it may be gone since).`);
    return found;
  }

  /** Intentional (with an optional note) or Dismiss: recorded, audited, never reported again. */
  decide(
    projectId: string,
    key: string,
    decision: 'intentional' | 'dismissed',
    note: string,
    actor: string,
  ): StoredDecision {
    const i = this.item(projectId, key);
    const before = this.store.decision(projectId, key);
    const d = this.store.decide(projectId, {
      itemKey: key,
      source: i.source,
      decision,
      subject: i.subject,
      subjectKey: i.subjectKey,
      summary: i.summary,
      note: note.trim(),
      by: actor,
    });
    if (i.reportId) this.store.setReportState(projectId, i.reportId, decision);
    // The Audits page hides a rule finding the owner decided (its acknowledgement), as the pane does.
    if (i.findingId !== null)
      this.d
        .audits?.()
        ?.store.acknowledge(
          projectId,
          i.findingId,
          `${decision === 'intentional' ? 'Intentional' : 'Dismissed'} on the Inconsistencies page${note.trim() ? `: ${note.trim()}` : ''}`,
          actor,
        );
    this.d.audit?.(
      actor,
      `inconsistency.${decision === 'intentional' ? 'intentional' : 'dismiss'}`,
      key,
      before,
      {
        projectId,
        note: note.trim(),
      },
    );
    return d;
  }

  /** Undoes Intentional or Dismiss: the item is open again. */
  reopen(projectId: string, key: string, actor: string): void {
    const i = this.item(projectId, key);
    const before = this.store.decision(projectId, key);
    if (!before || before.decision === 'fixed')
      throw new InconsistencyError(
        409,
        'NOT_DECIDED',
        'Only an item marked intentional or dismissed can be reopened.',
      );
    this.store.undecide(projectId, key);
    if (i.reportId) this.store.setReportState(projectId, i.reportId, 'open');
    if (i.findingId !== null) this.d.audits?.()?.store.unacknowledge(projectId, i.findingId);
    this.d.audit?.(actor, 'inconsistency.reopen', key, before, { projectId });
  }

  /** Fix: one job editing the stale passage to the owner's text (confirmed on the dashboard). */
  async fix(
    projectId: string,
    key: string,
    o: { readonly passageId?: string; readonly text: string },
    actor: string,
  ): Promise<Obj> {
    if (!this.fixer)
      throw new InconsistencyError(503, 'FIX_UNAVAILABLE', 'The fix is not available in this bridge build.');
    const i = this.item(projectId, key);
    if (i.fix !== 'fix')
      throw new InconsistencyError(
        409,
        'NOT_FIXABLE_HERE',
        'A consistency finding is fixed with “Pick the right value”.',
      );
    if (i.state !== 'open') throw new InconsistencyError(409, 'NOT_OPEN', `This item is ${i.state}.`);
    const stale = i.passages.filter((p) => p.role === 'stale');
    const p = o.passageId
      ? stale.find((x) => x.passageId === o.passageId)
      : stale.length === 1
        ? stale[0]
        : undefined;
    if (!p)
      throw new InconsistencyError(
        400,
        'NAME_THE_PASSAGE',
        'Name the stale passage to fix (this item has several).',
      );
    const before = typeof p.excerpt === 'string' ? p.excerpt : '';
    const after = o.text.replace(/\s+/g, ' ').trim();
    if (after === '' || after === tidy(before))
      throw new InconsistencyError(400, 'NOTHING_TO_CHANGE', 'The new text is the passage as it stands.');
    const page = p.page as { id: string; name: string };
    const r = await this.fixer(projectId, {
      pageId: page.id,
      pageName: page.name,
      documentId: (p.documentId as string | null | undefined) ?? null,
      blockId: (p.blockId as string | null | undefined) ?? null,
      field: (p.field as string | null | undefined) ?? null,
      before,
      after,
      title: `Inconsistencies: ${i.subject}: ${page.name}`,
    });
    const jobId = r.jobId ?? null;
    this.store.decide(projectId, {
      itemKey: key,
      source: i.source,
      decision: 'fixed',
      subject: i.subject,
      subjectKey: i.subjectKey,
      summary: i.summary,
      note: `“${clip(before, 300)}” → “${clip(after, 300)}”`,
      jobId,
      by: actor,
    });
    if (i.reportId) this.store.setReportState(projectId, i.reportId, 'fixed');
    this.d.audit?.(actor, 'inconsistency.fix', key, { text: before }, { projectId, text: after, jobId });
    return { ...r, item: key };
  }
}

/** A decision as agents and the pane read it. */
export function decisionView(d: StoredDecision): Obj {
  return {
    item: d.itemKey,
    source: d.source,
    decision: d.decision,
    subject: d.subject,
    summary: d.summary,
    ...(d.note ? { note: d.note } : {}),
    decidedAt: d.decidedAt,
  };
}

/** The pane's pre-filled correction of a retired-description finding: the term replaced (plain mentions only). */
export function suggestCorrection(
  sentence: string,
  term: string,
  replacement: string,
  kind: MentionKind,
): string {
  if (!replacement || kind !== 'plain' || term === '') return sentence;
  const i = sentence.indexOf(term);
  return i < 0 ? sentence : `${sentence.slice(0, i)}${replacement}${sentence.slice(i + term.length)}`;
}
