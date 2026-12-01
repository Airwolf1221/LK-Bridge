import type { Db } from '../db/open.js';
import { DEFAULT_PROGRESSION_SETTINGS, type ToolsSettings } from '../config/tools.js';
import { stateHash } from '../jobs/sidebar-state.js';
import type { JobOrigin, OpParams } from '../jobs/types.js';

export function isHiddenDocument(
  name: unknown,
  hiddenName: string = DEFAULT_PROGRESSION_SETTINGS.hiddenDocumentName,
): boolean {
  return typeof name === 'string' && (name === hiddenName || name.startsWith(`${hiddenName} - `));
}

export function hiddenDocument(settings: ToolsSettings, name: unknown): boolean {
  return isHiddenDocument(name, settings.progression?.hiddenDocumentName);
}

/** Metadata safe to list in retrieval results, including for a hidden document. */
export function documentMetadata(
  settings: ToolsSettings,
  docs: readonly { id: unknown; name: unknown; type: unknown }[],
) {
  return docs.map(({ id, name, type }) => ({
    id,
    name,
    type,
    ...(hiddenDocument(settings, name) ? { hidden: true as const } : {}),
  }));
}

/** Discard derived text when the visibility rule changes. Snapshot pieces remain intact. */
export function invalidateTextIndexForVisibility(db: Db, name: string, now: number): void {
  const key = 'retrieval.hidden_document_name';
  db.transaction(() => {
    const prior = db.prepare('SELECT value FROM runtime_settings WHERE key = ?').get(key) as
      { value: string } | undefined;
    if (prior?.value === name) return;
    db.exec(`DELETE FROM appraisal_fts;
      DELETE FROM appraisal_fts_rows;
      DELETE FROM appraisal_refs;
      DELETE FROM appraisal_images;
      DELETE FROM appraisal_index_state;
      DELETE FROM consistency_index_state;`);
    db.prepare(
      `INSERT INTO runtime_settings (key, value, updated_at, updated_by) VALUES (?, ?, ?, 'system')
       ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    ).run(key, name, now);
  })();
}

type Obj = Record<string, unknown>;
export type ReadProtection = (
  origin: JobOrigin,
  operation: string,
  params: OpParams,
  read: (operation: string, params: OpParams) => Promise<unknown>,
) => Promise<unknown>;

function object(value: unknown): Obj | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Obj) : undefined;
}

function hiddenMetadata(doc: Obj) {
  return { id: doc.id, name: doc.name, type: doc.type, hidden: true };
}

/** Protects raw hub reads before their output can be stored as a job artefact. */
export function protectRawReads(hidden: (name: unknown) => boolean): ReadProtection {
  return async (origin, operation, params, read) => {
    if (origin.kind !== 'mcp' || !origin.tool?.startsWith('lk_')) return read(operation, params);
    const { resourceId, documentId } = params.path ?? {};
    if (resourceId && documentId && operation !== 'getDocument') {
      const doc = object(await read('getDocument', { path: { resourceId, documentId } }));
      if (doc && hidden(doc.name)) return hiddenMetadata(doc);
    }
    const result = await read(operation, params);
    const raw = object(result);
    if (!raw) return result;
    const document = (value: unknown) => {
      const doc = object(value);
      return doc && hidden(doc.name) ? hiddenMetadata(doc) : value;
    };
    const property = (value: unknown) => {
      const p = object(value);
      return p ? { ...p, propertyVersion: stateHash(p) } : value;
    };
    if (operation === 'getDocument') return document(raw);
    if (operation === 'getProperty') return property(raw);
    if (operation === 'listDocuments' && Array.isArray(raw.data))
      return { ...raw, data: raw.data.map(document) };
    if (operation === 'listProperties' && Array.isArray(raw.data))
      return { ...raw, data: raw.data.map(property) };
    if (operation === 'getResource')
      return {
        ...raw,
        ...(Array.isArray(raw.documents) ? { documents: raw.documents.map(document) } : {}),
        ...(Array.isArray(raw.properties) ? { properties: raw.properties.map(property) } : {}),
      };
    if (operation === 'search' && Array.isArray(raw.data))
      return {
        ...raw,
        data: raw.data.filter((hit: unknown) => {
          const doc = object(object(hit)?.document);
          return !doc || (typeof doc.name === 'string' && !hidden(doc.name));
        }),
      };
    return result;
  };
}
