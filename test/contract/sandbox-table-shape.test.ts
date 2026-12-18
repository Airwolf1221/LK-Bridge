/**
 * The owner's run of assumptions-r4 (20 November 2026): Y2 failed before testing anything ("Invalid params for
 * replaceDocumentBlocks: body.blocks.2: Invalid input"): its table was built with `rows` and `cells` arrays. The
 * registry refuses that malformed shape, and accepts the shape Y2 now sends (test/contract/y2-blocks.ts, assumptions-r3
 * X2's: `tableRow` and `tableCell` children). Keeps the sandbox case from drifting again. (W7a.5, ADR 0145: the write
 * through the job engine went with it.)
 */
import { describe, expect, it } from 'vitest';
import { operationInputSchema } from '../../src/lk/registry.js';
import { y2Blocks } from './y2-blocks.js';

const page = 'article00001';
let n = 0;
/** A block id of the client's own (W7a.5: the engine's `mintClientId` went with it). */
const mintClientId = (): string => `blk${String(++n).padStart(9, '0')}`;

/** The table as Y2 first built it: `rows` and `cells` (what LegendKeeper's schema does not have). */
function malformed(pageId: string): Record<string, unknown>[] {
  const blocks = y2Blocks(pageId, () => mintClientId());
  blocks[2] = {
    id: mintClientId(),
    kind: 'table',
    rows: [
      {
        id: mintClientId(),
        cells: [
          {
            id: mintClientId(),
            children: [{ id: mintClientId(), kind: 'paragraph', content: [{ text: 'in a cell' }] }],
          },
        ],
      },
    ],
  };
  return blocks;
}

describe('contract: the sandbox check Y2’s table shape (assumptions-r4)', () => {
  it('the registry refuses `rows` and `cells` at body.blocks.2, and takes `tableRow` and `tableCell` children', () => {
    const schema = operationInputSchema('replaceDocumentBlocks');
    const path = { resourceId: page, documentId: 'd1' };
    const bad = schema.safeParse({ path, body: { blocks: malformed(page) }, ifMatch: 'v1' });
    expect(bad.success).toBe(false);
    expect(bad.error!.issues.some((i) => i.path.join('.').startsWith('body.blocks.2'))).toBe(true);
    const good = schema.safeParse({
      path,
      body: { blocks: y2Blocks(page, () => mintClientId()) },
      ifMatch: 'v1',
    });
    expect(good.success, JSON.stringify(good.error?.issues.slice(0, 3))).toBe(true);
  });
});
