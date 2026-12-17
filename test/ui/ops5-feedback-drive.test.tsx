// @vitest-environment jsdom
/**
 * OPS5 (ADR 0148) on the dashboard: the Feedback page's card for the log on Google Drive (the file's link, when it was
 * last uploaded, "Upload now", an error in plain words; a pointer to the Off-site copy page while Drive is not
 * connected), and the one line on the Off-site copy page's card.
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { baseRoutes, installApi, renderApp, useDom } from './helpers';

useDom();

const NOW = Date.now();
const counts = {
  observed: 0,
  reproduced: 0,
  fixed: 0,
  retested: 0,
  'not a defect': 0,
  'won’t fix': 0,
  duplicate: 0,
};
const exported = (over: Record<string, unknown> = {}, state: Record<string, unknown> = {}) => ({
  enabled: true,
  folder: 'LK-Bridge feedback',
  file: 'LK-Bridge feedback log.md',
  written: true,
  pendingWrite: false,
  link: 'https://drive.google.com/file/d/abc123/view',
  uploadRequested: false,
  state: {
    writtenAt: NOW - 120_000,
    uploadedAt: NOW - 60_000,
    attemptedAt: NOW - 60_000,
    driveFolder: 'LK-Bridge feedback',
    error: null,
    errorAt: null,
    ...state,
  },
  drive: { ready: true, connection: 'connected', missing: [], brokenReason: null },
  ...over,
});
const routes = (x: unknown) => ({
  ...baseRoutes(),
  'GET /wiki/feedback': { slug: 'baisheng', total: 0, open: 0, counts, entries: [] },
  'GET /wiki/feedback/export': x,
  'POST /wiki/feedback/export/upload': {
    ok: true,
    requested: 'feedback_upload-1.json',
    message: 'Requested.',
  },
});

describe('the feedback log on Google Drive', () => {
  it('shows the link, the last upload and "Upload now", which asks the runner', async () => {
    const api = installApi(routes(exported()));
    const user = userEvent.setup();
    renderApp('/ui/wiki-feedback');
    const card = within(await screen.findByTestId('feedback-drive'));
    const link = await card.findByRole('link', { name: 'LK-Bridge feedback/LK-Bridge feedback log.md' });
    expect(link).toHaveAttribute('href', 'https://drive.google.com/file/d/abc123/view');
    expect(card.getByTestId('drive-uploaded')).toHaveTextContent(/ago/);
    expect(card.queryByTestId('drive-error')).toBeNull();
    await user.click(card.getByRole('button', { name: 'Upload now' }));
    await waitFor(() => expect(api.find('POST', '/wiki/feedback/export/upload')).toHaveLength(1));
    expect(api.find('POST', '/wiki/feedback/export/upload')[0]!.body).toEqual({ confirm: true });
  });

  it('says what went wrong, in plain words', async () => {
    installApi(routes(exported({}, { error: 'rclone could not upload it (exit 1)', errorAt: NOW - 30_000 })));
    renderApp('/ui/wiki-feedback');
    const err = await screen.findByTestId('drive-error');
    expect(err).toHaveTextContent('The last upload failed');
    expect(err).toHaveTextContent('rclone could not upload it (exit 1)');
  });

  it('before the first upload, says where it will go and that it has not been uploaded', async () => {
    installApi(routes(exported({ link: null }, { uploadedAt: null, driveFolder: null })));
    renderApp('/ui/wiki-feedback');
    expect(await screen.findByTestId('drive-link')).toHaveTextContent(
      'Not uploaded yet (it goes to “LK-Bridge feedback/LK-Bridge feedback log.md”).',
    );
    expect(screen.getByTestId('drive-uploaded')).toHaveTextContent('Never.');
  });

  it('while Drive is not connected, says so and links to the Off-site copy page', async () => {
    installApi(
      routes(
        exported({
          link: null,
          drive: {
            ready: false,
            connection: 'none',
            missing: ['the Google Drive connection'],
            brokenReason: null,
          },
        }),
      ),
    );
    renderApp('/ui/wiki-feedback');
    const note = await screen.findByTestId('drive-not-connected');
    expect(within(note).getByRole('link', { name: 'Off-site copy' })).toHaveAttribute('href', '/ui/offsite');
    expect(screen.getByRole('button', { name: 'Upload now' })).toBeDisabled();
  });

  it('on the Off-site copy page, the copy card mentions the export in one line', async () => {
    installApi({ ...baseRoutes(), 'GET /offsite': status() });
    renderApp('/ui/offsite');
    const line = await screen.findByTestId('feedback-export-line');
    expect(line).toHaveTextContent('also uploads the feedback log for build sessions');
    expect(within(line).getByRole('link', { name: 'Feedback' })).toHaveAttribute('href', '/ui/wiki-feedback');
  });
});

const status = (over: Record<string, unknown> = {}) => ({
  redirectUri: 'https://lk.example.test/admin/drive/callback',
  client: {
    saved: true,
    clientId: 'abc.apps.googleusercontent.com',
    secretHint: 'WXYZ',
    savedAt: NOW - 86_400_000,
  },
  connection: {
    state: 'connected',
    account: { email: 'owner@example.test', name: 'Test Owner' },
    connectedAt: NOW - 86_400_000,
    brokenAt: null,
    brokenReason: null,
    tokenCheckedAt: NOW,
  },
  keys: { set: false, setAt: null, source: null, newFolderOnChange: false },
  settings: {
    folder: 'LK-Bridge backups/lk.example.test',
    copyTime: '04:45',
    deletedRetentionDays: 30,
    bandwidthLimit: '',
    transfers: 4,
    verifyEnabled: true,
    verifyDay: 1,
    verifyTime: '05:30',
    verifySamplePercent: 1,
    verifySampleMin: 50,
    staleAfterDays: 2,
  },
  settingsProblems: [],
  folder: {
    generation: 1,
    path: 'LK-Bridge backups/lk.example.test/copy-1',
    createdAt: NOW,
    firstCopyAt: null,
    lastGoodCopyAt: null,
    adoptedAt: null,
    retiredAt: null,
    retiredReason: null,
    deleteRequestedAt: null,
    deletedAt: null,
  },
  folders: [],
  configured: { ready: false, missing: ['the encryption keys'] },
  health: { state: 'warning', messages: ['Off-site copy: not complete; set up the encryption keys.'] },
  running: null,
  lastCopy: null,
  lastGoodCopy: null,
  nextCopyAt: NOW + 3_600_000,
  nextCopyWithinMs: 900_000,
  verify: { last: null, lastFindings: [], history: [], nextAt: NOW + 10 * 86_400_000 },
  runs: [],
  pending: [],
  now: NOW,
  ...over,
});
