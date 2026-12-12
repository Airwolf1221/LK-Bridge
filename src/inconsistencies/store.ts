/**
 * I1 (ADR 0094): the inconsistencies' stored data (migration 5700). Synchronous, like every other store: the owner's
 * retired-description declarations, the agents' reports, the owner's decisions on every item and the sweeps' checks;
 * I1.1 (migration 5720): each subject's stored digest.
 */
import type { BlockView } from './blocks-view.js';
import { randomBytes } from 'node:crypto';
import type { Db } from '../db/open.js';

type Row = Record<string, unknown>;

export class InconsistencyError extends Error {
  override readonly name = 'InconsistencyError';
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details: Readonly<Record<string, unknown>> = {},
  ) {
    super(message);
  }
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const json = <T>(v: unknown, fallback: T): T => {
  try {
    return typeof v === 'string' ? (JSON.parse(v) as T) : fallback;
  } catch {
    return fallback;
  }
};
const iso = (t: number) => new Date(t).toISOString();

// ============================================================================================ declarations

/** I1.2 (ADR 0097, part 4): what an agent's declaration rests on: the pages, and what changed on them. */
export interface DeclarationBasis {
  readonly pages: readonly string[];
  readonly change: string;
}

export interface RetiredDeclaration {
  readonly id: string;
  readonly subject: string;
  readonly identityPageId: string | null;
  readonly authorityPageIds: readonly string[];
  readonly terms: readonly string[];
  /**
   * I1.4 (ADR 0103, part 1): a drop-in that can stand where a retired term stood ("Mehrana al-Azraq", "Qishen"): the
   * only text a Fix substitutes. Empty when nothing can stand in the term's place.
   */
  readonly replacementTerm: string;
  /** I1.4: what replaced the terms, for people and agents. Never pasted into prose. */
  readonly explanation: string;
  readonly aliases: readonly string[];
  readonly note: string;
  readonly active: boolean;
  readonly createdAt: string;
  readonly createdBy: string;
  readonly updatedAt: string;
  readonly updatedBy: string;
  /** I1.2: who declared it: the owner on the dashboard, or an agent with `inconsistency_declare_retired`. */
  readonly origin: 'owner' | 'agent';
  readonly principalId: string | null;
  readonly basis: DeclarationBasis | null;
}

export interface DeclarationInput {
  readonly subject: string;
  readonly identityPageId: string | null;
  readonly authorityPageIds: readonly string[];
  readonly terms: readonly string[];
  readonly replacementTerm?: string;
  readonly explanation?: string;
  readonly aliases?: readonly string[];
  readonly note?: string;
  readonly active?: boolean;
  readonly origin?: 'owner' | 'agent';
  readonly principalId?: string | null;
  readonly basis?: DeclarationBasis | null;
}

// ============================================================================================ reports

/** I1.3 (ADR 0102): `not_now` (closed; raised again once its passages change). `dismissed` is read as intentional. */
export type ReportState = 'open' | 'intentional' | 'dismissed' | 'not_now' | 'fixed';
/**
 * I1.2 (ADR 0097, 0a): `fixing` while the Fix's job runs, `fixed` once it finished and verified, `fix_failed` when it
 * failed (the item is open again, with the error).
 */
export type Decision =
  'intentional' | 'dismissed' | 'not_now' | 'answered' | 'fixing' | 'fixed' | 'fix_failed';
/** I1.2 (ADR 0097, part 3): what a report is. */
export const REPORT_KINDS = ['stale', 'authority_outdated', 'internal', 'unowned', 'question'] as const;
export type ReportKind = (typeof REPORT_KINDS)[number];
/** Why the decided side is right. */
export const BASES = ['newer', 'valid', 'canon_date', 'consensus', 'owner'] as const;
export type Basis = (typeof BASES)[number];

/**
 * The owner's answer to a question. I1.3 (ADR 0102): `side` (this side is right: the passages named are decided, the
 * rest lose and each needs its correction), `both` (both stand: not a conflict) or `other` (something else: the owner's
 * own words, which the sweep acts on). Answers stored before I1.3 have no kind: they are `side` answers.
 */
export interface ReportAnswer {
  readonly kind?: 'side' | 'both' | 'other';
  readonly side: readonly string[];
  readonly note: string;
  readonly by: string;
  readonly at: string;
}

