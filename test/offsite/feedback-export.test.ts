/**
 * OPS5 (ADR 0148): the off-site runner uploads the feedback log's export (the file the bridge writes beside the database)
 * with the fake rclone and a mock Google, as the other off-site tests do. Nothing reaches Google or Drive.
 *
 * An unchanged fingerprint uploads nothing; a changed one is `copyto` through the plain drive remote, into its own
 * top-level folder, with the file's id and link recorded (the same id after an update in place); a failure is recorded
 * without touching the backup's run or result; a request uploads at once; nothing names the crypt remote or the copy's
 * folder; the setting off uploads nothing; a folder that is the copy's own is refused.
 */
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_FEEDBACK_FOLDER,
  FEEDBACK_EXPORT_FILE,
  feedbackExportPath,
  feedbackExportSettings,
} from '../../src/offsite/feedback-export.js';
import { writeRequest } from '../../src/offsite/requests.js';
import { makeWorld, type World } from './world.js';

let w: World;
let file: string;
beforeEach(async () => {
  w = await makeWorld();
  file = feedbackExportPath(w.dbPath);
});
afterEach(async () => {
  await w.close();
});

const writeExport = (text: string) => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
};
const onDrive = () => join(w.drive, DEFAULT_FEEDBACK_FOLDER, FEEDBACK_EXPORT_FILE);
const feedbackCalls = () => w.calls().filter((c) => c.argv.some((a) => a.includes(DEFAULT_FEEDBACK_FOLDER)));

describe('the feedback log on Drive', () => {
  it('uploads a changed file with copyto through the plain remote, into its own folder, and records its id and link', async () => {
    writeExport('# LK-Bridge feedback log\n\nversion one\n');
    const runner = w.runner();
    expect(await runner.uploadFeedback()).toBe('uploaded');
    const copy = feedbackCalls().find((c) => c.cmd === 'copyto')!;
    expect(copy.argv.slice(0, 3)).toEqual([
      'copyto',
      file,
      `lkdrive:${DEFAULT_FEEDBACK_FOLDER}/${FEEDBACK_EXPORT_FILE}`,
    ]);
    expect(readFileSync(onDrive(), 'utf8')).toContain('version one');
    const st = runner.feedback.state();
    expect(st.uploadedAt).not.toBeNull();
    expect(st.driveFolder).toBe(DEFAULT_FEEDBACK_FOLDER);
    expect(st.driveFileId).toBe(`fake-${statSync(onDrive()).ino}`);
    expect(st.driveLink).toBe(`https://drive.google.com/file/d/${st.driveFileId}/view`);
    expect(st.error).toBeNull();

    // A change: the same file is updated in place, so its id and link stay.
    writeExport('# LK-Bridge feedback log\n\nversion two, longer\n');
    expect(await runner.uploadFeedback()).toBe('uploaded');
    expect(readFileSync(onDrive(), 'utf8')).toContain('version two');
    expect(runner.feedback.state().driveFileId).toBe(st.driveFileId);
    expect(runner.feedback.state().driveLink).toBe(st.driveLink);
  });

  it('uploads nothing while the fingerprint is the one last uploaded', async () => {
    writeExport('same\n');
    const runner = w.runner();
    expect(await runner.uploadFeedback()).toBe('uploaded');
    w.clearCalls();
    expect(await runner.uploadFeedback()).toBe('unchanged');
    expect((await w.runner().tick()).did).not.toContain('feedback_upload uploaded');
    expect(feedbackCalls()).toEqual([]);
  });

  it('never names the crypt remote or the copy’s folder', async () => {
    writeExport('x\n');
    await w.runner().uploadFeedback();
    const calls = feedbackCalls();
    expect(calls.length).toBeGreaterThan(0);
    for (const c of calls) {
      expect(c.argv.join(' ')).not.toContain('lkcrypt');
      expect(c.argv.join(' ')).not.toContain('LK-Bridge backups');
      expect(['copyto', 'lsjson']).toContain(c.cmd);
    }
    // Nothing of it inside the copy's folder on Drive.
    expect(existsSync(join(w.remote, FEEDBACK_EXPORT_FILE))).toBe(false);
  });

  it('records a failure without touching the backup’s run or its result', async () => {
    writeExport('x\n');
    w.env.FAKE_RCLONE_FAIL_ON = DEFAULT_FEEDBACK_FOLDER;
    await writeRequest(w.requestDir, { kind: 'copy', trigger: 'request' });
    const r = await w.runner().tick();
    expect(r.did).toContain('copy');
    expect(r.did).toContain('feedback_upload failed');
    const run = w.store.runs({ kind: 'copy' })[0]!;
    expect(run.state).toBe('succeeded');
    expect(run.message).not.toMatch(/feedback/i);
    const st = w.runner().feedback.state();
    expect(st.error).toMatch(/could not upload it/);
    expect(st.errorAt).not.toBeNull();
    expect(st.uploadedAt).toBeNull();
    // The next good upload clears it.
    delete w.env.FAKE_RCLONE_FAIL_ON;
    expect(await w.runner().uploadFeedback()).toBe('uploaded');
    expect(w.runner().feedback.state().error).toBeNull();
  });

  it('uploads at once on request, even unchanged', async () => {
    writeExport('x\n');
    await w.runner().tick(); // the scheduled copy, and the first upload
    w.clearCalls();
    await writeRequest(w.requestDir, { kind: 'feedback_upload', trigger: 'request' });
    const r = await w.runner().tick();
    expect(r.did).toEqual(['feedback_upload uploaded']);
    expect(feedbackCalls().some((c) => c.cmd === 'copyto')).toBe(true);
  });

  it('uploads nothing with the setting off, and leaves the file where it is', async () => {
    writeExport('x\n');
    const runner = w.runner({
      feedbackSettings: () => ({ enabled: false, folder: DEFAULT_FEEDBACK_FOLDER }),
    });
    expect(await runner.uploadFeedback({ force: true })).toBe('off');
    expect(feedbackCalls()).toEqual([]);
    expect(existsSync(file)).toBe(true);
  });

  it('reads the settings from the env file with the Settings page’s values on top', () => {
    expect(feedbackExportSettings({}, w.db)).toEqual({ enabled: true, folder: DEFAULT_FEEDBACK_FOLDER });
    expect(
      feedbackExportSettings({ FEEDBACK_DRIVE_EXPORT: 'false', FEEDBACK_DRIVE_FOLDER: 'Notes' }, w.db),
    ).toEqual({
      enabled: false,
      folder: 'Notes',
    });
    w.db
      .prepare('INSERT INTO runtime_settings (key, value, updated_at) VALUES (?, ?, ?)')
      .run('dash.cfg.FEEDBACK_DRIVE_FOLDER', JSON.stringify('From the page'), Date.now());
    expect(feedbackExportSettings({ FEEDBACK_DRIVE_FOLDER: 'Notes' }, w.db).folder).toBe('From the page');
  });

  it('refuses a folder that is the off-site copy’s own', async () => {
    writeExport('x\n');
    const runner = w.runner({ feedbackSettings: () => ({ enabled: true, folder: 'LK-Bridge backups' }) });
    expect(await runner.uploadFeedback()).toBe('failed');
    expect(runner.feedback.state().error).toMatch(/off-site copy’s own folder/);
    expect(w.calls().filter((c) => c.cmd === 'copyto')).toEqual([]);
  });
});
