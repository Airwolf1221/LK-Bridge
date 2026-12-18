/**
 * W7a.2 (ADR 0145 decision 6): a retired setting never stops the bridge starting. The boot, `config:check` and env-sync
 * warn about one still set (in the environment or saved on the Settings page) and go on; the value saved is kept.
 * deploy/env.template's `# @retired` lines and src/config/retired.ts list the same settings.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Writable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { parseTemplate, planSync, summarise } from '../../deploy/env-sync.mjs';
import { checkConfig } from '../../src/config/check.js';
import { loadConfig } from '../../src/config/index.js';
import { registryEntry } from '../../src/config/registry.js';
import { RETIRED_SETTINGS, retiredEnvWarnings } from '../../src/config/retired.js';
import { loadToolsConfig } from '../../src/config/tools.js';
import { runMigrations } from '../../src/db/migrate.js';
import { openDatabase } from '../../src/db/open.js';
import { startStack } from '../tools/helpers.js';

const root = new URL('../../', import.meta.url);
const template = readFileSync(new URL('deploy/env.template', root), 'utf8');
const KEYS = RETIRED_SETTINGS.map((s) => s.key);
/** Every retired key, with a value the old schema would have accepted and one it would have refused. */
const retiredEnv = (value: string) => Object.fromEntries(KEYS.map((k) => [k, value]));

const KEY = 'TESTKEY-lk-api-key-0123456789abcdefXYZ';
const valid = (extra: Record<string, string> = {}): Record<string, string> => ({
  BRIDGE_PUBLIC_URL: 'https://lk.example.com',
  LK_PROJECTS: 'test',
  LK_PROJECT_TEST_API_KEY: KEY,
  LK_DEFAULT_PROJECT: 'test',
  SESSION_SECRET: 'TESTSESSION-0123456789-0123456789-0123456789',
  JWT_SIGNING_KEY: 'TESTJWT-abcdefghij-abcdefghij-abcdefghij-abcd',
  OWNER_PASSWORD_HASH: '$argon2id$v=19$m=65536,t=3,p=4$c2FsdHNhbHRzYWx0$aGFzaGhhc2hoYXNoaGFzaA',
  SECRETS_MASTER_KEY: 'TESTMASTER-0123456789-0123456789-0123456789',
  ...extra,
});

