// @vitest-environment jsdom
/**
 * OPS1 (ADR 0111) on the dashboard: the Wiki page says the shadow sync's state in plain words, starts "Catch up now",
 * shows its progress while it runs and its result without a reload, gives the quick image summary with a link to the
 * full report, and says what to do when the wiki or the sync is off or the wiki is not imported. The Off-site copy card
 * shows the note when a copy went without its fresh database copy.
 */
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { WikiStatus } from '../../ui/src/pages/wiki';
import { baseRoutes, installApi, renderApp, useDom } from './helpers';

useDom();

const NOW = Date.now();

const status = (over: Partial<WikiStatus> = {}): WikiStatus => ({
  project: 'baisheng',
  wikiEnabled: true,
  syncEnabled: true,
  imported: true,
  blocked: null,
  summary:
    'The shadow sync is on; waiting: 4 pages from 2 change snapshots not yet caught up and 3 missing images.',
  lastRun: {
    kind: 'change',
    label: 'a re-import after a change snapshot',
    startedAt: NOW - 3_600_000,
    finishedAt: NOW - 3_590_000,
    snapshot: '20261213T004500Z-change-abc123',
    snapshotTakenAt: NOW - 3_600_000,
    revisions: 5,
    pages: 3400,
    result: '5 revisions written.',
    ok: true,
  },
  lastWrite: null,
  waiting: { changeSnapshots: 2, pages: 4, since: NOW - 3_600_000, missingImages: 3 },
  running: null,
  catchUpRequestedAt: null,
  heldBy: null,
  lastCatchUp: null,
  images: {
    clean: false,
    verdict: 'Not clean: 3 LegendKeeper images are missing.',
    assets: { total: 120, local: 117, missing: 3, refused: 0 },
    blocks: { total: 90, local: 88, awaiting: 2, broken: 0 },
    files: { total: 110, missing: 0 },
    addresses: 2,
    checkedAt: new Date(NOW).toISOString(),
  },
  imagesError: null,
  fullReport: '/api/admin/wiki/images?project=baisheng',
  ...over,
});

