import { describe, expect, it } from 'vitest';
import { ConfigError, DEFAULT_TIER_LIMITS, loadConfig } from '../../src/config/index.js';

const base = {
  BRIDGE_PUBLIC_URL: 'https://lk.example.test',
  LK_API_KEY: 'test-key-not-real',
  LK_PROJECT_ID: 'proj_test',
  SESSION_SECRET: 'x'.repeat(32),
  JWT_SIGNING_KEY: 'y'.repeat(32),
};

describe('loadConfig', () => {
  it('applies plan defaults', () => {
    const c = loadConfig(base);
    expect(c.server).toMatchObject({ host: '127.0.0.1', port: 8787 });
    expect(c.lk.requireProjectForWrites).toBe(true);
    expect(c.governor.reserveFloors).toEqual({ interactive: 0.1, job: 0.25, maintenance: 0.5, bulk: 0.7 });
    expect(c.governor.bulkFloorSet).toBeNull();
    expect(c.governor).toMatchObject({ writeSpacingMs: 500, writeSpacingStretchedMs: 1200 });
    expect(c.lk.tierLimits).toEqual(DEFAULT_TIER_LIMITS);
  });

  it('parses booleans strictly and overrides tier limits', () => {
    const c = loadConfig({
      ...base,
      REQUIRE_PROJECT_FOR_WRITES: 'false',
      LK_TIER_LIMITS: '{"write-min":60,"upload":10}',
    });
    expect(c.lk.requireProjectForWrites).toBe(false);
    expect(c.lk.tierLimits['write-min']).toBe(60);
    expect(c.lk.tierLimits.upload).toBe(10);
    expect(c.lk.tierLimits['key-min']).toBe(300);
    expect(() => loadConfig({ ...base, REQUIRE_PROJECT_FOR_WRITES: 'maybe' })).toThrow(ConfigError);
    // W7a.5 (ADR 0145): a retired setting is ignored at load (it warns, never fails).
    expect(() => loadConfig({ ...base, LK_READ_ONLY: 'maybe', WRITERS_MAX: '9' })).not.toThrow();
  });

  it('rejects bad input and names variables without echoing values', () => {
    expect(() => loadConfig({})).toThrow(/BRIDGE_PUBLIC_URL/);
    // OPS2: projects are optional in the env file; an incomplete single-project form is still refused.
    expect(() => loadConfig({ ...base, LK_API_KEY: '', LK_PROJECT_ID: 'proj_x' })).toThrow(/LK_API_KEY/);
    expect(() => loadConfig({ ...base, LK_TIER_LIMITS: '{bad' })).toThrow(/LK_TIER_LIMITS/);
    expect(() => loadConfig({ ...base, LK_TIER_LIMITS: '{"nope":1}' })).toThrow(/LK_TIER_LIMITS/);
    expect(() => loadConfig({ ...base, RESERVE_FLOOR_INTERACTIVE: '0.9' })).toThrow(/RESERVE_FLOOR/);
    try {
      loadConfig({ ...base, SESSION_SECRET: 'secret-short' });
    } catch (e) {
      expect((e as Error).message).not.toContain('secret-short');
    }
  });

  // v3 F9 (ADR 0074): the bulk floor at load.
  describe('the bulk floor (RESERVE_FLOOR_BULK)', () => {
    it('is used as set, and must be at least the maintenance floor (the message names both)', () => {
      const c = loadConfig({ ...base, RESERVE_FLOOR_BULK: '0.8' });
      expect(c.governor.reserveFloors.bulk).toBe(0.8);
      expect(c.governor.bulkFloorSet).toBe(0.8);
      expect(() =>
        loadConfig({ ...base, RESERVE_FLOOR_MAINTENANCE: '0.6', RESERVE_FLOOR_BULK: '0.55' }),
      ).toThrow(/RESERVE_FLOOR_BULK \(0\.55\) is below RESERVE_FLOOR_MAINTENANCE \(0\.6\)/);
      expect(() => loadConfig({ ...base, RESERVE_FLOOR_BULK: '1.5' })).toThrow(/RESERVE_FLOOR_BULK/);
    });

    it('unset, follows an owner-raised maintenance floor instead of failing the start', () => {
      const c = loadConfig({ ...base, RESERVE_FLOOR_MAINTENANCE: '0.8' });
      expect(c.governor.reserveFloors).toMatchObject({ maintenance: 0.8, bulk: 0.8 });
      expect(c.governor.bulkFloorSet).toBeNull();
      expect(loadConfig({ ...base, RESERVE_FLOOR_BULK: '' }).governor.reserveFloors.bulk).toBe(0.7);
    });

    it('reaches the governor settings as P4', async () => {
      const { governorSettingsFrom } = await import('../../src/config/lk.js');
      const c = loadConfig({ ...base, RESERVE_FLOOR_MAINTENANCE: '0.75' });
      expect(governorSettingsFrom(c).reserveFloors).toEqual({ P0: 0, P1: 0.1, P2: 0.25, P3: 0.75, P4: 0.75 });
    });
  });

  // v3 F9 amendment 1 (ADR 0074): the daily tier's own floors at load.
  describe('the day floors (RESERVE_DAY_FLOOR_*)', () => {
    it('default to 2%, 5%, 10% and 15%, and reach the governor as its second row', async () => {
      const { governorSettingsFrom } = await import('../../src/config/lk.js');
      const c = loadConfig(base);
      expect(c.governor.dayReserveFloors).toEqual({
        interactive: 0.02,
        job: 0.05,
        maintenance: 0.1,
        bulk: 0.15,
      });
      const g = governorSettingsFrom(c);
      expect(g.dayReserveFloors).toEqual({ P0: 0, P1: 0.02, P2: 0.05, P3: 0.1, P4: 0.15 });
      // The minute and hour floors are unchanged by them.
      expect(g.reserveFloors).toEqual({ P0: 0, P1: 0.1, P2: 0.25, P3: 0.5, P4: 0.7 });
    });

    it('are used as set, independently of the minute and hour floors', () => {
      const c = loadConfig({
        ...base,
        RESERVE_FLOOR_MAINTENANCE: '0.6',
        RESERVE_DAY_FLOOR_MAINTENANCE: '0.12',
        RESERVE_DAY_FLOOR_BULK: '0.2',
      });
      expect(c.governor.dayReserveFloors).toEqual({
        interactive: 0.02,
        job: 0.05,
        maintenance: 0.12,
        bulk: 0.2,
      });
      expect(c.governor.reserveFloors).toMatchObject({ maintenance: 0.6, bulk: 0.7 });
    });

    it('must keep the order interactive <= job <= maintenance <= bulk (the message names the pair)', () => {
      expect(() => loadConfig({ ...base, RESERVE_DAY_FLOOR_BULK: '0.05' })).toThrow(
        /RESERVE_DAY_FLOOR_\*: The day floor for bulk \(5%\) is below the day floor for maintenance \(10%\)/,
      );
      expect(() => loadConfig({ ...base, RESERVE_DAY_FLOOR_INTERACTIVE: '0.06' })).toThrow(
        /day floor for job \(5%\) is below the day floor for interactive \(6%\)/,
      );
      expect(() => loadConfig({ ...base, RESERVE_DAY_FLOOR_JOB: '2' })).toThrow(/RESERVE_DAY_FLOOR_JOB/);
    });
  });
});
