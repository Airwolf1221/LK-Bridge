/**
 * I1.2 (ADR 0097, part 6): the legacy era date scan and its decisions.
 *
 * - **Scan** (`scan`): every passage of a current-canon page (Authoritative; not the Legacy Canon Archive, the Design
 *   References or the governance pages) that holds a legacy era date (`1E`–`4E`, the era map's eras). Each date is
 *   converted through the engine (./legacy.ts), classified provenance or claim (an agent's reclassification wins), and
 *   a claim's conversion checked against the canon nearest it: current dates in the same sentence, then the same
 *   section, then the page's own sidebar. Free (the full-text index and the consistency world), sliced; run by the
 *   nightly audits and on demand.
 * - **Decisions** (`accept`, `reject`, `bulkAccept`): a claim's Accept is the Inconsistencies page's Fix (one job,
 *   If-Match): `fixing` while it runs, `accepted` once it finished, open again with the error when it failed. Reject is
 *   remembered by the passage's normalised words and the date (a re-scan never reopens it). Audited.
 * - Provenance dates are the clean-up's (`legacy_date` findings, ../cleanup/service.ts).
 */
import { createHash } from 'node:crypto';
import type { Db } from '../db/open.js';
import type { World } from '../consistency/service.js';
import { dateShapedStarts, readLeading } from '../consistency/dates.js';
import { parseEraMapSafe, DEFAULT_LEGACY_ERA_MAP, type EraMapEntry } from '../config/canon-defaults.js';
import { pageUnits } from '../appraisal/fts.js';
import { runSliced, Slicer, type Steps } from '../observability/slices.js';
import {
  canonCheck,
  classifyLegacy,
  convertLegacy,
  findLegacyDates,
  rewriteWith,
  type Conversion,
  type LegacyCandidate,
} from './legacy.js';
import type { Inconsistencies, InconsistencyEditor, InconsistencyFixer } from './service.js';
import type { EditDraft, OwnerBlockEdit } from '../text/block-write.js';
import { InconsistencyError } from './store.js';
import { normHash, clip } from './text.js';

type Obj = Record<string, unknown>;
const sha1 = (s: string) => createHash('sha1').update(s).digest('hex');
const json = <T>(s: unknown, d: T): T => {
  if (typeof s !== 'string') return d;
  try {
    return JSON.parse(s) as T;
  } catch {
    return d;
  }
};

/** One run of the scan: what its pages share. */
interface ScanRun {
  readonly projectId: string;
  readonly map: readonly EraMapEntry[];
  readonly now: number;
  readonly read: ReturnType<typeof pageUnits>;
  readonly stored: ReadonlyMap<string, LegacyRow>;
  readonly seen: Set<string>;
  readonly counts: { pages: number; claims: number; provenance: number };
  readonly upsert: { run(...args: unknown[]): unknown };
}

export type LegacyState = 'open' | 'gone' | 'fixing' | 'accepted' | 'rejected' | 'fix_failed';
export type LegacyKind = 'provenance' | 'claim';

export interface CanonResult {
  readonly result: 'match' | 'mismatch' | 'none' | 'ambiguous';
  /** The canon date read (its text) and where it was found. */
  readonly canon?: string;
  readonly where?: 'sentence' | 'section' | 'sidebar';
}

export interface LegacyRow {
  readonly key: string;
  readonly pageId: string;
  readonly pageName: string;
  readonly documentId: string | null;
  readonly blockId: string | null;
  readonly field: string | null;
  readonly section: string | null;
  readonly passageId: string;
  readonly text: string;
  readonly expression: string;
  readonly kind: LegacyKind;
  readonly heuristicKind: LegacyKind;
  readonly reclassified: { kind: LegacyKind; reason: string; by: string; at: string } | null;
  readonly conversion: Conversion;
  readonly canon: CanonResult;
  readonly suggestion: string | null;
  readonly corrected: string | null;
  readonly state: LegacyState;
  readonly jobId: string | null;
  readonly error: string | null;
  readonly decidedAt: string | null;
  readonly decidedBy: string | null;
  readonly firstSeenAt: string;
  readonly lastSeenAt: string;
}

