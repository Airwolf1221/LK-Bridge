/**
 * W2b (ADR 0108): the image budgets' source images, generated once into a directory (and kept there, so the 1× and 3×
 * runs, and a later run with WIKI_PERF_IMAGES set, share them). Each is distinct (its pixels follow its name), about
 * Arkona's mean size (some 450 KB): half JPEG, three in ten already WebP (stored byte for byte), two in ten PNG.
 * Generated before any timing starts, in the test's own process, never the import's. `index.json` holds each one's
 * SHA-256 (the snapshot store's name for it; lkworld.ts reads it).
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';

const formatOf = (key: string): 'jpeg' | 'webp' | 'png' => {
  const n = createHash('sha256').update(key).digest()[0]! % 10;
  return n < 5 ? 'jpeg' : n < 8 ? 'webp' : 'png';
};

function pixels(key: string, width: number, height: number, noise: number): Buffer {
  const b = Buffer.alloc(width * height * 3);
  let x = createHash('sha256').update(key).digest().readUInt32LE(0) || 1;
  const tint = x & 255;
  for (let y = 0; y < height; y++)
    for (let i = 0; i < width; i++) {
      x ^= x << 13;
      x >>>= 0;
      x ^= x >>> 17;
      x ^= x << 5;
      x >>>= 0;
      const n = x & noise;
      const o = (y * width + i) * 3;
      b[o] = ((i * 255) / width + n) & 255;
      b[o + 1] = ((y * 255) / height + n) & 255;
      b[o + 2] = (i + y + tint) ^ n;
    }
  return b;
}

async function one(dir: string, key: string): Promise<void> {
  const path = join(dir, key);
  if (existsSync(path)) return;
  const format = formatOf(key);
  const [w, h, noise] = format === 'png' ? [640, 480, 7] : [1200, 900, 31];
  const img = sharp(pixels(key, w, h, noise), { raw: { width: w, height: h, channels: 3 } });
  const out =
    format === 'jpeg'
      ? await img.jpeg({ quality: 88 }).toBuffer()
      : format === 'webp'
        ? await img.webp({ quality: 85 }).toBuffer()
        : await img.png({ compressionLevel: 6 }).toBuffer();
  writeFileSync(path, out);
}

/** Makes sure every named image exists in `dir`; their count, total size and formats. */
export async function ensureImages(
  dir: string,
  keys: readonly string[],
  concurrency = 4,
): Promise<{ count: number; bytes: number; formats: Record<string, number> }> {
  mkdirSync(dir, { recursive: true });
  let next = 0;
  await Promise.all(
    Array.from({ length: concurrency }, async () => {
      while (next < keys.length) await one(dir, keys[next++]!);
    }),
  );
  const formats: Record<string, number> = {};
  const indexPath = join(dir, 'index.json');
  const index = (existsSync(indexPath) ? JSON.parse(readFileSync(indexPath, 'utf8')) : {}) as Record<
    string,
    string
  >;
  let bytes = 0;
  for (const k of keys) {
    bytes += statSync(join(dir, k)).size;
    index[k] ??= createHash('sha256')
      .update(readFileSync(join(dir, k)))
      .digest('hex');
    const f = formatOf(k);
    formats[f] = (formats[f] ?? 0) + 1;
  }
  writeFileSync(indexPath, JSON.stringify(index));
  return { count: keys.length, bytes, formats };
}
