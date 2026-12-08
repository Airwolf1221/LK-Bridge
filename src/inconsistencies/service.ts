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
 */
import { createHash } from 'node:crypto';
import type { Db } from '../db/open.js';
import { pageUnits } from '../appraisal/fts.js';
import { FullText } from '../appraisal/fts.js';
import type { TextUnit } from '../appraisal/extract.js';
import type { Consistency, World } from '../consistency/service.js';
import { MAIN } from '../consistency/service.js';
import { isNonCurrent, type MatchedAs, type NameIndex } from '../consistency/extract.js';
import { nameKeyOf } from '../packs/naming/namesakes.js';
import { textKey } from '../packs/engine/text.js';
import { Slicer } from '../observability/slices.js';
import type { AuditStore } from '../audits/store.js';
import type { Finding } from '../audits/types.js';
import { findTerms, isRetirementStatement, retiredMentions, type MentionKind } from './retired.js';
import { normHash, normText, reportMatchKey, retiredMatchKey, wordsOf } from './text.js';
import {
  changedAtOf,
  changeKey,
  datesOf,
  identityIndex,
  possibleTotal,
  namesIn,
  resolveIdentity,
  type ChangedAt,
  type HistoryState,
  type PieceHistory,
  type Rename,
} from './evidence.js';
import {
  DEFAULT_LEGACY_ERA_MAP,
  DEFAULT_RETIRED_TERM_STOPLIST,
  listOf,
  parseEraMapSafe,
  type EraMapEntry,
} from '../config/canon-defaults.js';
import {
  InconsistencyError,
  InconsistencyStore,
  type Basis,
  type Decision,
  type DeclarationInput,
  type ReportKind,
  type ReportPassage,
  type RetiredDeclaration,
  type StoredDecision,
  type StoredReport,
} from './store.js';

type Obj = Record<string, unknown>;

export const RETIRED_CODES = ['retired_description', 'retired_description_negated'] as const;
export type RetiredCode = (typeof RETIRED_CODES)[number];
/** `INCONSISTENCY_REPORTS_PER_RUN_MAX`' default. */
export const DEFAULT_REPORTS_PER_RUN = 20;
/** `INCONSISTENCY_QUESTIONS_PER_RUN_MAX`' default (I1.2, ADR 0096). */
export const DEFAULT_QUESTIONS_PER_RUN = 10;
/** `RETIRED_TERM_MIN_LENGTH`' default. */
export const DEFAULT_RETIRED_TERM_MIN_LENGTH = 4;
export const QUEUE_MAX = 50;
export const CONTEXT_MAX = 500;
export const MARK_MAX = 50;
/** The most terms one declaration holds. */
export const TERMS_MAX = 20;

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
  readonly passages: readonly (Obj & { readonly role: 'authority' | 'stale' | 'side' })[];
  readonly reasoning: string | null;
  readonly agent: string | null;
  readonly decision: StoredDecision | null;
  /** I1.2 (ADR 0096, 0a): the last Fix's error, when it failed (the item is open again). */
  readonly fixError?: string | null;
  /** What the pane offers: `fix` (Fix), `pick` (arkona_consistency's "Pick the right value"). */
  readonly fix: 'fix' | 'pick' | null;
  readonly negated?: boolean;
  readonly createdAt: string | null;
  /** I1.2 (ADR 0096, part 3): a report's kind, its basis, a question and its answer, whether the owner flipped it. */
  readonly reportKind?: ReportKind;
  readonly basis?: Basis | null;
  readonly question?: string | null;
  readonly answer?: unknown;
  readonly flipped?: boolean;
  /**
   * I1.2 (ADR 0096, part 3): a figure on one side that is a multiple or a sum of the other side's (Aurelia's 48,000 =
   * 2 × 24,000): the two may count different things. Shown as a warning before Fix.
   */
  readonly sums?: string;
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

export interface InconsistencyDeps {
  readonly db: Db;
  readonly consistency: Pick<Consistency, 'world'> & {
    readonly d: {
      readonly appraisal: { readonly index: { pages(projectId: string): ReadonlyMap<string, unknown> } };
    };
  };
  readonly audits?: () => { readonly store: AuditStore } | null;
  readonly reportsPerRunMax: () => number;
  /** I1.2 (ADR 0096): the settings the sweep reads at each call. */
  readonly questionsPerRunMax?: () => number;
  readonly eraMap?: () => string;
  readonly retiredStoplist?: () => string;
  readonly retiredMinLength?: () => number;
  /** I1.2 (ADR 0096, part 2a): a page piece's snapshot history (newest first), for each passage's changedAt. */
  readonly pieceHistory?: PieceHistory;
  /** P1 (ADR 0095): whether background work may run for the project (not for a sandbox project). Absent: yes. */
  readonly runsFor?: (projectId: string) => boolean;
  readonly now: () => number;
  /**
   * I1.2 (ADR 0096, 0a): how a Fix's job (or the proposal standing for it) ended: `running` while it runs, `succeeded`
   * once it finished and verified, `failed` (or cancelled) with its error. Absent: a Fix is settled as fixed at once.
   */
  readonly fixOutcome?: (
    projectId: string,
    ref: { readonly jobId: string | null; readonly proposalId: string | null },
  ) => { readonly state: 'running' | 'succeeded' | 'failed'; readonly error?: string | null };
  readonly audit?: (
    actor: string,
    action: string,
    target: string | null,
    before?: unknown,
    after?: unknown,
  ) => void;
}

/** A principal reporting or marking (from the connection's token). */
export interface Reporter {
  readonly principalId: string;
  readonly label: string;
}

/** A passage's role as an agent gives it: the decided side, the losing side, or a question's side. */
export type InputRole = 'decided' | 'losing' | 'authority' | 'stale' | 'side';

export interface ReportInput {
  readonly subject: string;
  readonly aspect: string;
  readonly conflict: string;
  readonly reasoning: string;
  /** A stale report's authority page (the other kinds: the decided side's page). */
  readonly authorityPageId?: string | undefined;
  readonly passages: readonly {
    readonly passageId: string;
    readonly role: InputRole;
    readonly correction?: string | undefined;
  }[];
  readonly run?: string;
  /** I1.2 (ADR 0096, part 3). Default `stale`. */
  readonly kind?: ReportKind | undefined;
  /** What decided it. Default for `stale`: `owner` (the authority page). */
  readonly basis?: Basis | undefined;
  /** A question's question for the owner. */
  readonly question?: string | undefined;
  /** The two names a name conflict sets against each other (refused when they are one person). */
  readonly names?: readonly [string, string] | undefined;
  /** The figures count the same thing (no total and its parts). */
  readonly notATotal?: boolean | undefined;
}

