/**
 * C1.1 (ADR 0099): the dashboard is never a dead end. No owner-facing string in the dashboard's pages, or in the
 * modules the owner's Fix, Accept and Edit and apply run through, tells the owner to do it "by hand". (W7a.2 removed
 * the pages that were checked to name no agent tool.) Comments are not checked (they speak to developers).
 */
import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const root = new URL('../../', import.meta.url);
const read = (p: string) => readFileSync(new URL(p, root), 'utf8');

/** The file's lines that are code (line and block comments left out), with their numbers. */
function codeLines(text: string): { n: number; line: string }[] {
  const out: { n: number; line: string }[] = [];
  let inBlock = false;
  text.split('\n').forEach((raw, k) => {
    let line = raw;
    if (inBlock) {
      const end = line.indexOf('*/');
      if (end < 0) return;
      line = line.slice(end + 2);
      inBlock = false;
    }
    const open = line.indexOf('/*');
    if (open >= 0 && !/['"`][^'"`]*\/\*/u.test(line)) {
      const end = line.indexOf('*/', open + 2);
      if (end < 0) {
        inBlock = true;
        line = line.slice(0, open);
      } else line = line.slice(0, open) + line.slice(end + 2);
    }
    if (/^\s*\/\//u.test(line)) return;
    line = line.replace(/(^|[^:'"`])\/\/.*$/u, '$1');
    if (line.trim()) out.push({ n: k + 1, line });
  });
  return out;
}

const hits = (files: readonly string[], re: RegExp) =>
  files.flatMap((f) =>
    codeLines(read(f))
      .filter((l) => re.test(l.line))
      .map((l) => `${f}:${l.n}: ${l.line.trim()}`),
  );

const UI_PAGES = readdirSync(new URL('ui/src/pages/', root))
  .filter((f) => f.endsWith('.tsx'))
  .map((f) => `ui/src/pages/${f}`);

/** The modules the owner's actions on these items run through (their messages reach the dashboard). */
const OWNER_PATHS = [
  'src/text/span-edit.ts',
  'src/text/block-write.ts',
  'src/markdown/inline-edit.ts',
  'src/cleanup/write.ts',
  'src/inconsistencies/fix.ts',
  'src/consistency/fix.ts',
  'src/chronology/prose-fix.ts',
  'src/chronology/prose-runner.ts',
];

describe('the dashboard is never a dead end', () => {
  it('no dashboard page tells the owner to do it “by hand”', () => {
    expect(hits(UI_PAGES, /by hand/iu)).toEqual([]);
  });

  it('no message on the owner’s Fix, Accept or Edit and apply path says “by hand”', () => {
    expect(hits(OWNER_PATHS, /by hand/iu)).toEqual([]);
  });

  // W7a.2 (ADR 0145) removed the pages for clean-up, inconsistencies, legacy and prose dates and Edit and apply, and
  // their routes, so the check that those pages named no agent tool went with them (Proposals and Tool calls still name
  // write_page and set_facts: they show the history of calls made before).

  it('NOT_ONE_PIECE is gone: no planner refuses a span split by formatting', () => {
    const src = readdirSync(new URL('src/', root), { recursive: true })
      .map(String)
      .filter((f) => f.endsWith('.ts'))
      .map((f) => `src/${f}`);
    expect(hits(src, /NOT_ONE_PIECE/u)).toEqual([]);
  });
});
