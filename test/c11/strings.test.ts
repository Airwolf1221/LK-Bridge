/**
 * C1.1 (ADR 0099): the dashboard is never a dead end. No owner-facing string in the dashboard's pages, or in the
 * modules the owner's Fix, Accept and Edit and apply run through, tells the owner to do it "by hand"; the dashboard's
 * pages for these items name no agent tool. Comments are not checked (they speak to developers).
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
  'src/admin/routes/cleanup.ts',
  'src/admin/routes/inconsistencies.ts',
];

const TOOL_NAMES =
  /\b(?:cleanup_(?:apply|propose|context|queue)|inconsistency_[a-z_]+|chronology_prose_fix|legacy_date_set_kind|write_page|update_document|read_document|set_facts|lk_api_[a-z]+)\b/u;

describe('the dashboard is never a dead end', () => {
  it('no dashboard page tells the owner to do it “by hand”', () => {
    expect(hits(UI_PAGES, /by hand/iu)).toEqual([]);
  });

  it('no message on the owner’s Fix, Accept or Edit and apply path says “by hand”', () => {
    expect(hits(OWNER_PATHS, /by hand/iu)).toEqual([]);
  });

  it('the pages for clean-up, inconsistencies, legacy dates, prose dates and Edit and apply name no agent tool', () => {
    const pages = [
      'ui/src/pages/cleanup.tsx',
      'ui/src/pages/inconsistencies.tsx',
      'ui/src/pages/edit-apply.tsx',
      'ui/src/pages/chronology-prose.tsx',
      'ui/src/pages/chronology.tsx',
      'ui/src/pages/consistency-pick.tsx',
    ];
    expect(hits(pages, TOOL_NAMES)).toEqual([]);
  });

  it('NOT_ONE_PIECE is gone: no planner refuses a span split by formatting', () => {
    const src = readdirSync(new URL('src/', root), { recursive: true })
      .map(String)
      .filter((f) => f.endsWith('.ts'))
      .map((f) => `src/${f}`);
    expect(hits(src, /NOT_ONE_PIECE/u)).toEqual([]);
  });
});
