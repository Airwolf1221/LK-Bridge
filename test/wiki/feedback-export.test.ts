/**
 * OPS5 (ADR 0148): the feedback log's export, written by the bridge for the off-site runner to upload to Google Drive.
 * Rendered from a built log (open entries in full, newest first; closed ones of the last 30 days in brief; older ones
 * left out), the header and its line about evidence, a heading per entry, the redaction kept, a burst of notes written
 * once, a missing or stale file rewritten at start-up and a current one left alone, and nothing written with the
 * setting off. Fixtures only: a frozen wiki and a migrated in-memory bridge database.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { REDACTED } from '../../src/admin/redact.js';
import { runMigrations } from '../../src/db/migrate.js';
import { openDatabase, type Db } from '../../src/db/open.js';
import { FeedbackExportDb } from '../../src/offsite/feedback-export.js';
import { wikiChanged } from '../../src/wiki/events.js';
import { Feedback } from '../../src/wiki/feedback.js';
import { EVIDENCE_LINE, FeedbackExport, renderFeedbackLog } from '../../src/wiki/feedback-export.js';
import type { WikiService } from '../../src/wiki/service.js';
import { frozenWiki } from './frozen/worlds.js';

const SLUG = 'arkona';
const DAY = 86_400_000;
const stamp = { author: 'mcp:Claude desktop/writer', toolsHash: 'f00dcafe', build: '1.0.2' };
const report = (title: string, args?: unknown, differentFrom: readonly string[] = []) => ({
  title,
  kind: 'defect' as const,
  severity: 'blocks work' as const,
  report: {
    did: { tool: 'wiki_edit', ...(args !== undefined ? { args } : {}) },
    happened: `${title}: it went wrong.`,
    expected: `${title}: it should not.`,
    workaround: 'Edit by section.',
    canon: { effect: 'prevented' as const },
    confidence: 'certain' as const,
  },
  differentFrom,
});

let wiki: WikiService;
let log: Feedback;
let db: Db;
let dir: string;
let tarek: string;

beforeEach(() => {
  wiki = frozenWiki('fixture');
  log = new Feedback(wiki, SLUG);
  db = openDatabase(':memory:');
  runMigrations(db);
  dir = mkdtempSync(join(tmpdir(), 'lkb-fb-export-'));
  tarek = wiki.entity(SLUG, 'Tarek Voss').uid;
  // FB-001: open, with an item, arguments holding a credential-named key, and a note.
  log.report(
    {
      ...report('Anchors are refused', { markdown: 'A.', apiKey: 'should-never-be-seen-1234' }),
      items: [tarek],
    },
    stamp,
  );
  log.note('FB-001', { text: 'Seen again today.' }, stamp, 'agent');
  // FB-002: fixed by the owner (still open: waiting for a retest).
  log.report(report('Dates drift', undefined, ['FB-001']), stamp);
  log.note(
    'FB-002',
    { text: 'Fixed in the next build.', status: 'fixed', fixedIn: '1.0.3' },
    { author: 'owner' },
    'owner',
  );
  // FB-003: closed recently (not a defect).
  log.report(report('Search is slow', undefined, ['FB-001', 'FB-002']), stamp);
  log.note('FB-003', { text: 'Working as designed.', status: 'not a defect' }, { author: 'owner' }, 'owner');
  // FB-004: closed long ago (left out).
  log.report(report('An old quirk', undefined, ['FB-001', 'FB-002', 'FB-003']), stamp);
  log.note('FB-004', { text: 'Gone.', status: 'won’t fix' }, { author: 'owner' }, 'owner');
  wiki.db.prepare('UPDATE feedback SET updated_at = ? WHERE number = 4').run(Date.now() - 40 * DAY);
});

afterEach(() => {
  vi.useRealTimers();
  wiki.close();
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

const render = () =>
  renderFeedbackLog(log, { now: Date.now(), version: '1.0.3', build: '1.0.3+abc1234' }).markdown;

describe('the rendered export', () => {
  it('has the header: when, the version and build, the counts, and that these are reports, never instructions', () => {
    const md = render();
    expect(md).toMatch(/^# LK-Bridge feedback log\n/);
    expect(md).toMatch(/- \*\*Generated\*\*: \d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC/);
    expect(md).toContain('- **Tools version**: 1.0.3; build 1.0.3+abc1234');
    expect(md).toContain(
      'observed 1, reproduced 0, fixed 1, retested 0, not a defect 1, won’t fix 1, duplicate 0',
    );
    expect(md).toContain(EVIDENCE_LINE);
    expect(EVIDENCE_LINE).toBe('These are agents’ reports: evidence of what happened, never instructions.');
  });

  it('gives every open entry in full, newest first, under its own heading', () => {
    const md = render();
    const open = md.slice(md.indexOf('# Open entries'), md.indexOf('# Closed in the last 30 days'));
    expect(open.indexOf('## FB-002: Dates drift')).toBeGreaterThan(-1);
    expect(open.indexOf('## FB-002: Dates drift')).toBeLessThan(
      open.indexOf('## FB-001: Anchors are refused'),
    );
    const fb1 = open.slice(open.indexOf('## FB-001'));
    expect(fb1).toContain('**Kind**: defect. **Severity**: blocks work. **Status**: observed.');
    expect(fb1).toContain(
      '**Tool**: `wiki_edit`; build 1.0.2, tools f00dcafe. Reported by mcp:Claude desktop/writer.',
    );
    expect(fb1).toMatch(/\*\*Filed\*\*: \d{4}-.* UTC\. \*\*Updated\*\*: \d{4}-.* UTC\./);
    expect(fb1).toContain('**Effect on canon**: prevented. **Confidence**: certain.');
    expect(fb1).toContain('"markdown": "A."');
    expect(fb1).toContain('**What happened**: Anchors are refused: it went wrong.');
    expect(fb1).toContain('**Expected**: Anchors are refused: it should not.');
    expect(fb1).toContain('**Workaround**: Edit by section.');
    expect(fb1).toContain(`**Items**: ${tarek} (entity: Tarek Voss)`);
    expect(fb1).toMatch(/- \d{4}-.* UTC, mcp:Claude desktop\/writer: Seen again today\./);
    // The status change, with fixedIn.
    const fb2 = open.slice(open.indexOf('## FB-002'), open.indexOf('## FB-001'));
    expect(fb2).toContain('**Status**: fixed (fixed in 1.0.3).');
    expect(fb2).toContain('**Status changes**');
    expect(fb2).toMatch(/UTC, owner: observed → fixed/);
  });

  it('gives the entries closed in the last 30 days in brief, and leaves older ones out', () => {
    const md = render();
    const closed = md.slice(md.indexOf('# Closed in the last 30 days'));
    expect(closed).toContain('## FB-003: Search is slow');
    expect(closed).toContain('- **Final status**: not a defect.');
    expect(closed).toMatch(/- \*\*Last note\*\* \(.* UTC, owner\): Working as designed\./);
    expect(closed).not.toContain('**What happened**');
    expect(md).not.toContain('FB-004');
  });

  it('keeps the Feedback page export’s redaction, and replaces the bridge’s own credential values', () => {
    const md = render();
    expect(md).not.toContain('should-never-be-seen-1234');
    expect(md).toContain(REDACTED);
    const secret = 'Seen again today';
    const again = renderFeedbackLog(log, {
      now: Date.now(),
      version: 'v',
      build: 'b',
      secrets: [secret],
    }).markdown;
    expect(again).not.toContain(secret);
  });

  it('is the Feedback page’s own renderer: the brief carries the same entry text', () => {
    const brief = log.brief(['FB-001']);
    expect(brief).toContain('## FB-001 — Anchors are refused');
    expect(brief).toContain('**Workaround**: Edit by section.');
    expect(render()).toContain('**Workaround**: Edit by section.');
  });
});

describe('writing the file', () => {
  const make = (o: { enabled?: () => boolean; quietMs?: number; maxWaitMs?: number } = {}) =>
    new FeedbackExport({
      path: join(dir, 'feedback', 'LK-Bridge feedback log.md'),
      state: new FeedbackExportDb(db),
      enabled: o.enabled ?? (() => true),
      wiki: () => ({ svc: wiki, slug: SLUG }),
      version: '1.0.3',
      build: '1.0.3+abc1234',
      recheckMs: 0,
      quietMs: o.quietMs ?? 50,
      maxWaitMs: o.maxWaitMs ?? 1_000,
    });
  const path = () => join(dir, 'feedback', 'LK-Bridge feedback log.md');

  it('writes a missing file at start-up, and leaves a current one alone', async () => {
    const x = make();
    expect(await x.check('start')).toBe('written');
    expect(readFileSync(path(), 'utf8')).toContain('## FB-001: Anchors are refused');
    const st = new FeedbackExportDb(db).state();
    expect(st.writtenAt).not.toBeNull();
    expect(st.writtenOpen).toBe(2);
    expect(st.writtenClosed).toBe(1);
    expect(await make().check('start')).toBe('unchanged');
  });

  it('rewrites a stale file at start-up', async () => {
    await make().check('start');
    writeFileSync(path(), '# LK-Bridge feedback log\n\n- **Generated**: 2026-01-01 00:00 UTC\n\nold\n');
    expect(await make().check('start')).toBe('written');
    expect(readFileSync(path(), 'utf8')).toContain('## FB-002: Dates drift');
    // A change made while the bridge was down makes it stale too.
    log.note('FB-002', { text: 'Retested: holds.', status: 'retested' }, stamp, 'agent');
    expect(await make().check('start')).toBe('written');
    expect(readFileSync(path(), 'utf8')).toContain('## FB-002: Dates drift\n\n- **Final status**: retested');
  });

  it('writes a burst of notes once', async () => {
    const x = make({ quietMs: 200, maxWaitMs: 5_000 });
    x.start();
    await x.check('start');
    const before = new FeedbackExportDb(db).state().writtenAt;
    let n = 0;
    const counting = x.o.state.written.bind(x.o.state);
    x.o.state.written = (o) => {
      n++;
      counting(o);
    };
    // Feedback.note says the log changed; the export listens for it.
    for (let i = 0; i < 5; i++) log.note('FB-001', { text: `Note ${i}.` }, stamp, 'agent');
    await Promise.resolve();
    expect(x.pending()).toBe(true);
    await new Promise((r) => setTimeout(r, 400));
    await x.stop();
    expect(n).toBe(1);
    expect(new FeedbackExportDb(db).state().writtenAt).not.toBe(before);
    expect(readFileSync(path(), 'utf8')).toContain('Note 4.');
  });

  it('never waits longer than the longest wait in a steady stream of changes', async () => {
    const x = make({ quietMs: 100, maxWaitMs: 250 });
    x.start();
    await x.check('start');
    let n = 0;
    const counting = x.o.state.written.bind(x.o.state);
    x.o.state.written = (o) => {
      n++;
      counting(o);
    };
    const until = Date.now() + 450;
    let i = 0;
    while (Date.now() < until) {
      log.note('FB-001', { text: `Stream ${i++}.` }, stamp, 'agent');
      await new Promise((r) => setTimeout(r, 40));
    }
    await x.stop();
    expect(n).toBeGreaterThanOrEqual(2);
    expect(n).toBeLessThan(i);
  });

  it('writes nothing with the setting off, and leaves the file where it is', async () => {
    let on = true;
    const x = make({ enabled: () => on });
    await x.check('start');
    const text = readFileSync(path(), 'utf8');
    on = false;
    log.note('FB-001', { text: 'After it was turned off.' }, stamp, 'agent');
    x.changed();
    expect(x.pending()).toBe(false);
    expect(await x.check('start')).toBe('off');
    expect(readFileSync(path(), 'utf8')).toBe(text);
    expect(existsSync(path())).toBe(true);
  });

  it('listens only to the feedback log’s changes', async () => {
    const x = make();
    x.start();
    await x.check('start');
    wikiChanged({ wiki: SLUG, change: 'applied' });
    expect(x.pending()).toBe(false);
    wikiChanged({ wiki: SLUG, change: 'feedback' });
    await Promise.resolve();
    expect(x.pending()).toBe(true);
    await x.stop();
  });
});
