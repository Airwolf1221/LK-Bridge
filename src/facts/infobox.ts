/**
 * Named key-value rows inside an infobox block (read_infobox, set_infobox_row): the groups as the tools show them, and
 * the registered checker that reads a written row back.
 */
import { rowsFrom } from './sidebar.js';
import type { RegisteredChecker } from '../jobs/internal-steps.js';
import { stableJson } from '../jobs/sidebar-state.js';

export const INFOBOX_VERIFY = 'infobox.verify';

type Block = { kind?: string; rows?: Record<string, unknown>[] };
type Path = { resourceId: string; documentId: string };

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