const rowOf = (r: Obj): LegacyRow => ({
  key: String(r.key),
  pageId: String(r.page_id),
  pageName: String(r.page_name),
  documentId: (r.document_id as string | null) ?? null,
  blockId: (r.block_id as string | null) ?? null,
  field: (r.field as string | null) ?? null,
  section: (r.section as string | null) ?? null,
  passageId: String(r.passage_id),
  text: String(r.text),
  expression: String(r.expression),
  kind: r.kind as LegacyKind,
  heuristicKind: r.heuristic_kind as LegacyKind,
  reclassified: json(r.reclassified, null),
  conversion: json<Conversion>(r.conversion, {
    ok: false,
    expression: String(r.expression),
    why: 'unreadable',
  }),
  canon: json<CanonResult>(r.canon, { result: 'none' }),
  suggestion: (r.suggestion as string | null) ?? null,
  corrected: (r.corrected as string | null) ?? null,
  state: r.state as LegacyState,
  jobId: (r.job_id as string | null) ?? null,
  error: (r.error as string | null) ?? null,
  decidedAt: typeof r.decided_at === 'number' ? new Date(r.decided_at).toISOString() : null,
  decidedBy: (r.decided_by as string | null) ?? null,
  firstSeenAt: new Date(Number(r.first_seen_at)).toISOString(),
  lastSeenAt: new Date(Number(r.last_seen_at)).toISOString(),
});

export interface LegacyDeps {
  readonly db: Db;
  readonly inconsistencies: Inconsistencies;
  readonly eraMap: () => string;
  readonly now: () => number;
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

/** The current-notation dates of a text the calendar reads, each with its text. */
function currentDates(w: World, text: string): string[] {
  if (!w.cal) return [];
  const out: string[] = [];
  for (const at of dateShapedStarts(w.cal, text)) {
    const r = readLeading(w.cal, text.slice(at), w.style);
    if (r.ok && r.reading.text) out.push(r.reading.text);
  }
  return out;
}

export class LegacyDates {
  private fixer: InconsistencyFixer | null = null;
  constructor(readonly d: LegacyDeps) {}

  private editor: InconsistencyEditor | null = null;
  /** C1.1 (ADR 0099): the Edit and apply of a legacy date's block. */
  setEditor(e: InconsistencyEditor): void {
    this.editor = e;
  }

  /** C1.1 (ADR 0099): Edit and apply's draft: the date's block as Markdown, the conversion (or `text`) applied. */
  async draft(projectId: string, key: string, text?: string): Promise<EditDraft> {
    if (!this.editor)
      throw new InconsistencyError(503, 'FIX_UNAVAILABLE', 'The fix is not available in this bridge build.');
    const r = this.row(projectId, key);
    if (!r.documentId || !r.blockId)
      throw new InconsistencyError(
        400,
        'NOT_A_BLOCK',
        'This date is in the sidebar: accept it with its text.',
      );
    return this.editor.draft(projectId, {
      pageId: r.pageId,
      pageName: r.pageName,
      documentId: r.documentId,
      blockId: r.blockId,
      before: r.text,
      after: (text ?? r.corrected ?? r.text).replace(/\s+/g, ' ').trim(),
    });
  }

  /** C1.1 (ADR 0099): Edit and apply: the owner's text for the date's block, one job (as Accept). Audited. */
  async editApply(
    projectId: string,
    key: string,
    e: { readonly documentId?: string; readonly blocks: readonly OwnerBlockEdit[] },
    actor: string,
  ): Promise<Obj> {
    if (!this.editor)
      throw new InconsistencyError(503, 'FIX_UNAVAILABLE', 'The fix is not available in this bridge build.');
    const r = this.row(projectId, key);
    if (r.state !== 'open' && r.state !== 'fix_failed')
      throw new InconsistencyError(409, 'NOT_OPEN', `This legacy date is ${r.state}.`);
    const documentId = e.documentId ?? r.documentId;
    if (!documentId) throw new InconsistencyError(400, 'NOT_A_BLOCK', 'This date is in the sidebar.');
    const res = await this.editor.edit(projectId, {
      pageId: r.pageId,
      pageName: r.pageName,
      documentId,
      blocks: e.blocks,
      title: `Legacy dates (edited): ${r.pageName}: ${r.expression}`,
    });
    this.d.db
      .prepare(
        `UPDATE legacy_dates SET state = 'fixing', job_id = ?, error = NULL, decided_at = ?, decided_by = ?
           WHERE project_id = ? AND key = ?`,
      )
      .run(res.jobId ?? null, this.d.now(), actor, projectId, key);
    this.d.audit?.(actor, 'legacy_date.edit_apply', key, { text: r.text }, { projectId, jobId: res.jobId });
    this.settle(projectId);
    return { ...res, key, state: this.row(projectId, key).state };
  }

