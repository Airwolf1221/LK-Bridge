// @vitest-environment jsdom
/**
 * v2 D3 (ADR 0041) on the dashboard: a proposal to place a staged image says which image goes where. (The Staging page
 * itself went in W7a.2, ADR 0145; the Proposals page stays until W7a.5.)
 */
import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { baseRoutes, installApi, renderApp, useDom } from './helpers';

useDom();

describe('a proposal to place a staged image', () => {
  it('says which image goes where, and that it holds no bytes', async () => {
    const op = {
      kind: 'place_image',
      stagedId: 'img_AAAAAAAAAAAAAAAA',
      assetId: 'a1',
      name: 'Shrine',
      from: ['LK-Bridge staging'],
      to: ['Characters', 'Beastkin', 'Foxians', 'Asagiri Miyabi'],
      createsFolders: ['Characters / Beastkin / Foxians / Asagiri Miyabi'],
      image: { format: 'jpeg', width: 20, height: 30, frames: 1, bytes: 1234, storedBytesVerified: true },
    };
    const p = {
      id: 'prop_img',
      principalId: 'pat_abc',
      principalLabel: 'Claude on the web',
      profile: 'Scribe',
      title: 'upload_image: place staged image “Shrine”',
      summary:
        'upload_image: place staged image “Shrine” in Characters / Beastkin / Foxians / Asagiri Miyabi',
      state: 'pending',
      createdAt: Date.now() - 60_000,
      updatedAt: Date.now() - 60_000,
      expiresAt: Date.now() + 86_400_000,
      decidedAt: null,
      rejectReason: null,
      jobId: null,
      conflict: null,
      error: null,
      opCount: 3,
      requiresCanonicalApproval: false,
      canonicalApprovedBy: null,
      canonicalApprovedAt: null,
      pages: [],
    };
    installApi({
      ...baseRoutes(),
      'GET /proposals': { proposals: [p] },
      'GET /proposals/prop_img': { proposal: { ...p, ops: [], operations: [op], pageSummary: [] } },
    });
    renderApp('/ui/proposals?id=prop_img');
    const card = await screen.findByRole('region', { name: 'Image placement' });
    expect(card).toHaveTextContent('Shrine');
    expect(card).toHaveTextContent('img_AAAAAAAAAAAAAAAA');
    expect(card).toHaveTextContent('stored bytes verified');
    expect(card).toHaveTextContent('Characters / Beastkin / Foxians / Asagiri Miyabi');
    expect(card).toHaveTextContent('creating Characters / Beastkin / Foxians / Asagiri Miyabi');
  });
});
