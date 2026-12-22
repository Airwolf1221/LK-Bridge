/**
 * #251: `npm run review:facts` gathers the facts the review task chooses its tier from, here from fixture diffs and
 * fixture pull requests (no GitHub, no `gh`, no git).
 */
import { describe, expect, it } from 'vitest';
import {
  LIGHT_MAX_LINES,
  ciOf,
  entryIds,
  findRegressionTest,
  formatReport,
  gatherFacts,
  numberingClashes,
  parseDiff,
  removedTestLines,
  secretKeysOf,
  type Context,
  type PrInfo,
} from '../../scripts/review-facts.js';

const pr = (over: Partial<PrInfo> = {}): PrInfo => ({
  number: 300,
  title: 'A small fix',
  branch: 'fix/300',
  body: 'Fixes #299',
  headSha: 'a'.repeat(40),
  base: 'main',
  draft: false,
  mergeable: true,
  mergeableState: 'clean',
  ...over,
});

const ctx = (over: Partial<Context> = {}): Context => ({
  basePaths: [
    'src/wiki/migrations/0049_revision_provenance.sql',
    'src/wiki/migrations/0050_source_boundary_approvals.sql',
    'docs/adr/0161-exact-source-boundary-approvals.md',
  ],
  otherPrs: [],
  secretKeys: new Set(['SESSION_SECRET']),
  ci: { state: 'success', conclusion: 'success', url: 'https://github.com/o/r/actions/runs/777' },
  ...over,
});

/** A unified diff of a modified file: `lines` are the hunk's lines with their ` `, `+` or `-` prefix. */
const modified = (path: string, oldStart: number, lines: string[]): string => {
  const old = lines.filter((l) => !l.startsWith('+')).length;
  const now = lines.filter((l) => !l.startsWith('-')).length;
  return [
    `diff --git a/${path} b/${path}`,
    'index 1111111..2222222 100644',
    `--- a/${path}`,
    `+++ b/${path}`,
    `@@ -${oldStart},${old} +${oldStart},${now} @@ context`,
    ...lines,
  ].join('\n');
};

/** A unified diff of a new file. */
const added = (path: string, lines: string[]): string =>
  [
    `diff --git a/${path} b/${path}`,
    'new file mode 100644',
    'index 0000000..3333333',
    '--- /dev/null',
    `+++ b/${path}`,
    `@@ -0,0 +1,${lines.length} @@`,
    ...lines.map((l) => `+${l}`),
  ].join('\n');

const src = modified('src/wiki/search.ts', 10, [
  ' const a = 1;',
  '-const b = 2;',
  '+const b = 3;',
  ' const c = 4;',
]);

describe('the diff', () => {
  it('numbers removed lines by the old file and added lines by the new', () => {
    const [f] = parseDiff(
      modified('test/unit/x.test.ts', 40, [' a', '-b', '-c', '+B', ' d', '+e', ' f']) +
        '\n\\ No newline at end of file\n',
    );
    expect(f).toMatchObject({ path: 'test/unit/x.test.ts', status: 'modified', added: 2, removed: 2 });
    const removed = f!.hunks[0]!.lines.filter((l) => l.kind === '-').map((l) => [l.oldLine, l.text]);
    const add = f!.hunks[0]!.lines.filter((l) => l.kind === '+').map((l) => [l.newLine, l.text]);
    expect(removed).toEqual([
      [41, 'b'],
      [42, 'c'],
    ]);
    expect(add).toEqual([
      [41, 'B'],
      [43, 'e'],
    ]);
  });

  it('reads new, deleted and renamed files', () => {
    const files = parseDiff(
      [
        added('src/new.ts', ['x']),
        'diff --git a/test/old.test.ts b/test/old.test.ts',
        'deleted file mode 100644',
        'index 4444444..0000000',
        '--- a/test/old.test.ts',
        '+++ /dev/null',
        '@@ -1,2 +0,0 @@',
        "-it('keeps', () => {",
        '-});',
        'diff --git a/src/a.ts b/src/b.ts',
        'similarity index 100%',
        'rename from src/a.ts',
        'rename to src/b.ts',
      ].join('\n'),
    );
    expect(files.map((f) => [f.path, f.status, f.oldPath, f.added, f.removed])).toEqual([
      ['src/new.ts', 'added', null, 1, 0],
      ['test/old.test.ts', 'deleted', null, 0, 2],
      ['src/b.ts', 'renamed', 'src/a.ts', 0, 0],
    ]);
  });
});