/** I1.3 (ADR 0102): one losing passage of a decided item, with its own correction and its own write. */
export type CorrectionState = 'pending' | 'fixing' | 'corrected' | 'changed';
export interface StoredCorrection {
  readonly itemKey: string;
  readonly passageId: string;
  readonly pageId: string;
  readonly pageName: string;
  readonly lifecycle: string | null;
  readonly documentId: string | null;
  readonly blockId: string | null;
  readonly field: string | null;
  readonly section: string | null;
  readonly text: string;
  readonly correction: string | null;
  readonly correctionBy: string | null;
  readonly reportId: string | null;
  readonly state: CorrectionState;
  readonly jobId: string | null;
  readonly proposalId: string | null;
  readonly error: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** One passage of a report, as the agent named it and the bridge found it. */
export interface ReportPassage {
  readonly passageId: string;
  /** `authority`: the side judged correct (I1.2: also off the authority page); `stale`: the losing side; `side`: a question's. */
  readonly role: 'authority' | 'stale' | 'side';
  readonly pageId: string;
  readonly pageName: string;
  readonly lifecycle: string | null;
  readonly documentId: string | null;
  readonly blockId: string | null;
  readonly field: string | null;
  readonly section: string | null;
  readonly text: string;
  /** The stale passage rewritten (a stale passage; I1.3: a question's side, for when the owner decides against it). */
  readonly correction?: string;
  /** I1.3 (ADR 0102): the question's side it belongs to (passages with one label are one side). */
  readonly side?: string;
  /** I1.2: when its current text first appeared (the change snapshots), or null when they do not reach back. */
  readonly changedAt?: string | null;
  /** I1.4 (ADR 0103, part 11): a question's side: the passage's block as the owner reads it (heading, list…). */
  readonly blocks?: readonly BlockView[];
}

export interface StoredReport {
  readonly id: string;
  readonly subject: string;
  readonly subjectKey: string;
  readonly aspect: string;
  readonly conflict: string;
  readonly reasoning: string;
  readonly authorityPageId: string;
  readonly passages: readonly ReportPassage[];
  readonly dedupeKey: string;
  readonly state: ReportState;
  readonly principalId: string;
  readonly principalLabel: string;
  readonly run: string;
  readonly createdAt: string;
  readonly kind: ReportKind;
  readonly basis: Basis | null;
  readonly question: string | null;
  /** I1.4 (ADR 0103, part 11): a question's context (at most 300 characters; '' when none). */
  readonly context: string;
  readonly answer: ReportAnswer | null;
  readonly flipped: boolean;
  /** I1.3 (ADR 0102): the answered item this report corrects (the sweep filing the owner's answer), or null. */
  readonly linkedItem: string | null;
}

export interface StoredDecision {
  readonly itemKey: string;
  readonly source: 'rule' | 'agent';
  readonly decision: Decision;
  readonly subject: string;
  readonly subjectKey: string;
  readonly summary: string;
  readonly note: string;
  readonly jobId: string | null;
  readonly proposalId: string | null;
  /** A failed Fix's error (decision `fix_failed`). */
  readonly error: string | null;
  /** The normalised-text keys it is matched by (I1.2, 0b). */
  readonly matchKeys: readonly string[];
  readonly decidedAt: string;
  readonly decidedBy: string;
}

export interface SweepCheck {
  readonly subjectKey: string;
  readonly digest: string;
  /** I1.2 (part 5): the digest of its authority pages' passages when it was checked (null: checked before I1.2). */
  readonly authorityDigest: string | null;
  readonly checkedAt: string;
  readonly principalLabel: string;
  readonly run: string;
}

const declarationOf = (r: Row): RetiredDeclaration => ({
  id: String(r.id),
  subject: String(r.subject),
  identityPageId: (r.identity_page_id as string | null) ?? null,
  authorityPageIds: json<string[]>(r.authority_page_ids, []),
  terms: json<string[]>(r.terms, []),
  replacementTerm: str(r.replacement_term),
  explanation: str(r.explanation),
  aliases: json<string[]>(r.aliases, []),
  note: str(r.note),
  active: Number(r.active) === 1,
  createdAt: iso(Number(r.created_at)),
  createdBy: String(r.created_by),
  updatedAt: iso(Number(r.updated_at)),
  updatedBy: String(r.updated_by),
  origin: r.origin === 'agent' ? 'agent' : 'owner',
  principalId: (r.principal_id as string | null) ?? null,
  basis: json<DeclarationBasis | null>(r.basis, null),
});

const reportOf = (r: Row): StoredReport => ({
  id: String(r.id),
  subject: String(r.subject),
  subjectKey: String(r.subject_key),
  aspect: String(r.aspect),
  conflict: String(r.conflict),
  reasoning: String(r.reasoning),
  authorityPageId: String(r.authority_page_id),
  passages: json<ReportPassage[]>(r.passages, []),
  dedupeKey: String(r.dedupe_key),
  state: r.state as ReportState,
  principalId: String(r.principal_id),
  principalLabel: String(r.principal_label),
  run: String(r.run),
  createdAt: iso(Number(r.created_at)),
  kind: (r.kind as ReportKind | null) ?? 'stale',
  basis: (r.basis as Basis | null) ?? null,
  question: (r.question as string | null) ?? null,
  context: typeof r.context === 'string' ? r.context : '',
  answer: json<ReportAnswer | null>(r.answer, null),
  flipped: Number(r.flipped ?? 0) === 1,
  linkedItem: (r.linked_item as string | null) ?? null,
});

const correctionOf = (r: Row): StoredCorrection => ({
  itemKey: String(r.item_key),
  passageId: String(r.passage_id),
  pageId: String(r.page_id),
  pageName: String(r.page_name),
  lifecycle: (r.lifecycle as string | null) ?? null,
  documentId: (r.document_id as string | null) ?? null,
  blockId: (r.block_id as string | null) ?? null,
  field: (r.field as string | null) ?? null,
  section: (r.section as string | null) ?? null,
  text: String(r.text),
  correction: (r.correction as string | null) ?? null,
  correctionBy: (r.correction_by as string | null) ?? null,
  reportId: (r.report_id as string | null) ?? null,
  state: r.state as CorrectionState,
  jobId: (r.job_id as string | null) ?? null,
  proposalId: (r.proposal_id as string | null) ?? null,
  error: (r.error as string | null) ?? null,
  createdAt: iso(Number(r.created_at)),
  updatedAt: iso(Number(r.updated_at)),
});

const decisionOf = (r: Row): StoredDecision => ({
  itemKey: String(r.item_key),
  source: r.source as 'rule' | 'agent',
  decision: r.decision as Decision,
  subject: str(r.subject),
  subjectKey: str(r.subject_key),
  summary: str(r.summary),
  note: str(r.note),
  jobId: (r.job_id as string | null) ?? null,
  proposalId: (r.proposal_id as string | null) ?? null,
  error: (r.error as string | null) ?? null,
  matchKeys: json<string[]>(r.match_keys, []),
  decidedAt: iso(Number(r.decided_at)),
  decidedBy: String(r.decided_by),
});

/** I1.1: a subject's stored digest (migration 5720; I1.2, migration 5730: its scheme and authority digest). */
export interface StoredDigest {
  readonly subjectKey: string;
  readonly generation: string;
  readonly fingerprint: string;
  readonly digest: string;
  readonly passages: number;
  /** I1.2: how the digest was made (DIGEST_SCHEME); a row of another scheme is never served. */
  readonly scheme: number;
  /** I1.2: the digest of its authority pages' passages (null: stored before I1.2). */
  readonly authorityDigest: string | null;
  readonly computedAt: number;
}

export class InconsistencyStore {
  /** I1.1: told when a project's declarations change (the sweeps' cached subjects and digests depend on them). */
  onDeclarationsChanged: ((projectId: string) => void) | null = null;

