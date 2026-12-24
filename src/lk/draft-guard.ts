/**
 * W6.0b (ADR 0167): the only LegendKeeper pages the bridge may write. The governor's allow-list (src/lk/allowed.ts)
 * limits which operations are sent; this limits what they are sent to. `callOp`, the bridge's one way to send an
 * operation, asks `assertDraftWrite` before anything that is not a read.
 *
 * A page the bridge makes is known by its id: LegendKeeper lets the maker of a page choose the id, and the bridge's
 * begin with a fixed word followed by sixteen random characters. LegendKeeper's own ids are random, so none of the
 * owner's pages carries it, and no list of drafts has to be kept (or could go out of date).
 */
import { randomInt } from 'node:crypto';
import { BridgeLkError } from './errors.js';

const DRAFT_PREFIX = 'lkbdraft';
const ROOT_PREFIX = 'lkbdroot';
const TAIL = 16;
const ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';
const DRAFT_ID = new RegExp(`^${DRAFT_PREFIX}[0-9a-z]{${TAIL}}$`);
const ROOT_ID = new RegExp(`^${ROOT_PREFIX}[0-9a-z]{${TAIL}}$`);

const tail = () => Array.from({ length: TAIL }, () => ALPHABET[randomInt(ALPHABET.length)]!).join('');

export const newDraftId = (): string => DRAFT_PREFIX + tail();
export const newDraftsRootId = (): string => ROOT_PREFIX + tail();
export const isDraftId = (id: unknown): id is string => typeof id === 'string' && DRAFT_ID.test(id);
export const isDraftsRootId = (id: unknown): id is string => typeof id === 'string' && ROOT_ID.test(id);

/** The fields a draft may be given once it exists: never `isHidden` or `permissions`, so nothing here can show it. */
const UPDATE_FIELDS = new Set(['name', 'tags', 'aliases']);

/** The operations whose target is the `resourceId` in their path. */
const ON_A_DRAFT = new Set([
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
]);

interface WriteParams {
  readonly path?: Record<string, string>;
  readonly query?: Record<string, unknown>;
  readonly body?: unknown;
}

function allowed(opId: string, params: WriteParams): boolean {
  const body = (params.body ?? {}) as Record<string, unknown>;
  if (opId === 'createResource') {
    if (body.isHidden !== true) return false;
    // The drafts page itself sits at the top; every draft sits directly beneath it.
    return isDraftsRootId(body.id)
      ? body.parentId === undefined
      : isDraftId(body.id) && isDraftsRootId(body.parentId);
  }
  if (!ON_A_DRAFT.has(opId) || !isDraftId(params.path?.resourceId)) return false;
  if (opId === 'updateResource') return Object.keys(body).every((k) => UPDATE_FIELDS.has(k));
  // Never what the owner may have put beneath a draft.
  if (opId === 'deleteResource') return params.query?.cascade === undefined;
  return true;
}

/** Refuses a write to anything but a draft the bridge made (or the hidden page that holds them), before it is sent. */
export function assertDraftWrite(opId: string, params: WriteParams): void {
  if (allowed(opId, params)) return;
  throw new BridgeLkError({
    message: `${opId} is refused: the bridge writes to LegendKeeper only on the hidden draft pages it made itself.`,
    code: 'NOT_A_DRAFT',
    retryable: false,
    classification: 'bridge',
    opId,
    sent: 'no',
  });
}
