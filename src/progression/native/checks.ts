import { rowsFrom } from '../../facts/sidebar.js';
import type { RegisteredChecker, DocumentChecker } from '../../jobs/internal-steps.js';
import { stableJson } from '../../jobs/sidebar-state.js';
import type { LedgerEvent } from '../core/types.js';
import { checkLedgerAppend, parseLedger, type LedgerFormat } from './ledger.js';

export const LEDGER_APPEND_CHECK = 'progression.ledger.append';
export const LEDGER_VERIFY = 'progression.ledger.verify';
export const INFOBOX_VERIFY = 'progression.infobox.verify';
export const LEDGER_ITEM = 'ledger event';

type Block = { kind?: string; rows?: Record<string, unknown>[] };
type Path = { resourceId: string; documentId: string };
type LedgerInput = { format: LedgerFormat; event: LedgerEvent };
type LedgerAppendInput = LedgerInput & { path: Path; name: string };

export const ledgerAppendChecker: RegisteredChecker = async (ctx) => {
  const { path, name, format, event } = ctx.input as LedgerAppendInput;
  const metadata = await ctx.read('listDocuments', { path: { resourceId: path.resourceId } });
  const docs =
    (metadata.body as { data?: { id?: string; name?: string; deletedAt?: unknown }[] })?.data ?? [];
  const matches = docs.filter((doc) => !doc.deletedAt && doc.name === name);
  if (matches.length !== 1 || matches[0]?.id !== path.documentId)
    return { differences: [{ path: name, expected: path.documentId, actual: matches.map((doc) => doc.id) }] };
  const r = await ctx.read('getDocumentBlocks', { path });
  const document = r.body as { version?: string; blocks?: unknown[] } | undefined;
  if (!r.exists || !document?.version || !Array.isArray(document.blocks))
    return {
      differences: [{ path: ctx.label, expected: 'versioned document blocks', actual: 'unavailable' }],
    };
  const parsed = parseLedger(format, document.blocks);
  if (parsed.issues.length)
    return {
      differences: [],
      refusal: {
        code: 'MALFORMED_LEDGER',
        message: 'The ledger contains malformed or edited entries.',
        details: { issues: parsed.issues },
      },
    };
  try {
    const decision = checkLedgerAppend(parsed.events, event);
    return {
      version: document.version,
      differences: [],
      ...(decision === 'duplicate'
        ? {
            skipped: [{ item: LEDGER_ITEM, reason: 'The same event is already present.' }],
            observed: { duplicate: parsed.events.find((e) => e.eventId === event.eventId) },
          }
        : {}),
    };
  } catch (error) {
    return { differences: [{ path: ctx.label, expected: 'valid append', actual: (error as Error).message }] };
  }
};

export const ledgerVerifier: DocumentChecker = ({ input, document, label }) => {
  const { event, format } = input as LedgerInput;
  const parsed = parseLedger(format, document.blocks);
  const matches = parsed.events.filter((entry) => entry.eventId === event.eventId);
  return {
    differences:
      parsed.issues.length || matches.length !== 1 || stableJson(matches[0]) !== stableJson(event)
        ? [
            {
              path: label,
              expected: 'one unchanged event',
              actual: parsed.issues.length ? parsed.issues : matches,
            },
          ]
        : [],
  };
};

export function infoboxGroups(
  block: Block,
): { id: unknown; title: unknown; rows: ReturnType<typeof rowsFrom> }[] {
  return (block.rows ?? [])
    .filter((group) => group.kind === 'keyValue')
    .map((group) => ({
      id: group.id,
      title: group.title,
      rows: rowsFrom(group.rows),
    }));
}

export const infoboxVerifier: RegisteredChecker = async (ctx) => {
  const { label, input } = ctx;
  const { path, propertyId, rowId, content } = input as {
    path: Path & { blockId: string };
    propertyId: string;
    rowId: string;
    content: unknown;
  };
  const r = await ctx.read('getBlock', { path });
  const b = r.body as Block | null;
  const row =
    r.exists && b?.kind === 'infobox'
      ? infoboxGroups(b)
          .find((g) => g.id === propertyId)
          ?.rows.find((row) => row.id === rowId)
      : undefined;
  return {
    differences:
      row && stableJson(row.content) === stableJson(content)
        ? []
        : [{ path: label, expected: content, actual: row?.content ?? 'row unavailable' }],
  };
};
