import { pageUnits } from '../appraisal/fts.js';
import { tableDocumentIds } from './parts.js';
import { deepText, type TextUnit } from '../appraisal/extract.js';
import type { Appraisal } from '../appraisal/service.js';
import type { OverlayPage } from '../appraisal/overlay.js';
import { sha1 } from '../audits/model.js';
import { AuditError } from '../audits/errors.js';
import type { StoredDraft } from '../audits/store.js';
import type { Calendar } from '../calendar/index.js';
import { dateShapedStarts, readScan } from '../consistency/dates.js';
import { isNonCurrent, SENTENCE_BREAK } from '../consistency/extract.js';
import { lifecycleFrom } from '../lifecycle/settings.js';
import { Slicer } from '../observability/slices.js';
import { contentWords, eventScore, WordWeights } from './event-words.js';
import { blocksOfPiece } from './migration-map.js';
import { proseScope, type ProseDeps } from './prose.js';
import { findTable } from './table.js';
import { explicitPhrase, relativeAnchor, unknownSlot, dateField } from './undated-phrases.js';

export type ScanDeps = Pick<
  ProseDeps,
  'db' | 'piece' | 'chronology' | 'projectSettings' | 'nonCurrentMarkers' | 'now'
> &
  Pick<Appraisal, 'reader'>;
export const kinds = ['undated_explicit', 'undated_relative', 'undated_agent'] as const;
export type Kind = (typeof kinds)[number];
export interface Report {
  page: string;
  block?: string | undefined;
  field?: string | undefined;
  quote: string;
  note?: string | undefined;
}
export interface Submission {
  key: string;
  actor: string;
  quote: string;
  note: string | null;
}

/** Preserve exact offsets and terminal punctuation while sharing the consistency sentence boundaries. */
function* sentences(text: string) {
  let from = 0;
  for (const m of text.matchAll(new RegExp(SENTENCE_BREAK.source, 'gu'))) {
    const end = m.index + m[0].trimEnd().length;
    yield { text: text.slice(from, end).trim(), from, end };
    from = m.index + m[0].length;
  }
  yield { text: text.slice(from).trim(), from, end: text.length };
}

/** Anchor even a longer quotation at its first word in the original unit. */
function quotedHere(part: string, from: number, end: number, quote: string) {
  const leading = quote.length - quote.trimStart().length;
  const match = part.indexOf(quote, Math.max(0, from - leading));
  return match >= 0 && match + leading >= from && match + leading < end;
}

interface Mention {
  sentence: string;
  date: string;
  documentId: string | null;
  blockId: string | null;
  at: number;
}
interface ContextRow {
  rowId: string;
  pageId: string;
  documentId: string;
  age: string;
  description: string;
  date: string;
}
interface Candidate {
  draft: StoredDraft;
  at: number;
  mentions: Mention[];
  sentence: string;
}
const normalise = (s: string) => s.normalize('NFKC').toLowerCase().replace(/\s+/gu, ' ').trim();

