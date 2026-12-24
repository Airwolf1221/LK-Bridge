/**
 * W6.0 (ADR 0166): the LegendKeeper operations the bridge may send, set on every project client it makes (the project
 * registry's `allowedOperations`, through `createRuntime`). Anything else is refused by the governor before it is
 * queued or sent (`OPERATION_NOT_ALLOWED`). W6 replaces this list.
 *
 * - The key check and the health check: `listProjects` (which project a key belongs to), `getProject` and
 *   `listMembers` (reachable, paid, the key's role). These were the only operations the bridge still sent before W6.0.
 * - `lk_read` (src/mcp/tools/lk-read.ts): the project's pages and templates as listed, one page with its documents and
 *   properties, a page document's blocks, and search.
 * - `lk_draft` (src/mcp/tools/lk-draft.ts, W6.0b, ADR 0167): the writes that build a draft page. Only on hidden pages
 *   the bridge made itself: `callOp` refuses them anywhere else (src/lk/draft-guard.ts).
 */
export const LK_KEY_CHECK_OPERATIONS = ['listProjects', 'getProject', 'listMembers'] as const;

export const LK_READ_OPERATIONS = [
  'listResources',
  'listTemplates',
  'getResource',
  'getDocumentBlocks',
  'search',
] as const;

export const LK_DRAFT_OPERATIONS = [
  'createResource',
  'updateResource',
  'deleteResource',
  'createDocument',
  'updateDocument',
  'deleteDocument',
  'replaceDocumentBlocks',
  'insertBlock',
  'replaceBlock',
  'updateBlock',
  'moveBlock',
  'deleteBlock',
] as const;

/** Every operation a project client of the bridge may send (W6 replaces this list). */
export const LK_ALLOWED_OPERATIONS: ReadonlySet<string> = new Set<string>([
  ...LK_KEY_CHECK_OPERATIONS,
  ...LK_READ_OPERATIONS,
  ...LK_DRAFT_OPERATIONS,
]);
