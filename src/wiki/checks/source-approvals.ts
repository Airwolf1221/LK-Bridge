import { createHash } from 'node:crypto';
import type { BlockContent } from '../content.js';
import { WikiError, type WikiStore } from '../store.js';
import { canonPatternVersion, checkCanonDocuments, DEFAULT_CANON, reviewableSourceTopic } from './canon.js';
import { Findings, type FindingRow } from './findings.js';

interface Evidence {
  block: string;
  text: string;
  note: string;
}

function evidence(details: Record<string, unknown> | undefined): Evidence[] {
  const rows: unknown = details?.found;
  return Array.isArray(rows)
    ? rows.filter((row: unknown): row is Evidence => {
        if (!row || typeof row !== 'object') return false;
        const value = row as Record<string, unknown>;
        return (
          typeof value.block === 'string' && typeof value.text === 'string' && typeof value.note === 'string'
        );
      })
    : [];
}

interface Passage {
  block: string;
  blockId: number;
  blockVersion: number;
  document: string;
  documentId: number;
  documentVersion: number;
  sentence: string;
  phrase: string;
  index: number;
  patterns: string;
  version: string;
}

function passages(store: WikiStore, wiki: number, finding: string): Passage[] {
  const row = new Findings(store).finding(finding);
  if (row.wiki_id !== wiki) throw new WikiError('NOT_FOUND', `No finding ${finding} in this wiki.`);
  if (row.state !== 'open' || row.kind !== 'prose' || row.entity_id === null || row.item_kind !== null)
    return [];
  const details = JSON.parse(row.details) as Record<string, unknown>;
  const document = details.document;
  if (
    details.check !== 'design-history' ||
    typeof document !== 'string' ||
    row.key !== `prose:${document}:design-history`
  )
    return [];
  const doc = store.document(document);
  if (doc.wiki_id !== wiki || doc.deleted || doc.entity_id !== row.entity_id) return [];
  const current = checkCanonDocuments(store, wiki, [row.entity_id]).found.find((f) => f.key === row.key);
  const currentHits = evidence(current?.details);
  const patterns = (store.canon ?? DEFAULT_CANON).phrases();
  const patternVersion = canonPatternVersion(patterns);
  const seen = new Set<string>();
  const candidates: Passage[] = [];
  for (const hit of evidence(details)) {
    if (
      hit.note === 'heading' ||
      !currentHits.some((h) => h.block === hit.block && h.text === hit.text && h.note === hit.note)
    )
      continue;
    const block = store.block(hit.block);
    const content = JSON.parse(block.content) as BlockContent;
    if (
      block.document_id !== doc.id ||
      block.deleted ||
      (content.type !== 'paragraph' && content.type !== 'list') ||
      content.frames?.some((frame) => frame.kind === 'quote')
    )
      continue;
    const topic = reviewableSourceTopic(block.text, hit.text, hit.note, patterns);
    if (!topic) continue;
    const version = createHash('sha256')
      .update(
        JSON.stringify([
          wiki,
          row.uid,
          row.details,
          doc.uid,
          doc.version,
          block.uid,
          block.version,
          hit.text,
          hit.note,
          topic.index,
          patternVersion,
        ]),
      )
      .digest('hex');
    if (seen.has(version)) continue;
    seen.add(version);
    candidates.push({
      block: block.uid,
      blockId: block.id,
      blockVersion: block.version,
      document: doc.uid,
      documentId: doc.id,
      documentVersion: doc.version,
      sentence: hit.text,
      phrase: hit.note,
      index: topic.index,
      patterns: patternVersion,
      version,
    });
  }
  return candidates;
}

export function inspectSourceApprovals(store: WikiStore, wiki: number, finding: string) {
  return passages(store, wiki, finding).map(({ block, document, sentence, phrase, version }) => ({
    block,
    document,
    sentence,
    phrase,
    version,
  }));
}

