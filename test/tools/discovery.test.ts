/**
 * Operation discovery when the low-level tools are hidden (ADR 0033): close suggestions for an unknown operation id
 * (edit distance and a small synonym map), a hint that names the low-level tools only when the caller can see them, the
 * bridge guide's generated Operations section (every registry operation), and the same suggestions from lk_api_batch.
 * W7a.2 (ADR 0145): the low-level tools and the bridge guide are gone; the suggestions stay (UNKNOWN_OPERATION).
 */
import { describe, expect, it } from 'vitest';
import { operations } from '../../src/lk/index.js';
import { suggestOperations } from '../../src/mcp/tools/schemas.js';

const ids = operations.map((o) => o.operationId);

describe('suggestions', () => {
  it('appendDocumentBlocks → insertBlock first, with replaceDocumentBlocks and getDocumentBlocks among at most 5', () => {
    const s = suggestOperations('appendDocumentBlocks', ids);
    expect(s).toHaveLength(5);
    expect(s[0]).toBe('insertBlock');
    expect(s).toEqual(expect.arrayContaining(['replaceDocumentBlocks', 'getDocumentBlocks']));
  });

  it('listBlocks → the list and get operations on blocks', () => {
    const s = suggestOperations('listBlocks', ids);
    expect(s).toHaveLength(5);
    expect(s).toEqual(expect.arrayContaining(['listBlockRows', 'listBlockProperties', 'getBlock']));
    expect(s).toContain('getDocumentBlocks'); // fetch/list ~ get
  });

  it('deleteDocument: case-insensitive, and the synonym remove → delete', () => {
    expect(suggestOperations('deletedocument', ids)[0]).toBe('deleteDocument');
    expect(suggestOperations('DELETEDOCUMENT', ids)[0]).toBe('deleteDocument');
    expect(suggestOperations('removeDocument', ids)[0]).toBe('deleteDocument');
    expect(suggestOperations('deleteDocuments', ids)[0]).toBe('deleteDocument');
  });

  it('the other synonyms: add/create → insert, edit/set → update, fetch → get or list; typos by edit distance', () => {
    expect(suggestOperations('addBlock', ids)[0]).toBe('insertBlock');
    expect(suggestOperations('editResource', ids)[0]).toBe('updateResource');
    expect(suggestOperations('setBlock', ids)).toContain('updateBlock');
    expect(suggestOperations('fetchDocument', ids).slice(0, 2)).toEqual(
      expect.arrayContaining(['getDocument', 'listDocuments']),
    );
    expect(suggestOperations('getDocumnt', ids)[0]).toBe('getDocument');
    expect(suggestOperations('GETDOCUMENTBLOCK', ids)).toContain('getDocumentBlocks');
  });
});