  constructor(
    private readonly db: Db,
    private readonly now: () => number,
  ) {}

  // ------------------------------------------------------------------------------------------ declarations

  declarations(projectId: string, o: { readonly activeOnly?: boolean } = {}): RetiredDeclaration[] {
    return (
      this.db
        .prepare(
          `SELECT * FROM retired_descriptions WHERE project_id = ? ${o.activeOnly ? 'AND active = 1' : ''}
           ORDER BY subject COLLATE NOCASE, created_at`,
        )
        .all(projectId) as Row[]
    ).map(declarationOf);
  }

  declaration(projectId: string, id: string): RetiredDeclaration | null {
    const r = this.db
      .prepare('SELECT * FROM retired_descriptions WHERE project_id = ? AND id = ?')
      .get(projectId, id) as Row | undefined;
    return r ? declarationOf(r) : null;
  }

  addDeclaration(projectId: string, d: DeclarationInput, by: string): RetiredDeclaration {
    const id = `rd_${randomBytes(8).toString('hex')}`;
    const t = this.now();
    this.db
      .prepare(
        `INSERT INTO retired_descriptions (id, project_id, subject, identity_page_id, authority_page_ids, terms,
           replacement, replacement_term, explanation, aliases, note, active, created_at, created_by, updated_at,
           updated_by, origin, principal_id, basis)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        projectId,
        d.subject,
        d.identityPageId,
        JSON.stringify(d.authorityPageIds),
        JSON.stringify(d.terms),
        d.explanation ?? '',
        d.replacementTerm ?? '',
        d.explanation ?? '',
        JSON.stringify(d.aliases ?? []),
        d.note ?? '',
        d.active === false ? 0 : 1,
        t,
        by,
        t,
        by,
        d.origin ?? 'owner',
        d.principalId ?? null,
        d.basis ? JSON.stringify(d.basis) : null,
      );
    this.onDeclarationsChanged?.(projectId);
    return this.declaration(projectId, id)!;
  }

  updateDeclaration(projectId: string, id: string, d: DeclarationInput, by: string): RetiredDeclaration {
    const r = this.db
      .prepare(
        `UPDATE retired_descriptions SET subject = ?, identity_page_id = ?, authority_page_ids = ?, terms = ?,
           replacement = ?, replacement_term = ?, explanation = ?, aliases = ?, note = ?, active = ?, updated_at = ?,
           updated_by = ?, basis = COALESCE(?, basis)
         WHERE project_id = ? AND id = ?`,
      )
      .run(
        d.subject,
        d.identityPageId,
        JSON.stringify(d.authorityPageIds),
        JSON.stringify(d.terms),
        d.explanation ?? '',
        d.replacementTerm ?? '',
        d.explanation ?? '',
        JSON.stringify(d.aliases ?? []),
        d.note ?? '',
        d.active === false ? 0 : 1,
        this.now(),
        by,
        d.basis ? JSON.stringify(d.basis) : null,
        projectId,
        id,
      );
    if (r.changes === 0)
      throw new InconsistencyError(404, 'DECLARATION_NOT_FOUND', `No retired description ${id}.`);
    this.onDeclarationsChanged?.(projectId);
    return this.declaration(projectId, id)!;
  }

  /**
   * I1.4 (ADR 0103, part 9): Disable or Enable, whatever the record's other fields hold (a value stored before the limits
   * agreed is never checked again just to switch it off).
   */
  setDeclarationActive(projectId: string, id: string, active: boolean, by: string): RetiredDeclaration {
    const r = this.db
      .prepare(
        `UPDATE retired_descriptions SET active = ?, updated_at = ?, updated_by = ? WHERE project_id = ? AND id = ?`,
      )
      .run(active ? 1 : 0, this.now(), by, projectId, id);
    if (r.changes === 0)
      throw new InconsistencyError(404, 'DECLARATION_NOT_FOUND', `No retired description ${id}.`);
    this.onDeclarationsChanged?.(projectId);
    return this.declaration(projectId, id)!;
  }

  deleteDeclaration(projectId: string, id: string): boolean {
    const gone =
      this.db.prepare('DELETE FROM retired_descriptions WHERE project_id = ? AND id = ?').run(projectId, id)
        .changes > 0;
    if (gone) this.onDeclarationsChanged?.(projectId);
    return gone;
  }

  // ------------------------------------------------------------------------------------------ reports

  report(projectId: string, id: string): StoredReport | null {
    const r = this.db
      .prepare('SELECT * FROM inconsistency_reports WHERE project_id = ? AND id = ?')
      .get(projectId, id) as Row | undefined;
    return r ? reportOf(r) : null;
  }

  reports(
    projectId: string,
    o: { readonly states?: readonly ReportState[]; readonly subjectKey?: string } = {},
  ): StoredReport[] {
    const where = ['project_id = ?'];
    const args: unknown[] = [projectId];
    if (o.states && o.states.length > 0) {
      where.push(`state IN (${o.states.map(() => '?').join(', ')})`);
      args.push(...o.states);
    }
    if (o.subjectKey !== undefined) {
      where.push('subject_key = ?');
      args.push(o.subjectKey);
    }
    return (
      this.db
        .prepare(
          `SELECT * FROM inconsistency_reports WHERE ${where.join(' AND ')} ORDER BY created_at DESC, id`,
        )
        .all(...args) as Row[]
    ).map(reportOf);
  }

  /** A report with this dedupe key that is open, intentional or dismissed (a re-report of it is refused). */
  standing(projectId: string, dedupeKey: string): StoredReport | null {
    const r = this.db
      .prepare(
        `SELECT * FROM inconsistency_reports WHERE project_id = ? AND dedupe_key = ?
           AND state IN ('open', 'intentional', 'dismissed', 'not_now') ORDER BY created_at LIMIT 1`,
      )
      .get(projectId, dedupeKey) as Row | undefined;
    return r ? reportOf(r) : null;
  }

  /**
   * How many reports one agent has made in one run (the per-run cap). I1.2 (ADR 0097): questions are counted apart
   * (`questions: true`), against their own cap.
   */
  countInRun(
    projectId: string,
    principalId: string,
    run: string,
    o: { readonly questions?: boolean } = {},
  ): number {
    const r = this.db
      .prepare(
        `SELECT count(*) AS n FROM inconsistency_reports WHERE project_id = ? AND principal_id = ? AND run = ?
           AND ${o.questions ? "kind = 'question'" : "kind <> 'question'"}`,
      )
      .get(projectId, principalId, run) as { n: number };
    return r.n;
  }

  addReport(
    projectId: string,
    r: Omit<
      StoredReport,
      | 'id'
      | 'state'
      | 'createdAt'
      | 'answer'
      | 'flipped'
      | 'kind'
      | 'basis'
      | 'question'
      | 'linkedItem'
      | 'context'
    > &
      Partial<Pick<StoredReport, 'kind' | 'basis' | 'question' | 'linkedItem' | 'context'>>,
  ): StoredReport {
    const id = `ir_${randomBytes(8).toString('hex')}`;
    this.db
      .prepare(
        `INSERT INTO inconsistency_reports (id, project_id, subject, subject_key, aspect, conflict, reasoning,
           authority_page_id, passages, dedupe_key, state, principal_id, principal_label, run, created_at, kind, basis,
           question, linked_item, context)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        projectId,
        r.subject,
        r.subjectKey,
        r.aspect,
        r.conflict,
        r.reasoning,
        r.authorityPageId,
        JSON.stringify(r.passages),
        r.dedupeKey,
        r.principalId,
        r.principalLabel,
        r.run,
        this.now(),
        r.kind ?? 'stale',
        r.basis ?? null,
        r.question ?? null,
        r.linkedItem ?? null,
        r.context ?? '',
      );
    return this.report(projectId, id)!;
  }