  setFixer(f: InconsistencyFixer): void {
    this.fixer = f;
  }

  map(): EraMapEntry[] {
    return parseEraMapSafe(this.d.eraMap()) ?? parseEraMapSafe(DEFAULT_LEGACY_ERA_MAP)!;
  }

  /**
   * The scan: every legacy era date of current canon, stored (see the module's note). I1.2 (ADR 0097): on the sweeps'
   * cached world (their generation, never a build of its own), as steps run sliced, a page at a time, each page holding
   * the project's lock (a sweep call waits for one page at most). Its queries read their rows whole and its writes are
   * single statements: no turn falls inside a transaction or an open iterator.
   */
  async scan(
    projectId: string,
  ): Promise<{ pages: number; dates: number; claims: number; provenance: number }> {
    // A3: one run, so the world's stamp is quick on each page's call.
    return this.d.inconsistencies.scanRun(projectId, () => this.scanPages(projectId));
  }

  private async scanPages(
    projectId: string,
  ): Promise<{ pages: number; dates: number; claims: number; provenance: number }> {
    const inc = this.d.inconsistencies;
    const map = this.map();
    const now = this.d.now();
    const slicer = new Slicer();
    const eras = [...new Set(map.map((m) => m.era))];
    // The pages that may hold an era (the full-text index), those of current canon (the generation's world).
    const pages = await inc.withGeneration(projectId, async (g) => {
      if (!g.w.cal) return [];
      const holding = await runSliced(inc.pagesHolding(projectId, eras), slicer);
      return [...holding].sort().filter((id) => inc.inCurrentCanon(g.w, id, g.inScope));
    });
    const run: ScanRun = {
      projectId,
      map,
      now,
      read: pageUnits(this.d.db, 'indexed'),
      stored: new Map(this.rows(projectId).map((r) => [r.key, r])),
      seen: new Set<string>(),
      counts: { pages: 0, claims: 0, provenance: 0 },
      upsert: this.d.db.prepare(
        `INSERT INTO legacy_dates (project_id, key, page_id, page_name, document_id, block_id, field, section, passage_id,
           text, expression, kind, heuristic_kind, reclassified, conversion, canon, suggestion, corrected, state,
           first_seen_at, last_seen_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, 'open', ?, ?)
         ON CONFLICT (project_id, key) DO UPDATE SET page_name = excluded.page_name, document_id = excluded.document_id,
           block_id = excluded.block_id, field = excluded.field, section = excluded.section,
           passage_id = excluded.passage_id, text = excluded.text, heuristic_kind = excluded.heuristic_kind,
           kind = CASE WHEN legacy_dates.reclassified IS NULL THEN excluded.kind ELSE legacy_dates.kind END,
           conversion = excluded.conversion, canon = excluded.canon, suggestion = excluded.suggestion,
           corrected = excluded.corrected, last_seen_at = excluded.last_seen_at,
           state = CASE WHEN legacy_dates.state = 'gone' THEN 'open' ELSE legacy_dates.state END`,
      ),
    };
    for (const pageId of pages)
      await inc.withGeneration(projectId, (g) => runSliced(this.pageSteps(g, pageId, run), slicer));
    // A date no longer on any current page is gone (an accepted or rejected one keeps its decision).
    const gone = this.d.db.prepare(
      `UPDATE legacy_dates SET state = 'gone' WHERE project_id = ? AND key = ? AND state IN ('open', 'fix_failed')`,
    );
    for (const k of run.stored.keys()) if (!run.seen.has(k)) gone.run(projectId, k);
    this.d.db
      .prepare(
        `INSERT INTO inconsistency_meta (project_id, key, value) VALUES (?, 'legacy_scanned_at', ?)
         ON CONFLICT (project_id, key) DO UPDATE SET value = excluded.value`,
      )
      .run(projectId, String(now));
    const { pages: scanned, claims, provenance } = run.counts;
    return { pages: scanned, dates: run.seen.size, claims, provenance };
  }

