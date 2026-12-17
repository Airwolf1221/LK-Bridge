/**
 * OPS5 (ADR 0148): the feedback log's export on the real bridge. The two settings are in the registry and on the
 * Settings page (on, "LK-Bridge feedback"), a bridge whose environment lacks them boots with those defaults, the export
 * is written beside the database once the wiki is open, the Feedback page's route says what was written and uploaded
 * and whether Drive is connected, and "Upload now" is refused until Drive is. No LegendKeeper request; no Drive.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { registryEntry } from '../../src/config/registry.js';
import { loadToolsConfig } from '../../src/config/tools.js';
import { FeedbackExportDb, FEEDBACK_EXPORT_FILE } from '../../src/offsite/feedback-export.js';
import { Feedback } from '../../src/wiki/feedback.js';
import type { WikiService } from '../../src/wiki/service.js';
import { frozenWiki, worldFor } from '../wiki/frozen/worlds.js';
import { startAdminStack, type AdminStack } from './helpers.js';

interface ExportView {
  link: string | null;
  state: { writtenAt: number | null; uploadedAt: number | null; error: string | null };
}

let stack: AdminStack;
let live: WikiService;
let name: string;

beforeAll(async () => {
  stack = await startAdminStack({ env: { WIKI_ENABLED: 'true' } });
  name = stack.runtime.projects.agentDefault().name;
  live = frozenWiki(worldFor('fixture', name));
  stack.runtime.wiki.attach(live);
  new Feedback(live, name).report(
    {
      title: 'Anchors are refused',
      kind: 'ergonomics',
      severity: 'friction',
      report: {
        did: { tool: 'wiki_edit' },
        happened: 'Refused.',
        expected: 'Accepted.',
        canon: { effect: 'prevented' },
        confidence: 'certain',
      },
    },
    { author: 'mcp:Claude desktop/writer' },
  );
});

afterAll(async () => {
  await stack.runtime.feedbackExport.stop();
  stack.runtime.wiki.attach(null);
  live.close();
  await stack.close();
});

describe('the settings', () => {
  it('are in the registry, live, and not secret', () => {
    expect(registryEntry('FEEDBACK_DRIVE_EXPORT')).toMatchObject({
      type: 'boolean',
      default: true,
      applies: 'now',
      secret: false,
      group: 'wiki',
    });
    expect(registryEntry('FEEDBACK_DRIVE_FOLDER')).toMatchObject({
      type: 'string',
      default: 'LK-Bridge feedback',
      applies: 'now',
      secret: false,
    });
  });

  it('are on the Settings page, with their defaults when the env file does not name them', async () => {
    const r = await stack.get('/api/admin/settings/config');
    expect(r.status, r.text).toBe(200);
    const entries = (r.json as { entries: { key: string }[] }).entries;
    const e = (k: string) => entries.find((x) => x.key === k);
    expect(e('FEEDBACK_DRIVE_EXPORT')).toMatchObject({ value: true, source: 'default', editable: true });
    expect(e('FEEDBACK_DRIVE_FOLDER')).toMatchObject({ value: 'LK-Bridge feedback', source: 'default' });
    expect(loadToolsConfig({})).toMatchObject({
      feedbackDriveExport: true,
      feedbackDriveFolder: 'LK-Bridge feedback',
    });
  });

  it('refuse a folder name with a slash', () => {
    expect(() => loadToolsConfig({ FEEDBACK_DRIVE_FOLDER: 'a/b' })).toThrow(/FEEDBACK_DRIVE_FOLDER/);
  });
});

describe('the Feedback page', () => {
  it('writes the export beside the database once the wiki is open, and shows it', async () => {
    expect(await stack.runtime.feedbackExport.check('start')).toBe('written');
    const file = join(dirname(stack.dbPath), 'feedback', FEEDBACK_EXPORT_FILE);
    expect(readFileSync(file, 'utf8')).toContain(': Anchors are refused');
    const r = await stack.get('/api/admin/wiki/feedback/export');
    expect(r.status, r.text).toBe(200);
    expect(r.json).toMatchObject({
      enabled: true,
      folder: 'LK-Bridge feedback',
      file: FEEDBACK_EXPORT_FILE,
      written: true,
      link: null,
      drive: { ready: false, connection: 'none' },
      uploadRequested: false,
    });
    expect((r.json as ExportView).state.writtenAt).not.toBeNull();
  });

  it('shows the last upload, its link and an error as the runner recorded them', async () => {
    const st = new FeedbackExportDb(stack.db);
    st.uploaded({ fingerprint: 'f'.repeat(64), folder: 'LK-Bridge feedback', fileId: 'abc123' });
    st.failed('rclone could not upload it (exit 1)');
    const j = (await stack.get('/api/admin/wiki/feedback/export')).json as ExportView;
    expect(j.link).toBe('https://drive.google.com/file/d/abc123/view');
    expect(j.state.uploadedAt).not.toBeNull();
    expect(j.state.error).toBe('rclone could not upload it (exit 1)');
  });

  it('refuses "Upload now" until Drive is connected, and writes no request', async () => {
    const r = await stack.post('/api/admin/wiki/feedback/export/upload', { confirm: true });
    expect(r.status).toBe(409);
    expect((r.json as { error: { code: string } }).error.code).toBe('OFFSITE_NOT_CONNECTED');
    expect(existsSync(join(dirname(stack.dbPath), 'offsite', 'requests'))).toBe(false);
  });
});