  /** I1.2 (ADR 0097, part 3): the owner flipped the decided side, or answered a question: the passages' roles anew. */
  setReportSide(
    projectId: string,
    id: string,
    o: {
      readonly passages: readonly ReportPassage[];
      readonly basis: Basis | null;
      readonly flipped?: boolean;
      readonly answer?: ReportAnswer | null;
    },
  ): void {
    this.db
      .prepare(
        `UPDATE inconsistency_reports SET passages = ?, basis = ?, flipped = COALESCE(?, flipped),
           answer = COALESCE(?, answer) WHERE project_id = ? AND id = ?`,
      )
      .run(
        JSON.stringify(o.passages),
        o.basis,
        o.flipped === undefined ? null : o.flipped ? 1 : 0,
        o.answer ? JSON.stringify(o.answer) : null,
        projectId,
        id,
      );
  }

  setReportState(projectId: string, id: string, state: ReportState): void {
    this.db
      .prepare('UPDATE inconsistency_reports SET state = ? WHERE project_id = ? AND id = ?')
      .run(state, projectId, id);
  }

  // ------------------------------------------------------------------------------------------ decisions

  decision(projectId: string, itemKey: string): StoredDecision | null {
    const r = this.db
      .prepare('SELECT * FROM inconsistency_decisions WHERE project_id = ? AND item_key = ?')
      .get(projectId, itemKey) as Row | undefined;
    return r ? decisionOf(r) : null;
  }

