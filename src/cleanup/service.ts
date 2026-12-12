/**
 * I1.2 (ADR 0097, part 8): the current-canon clean-up. Current canon states the setting as it stands; design history
 * (provenance sections, "the former 3E 588 date", retained accounts) belongs in the Legacy Canon Archive.
 *
 * - **Scan** (`scan`): every current-canon page (Authoritative; never the Legacy Canon Archive, the Design References
 *   or the governance pages) read from the full-text index, its findings and total stored (./detect.ts), with the
 *   legacy-date scan's provenance dates as `legacy_date` findings. Free, sliced; nightly and on demand.
 * - **Agents** (`queue`, `context`, `apply`, `propose`): the pages by total; a page's findings with the archive check
 *   and the items each would lose; a **small edit** made directly (sentences or clauses only, no heading, at most
 *   `CLEANUP_SMALL_EDIT_MAX_WORDS` words, every name, date, figure and quoted term accounted for and nothing "moved"),
 *   one job journalled under "Current-canon clean-up", on the Review page with Revert; anything larger a **proposal**
 *   for the owner, flagged (section, moved, no archive copy, over the limit). Capped per run.
 * - **The owner** (`accept`, `reject`, `bulkAccept`, the pane): a proposal accepted (as proposed or narrowed) runs one
 *   job with the owner's confirmation; a rejection is remembered by the removed text's hash and never proposed again.
 *   Every decision is audited.
 */
import { createHash, randomBytes } from 'node:crypto';
import type { Db } from '../db/open.js';
import type { World } from '../consistency/service.js';
import { pageUnits } from '../appraisal/fts.js';
import type { TextUnit } from '../appraisal/extract.js';
import { drain, runSliced, Slicer, type Steps } from '../observability/slices.js';
import {
  CLEANUP_AMBIGUOUS_PATTERNS,
  CLEANUP_IN_WORLD_CONTEXT,
  CLEANUP_RESUMES_HEADING,
  CLEANUP_RETAINED_HEADING,
  CLEANUP_RETAINED_RUN_ON,
  patternListSafe,
} from '../config/canon-defaults.js';
import { compilePatterns } from '../config/layered-lists.js';
import type { FixOutcome, Inconsistencies } from '../inconsistencies/service.js';
import { passageSentences, runOf, type Reporter } from '../inconsistencies/service.js';
import type { LegacyDates, LegacyRow } from '../inconsistencies/legacy-scan.js';
import { InconsistencyError } from '../inconsistencies/store.js';
import { clip, normHash, normText, wordsOf } from '../inconsistencies/text.js';
import { negatedClauseSpan } from '../inconsistencies/retired.js';
import {
  checkAccounting,
  clauseOf,
  detectPage,
  pageInWorldContext,
  exclusionKey,
  type DetectOptions,
  uniqueItems,
  type AccountingEntry,
  type CleanupFinding,
  type FindingKind,
} from './detect.js';
import type { CleanupCut, CleanupWrite } from './write.js';
import { findBlock, runsText, viewBlocks, viewCut, type BlockView } from '../inconsistencies/blocks-view.js';
import {
  CONTEXT_MAX_CHARS,
  QUESTION_MAX_CHARS,
  SUMMARY_MAX_CHARS,
  sentenceCount,
} from '../inconsistencies/limits.js';
import type { EditDraft, OwnerBlockEdit } from '../text/block-write.js';

type Obj = Record<string, unknown>;

/** One run of the scan: what its pages share. */
interface CleanupScanRun {
  readonly projectId: string;
  readonly now: number;
  readonly read: ReturnType<typeof pageUnits>;
  readonly pats: Omit<DetectOptions, 'excluded'>;
  readonly rejected: ReadonlySet<string>;
  readonly provenance: readonly LegacyRow[];
  /** C1.1 (ADR 0099): the owner's "Not design history" exclusions. */
  readonly exclusions: readonly Exclusion[];
  /** C1.1 (ADR 0099, part 4): the open negated retired mentions, findings here too (one underlying item). */
  readonly negated: readonly NegatedMention[];
  readonly del: { run(...args: unknown[]): unknown };
  readonly ins: { run(...args: unknown[]): unknown };
  readonly total: { run(...args: unknown[]): unknown };
  readonly drop: { run(...args: unknown[]): unknown };
  readonly known: Set<string>;
  readonly counts: { pages: number; findings: number };
}
/** C1.1 (ADR 0099): the owner's "Not design history": matched words on one page (pageId) or everywhere (null). */
export interface Exclusion {
  readonly id: string;
  readonly phrase: string;
  readonly pageId: string | null;
  readonly textHash: string | null;
  readonly note: string;
  readonly createdAt: string;
  readonly createdBy: string;
}

/** C1.1 (ADR 0099, part 4): a negated retired mention, as the clean-up scan takes it. */
interface NegatedMention {
  readonly itemKey: string;
  readonly pageId: string;
  readonly documentId: string;
  readonly blockId: string;
  readonly section: string | null;
  readonly sentence: string;
  readonly term: string;
}

const sha1 = (s: string) => createHash('sha1').update(s).digest('hex');
const json = <T>(s: unknown, d: T): T => {
  if (typeof s !== 'string') return d;
  try {
    return JSON.parse(s) as T;
  } catch {
    return d;
  }
};

export const CLEANUP_TOOLS = [
  'cleanup_queue',
  'cleanup_context',
  'cleanup_apply',
  'cleanup_propose',
] as const;
export const DEFAULT_SMALL_EDIT_MAX_WORDS = 60;
export const DEFAULT_EDITS_PER_RUN = 30;
export const DEFAULT_PROPOSALS_PER_RUN = 15;

/** A write the service asks for: agents' through their own connection, the owner's with the owner's confirmation. */
export type CleanupWriter = (
  projectId: string,
  w: CleanupWrite,
) => Promise<{ readonly jobId?: string; readonly proposalId?: string }>;

export interface CleanupDeps {
  readonly db: Db;
  readonly inconsistencies: Inconsistencies;
  readonly legacy?: LegacyDates;
  /** C1.2 (ADR 0100): the effective lists (`effectiveList`), read on each use. */
  readonly headingPatterns: () => readonly string[];
  readonly phrasePatterns: () => readonly string[];
  readonly smallEditMaxWords: () => number;
  readonly editsPerRunMax: () => number;
  readonly proposalsPerRunMax: () => number;
  readonly now: () => number;
  readonly fixOutcome?: (
    projectId: string,
    ref: { readonly jobId: string | null; readonly proposalId: string | null },
  ) => FixOutcome;
  readonly audit?: (
    actor: string,
    action: string,
    target: string | null,
    before?: unknown,
    after?: unknown,
  ) => void;
}

export interface StoredFinding extends CleanupFinding {
  readonly pageId: string;
}

export type ProposalState = 'open' | 'applying' | 'applied' | 'rejected' | 'failed' | 'superseded';

export interface CleanupProposal {
  readonly id: string;
  readonly pageId: string;
  readonly pageName: string;
  readonly documentId: string;
  readonly cuts: readonly CleanupCut[];
  readonly removeBlocks: readonly string[];
  readonly accounting: Obj;
  readonly flags: readonly string[];
  readonly headings: readonly string[];
  readonly removedText: string;
  readonly textHash: string;
  readonly reason: string;
  /** I1.4 (ADR 0103, part 11): the structured account of the proposal (empty on proposals made before it). */
  readonly summary: string;
  readonly question: string;
  readonly context: string;
  /** I1.4: what goes, as readable blocks (null on proposals made before it). */
  readonly removedBlocks: readonly BlockView[] | null;
  readonly state: ProposalState;
  readonly jobId: string | null;
  readonly error: string | null;
  readonly agent: string;
  readonly run: string;
  readonly createdAt: string;
  readonly decidedAt: string | null;
  readonly decidedBy: string | null;
  /** I1.3 (ADR 0102, part 5): the blocks LegendKeeper refused on the last write, and why (Edit and apply offers them). */
  readonly refused: readonly RefusedBlock[];
}

/** I1.3 (ADR 0102, part 5): a block a write was refused on. */
export interface RefusedBlock {
  readonly blockId: string | null;
  readonly why: string;
}

/**
 * I1.3 (ADR 0102, part 5): a write LegendKeeper (or the bridge's own check of its rules) refused for its content: the
 * proposal goes back to open with the reason, and Edit and apply is offered on the block.
 */