export async function scanSnapshot(
  d: ScanDeps,
  project: string,
  cal: Calendar,
  saved: Submission[],
  reports: readonly Report[],
  actor: string,
) {
  const { reader, state } = await d.reader(project);
  const config = d.chronology.config(project);
  const scope = proseScope(
    reader,
    state.rootId,
    config,
    lifecycleFrom(d.projectSettings(project)),
    d.nonCurrentMarkers(project),
  );
  const unitsOf = pageUnits(d.db, 'source');
  const weights = new WordWeights();
  const rows: ContextRow[] = [];
  const chronology = config.resourceId ? reader.page(config.resourceId) : null;
  if (chronology)
    // v3 F15 (ADR 0090): every part's table.
    for (const age of config.ages)
      for (const tableId of tableDocumentIds(age)) {
        const doc = chronology.documents.find((doc) => doc.id === tableId);
        if (!doc) continue;
        const blocks = blocksOfPiece(await d.piece(doc.sha256));
        if (!blocks) throw new AuditError('MISSING_PIECE', 'The snapshot age table could not be read.');
        const { event, date, kcy } = config.columns;
        const found = findTable(blocks, { event, date, kcy });
        if (!found) continue;
        for (const row of found.table.rows) {
          const cell = row.cells[found.columns.event];
          const description = cell ? deepText(cell.block) : '';
          if (!row.id || isNonCurrent(description, scope.markers, { row: true })) continue;
          rows.push({
            rowId: row.id,
            pageId: chronology.id,
            documentId: doc.id,
            age: age.name,
            description,
            date: row.cells[found.columns.date]?.text ?? '',
          });
        }
      }
  const byRow = new Map(rows.map((r) => [JSON.stringify([r.documentId, r.rowId]), r]));
  const submissions = new Map<string, Submission[]>();
  for (const s of saved) {
    const l = submissions.get(s.key) ?? [];
    l.push(s);
    submissions.set(s.key, l);
  }
  const accepted = reports.map(() => new Set<string>());
  const requests = reports.map((report, index) => ({ report, index }));
  const candidates = new Map<string, Candidate>();
  const slicer = new Slicer();
  for (const page of reader.all()) {
    if (slicer.due()) await slicer.turn();
    if (page.kind === 'root') continue;
    const units = unitsOf(project, page.id);
    const exclusion = scope.pageExclusion(page, units);
    if (exclusion && exclusion !== 'chronology page') continue;
    const pageRequests = requests.filter(({ report }) => report.page === page.id);
    const mentions: Mention[] = [];
    let at = 0;
    for (const u of units) {
      if (scope.unitExclusion(u)) continue;
      const row =
        exclusion === 'chronology page' ? byRow.get(JSON.stringify([u.documentId, u.blockId])) : undefined;
      if (exclusion && !row) continue;
      if (row && !unknownSlot(row.date)) {
        const date = readScan(cal, row.date, config.style.date);
        if (date?.ok)
          mentions.push({
            at,
            sentence: row.description,
            date: date.reading.text,
            documentId: u.documentId,
            blockId: u.blockId,
          });
        at += row.description.length + row.date.length + 1;
        continue;
      }
      const parts = row ? [row.description] : (u.sourceParts ?? [u.text]);
      weights.add(contentWords(u.text, cal));
      for (const part of parts)
        for (const span of row ? [{ text: part, from: 0, end: part.length }] : sentences(part)) {
          const sentence = span.text;
          if (slicer.due()) await slicer.turn();
          const start = at;
          at += sentence.length + 1;
          let dated = false;
          let end = -1;
          for (const offset of dateShapedStarts(cal, sentence)) {
            if (offset < end) continue;
            const read = readScan(cal, sentence.slice(offset), config.style.date);
            if (!read?.ok) continue;
            end = offset + read.reading.text.length;
            dated = true;
            mentions.push({
              sentence,
              date: read.reading.text,
              documentId: u.documentId,
              blockId: u.blockId,
              at: start + offset,
            });
          }
          if (dated) continue;
          const slot =
            row?.date ??
            (u.unit === 'fact' && dateField(u.field) && (!part.trim() || unknownSlot(part))
              ? part
              : undefined);
          const phrase = explicitPhrase(sentence);
          const explicit = slot ?? phrase?.quote;
          const relative = relativeAnchor(sentence);
          if (explicit === undefined && !relative && !pageRequests.length && !submissions.size) continue;
          const key = eventKey(page, u, sentence);
          const matchesQuote = (quote: string) =>
            quotedHere(part, span.from, span.end, quote) || (!!row && row.date === quote);
          const existing = (submissions.get(key) ?? []).filter((s) => matchesQuote(s.quote));
          for (const { report: r, index: i } of pageRequests) {
            if (
              (r.block ? r.block !== u.blockId : r.field !== u.field || u.unit !== 'fact') ||
              !matchesQuote(r.quote)
            )
              continue;
            accepted[i]!.add(key);
            const prior = existing.findIndex((s) => s.actor === actor && s.quote === r.quote);
            const submission = { key, actor, quote: r.quote, note: r.note ?? null };
            if (prior < 0) existing.push(submission);
            else existing[prior] = submission;
          }
          if (!existing.length && explicit === undefined && !relative) continue;
          const kind: Kind = existing.length
            ? 'undated_agent'
            : explicit !== undefined
              ? 'undated_explicit'
              : 'undated_relative';
          const quote = existing[0]?.quote ?? explicit ?? relative;
          const draft: StoredDraft = {
            fingerprint: key,
            code: kind,
            category: 'undated_events',
            severity: 'info',
            pageId: page.id,
            pageName: page.rawName,
            pagePath: reader.pathText(page.id),
            documentId: u.documentId,
            blockId: u.blockId,
            message: sentence || `${u.field} is empty.`,
            evidence: {
              sentence,
              quote,
              section: row?.age ?? u.section,
              field: u.field,
              submissions: existing,
              ...(phrase ? { dateWord: phrase.dateWord, statusPhrase: phrase.statusPhrase } : {}),
              ...(relative ? { anchor: relative } : {}),
              ...(row ? { rowId: row.rowId } : {}),
              ...(slot !== undefined ? { dateSlot: slot } : {}),
            },
            source: {
              kind: 'snapshot',
              snapshotId: page.sourceSnapshotId,
              baseSnapshotId: state.baseSnapshotId,
              takenAt: page.sourceTakenAt,
              ageMs: Math.max(0, d.now() - page.sourceTakenAt),
            },
            fix: null,
          };
          candidates.set(key, { draft, sentence, at: start, mentions });
        }
    }
  }
  const keys = accepted.map((matches, i) => {
    if (matches.size !== 1)
      throw new AuditError(
        'QUOTE_REFUSED',
        `Report ${i + 1}: the quote must identify one undated sentence in that snapshot block or field.`,
      );
    return [...matches][0]!;
  });
  const indexed = rows.map((row) => ({ row, words: contentWords(row.description, cal) }));
  const drafts: StoredDraft[] = [];
  for (const { draft, sentence, at, mentions } of candidates.values()) {
    if (slicer.due()) await slicer.turn();
    const words = contentWords(sentence, cal);
    const chronologyRows = indexed
      .filter(({ row }) => row.rowId !== draft.evidence.rowId)
      .map(({ row, words: tokens }) => ({ row, score: eventScore(words, tokens, weights) }))
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score || a.row.rowId.localeCompare(b.row.rowId))
      .slice(0, 3)
      .map((x) => x.row);
    const nearby = [...mentions]
      .sort((a, b) => Math.abs(a.at - at) - Math.abs(b.at - at))
      .slice(0, 3)
      .map((m) => ({ sentence: m.sentence, date: m.date, documentId: m.documentId, blockId: m.blockId }));
    drafts.push({ ...draft, evidence: { ...draft.evidence, nearby, chronologyRows } });
  }
  return {
    drafts,
    keys,
    snapshot: state.newestSnapshotId,
    base: state.baseSnapshotId,
    changes: state.changes,
  };
}

function eventKey(page: OverlayPage, u: TextUnit, sentence: string) {
  return sha1(
    JSON.stringify(['undated_events', page.id, u.documentId, u.blockId ?? u.field, normalise(sentence)]),
  );
}