  decisions(
    projectId: string,
    o: { readonly subjectKey?: string; readonly decisions?: readonly Decision[] } = {},
  ): StoredDecision[] {
    const where = ['project_id = ?'];
    const args: unknown[] = [projectId];
    if (o.subjectKey !== undefined) {
      where.push('subject_key = ?');
      args.push(o.subjectKey);
    }
    if (o.decisions && o.decisions.length > 0) {
      where.push(`decision IN (${o.decisions.map(() => '?').join(', ')})`);
      args.push(...o.decisions);
    }
    return (
      this.db
        .prepare(
          `SELECT * FROM inconsistency_decisions WHERE ${where.join(' AND ')} ORDER BY decided_at DESC`,
        )
        .all(...args) as Row[]
    ).map(decisionOf);
  }

  /**
   * I1.2 (ADR 0097, 0b): the normalised-text keys of the items the owner decided as intentional or dismissed: a passage
   * that moved or was re-ided keeps its decision while its words are the same.
   */
  suppressedMatches(projectId: string): Set<string> {
    const out = new Set<string>();
    for (const r of this.db
      .prepare(
        `SELECT match_keys FROM inconsistency_decisions WHERE project_id = ?
           AND decision IN ('intentional', 'dismissed', 'not_now')`,
      )
      .all(projectId) as { match_keys: string }[])
      for (const k of json<string[]>(r.match_keys, [])) out.add(k);
    return out;
  }