describe('the Wiki page', () => {
  it('says the sync’s state, its last run and snapshot, what is waiting, and the image summary with the full report', async () => {
    installApi({ ...baseRoutes(), 'GET /wiki/status': status() });
    renderApp('/ui/wiki');
    expect(await screen.findByRole('heading', { level: 1, name: 'Wiki' })).toBeInTheDocument();
    expect(screen.getByTestId('wiki-summary')).toHaveTextContent(
      /On.*waiting: 4 pages from 2 change snapshots/,
    );
    expect(screen.getByTestId('wiki-last-run')).toHaveTextContent(
      /a re-import after a change snapshot.*from snapshot 20261213T004500Z-change-abc123.*5 revisions written\./,
    );
    expect(screen.getByTestId('wiki-waiting')).toHaveTextContent(
      /4 pages from 2 change snapshots not yet caught up.*3 missing images/,
    );
    expect(screen.getByTestId('wiki-images')).toHaveTextContent(/117 held, 3 missing, 0 refused/);
    expect(screen.getByTestId('wiki-full-report')).toHaveAttribute(
      'href',
      '/api/admin/wiki/images?project=baisheng',
    );
    expect(screen.getByTestId('wiki-catch-up-button')).toBeEnabled();
  });

  it('OPS3: names who holds the wiki, and how to end a frozen holder', async () => {
    installApi({
      ...baseRoutes(),
      'GET /wiki/status': status({
        heldBy: {
          message:
            'This wiki (/var/lib/lk-bridge/wiki.db) is held by wiki:import --wiki /var/lib/lk-bridge/wiki.db (pid 4242), frozen since 2026-12-13T22:04:11.000Z (stopped, e.g. by Ctrl-Z; it started 2026-12-13T21:58:40.000Z). End it with: sudo kill -TERM 4242 && sudo kill -CONT 4242 (or `fg` then Ctrl-C in the terminal where it was stopped), then run this again.',
          frozen: true,
          since: NOW - 3_600_000,
        },
      }),
    });
    renderApp('/ui/wiki');
    const held = await screen.findByTestId('wiki-held');
    expect(held).toHaveTextContent(/Held: frozen/);
    expect(held).toHaveTextContent(/wiki:import .*\(pid 4242\), frozen since/);
    expect(held).toHaveTextContent(/sudo kill -TERM 4242 && sudo kill -CONT 4242/);
    expect(held).toHaveTextContent(/stopped\)\. The sync and catch-ups wait until it is free\./);
  });

  it('starts a catch-up, shows its progress while it runs, then its result, without a reload', async () => {
    const user = userEvent.setup();
    let phase: 'idle' | 'running' | 'done' = 'idle';
    let polls = 0;
    const api = installApi({
      ...baseRoutes(),
      'GET /wiki/status': () => {
        if (phase === 'running' && ++polls > 2) phase = 'done';
        if (phase === 'running')
          return status({
            running: {
              kind: 'catch-up',
              label: 'a catch-up',
              startedAt: NOW,
              progress: {
                phase: 'images',
                pages: { done: 0, total: 0 },
                images: { done: 40 + polls, total: 120 },
              },
            },
            catchUpRequestedAt: NOW,
          });
        if (phase === 'done')
          return status({
            summary: 'The shadow sync is on and the wiki is caught up: nothing is waiting.',
            waiting: { changeSnapshots: 0, pages: 0, since: NOW, missingImages: 0 },
            lastCatchUp: {
              requestedAt: NOW,
              startedAt: NOW,
              finishedAt: NOW + 90_000,
              ok: true,
              summary: '4 revisions written; 3 images fetched; no image is missing.',
              fetched: 3,
              stillMissing: 0,
              revisions: 4,
              failures: 0,
            },
          });
        return status();
      },
      'POST /wiki/images/fetch': () => {
        phase = 'running';
        return { status: 202, body: { queued: true, already: false, project: 'baisheng' } };
      },
    });
    renderApp('/ui/wiki');
    await user.click(await screen.findByTestId('wiki-catch-up-button'));
    expect(api.find('POST', '/wiki/images/fetch')[0]!.query).toMatch(/project=baisheng/);
    const running = await screen.findByTestId('wiki-running');
    expect(running).toHaveTextContent(/a catch-up/);
    expect(screen.getByTestId('wiki-progress-images')).toHaveTextContent(/Images: 4\d of 120/);
    expect(screen.getByTestId('wiki-catch-up-button')).toBeDisabled();
    await waitFor(
      () =>
        expect(screen.getByTestId('wiki-last-catch-up')).toHaveTextContent(
          /Done.*4 revisions written; 3 images fetched; no image is missing\./,
        ),
      { timeout: 10_000 },
    );
    expect(screen.queryByTestId('wiki-running')).toBeNull();
    expect(screen.getByTestId('wiki-waiting')).toHaveTextContent('Nothing.');
  }, 20_000);

  it('says what to do when the shadow sync is off, instead of a bare error', async () => {
    installApi({
      ...baseRoutes(),
      'GET /wiki/status': status({
        syncEnabled: false,
        blocked: {
          code: 'WIKI_SYNC_OFF',
          message: 'The shadow sync is off in this bridge (WIKI_SHADOW_SYNC).',
          todo: 'Turn on WIKI_SHADOW_SYNC and restart the bridge.',
        },
        summary: 'The shadow sync is off in this bridge (WIKI_SHADOW_SYNC).',
      }),
    });
    renderApp('/ui/wiki');
    expect(await screen.findByTestId('wiki-blocked')).toHaveTextContent(
      'What to do: Turn on WIKI_SHADOW_SYNC and restart the bridge.',
    );
    expect(screen.getByTestId('wiki-summary')).toHaveTextContent(/Off/);
    expect(screen.getByTestId('wiki-catch-up-button')).toBeDisabled();
    // The last run is still shown.
    expect(screen.getByTestId('wiki-last-run')).toHaveTextContent(/5 revisions written/);
  });

  it('says the wiki is not imported, and what to do', async () => {
    installApi({
      ...baseRoutes(),
      'GET /wiki/status': status({
        imported: false,
        images: null,
        lastRun: null,
        blocked: {
          code: 'WIKI_NOT_IMPORTED',
          message: 'The wiki has not been imported into the bridge’s own wiki file for baisheng yet.',
          todo: 'Run the first import on the server (npm run wiki:import).',
        },
        summary: 'The wiki has not been imported into the bridge’s own wiki file for baisheng yet.',
      }),
    });
    renderApp('/ui/wiki');
    expect(await screen.findByTestId('wiki-blocked')).toHaveTextContent(/npm run wiki:import/);
    expect(screen.queryByTestId('wiki-images')).toBeNull();
    expect(screen.queryByTestId('wiki-last-run')).toBeNull();
  });
});