const encodeCursor = (o: Obj) => Buffer.from(JSON.stringify(o)).toString('base64url');
const decodeCursor = (s: string): { b?: number; n: string; k: string } => {
  try {
    const o = JSON.parse(Buffer.from(s, 'base64url').toString('utf8')) as {
      b?: unknown;
      n?: unknown;
      k?: unknown;
    };
    if (typeof o.n === 'string' && typeof o.k === 'string')
      return { ...(typeof o.b === 'number' ? { b: o.b } : {}), n: o.n, k: o.k };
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

  constructor(readonly d: InconsistencyDeps) {
    this.store = new InconsistencyStore(d.db, d.now);
    this.fts = new FullText(d.db);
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
      const named = w.nameValue(d.subject) ? [...(w.names.get(nameKeyOf(d.subject)) ?? [])] : [];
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
        // I1.2 (ADR 0096, part 1): a never-value or placeholder ("Unknown", "None", "—") is never a name.
        if (!t || !w.nameValue(t)) return;
        const k = nameKeyOf(t);
        if (k === '') return;
        const sharing = new Set([...(w.names.get(k) ?? []), ...(w.given.get(k) ?? [])]);
        keys.add(k);
        if (only || sharing.size > 1 || w.titleLike(k)) ownOnly.add(k);
        else if (!names.includes(t)) names.push(t);
      };
      for (const n of [...c.names.full, ...c.names.aliases]) add(n);
      if (c.names.given && c.names.surname && w.nameValue(c.names.given) && w.nameValue(c.names.surname)) {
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
        if (k === '' || !w.nameValue(a)) continue;
        keys.add(k);
        ownOnly.delete(k);
        if (!names.includes(a)) names.push(a);
      }
      out.push({
        key: `page:${id}`,
        name: c.subject && w.nameValue(c.subject) ? c.subject : c.identity.name,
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
        if (nk === '' || !w.nameValue(n)) continue;
        keys.add(nk);
        // A name a character has counts only on the subject's own (authority) pages.
        if (w.names.has(nk) || w.given.has(nk)) ownOnly.add(nk);
        else if (!names.includes(n)) names.push(n);
      }
      // I1.2 (ADR 0096, part 1): a subject whose every name is a placeholder has nothing to be found by.
      if (keys.size === 0) continue;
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

  /**
   * I1.2 (ADR 0096, parts 6 and 8): a page of current canon: in scope, Authoritative, outside the Legacy Canon Archive,
   * the Design References and the repository's governance pages (the pack's `retag.excludedAreas`).
   */
  inCurrentCanon(w: World, pageId: string, inScope?: ReadonlyMap<string, unknown>): boolean {
    const scope = inScope ?? this.d.consistency.d.appraisal.index.pages(w.projectId);
    if (this.pageExclusion(w, scope, pageId)) return false;
    const p = w.page(pageId);
    if (p.lifecycle !== 'Authoritative') return false;
    const governed = (w.pack.retag?.excludedAreas ?? []).map(textKey);
    const path = p.path.split(/\s*[/>]\s*/u).map((x) => textKey(x.replace(/^\[[A-Z]+\]\s*/u, '')));
    return !path.some((x) => governed.includes(x));
  }

  private leaveOutPreRewrite(w: World): boolean {
    return w.rules.nonCurrent?.exclude === true;
  }

  /** A page's passages: each sentence of its text blocks, and each sidebar field. */
  passagesOf(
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
  pagesHolding(projectId: string, phrases: readonly string[]): Set<string> {
    const out = new Set<string>();
    for (const p of phrases) {
      const value = p
        .split(/[\s\p{Pd}]+/u)
        .filter((x) => x !== '')
        .join(' ');
      if (value === '') continue;
      for (const id of this.fts.pagesFor(projectId, { value, phrase: true }).keys()) out.add(id);
    }
    return out;
  }

  /**
   * Every passage of a subject: on its authority pages (and its own pages) every passage, elsewhere every sentence that
   * names it; with what was left out, by reason.
   */
  subjectPassages(
    w: World,
    s: Subject,
    o: { readonly include?: ReadonlySet<Includable>; readonly units?: Map<string, TextUnit[]> } = {},
  ): { passages: Passage[]; excluded: Partial<Record<Exclusion, number>> } {
    const include = o.include ?? new Set<Includable>();
    const inScope = this.d.consistency.d.appraisal.index.pages(w.projectId);
    const read = pageUnits(this.d.db, 'indexed');
    const unitsOf = (id: string) => {
      let u = o.units?.get(id);
      if (!u) {
        u = read(w.projectId, id);
        o.units?.set(id, u);
      }
      return u;
    };
    const nameTexts = [...new Set([...s.names, ...[...s.keys].filter((k) => s.ownOnly.has(k))])];
    const pages = this.pagesHolding(w.projectId, [...s.names, ...nameTexts]);
    for (const id of s.authorityPageIds) pages.add(id);
    const excluded: Partial<Record<Exclusion, number>> = {};
    const passages: Passage[] = [];
    for (const pageId of [...pages].sort()) {
      const why = this.pageExclusion(w, inScope, pageId);
      if (why && !(include as ReadonlySet<string>).has(why)) {
        excluded[why] = (excluded[why] ?? 0) + 1;
        continue;
      }
      const own = this.ownPage(w, s, pageId);
      const authority = s.authorityPageIds.has(pageId);
      const accept = this.acceptor(w, s, pageId);
      const info = w.page(pageId);
      for (const p of this.passagesOf(w, unitsOf(pageId), pageId)) {
        const names = own ? nameTexts : s.names;
        const mentions = findTerms(p.text, names).some((m) => accept(nameKeyOf(m.text), 'name'));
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
    }
    return { passages, excluded };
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
      w = await this.d.consistency.world(projectId);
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
    const decls = this.store.declarations(projectId, { activeOnly: true });
    if (decls.length === 0) return [];
    const w = await this.d.consistency.world(projectId);
    const subjects = this.subjects(w, decls);
    const names = this.nameIndex(w, subjects);
    const inScope = this.d.consistency.d.appraisal.index.pages(projectId);
    const suppressed = this.store.suppressed(projectId);
    // I1.2 (ADR 0096, 0b): a decision also holds by the passage's words, so it survives the passage moving or a new id.
    const matches = this.store.suppressedMatches(projectId);
    const read = pageUnits(this.d.db, 'indexed');
    const slicer = new Slicer();
    const out: RetiredAuditItem[] = [];
    const seen = new Set<string>();
    for (const s of subjects) {
      for (const decl of s.declarations) {
        const authorities = decl.authorityPageIds.map((id) => ({ id, name: w.page(id).name }));
        for (const pageId of [...this.pagesHolding(projectId, decl.terms)].sort()) {
          if (slicer.due()) await slicer.turn();
          if (this.pageExclusion(w, inScope, pageId)) continue;
          const own = this.ownPage(w, s, pageId);
          const authority = s.authorityPageIds.has(pageId);
          const accept = this.acceptor(w, s, pageId);
          const info = w.page(pageId);
          for (const p of this.passagesOf(w, read(projectId, pageId), pageId)) {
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
              if (
                seen.has(key) ||
                suppressed.has(retiredItemKey(key)) ||
                matches.has(retiredMatchKey(decl.id, m.term, p.text))
              )
                continue;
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
                  matchKey: retiredMatchKey(decl.id, m.term, p.text),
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

  // ============================================================================================ Part 2: sweeps

  private async worldAndSubjects(projectId: string): Promise<{ w: World; subjects: Subject[] }> {
    const w = await this.d.consistency.world(projectId);
    return { w, subjects: this.subjects(w, this.store.declarations(projectId, { activeOnly: true })) };
  }

  /** The digest of a subject's passages on its authority pages only (I1.2, part 5: "its authority changed"). */
  static authorityDigestOf(passages: readonly Passage[]): string {
    return Inconsistencies.digestOf(passages.filter((p) => p.authority));
  }

  /**
   * The next subjects due, I1.2 (ADR 0096, part 5) in priority order: those put at the front (the owner's pane or
   * `inconsistency_prioritise`), then those whose authority pages changed since they were checked, then those never
   * checked, then those whose passages changed elsewhere. By name within each; the cursor holds the place.
   */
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
    const { w, subjects } = await this.worldAndSubjects(projectId);
    const after = o.cursor ? decodeCursor(o.cursor) : null;
    const checks = this.store.checks(projectId);
    const priorities = this.store.priorities(projectId);
    const units = new Map<string, TextUnit[]>();
    const slicer = new Slicer();
    const memo = new Map<string, Passage[]>();
    const passagesOf = (s: Subject) => {
      let p = memo.get(s.key);
      if (!p) {
        p = this.subjectPassages(w, s, { units }).passages;
        memo.set(s.key, p);
      }
      return p;
    };
    // The buckets: 0 prioritised, 1 authority changed, 2 never checked, 3 changed elsewhere (the rest are not due).
    const ranked: { s: Subject; b: number }[] = [];
    for (const s of subjects) {
      if (slicer.due()) await slicer.turn();
      const c = checks.get(s.key);
      if (priorities.has(s.key)) ranked.push({ s, b: 0 });
      else if (!c) ranked.push({ s, b: 2 });
      else if (c.authorityDigest !== null) {
        const ps = passagesOf(s);
        const ad = Inconsistencies.authorityDigestOf(ps);
        if (ad !== c.authorityDigest) ranked.push({ s, b: 1 });
        else if (Inconsistencies.digestOf(ps) !== c.digest) ranked.push({ s, b: 3 });
      } else ranked.push({ s, b: 3 }); // checked before I1.2: due when its digest changed (seen below)
    }
    const order = (x: { s: Subject; b: number }) => `${x.b}\u0001${textKey(x.s.name)}\u0001${x.s.key}`;
    ranked.sort((a, b) => order(a).localeCompare(order(b)));
    const from = after
      ? ranked.findIndex((x) => order(x).localeCompare(`${after.b ?? 0}\u0001${after.n}\u0001${after.k}`) > 0)
      : 0;
    const due: Obj[] = [];
    let last: { s: Subject; b: number } | null = null;
    let scanned = 0;
    const rest = from < 0 ? [] : ranked.slice(from);
    for (const x of rest) {
      if (due.length >= o.limit) break;
      if (slicer.due()) await slicer.turn();
      last = x;
      scanned++;
      const s = x.s;
      const passages = passagesOf(s);
      const digest = Inconsistencies.digestOf(passages);
      const c = checks.get(s.key);
      if (x.b === 3 && c && c.digest === digest) continue;
      const p = priorities.get(s.key);
      due.push({
        subject: s.name,
        key: s.key,
        ...(s.identityPageId ? { identityPageId: s.identityPageId } : {}),
        digest,
        passages: passages.length,
        retiredDescriptions: s.declarations.length,
        why:
          x.b === 0
            ? `put at the front by ${p!.by}${p!.reason ? `: ${p!.reason}` : ''}`
            : x.b === 1
              ? 'its authority pages changed since it was checked'
              : x.b === 2
                ? 'never checked'
                : 'its passages changed elsewhere since it was checked',
        ...(c ? { lastChecked: { at: c.checkedAt, by: c.principalLabel, run: c.run } } : {}),
      });
    }
    const more = last !== null && rest.indexOf(last) < rest.length - 1;
    return {
      subjects: due,
      nextCursor: more && last ? encodeCursor({ b: last.b, n: textKey(last.s.name), k: last.s.key }) : null,
      scanned,
      totalSubjects: subjects.length,
      note:
        due.length === 0
          ? more
            ? 'None due in this stretch: call again with nextCursor.'
            : 'Nothing is due: every subject was checked since its passages last changed.'
          : 'Read each with inconsistency_subject_context, report only from evidence, then inconsistency_mark_checked with the digest you read.',
    };
  }

  /** I1.2 (ADR 0096, part 5): puts subjects at the front of the queue (until they are next marked checked). Audited. */
  async prioritise(
    projectId: string,
    list: readonly string[],
    reason: string,
    by: { readonly principalId: string; readonly label: string },
  ): Promise<Obj[]> {
    const { subjects } = await this.worldAndSubjects(projectId);
    const out: Obj[] = [];
    for (const q of list) {
      const s = this.resolveSubject(subjects, q);
      this.store.prioritise(projectId, s.key, reason.trim(), by.label);
      out.push({ subject: s.name, key: s.key });
    }
    this.d.audit?.(by.principalId, 'inconsistency.prioritise', null, undefined, {
      projectId,
      subjects: out.map((x) => x.key),
      reason: reason.trim(),
    });
    return out;
  }

  /** A subject's whole context for a sweep: authority pages, every passage that mentions it, the owner's decisions. */
  async context(
    projectId: string,
    q: string,
    o: { readonly limit: number; readonly offset: number; readonly include?: readonly Includable[] },
  ): Promise<Obj> {
    const { w, subjects } = await this.worldAndSubjects(projectId);
    const s = this.resolveSubject(subjects, q);
    const include = new Set(o.include ?? []);
    const { passages, excluded } = this.subjectPassages(w, s, { include });
    // The digest is always of the default scope (what the queue compares), whatever `include` asked for.
    const digest =
      include.size === 0
        ? Inconsistencies.digestOf(passages)
        : Inconsistencies.digestOf(this.subjectPassages(w, s).passages);
    const sorted = [...passages].sort(
      (a, b) => Number(b.authority) - Number(a.authority) || a.pageName.localeCompare(b.pageName),
    );
    const page = sorted.slice(o.offset, o.offset + o.limit);
    // I1.2 (ADR 0096, part 2): each passage's evidence: when it changed, its dates, the people it names.
    const changed = await this.changedAts(projectId, page);
    const map = this.eraMap();
    const index = identityIndex(w, this.renames(projectId));
    const decisions = this.store.decisions(projectId, { subjectKey: s.key });
    const reports = this.store.reports(projectId, { subjectKey: s.key });
    return {
      subject: {
        key: s.key,
        name: s.name,
        ...(s.identityPageId ? { identityPageId: s.identityPageId } : {}),
        names: s.names,
        // I1.2 (part 2c): every name the subject goes by (names, aliases, display name, titled aliases, renames).
        identity: [
          ...new Map(
            [...index]
              .filter(([, hits]) => hits.some((h) => h.subjectKey === s.key))
              .map(([k, hits]) => [
                k,
                { key: k, via: hits.find((h) => h.subjectKey === s.key)!.via, shared: hits.length > 1 },
              ]),
          ).values(),
        ].slice(0, 100),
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
        ...(this.d.pieceHistory ? changedView(changed.get(p.id)) : {}),
        ...(() => {
          const dates = datesOf(w, p.text, map);
          return dates.length > 0 ? { dates } : {};
        })(),
        ...(() => {
          const people = namesIn(index, p.text).map((n) => ({
            name: n.name,
            resolvesTo: n.resolvesTo.map((h) => ({ key: h.subjectKey, subject: h.subject, via: h.via })),
          }));
          return people.length > 0 ? { people } : {};
        })(),
      })),
      total: passages.length,
      nextOffset: o.offset + page.length < passages.length ? o.offset + page.length : null,
      excluded,
      ownerDecisions: decisions.map(decisionView),
      reports: reports.map((r) => ({
        id: r.id,
        state: r.state,
        kind: r.kind,
        ...(r.basis ? { basis: r.basis } : {}),
        aspect: r.aspect,
        conflict: r.conflict,
        passages: r.passages.map((p) => ({ passageId: p.passageId, role: p.role })),
        ...(r.answer ? { answer: r.answer } : {}),
      })),
      rules:
        'Decide in order: identity (two names of one person are no conflict) → valid dates (a date the calendar refuses loses) → established over legacy (a current date over an archive era) → newer (by changedAt) → consensus (two or more Authoritative pages) → otherwise ask a question. Check sums (48,000 may be 2 × 24,000). Report only from these passages; never edit pages; mark the subject checked with this digest when done.',
    };
  }

  /**
   * Part 2, as I1.2 (ADR 0096, part 3) widened it: one agent's report, with its kind, its decided side and the basis it
   * was decided on, checked and deduplicated, recorded for the owner. Never changes a page.
   *
   * - `stale`: a passage behind the subject's authority page (the decided side is on it; basis `owner` by default).
   * - `authority_outdated`: the authority page itself is behind (the decided side elsewhere).
   * - `internal`: one page against itself. `unowned`: a subject with no authority page.
   * - `question`: no side decided; the owner answers on the pane (its own cap).
   *
   * The bridge checks the passages, the basis (`newer` by the snapshots' changedAt, `valid` by the calendar,
   * `canon_date`, `consensus` by the pages, `owner` by the authority pages and the owner's answers), refuses two names
   * of one person as two sides, and a figure that may be a total of the other side's (unless `notATotal`).
   */
  async report(projectId: string, who: Reporter, i: ReportInput): Promise<StoredReport> {
    const now = this.d.now();
    const run = runOf(who, i.run, now);
    const kind: ReportKind = i.kind ?? 'stale';
    const question = kind === 'question';
    const max = question
      ? (this.d.questionsPerRunMax?.() ?? DEFAULT_QUESTIONS_PER_RUN)
      : this.d.reportsPerRunMax();
    const used = this.store.countInRun(projectId, who.principalId, run, { questions: question });
    if (used >= max)
      throw new InconsistencyError(
        429,
        question ? 'QUESTION_CAP_REACHED' : 'REPORT_CAP_REACHED',
        question
          ? `This run (${run}) has asked ${used} questions, the most one run may ask (INCONSISTENCY_QUESTIONS_PER_RUN_MAX, ${max}). Nothing was recorded.`
          : `This run (${run}) has made ${used} reports, the most one run may make (INCONSISTENCY_REPORTS_PER_RUN_MAX, ${max}). Nothing was recorded: stop reporting and mark what you checked.`,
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
    const questionText = tidy(i.question ?? '');
    if (question && questionText === '')
      throw new InconsistencyError(
        400,
        'NO_QUESTION',
        'A question asks the owner something: write it (question).',
      );
    const { w, subjects } = await this.worldAndSubjects(projectId);
    const s = this.resolveSubject(subjects, i.subject);
    const { passages } = this.subjectPassages(w, s);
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
    // The roles: the decided side ("authority", or "decided"), the losing side ("stale", or "losing"), a question's sides.
    const roleOf = (r: InputRole): 'authority' | 'stale' | 'side' =>
      r === 'decided' || r === 'authority' ? 'authority' : r === 'losing' || r === 'stale' ? 'stale' : 'side';
    const roled = i.passages.map((p) => ({ ...p, role: roleOf(p.role) }));
    const authority = roled.filter((p) => p.role === 'authority');
    const stale = roled.filter((p) => p.role === 'stale');
    const sides = roled.filter((p) => p.role === 'side');
    if (question) {
      if (authority.length > 0 || stale.length > 0 || sides.length < 2)
        throw new InconsistencyError(
          400,
          'INVALID_REPORT',
          'A question decides no side: name at least two passages, each with role "side".',
        );
    } else if (authority.length === 0 || stale.length === 0 || sides.length > 0)
      throw new InconsistencyError(
        400,
        'INVALID_REPORT',
        'A report names its decided side (role "decided" or "authority") and its losing side (role "losing" or "stale"), at least one passage each, from evidence. Ask a question (kind "question") when you cannot decide.',
      );
    const basis: Basis | null = question ? null : (i.basis ?? (kind === 'stale' ? 'owner' : null));
    if (!question && !basis)
      throw new InconsistencyError(
        400,
        'NO_BASIS',
        'Say what decided it (basis): newer, valid, canon_date, consensus or owner.',
      );
    const authorityPageId =
      i.authorityPageId ??
      (kind === 'stale' ? null : byId.get((authority[0] ?? sides[0])!.passageId)!.pageId);
    if (!authorityPageId)
      throw new InconsistencyError(
        400,
        'INVALID_REPORT',
        'A stale report names its authority page (authorityPageId).',
      );
    if (kind === 'stale') {
      const wrongPage = authority.filter((p) => byId.get(p.passageId)!.pageId !== authorityPageId);
      if (wrongPage.length > 0)
        throw new InconsistencyError(
          400,
          'AUTHORITY_MISMATCH',
          `${wrongPage.map((p) => p.passageId).join(', ')}: an authority passage is on the authority page only (${authorityPageId}).`,
        );
      const authorityInfo = w.page(authorityPageId);
      if (authorityInfo.lifecycle !== null && authorityInfo.lifecycle !== 'Authoritative')
        throw new InconsistencyError(
          400,
          'AUTHORITY_NOT_CANON',
          `${authorityInfo.name} is ${authorityInfo.lifecycle}: an authority page is Authoritative.`,
        );
    }
    if (kind === 'authority_outdated' && !stale.some((p) => byId.get(p.passageId)!.authority))
      throw new InconsistencyError(
        400,
        'INVALID_REPORT',
        'authority_outdated: the losing side is on one of the subject’s authority pages.',
      );
    if (kind === 'internal' && new Set(roled.map((p) => byId.get(p.passageId)!.pageId)).size !== 1)
      throw new InconsistencyError(400, 'INVALID_REPORT', 'internal: every passage is on the same page.');
    if (kind === 'unowned' && s.identityPageId !== null)
      throw new InconsistencyError(
        400,
        'INVALID_REPORT',
        `unowned: ${s.name} has an identity page; report it as stale or authority_outdated.`,
      );
    for (const p of stale) {
      const text = byId.get(p.passageId)!.text;
      if (p.correction === undefined || tidy(p.correction) === '')
        throw new InconsistencyError(
          400,
          'NO_CORRECTION',
          `${p.passageId}: a losing passage carries its suggested correction (the passage rewritten).`,
        );
      if (tidy(p.correction) === tidy(text))
        throw new InconsistencyError(
          400,
          'NO_CORRECTION',
          `${p.passageId}: the correction is the passage as it stands.`,
        );
    }
    // I1.2 (part 2c): two names of one person are no conflict.
    if (i.names) {
      const index = identityIndex(w, this.renames(projectId));
      const [a, b] = i.names.map((n) => resolveIdentity(index, n));
      const same = a!.find((x) => b!.some((y) => y.subjectKey === x.subjectKey));
      if (same && a!.length === 1 && b!.length === 1)
        throw new InconsistencyError(
          409,
          'SAME_PERSON',
          `“${i.names[0]}” and “${i.names[1]}” are both ${same.subject} (${a![0]!.via}; ${b![0]!.via}): one person, not two. Nothing was recorded.`,
          { subject: same.subjectKey, names: i.names },
        );
    }
    const text = (xs: readonly { passageId: string }[]) => xs.map((p) => byId.get(p.passageId)!.text);
    // I1.2 (part 3): a figure that may be a total of the other side's is not a contradiction until it is checked.
    if (!i.notATotal) {
      const sum = question
        ? possibleTotal(text(sides.slice(0, 1)), text(sides.slice(1)))
        : possibleTotal(text(authority), text(stale));
      if (sum)
        throw new InconsistencyError(
          409,
          'POSSIBLE_TOTAL',
          `${sum.how}: one side may count a total the other counts in parts. Check that both count the same thing; pass notATotal: true if they do. Nothing was recorded.`,
          sum,
        );
    }
    let evidence: Obj = {};
    if (basis)
      evidence = await this.checkBasis(
        w,
        s,
        basis,
        authority.map((p) => byId.get(p.passageId)!),
        stale.map((p) => byId.get(p.passageId)!),
      );
    const aspectKey = textKey(aspect);
    const staleIds = (question ? sides : stale).map((p) => p.passageId).sort();
    const dedupeKey = sha1([s.key, aspectKey, ...staleIds].join('\u0001')).slice(0, 24);
    // Deduplicated by the passages and the conflict: the same stale passage reported for the same aspect, open,
    // intentional or dismissed, is refused. I1.2 (ADR 0096, 0b): also by the passages' normalised words.
    const staleHashes = new Set(staleIds.map((id) => normHash(byId.get(id)!.text)));
    const standing = this.store
      .reports(projectId, { subjectKey: s.key, states: ['open', 'intentional', 'dismissed'] })
      .find(
        (r) =>
          r.dedupeKey === dedupeKey ||
          (textKey(r.aspect) === aspectKey &&
            r.passages.some(
              (p) =>
                (p.role === 'stale' || p.role === 'side') &&
                (staleIds.includes(p.passageId) || staleHashes.has(normHash(p.text))),
            )),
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
    const matchKeys = [...this.store.suppressedMatches(projectId)];
    const ruleHit =
      staleIds.find((id) => ruleKeys.some((k) => k.includes(`:${id}:`))) ??
      staleIds.find((id) => {
        const h = normHash(byId.get(id)!.text);
        return matchKeys.some(
          (k) =>
            (k.startsWith('rd:') && k.endsWith(`:h:${h}`)) ||
            k === reportMatchKey(s.key, aspect, byId.get(id)!.text),
        );
      });
    if (ruleHit)
      throw new InconsistencyError(
        409,
        'DECIDED_BY_OWNER',
        `${ruleHit}: the owner marked a finding on this passage (or the same words elsewhere) intentional or dismissed; nothing was recorded.`,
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
    const stored: ReportPassage[] = roled.map((x) => {
      const p = byId.get(x.passageId)!;
      const ev = (evidence.passages as Record<string, Obj> | undefined)?.[p.id];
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
        ...(typeof ev?.changedAt === 'string' ? { changedAt: ev.changedAt } : {}),
      };
    });
    const r = this.store.addReport(projectId, {
      subject: s.name,
      subjectKey: s.key,
      aspect,
      conflict,
      reasoning,
      authorityPageId,
      passages: stored,
      dedupeKey,
      principalId: who.principalId,
      principalLabel: who.label,
      run,
      kind,
      basis,
      question: question ? questionText : null,
    });
    this.d.audit?.(who.principalId, 'inconsistency.report', r.id, undefined, {
      projectId,
      subject: s.key,
      aspect,
      kind,
      basis,
      passages: staleIds,
      run,
    });
    return r;
  }

  /** The recorded renames of characters (done), as the identity index reads them. */
  private renames(projectId: string): Rename[] {
    try {
      return (
        this.d.db
          .prepare(
            `SELECT subject_id, old_name, new_name FROM pack_renames WHERE project_id = ? AND state = 'done' AND subject_kind = 'character'`,
          )
          .all(projectId) as { subject_id: string; old_name: string; new_name: string }[]
      ).map((r) => ({ subjectId: r.subject_id, oldName: r.old_name, newName: r.new_name }));
    } catch {
      return [];
    }
  }

  /** The passages' changedAt (from the snapshots), by passage id; memoised per page piece. */
  private async changedAts(projectId: string, list: readonly Passage[]): Promise<Map<string, ChangedAt>> {
    const out = new Map<string, ChangedAt>();
    const h = this.d.pieceHistory;
    if (!h) return out;
    const states = new Map<string, readonly HistoryState[]>();
    const slicer = new Slicer();
    for (const p of list) {
      if (slicer.due()) await slicer.turn();
      const k = `${p.pageId}:${p.field !== null ? '' : (p.documentId ?? '')}`;
      let s = states.get(k);
      if (!s) {
        try {
          s = await h(projectId, p.pageId, { documentId: p.field !== null ? null : p.documentId });
        } catch {
          s = [];
        }
        states.set(k, s);
      }
      out.set(p.id, changedAtOf(p.text, s));
    }
    return out;
  }

  /** Checks a report's basis against the evidence; refused with what is missing. Returns the evidence it read. */
  private async checkBasis(
    w: World,
    s: Subject,
    basis: Basis,
    decided: readonly Passage[],
    losing: readonly Passage[],
  ): Promise<Obj> {
    const map = this.eraMap();
    if (basis === 'newer') {
      const c = await this.changedAts(w.projectId, [...decided, ...losing]);
      const key = (p: Passage) => changeKey(c.get(p.id) ?? { changedAt: null, noHistory: true });
      const dk = decided.map(key);
      const lk = losing.map(key);
      if (dk.some((x) => x === null) || lk.some((x) => x === null))
        throw new InconsistencyError(
          409,
          'NEWER_UNPROVEN',
          'The snapshots do not show when each passage changed (no history of a page): “newer” cannot be checked. Decide on another basis, or ask a question.',
        );
      const oldestDecided = Math.min(...(dk as number[]));
      const newestLosing = Math.max(...(lk as number[]));
      if (!(oldestDecided > newestLosing))
        throw new InconsistencyError(
          409,
          'NEWER_UNPROVEN',
          'The decided side is not newer than the losing side by the snapshots (read each passage’s changedAt in the context): decide on another basis, or ask a question.',
          {
            changedAt: Object.fromEntries([...c].map(([k, v]) => [k, v])),
          },
        );
      return { passages: Object.fromEntries([...c].map(([k, v]) => [k, v])) };
    }
    if (basis === 'valid' || basis === 'canon_date') {
      const marks = (p: Passage) => datesOf(w, p.text, map);
      const dv = decided.flatMap(marks);
      const lv = losing.flatMap(marks);
      if (basis === 'valid') {
        if (dv.length === 0 || dv.some((m) => m.status !== 'valid') || !lv.some((m) => m.status !== 'valid'))
          throw new InconsistencyError(
            409,
            'VALID_UNPROVEN',
            '“valid”: every date of the decided side is one the calendar reads, and the losing side holds a date it refuses or a legacy one. That is not so here.',
            { decided: dv, losing: lv },
          );
      } else if (!dv.some((m) => m.status === 'valid') || lv.length === 0)
        throw new InconsistencyError(
          409,
          'CANON_DATE_UNPROVEN',
          '“canon_date”: the decided side states a date the calendar reads, and the losing side a different one.',
          { decided: dv, losing: lv },
        );
      return {};
    }
    if (basis === 'consensus') {
      const pagesOf = (xs: readonly Passage[]) =>
        new Set(xs.filter((p) => w.page(p.pageId).lifecycle === 'Authoritative').map((p) => p.pageId));
      const d = pagesOf(decided);
      const l = new Set(losing.map((p) => p.pageId));
      if (d.size < 2 || d.size <= l.size)
        throw new InconsistencyError(
          409,
          'CONSENSUS_UNPROVEN',
          `“consensus”: the decided side stands on at least two Authoritative pages, more than the losing side (here ${d.size} against ${l.size}).`,
        );
      return {};
    }
    // owner: the decided side is on the subject's authority pages (the owner's own), or the owner answered it before.
    const answered = this.store
      .reports(w.projectId, { subjectKey: s.key })
      .some(
        (r) =>
          r.answer &&
          r.passages.some(
            (p) => p.role === 'authority' && decided.some((x) => normHash(x.text) === normHash(p.text)),
          ),
      );
    if (!decided.every((p) => s.authorityPageIds.has(p.pageId)) && !answered)
      throw new InconsistencyError(
        409,
        'OWNER_UNPROVEN',
        '“owner”: the decided side is on the subject’s authority pages (its identity page, or a page the owner named), or the owner answered it before.',
      );
    return {};
  }

  private eraMap(): EraMapEntry[] {
    return (
      parseEraMapSafe(this.d.eraMap?.() ?? DEFAULT_LEGACY_ERA_MAP) ?? parseEraMapSafe(DEFAULT_LEGACY_ERA_MAP)!
    );
  }

  /** Part 2: marks subjects checked at the digest the agent read (a later change makes them due again). */
  async markChecked(
    projectId: string,
    who: Reporter,
    list: readonly { readonly subject: string; readonly digest?: string | undefined }[],
    runIn?: string,
  ): Promise<Obj[]> {
    const { w, subjects } = await this.worldAndSubjects(projectId);
    const run = runOf(who, runIn, this.d.now());
    const units = new Map<string, TextUnit[]>();
    const out: Obj[] = [];
    for (const x of list) {
      const s = this.resolveSubject(subjects, x.subject);
      const ps = this.subjectPassages(w, s, { units }).passages;
      const now = Inconsistencies.digestOf(ps);
      const digest = x.digest ?? now;
      // I1.2 (part 5): the authority pages' own digest, so a later change to them puts the subject first.
      this.store.markChecked(
        projectId,
        s.key,
        digest,
        { principalId: who.principalId, label: who.label, run },
        digest === now ? Inconsistencies.authorityDigestOf(ps) : null,
      );
      out.push({
        subject: s.name,
        key: s.key,
        digest,
        ...(digest !== now
          ? { dueAgain: true, why: 'its passages changed after you read them: it stays in the queue' }
          : {}),
      });
    }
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

  // ============================================================================================ I1.2: decided sides

  /**
   * I1.2 (ADR 0096, part 3): the owner flips a report's decided side: the losing passages become the decided side and
   * the decided ones lose (each needs a correction before its Fix; the pane asks). Basis `owner`. Audited.
   */
  flip(projectId: string, key: string, actor: string): StoredReport {
    const r = this.openReport(projectId, key);
    if (r.kind === 'question')
      throw new InconsistencyError(409, 'IS_A_QUESTION', 'A question has no decided side: answer it.');
    const passages = r.passages.map((p) => {
      const { correction: _c, ...rest } = p;
      void _c;
      return { ...rest, role: p.role === 'authority' ? ('stale' as const) : ('authority' as const) };
    });
    this.store.setReportSide(projectId, r.id, { passages, basis: 'owner', flipped: !r.flipped });
    this.d.audit?.(actor, 'inconsistency.flip', key, { basis: r.basis }, { projectId, flipped: !r.flipped });
    return this.store.report(projectId, r.id)!;
  }

  /**
   * I1.2 (ADR 0096, part 3): the owner answers a question: the passages named are the decided side, the rest lose
   * (their corrections the owner writes on Fix). Basis `owner`; the answer kept, and read by agents. Audited.
   */
  answer(
    projectId: string,
    key: string,
    decided: readonly string[],
    note: string,
    actor: string,
  ): StoredReport {
    const r = this.openReport(projectId, key);
    const ids = new Set(decided);
    if (ids.size === 0 || ![...ids].every((id) => r.passages.some((p) => p.passageId === id)))
      throw new InconsistencyError(400, 'NAME_THE_SIDE', 'Name the passage (or passages) that are right.');
    if (ids.size === r.passages.length)
      throw new InconsistencyError(
        400,
        'NAME_THE_SIDE',
        'Every passage is right: mark it intentional instead.',
      );
    const passages = r.passages.map((p) => ({
      ...p,
      role: ids.has(p.passageId) ? ('authority' as const) : ('stale' as const),
    }));
    this.store.setReportSide(projectId, r.id, {
      passages,
      basis: 'owner',
      answer: { side: [...ids], note: note.trim(), by: actor, at: new Date(this.d.now()).toISOString() },
    });
    this.d.audit?.(actor, 'inconsistency.answer', key, undefined, {
      projectId,
      decided: [...ids],
      note: note.trim(),
    });
    return this.store.report(projectId, r.id)!;
  }

  private openReport(projectId: string, key: string): StoredReport {
    const id = key.startsWith('ir:') ? key.slice(3) : key;
    const r = this.store.report(projectId, id);
    if (!r) throw new InconsistencyError(404, 'ITEM_NOT_FOUND', `No report ${key}.`);
    const d = this.store.decision(projectId, `ir:${r.id}`);
    if (r.state !== 'open' || (d && d.decision !== 'fix_failed'))
      throw new InconsistencyError(409, 'NOT_OPEN', `This report is ${d?.decision ?? r.state}.`);
    return r;
  }

  // ============================================================================================ I1.2: agents' declarations

  /** The terms a declaration may hold: not on the stoplist, long enough (RETIRED_TERM_STOPLIST, RETIRED_TERM_MIN_LENGTH). */
  checkTerms(terms: readonly string[]): void {
    const stop = new Set(
      listOf(this.d.retiredStoplist?.() ?? DEFAULT_RETIRED_TERM_STOPLIST.join(', ')).map((t) => normText(t)),
    );
    const min = this.d.retiredMinLength?.() ?? DEFAULT_RETIRED_TERM_MIN_LENGTH;
    const bad = terms
      .map((t) => tidy(t))
      .filter((t) => stop.has(normText(t)) || normText(t).replace(/ /g, '').length < min);
    if (bad.length > 0)
      throw new InconsistencyError(
        400,
        'TERM_TOO_GENERIC',
        `${bad.map((t) => `“${t}”`).join(', ')}: too generic to retire (on the stoplist, or shorter than ${min} letters). Retire the description itself (“blonde”, “blue-violet eyes”).`,
        { terms: bad, minLength: min },
      );
  }

  /**
   * I1.2 (ADR 0096, part 4): an agent declares a retired description it found (or made, rewriting): the subject, the
   * terms, what replaces them, and its basis (the authority pages that say so, and what changed on them). Recorded with
   * the agent; the nightly audit finds what still uses the terms; the owner lists, edits, disables or removes it.
   */
  async declareRetired(
    projectId: string,
    who: Reporter,
    i: {
      readonly subject: string;
      readonly terms: readonly string[];
      readonly replacement: string;
      readonly basis: { readonly pages: readonly string[]; readonly change: string };
      readonly aliases?: readonly string[];
    },
  ): Promise<RetiredDeclaration> {
    this.checkTerms(i.terms);
    if (tidy(i.basis.change) === '')
      throw new InconsistencyError(400, 'NO_BASIS', 'Say what changed on the basis pages (basis.change).');
    const { w, subjects } = await this.worldAndSubjects(projectId);
    for (const id of i.basis.pages) {
      const p = w.page(id);
      if (p.lifecycle !== 'Authoritative' || p.area !== null)
        throw new InconsistencyError(
          400,
          'BASIS_NOT_CANON',
          `${p.name}: a basis page is an Authoritative page of current canon (it is ${p.area ?? p.lifecycle ?? 'not indexed'}).`,
        );
    }
    let identityPageId: string | null = null;
    try {
      identityPageId = this.resolveSubject(subjects, i.subject).identityPageId;
    } catch {
      identityPageId = null; // a subject that is no character: kept by its name
    }
    const input = this.checkDeclaration({
      subject: i.subject,
      identityPageId,
      authorityPageIds: i.basis.pages,
      terms: i.terms,
      replacement: i.replacement,
      aliases: i.aliases ?? [],
      note: `Declared by ${who.label}: ${tidy(i.basis.change)}`,
      origin: 'agent',
      principalId: who.principalId,
      basis: { pages: [...i.basis.pages], change: tidy(i.basis.change) },
    });
    const resolved = await this.resolveDeclarationSubject(projectId, input);
    const d = this.store.addDeclaration(projectId, { ...input, ...resolved }, who.principalId);
    this.d.audit?.(who.principalId, 'inconsistency.declare_retired', d.id, undefined, {
      projectId,
      subject: d.subject,
      terms: d.terms,
      basis: d.basis,
    });
    return d;
  }

  /**
   * I1.2 (ADR 0096, part 4): candidates for a retired description: the words an earlier snapshot of the subject's
   * authority pages used that they no longer use (sentences gone, and their words not elsewhere on the pages now),
   * past the stoplist and the minimum length. Free: the snapshots and the index.
   */
  async retiredCandidates(projectId: string, q: string, o: { readonly since?: string } = {}): Promise<Obj> {
    const h = this.d.pieceHistory;
    if (!h)
      throw new InconsistencyError(503, 'NO_HISTORY', 'The snapshots are not available on this bridge.');
    const { w, subjects } = await this.worldAndSubjects(projectId);
    const s = this.resolveSubject(subjects, q);
    const sinceMs = o.since ? Date.parse(o.since) : Number.NaN;
    const stop = new Set(
      listOf(this.d.retiredStoplist?.() ?? DEFAULT_RETIRED_TERM_STOPLIST.join(', ')).map((t) => normText(t)),
    );
    const min = this.d.retiredMinLength?.() ?? DEFAULT_RETIRED_TERM_MIN_LENGTH;
    const read = pageUnits(this.d.db, 'indexed');
    const nameWords = new Set(s.names.flatMap((n) => normText(n).split(' ')));
    const out: Obj[] = [];
    const slicer = new Slicer();
    for (const pageId of s.authorityPageIds) {
      if (slicer.due()) await slicer.turn();
      const units = read(projectId, pageId).filter((u) => u.unit === 'text' || u.unit === 'heading');
      const nowText = units.map((u) => u.text).join('\n');
      const nowWords = new Set(normText(nowText).split(' '));
      const nowSentences = new Set(units.flatMap((u) => passageSentences(u.text)).map(normHash));
      for (const documentId of [
        ...new Set(units.map((u) => u.documentId).filter((x): x is string => x !== null)),
      ]) {
        const states = await h(projectId, pageId, { documentId });
        const then = Number.isNaN(sinceMs)
          ? states[states.length - 1]
          : (states.find((x) => x.takenAt <= sinceMs) ?? states[states.length - 1]);
        if (!then?.text) continue;
        const gone = passageSentences(then.text.replace(/\n+/g, '. ')).filter(
          (x) => !nowSentences.has(normHash(x)),
        );
        for (const sentence of gone) {
          const words = [...new Set(normText(sentence).split(' '))].filter(
            (x) =>
              x.length >= min && !stop.has(x) && !nowWords.has(x) && !nameWords.has(x) && !/^\d+$/u.test(x),
          );
          if (words.length === 0) continue;
          out.push({
            page: { id: pageId, name: w.page(pageId).name },
            snapshotAt: new Date(then.takenAt).toISOString(),
            sentence: clip(sentence, 400),
            terms: words.slice(0, 12),
          });
        }
      }
    }
    return {
      subject: { key: s.key, name: s.name },
      authorityPages: [...s.authorityPageIds].map((id) => ({ id, name: w.page(id).name })),
      candidates: out.slice(0, 200),
      note:
        out.length === 0
          ? 'No words of an earlier snapshot of its authority pages are gone from them.'
          : 'Words the authority pages used then and no longer use. Declare those that were retired (inconsistency_declare_retired), with what replaced them; ignore the rest.',
    };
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
    this.settleFixes(projectId);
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
        state: stateOf(d),
        fixError: failedWith(d),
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
        state: stateOf(d),
        fixError: failedWith(d),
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
        state: d ? stateOf(d) : r.state,
        fixError: failedWith(d),
        summary: `${r.aspect}: ${r.conflict}`,
        code: null,
        findingId: null,
        reportId: r.id,
        authority: {
          id: r.authorityPageId,
          name: r.passages.find((p) => p.pageId === r.authorityPageId)?.pageName ?? r.authorityPageId,
        },
        // I1.2 (part 3): the decided side first, then the losing side (a question's sides as asked).
        passages: [...r.passages]
          .sort((a, b) => ROLE_ORDER[a.role] - ROLE_ORDER[b.role])
          .map((p) => ({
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
            ...(p.changedAt ? { changedAt: p.changedAt } : {}),
          })),
        reasoning: r.reasoning,
        agent: r.principalLabel,
        decision: d,
        // A question has no losing side to fix until the owner answers it.
        fix: r.kind === 'question' && !r.answer ? null : 'fix',
        createdAt: r.createdAt,
        reportKind: r.kind,
        basis: r.basis,
        question: r.question,
        ...(r.answer ? { answer: r.answer } : {}),
        flipped: r.flipped,
        ...sumsOf(r.passages),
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
        state: stateOf(d),
        fixError: failedWith(d),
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
    const counts: Obj = { open: 0, intentional: 0, dismissed: 0, fixing: 0, fixed: 0, rule: 0, agent: 0 };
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
    if (before?.decision === 'fixing')
      throw new InconsistencyError(409, 'FIX_RUNNING', 'Its Fix is still running: wait for it to finish.');
    const d = this.store.decide(projectId, {
      itemKey: key,
      source: i.source,
      decision,
      subject: i.subject,
      subjectKey: i.subjectKey,
      summary: i.summary,
      note: note.trim(),
      matchKeys: this.matchKeysOf(projectId, i),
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
    if (!before || (before.decision !== 'intentional' && before.decision !== 'dismissed'))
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
    const proposalId = r.proposalId ?? null;
    // I1.2 (ADR 0096, 0a): `fixing` while the job runs; `fixed` only once it finished and verified (settleFixes).
    this.store.decide(projectId, {
      itemKey: key,
      source: i.source,
      decision: 'fixing',
      subject: i.subject,
      subjectKey: i.subjectKey,
      summary: i.summary,
      note: `“${clip(before, 300)}” → “${clip(after, 300)}”`,
      jobId,
      proposalId,
      matchKeys: this.matchKeysOf(projectId, i),
      by: actor,
    });
    this.d.audit?.(
      actor,
      'inconsistency.fix',
      key,
      { text: before },
      { projectId, text: after, jobId, proposalId },
    );
    this.settleFixes(projectId);
    const now = this.store.decision(projectId, key);
    return {
      ...r,
      item: key,
      state: now ? stateOf(now) : 'fixing',
      ...(now?.decision === 'fix_failed' ? { error: now.error } : {}),
    };
  }

  /**
   * I1.2 (ADR 0096, 0a): the Fixes still running, settled from their jobs: `fixed` once the job finished (its verify
   * step passed), back to open with the error when it failed or was cancelled. Run when the pane reads and on a timer.
   */
  settleFixes(projectId?: string): number {
    let settled = 0;
    for (const d of this.store.fixing(projectId)) {
      const pid = (d as StoredDecision & { projectId?: string }).projectId ?? projectId;
      if (!pid) continue;
      const o = this.d.fixOutcome
        ? this.d.fixOutcome(pid, { jobId: d.jobId, proposalId: d.proposalId })
        : { state: 'succeeded' as const };
      if (o.state === 'running') continue;
      const outcome = o.state === 'succeeded' ? 'fixed' : 'fix_failed';
      const error = o.state === 'failed' ? (o.error ?? 'The fix did not finish.') : null;
      this.store.settleFix(pid, d.itemKey, outcome, error);
      if (d.itemKey.startsWith('ir:') && outcome === 'fixed')
        this.store.setReportState(pid, d.itemKey.slice(3), 'fixed');
      this.d.audit?.(
        'system',
        `inconsistency.${outcome}`,
        d.itemKey,
        { decision: 'fixing' },
        {
          projectId: pid,
          jobId: d.jobId,
          ...(error ? { error } : {}),
        },
      );
      settled++;
    }
    return settled;
  }

  /** I1.2 (ADR 0096, 0b): the normalised-text keys a decision on this item is matched by. */
  private matchKeysOf(projectId: string, i: PaneItem): string[] {
    if (i.kind === 'retired') {
      const f = i.findingId !== null ? this.d.audits?.()?.store.get(projectId, i.findingId) : null;
      const k = f && typeof f.evidence.matchKey === 'string' ? f.evidence.matchKey : null;
      return k ? [k] : [];
    }
    if (i.kind === 'report' && i.reportId) {
      const r = this.store.report(projectId, i.reportId);
      if (!r) return [];
      return r.passages
        .filter((p) => p.role === 'stale')
        .map((p) => reportMatchKey(r.subjectKey, r.aspect, p.text));
    }
    return [];
  }
}

const ROLE_ORDER: Readonly<Record<'authority' | 'stale' | 'side', number>> = {
  authority: 0,
  stale: 1,
  side: 2,
};

/** A passage's changedAt as the context shows it. */
function changedView(c: ChangedAt | undefined): Obj {
  if (!c || c.noHistory) return { changedAt: null, history: 'no snapshot of this page' };
  if (c.afterSnapshots) return { changedAt: null, newerThanSnapshots: true };
  if (c.changedAt) return { changedAt: c.changedAt };
  return { changedAt: null, earliestSnapshot: c.earliestSnapshot };
}

/** The pane's state of a decided item: a failed Fix is open again (with its error). */
const stateOf = (d: StoredDecision | null): 'open' | Decision =>
  !d || d.decision === 'fix_failed' ? 'open' : d.decision;
const failedWith = (d: StoredDecision | null): string | null =>
  d?.decision === 'fix_failed' ? (d.error ?? 'The fix did not finish.') : null;

/** A decision as agents and the pane read it. */
export function decisionView(d: StoredDecision): Obj {
  return {
    item: d.itemKey,
    source: d.source,
    decision: d.decision,
    subject: d.subject,
    summary: d.summary,
    ...(d.note ? { note: d.note } : {}),
    ...(d.decision === 'fix_failed' && d.error ? { error: d.error } : {}),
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

/** The sums warning of a report's sides (part 3), or nothing. */
function sumsOf(passages: readonly { readonly role: string; readonly text: string }[]): { sums?: string } {
  const decided = passages.filter((p) => p.role === 'authority').map((p) => p.text);
  const losing = passages.filter((p) => p.role !== 'authority').map((p) => p.text);
  const t =
    decided.length > 0 && losing.length > 0
      ? possibleTotal(decided, losing)
      : passages.length > 1
        ? possibleTotal(
            [passages[0]!.text],
            passages.slice(1).map((p) => p.text),
          )
        : null;
  return t
    ? {
        sums: `${t.how}: one side may count a total the other counts in parts. Check that both count the same thing before you fix.`,
      }
    : {};
}
