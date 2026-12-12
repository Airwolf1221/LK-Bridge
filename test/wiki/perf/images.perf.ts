/**
 * W2b (ADR 0108): the image pass's budgets. The LK-shaped world (lkworld.ts) with every image's bytes in the snapshot
 * store: about 700 distinct images and 350 MB at 1× (Arkona: some 700 and 315 MB), half JPEG, three in ten already WebP,
 * two in ten PNG, each distinct; and the same at three times. Each import runs in a fresh process (image-probe.ts) at
 * the default two conversions at once:
 *
 * - peak memory (maximum resident set) of the whole import, images included: under 1 GB, at 1× and at 3×;
 * - an unchanged re-run: under 30 seconds, writing nothing, reading no image's bytes and converting nothing;
 * - every image held, none missing; WebP stored byte for byte; the first run's time reported at both sizes.
 *
 * The source images are generated once, before any timing, into WIKI_PERF_IMAGES (kept, to iterate) or a temporary
 * directory (removed afterwards).
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { ensureImages } from './imagegen.js';
import { lkWorld } from './lkworld.js';
import { MULTIPLIER, record, stats, summarise } from './results.js';

interface Pass {
  listed: { total: number };
  local: number;
  missing: number;
  firstMissing: unknown;
  refused: number;
  bytes: { fromSnapshots: number; fetched: number; reused: number };
  files: { total: number; written: number; converted: number; webpPassthrough: number; shared: number };
  ms: { total: number; converting: number };
  stored: { n: number; bytes: number };
}
interface Probe {
  scale: number;
  counts: Record<string, number>;
  ms: number;
  maxRssMB: number;
  againMs: number;
  againRevisions: number;
  failures: number;
  images: Pass;
  again: Omit<Pass, 'listed' | 'local' | 'missing' | 'firstMissing' | 'refused' | 'stored'>;
}

const probe = fileURLToPath(new URL('./image-probe.ts', import.meta.url));
const kept = process.env.WIKI_PERF_IMAGES;
const images = kept ?? mkdtempSync(join(tmpdir(), 'wiki-perf-images-'));
const dirs: string[] = [];
const lines: string[] = [];

afterAll(() => {
  summarise('Wiki images (W2b)', lines.join(' '));
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  if (!kept) rmSync(images, { recursive: true, force: true });
});

const once = (name: string, value: number, unit: 'ms' | 'MB', limit: number | null) => {
  const m = record({ name, unit, ...stats([value]), budget: limit });
  console.log(
    `${name}: ${value.toFixed(1)} ${unit}${limit === null ? '' : ` (budget ${limit} ${unit} × ${MULTIPLIER})`}`,
  );
  if (limit !== null) expect(m.p95, name).toBeLessThanOrEqual(limit * MULTIPLIER);
};

async function run(scale: number): Promise<Probe> {
  const source = await ensureImages(images, lkWorld(scale, 1, images).imageKeys);
  const dir = mkdtempSync(join(tmpdir(), `wiki-images-${scale}x-`));
  dirs.push(dir);
  const text = execFileSync(process.execPath, ['--import', 'tsx', probe, String(scale), dir, images], {
    encoding: 'utf8',
    maxBuffer: 1 << 22,
    timeout: 1_800_000,
  });
  const out = JSON.parse(text.trim().split('\n').at(-1)!) as Probe;
  rmSync(join(dir, 'wiki-images'), { recursive: true, force: true });
  const p = out.images;
  expect(out.failures).toBe(0);
  expect(p.listed.total).toBe(source.count);
  expect(p.missing, JSON.stringify(p.firstMissing)).toBe(0);
  expect(p.refused).toBe(0);
  expect(p.local).toBe(source.count);
  expect(p.bytes).toEqual({ fromSnapshots: source.count, fetched: 0, reused: 0 });
  expect(p.files.written).toBe(source.count);
  expect(p.files.webpPassthrough).toBe(source.formats.webp ?? 0);
  expect(p.files.converted).toBe(source.count - (source.formats.webp ?? 0));
  // The unchanged re-run: nothing written, no bytes read, nothing converted.
  expect(out.againRevisions).toBe(0);
  expect(out.again.bytes).toEqual({ fromSnapshots: 0, fetched: 0, reused: source.count });
  expect(out.again.files.written).toBe(0);
  expect(out.again.ms.converting).toBe(0);
  lines.push(
    `${scale}×: ${source.count} images, ${(source.bytes / 1048576).toFixed(0)} MB in (${(p.stored.bytes / 1048576).toFixed(0)} MB stored); import ${(out.ms / 1000).toFixed(1)} s (images ${(p.ms.total / 1000).toFixed(1)} s), peak ${out.maxRssMB.toFixed(0)} MB, unchanged re-run ${(out.againMs / 1000).toFixed(1)} s.`,
  );
  return out;
}

describe('the image pass', () => {
  it('1× Arkona: under 1 GB; an unchanged re-run under 30 s, writing and reading nothing', async () => {
    const out = await run(1);
    once('images 1× import time', out.ms, 'ms', null);
    once('images 1× image pass time', out.images.ms.total, 'ms', null);
    once('images 1× peak memory', out.maxRssMB, 'MB', 1_024);
    once('images 1× unchanged re-run', out.againMs, 'ms', 30_000);
  }, 1_800_000);

  it('3× Arkona: under 1 GB; an unchanged re-run under 30 s, writing and reading nothing', async () => {
    const out = await run(3);
    once('images 3× import time', out.ms, 'ms', null);
    once('images 3× image pass time', out.images.ms.total, 'ms', null);
    once('images 3× peak memory', out.maxRssMB, 'MB', 1_024);
    once('images 3× unchanged re-run', out.againMs, 'ms', 30_000);
  }, 1_800_000);
});