describe('the retired settings list', () => {
  it('names W7a.2’s two, W7a.3’s four, W7a.4’s 21 and W7a.5’s 33, none of them still in the registry', () => {
    expect(KEYS).toEqual([
      'MAP_TAB_COPY_MAX_FEATURES',
      'PACK_CREATE_OWNER_BATCH_MAX',
      'WIKI_SHADOW_SYNC',
      'WIKI_IMPORT_GUARD_MIN_PAGES',
      'WIKI_IMPORT_MAX_GOVERNANCE_SHARE',
      'WIKI_IMPORT_MAX_DISPOSITION_SHARE',
      'REFTYPE_BULK_MAX',
      'INDEX_CLASSIFY_BULK_MAX',
      'NATION_SUBINDEX_BULK_MAX',
      'CHRONOLOGY_CHECK_DELAY_MS',
      'CHRONOLOGY_PROSE_DURATION_MIN_YEARS',
      'AUTOMATION_RUN_MAX_MINUTES',
      'AUTOMATION_CAP_PER_CODE',
      'AUTOMATION_CAP_PER_RUN',
      'AUTOMATION_BUDGET_MAX_WAIT_SECONDS',
      'ART_CALL_MAX_IMAGES',
      'ART_CALL_MAX_GROUPS',
      'AUDIT_RECHECK_MAX_PAGES',
      'INCONSISTENCY_REPORTS_PER_RUN_MAX',
      'INCONSISTENCY_QUESTIONS_PER_RUN_MAX',
      'INCONSISTENCY_CACHE_MAX_PASSAGES',
      'RETIRED_TERM_STOPLIST',
      'RETIRED_TERM_MIN_LENGTH',
      'CLEANUP_SMALL_EDIT_MAX_WORDS',
      'CANON_ONLY_LINT',
      'CLEANUP_EDITS_PER_RUN_MAX',
      'CLEANUP_PROPOSALS_PER_RUN_MAX',
      'LK_READ_ONLY',
      'WRITERS_MAX',
      'LK_ALLOW_MEMBER_ADMIN',
      'POLICY_PROPOSAL_EXPIRY_DAYS',
      'POLICY_EXPIRY_SWEEP_SECONDS',
      'POLICY_PROPOSAL_RETENTION_DAYS',
      'RETAG_RUNS_KEPT',
      'HIDDEN_DOCUMENT_NAME',
      'MCP_EXPOSE_PER_OP_TOOLS',
      'MCP_RESULT_MAX_CHARS',
      'SNAPSHOT_MIN_FREE_GB',
      'SNAPSHOT_KEEP_FULL_DAYS',
      'SNAPSHOT_KEEP_WEEKLY',
      'SNAPSHOT_KEEP_DAYS',
      'SNAPSHOT_SOFT_DELETE_DAYS',
      'DELETE_COPY_RETENTION_DAYS',
      'DELETE_COPY_MAX_PAGES',
      'LIFECYCLE_SET_MAX_PAGES',
      'JOURNAL_RETENTION_DAYS',
      'JOURNAL_MAX_BYTES',
      'CHRONOLOGY_TABLE_WARN_BYTES',
      'CHRONOLOGY_TABLE_SPLIT_BYTES',
      'CHRONOLOGY_SPLIT_TARGET_BYTES',
      'CHRONOLOGY_SPLIT_TARGET_ROWS',
      'ART_CACHE_DIR',
      'ART_CACHE_MAX_MB',
      'IMAGE_CONVERT_CONCURRENCY',
      'IMAGE_STAGED_MAX_BYTES',
      'IMAGE_STAGING_REPORT_DAYS',
      'IMAGE_STAGING_MAX_DAYS',
      'IMAGE_STAGING_MIN_FREE_GB',
      'ASSET_BYTES_RETENTION_DAYS',
      'ASSET_URL_RELIST_MS',
    ]);
    for (const k of KEYS) expect(registryEntry(k)).toBeUndefined();
  });

  it('is the template’s @retired lines, and no retired key is a template variable', () => {
    const t = parseTemplate(template);
    expect(t.errors).toEqual([]);
    expect(t.retired.map((r) => r.name).sort()).toEqual([...KEYS].sort());
    for (const s of RETIRED_SETTINGS) {
      expect(t.retired.find((r) => r.name === s.key)?.stage).toBe(s.retiredIn);
    }
    for (const k of KEYS) expect(t.vars.some((v) => v.name === k)).toBe(false);
  });

  it('is not in .env.example', () => {
    const example = readFileSync(new URL('.env.example', root), 'utf8');
    for (const k of KEYS) expect(example).not.toContain(k);
  });
});

