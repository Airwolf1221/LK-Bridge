/**
 * OPS4 (ADR 0137, part 5) in the running bridge, in primary: once LegendKeeper's history is archived (made once in
 * December 2026), the dashboard's session names the archive and the stopped nightly snapshot, and every reader of an
 * archived job, stored result, journal entry or proposal answers cleanly that it is archived, naming the file:
 * never a crash, and to an agent only of its own.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { McpToolProvider } from '../../src/mcp/server.js';
import { startAdminStack, type AdminStack } from './helpers.js';

const FILE = 'lk-archive-2026-12-16.db.gz';
const AGENT = 'grant_agent';
const MINE = { principal: { principalId: AGENT, profile: 'writer', label: 'Claude' } } as never;
const THEIRS = { principal: { principalId: 'grant_other', profile: 'writer', label: 'Other' } } as never;

let stack: AdminStack;
let project: string;

beforeAll(async () => {
  stack = await startAdminStack({ env: { WIKI_ENABLED: 'true', WIKI_MODE: 'primary' } });
  project = (stack.db.prepare('SELECT id FROM projects WHERE is_default = 1').get() as { id: string }).id;
  // What the archive leaves behind: its record and the ids it took (the rows themselves are gone).
  const at = Date.UTC(2026, 11, 16, 12);
  stack.db
    .prepare(
      `INSERT INTO lk_archive (id, file, path, cutoff, created_at, state, sha256, bytes, db_bytes, counts, kept_snapshots, finished_at)
       VALUES (1, ?, ?, ?, ?, 'done', 'x', 1, 1, '{}', '[]', ?)`,
    )
    .run(FILE, `/var/lib/lk-bridge/backups/${FILE}`, Date.UTC(2026, 11, 14, 22, 29), at, at);
  const id = stack.db.prepare(
    'INSERT INTO lk_archive_ids (kind, id, project_id, principal_id) VALUES (?, ?, ?, ?)',
  );
  id.run('job', 'job_old', project, AGENT);
  id.run('artifact', 'job_old_a0', project, AGENT);
  id.run('journal', '7', project, AGENT);
  id.run('proposal', 'prop_old', project, AGENT);
});
afterAll(async () => {
  await stack.close();
});

const archivedSentence = (what: string) =>
  `${what} is LegendKeeper-era history, archived on 16 December 2026 in ${FILE} (beside the backups); it is no longer in the bridge’s database.`;

/** A tool's answer: an error (code, message, file) or a journal page (count, archived). */
interface Body {
  readonly error: { readonly code: string; readonly message: string; readonly file?: string };
  readonly count?: number;
  readonly archived?: string;
}

interface Session {
  readonly lkHistory: {
    readonly lkArchive: { readonly file: string; readonly note: string };
    readonly snapshotNote: string;
  };
}

async function tool(name: string, args: Record<string, unknown>, ctx: never) {
  const t: McpToolProvider | undefined = stack.runtime.tools.find((x) => x.name === name);
  expect(t, name).toBeDefined();
  const r = await t!.handler(t!.inputSchema.parse(args), ctx);
  const text = (r.content[0] as { text: string }).text;
  const body = JSON.parse(text.split('\n')[0]!) as Body;
  return { body, text, isError: r.isError === true };
}

describe('the dashboard', () => {
  it('names the archive and the stopped nightly snapshot in the session', async () => {
    const s = (await stack.get('/api/admin/session')).json as Session;
    expect(s.lkHistory.lkArchive).toMatchObject({ file: FILE });
    expect(s.lkHistory.lkArchive.note).toMatch(
      new RegExp(
        `^LegendKeeper’s history before 16 December 2026 is archived in ${FILE.replace(/\./g, '\\.')}`,
      ),
    );
    expect(s.lkHistory.snapshotNote).toMatch(/^The nightly full LegendKeeper snapshot has stopped \(OPS4\)/);
  });
});

describe('the tools', () => {
  it('bridge_job_status: the caller’s own archived job is LK_ARCHIVED; another principal’s is not found', async () => {
    const mine = await tool('bridge_job_status', { jobId: 'job_old' }, MINE);
    expect(mine.isError).toBe(true);
    expect(mine.body.error).toMatchObject({
      code: 'LK_ARCHIVED',
      file: FILE,
      message: archivedSentence('Job job_old'),
    });
    const theirs = await tool('bridge_job_status', { jobId: 'job_old' }, THEIRS);
    expect(theirs.body.error.code).toBe('JOB_NOT_FOUND');
  });

  // W7a.2 (ADR 0145): bridge_result_page and bridge_journal_lookup are withdrawn.
  it('bridge_info: the nightly snapshot has stopped, and the history is archived', async () => {
    const info = await tool('bridge_info', {}, MINE);
    const lk = JSON.stringify(info.body);
    expect(lk).toContain('The nightly full LegendKeeper snapshot has stopped (OPS4)');
    expect(lk).toContain(`is archived in ${FILE}`);
    expect(lk).not.toContain('still taken nightly');
  });
});