export function contentRefusal(o: {
  readonly code?: string | null | undefined;
  readonly status?: number | undefined;
  readonly error?: string | null | undefined;
  readonly blockId?: string | null | undefined;
}): boolean {
  if (o.code === 'INVALID_CONTENT' || o.code === 'NEEDS_EDIT' || o.code === 'VALIDATION_ERROR') return true;
  if (/invalid[ _]content|would refuse it|schema validation/iu.test(o.error ?? '')) return true;
  return (o.status === 400 || o.status === 422) && !!o.blockId;
}

const proposalOf = (r: Obj): CleanupProposal => {
  const edits = json<{ cuts?: CleanupCut[]; removeBlocks?: string[] }>(r.edits, {});
  return {
    id: String(r.id),
    pageId: String(r.page_id),
    pageName: String(r.page_name),
    documentId: String(r.document_id),
    cuts: edits.cuts ?? [],
    removeBlocks: edits.removeBlocks ?? [],
    accounting: json<Obj>(r.accounting, {}),
    flags: json<string[]>(r.flags, []),
    headings: json<string[]>(r.headings, []),
    removedText: String(r.removed_text),
    textHash: String(r.text_hash),
    reason: typeof r.reason === 'string' ? r.reason : '',
    summary: typeof r.summary === 'string' ? r.summary : '',
    question: typeof r.question === 'string' ? r.question : '',
    context: typeof r.context === 'string' ? r.context : '',
    removedBlocks:
      typeof r.removed_blocks === 'string' ? json<BlockView[] | null>(r.removed_blocks, null) : null,
    state: r.state as ProposalState,
    jobId: (r.job_id as string | null) ?? null,
    error: (r.error as string | null) ?? null,
    agent: String(r.principal_label),
    run: String(r.run),
    createdAt: new Date(Number(r.created_at)).toISOString(),
    decidedAt: typeof r.decided_at === 'number' ? new Date(r.decided_at).toISOString() : null,
    decidedBy: (r.decided_by as string | null) ?? null,
    refused: json<RefusedBlock[]>(r.refused, []),
  };
};

const findingOf = (r: Obj): StoredFinding => ({
  key: String(r.key),
  pageId: String(r.page_id),
  kind: r.kind as FindingKind,
  documentId: (r.document_id as string | null) ?? null,
  blockId: (r.block_id as string | null) ?? null,
  blockIds: json<string[]>(r.block_ids, []),
  heading: (r.heading as string | null) ?? null,
  section: (r.section as string | null) ?? null,
  text: String(r.text),
  phrase: (r.phrase as string | null) ?? null,
  matched: (r.matched as string | null) ?? null,
  ...(r.ambiguous ? { ambiguous: true } : {}),
  itemKey: (r.item_key as string | null) ?? null,
  words: Number(r.words),
  score: Number(r.score),
  textHash: String(r.text_hash),
});

/** What an agent asks to remove: findings by key, or cuts and sections named directly. */
export interface RemovalInput {
  readonly pageId: string;
  readonly findings?: readonly string[];
  readonly cuts?: readonly CleanupCut[];
  readonly accounting: readonly AccountingEntry[];
  /** Legacy: a free-text reason (at most 300 characters; stored as the context). */
  readonly reason?: string;
  /** I1.4 (ADR 0103, part 11): what the removal does, in one sentence of at most 200 characters. */
  readonly summary?: string;
  /** I1.4: a question for the owner, if any: one sentence of at most 200 characters. */
  readonly question?: string;
  /** I1.4: what the owner needs to know to decide (at most 300 characters). */
  readonly context?: string;
  readonly run?: string;
  /** C1.1 (ADR 0099): cleanup_apply's dry run: the plan, each block whole before and after; nothing written. */
  readonly dryRun?: boolean;
}

/** C1.1 (ADR 0099): the owner's Edit and apply (the draft of a proposal's blocks, and the write of the owner's text). */
export interface CleanupEditor {
  draft(projectId: string, w: CleanupWrite): Promise<EditDraft>;
  edit(
    projectId: string,
    e: {
      readonly pageId: string;
      readonly pageName: string;
      readonly documentId: string;
      readonly blocks: readonly OwnerBlockEdit[];
      readonly title: string;
      readonly tool: string;
    },
  ): Promise<{ readonly jobId?: string; readonly proposalId?: string }>;
}

export class Cleanup {
  private ownerWriter: CleanupWriter | null = null;
  private ownerEditor: CleanupEditor | null = null;
  constructor(readonly d: CleanupDeps) {
    // C1.1 (ADR 0099, part 4): an Inconsistencies item decided or fixed there takes its clean-up finding with it.
    d.inconsistencies.onResolved?.((projectId, key) => {
      this.d.db
        .prepare('DELETE FROM cleanup_findings WHERE project_id = ? AND item_key = ?')
        .run(projectId, key);
    });
  }

  /** C1.1 (ADR 0099): the owner's "Not design history" exclusions, newest first. */
  exclusions(projectId: string): Exclusion[] {
    return (
      this.d.db
        .prepare('SELECT * FROM cleanup_exclusions WHERE project_id = ? ORDER BY created_at DESC, id')
        .all(projectId) as Obj[]
    ).map((r) => ({
      id: String(r.id),
      phrase: String(r.phrase),
      pageId: (r.page_id as string | null) ?? null,
      textHash: (r.finding_text_hash as string | null) ?? null,
      note: typeof r.note === 'string' ? r.note : '',
      createdAt: new Date(Number(r.created_at)).toISOString(),
      createdBy: String(r.created_by),
    }));
  }

  /** C1.1 (ADR 0099, part 4): the open negated retired mentions standing in a block of a page's text. */
  private negatedMentions(projectId: string): NegatedMention[] {
    const out: NegatedMention[] = [];
    const items = this.d.inconsistencies.items(projectId, { state: 'open', limit: 100_000, offset: 0 }).items;
    for (const i of items) {
      if (i.kind !== 'retired' || !i.negated) continue;
      for (const p of i.passages) {
        if (p.role !== 'stale') continue;
        const page = p.page as { id?: string } | undefined;
        const excerpt = typeof p.excerpt === 'string' ? p.excerpt : '';
        if (!page?.id || typeof p.documentId !== 'string' || typeof p.blockId !== 'string' || excerpt === '')
          continue;
        if (excerpt.length >= 1000 && excerpt.endsWith('…')) continue; // clipped: never cut a part of it
        out.push({
          itemKey: i.key,
          pageId: page.id,
          documentId: p.documentId,
          blockId: p.blockId,
          section: typeof p.section === 'string' ? p.section : null,
          sentence: excerpt,
          term: typeof p.term === 'string' ? p.term : '',
        });
      }
    }
    return out;
  }

