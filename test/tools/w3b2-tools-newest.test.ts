/**
 * W3b.2 (ADR 0115; the owner's trial of W3b): bridge_info said `current: true` while the chat's tool schemas lacked
 * wiki_delete, wiki_findings, wiki_merge's fold option and wiki_revert's together. The bridge cannot see a chat's list,
 * only the one its connection last fetched: the report says so, and names the newest tools so a person can tell.
 */
import { describe, expect, it } from 'vitest';
import * as z from 'zod';
import type { McpToolProvider } from '../../src/mcp/server.js';
import { NEWEST_TOOLS, toolsVersionOf, versionReport } from '../../src/mcp/tools-version.js';

const tool = (name: string) =>
  ({
    name,
    description: name,
    inputSchema: z.object({}),
    handler: () => ({ content: [] }),
  }) as unknown as McpToolProvider;

describe('what bridge_info can know about the tool list', () => {
  it('names the newest tools and options the connection is shown', () => {
    const v = toolsVersionOf(
      ['wiki_delete', 'wiki_findings', 'wiki_merge', 'wiki_revert', 'search'].map(tool),
      '1.0.0',
    );
    expect(v.newest).toEqual([
      'wiki_delete',
      'wiki_findings',
      'wiki_merge’s as: "documents" (fold-in)',
      'wiki_revert’s together',
    ]);
    const r = versionReport(v, v.id);
    expect(r).toMatchObject({ lastFetched: v.id, lastFetchedIsCurrent: true, newest: v.newest });
    expect(r.knows).toMatch(/the list this connection last fetched/);
    expect(r.note).toMatch(
      /The newest tools and options are wiki_delete, wiki_findings, .*: if your tool list lacks any of them, it is older\./,
    );
  });

  it('a connection shown none of them is told of none', () => {
    const v = toolsVersionOf([tool('search')], '1.0.0');
    expect(v.newest).toBeUndefined();
    expect(versionReport(v, null)).not.toHaveProperty('newest');
    expect(NEWEST_TOOLS.map((n) => n.tool)).toContain('wiki_delete');
  });
});
