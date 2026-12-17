// @vitest-environment jsdom
/**
 * v2 C2c (ADR 0035) on the dashboard: a lifecycle tool's proposal in full (move and name, facts, tags, the note's diff,
 * the related pages) and its canon banner. (The Projects page's Lifecycle section and Canon card, and the Archive and
 * lifecycle page, went in W7a.2, ADR 0145; the Proposals page stays until W7a.5.)
 */
import { screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { baseRoutes, installApi, renderApp, useDom } from './helpers';

useDom();

describe('a lifecycle proposal', () => {
  it('shows the full plan: move and name, facts, tags, the note’s diff and the related pages', async () => {
    const op = {
      tool: 'archive_page',
      page: { id: 'harbour1', name: '[BSRC] Old Harbour' },
      pageParts: ['renamed to [BARC] Old Harbour'],
      lifecycle: {
        page: { id: 'harbour1', name: '[BSRC] Old Harbour' },
        action: 'archive_page',
        newName: '[BARC] Old Harbour',
        newParent: { id: 'archive1', name: '[INDEX] Archived' },
        facts: [{ key: 'Status', before: 'Authoritative', after: 'Archived', change: 'changed' }],
        tags: {
          before: ['CANON', 'port'],
          after: ['port', 'Archived'],
          removed: ['CANON'],
          added: ['Archived'],
        },
        note: {
          action: 'insert',
          blockId: 'b1',
          diff: '+ Archived - 2026-11-10. The author retired Old Harbour …',
        },
      },
      relatedPages: {
        pages: [
          {
            id: 'guild001',
            name: '[BSRC] Harbour Guild',
            path: 'AI REPOSITORY / Locations / Harbour Guild',
            links: ['link collection “Dependencies”'],
          },
        ],
        textSearch: [
          {
            id: 'tides001',
            name: '[BSRC] Tide Tables',
            path: 'AI REPOSITORY / Locations / Tide Tables',
            found: 'found by text search (may be incomplete)',
          },
        ],
        freshness:
          'link index as of 2026-11-10T01:15:00.000Z (the last complete sweep), with the bridge’s own writes since',
        note: 'never edited',
      },
    };
    installApi({
      ...baseRoutes(),
      'GET /proposals': { proposals: [] },
      'GET /proposals/prop_l': {
        proposal: {
          id: 'prop_l',
          principalId: 'pat_abc',
          principalLabel: 'Claude',
          profile: 'Scribe',
          title: 'archive_page',
          summary: 'archive_page: [BSRC] Old Harbour → [BARC] Old Harbour',
          state: 'pending',
          createdAt: Date.now(),
          updatedAt: Date.now(),
          expiresAt: Date.now() + 86_400_000,
          decidedAt: null,
          rejectReason: null,
          jobId: null,
          conflict: null,
          error: null,
          opCount: 7,
          requiresCanonicalApproval: true,
          canonicalApprovedBy: null,
          canonicalApprovedAt: null,
          pages: [],
          ops: [],
          operations: [op],
          pageSummary: [],
          canonical: { reason: 'archive_page changes a page’s lifecycle state', changes: [] },
        },
      },
    });
    renderApp('/ui/proposals?id=prop_l');
    const plan = await screen.findByRole('region', { name: 'Lifecycle change' });
    expect(plan).toHaveTextContent('[BSRC] Old Harbour becomes [BARC] Old Harbour under [INDEX] Archived');
    expect(within(plan).getByRole('table', { name: 'Lifecycle facts before and after' })).toHaveTextContent(
      'Archived',
    );
    expect(plan).toHaveTextContent('removed CANON');
    expect(within(plan).getByLabelText('The archive note')).toHaveTextContent('+ Archived - 2026-11-10');
    const rel = within(plan).getByRole('group', { name: 'Related pages' });
    expect(rel).toHaveTextContent('Harbour Guild — link collection “Dependencies”');
    expect(rel).toHaveTextContent('found by text search (may be incomplete)');
    expect(rel).toHaveTextContent('link index as of');
  });
});

describe('the canon banner of a lifecycle proposal (v3 F3d, ADR 0053)', () => {
  const promote = (tags: { before: string[]; after: string[]; removed: string[]; added: string[] }) => ({
    tool: 'promote_page',
    page: { id: 'skyferr1', name: '[BWRK] Sky Ferry' },
    pageParts: ['renamed to [BSRC] Sky Ferry'],
    lifecycle: {
      page: { id: 'skyferr1', name: '[BWRK] Sky Ferry' },
      action: 'promote_page',
      newName: '[BSRC] Sky Ferry',
      newParent: { id: 'locs0001', name: '[INDEX] Locations' },
      facts: [
        { key: 'Status', before: 'Working', after: 'Authoritative', change: 'changed' },
        { key: 'Last Major Revision', before: '2026-11-01', after: '2026-11-17', change: 'changed' },
      ],
      tags,
    },
  });
  const proposalWith = (op: Record<string, unknown>) => ({
    proposal: {
      id: 'prop_p',
      principalId: 'pat_abc',
      principalLabel: 'Claude',
      profile: 'Scribe',
      title: 'promote_page',
      summary: 'promote_page: [BWRK] Sky Ferry → [BSRC] Sky Ferry',
      state: 'pending',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      expiresAt: Date.now() + 86_400_000,
      decidedAt: null,
      rejectReason: null,
      jobId: null,
      conflict: null,
      error: null,
      opCount: 6,
      requiresCanonicalApproval: true,
      canonicalApprovedBy: null,
      canonicalApprovedAt: null,
      pages: [],
      ops: [],
      operations: [op],
      pageSummary: [],
      canonical: {
        reason: 'promote_page changes a page’s lifecycle state',
        changes: [
          { lifecycle: 'promote_page', pages: [{ id: 'skyferr1', to: 'authoritative' }] },
          {
            lifecycle: 'status',
            page: '[BWRK] Sky Ferry',
            resourceId: 'skyferr1',
            text: 'Status would be set to Authoritative',
          },
        ],
      },
    },
  });

  it('says the lifecycle change in words, never as raw JSON', async () => {
    installApi({
      ...baseRoutes(),
      'GET /proposals': { proposals: [] },
      'GET /proposals/prop_p': proposalWith(
        promote({ before: ['Working'], after: ['CANON'], removed: ['Working'], added: ['CANON'] }),
      ),
    });
    renderApp('/ui/proposals?id=prop_p');
    const banner = await screen.findByRole('alert', { name: 'Protected canon' });
    expect(banner).toHaveTextContent(
      'Promote: Status would be set to Authoritative; name [BWRK] → [BSRC]; tags Working → CANON',
    );
    expect(banner).not.toHaveTextContent('{"lifecycle"');
  });

  it('on a project where the lifecycle tag leads, says which tag comes first', async () => {
    installApi({
      ...baseRoutes(),
      'GET /proposals': { proposals: [] },
      'GET /proposals/prop_p': proposalWith(
        promote({
          before: ['Working', 'Culture', 'Language'],
          after: ['AU', 'Culture', 'Language'],
          removed: ['Working'],
          added: ['AU'],
        }),
      ),
    });
    renderApp('/ui/proposals?id=prop_p');
    const banner = await screen.findByRole('alert', { name: 'Protected canon' });
    expect(banner).toHaveTextContent('tags Working → AU (AU first)');
  });
});