  /** One page of the scan, as steps: every few passages a place the slicer may stop. */
  private *pageSteps(
    g: { readonly w: World; readonly inScope: ReadonlyMap<string, unknown> },
    pageId: string,
    run: ScanRun,
  ): Steps<void> {
    const inc = this.d.inconsistencies;
    const w = g.w;
    // The generation may have moved since the page list was made: the page is checked again.
    if (!w.cal || !inc.inCurrentCanon(w, pageId, g.inScope)) return;
    run.counts.pages++;
    const { projectId, map, now } = run;
    // The page's units are read whole (`all`): a turn never leaves a statement open.
    const units = run.read(projectId, pageId);
    const info = w.page(pageId);
    const passages = inc.passagesOf(w, units, pageId);
    yield;
    const sidebar = units.filter((u) => u.unit === 'fact').flatMap((u) => currentDates(w, u.text));
    // Each passage's current dates, read once; a section's are those of its other passages.
    const own = passages.map((p) => currentDates(w, p.text));
    const bySection = new Map<string, number[]>();
    passages.forEach((p, i) => {
      const k = p.unit.section ?? '';
      bySection.set(k, [...(bySection.get(k) ?? []), i]);
    });
    yield;
    let n = 0;
    for (const [i, p] of passages.entries()) {
      if (++n % 16 === 0) yield;
      for (const x of findLegacyDates(p.text, map)) {
        const key = `ld_${sha1([projectId, pageId, normHash(p.text), x.text].join('\u0001')).slice(0, 16)}`;
        if (run.seen.has(key)) continue;
        run.seen.add(key);
        const c = convertLegacy(w.cal, map, x);
        const heuristic = classifyLegacy(p.text, x);
        const prior = run.stored.get(key);
        const kind = prior?.reclassified ? prior.reclassified.kind : heuristic;
        // The canon nearest the date: the same sentence, the same section, the page's own sidebar.
        const section = (bySection.get(p.unit.section ?? '') ?? [])
          .filter((j) => j !== i)
          .flatMap((j) => own[j]!);
        const canon = this.canonOf(w, c, [
          ['sentence', own[i]!],
          ['section', section],
          ['sidebar', sidebar],
        ]);
        const conv: LegacyCandidate | null = c.ok && !c.ambiguous ? c.converted : null;
        const suggestion = conv && kind === 'claim' && canon.result !== 'mismatch' ? conv.text : null;
        const corrected = conv ? rewriteWith(p.text, x, conv) : null;
        run.upsert.run(
          projectId,
          key,
          pageId,
          info.name,
          p.unit.documentId,
          p.unit.blockId,
          p.unit.unit === 'fact' ? p.unit.field : null,
          p.unit.section,
          p.id,
          p.text,
          x.text,
          kind,
          heuristic,
          JSON.stringify(c),
          JSON.stringify(canon),
          suggestion,
          corrected,
          prior?.firstSeenAt ? Date.parse(prior.firstSeenAt) : now,
          now,
        );
        if (kind === 'claim') run.counts.claims++;
        else run.counts.provenance++;
      }
    }
  }

  private canonOf(
    w: World,
    c: Conversion,
    scopes: readonly (readonly ['sentence' | 'section' | 'sidebar', readonly string[]])[],
  ): CanonResult {
    if (!c.ok) return { result: 'none' };
    if (c.ambiguous) return { result: 'ambiguous' };
    for (const [where, texts] of scopes) {
      if (texts.length === 0) continue;
      let first: CanonResult | null = null;
      for (const t of texts) {
        const r = canonCheck(w.cal!, c.converted, t);
        if (r.result === 'match') return { result: 'match', canon: t, where };
        if (r.result === 'mismatch' && !first) first = { result: 'mismatch', canon: t, where };
      }
      if (first) return first;
    }
    return { result: 'none' };
  }

  /** When the scan last ran (ms), or null. */
  scannedAt(projectId: string): number | null {
    const r = this.d.db
      .prepare(`SELECT value FROM inconsistency_meta WHERE project_id = ? AND key = 'legacy_scanned_at'`)
      .get(projectId) as { value: string } | undefined;
    return r ? Number(r.value) : null;
  }