  /**
   * C1.1 (ADR 0099, addendum 11): the owner's "Not design history" on a finding: its matched words are never flagged
   * again, on this page or everywhere; the finding goes now. A negated retired mention's finding marks the
   * Inconsistencies item intentional too (one underlying item). Audited.
   */
  notDesignHistory(
    projectId: string,
    key: string,
    o: { readonly scope: 'page' | 'everywhere'; readonly note?: string },
    actor: string,
  ): Obj {
    const row = this.d.db
      .prepare('SELECT * FROM cleanup_findings WHERE project_id = ? AND key = ?')
      .get(projectId, key) as Obj | undefined;
    if (!row)
      throw new InconsistencyError(
        404,
        'FINDING_NOT_FOUND',
        'No such finding (scan again: it may be gone since).',
      );
    const f = findingOf(row);
    const phrase = exclusionKey(f.matched ?? f.heading ?? f.text);
    const id = `cx_${randomBytes(8).toString('hex')}`;
    const note = (o.note ?? '').trim();
    this.d.db
      .prepare(
        `INSERT INTO cleanup_exclusions (id, project_id, phrase, page_id, finding_text_hash, note, created_at, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        projectId,
        phrase,
        o.scope === 'page' ? f.pageId : null,
        f.textHash,
        note,
        this.d.now(),
        actor,
      );
    this.d.db.prepare('DELETE FROM cleanup_findings WHERE project_id = ? AND key = ?').run(projectId, key);
    this.retotal(projectId, f.pageId);
    if (f.itemKey)
      this.d.inconsistencies.resolvedElsewhere(
        projectId,
        f.itemKey,
        { kind: 'intentional', note: `Not design history (clean-up)${note ? `: ${note}` : ''}` },
        actor,
      );
    this.d.audit?.(
      actor,
      'cleanup.not_design_history',
      key,
      { text: f.text },
      {
        projectId,
        exclusion: id,
        phrase,
        scope: o.scope,
        pageId: f.pageId,
        itemKey: f.itemKey ?? null,
      },
    );
    return { exclusion: id, phrase, scope: o.scope, ...(f.itemKey ? { item: f.itemKey } : {}) };
  }

  /** C1.1 (ADR 0099): an exclusion taken back: its words are flagged again from the next scan. Audited. */
  removeExclusion(projectId: string, id: string, actor: string): void {
    const r = this.d.db
      .prepare('DELETE FROM cleanup_exclusions WHERE project_id = ? AND id = ?')
      .run(projectId, id) as { changes: number };
    if (r.changes === 0) throw new InconsistencyError(404, 'EXCLUSION_NOT_FOUND', 'No such exclusion.');
    this.d.audit?.(actor, 'cleanup.exclusion_removed', id, undefined, { projectId });
  }

  /** A page's total and counts, again from its stored findings. */
  private retotal(projectId: string, pageId: string): void {
    const left = this.findings(projectId, pageId);
    if (left.length === 0) {
      this.d.db
        .prepare('DELETE FROM cleanup_pages WHERE project_id = ? AND page_id = ?')
        .run(projectId, pageId);
      return;
    }
    this.d.db
      .prepare(
        'UPDATE cleanup_pages SET total = ?, findings = ?, sections = ? WHERE project_id = ? AND page_id = ?',
      )
      .run(
        left.reduce((n, f) => n + f.score, 0),
        left.length,
        left.filter((f) => f.kind === 'section').length,
        projectId,
        pageId,
      );
  }

  /**
   * C1.1 (ADR 0099, part 4): the Inconsistencies items a clean-up write resolves (a negated mention's finding whose
   * text the write removes): `fixing` on its job there, settled as a Fix.
   */
  private resolveLinked(
    projectId: string,
    pageId: string,
    gone: (f: StoredFinding) => boolean,
    ref: { readonly jobId?: string | null; readonly proposalId?: string | null },
    actor: string,
  ): void {
    for (const f of this.findings(projectId, pageId))
      if (f.itemKey && gone(f))
        this.d.inconsistencies.resolvedElsewhere(
          projectId,
          f.itemKey,
          { kind: 'written', jobId: ref.jobId ?? null, proposalId: ref.proposalId ?? null },
          actor,
        );
  }

  /** A finding a write's cuts and removed blocks take out. */
  private static removedBy(w: CleanupWrite): (f: StoredFinding) => boolean {
    const cut = w.cuts.map((c) => ({ blockId: c.blockId, t: normText(c.text) }));
    const blocks = new Set(w.removeBlocks ?? []);
    return (f) => {
      if (f.blockId && blocks.has(f.blockId)) return true;
      const t = normText(f.text);
      return t !== '' && cut.some((c) => c.blockId === f.blockId && c.t.includes(t));
    };
  }

  setOwnerWriter(w: CleanupWriter): void {
    this.ownerWriter = w;
  }

  setOwnerEditor(e: CleanupEditor): void {
    this.ownerEditor = e;
  }

  private patterns(): Omit<DetectOptions, 'excluded'> {
    return {
      ambiguous: patternListSafe(JSON.stringify(CLEANUP_AMBIGUOUS_PATTERNS))!,
      inWorld: patternListSafe(JSON.stringify(CLEANUP_IN_WORLD_CONTEXT))!,
      retained: new RegExp(CLEANUP_RETAINED_HEADING, 'iu'),
      resumes: new RegExp(CLEANUP_RESUMES_HEADING, 'iu'),
      runOn: new RegExp(CLEANUP_RETAINED_RUN_ON, 'iu'),
      headings: compilePatterns(this.d.headingPatterns()),
      phrases: compilePatterns(this.d.phrasePatterns()),
    };
  }

  /**
   * I1.4 (ADR 0103, part 10): whether a page is in-world throughout (Yue Bailu's index and the pages under it, her own
   * pages, a page titled for her, a relationship page naming her): see `pageInWorldContext`.
   */
  private pageInWorld(
    w: World,
    pageId: string,
    units: readonly TextUnit[],
    inWorld: readonly RegExp[],
  ): boolean {
    const info = w.page(pageId);
    const owner = w.ownerOf(pageId);
    const c = owner ? w.byIdentity.get(owner) : undefined;
    return pageInWorldContext(
      {
        name: info.name,
        path: info.path,
        owner: c ? { names: [c.identity.name, c.subject, ...(c.index ? [c.index.name] : [])] } : null,
        text: () => units.map((u) => u.text).join('\n'),
      },
      inWorld,
    );
  }

  private meta(projectId: string, key: string): string | null {
    const r = this.d.db
      .prepare('SELECT value FROM inconsistency_meta WHERE project_id = ? AND key = ?')
      .get(projectId, key) as { value: string } | undefined;
    return r?.value ?? null;
  }

  private setMeta(projectId: string, key: string, value: string): void {
    this.d.db
      .prepare(
        `INSERT INTO inconsistency_meta (project_id, key, value) VALUES (?, ?, ?)
         ON CONFLICT (project_id, key) DO UPDATE SET value = excluded.value`,
      )
      .run(projectId, key, value);
  }

  private rejected(projectId: string): Set<string> {
    return new Set(
      (
        this.d.db.prepare('SELECT text_hash FROM cleanup_rejections WHERE project_id = ?').all(projectId) as {
          text_hash: string;
        }[]
      ).map((r) => r.text_hash),
    );
  }

  // ============================================================================================ scan

  /**
   * The scan (see the module's note). I1.2 (ADR 0097): on the sweeps' cached world (their generation, never a build of
   * its own), as steps run sliced, a page at a time, each page holding the project's lock (a sweep call waits for one
   * page at most). A page's writes are one transaction, run whole between two steps: no turn falls inside it, and every
   * query reads its rows whole.
   */
  async scan(projectId: string): Promise<{ pages: number; findings: number }> {
    // A3: one run, so the world's stamp is quick on each page's call.
    return this.d.inconsistencies.scanRun(projectId, () => this.scanPages(projectId));
  }

  private async scanPages(projectId: string): Promise<{ pages: number; findings: number }> {
    const inc = this.d.inconsistencies;
    const slicer = new Slicer();
    const pageIds = await inc.withGeneration(projectId, (g) =>
      [...g.inScope.keys()].sort().filter((id) => inc.inCurrentCanon(g.w, id, g.inScope)),
    );
    const now = this.d.now();
    const run: CleanupScanRun = {
      projectId,
      now,
      read: pageUnits(this.d.db, 'indexed'),
      pats: this.patterns(),
      rejected: this.rejected(projectId),
      provenance: this.d.legacy?.rows(projectId, { states: ['open'], kind: 'provenance' }) ?? [],
      exclusions: this.exclusions(projectId),
      negated: this.negatedMentions(projectId),
      del: this.d.db.prepare('DELETE FROM cleanup_findings WHERE project_id = ? AND page_id = ?'),
      ins: this.d.db.prepare(
        `INSERT OR REPLACE INTO cleanup_findings (project_id, key, page_id, kind, document_id, block_id, block_ids, heading,
           section, text, phrase, words, score, text_hash, scanned_at, matched, ambiguous, item_key)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ),
      total: this.d.db.prepare(
        `INSERT INTO cleanup_pages (project_id, page_id, page_name, total, findings, sections, scanned_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (project_id, page_id) DO UPDATE SET page_name = excluded.page_name, total = excluded.total,
           findings = excluded.findings, sections = excluded.sections, scanned_at = excluded.scanned_at`,
      ),
      drop: this.d.db.prepare('DELETE FROM cleanup_pages WHERE project_id = ? AND page_id = ?'),
      known: new Set(
        (
          this.d.db.prepare('SELECT page_id FROM cleanup_pages WHERE project_id = ?').all(projectId) as {
            page_id: string;
          }[]
        ).map((r) => r.page_id),
      ),
      counts: { pages: 0, findings: 0 },
    };
    for (const pageId of pageIds)
      await inc.withGeneration(projectId, (g) => runSliced(this.pageSteps(g, pageId, run), slicer));
    // A page no longer in current canon keeps nothing.
    for (const id of run.known) {
      run.del.run(projectId, id);
      run.drop.run(projectId, id);
    }
    this.setMeta(projectId, 'cleanup_scanned_at', String(now));
    return { pages: run.counts.pages, findings: run.counts.findings };
  }

  /** One page of the scan, as steps. */
  private *pageSteps(
    g: { readonly w: World; readonly inScope: ReadonlyMap<string, unknown> },
    pageId: string,
    run: CleanupScanRun,
  ): Steps<void> {
    const { projectId, now } = run;
    // The generation may have moved since the page list was made: the page is checked again (and kept, if it went).
    if (!this.d.inconsistencies.inCurrentCanon(g.w, pageId, g.inScope)) return;
    const units = run.read(projectId, pageId);
    yield;
    const ex = run.exclusions.filter((x) => x.pageId === null || x.pageId === pageId);
    const phrases = new Set(ex.map((x) => x.phrase));
    const hashes = new Set(ex.flatMap((x) => (x.textHash ? [x.textHash] : [])));
    const pageInWorld = this.pageInWorld(g.w, pageId, units, run.pats.inWorld ?? []);
    const found: CleanupFinding[] = detectPage(pageId, units, {
      ...run.pats,
      pageInWorld,
      excluded: (m) => phrases.has(m),
    }).filter((f) => !run.rejected.has(f.textHash) && !hashes.has(f.textHash));
    yield;
    // C1.1 (ADR 0099, part 4): a negated retired mention is a finding too (what Remove would take out), the same item.
    for (const n of run.negated.filter((x) => x.pageId === pageId)) {
      const { start, end } = negatedClauseSpan(n.sentence, n.term);
      const text = n.sentence.slice(start, end).trim();
      const whole = start === 0 && end === n.sentence.length;
      if (text === '' || hashes.has(normHash(text)) || run.rejected.has(normHash(text))) continue;
      const words = wordsOf(text);
      found.push({
        key: `cf${sha1([pageId, 'negated', n.itemKey].join('\u0001')).slice(0, 16)}`,
        kind: whole ? 'sentence' : 'clause',
        documentId: n.documentId,
        blockId: n.blockId,
        blockIds: [n.blockId],
        heading: null,
        section: n.section,
        text: whole ? n.sentence : n.sentence.slice(start, end),
        phrase: `negated retired description “${n.term}”`,
        matched: n.term,
        itemKey: n.itemKey,
        words,
        score: words,
        textHash: normHash(text),
      });
    }
    for (const r of run.provenance.filter((x) => x.pageId === pageId)) {
      const words = wordsOf(r.text);
      found.push({
        key: `cf${sha1([pageId, 'legacy_date', r.key].join('\u0001')).slice(0, 16)}`,
        kind: 'legacy_date',
        documentId: r.documentId,
        blockId: r.blockId,
        blockIds: r.blockId ? [r.blockId] : [],
        heading: null,
        section: r.section,
        text: r.text,
        phrase: `legacy date ${r.expression}`,
        words,
        score: words,
        textHash: normHash(r.text),
      });
    }
    this.d.db.transaction(() => {
      run.del.run(projectId, pageId);
      if (found.length === 0) {
        if (run.known.has(pageId)) run.drop.run(projectId, pageId);
        return;
      }
      for (const f of found)
        run.ins.run(
          projectId,
          f.key,
          pageId,
          f.kind,
          f.documentId,
          f.blockId,
          JSON.stringify(f.blockIds),
          f.heading,
          f.section,
          f.text,
          f.phrase,
          f.words,
          f.score,
          f.textHash,
          now,
          f.matched ?? null,
          f.ambiguous ? 1 : 0,
          f.itemKey ?? null,
        );
      run.total.run(
        projectId,
        pageId,
        g.w.page(pageId).name,
        found.reduce((n, f) => n + f.score, 0),
        found.length,
        found.filter((f) => f.kind === 'section').length,
        now,
      );
    })();
    run.known.delete(pageId);
    if (found.length > 0) {
      run.counts.pages++;
      run.counts.findings += found.length;
    }
  }

  private async ensureScanned(projectId: string): Promise<void> {
    if (this.meta(projectId, 'cleanup_scanned_at') === null) {
      if (this.d.legacy && this.d.legacy.scannedAt(projectId) === null) await this.d.legacy.scan(projectId);
      await this.scan(projectId);
    }
  }

  /** The sweeps' cached world (their generation), read under the project's lock. */
  private world(projectId: string): Promise<World> {
    return this.d.inconsistencies.withGeneration(projectId, (g) => g.w);
  }

  findings(projectId: string, pageId?: string): StoredFinding[] {
    return (
      this.d.db
        .prepare(
          `SELECT * FROM cleanup_findings WHERE project_id = ? ${pageId ? 'AND page_id = ?' : ''} ORDER BY page_id, rowid`,
        )
        .all(...(pageId ? [projectId, pageId] : [projectId])) as Obj[]
    ).map(findingOf);
  }

  // ============================================================================================ agents: read

  /** The pages with the most design history first (offset paging). */
  async queue(projectId: string, o: { readonly limit: number; readonly offset: number }): Promise<Obj> {
    await this.ensureScanned(projectId);
    const rows = this.d.db
      .prepare(
        `SELECT * FROM cleanup_pages WHERE project_id = ? ORDER BY total DESC, page_name LIMIT ? OFFSET ?`,
      )
      .all(projectId, o.limit, o.offset) as Obj[];
    const all = (
      this.d.db.prepare('SELECT COUNT(*) AS n FROM cleanup_pages WHERE project_id = ?').get(projectId) as {
        n: number;
      }
    ).n;
    const openProposals = new Map(
      (
        this.d.db
          .prepare(
            `SELECT page_id, COUNT(*) AS n FROM cleanup_proposals WHERE project_id = ? AND state = 'open' GROUP BY page_id`,
          )
          .all(projectId) as { page_id: string; n: number }[]
      ).map((r) => [r.page_id, r.n]),
    );
    return {
      pages: rows.map((r) => ({
        page: { id: r.page_id, name: r.page_name },
        score: r.total,
        findings: r.findings,
        sections: r.sections,
        ...(openProposals.get(String(r.page_id))
          ? { openProposals: openProposals.get(String(r.page_id)) }
          : {}),
      })),
      total: all,
      nextOffset: o.offset + rows.length < all ? o.offset + rows.length : null,
      scannedAt: new Date(Number(this.meta(projectId, 'cleanup_scanned_at') ?? 0)).toISOString(),
      note: 'Read a page with cleanup_context; trim sentences and clauses with cleanup_apply, propose anything larger with cleanup_propose.',
    };
  }

  /** Whether the Legacy Canon Archive holds a copy of a text (a distinctive run of its words, through the index). */
  archiveCopy(w: World, text: string): { pageId: string; name: string } | null {
    const words = normText(text).split(' ');
    const phrases: string[] = [];
    // The longest run of words worth looking for: up to three windows of eight words.
    for (let i = 0; i < words.length && phrases.length < 3; i += 8) {
      const p = words.slice(i, i + 8);
      if (p.length >= 4) phrases.push(p.join(' '));
    }
    if (phrases.length === 0 && words.length > 0) phrases.push(words.join(' '));
    for (const ph of phrases)
      for (const id of drain(this.d.inconsistencies.pagesHolding(w.projectId, [ph]))) {
        const p = w.page(id);
        if (p.area === 'legacy') return { pageId: id, name: p.name };
      }
    return null;
  }

  /** A page's findings: each with its words, the items it would lose, the archive check and whether it is a small edit. */
  async context(projectId: string, pageId: string): Promise<Obj> {
    await this.ensureScanned(projectId);
    const w = await this.world(projectId);
    const max = this.d.smallEditMaxWords();
    const list = this.findings(projectId, pageId);
    const proposals = this.proposals(projectId, { pageId, states: ['open', 'applying'] });
    return {
      page: { id: pageId, name: w.page(pageId).name, lifecycle: w.page(pageId).lifecycle },
      currentCanon: this.d.inconsistencies.inCurrentCanon(w, pageId),
      findings: list.map((f) => {
        const archive = this.archiveCopy(w, f.text);
        return {
          key: f.key,
          kind: f.kind,
          ...(f.heading ? { heading: f.heading } : {}),
          ...(f.section ? { section: f.section } : {}),
          documentId: f.documentId,
          blockId: f.blockId,
          ...(f.kind === 'section' ? { blockIds: f.blockIds } : {}),
          text: clip(f.text, 4000),
          words: f.words,
          ...(f.phrase ? { matched: f.phrase } : {}),
          ...(f.ambiguous
            ? {
                ambiguous:
                  'design history only outside an in-world context (the Spark’s rewriting of history is in-world): propose it for the owner',
              }
            : {}),
          ...(f.itemKey ? { inconsistency: f.itemKey } : {}),
          items: uniqueItems(f.text, { headings: f.heading ? [f.heading] : [] }),
          archiveCopy: archive,
          smallEdit:
            !f.ambiguous &&
            (f.kind === 'sentence' || f.kind === 'clause' || f.kind === 'legacy_date') &&
            f.words <= max,
        };
      }),
      openProposals: proposals.map((p) => ({ id: p.id, flags: p.flags, state: p.state })),
      rules: `A small edit (cleanup_apply) trims sentences or clauses only, removes no heading, at most ${max} words, every name, date, figure and quoted term accounted for (superseded, present) and nothing moved. Anything else: cleanup_propose.`,
    };
  }

  // ============================================================================================ agents: write

  /** The cuts and sections a removal names, checked against the page's findings and its text. */
  private resolve(
    units: readonly TextUnit[],
    found: readonly StoredFinding[],
    i: RemovalInput,
  ): { cuts: CleanupCut[]; removeBlocks: string[]; headings: string[]; documentId: string; text: string } {
    const cuts: CleanupCut[] = [];
    const removeBlocks: string[] = [];
    const headings: string[] = [];
    const docs = new Set<string>();
    const texts: string[] = [];
    for (const k of i.findings ?? []) {
      const f = found.find((x) => x.key === k);
      if (!f)
        throw new InconsistencyError(
          409,
          'FINDING_NOT_FOUND',
          `${k}: not a current finding of this page (read cleanup_context again).`,
        );
      if (f.documentId) docs.add(f.documentId);
      texts.push(f.text);
      if (f.kind === 'section') {
        removeBlocks.push(...f.blockIds);
        if (f.heading) headings.push(f.heading);
      } else if (f.blockId) cuts.push({ blockId: f.blockId, text: f.text });
    }
    for (const c of i.cuts ?? []) {
      const u = units.find((x) => x.blockId === c.blockId && (x.unit === 'text' || x.unit === 'heading'));
      if (!u)
        throw new InconsistencyError(
          409,
          'PASSAGE_NOT_FOUND',
          `Block ${c.blockId} is not a paragraph of this page.`,
        );
      if (u.unit === 'heading')
        throw new InconsistencyError(
          400,
          'REMOVES_HEADING',
          'A cut never removes a heading (propose the section).',
        );
      const t = c.text.replace(/\s+/g, ' ').trim();
      const ok = passageSentences(u.text).some((s) => {
        if (s === t) return true;
        const at = s.indexOf(t);
        return at >= 0 && clauseOf(s, at, t.length) === t;
      });
      if (!ok)
        throw new InconsistencyError(
          400,
          'NOT_A_SENTENCE',
          `“${clip(t, 120)}” is not a whole sentence or clause of block ${c.blockId}.`,
        );
      if (u.documentId) docs.add(u.documentId);
      cuts.push({ blockId: c.blockId, text: t });
      texts.push(t);
    }
    if (cuts.length === 0 && removeBlocks.length === 0)
      throw new InconsistencyError(400, 'NOTHING_TO_REMOVE', 'Name the findings (or cuts) to remove.');
    if (docs.size !== 1)
      throw new InconsistencyError(
        400,
        'ONE_DOCUMENT',
        'One call removes text from one document of one page.',
      );
    return { cuts, removeBlocks, headings, documentId: [...docs][0]!, text: texts.join('\n') };
  }

  /** `present` verified: on this page once the text is gone, or on the current-canon page named. */
  private stands(w: World, units: readonly TextUnit[], removed: string, pageId: string) {
    const left = normText(units.map((u) => u.text).join('\n')).replace(normText(removed), ' ');
    const read = pageUnits(this.d.db, 'indexed');
    return (item: string, where: string | undefined): boolean => {
      const k = normText(item);
      if (k === '') return true;
      if (!where || where === pageId) return ` ${left} `.includes(` ${k} `);
      if (!this.d.inconsistencies.inCurrentCanon(w, where)) return false;
      return ` ${normText(
        read(w.projectId, where)
          .map((u) => u.text)
          .join('\n'),
      )} `.includes(` ${k} `);
    };
  }

  private count(
    table: 'cleanup_edits' | 'cleanup_proposals',
    projectId: string,
    who: Reporter,
    run: string,
  ): number {
    return (
      this.d.db
        .prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE project_id = ? AND principal_id = ? AND run = ?`)
        .get(projectId, who.principalId, run) as { n: number }
    ).n;
  }

  /**
   * A small edit, made directly by the agent's own write (see the module's note). `write` runs it through the agent's
   * connection; its outcome is recorded (the job settles to done or failed).
   */
  async apply(
    projectId: string,
    who: Reporter,
    i: RemovalInput,
    write: (w: CleanupWrite) => Promise<{ jobId?: string; proposalId?: string; body: Obj }>,
  ): Promise<Obj> {
    const run = runOf(who, i.run, this.d.now());
    const cap = this.d.editsPerRunMax();
    const used = this.count('cleanup_edits', projectId, who, run);
    if (used >= cap && !i.dryRun)
      throw new InconsistencyError(
        429,
        'EDIT_CAP_REACHED',
        `This run (${run}) has made ${used} clean-up edits, the most one run may make (CLEANUP_EDITS_PER_RUN_MAX, ${cap}). Nothing was written.`,
      );
    const w = await this.world(projectId);
    if (!this.d.inconsistencies.inCurrentCanon(w, i.pageId))
      throw new InconsistencyError(
        400,
        'NOT_CURRENT_CANON',
        'Only an Authoritative page of current canon is cleaned up (never the Legacy Canon Archive, the Design References or the governance pages).',
      );
    const units = pageUnits(this.d.db, 'indexed')(projectId, i.pageId);
    const pageFindings = this.findings(projectId, i.pageId);
    const r = this.resolve(units, pageFindings, i);
    const ambiguous = pageFindings.filter((f) => f.ambiguous && (i.findings ?? []).includes(f.key));
    if (ambiguous.length > 0)
      throw new InconsistencyError(
        400,
        'AMBIGUOUS_NEEDS_PROPOSAL',
        `${ambiguous.map((f) => `“${clip(f.matched ?? f.text, 60)}”`).join(', ')} is design history only outside an in-world context (the Spark’s rewriting of history is in-world): propose it (cleanup_propose) for the owner to decide. Nothing was written.`,
      );
    if (r.removeBlocks.length > 0)
      throw new InconsistencyError(
        400,
        'NOT_A_SMALL_EDIT',
        'A section is never removed directly: propose it (cleanup_propose).',
      );
    const max = this.d.smallEditMaxWords();
    const words = wordsOf(r.text);
    if (words > max)
      throw new InconsistencyError(
        400,
        'NOT_A_SMALL_EDIT',
        `${words} words, more than a small edit removes (CLEANUP_SMALL_EDIT_MAX_WORDS, ${max}): propose it (cleanup_propose).`,
        { words, max },
      );
    const acc = checkAccounting(r.text, i.accounting, this.stands(w, units, r.text, i.pageId), {
      headings: r.headings,
    });
    if (acc.moved.length > 0)
      throw new InconsistencyError(
        400,
        'MOVED_NEEDS_PROPOSAL',
        `${acc.moved.join(', ')}: moved elsewhere, so this is a proposal (cleanup_propose), not a small edit.`,
      );
    if (!acc.ok)
      throw new InconsistencyError(
        400,
        'UNACCOUNTED',
        `Nothing was written: ${[
          ...acc.unaccounted.map((x) => `${x.kind} “${x.text}” is not accounted for`),
          ...acc.unverified.map((x) => x.why),
        ].join(
          '; ',
        )}. Account for each item as superseded (with a note), present (where it still stands) or moved.`,
        { unaccounted: acc.unaccounted, unverified: acc.unverified },
      );
    const name = w.page(i.pageId).name;
    const id = `ce_${randomBytes(8).toString('hex')}`;
    const res = await write({
      pageId: i.pageId,
      pageName: name,
      documentId: r.documentId,
      cuts: r.cuts,
      title: `Current-canon clean-up: ${name}: ${r.cuts.length} passage${r.cuts.length === 1 ? '' : 's'} trimmed`,
      tool: 'cleanup_apply',
    });
    if (i.dryRun) return { ...res.body, accounting: acc.items, words, run };
    this.resolveLinked(
      projectId,
      i.pageId,
      Cleanup.removedBy({ ...r, pageId: i.pageId, pageName: name, title: '', tool: 'cleanup_apply' }),
      res,
      who.principalId,
    );
    this.d.db
      .prepare(
        `INSERT INTO cleanup_edits (id, project_id, page_id, page_name, removed_text, words, job_id, state, principal_id,
           principal_label, run, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'running', ?, ?, ?, ?)`,
      )
      .run(
        id,
        projectId,
        i.pageId,
        name,
        r.text,
        words,
        res.jobId ?? null,
        who.principalId,
        who.label,
        run,
        this.d.now(),
      );
    this.d.audit?.(
      who.principalId,
      'cleanup.apply',
      id,
      { text: r.text },
      {
        projectId,
        pageId: i.pageId,
        jobId: res.jobId ?? null,
        proposalId: res.proposalId ?? null,
        accounting: acc.items,
        run,
      },
    );
    this.settle(projectId);
    return { edit: id, ...res.body, accounting: acc.items, words, run };
  }

  /** A proposal for the owner (see the module's note): checked, flagged, recorded; nothing is written. */
  async propose(projectId: string, who: Reporter, i: RemovalInput): Promise<CleanupProposal> {
    const run = runOf(who, i.run, this.d.now());
    const cap = this.d.proposalsPerRunMax();
    const used = this.count('cleanup_proposals', projectId, who, run);
    if (used >= cap)
      throw new InconsistencyError(
        429,
        'PROPOSAL_CAP_REACHED',
        `This run (${run}) has made ${used} clean-up proposals, the most one run may make (CLEANUP_PROPOSALS_PER_RUN_MAX, ${cap}).`,
      );
    const told = proposalText(i);
    const w = await this.world(projectId);
    if (!this.d.inconsistencies.inCurrentCanon(w, i.pageId))
      throw new InconsistencyError(
        400,
        'NOT_CURRENT_CANON',
        'Only an Authoritative page of current canon is cleaned up.',
      );
    const units = pageUnits(this.d.db, 'indexed')(projectId, i.pageId);
    const r = this.resolve(units, this.findings(projectId, i.pageId), i);
    const hash = normHash(r.text);
    // I1.4 (ADR 0103, part 10): on a page in the in-world context (Yue Bailu's), "rewrite" and "pre-rewrite" are the
    // Spark's rewriting of history: a removal whose only sign of design history is one of those words is refused.
    const pats = this.patterns();
    if (this.pageInWorld(w, i.pageId, units, pats.inWorld ?? [])) {
      const test = (res: readonly RegExp[]) =>
        res.some((re) => new RegExp(re.source, re.flags.replace('g', '')).test(r.text));
      if (test(pats.ambiguous ?? []) && !test(pats.headings) && !test(pats.phrases))
        throw new InconsistencyError(
          409,
          'IN_WORLD_CONTEXT',
          `${w.page(i.pageId).name} is in Yue Bailu’s set: “rewrite” and “pre-rewrite” there are the Spark’s in-world rewriting of history, not design history. Nothing was proposed.`,
        );
    }
    const rej = this.d.db
      .prepare('SELECT proposal_id, note FROM cleanup_rejections WHERE project_id = ? AND text_hash = ?')
      .get(projectId, hash) as { proposal_id: string; note: string } | undefined;
    if (rej)
      throw new InconsistencyError(
        409,
        'REJECTED_BY_OWNER',
        `The owner rejected removing this text (proposal ${rej.proposal_id}${rej.note ? `: ${rej.note}` : ''}): never propose it again.`,
      );
    const standing = this.proposals(projectId, { pageId: i.pageId, states: ['open', 'applying'] }).find(
      (p) => p.textHash === hash,
    );
    if (standing)
      throw new InconsistencyError(
        409,
        'DUPLICATE_PROPOSAL',
        `Proposal ${standing.id} already removes this text.`,
      );
    const acc = checkAccounting(r.text, i.accounting, this.stands(w, units, r.text, i.pageId), {
      headings: r.headings,
    });
    if (!acc.ok)
      throw new InconsistencyError(
        400,
        'UNACCOUNTED',
        `Nothing was recorded: ${[
          ...acc.unaccounted.map((x) => `${x.kind} “${x.text}” is not accounted for`),
          ...acc.unverified.map((x) => x.why),
        ].join('; ')}.`,
        { unaccounted: acc.unaccounted, unverified: acc.unverified },
      );
    const words = wordsOf(r.text);
    const archive = this.archiveCopy(w, r.text);
    const flags = [
      ...(r.removeBlocks.length > 0 ? ['section'] : []),
      ...(acc.moved.length > 0 ? ['moved'] : []),
      ...(archive ? [] : ['no archive copy']),
      ...(words > this.d.smallEditMaxWords() ? ['over the small-edit limit'] : []),
    ];
    const id = `cp_${randomBytes(8).toString('hex')}`;
    const name = w.page(i.pageId).name;
    const removedBlocks = await this.removedBlocks(w, i.pageId, r);
    this.d.db
      .prepare(
        `INSERT INTO cleanup_proposals (id, project_id, page_id, page_name, document_id, edits, accounting, flags, headings,
           removed_text, text_hash, reason, summary, question, context, removed_blocks, state, principal_id,
           principal_label, run, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, ?, ?)`,
      )
      .run(
        id,
        projectId,
        i.pageId,
        name,
        r.documentId,
        JSON.stringify({ cuts: r.cuts, removeBlocks: r.removeBlocks }),
        JSON.stringify({ items: acc.items, archiveCopy: archive, words }),
        JSON.stringify(flags),
        JSON.stringify(r.headings),
        r.text,
        hash,
        told.context,
        told.summary,
        told.question,
        told.context,
        removedBlocks ? JSON.stringify(removedBlocks) : null,
        who.principalId,
        who.label,
        run,
        this.d.now(),
      );
    this.d.audit?.(who.principalId, 'cleanup.propose', id, undefined, {
      projectId,
      pageId: i.pageId,
      flags,
      run,
    });
    return this.proposal(projectId, id);
  }

  /**
   * I1.4 (ADR 0103, part 11): what a proposal takes out, as the owner reads it: each removed block whole (a heading as a
   * heading, a list with its items) and each cut as a diff of its block. Null when the page cannot be read now.
   */
  private async removedBlocks(
    w: World,
    pageId: string,
    r: {
      readonly documentId: string;
      readonly cuts: readonly CleanupCut[];
      readonly removeBlocks: readonly string[];
    },
  ): Promise<BlockView[] | null> {
    let body;
    try {
      body = (await w.reader.load(pageId))?.body;
    } catch {
      return null;
    }
    if (!body || body.documentId !== r.documentId) return null;
    const out = viewBlocks(body.blocks, new Set(r.removeBlocks));
    for (const c of r.cuts) {
      const b = findBlock(body.blocks, c.blockId);
      out.push(viewCut(c.blockId, b ? runsText(b.content) : c.text, c.text));
    }
    return out;
  }

  // ============================================================================================ the owner

  proposals(
    projectId: string,
    o: { readonly pageId?: string; readonly states?: readonly ProposalState[] } = {},
  ): CleanupProposal[] {
    const where = ['project_id = ?'];
    const args: unknown[] = [projectId];
    if (o.pageId) {
      where.push('page_id = ?');
      args.push(o.pageId);
    }
    if (o.states && o.states.length > 0) {
      where.push(`state IN (${o.states.map(() => '?').join(', ')})`);
      args.push(...o.states);
    }
    return (
      this.d.db
        .prepare(`SELECT * FROM cleanup_proposals WHERE ${where.join(' AND ')} ORDER BY created_at DESC`)
        .all(...args) as Obj[]
    ).map(proposalOf);
  }

  proposal(projectId: string, id: string): CleanupProposal {
    const r = this.d.db
      .prepare('SELECT * FROM cleanup_proposals WHERE project_id = ? AND id = ?')
      .get(projectId, id) as Obj | undefined;
    if (!r) throw new InconsistencyError(404, 'PROPOSAL_NOT_FOUND', `No clean-up proposal ${id}.`);
    return proposalOf(r);
  }

  edits(projectId: string, limit = 200): Obj[] {
    this.settle(projectId);
    return (
      this.d.db
        .prepare('SELECT * FROM cleanup_edits WHERE project_id = ? ORDER BY created_at DESC LIMIT ?')
        .all(projectId, limit) as Obj[]
    ).map((r) => ({
      id: r.id,
      page: { id: r.page_id, name: r.page_name },
      removed: r.removed_text,
      words: r.words,
      jobId: r.job_id,
      state: r.state,
      ...(r.error ? { error: r.error } : {}),
      agent: r.principal_label,
      run: r.run,
      createdAt: new Date(Number(r.created_at)).toISOString(),
    }));
  }

  /** The accepts and direct edits still running, settled from their jobs. */
  settle(projectId: string): void {
    const outcome = (jobId: string | null) =>
      this.d.fixOutcome
        ? this.d.fixOutcome(projectId, { jobId, proposalId: null })
        : { state: 'succeeded' as const };
    for (const p of this.proposals(projectId, { states: ['applying'] })) {
      const o: FixOutcome = outcome(p.jobId);
      if (o.state === 'running') continue;
      const ok = o.state === 'succeeded';
      if (!ok && contentRefusal(o)) {
        // I1.3 (ADR 0102, part 5): never a dead end: open again, with the block refused and why.
        this.refuse(projectId, p.id, {
          blockId: o.blockId ?? null,
          why: o.error ?? 'LegendKeeper refused it.',
        });
        continue;
      }
      this.d.db
        .prepare(
          `UPDATE cleanup_proposals SET state = ?, error = ?, refused = '[]' WHERE project_id = ? AND id = ? AND state = 'applying'`,
        )
        .run(ok ? 'applied' : 'failed', ok ? null : (o.error ?? 'The job did not finish.'), projectId, p.id);
    }
    for (const r of this.d.db
      .prepare(`SELECT id, job_id FROM cleanup_edits WHERE project_id = ? AND state = 'running'`)
      .all(projectId) as { id: string; job_id: string | null }[]) {
      if (!r.job_id) continue; // a proposal the gate made of it: the Review page decides
      const o = outcome(r.job_id);
      if (o.state === 'running') continue;
      const ok = o.state === 'succeeded';
      this.d.db
        .prepare(`UPDATE cleanup_edits SET state = ?, error = ? WHERE project_id = ? AND id = ?`)
        .run(ok ? 'done' : 'failed', ok ? null : (o.error ?? 'The job did not finish.'), projectId, r.id);
    }
  }

  /**
   * I1.3 (ADR 0102, part 5): a write refused for its content (by LegendKeeper, or by the bridge's check of the editor's
   * rules before sending): the proposal is open again with the block and why, and Edit and apply offers that block.
   * Audited.
   */
  private refuse(projectId: string, id: string, r: RefusedBlock): void {
    const why = r.why.replace(/^Not written:\s*/u, '').replace(/\.?\s*Use Edit and apply.*$/u, '');
    const error = `LegendKeeper refused ${r.blockId ? `block ${r.blockId}` : 'the write'}: ${why}. Edit and apply it (the block is in the draft), or Accept again.`;
    this.d.db
      .prepare(
        `UPDATE cleanup_proposals SET state = 'open', job_id = NULL, error = ?, refused = ? WHERE project_id = ? AND id = ?`,
      )
      .run(error, JSON.stringify([{ blockId: r.blockId, why }]), projectId, id);
    this.d.audit?.('system', 'cleanup.refused', id, undefined, { projectId, blockId: r.blockId, why });
  }

  /** Runs an owner's write of a proposal; a content refusal before any job is recorded on the proposal and rethrown. */
  private async refusing<T>(projectId: string, id: string, f: () => Promise<T>): Promise<T> {
    try {
      return await f();
    } catch (e) {
      if (e instanceof InconsistencyError && contentRefusal({ code: e.code, error: e.message })) {
        const draft = e.details.draft as { blocks?: { blockId?: string }[] } | undefined;
        const blockId =
          (typeof e.details.blockId === 'string' ? e.details.blockId : null) ??
          draft?.blocks?.[0]?.blockId ??
          null;
        if (e.code !== 'NEEDS_EDIT' || /LegendKeeper would refuse/u.test(e.message))
          this.refuse(projectId, id, { blockId, why: e.message });
      }
      throw e;
    }
  }

  /**
   * Accept (as proposed), or edit-and-accept: `keep` names cuts (by their text) or blocks the owner keeps on the page.
   * One job with the owner's confirmation. Audited.
   */
  async accept(projectId: string, id: string, actor: string, keep: readonly string[] = []): Promise<Obj> {
    if (!this.ownerWriter)
      throw new InconsistencyError(
        503,
        'WRITE_UNAVAILABLE',
        'The clean-up write is not available in this bridge build.',
      );
    const p = this.proposal(projectId, id);
    if (p.state !== 'open' && p.state !== 'failed')
      throw new InconsistencyError(409, 'NOT_OPEN', `This proposal is ${p.state}.`);
    const kept = new Set(keep.map((k) => k.trim()));
    const w = this.writeOf(p, keep, 'cleanup_accept');
    if (w.cuts.length === 0 && (w.removeBlocks ?? []).length === 0)
      throw new InconsistencyError(400, 'NOTHING_TO_REMOVE', 'Everything is kept: reject it instead.');
    const writer = this.ownerWriter;
    const res = await this.refusing(projectId, id, () => writer(projectId, w));
    this.d.db
      .prepare(
        `UPDATE cleanup_proposals SET state = 'applying', job_id = ?, error = NULL, refused = '[]', decided_at = ?,
           decided_by = ? WHERE project_id = ? AND id = ?`,
      )
      .run(res.jobId ?? null, this.d.now(), actor, projectId, id);
    this.d.audit?.(
      actor,
      'cleanup.accept',
      id,
      { state: p.state },
      {
        projectId,
        jobId: res.jobId ?? null,
        ...(kept.size > 0 ? { kept: [...kept] } : {}),
      },
    );
    this.resolveLinked(projectId, p.pageId, Cleanup.removedBy(w), res, actor);
    this.settle(projectId);
    return { ...res, proposal: id, state: this.proposal(projectId, id).state };
  }

  /** The write a proposal stands for (its cuts, less those the owner keeps). */
  private writeOf(p: CleanupProposal, keep: readonly string[], tool: string): CleanupWrite {
    const kept = new Set(keep.map((k) => k.trim()));
    return {
      pageId: p.pageId,
      pageName: p.pageName,
      documentId: p.documentId,
      cuts: p.cuts.filter((c) => !kept.has(c.text) && !kept.has(c.blockId)),
      removeBlocks: p.removeBlocks.filter((b) => !kept.has(b)),
      title: `Current-canon clean-up: ${p.pageName}${p.headings.length ? `: ${p.headings.join(', ')}` : ''}`,
      tool,
      ...(p.refused.length > 0 ? { refused: p.refused } : {}),
    };
  }

  /**
   * C1.1 (ADR 0099): the Edit and apply draft of a proposal: the blocks its cuts touch as Markdown, the cuts applied as
   * far as they can be, and why the automatic plan stops (empty when it does not).
   */
  async draft(projectId: string, id: string): Promise<EditDraft> {
    if (!this.ownerEditor)
      throw new InconsistencyError(
        503,
        'WRITE_UNAVAILABLE',
        'The clean-up write is not available in this bridge build.',
      );
    const p = this.proposal(projectId, id);
    if (p.cuts.length === 0 && p.refused.every((r) => !r.blockId))
      throw new InconsistencyError(
        400,
        'SECTIONS_ONLY',
        'This proposal removes whole sections only: Accept or Reject it (keep any block you want to stay).',
      );
    return this.ownerEditor.draft(projectId, this.writeOf(p, [], 'cleanup_accept'));
  }

  /**
   * C1.1 (ADR 0099): Edit and apply: the owner's own text for the proposal's blocks, one job with the owner's
   * confirmation (If-Match, journalled, Revert on the Review page). The proposal is applied by it. Audited.
   */
  async editApply(
    projectId: string,
    id: string,
    e: { readonly documentId?: string; readonly blocks: readonly OwnerBlockEdit[] },
    actor: string,
  ): Promise<Obj> {
    if (!this.ownerEditor)
      throw new InconsistencyError(
        503,
        'WRITE_UNAVAILABLE',
        'The clean-up write is not available in this bridge build.',
      );
    const p = this.proposal(projectId, id);
    if (p.state !== 'open' && p.state !== 'failed')
      throw new InconsistencyError(409, 'NOT_OPEN', `This proposal is ${p.state}.`);
    const editor = this.ownerEditor;
    const res = await this.refusing(projectId, id, () =>
      editor.edit(projectId, {
        pageId: p.pageId,
        pageName: p.pageName,
        documentId: e.documentId ?? p.documentId,
        blocks: e.blocks,
        title: `Current-canon clean-up (edited): ${p.pageName}`,
        tool: 'cleanup_accept',
      }),
    );
    this.d.db
      .prepare(
        `UPDATE cleanup_proposals SET state = 'applying', job_id = ?, error = NULL, refused = '[]', decided_at = ?,
           decided_by = ? WHERE project_id = ? AND id = ?`,
      )
      .run(res.jobId ?? null, this.d.now(), actor, projectId, id);
    this.d.audit?.(
      actor,
      'cleanup.edit_apply',
      id,
      { state: p.state },
      { projectId, jobId: res.jobId ?? null },
    );
    // The owner's text no longer holding a negated mention's words resolves its Inconsistencies item too.
    const written = new Map(e.blocks.map((b) => [b.blockId, normText(b.markdown)]));
    this.resolveLinked(
      projectId,
      p.pageId,
      (f) =>
        f.blockId !== null && written.has(f.blockId) && !written.get(f.blockId)!.includes(normText(f.text)),
      res,
      actor,
    );
    this.settle(projectId);
    return { ...res, proposal: id, state: this.proposal(projectId, id).state };
  }

  /** Reject: remembered by the removed text's hash, never proposed again. Audited. */
  reject(projectId: string, id: string, note: string, actor: string): CleanupProposal {
    const p = this.proposal(projectId, id);
    if (p.state !== 'open' && p.state !== 'failed')
      throw new InconsistencyError(409, 'NOT_OPEN', `This proposal is ${p.state}.`);
    this.d.db.transaction(() => {
      this.d.db
        .prepare(
          `UPDATE cleanup_proposals SET state = 'rejected', decided_at = ?, decided_by = ? WHERE project_id = ? AND id = ?`,
        )
        .run(this.d.now(), actor, projectId, id);
      this.d.db
        .prepare(
          `INSERT OR REPLACE INTO cleanup_rejections (project_id, text_hash, proposal_id, note, rejected_at) VALUES (?, ?, ?, ?, ?)`,
        )
        .run(projectId, p.textHash, id, note.trim(), this.d.now());
    })();
    this.d.audit?.(actor, 'cleanup.reject', id, { state: p.state }, { projectId, note: note.trim() });
    return this.proposal(projectId, id);
  }

  /** Accepts every open proposal whose headings match a pattern (at most 50). */
  async bulkAccept(projectId: string, pattern: string, actor: string): Promise<Obj> {
    let re: RegExp;
    try {
      re = new RegExp(pattern, 'iu');
    } catch {
      throw new InconsistencyError(
        400,
        'INVALID_PATTERN',
        'The heading pattern is not a valid regular expression.',
      );
    }
    const hits = this.proposals(projectId, { states: ['open'] }).filter((p) =>
      p.headings.some((h) => re.test(h)),
    );
    if (hits.length > 50)
      throw new InconsistencyError(
        400,
        'TOO_MANY',
        `${hits.length} proposals match: narrow it (at most 50).`,
      );
    const accepted: Obj[] = [];
    const refused: Obj[] = [];
    for (const p of hits) {
      try {
        accepted.push(await this.accept(projectId, p.id, actor));
      } catch (e) {
        refused.push({ proposal: p.id, error: e instanceof Error ? e.message : String(e) });
      }
    }
    this.d.audit?.(actor, 'cleanup.bulk_accept', null, undefined, {
      projectId,
      pattern,
      count: accepted.length,
    });
    return { accepted, refused };
  }
}

/**
 * I1.3 (ADR 0102, part 6): a proposal's accounting as the pane shows it: only the items its removed text holds, read a
 * block at a time and never from a removed heading (a proposal stored before I1.3 may list junk such as "Original
 * Ak-Orda The", made across a heading and the sentence after it: it is not shown).
 */
function accountingView(p: CleanupProposal): Obj {
  const items = p.accounting.items;
  if (!Array.isArray(items)) return p.accounting;
  const real = new Set(
    uniqueItems(p.removedText, { headings: p.headings }).map((x) => `${x.kind}:${normText(x.text)}`),
  );
  return {
    ...p.accounting,
    items: (items as { kind?: unknown; text?: unknown }[]).filter(
      (x) => typeof x.text === 'string' && real.has(`${String(x.kind)}:${normText(x.text)}`),
    ),
  };
}

/**
 * I1.4 (ADR 0103, part 11): the proposal's own account, checked: a summary and a question of one sentence each and at
 * most 200 characters, a context of at most 300. A legacy `reason` stands as the context when it fits. A refusal says
 * how to shorten the text; nothing is recorded.
 */
export function proposalText(i: {
  readonly summary?: string | undefined;
  readonly question?: string | undefined;
  readonly context?: string | undefined;
  readonly reason?: string | undefined;
}): { summary: string; question: string; context: string } {
  const tidy = (s: string | undefined) => (s ?? '').replace(/\s+/gu, ' ').trim();
  const summary = tidy(i.summary);
  const question = tidy(i.question);
  const context = tidy(i.context) || tidy(i.reason);
  const sentence = (what: string, code: string, t: string, advice: string) => {
    if (t.length <= SUMMARY_MAX_CHARS && sentenceCount(t) <= 1) return;
    throw new InconsistencyError(
      400,
      code,
      `The ${what} is ${t.length > SUMMARY_MAX_CHARS ? `${t.length} characters` : `${sentenceCount(t)} sentences`}: ${advice} Nothing was proposed.`,
      { length: t.length, max: SUMMARY_MAX_CHARS },
    );
  };
  sentence(
    'summary',
    'SUMMARY_TOO_LONG',
    summary,
    `say what the removal does in one sentence of at most ${SUMMARY_MAX_CHARS} characters (“Removes the design notes on the Saray Oratrice”); what goes is shown to the owner block by block, so never quote it.`,
  );
  sentence(
    'question',
    'QUESTION_TOO_LONG',
    question,
    `ask it in one sentence of at most ${QUESTION_MAX_CHARS} characters, naming only what the owner decides; put what they need to know in context (at most ${CONTEXT_MAX_CHARS} characters).`,
  );
  if (context.length > CONTEXT_MAX_CHARS)
    throw new InconsistencyError(
      400,
      i.context ? 'CONTEXT_TOO_LONG' : 'REASON_TOO_LONG',
      `The ${i.context ? 'context' : 'reason'} is ${context.length} characters: keep it to at most ${CONTEXT_MAX_CHARS}, only what the owner needs to know to decide (what goes is shown to them block by block, so never quote it; the accounting says where each fact stands). Put a one-sentence summary in summary. Nothing was proposed.`,
      { length: context.length, max: CONTEXT_MAX_CHARS },
    );
  return { summary, question, context };
}

/** I1.4: a proposal made before readable blocks were recorded: its headings and its removed text, paragraph by paragraph. */
function legacyRemovedBlocks(p: CleanupProposal): BlockView[] {
  const heads = new Set(p.headings.map(normText));
  return p.removedText
    .split(/\n+/u)
    .map((t) => t.trim())
    .filter((t) => t !== '')
    .map((t): BlockView =>
      heads.has(normText(t)) ? { kind: 'heading', level: 2, text: t } : { kind: 'paragraph', text: t },
    );
}

/** A proposal as the pane shows it. */
export function proposalView(p: CleanupProposal): Obj {
  return {
    id: p.id,
    page: { id: p.pageId, name: p.pageName },
    flags: p.flags,
    headings: p.headings,
    cuts: p.cuts,
    removeBlocks: p.removeBlocks,
    removed: clip(p.removedText, 8000),
    accounting: accountingView(p),
    reason: p.reason,
    ...(p.summary ? { summary: p.summary } : {}),
    ...(p.question ? { question: p.question } : {}),
    ...(p.context ? { context: p.context } : {}),
    removedBlocks: p.removedBlocks ?? legacyRemovedBlocks(p),
    state: p.state,
    ...(p.error ? { error: p.error } : {}),
    ...(p.refused.length > 0 ? { refused: p.refused } : {}),
    ...(p.jobId ? { jobId: p.jobId } : {}),
    agent: p.agent,
    run: p.run,
    createdAt: p.createdAt,
    ...(p.decidedAt ? { decidedAt: p.decidedAt, decidedBy: p.decidedBy } : {}),
  };
}
