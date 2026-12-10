/**
 * C1.2 (ADR 0100), part 4: every consumer of a layered list setting reads the effective list through one helper
 * (`effectiveList`); nothing reads the raw stored value. A source scan: the raw value's names (the tool settings'
 * properties, the variables and their `dash.cfg.` keys) appear only where the configuration is defined and loaded, and
 * in the helper's own calls.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { LAYERED_LISTS } from '../../src/config/layered-lists.js';

const ROOT = new URL('../../', import.meta.url).pathname;

function files(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...files(p));
    else if (/\.(?:ts|tsx)$/u.test(name)) out.push(p);
  }
  return out;
}

const PROPS: Record<string, string> = {
  CLEANUP_HEADING_PATTERNS: 'cleanupHeadingPatterns',
  CLEANUP_PHRASE_PATTERNS: 'cleanupPhrasePatterns',
  RETIRED_TERM_STOPLIST: 'retiredTermStoplist',
};

/** Where the raw value may be named: the configuration's definition, loading, registry and the helper itself. */
const DEFINES = new Set([
  'src/config/tools.ts',
  'src/config/live.ts',
  'src/config/registry.ts',
  'src/config/canon-defaults.ts',
  'src/config/layered-lists.ts',
  'src/config/default-notices.ts',
]);

describe('consumers read the effective list through one helper', () => {
  it('every layered list setting has a tool-settings property', () => {
    expect(Object.keys(PROPS).sort()).toEqual(Object.keys(LAYERED_LISTS).sort());
  });

  it('nothing outside the configuration reads the raw value but through effectiveList', () => {
    const offenders: string[] = [];
    for (const f of [...files(join(ROOT, 'src')), ...files(join(ROOT, 'ui/src'))]) {
      const rel = relative(ROOT, f);
      if (DEFINES.has(rel)) continue;
      const lines = readFileSync(f, 'utf8').split('\n');
      lines.forEach((line, i) => {
        if (/^\s*(?:\/\/|\*|\/\*)/u.test(line)) return; // comments
        for (const [key, prop] of Object.entries(PROPS)) {
          const viaHelper = new RegExp(`effectiveList\\(\\s*'${key}'\\s*,\\s*[\\w.]*\\.${prop}\\s*\\)`, 'u');
          if (new RegExp(`\\.${prop}\\b`, 'u').test(line) && !viaHelper.test(line))
            offenders.push(`${rel}:${i + 1}: ${line.trim()}`);
          if (new RegExp(`dash\\.cfg\\.${key}\\b`, 'u').test(line))
            offenders.push(`${rel}:${i + 1}: ${line.trim()}`);
          if (new RegExp(`\\b(?:env|process\\.env)(?:\\.${key}\\b|\\['${key}'\\])`, 'u').test(line))
            offenders.push(`${rel}:${i + 1}: ${line.trim()}`);
        }
      });
    }
    expect(offenders).toEqual([]);
  });

  it('the consumers take effective lists, not raw text', () => {
    const src = (p: string) => readFileSync(join(ROOT, p), 'utf8');
    expect(src('src/cleanup/lint.ts')).toMatch(/headingPatterns: \(\) => readonly string\[\]/u);
    expect(src('src/cleanup/service.ts')).toMatch(/phrasePatterns: \(\) => readonly string\[\]/u);
    expect(src('src/inconsistencies/service.ts')).toMatch(/retiredStoplist\?: \(\) => readonly string\[\]/u);
    const runtime = src('src/runtime.ts');
    for (const [key, prop] of Object.entries(PROPS))
      expect(runtime).toContain(`effectiveList('${key}', toolsSettings.${prop})`);
  });
});