  rows(
    projectId: string,
    o: { readonly states?: readonly LegacyState[]; readonly kind?: LegacyKind } = {},
  ): LegacyRow[] {
    const where = ['project_id = ?'];
    const args: unknown[] = [projectId];
    if (o.states && o.states.length > 0) {
      where.push(`state IN (${o.states.map(() => '?').join(', ')})`);
      args.push(...o.states);
    }
    if (o.kind) {
      where.push('kind = ?');
      args.push(o.kind);
    }
    return (
      this.d.db
        .prepare(`SELECT * FROM legacy_dates WHERE ${where.join(' AND ')} ORDER BY page_name, key`)
        .all(...args) as Obj[]
    ).map(rowOf);
  }

  row(projectId: string, key: string): LegacyRow {
    const r = this.d.db
      .prepare('SELECT * FROM legacy_dates WHERE project_id = ? AND key = ?')
      .get(projectId, key) as Obj | undefined;
    if (!r) throw new InconsistencyError(404, 'LEGACY_DATE_NOT_FOUND', `No legacy date ${key}.`);
    return rowOf(r);
  }

  /** An agent's reclassification (provenance or claim), with its reason: kept across scans. Audited. */
  reclassify(projectId: string, key: string, kind: LegacyKind, reason: string, by: string): LegacyRow {
    const before = this.row(projectId, key);
    if (reason.trim() === '')
      throw new InconsistencyError(400, 'NO_REASON', 'Say why the date is provenance or a claim.');
    const conv = before.conversion.ok && !before.conversion.ambiguous ? before.conversion.converted : null;
    this.d.db
      .prepare(
        `UPDATE legacy_dates SET kind = ?, reclassified = ?, suggestion = ? WHERE project_id = ? AND key = ?`,
      )
      .run(
        kind,
        JSON.stringify({
          kind,
          reason: reason.trim().slice(0, 1000),
          by,
          at: new Date(this.d.now()).toISOString(),
        }),
        conv && kind === 'claim' && before.canon.result !== 'mismatch' ? conv.text : null,
        projectId,
        key,
      );
    this.d.audit?.(by, 'legacy_date.reclassify', key, { kind: before.kind }, { projectId, kind, reason });
    return this.row(projectId, key);
  }

  /** Settles the accepts still running from their jobs (as the Inconsistencies page's Fix settles). */
  settle(projectId: string): void {
    for (const r of this.rows(projectId, { states: ['fixing'] })) {
      const o = this.d.fixOutcome
        ? this.d.fixOutcome(projectId, { jobId: r.jobId, proposalId: null })
        : { state: 'succeeded' as const };
      if (o.state === 'running') continue;
      const state: LegacyState = o.state === 'succeeded' ? 'accepted' : 'fix_failed';
      const error = o.state === 'failed' ? (o.error ?? 'The fix did not finish.') : null;
      this.d.db
        .prepare(
          `UPDATE legacy_dates SET state = ?, error = ? WHERE project_id = ? AND key = ? AND state = 'fixing'`,
        )
        .run(state, error, projectId, r.key);
      this.d.audit?.(
        'system',
        `legacy_date.${state === 'accepted' ? 'accepted' : 'fix_failed'}`,
        r.key,
        undefined,
        {
          projectId,
          jobId: r.jobId,
          ...(error ? { error } : {}),
        },
      );
    }
  }