  /** I1.2 (ADR 0097, 0a): the Fixes still running (decision `fixing`). */
  fixing(projectId?: string): StoredDecision[] {
    return (
      this.db
        .prepare(
          `SELECT * FROM inconsistency_decisions WHERE decision = 'fixing' ${projectId ? 'AND project_id = ?' : ''}`,
        )
        .all(...(projectId ? [projectId] : [])) as Row[]
    ).map((r) => ({ ...decisionOf(r), projectId: String(r.project_id) }));
  }

  /** The item keys the owner has decided as intentional or dismissed (never reported again). */
  suppressed(projectId: string): Set<string> {
    return new Set(
      (
        this.db
          .prepare(
            `SELECT item_key FROM inconsistency_decisions WHERE project_id = ?
               AND decision IN ('intentional', 'dismissed', 'not_now')`,
          )
          .all(projectId) as { item_key: string }[]
      ).map((r) => r.item_key),
    );
  }

  decide(
    projectId: string,
    d: {
      readonly itemKey: string;
      readonly source: 'rule' | 'agent';
      readonly decision: Decision;
      readonly subject: string;
      readonly subjectKey: string;
      readonly summary: string;
      readonly note: string;
      readonly jobId?: string | null;
      readonly proposalId?: string | null;
      readonly error?: string | null;
      readonly matchKeys?: readonly string[];
      readonly by: string;
    },
  ): StoredDecision {
    this.db
      .prepare(
        `INSERT INTO inconsistency_decisions (project_id, item_key, source, decision, subject, subject_key, summary, note,
           job_id, proposal_id, error, match_keys, decided_at, decided_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (project_id, item_key) DO UPDATE SET decision = excluded.decision, note = excluded.note,
           summary = excluded.summary, job_id = excluded.job_id, proposal_id = excluded.proposal_id,
           error = excluded.error, match_keys = excluded.match_keys, decided_at = excluded.decided_at,
           decided_by = excluded.decided_by`,
      )
      .run(
        projectId,
        d.itemKey,
        d.source,
        d.decision,
        d.subject,
        d.subjectKey,
        d.summary.slice(0, 2000),
        d.note,
        d.jobId ?? null,
        d.proposalId ?? null,
        d.error ?? null,
        JSON.stringify(d.matchKeys ?? []),
        this.now(),
        d.by,
      );
    return this.decision(projectId, d.itemKey)!;
  }

  /** I1.2 (ADR 0097, 0a): a running Fix ended: `fixed` (verified) or `fix_failed` with the error. */
  settleFix(projectId: string, itemKey: string, outcome: 'fixed' | 'fix_failed', error: string | null): void {
    this.db
      .prepare(
        `UPDATE inconsistency_decisions SET decision = ?, error = ?, decided_at = ?
           WHERE project_id = ? AND item_key = ? AND decision = 'fixing'`,
      )
      .run(outcome, error, this.now(), projectId, itemKey);
  }

  undecide(projectId: string, itemKey: string): boolean {
    return (
      this.db
        .prepare('DELETE FROM inconsistency_decisions WHERE project_id = ? AND item_key = ?')
        .run(projectId, itemKey).changes > 0
    );
  }

  // ------------------------------------------------------------------------------------------ corrections

  /** I1.3 (ADR 0102): an item's losing passages, each with its correction and its write (in the order decided). */
  corrections(projectId: string, itemKey: string): StoredCorrection[] {
    return (
      this.db
        .prepare(
          `SELECT * FROM inconsistency_corrections WHERE project_id = ? AND item_key = ? ORDER BY ordinal, passage_id`,
        )
        .all(projectId, itemKey) as Row[]
    ).map(correctionOf);
  }

  /** Every item's corrections in one read (the pane's list). */
  allCorrections(projectId: string): Map<string, StoredCorrection[]> {
    const out = new Map<string, StoredCorrection[]>();
    for (const r of this.db
      .prepare(
        `SELECT * FROM inconsistency_corrections WHERE project_id = ? ORDER BY item_key, ordinal, passage_id`,
      )
      .all(projectId) as Row[]) {
      const c = correctionOf(r);
      const list = out.get(c.itemKey) ?? [];
      list.push(c);
      out.set(c.itemKey, list);
    }
    return out;
  }

  /** The corrections whose writes are running (every project when none is named). */
  correctionsFixing(projectId?: string): (StoredCorrection & { readonly projectId: string })[] {
    return (
      this.db
        .prepare(
          `SELECT * FROM inconsistency_corrections WHERE state = 'fixing' ${projectId ? 'AND project_id = ?' : ''}`,
        )
        .all(...(projectId ? [projectId] : [])) as Row[]
    ).map((r) => ({ ...correctionOf(r), projectId: String(r.project_id) }));
  }