describe('the boot and config:check with every retired key set', () => {
  for (const value of ['25', 'not a number', '']) {
    it(`loads, warns once per key and never fails (value ${JSON.stringify(value)})`, () => {
      const env = valid(retiredEnv(value));
      const config = loadConfig(env);
      const warnings = config.warnings.filter((w) => KEYS.some((k) => w.startsWith(`${k}:`)));
      expect(warnings).toEqual([
        'MAP_TAB_COPY_MAX_FEATURES: retired in W7a.2; ignored; you may comment it out (add_map_tab, which copied a LegendKeeper map tab, is withdrawn)',
        'PACK_CREATE_OWNER_BATCH_MAX: retired in W7a.2; ignored; you may comment it out (arkona_create_owner, a pack tool, is withdrawn)',
        'WIKI_SHADOW_SYNC: retired in W7a.3; ignored; you may comment it out (the shadow sync, which kept the wiki in step with LegendKeeper’s snapshots, has gone; the wiki is primary)',
        'WIKI_IMPORT_GUARD_MIN_PAGES: retired in W7a.3; ignored; you may comment it out (the wiki import, whose sanity guard it set, has gone)',
        'WIKI_IMPORT_MAX_GOVERNANCE_SHARE: retired in W7a.3; ignored; you may comment it out (the wiki import, whose sanity guard it set, has gone)',
        'WIKI_IMPORT_MAX_DISPOSITION_SHARE: retired in W7a.3; ignored; you may comment it out (the wiki import, whose sanity guard it set, has gone)',
        'REFTYPE_BULK_MAX: retired in W7a.4; ignored; you may comment it out (the Reference Types page and its service have gone)',
        'INDEX_CLASSIFY_BULK_MAX: retired in W7a.4; ignored; you may comment it out (the index classification and its page have gone)',
        'NATION_SUBINDEX_BULK_MAX: retired in W7a.4; ignored; you may comment it out (the Nation Subindexes page and its service have gone)',
        'CHRONOLOGY_CHECK_DELAY_MS: retired in W7a.4; ignored; you may comment it out (the chronology check after an edit went with the automation)',
        'CHRONOLOGY_PROSE_DURATION_MIN_YEARS: retired in W7a.4; ignored; you may comment it out (the chronology prose check has gone (prose dates are not ported: decision 5, Q7))',
        'AUTOMATION_RUN_MAX_MINUTES: retired in W7a.4; ignored; you may comment it out (the automation engine has gone)',
        'AUTOMATION_CAP_PER_CODE: retired in W7a.4; ignored; you may comment it out (the automation engine has gone)',
        'AUTOMATION_CAP_PER_RUN: retired in W7a.4; ignored; you may comment it out (the automation engine has gone)',
        'AUTOMATION_BUDGET_MAX_WAIT_SECONDS: retired in W7a.4; ignored; you may comment it out (the automation engine has gone)',
        'ART_CALL_MAX_IMAGES: retired in W7a.4; ignored; you may comment it out (arkona_add_character_art, a pack tool, is withdrawn)',
        'ART_CALL_MAX_GROUPS: retired in W7a.4; ignored; you may comment it out (arkona_add_character_art, a pack tool, is withdrawn)',
        'AUDIT_RECHECK_MAX_PAGES: retired in W7a.4; ignored; you may comment it out (the audits have gone)',
        'INCONSISTENCY_REPORTS_PER_RUN_MAX: retired in W7a.4; ignored; you may comment it out (the inconsistency sweeps have gone; the wiki’s checks raise findings)',
        'INCONSISTENCY_QUESTIONS_PER_RUN_MAX: retired in W7a.4; ignored; you may comment it out (the inconsistency sweeps have gone; the wiki’s checks raise findings)',
        'INCONSISTENCY_CACHE_MAX_PASSAGES: retired in W7a.4; ignored; you may comment it out (the inconsistency sweeps, whose cache it bounded, have gone)',
        'RETIRED_TERM_STOPLIST: retired in W7a.4; ignored; you may comment it out (declaring retired terms went with the inconsistency engine; the wiki reads the declarations)',
        'RETIRED_TERM_MIN_LENGTH: retired in W7a.4; ignored; you may comment it out (declaring retired terms went with the inconsistency engine; the wiki reads the declarations)',
        'CLEANUP_SMALL_EDIT_MAX_WORDS: retired in W7a.4; ignored; you may comment it out (the current-canon clean-up has gone; the wiki’s canon check raises findings)',
        'CANON_ONLY_LINT: retired in W7a.4; ignored; you may comment it out (the write-time lint has gone; the wiki’s canon check raises findings)',
        'CLEANUP_EDITS_PER_RUN_MAX: retired in W7a.4; ignored; you may comment it out (the current-canon clean-up has gone; the wiki’s canon check raises findings)',
        'CLEANUP_PROPOSALS_PER_RUN_MAX: retired in W7a.4; ignored; you may comment it out (the current-canon clean-up has gone; the wiki’s canon check raises findings)',
        'LK_READ_ONLY: retired in W7a.5; ignored; you may comment it out (the job engine, whose read-only mode it set, has gone)',
        'WRITERS_MAX: retired in W7a.5; ignored; you may comment it out (the job engine and its writer slots have gone)',
        'LK_ALLOW_MEMBER_ADMIN: retired in W7a.5; ignored; you may comment it out (the job engine, which ran member and invite writes, has gone)',
        'POLICY_PROPOSAL_EXPIRY_DAYS: retired in W7a.5; ignored; you may comment it out (proposals and their write gate have gone)',
        'POLICY_EXPIRY_SWEEP_SECONDS: retired in W7a.5; ignored; you may comment it out (proposals and their write gate have gone)',
        'POLICY_PROPOSAL_RETENTION_DAYS: retired in W7a.5; ignored; you may comment it out (proposals and their write gate have gone)',
        'RETAG_RUNS_KEPT: retired in W7a.5; ignored; you may comment it out (the retag runs and their database prune have gone)',
        'HIDDEN_DOCUMENT_NAME: retired in W7a.5; ignored; you may comment it out (the LegendKeeper page tools that hid a document have gone)',
        'MCP_EXPOSE_PER_OP_TOOLS: retired in W7a.5; ignored; you may comment it out (the per-operation LegendKeeper tools have gone with the job engine)',
        'MCP_RESULT_MAX_CHARS: retired in W7a.5; ignored; you may comment it out (the job engine’s result handles have gone)',
        'SNAPSHOT_MIN_FREE_GB: retired in W7a.5; ignored; you may comment it out (the snapshot writer has gone (the store’s reader stays for the off-site mirror))',
        'SNAPSHOT_KEEP_FULL_DAYS: retired in W7a.5; ignored; you may comment it out (the snapshot writer and its retention have gone)',
        'SNAPSHOT_KEEP_WEEKLY: retired in W7a.5; ignored; you may comment it out (the snapshot writer and its retention have gone)',
        'SNAPSHOT_KEEP_DAYS: retired in W7a.5; ignored; you may comment it out (the snapshot writer and its retention have gone)',
        'SNAPSHOT_SOFT_DELETE_DAYS: retired in W7a.5; ignored; you may comment it out (restores from snapshots have gone)',
        'DELETE_COPY_RETENTION_DAYS: retired in W7a.5; ignored; you may comment it out (the copy kept before an agent’s delete went with the snapshot writer)',
        'DELETE_COPY_MAX_PAGES: retired in W7a.5; ignored; you may comment it out (the copy kept before an agent’s delete went with the snapshot writer)',
        'LIFECYCLE_SET_MAX_PAGES: retired in W7a.5; ignored; you may comment it out (the LegendKeeper page lifecycle tools have gone)',
        'JOURNAL_RETENTION_DAYS: retired in W7a.5; ignored; you may comment it out (the job engine’s journal has gone)',
        'JOURNAL_MAX_BYTES: retired in W7a.5; ignored; you may comment it out (the job engine’s journal has gone)',
        'CHRONOLOGY_TABLE_WARN_BYTES: retired in W7a.5; ignored; you may comment it out (the LegendKeeper chronology tables and their split plan have gone)',
        'CHRONOLOGY_TABLE_SPLIT_BYTES: retired in W7a.5; ignored; you may comment it out (the LegendKeeper chronology tables and their split plan have gone)',
        'CHRONOLOGY_SPLIT_TARGET_BYTES: retired in W7a.5; ignored; you may comment it out (the LegendKeeper chronology tables and their split plan have gone)',
        'CHRONOLOGY_SPLIT_TARGET_ROWS: retired in W7a.5; ignored; you may comment it out (the LegendKeeper chronology tables and their split plan have gone)',
        'ART_CACHE_DIR: retired in W7a.5; ignored; you may comment it out (the LegendKeeper art cache has gone (the wiki keeps its own images))',
        'ART_CACHE_MAX_MB: retired in W7a.5; ignored; you may comment it out (the LegendKeeper art cache has gone (the wiki keeps its own images))',
        'IMAGE_CONVERT_CONCURRENCY: retired in W7a.5; ignored; you may comment it out (the LegendKeeper image upload’s conversion queue has gone (WIKI_IMAGE_CONCURRENCY sets the wiki’s))',
        'IMAGE_STAGED_MAX_BYTES: retired in W7a.5; ignored; you may comment it out (staging images for LegendKeeper has gone)',
        'IMAGE_STAGING_REPORT_DAYS: retired in W7a.5; ignored; you may comment it out (staging images for LegendKeeper has gone)',
        'IMAGE_STAGING_MAX_DAYS: retired in W7a.5; ignored; you may comment it out (staging images for LegendKeeper has gone)',
        'IMAGE_STAGING_MIN_FREE_GB: retired in W7a.5; ignored; you may comment it out (staging images for LegendKeeper has gone)',
        'ASSET_BYTES_RETENTION_DAYS: retired in W7a.5; ignored; you may comment it out (the bytes kept before a LegendKeeper asset delete have gone with the asset tools)',
        'ASSET_URL_RELIST_MS: retired in W7a.5; ignored; you may comment it out (the LegendKeeper asset URL check has gone with the asset tools)',
      ]);
      expect(() => loadToolsConfig(env)).not.toThrow();
      const check = checkConfig(env);
      expect(check.ok).toBe(true);
      expect(check.issues).toEqual([]);
      expect(check.warnings).toEqual(warnings);
      // Names only: never a value.
      if (value !== '') for (const w of warnings) expect(w).not.toContain(value);
    });
  }

  it('says nothing when none is set', () => {
    expect(retiredEnvWarnings(valid())).toEqual([]);
    expect(checkConfig(valid())).toEqual({ ok: true, issues: [], warnings: [] });
  });

  it('config:check on an env file full of retired keys exits 0 with the warnings', () => {
    const dir = mkdtempSync(join(tmpdir(), 'lkb-retired-'));
    try {
      const file = join(dir, 'lk-bridge.env');
      const lines = Object.entries(valid(retiredEnv('7'))).map(([k, v]) => `${k}='${v}'`);
      writeFileSync(file, `${lines.join('\n')}\n`);
      const r = spawnSync(process.execPath, ['--import', 'tsx', 'src/config/check.ts', '--file', file], {
        cwd: new URL('.', root).pathname,
        encoding: 'utf8',
        env: { PATH: process.env.PATH ?? '' },
      });
      expect(r.status).toBe(0);
      for (const s of RETIRED_SETTINGS)
        expect(r.stdout).toContain(`warning: ${s.key}: retired in ${s.retiredIn}`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('the bridge starts with them set and with values saved on the Settings page, warns, and keeps the rows', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lkb-retired-boot-'));
    const dbPath = join(dir, 'bridge.db');
    const pre = openDatabase(dbPath);
    runMigrations(pre);
    for (const k of KEYS) {
      pre
        .prepare('INSERT INTO runtime_settings (key, value, updated_at, updated_by) VALUES (?, ?, ?, ?)')
        .run(`dash.cfg.${k}`, '25', 1, 'owner');
    }
    pre.close();
    const lines: string[] = [];
    const logStream = new Writable({
      write(chunk: Buffer, _enc, done) {
        lines.push(...chunk.toString('utf8').split('\n').filter(Boolean));
        done();
      },
    });
    const stack = await startStack({ dbPath, env: retiredEnv('999999'), logStream });
    try {
      const warned = lines
        .map((l) => JSON.parse(l) as { level: number; msg: string })
        .filter((l) => l.level === 40)
        .map((l) => l.msg);
      for (const { key: k, retiredIn } of RETIRED_SETTINGS) {
        expect(warned).toContain(retiredEnvWarnings({ [k]: '1' })[0]);
        expect(
          warned.some((m) =>
            m.startsWith(`${k}: retired in ${retiredIn}; the value saved on the Settings page`),
          ),
        ).toBe(true);
      }
      // The saved values are kept (no data dropped), and the bridge answers.
      const kept = stack.db
        .prepare("SELECT key FROM runtime_settings WHERE key LIKE 'dash.cfg.%' ORDER BY key")
        .all() as { key: string }[];
      expect(kept.map((r) => r.key)).toEqual(KEYS.map((k) => `dash.cfg.${k}`).sort());
      const client = await stack.connect();
      const info = await stack.call(client, 'bridge_info');
      expect(info.isError).toBe(false);
      await client.close();
    } finally {
      await stack.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('env-sync with retired keys in the live file', () => {
  const live = (extra: string) => {
    const t = parseTemplate(template);
    // The template itself, with each @generate blank filled in: in step, so only the retired keys differ.
    const generated = new Set(t.vars.filter((v) => v.marker.kind === 'generate').map((v) => v.name));
    const base = template
      .split('\n')
      .map((l) => {
        const m = /^([A-Z][A-Z0-9_]*)=$/.exec(l);
        return m && generated.has(m[1] ?? '') ? `${l}${'a'.repeat(48)}` : l;
      })
      .join('\n');
    return `${base}${base.endsWith('\n') ? '' : '\n'}${extra}`;
  };
  const liveText = live(
    'PACK_CREATE_OWNER_BATCH_MAX=40\nMAP_TAB_COPY_MAX_FEATURES=500\n# MAP_TAB_COPY_MAX_FEATURES=2000\n',
  );

  it('plans them as a warning, not a difference, and comments them out in the text it would write', () => {
    const p = planSync({ template, live: liveText, release: 'v9.9.9', date: '2026-12-17' });
    if ('error' in p) throw new Error(p.error);
    expect(p.retired).toEqual(['PACK_CREATE_OWNER_BATCH_MAX', 'MAP_TAB_COPY_MAX_FEATURES']);
    expect(p.commentOut).toEqual([]);
    expect(p.changes).toBe(0);
    expect(summarise(p).join('\n')).toContain(
      'warning: retired, so the bridge ignores them: PACK_CREATE_OWNER_BATCH_MAX, MAP_TAB_COPY_MAX_FEATURES (not a difference',
    );
    expect(p.text).toContain(
      '# retired in W7a.2 (noted 2026-12-17): the bridge ignores PACK_CREATE_OWNER_BATCH_MAX and warns about it. Kept here, commented out.\n# PACK_CREATE_OWNER_BATCH_MAX=40',
    );
    expect(p.text).toContain('# MAP_TAB_COPY_MAX_FEATURES=500');
    expect(p.text).not.toMatch(/^(PACK_CREATE_OWNER_BATCH_MAX|MAP_TAB_COPY_MAX_FEATURES)=/m);
  });

  it('--check passes (exit 0, changes=0) with the warning; writing comments them out', () => {
    const dir = mkdtempSync(join(tmpdir(), 'lkb-retired-sync-'));
    try {
      const tpl = join(dir, 'env.template');
      const file = join(dir, 'lk-bridge.env');
      writeFileSync(tpl, template);
      writeFileSync(file, liveText);
      const run = (extra: string[]) =>
        spawnSync(
          process.execPath,
          ['deploy/env-sync.mjs', '--template', tpl, '--live', file, '--date', '2026-12-17', ...extra],
          {
            cwd: new URL('.', root).pathname,
            encoding: 'utf8',
          },
        );
      const check = run([]);
      expect(check.stdout).toContain('warning: retired, so the bridge ignores them');
      expect(check.stdout).toContain('status: changes=0 action_needed=0');
      expect(check.status).toBe(0);
      const out = join(dir, 'new.env');
      const write = run(['--out', out]);
      expect(write.stdout).toContain('status: changes=2 action_needed=0');
      expect(write.status).toBe(1);
      const written = readFileSync(out, 'utf8');
      expect(written).toContain('# PACK_CREATE_OWNER_BATCH_MAX=40');
      expect(written).toContain('# MAP_TAB_COPY_MAX_FEATURES=500');
      // Run against the written file: in step, nothing left to warn about.
      writeFileSync(file, written);
      const again = run([]);
      expect(again.stdout).not.toContain('retired');
      expect(again.stdout).toContain('status: changes=0 action_needed=0');
      expect(again.status).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
