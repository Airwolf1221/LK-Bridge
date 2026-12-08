/**
 * I1.2 (ADR 0097, part 8): the write-time lint, CANON_ONLY_LINT (`off`, `warn` (default), `refuse`). Run by every
 * write tool (`runWriteJob`) before it submits: the NEW text it would write into a current-canon page (Authoritative;
 * not the Legacy Canon Archive, the Design References or the governance pages) is checked for design history: a heading
 * the clean-up's heading patterns match, a sentence its phrase patterns match, a legacy era date. Text the page already
 * holds is never flagged (only what the write adds). `warn` answers with the findings beside the result; `refuse`
 * writes nothing. The clean-up's own tools are exempt (they remove such text).
 */
import type { Db } from '../db/open.js';
import { pageUnits } from '../appraisal/fts.js';
import type { Inconsistencies } from '../inconsistencies/service.js';
import { passageSentences } from '../inconsistencies/service.js';
import { findLegacyDates } from '../inconsistencies/legacy.js';
import { normHash, clip } from '../inconsistencies/text.js';
import {
  DEFAULT_CLEANUP_HEADING_PATTERNS,
  DEFAULT_CLEANUP_PHRASE_PATTERNS,
  DEFAULT_LEGACY_ERA_MAP,
  parseEraMapSafe,
  patternListSafe,
} from '../config/canon-defaults.js';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Tools whose writes are the clean-up itself (or the owner's fixes): never linted. */
const EXEMPT = new Set(['cleanup_apply', 'cleanup_accept', 'inconsistency_fix']);

export interface LintDeps {
  readonly db: Db;
  readonly inconsistencies: Inconsistencies;
  readonly mode: () => 'off' | 'warn' | 'refuse';
  readonly headingPatterns: () => string;
  readonly phrasePatterns: () => string;
  readonly eraMap: () => string;
}

/** The pages a write names and the new text it adds to each (Markdown written whole, and text changes' added words). */
export function newTexts(spec: {
  readonly proposal: { readonly operation?: unknown; readonly operations?: readonly unknown[] };
  readonly holdLock?: { readonly resourceId: string } | undefined;
}): { pageId: string; text: string; markdown: boolean }[] {
  const out: { pageId: string; text: string; markdown: boolean }[] = [];
  const pageOf = (o: Obj): string | null =>
    isObj(o.page) && typeof o.page.id === 'string' ? o.page.id : (spec.holdLock?.resourceId ?? null);
  const op = isObj(spec.proposal.operation) ? spec.proposal.operation : null;
  if (op && typeof op.markdown === 'string') {
    const id = pageOf(op);
    if (id) out.push({ pageId: id, text: op.markdown, markdown: true });
  }
  for (const o of [...(op ? [op] : []), ...(spec.proposal.operations ?? []).filter(isObj)]) {
    const id = pageOf(o);
    if (!id || !Array.isArray(o.textChanges)) continue;
    for (const c of o.textChanges.filter(isObj)) {
      const after = typeof c.after === 'string' ? c.after : '';
      const added = isObj(c.added) ? c.added : null;
      const t =
        added && typeof added.start === 'number' && typeof added.end === 'number'
          ? after.slice(added.start, added.end)
          : '';
      // The whole sentence it lands in, so a phrase split by the edit is still seen.
      if (t.trim() !== '')
        out.push({ pageId: typeof c.pageId === 'string' ? c.pageId : id, text: after, markdown: false });
    }
  }
  return out;
}

export function canonLint(d: LintDeps) {
  return async (
    projectId: string,
    tool: string,
    spec: Parameters<typeof newTexts>[0],
  ): Promise<{ mode: 'warn' | 'refuse'; findings: Obj[] } | null> => {
    const mode = d.mode();
    if (mode === 'off' || EXEMPT.has(tool)) return null;
    const texts = newTexts(spec);
    if (texts.length === 0) return null;
    let w;
    try {
      // I1.2 (ADR 0097): the sweeps' cached world (their generation), never a build per write.
      w = await d.inconsistencies.withGeneration(projectId, (g) => g.w);
    } catch {
      return null; // no approved consistency rules: no current-canon scope to lint against
    }
    const headings =
      patternListSafe(d.headingPatterns()) ??
      patternListSafe(JSON.stringify(DEFAULT_CLEANUP_HEADING_PATTERNS))!;
    const phrases =
      patternListSafe(d.phrasePatterns()) ??
      patternListSafe(JSON.stringify(DEFAULT_CLEANUP_PHRASE_PATTERNS))!;
    const map = parseEraMapSafe(d.eraMap()) ?? parseEraMapSafe(DEFAULT_LEGACY_ERA_MAP)!;
    const read = pageUnits(d.db, 'indexed');
    const findings: Obj[] = [];
    for (const t of texts) {
      if (!d.inconsistencies.inCurrentCanon(w, t.pageId)) continue;
      const units = read(projectId, t.pageId);
      const had = new Set(
        units.flatMap((u) => (u.unit === 'heading' ? [u.text] : passageSentences(u.text))).map(normHash),
      );
      for (const line of t.text.split(/\n+/u)) {
        const h = t.markdown ? /^\s{0,3}#{1,6}\s+(.+?)\s*#*\s*$/u.exec(line) : null;
        if (h) {
          const heading = h[1]!;
          const re = headings.find((r) => r.test(heading));
          if (re && !had.has(normHash(heading)))
            findings.push({ page: t.pageId, kind: 'heading', text: clip(heading, 200), matched: re.source });
          continue;
        }
        for (const s of passageSentences(line.replace(/^\s*(?:[-*+]|\d+\.)\s+/u, ''))) {
          if (had.has(normHash(s))) continue;
          const re = phrases.find((r) => new RegExp(r.source, r.flags.replace('g', '')).test(s));
          const legacy = findLegacyDates(s, map);
          if (re) findings.push({ page: t.pageId, kind: 'phrase', text: clip(s, 300), matched: re.source });
          else if (legacy.length > 0)
            findings.push({
              page: t.pageId,
              kind: 'legacy_date',
              text: clip(s, 300),
              matched: legacy[0]!.text,
            });
        }
      }
      if (findings.length >= 20) break;
    }
    return findings.length > 0 ? { mode, findings: findings.slice(0, 20) } : null;
  };
}