describe('tests weakened', () => {
  it('reports every removed test line in full, with its file and line', () => {
    const diff = [
      modified('test/wiki/edit.test.ts', 120, [
        "   it('refuses a stale If-Match', async () => {",
        '-    expect(r.status).toBe(412);',
        '+    expect(r.status).toBeGreaterThan(399);',
        '   });',
      ]),
      src,
    ].join('\n');
    const facts = gatherFacts(pr(), parseDiff(diff), ctx());
    expect(facts.removedTests).toEqual([
      {
        path: 'test/wiki/edit.test.ts',
        line: 121,
        text: '    expect(r.status).toBe(412);',
        fileDeleted: false,
      },
    ]);
    const report = formatReport(facts);
    expect(report).toContain('test/wiki/edit.test.ts:121: -    expect(r.status).toBe(412);');
    expect(report).not.toMatch(/Tests weakened\?.*\n {3}None/);
  });

  it('says "None" for a diff that only adds test lines (the `---` header is not a removed line)', () => {
    const diff = [
      modified('test/wiki/edit.test.ts', 120, ['   });', "+  it('a new case', () => {});", ' });']),
      added('test/wiki/new.test.ts', ["it('one', () => {});"]),
      src,
    ].join('\n');
    const facts = gatherFacts(pr(), parseDiff(diff), ctx());
    expect(facts.removedTests).toEqual([]);
    expect(formatReport(facts)).toMatch(
      /3\. Tests weakened\? \(every removed or changed line under test\/\)\n {3}None\n/,
    );
  });

  it('reports the lines of a deleted test file, and leaves removed source lines out', () => {
    const files = parseDiff(
      [
        'diff --git a/test/old.test.ts b/test/old.test.ts',
        'deleted file mode 100644',
        '--- a/test/old.test.ts',
        '+++ /dev/null',
        '@@ -1 +0,0 @@',
        "-it('keeps', () => {});",
        src,
      ].join('\n'),
    );
    expect(removedTestLines(files)).toEqual([
      { path: 'test/old.test.ts', line: 1, text: "it('keeps', () => {});", fileDeleted: true },
    ]);
  });
});

describe('regression tests', () => {
  it('finds the FB entries in the title, branch and body', () => {
    expect(
      entryIds(pr({ title: 'FB-135: a tab', branch: 'fix/249', body: 'Fixes #249 (FB-135, FB-7)' })),
    ).toEqual(['FB-135', 'FB-7']);
  });

  it('finds a test named "FB-NNN …", on one line or wrapped after `it(`, and not a longer number', () => {
    const files = parseDiff(
      [
        added('test/wiki/holders.test.ts', [
          "it('FB-1350 is another entry', () => {});",
          "expect(entry).toBe('FB-135');",
          'it(',
          "  'FB-135 a rank lists its holders, current then former, in a long name prettier wrapped',",
          '  () => {},',
          ');',
        ]),
        src,
      ].join('\n'),
    );
    expect(findRegressionTest(files, 'FB-135')).toBe('test/wiki/holders.test.ts:4');
    expect(findRegressionTest(files, 'FB-136')).toBeNull();
  });

  it('names a found FB test, and says so when none is added', () => {
    const diff = [
      added('test/wiki/holders.test.ts', ["  it('FB-135 a rank lists its holders', () => {"]),
      src,
    ].join('\n');
    const report = formatReport(
      gatherFacts(pr({ title: 'FB-135: a tab', body: 'Fixes #249 and FB-132' }), parseDiff(diff), ctx()),
    );
    expect(report).toContain('FB-135: yes, test/wiki/holders.test.ts:1');
    expect(report).toContain('FB-132: NO test named "FB-132 …" is added');
  });

  it('does not count a test only in a source file or a removed line', () => {
    const files = parseDiff(
      [
        added('src/wiki/x.ts', ["it('FB-9 not a test file', () => {});"]),
        modified('test/a.test.ts', 1, ["-it('FB-9 removed', () => {});", "+it('kept', () => {});"]),
      ].join('\n'),
    );
    expect(findRegressionTest(files, 'FB-9')).toBeNull();
  });
});

