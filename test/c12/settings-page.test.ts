/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-explicit-any -- parsed JSON replies in tests */
/**
 * C1.2 (ADR 0100), on the real bridge (admin stack, mock LegendKeeper): a list setting on the Settings page in three
 * parts (defaults with Remove / Restore, additions with notes, new since you last looked with Acknowledge), the
 * effective list, plain-list conversion on save, validation, the navigation badge, the scalar settings'
 * default-changed notice, and the consumers (the clean-up scan, the retired-term check) seeing the effective list.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  DEFAULT_CLEANUP_PHRASE_PATTERNS,
  DEFAULT_RETIRED_TERM_STOPLIST,
} from '../../src/config/canon-defaults.js';
import { META_PREFIX, readMeta, writeMeta } from '../../src/config/layered-lists.js';
import { registryEntry } from '../../src/config/registry.js';
import { startAdminStack, type AdminStack } from '../admin/helpers.js';

const SYSTEM_A = String.raw`\bSystem (?:mechanics|ledger|records?)\b`;
const SYSTEM_B = String.raw`\bprogression ledger\b`;

const entry = (view: any, key: string) => view.entries.find((e: any) => e.key === key);
const config = async (s: AdminStack) => {
  const r = await s.get('/api/admin/settings/config');
  expect(r.status, r.text).toBe(200);
  return r.json;
};
const putList = (s: AdminStack, key: string, value: unknown) =>
  s.put(`/api/admin/settings/config/${key}/list`, { value, confirm: true });
const stored = (s: AdminStack, key: string): unknown => {
  const r = s.db.prepare('SELECT value FROM runtime_settings WHERE key = ?').get(`dash.cfg.${key}`) as
    { value: string } | undefined;
  return r ? JSON.parse(JSON.parse(r.value) as string) : undefined;
};

describe('list settings on the Settings page', () => {
  let s: AdminStack;
  beforeAll(async () => {
    s = await startAdminStack({ processEnv: { LOG_LEVEL: 'warn' } });
    await s.runtime.ready;
  });
  afterAll(async () => s?.close());

  it('shows the defaults, no additions, and the effective list', async () => {
    const e = entry(await config(s), 'CLEANUP_PHRASE_PATTERNS');
    expect(e.list.kind).toBe('patterns');
    expect(e.list.defaults.map((d: any) => d.value)).toEqual([...DEFAULT_CLEANUP_PHRASE_PATTERNS]);
    expect(e.list.defaults.every((d: any) => !d.removed)).toBe(true);
    expect(e.list.additions).toEqual([]);
    expect(e.list.effective).toEqual([...DEFAULT_CLEANUP_PHRASE_PATTERNS]);
    expect(entry(await config(s), 'RETIRED_TERM_STOPLIST').list.kind).toBe('terms');
    expect(entry(await config(s), 'CLEANUP_HEADING_PATTERNS').list).toBeDefined();
    // A scalar has no list part.
    expect(entry(await config(s), 'IMAGE_MAX_FRAMES').list).toBeUndefined();
  });

  it('saves additions with notes and removals only, and audits the change', async () => {
    const gone = DEFAULT_CLEANUP_PHRASE_PATTERNS[1]!;
    const r = await putList(s, 'CLEANUP_PHRASE_PATTERNS', {
      add: [{ value: SYSTEM_A, note: 'The System’s mechanics were retired (R1).' }, { value: SYSTEM_B }],
      remove: [gone],
    });
    expect(r.status, r.text).toBe(200);
    expect(r.json.entry.list.additions).toEqual([
      { value: SYSTEM_A, note: 'The System’s mechanics were retired (R1).' },
      { value: SYSTEM_B, note: null },
    ]);
    expect(r.json.entry.list.defaults.find((d: any) => d.value === gone).removed).toBe(true);
    expect(r.json.entry.list.effective).toEqual([
      ...DEFAULT_CLEANUP_PHRASE_PATTERNS.filter((p) => p !== gone),
      SYSTEM_A,
      SYSTEM_B,
    ]);
    expect(stored(s, 'CLEANUP_PHRASE_PATTERNS')).toEqual({
      add: [{ value: SYSTEM_A, note: 'The System’s mechanics were retired (R1).' }, { value: SYSTEM_B }],
      remove: [gone],
    });
    const audit = await s.get('/api/admin/audit?limit=5');
    expect(
      audit.json.entries.some(
        (a: any) => a.action === 'settings.config' && a.target === 'CLEANUP_PHRASE_PATTERNS',
      ),
    ).toBe(true);
  });

  it('refuses a pattern that does not compile, naming it', async () => {
    const r = await putList(s, 'CLEANUP_PHRASE_PATTERNS', {
      add: [{ value: 'ok' }, { value: String.raw`\b(open` }],
    });
    expect(r.status).toBe(400);
    expect(r.json.error.message).toMatch(/addition 2 \(“\\b\(open”\) is not a regular expression/u);
  });

  it('converts a plain list on save: the owner’s literal case is two additions, nothing removed', async () => {
    const r = await putList(s, 'CLEANUP_PHRASE_PATTERNS', [
      ...DEFAULT_CLEANUP_PHRASE_PATTERNS,
      SYSTEM_A,
      SYSTEM_B,
    ]);
    expect(r.status, r.text).toBe(200);
    expect(stored(s, 'CLEANUP_PHRASE_PATTERNS')).toEqual({
      add: [{ value: SYSTEM_A }, { value: SYSTEM_B }],
      remove: [],
    });
    // The value form of the ordinary edit route converts too (a plain JSON text, as an API caller would send).
    const plain = JSON.stringify([...DEFAULT_CLEANUP_PHRASE_PATTERNS.slice(1), SYSTEM_A]);
    const r2 = await s.put('/api/admin/settings/config/CLEANUP_PHRASE_PATTERNS', {
      value: plain,
      confirm: true,
    });
    expect(r2.status, r2.text).toBe(200);
    expect(stored(s, 'CLEANUP_PHRASE_PATTERNS')).toEqual({
      add: [{ value: SYSTEM_A }],
      remove: [DEFAULT_CLEANUP_PHRASE_PATTERNS[0]],
    });
  });

  it('the consumers see the effective list: the clean-up scan and the retired-term check', async () => {
    await putList(s, 'CLEANUP_PHRASE_PATTERNS', {
      add: [{ value: SYSTEM_A }],
      remove: [DEFAULT_CLEANUP_PHRASE_PATTERNS[0]],
    });
    const patterns = (s.runtime.cleanup as any).patterns() as { phrases: RegExp[] };
    const sources = patterns.phrases.map((p) => p.source);
    expect(sources).toContain(SYSTEM_A);
    expect(sources).not.toContain(DEFAULT_CLEANUP_PHRASE_PATTERNS[0]);
    expect(sources).toHaveLength(DEFAULT_CLEANUP_PHRASE_PATTERNS.length);

    // The stoplist: an added term is refused, a removed default is allowed.
    expect(() => s.runtime.inconsistencies.checkTerms(['swordmaster'])).not.toThrow();
    expect(() => s.runtime.inconsistencies.checkTerms(['married'])).toThrow();
    const r = await putList(s, 'RETIRED_TERM_STOPLIST', {
      add: [{ value: 'Swordmaster', note: 'too common' }],
      remove: ['married'],
    });
    expect(r.status, r.text).toBe(200);
    expect(() => s.runtime.inconsistencies.checkTerms(['swordmaster'])).toThrow();
    expect(() => s.runtime.inconsistencies.checkTerms(['married'])).not.toThrow();
    expect(DEFAULT_RETIRED_TERM_STOPLIST).toContain('married');
  });

  it('“new since you last looked”: appears after a defaults change, badges the navigation, clears on Acknowledge', async () => {
    // As if the bridge's defaults gained the last phrase pattern since the owner last looked.
    const key = 'CLEANUP_PHRASE_PATTERNS';
    const last = DEFAULT_CLEANUP_PHRASE_PATTERNS[DEFAULT_CLEANUP_PHRASE_PATTERNS.length - 1]!;
    writeMeta(s.db, key, { seen: DEFAULT_CLEANUP_PHRASE_PATTERNS.slice(0, -1) }, 'test', 1);
    let v = await config(s);
    expect(entry(v, key).list.newSince).toEqual([{ value: last, replaces: [] }]);
    expect(entry(v, key).list.defaults.find((d: any) => d.value === last).isNew).toBe(true);
    expect(v.attention).toEqual([key]);
    expect((await s.get('/api/admin/settings/attention')).json).toEqual({ count: 1, keys: [key] });

    const ack = await s.post(`/api/admin/settings/config/${key}/acknowledge`, {});
    expect(ack.status, ack.text).toBe(200);
    expect(ack.json.entry.list.newSince).toEqual([]);
    v = await config(s);
    expect(v.attention).toEqual([]);
    expect((await s.get('/api/admin/settings/attention')).json.count).toBe(0);
    expect(readMeta(s.db, key)?.seen).toEqual([...DEFAULT_CLEANUP_PHRASE_PATTERNS]);

    // A save is a look too.
    writeMeta(s.db, key, { seen: [] }, 'test', 1);
    expect((await s.get('/api/admin/settings/attention')).json.count).toBe(1);
    await putList(s, key, { add: [], remove: [] });
    expect((await s.get('/api/admin/settings/attention')).json.count).toBe(0);
  });

  it('a scalar’s changed default is shown beside it until acknowledged; its value is unchanged', async () => {
    const key = 'IMAGE_MAX_FRAMES';
    const put = await s.put(`/api/admin/settings/config/${key}`, { value: 150, confirm: true });
    expect(put.status, put.text).toBe(200);
    const dflt = registryEntry(key)!.default;
    expect(readMeta(s.db, key)).toEqual({ defaultAtSet: dflt });
    expect(entry(await config(s), key).defaultChanged).toBeUndefined();

    // As if the default had been 250 when the owner set it.
    writeMeta(s.db, key, { defaultAtSet: 250 }, 'test', 1);
    let e = entry(await config(s), key);
    expect(e.defaultChanged).toEqual({ from: 250, to: dflt });
    expect(e.value).toBe(150);
    expect((await config(s)).attention).toContain(key);

    const ack = await s.post(`/api/admin/settings/config/${key}/acknowledge`, {});
    expect(ack.status, ack.text).toBe(200);
    e = entry(await config(s), key);
    expect(e.defaultChanged).toBeUndefined();
    expect(e.value).toBe(150);
    expect(
      s.db.prepare('SELECT 1 FROM runtime_settings WHERE key = ?').get(`${META_PREFIX}${key}`),
    ).toBeDefined();
  });
});