  /**
   * Replaces an item's losing passages (an answer, a flip): rows of passages no longer losing go, rows kept keep their
   * state and correction unless a new correction is given.
   */
  setCorrections(
    projectId: string,
    itemKey: string,
    rows: readonly (Omit<
      StoredCorrection,
      'itemKey' | 'state' | 'jobId' | 'proposalId' | 'error' | 'createdAt' | 'updatedAt' | 'reportId'
    > & { readonly reportId?: string | null })[],
  ): void {
    const now = this.now();
    this.db.transaction(() => {
      const keep = new Set(rows.map((r) => r.passageId));
      for (const old of this.corrections(projectId, itemKey))
        if (!keep.has(old.passageId))
          this.db
            .prepare(
              'DELETE FROM inconsistency_corrections WHERE project_id = ? AND item_key = ? AND passage_id = ?',
            )
            .run(projectId, itemKey, old.passageId);
      rows.forEach((r, n) =>
        this.db
          .prepare(
            `INSERT INTO inconsistency_corrections (project_id, item_key, passage_id, page_id, page_name, lifecycle,
               document_id, block_id, field, section, text, correction, correction_by, report_id, state, ordinal,
               created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)
             ON CONFLICT (project_id, item_key, passage_id) DO UPDATE SET
               correction = COALESCE(excluded.correction, correction),
               correction_by = CASE WHEN excluded.correction IS NULL THEN correction_by ELSE excluded.correction_by END,
               ordinal = excluded.ordinal, updated_at = excluded.updated_at`,
          )
          .run(
            projectId,
            itemKey,
            r.passageId,
            r.pageId,
            r.pageName,
            r.lifecycle,
            r.documentId,
            r.blockId,
            r.field,
            r.section,
            r.text,
            r.correction,
            r.correction === null ? null : r.correctionBy,
            r.reportId ?? null,
            n,
            now,
            now,
          ),
      );
    })();
  }

  /** A correction a follow-up report carries (the sweep filing the owner's answer). */
  suggestCorrection(
    projectId: string,
    itemKey: string,
    passageId: string,
    s: { readonly correction: string; readonly by: string; readonly reportId: string },
  ): void {
    this.db
      .prepare(
        `UPDATE inconsistency_corrections SET correction = ?, correction_by = ?, report_id = ?, updated_at = ?
           WHERE project_id = ? AND item_key = ? AND passage_id = ?`,
      )
      .run(s.correction, s.by, s.reportId, this.now(), projectId, itemKey, passageId);
  }

  /** A correction's write started, finished or failed (failed: pending again, with the error). */
  setCorrectionState(
    projectId: string,
    itemKey: string,
    passageId: string,
    o: {
      readonly state: CorrectionState;
      readonly jobId?: string | null;
      readonly proposalId?: string | null;
      readonly error?: string | null;
    },
  ): void {
    this.db
      .prepare(
        `UPDATE inconsistency_corrections SET state = ?, job_id = COALESCE(?, job_id), proposal_id = COALESCE(?, proposal_id),
           error = ?, updated_at = ? WHERE project_id = ? AND item_key = ? AND passage_id = ?`,
      )
      .run(
        o.state,
        o.jobId ?? null,
        o.proposalId ?? null,
        o.error ?? null,
        this.now(),
        projectId,
        itemKey,
        passageId,
      );
  }

  /** The follow-up reports filed for an answered item. */
  linkedReports(projectId: string, itemKey: string): StoredReport[] {
    return (
      this.db
        .prepare(
          'SELECT * FROM inconsistency_reports WHERE project_id = ? AND linked_item = ? ORDER BY created_at, id',
        )
        .all(projectId, itemKey) as Row[]
    ).map(reportOf);
  }

  // ------------------------------------------------------------------------------------------ sweeps

  checks(projectId: string): Map<string, SweepCheck> {
    const rows = this.db
      .prepare('SELECT * FROM inconsistency_sweep_checks WHERE project_id = ?')
      .all(projectId) as Row[];
    return new Map(
      rows.map((r) => [
        String(r.subject_key),
        {
          subjectKey: String(r.subject_key),
          digest: String(r.digest),
          authorityDigest: (r.authority_digest as string | null) ?? null,
          checkedAt: iso(Number(r.checked_at)),
          principalLabel: String(r.principal_label),
          run: String(r.run),
        },
      ]),
    );
  }