describe('the tier', () => {
  it('is light for a small change with no heavy file', () => {
    const facts = gatherFacts(pr(), parseDiff(src), ctx());
    expect(facts.tier).toBe('light');
    expect(formatReport(facts)).toContain(
      '9. Tier\n   light: no heavy change, no numbering clash, 2 changed lines',
    );
  });

  it('a new migration forces `full`', () => {
    const diff = [
      added('src/wiki/migrations/0051_holders.sql', ['CREATE TABLE holders (id TEXT);']),
      src,
    ].join('\n');
    const facts = gatherFacts(pr(), parseDiff(diff), ctx());
    expect(facts.heavy.newMigrations).toEqual([
      { path: 'src/wiki/migrations/0051_holders.sql', number: '0051' },
    ]);
    expect(facts.tier).toBe('full');
    expect(facts.reasons).toEqual(['a migration']);
    const report = formatReport(facts);
    expect(report).toContain('new migration 0051: src/wiki/migrations/0051_holders.sql');
    expect(report).toContain('9. Tier\n   full: a migration');
  });

  it(`a ${LIGHT_MAX_LINES + 1}-line diff forces \`full\`; ${LIGHT_MAX_LINES} lines stays light`, () => {
    const lines = (n: number): string[] => Array.from({ length: n }, (_, i) => `export const v${i} = ${i};`);
    const big = gatherFacts(pr(), parseDiff(added('src/wiki/big.ts', lines(LIGHT_MAX_LINES + 1))), ctx());
    expect(big.total.lines).toBe(301);
    expect(big.tier).toBe('full');
    expect(big.reasons).toEqual(['301 changed lines (over 300)']);
    const edge = gatherFacts(pr(), parseDiff(added('src/wiki/big.ts', lines(LIGHT_MAX_LINES))), ctx());
    expect(edge.tier).toBe('light');
  });

  it('a start-up pass, an ADR, PLAN, sign-in and the core wiki files each force `full`', () => {
    const cases: [string, string][] = [
      [
        modified('src/wiki/upgrades.ts', 1723, [
          ' export const UPGRADES: Upgrade[] = [',
          '+  holdersBackfill,',
        ]),
        'a start-up pass (src/wiki/upgrades.ts)',
      ],
      [added('docs/adr/0162-holders.md', ['# 0162']), 'an ADR or PLAN change'],
      [modified('docs/PLAN.md', 600, [' 61. …', '+62. …']), 'an ADR or PLAN change'],
      [modified('src/auth/routes/login.ts', 5, [' a', '+b']), 'a sign-in, session, CSRF or secret change'],
      [modified('src/admin/guard.ts', 120, [' a', '+b']), 'a sign-in, session, CSRF or secret change'],
      [modified('src/wiki/revisions.ts', 5, [' a', '+b']), 'core wiki code (src/wiki/revisions.ts)'],
      [
        modified('src/wiki/side-effects-links.ts', 5, [' a', '+b']),
        'core wiki code (src/wiki/side-effects-links.ts)',
      ],
      [
        modified('src/wiki/enrichment-changes.ts', 5, [' a', '+b']),
        'core wiki code (src/wiki/enrichment-changes.ts)',
      ],
    ];
    for (const [diff, reason] of cases) {
      const facts = gatherFacts(pr(), parseDiff(diff), ctx());
      expect(facts.tier, diff.split('\n')[0]).toBe('full');
      expect(facts.reasons).toEqual([reason]);
    }
  });

  it('a registry change is heavy only when it touches a secret setting', () => {
    const plain = modified('src/config/registry.ts', 300, [
      "   key: 'WIKI_PAGE_SIZE',",
      "-  label: 'Page size',",
      "+  label: 'Rows per page',",
      "   schema: 'main',",
    ]);
    expect(gatherFacts(pr(), parseDiff(plain), ctx()).tier).toBe('light');
    const secret = modified('src/config/registry.ts', 1060, [
      "   group: 'secrets',",
      "   label: 'Session secret',",
      "-  description: 'Signs dashboard sessions and CSRF tokens.',",
      "+  description: 'Signs dashboard sessions.',",
      '   secret: true,',
    ]);
    const facts = gatherFacts(pr(), parseDiff(secret), ctx());
    expect(facts.tier).toBe('full');
    expect(facts.heavy.security).toEqual([
      { path: 'src/config/registry.ts', why: 'secret settings: a secret entry' },
    ]);
  });

  it('reads the secret settings from the registry', () => {
    const registry = `
      { key: 'WIKI_PAGE_SIZE', label: 'Page size' },
      { key: 'SESSION_SECRET', group: 'secrets', secret: true, managedAt: ENV_SYNC },
      { key: 'JWT_SIGNING_KEY',
        secret: true },`;
    expect([...secretKeysOf(registry)]).toEqual(['SESSION_SECRET', 'JWT_SIGNING_KEY']);
  });
});

