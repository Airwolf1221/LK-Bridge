/**
 * R4 B5: the template list's freshness, in the registry. The owner's report: the stored list was 10 days old and lacked
 * two templates, so a tool refused a template the owner had made as missing. The list is now read again daily at P3 (the
 * `templates-refresh` maintenance job, through `refreshTemplatesNow`), and once, at P1, before a template is refused as
 * missing (`ensureTemplates`), unless it was read in the last minute. Each such read is audited as the system's, with why.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { createRegistry } from '../../src/registry/index.js';
import { TEMPLATES_FRESH_MS } from '../../src/registry/commands.js';
import type { JobEngine } from '../../src/jobs/engine.js';
import { TEMPLATES, world, type World } from './helpers.js';

let w: World | undefined;
afterEach(() => {
  w?.close();
  w = undefined;
});

const OLD = TEMPLATES.slice(0, 2);
const MADE_SINCE = TEMPLATES[2]!;

describe('the template list read again (R4 B5)', () => {
  it('a template missing from the list is read for once; a fresh list is not read again for a minute', async () => {
    w = world(['alpha']);
    const reg = w.registry.forProject('alpha');
    let reads = 0;
    w.templates.alpha = OLD;
    const readTemplates = w.templates;
    // Count the reads (the world's readTemplates answers from `w.templates`).
    const counted = new Proxy(readTemplates, {
      get(t, p) {
        if (p === 'alpha') reads++;
        return Reflect.get(t, p) as unknown;
      },
    });
    w.templates = counted;

    // Never read: the first ask reads.
    await reg.commands.ensureTemplates({ ids: [OLD[0]!.id], reason: 'test' });
    expect(reads).toBe(1);
    // In the list: no read.
    await reg.commands.ensureTemplates({ ids: [OLD[1]!.id], reason: 'test' });
    expect(reads).toBe(1);

    // The owner makes a template in LegendKeeper. Asked for within the minute: the list is fresh, no read (the template
    // a caller asks for and does not find is then refused, after at most one read a minute).
    w.templates.alpha = [...OLD, MADE_SINCE];
    await reg.commands.ensureTemplates({ ids: [MADE_SINCE.id], reason: 'test' });
    expect(reads).toBe(1);
    expect(reg.store.templates().templates.map((t) => t.id)).not.toContain(MADE_SINCE.id);

    // Past the minute: one read, and the list holds it (saved for every tool).
    await w.clock.advance(TEMPLATES_FRESH_MS + 1);
    const snap = await reg.commands.ensureTemplates({
      names: [MADE_SINCE.name],
      reason: 'create_index: the template was missing',
    });
    expect(reads).toBe(2);
    expect(snap.templates.map((t) => t.id)).toContain(MADE_SINCE.id);
    expect(reg.store.templates().templates.map((t) => t.id)).toContain(MADE_SINCE.id);
    const audit = w.audits.filter((a) => a.action === 'registry.templates_refresh').at(-1)!;
    expect(audit.after).toMatchObject({
      reason: 'create_index: the template was missing',
      priority: 'P1',
      added: [MADE_SINCE.name],
    });
  });

  it('the daily refresh reads every page at P3 through the governor', async () => {
    w = world(['alpha']);
    const priorities: string[] = [];
    const engine = {
      internalRead: (_p: string, op: string, _params: unknown, o: { priority?: string }) => {
        expect(op).toBe('listTemplates');
        priorities.push(String(o.priority));
        return Promise.resolve({ data: TEMPLATES, hasMore: false });
      },
    } as unknown as Pick<JobEngine, 'internalRead'>;
    const reg = createRegistry({
      db: w.db,
      tree: w.tree,
      audit: { audit: () => undefined },
      now: () => w!.clock.now(),
      engine,
    }).forProject('alpha');
    const s = await reg.commands.refreshTemplatesNow({ priority: 'P3', reason: 'the daily refresh' });
    expect(priorities).toEqual(['P3']);
    expect(s.templates).toHaveLength(TEMPLATES.length);
    // The owner's own refresh, and a tool's, stay at P1.
    await reg.commands.refreshTemplates('owner');
    expect(priorities).toEqual(['P3', 'P1']);
  });

  it('a read that fails keeps the list as it was, with the error', async () => {
    w = world(['alpha']);
    const reg = w.registry.forProject('alpha');
    w.templates.alpha = OLD;
    await reg.commands.refreshTemplatesNow({ priority: 'P3', reason: 'the daily refresh' });
    w.templates = new Proxy(
      {},
      {
        get() {
          throw new Error('LegendKeeper did not answer');
        },
      },
    );
    await w.clock.advance(TEMPLATES_FRESH_MS + 1);
    const s = await reg.commands.ensureTemplates({ ids: ['missing01'], reason: 'test' });
    expect(s.error).toMatch(/did not answer/);
    expect(s.templates.map((t) => t.id)).toEqual(OLD.map((t) => t.id));
  });
});