  markChecked(
    projectId: string,
    subjectKey: string,
    digest: string,
    by: { readonly principalId: string; readonly label: string; readonly run: string },
    authorityDigest: string | null = null,
  ): void {
    this.db
      .prepare(
        `INSERT INTO inconsistency_sweep_checks (project_id, subject_key, digest, checked_at, principal_id, principal_label,
           run, authority_digest)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (project_id, subject_key) DO UPDATE SET digest = excluded.digest, checked_at = excluded.checked_at,
           principal_id = excluded.principal_id, principal_label = excluded.principal_label, run = excluded.run,
           authority_digest = excluded.authority_digest`,
      )
      .run(projectId, subjectKey, digest, this.now(), by.principalId, by.label, by.run, authorityDigest);
    // I1.2 (ADR 0097, part 5): a subject put at the front stays there until it is next checked.
    this.db
      .prepare('DELETE FROM inconsistency_priorities WHERE project_id = ? AND subject_key = ?')
      .run(projectId, subjectKey);
  }

  // ------------------------------------------------------------------------------------------ priorities (I1.2)

  /** The subjects put at the front of the queue, with why and by whom. */
  /**
   * I1.4 (ADR 0103, part 5): the owner pages that are subjects of the sweep (`owner:<pageId>`): those put at the front,
   * and those with a report still open or put off. Sorted.
   */
  ownerSubjectPages(projectId: string): string[] {
    const rows = this.db
      .prepare(
        `SELECT subject_key FROM inconsistency_priorities WHERE project_id = ? AND subject_key LIKE 'owner:%'
         UNION
         SELECT subject_key FROM inconsistency_reports
           WHERE project_id = ? AND subject_key LIKE 'owner:%' AND state IN ('open', 'not_now')`,
      )
      .all(projectId, projectId) as { subject_key: string }[];
    return rows.map((r) => r.subject_key.slice('owner:'.length)).sort();
  }

  priorities(projectId: string): Map<string, { reason: string; at: string; by: string }> {
    const rows = this.db
      .prepare('SELECT * FROM inconsistency_priorities WHERE project_id = ?')
      .all(projectId) as Row[];
    return new Map(
      rows.map((r) => [
        String(r.subject_key),
        { reason: str(r.reason), at: iso(Number(r.requested_at)), by: String(r.requested_by) },
      ]),
    );
  }

  prioritise(projectId: string, subjectKey: string, reason: string, by: string): void {
    this.db
      .prepare(
        `INSERT INTO inconsistency_priorities (project_id, subject_key, reason, requested_at, requested_by)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (project_id, subject_key) DO UPDATE SET reason = excluded.reason,
           requested_at = excluded.requested_at, requested_by = excluded.requested_by`,
      )
      .run(projectId, subjectKey, reason.slice(0, 500), this.now(), by);
  }

  unprioritise(projectId: string, subjectKey: string): boolean {
    return (
      this.db
        .prepare('DELETE FROM inconsistency_priorities WHERE project_id = ? AND subject_key = ?')
        .run(projectId, subjectKey).changes > 0
    );
  }

  // ------------------------------------------------------------------------------------------ stored digests (I1.1)

  digests(projectId: string): Map<string, StoredDigest> {
    const rows = this.db
      .prepare('SELECT * FROM inconsistency_subject_digests WHERE project_id = ?')
      .all(projectId) as Row[];
    return new Map(
      rows.map((r) => [
        String(r.subject_key),
        {
          subjectKey: String(r.subject_key),
          generation: String(r.generation),
          fingerprint: String(r.fingerprint),
          digest: String(r.digest),
          passages: Number(r.passages),
          scheme: Number(r.scheme ?? 1),
          authorityDigest: (r.authority_digest as string | null) ?? null,
          computedAt: Number(r.computed_at),
        },
      ]),
    );
  }

  saveDigest(projectId: string, d: Omit<StoredDigest, 'computedAt'>): void {
    this.db
      .prepare(
        `INSERT INTO inconsistency_subject_digests (project_id, subject_key, generation, fingerprint, digest, passages,
           scheme, authority_digest, computed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (project_id, subject_key) DO UPDATE SET generation = excluded.generation,
           fingerprint = excluded.fingerprint, digest = excluded.digest, passages = excluded.passages,
           scheme = excluded.scheme, authority_digest = excluded.authority_digest, computed_at = excluded.computed_at`,
      )
      .run(
        projectId,
        d.subjectKey,
        d.generation,
        d.fingerprint,
        d.digest,
        d.passages,
        d.scheme,
        d.authorityDigest,
        this.now(),
      );
  }

  /** The stored digests of subjects that are no longer subjects, removed. */
  pruneDigests(projectId: string, keep: ReadonlySet<string>): number {
    const gone = [...this.digests(projectId).keys()].filter((k) => !keep.has(k));
    const del = this.db.prepare(
      'DELETE FROM inconsistency_subject_digests WHERE project_id = ? AND subject_key = ?',
    );
    for (const k of gone) del.run(projectId, k);
    return gone.length;
  }
}