describe('numbering clashes and overlap', () => {
  const other = {
    number: 258,
    title: 'FB-135: a Holders tab',
    files: [
      { path: 'src/wiki/migrations/0051_offices.sql', status: 'added' },
      { path: 'docs/adr/0162-holders.md', status: 'added' },
      { path: 'src/wiki/search.ts', status: 'modified' },
      { path: 'ui/src/tab.tsx', status: 'modified' },
    ],
  };

  it('a migration or ADR number on main or in another open PR is a clash, and forces `full`', () => {
    const diff = [
      added('src/wiki/migrations/0050_mine.sql', ['SELECT 1;']),
      added('src/wiki/migrations/0051_mine.sql', ['SELECT 1;']),
      added('docs/adr/0162-mine.md', ['# 0162']),
      added('src/db/migrations/0050_bridge.sql', ['SELECT 1;']),
    ].join('\n');
    const files = parseDiff(diff);
    expect(numberingClashes(files, ctx({ otherPrs: [other] }))).toEqual([
      {
        path: 'src/wiki/migrations/0050_mine.sql',
        number: '0050',
        with: ['main: src/wiki/migrations/0050_source_boundary_approvals.sql'],
      },
      {
        path: 'src/wiki/migrations/0051_mine.sql',
        number: '0051',
        with: ['#258: src/wiki/migrations/0051_offices.sql'],
      },
      { path: 'docs/adr/0162-mine.md', number: '0162', with: ['#258: docs/adr/0162-holders.md'] },
    ]);
    const facts = gatherFacts(pr(), files, ctx({ otherPrs: [other] }));
    expect(facts.reasons).toContain('a numbering clash');
  });

  it('lists the files shared with each other open PR', () => {
    const facts = gatherFacts(
      pr(),
      parseDiff(src),
      ctx({ otherPrs: [other, { number: 259, title: 'Other', files: [] }] }),
    );
    expect(facts.overlaps.map((o) => [o.pr.number, o.files])).toEqual([
      [258, ['src/wiki/search.ts']],
      [259, []],
    ]);
    expect(formatReport(facts)).toContain('#258 FB-135: a Holders tab: src/wiki/search.ts');
  });
});

describe('the head and CI', () => {
  it("reads `check`'s result and its run", () => {
    const run = (name: string, status: string, conclusion: string | null) => ({
      id: 1,
      name,
      status,
      conclusion,
      started_at: null,
      completed_at: null,
      details_url: 'https://github.com/o/r/actions/runs/42/job/7',
    });
    expect(ciOf([])).toEqual({ state: 'missing', conclusion: null, url: null });
    expect(ciOf([run('static', 'completed', 'success')]).state).toBe('missing');
    expect(ciOf([run('check', 'in_progress', null)]).state).toBe('pending');
    expect(ciOf([run('check', 'completed', 'cancelled')])).toEqual({
      state: 'failure',
      conclusion: 'cancelled',
      url: 'https://github.com/o/r/actions/runs/42',
    });
    expect(ciOf([run('check', 'completed', 'success')]).state).toBe('success');
  });

  it('prints the full head SHA, base, state and mergeability', () => {
    const report = formatReport(
      gatherFacts(pr({ draft: true, mergeable: null, mergeableState: 'unknown' }), parseDiff(src), ctx()),
    );
    expect(report).toContain(`head:      ${'a'.repeat(40)} (fix/300)`);
    expect(report).toContain('base:      main');
    expect(report).toContain('state:     draft');
    expect(report).toContain('mergeable: unknown (GitHub is still working it out) (unknown)');
    expect(report).toContain('check: success\n   run: https://github.com/o/r/actions/runs/777');
    expect(report).toContain('total: 1 file, +1 -1 (2 lines)');
  });
});