/** Refresh only this document's design-history finding. The owner decides one passage, never the whole finding. */
function reconcileDocument(store: WikiStore, wiki: number, documentId: number, reason: string): void {
  const doc = store.document(documentId);
  if (doc.wiki_id !== wiki || doc.deleted || doc.entity_id === null) return;
  const key = `prose:${doc.uid}:design-history`;
  const found = checkCanonDocuments(store, wiki, [doc.entity_id]).found.filter((f) => f.key === key);
  const findings = new Findings(store);
  if (found.length) {
    findings.reconcile(wiki, null, { kinds: [], items: new Set() }, found);
  } else {
    const row = store.db
      .prepare<[number, string], FindingRow>(
        "SELECT * FROM findings WHERE wiki_id=? AND key=? AND state='open'",
      )
      .get(wiki, key);
    if (row) findings.resolveNotFound([row], new Set(), reason);
  }
}

/** Called by the owner dashboard only, with the verified account from the admin guard. */
export function approveSourcePassage(
  store: WikiStore,
  wiki: number,
  finding: string,
  version: string,
  actor: string,
  reason: string,
): void {
  store.db.transaction(() => {
    const p = passages(store, wiki, finding).find((candidate) => candidate.version === version);
    if (!p)
      throw new WikiError(
        'CONFLICT',
        'This reference has changed or is no longer eligible. Inspect the finding again.',
      );
    store.db
      .prepare(
        `INSERT INTO source_boundary_approvals
      (wiki_id, document_id, block_id, document_version, block_version, sentence, phrase, phrase_start, patterns, approved_by, approved_at, reason)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        wiki,
        p.documentId,
        p.blockId,
        p.documentVersion,
        p.blockVersion,
        p.sentence,
        p.phrase,
        p.index,
        p.patterns,
        actor,
        store.now(),
        reason,
      );
    reconcileDocument(store, wiki, p.documentId, 'Owner approved the exact source-boundary reference.');
  })();
}

interface ApprovalRow {
  id: number;
  document: string;
  block: string;
  sentence: string;
  phrase: string;
  reason: string;
  approvedBy: string;
  approvedAt: number;
  active: number;
}

export function listSourceApprovals(store: WikiStore, wiki: number) {
  const patterns = canonPatternVersion((store.canon ?? DEFAULT_CANON).phrases());
  return store.db
    .prepare<[string, number], ApprovalRow>(
      `SELECT a.id,d.uid AS document,b.uid AS block,a.sentence,a.phrase,a.reason,a.approved_by AS approvedBy,a.approved_at AS approvedAt,
       (d.deleted=0 AND b.deleted=0 AND b.document_id=d.id AND d.version=a.document_version AND b.version=a.block_version AND a.patterns=?) AS active
     FROM source_boundary_approvals a JOIN documents d ON d.id=a.document_id JOIN blocks b ON b.id=a.block_id
     WHERE a.wiki_id=? AND a.revoked_at IS NULL ORDER BY a.id DESC`,
    )
    .all(patterns, wiki)
    .map((row) => ({ ...row, active: Boolean(row.active) }));
}

export function revokeSourcePassage(
  store: WikiStore,
  wiki: number,
  id: number,
  actor: string,
  reason: string,
): void {
  store.db.transaction(() => {
    const row = store.db
      .prepare<[number, number], { document_id: number; revoked_at: number | null }>(
        'SELECT document_id, revoked_at FROM source_boundary_approvals WHERE wiki_id=? AND id=?',
      )
      .get(wiki, id);
    if (!row) throw new WikiError('NOT_FOUND', 'No source-boundary approval in this wiki.');
    if (row.revoked_at !== null)
      throw new WikiError('CONFLICT', 'This source-boundary approval has already been revoked.');
    store.db
      .prepare(
        'UPDATE source_boundary_approvals SET revoked_by=?, revoked_at=?, revoke_reason=? WHERE wiki_id=? AND id=?',
      )
      .run(actor, store.now(), reason, wiki, id);
    reconcileDocument(store, wiki, row.document_id, 'Owner revoked a source-boundary approval.');
  })();
}