  /** Accept: the passage rewritten (the conversion pre-filled, or the owner's text), as one job. */
  async accept(projectId: string, key: string, text: string | undefined, actor: string): Promise<Obj> {
    if (!this.fixer)
      throw new InconsistencyError(503, 'FIX_UNAVAILABLE', 'The fix is not available in this bridge build.');
    const r = this.row(projectId, key);
    if (r.state !== 'open' && r.state !== 'fix_failed')
      throw new InconsistencyError(409, 'NOT_OPEN', `This legacy date is ${r.state}.`);
    const after = (text ?? r.corrected ?? '').replace(/\s+/g, ' ').trim();
    if (after === '' || after === r.text)
      throw new InconsistencyError(
        400,
        'NOTHING_TO_CHANGE',
        r.corrected === null && text === undefined
          ? 'There is no conversion to write (it is ambiguous or unreadable): edit the passage and accept that.'
          : 'The new text is the passage as it stands.',
      );
    const res = await this.fixer(projectId, {
      pageId: r.pageId,
      pageName: r.pageName,
      documentId: r.documentId,
      blockId: r.blockId,
      field: r.field,
      before: r.text,
      after,
      title: `Legacy dates: ${r.pageName}: ${r.expression}`,
    });
    this.d.db
      .prepare(
        `UPDATE legacy_dates SET state = 'fixing', job_id = ?, error = NULL, decided_at = ?, decided_by = ?
           WHERE project_id = ? AND key = ?`,
      )
      .run(res.jobId ?? null, this.d.now(), actor, projectId, key);
    this.d.audit?.(
      actor,
      'legacy_date.accept',
      key,
      { text: r.text },
      { projectId, text: after, jobId: res.jobId },
    );
    this.settle(projectId);
    return { ...res, key, state: this.row(projectId, key).state };
  }

  /** Accepts several (each its own job, at most 50 at once); a refusal is reported and the rest go on. */
  async bulkAccept(projectId: string, keys: readonly string[], actor: string): Promise<Obj> {
    if (keys.length > 50) throw new InconsistencyError(400, 'TOO_MANY', 'At most 50 legacy dates at once.');
    const done: Obj[] = [];
    const refused: Obj[] = [];
    for (const k of keys) {
      try {
        done.push(await this.accept(projectId, k, undefined, actor));
      } catch (err) {
        refused.push({ key: k, error: err instanceof Error ? err.message : String(err) });
      }
    }
    return { accepted: done, refused };
  }

  /** Reject: never offered again for the same words and date. Audited. */
  reject(projectId: string, key: string, note: string, actor: string): LegacyRow {
    const r = this.row(projectId, key);
    if (r.state === 'fixing') throw new InconsistencyError(409, 'FIX_RUNNING', 'Its fix is still running.');
    this.d.db
      .prepare(
        `UPDATE legacy_dates SET state = 'rejected', error = ?, decided_at = ?, decided_by = ? WHERE project_id = ? AND key = ?`,
      )
      .run(note.trim() || null, this.d.now(), actor, projectId, key);
    this.d.audit?.(actor, 'legacy_date.reject', key, { state: r.state }, { projectId, note: note.trim() });
    return this.row(projectId, key);
  }

  /** Undoes Reject. */
  reopen(projectId: string, key: string, actor: string): LegacyRow {
    const r = this.row(projectId, key);
    if (r.state !== 'rejected')
      throw new InconsistencyError(409, 'NOT_DECIDED', 'Only a rejected date reopens.');
    this.d.db
      .prepare(`UPDATE legacy_dates SET state = 'open', error = NULL WHERE project_id = ? AND key = ?`)
      .run(projectId, key);
    this.d.audit?.(actor, 'legacy_date.reopen', key, { state: r.state }, { projectId });
    return this.row(projectId, key);
  }
}

/** A row as the tools and the pane show it. */
export function legacyView(r: LegacyRow): Obj {
  const c = r.conversion;
  return {
    key: r.key,
    page: { id: r.pageId, name: r.pageName },
    ...(r.section ? { section: r.section } : {}),
    ...(r.field ? { field: r.field } : {}),
    passageId: r.passageId,
    excerpt: clip(r.text, 1000),
    expression: r.expression,
    kind: r.kind,
    ...(r.reclassified ? { reclassified: r.reclassified, heuristicKind: r.heuristicKind } : {}),
    conversion: c.ok
      ? c.ambiguous
        ? {
            ambiguous: true,
            candidates: c.candidates.map((x) => x.text),
            overflow: c.overflow?.text ?? null,
            why: c.why,
          }
        : { converted: c.converted.text }
      : { error: c.why },
    canon: r.canon,
    suggestion: r.suggestion,
    corrected: r.corrected,
    state: r.state === 'fix_failed' ? 'open' : r.state,
    ...(r.state === 'fix_failed' ? { fixError: r.error } : {}),
    ...(r.state === 'rejected' && r.error ? { note: r.error } : {}),
    ...(r.jobId ? { jobId: r.jobId } : {}),
  };
}
