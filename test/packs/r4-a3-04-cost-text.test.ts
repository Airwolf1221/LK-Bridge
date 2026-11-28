/**
 * R4 A3-04: the pack tools' descriptions state the costs the measurements pin (test/packs/costs.test.ts,
 * owner-costs.test.ts, split.test.ts's COSTS, rename.test.ts; ADR 0081 D3 for delete_document), Revert's pre-images
 * included. A cost change measured there is a change to state here: R4 B14 (ADR 0081 amendment 3) made them cheaper
 * (one read of a page's rows serves its row writes' pre-images), so the figures from F12 to B14 must be gone.
 */
import { describe, expect, it } from 'vitest';
import { DEFAULT_TOOLS_SETTINGS } from '../../src/config/index.js';
import { createBridgeTools } from '../../src/mcp/tools/index.js';
import type { ToolDeps } from '../../src/mcp/tools/index.js';

const tools = createBridgeTools({ settings: DEFAULT_TOOLS_SETTINGS } as unknown as ToolDeps, {
  exposePerOpTools: false,
});
const cost = (name: string) => {
  const d = tools.find((t) => t.name === name)!.description;
  return d.slice(d.lastIndexOf('Cost'));
};

describe('the pack tools’ stated costs (R4 A3-04)', () => {
  it('are the pinned figures', () => {
    expect(cost('arkona_create_character')).toMatch(
      /about 20 reads and 19 writes for a compact character.*about 57 and 46 for a Core with a Biography and a Relationship, about 29 and 16 for an Art page with one image/,
    );
    expect(cost('arkona_create_owner')).toMatch(
      /about 20 reads and 13 writes for a Working page.*about 18 and 13 for an Authoritative one; with promoteNation 8 reads to plan, the job about 31 and 16/,
    );
    expect(cost('arkona_create_relationship')).toMatch(
      /about 14 reads to plan; the job about 40 reads and 15 writes/,
    );
    expect(cost('arkona_add_character_art')).toMatch(
      /about 29 reads and 17 writes when it makes the Art page with one image.*11 reads and 3 writes/,
    );
    expect(cost('arkona_rename')).toMatch(/27 requests to plan .* its job 185 requests and 46 writes/);
    expect(cost('arkona_rename')).toMatch(
      /A culture with six characters: 13 reads to plan; its job 95 requests and 20 writes/,
    );
    expect(cost('arkona_split_owner')).toMatch(
      /26 requests to plan .* a job of 248 requests \(89 writes\).* 12 to plan, then 84 \(22 writes\)/,
    );
    expect(cost('delete_document')).toMatch(/about 7 reads and 1 write/);
  });

  it('name none of the figures from F12 to R4 B14', () => {
    for (const name of [
      'arkona_create_character',
      'arkona_create_owner',
      'arkona_create_relationship',
      'arkona_add_character_art',
      'arkona_rename',
      'arkona_split_owner',
    ])
      expect(cost(name), name).not.toMatch(
        /about 35 reads|about 88 and 46|about 37 and 16|about 37 reads|about 29 reads and 13|about 27 and 13|about 40 and 16|about 48 reads|194 requests|96 requests|298 requests|then 97 /,
      );
  });
});
