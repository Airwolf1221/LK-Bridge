/**
 * The review task's facts (#251): prints a short plain-text report on one open pull request, so the review can choose
 * a light or a full review from facts a script gathers rather than reading the whole diff first.
 *
 *   npm run review:facts -- <pr-number>
 *
 * It uses `gh api` (REST only: GraphQL is unavailable to sessions) and `git` only: no network beyond GitHub, never the
 * live bridge. It posts nothing and judges nothing: it gathers facts. The report's sections:
 *
 *   1. Head: the head commit (full SHA), base, draft or ready, mergeable.
 *   2. Size: each file changed with its added and removed lines; the total.
 *   3. Tests weakened?: every removed or changed line under test/ (a `-` line of the diff), in full with its file and
 *      line. "None" when there are none. The most important section.
 *   4. Regression test: for each FB-NNN in the title, branch or body, whether a test named "FB-NNN …" is added.
 *   5. Heavy changes: migrations, start-up passes (src/wiki/upgrades.ts), ADRs and PLAN, sign-in, sessions, CSRF and
 *      secrets, and the wiki's revision, side-effect and enrichment code.
 *   6. Numbering clashes: a migration or ADR number this PR adds that main or another open PR already has.
 *   7. Overlap: the files this PR shares with each other open PR.
 *   8. CI: the `check` result on the head commit, with the run's address.
 *   9. Tier: `full` when section 5 applies, the total passes 300 lines or section 6 has a clash; else `light`, with why.
 *
 * The diff is git's (`git diff <base>...<head>`, as GitHub shows it), from the base branch and `refs/pull/<n>/head`
 * fetched into `refs/review-facts/`, so a diff too large for GitHub's diff media type is still read in full.
 */
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { CHECK_JOB, repoFromRemote, runUrl, type CheckRun } from './ci-wait.js';

/** A diff larger than this (added plus removed lines) is reviewed in full. */
export const LIGHT_MAX_LINES = 300;
/** Lines added to src/wiki/upgrades.ts printed in the report (the count is always given). */
export const UPGRADE_LINES_SHOWN = 40;

// ---------------------------------------------------------------------------------------------------------- the diff

export interface DiffLine {
  readonly kind: '+' | '-' | ' ';
  readonly text: string;
  /** The line's number in the old file (context and removed lines). */
  readonly oldLine: number | null;
  /** The line's number in the new file (context and added lines). */
  readonly newLine: number | null;
}

export interface Hunk {
  readonly lines: DiffLine[];
}

export type FileStatus = 'added' | 'deleted' | 'modified' | 'renamed';

export interface FileDiff {
  /** The file's path after the change (its old path when deleted). */
  readonly path: string;
  /** The path before a rename, else null. */
  readonly oldPath: string | null;
  readonly status: FileStatus;
  readonly binary: boolean;
  readonly added: number;
  readonly removed: number;
  readonly hunks: Hunk[];
}

const unquote = (p: string): string => {
  const s = p.trim();
  return s.startsWith('"') && s.endsWith('"') ? s.slice(1, -1) : s;
};

/** Parses a unified git diff (`git diff`, no colour) into its files, hunks and numbered lines. */
export function parseDiff(text: string): FileDiff[] {
  const files: FileDiff[] = [];
  const lines = text.split('\n');
  let i = 0;
  while (i < lines.length) {
    const header = /^diff --git a\/(.+) b\/(.+)$/.exec(lines[i]!);
    if (!header) {
      i++;
      continue;
    }
    let oldPath = unquote(header[1]!);
    let newPath = unquote(header[2]!);
    let status: FileStatus = 'modified';
    let binary = false;
    const hunks: Hunk[] = [];
    let added = 0;
    let removed = 0;
    i++;
    // Extended header lines, up to the first hunk or the next file.
    while (i < lines.length && !lines[i]!.startsWith('diff --git ') && !lines[i]!.startsWith('@@')) {
      const l = lines[i]!;
      if (l.startsWith('new file mode')) status = 'added';
      else if (l.startsWith('deleted file mode')) status = 'deleted';
      else if (l.startsWith('rename from ')) {
        oldPath = l.slice('rename from '.length);
        status = 'renamed';
      } else if (l.startsWith('rename to ')) {
        newPath = l.slice('rename to '.length);
        status = 'renamed';
      } else if (l.startsWith('Binary files ') || l === 'GIT binary patch') binary = true;
      else if (l.startsWith('--- ') && l !== '--- /dev/null')
        oldPath = unquote(l.slice(4)).replace(/^a\//, '');
      else if (l.startsWith('+++ ') && l !== '+++ /dev/null')
        newPath = unquote(l.slice(4)).replace(/^b\//, '');
      i++;
    }
    while (i < lines.length && lines[i]!.startsWith('@@')) {
      const m = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(lines[i]!);
      let o = m ? Number(m[1]) : 0;
      let n = m ? Number(m[2]) : 0;
      const hunk: DiffLine[] = [];
      i++;
      while (i < lines.length) {
        const l = lines[i]!;
        if (l.startsWith('+')) {
          hunk.push({ kind: '+', text: l.slice(1), oldLine: null, newLine: n++ });
          added++;
        } else if (l.startsWith('-')) {
          hunk.push({ kind: '-', text: l.slice(1), oldLine: o++, newLine: null });
          removed++;
        } else if (l.startsWith(' ')) hunk.push({ kind: ' ', text: l.slice(1), oldLine: o++, newLine: n++ });
        else if (l.startsWith('\\')) {
          // "\ No newline at end of file": not a line of the file.
        } else break;
        i++;
      }
      hunks.push({ lines: hunk });
    }
    files.push({
      path: status === 'deleted' ? oldPath : newPath,
      oldPath: status === 'renamed' ? oldPath : null,
      status,
      binary,
      added,
      removed,
      hunks,
    });
  }
  return files;
}

// ---------------------------------------------------------------------------------------------------------- the facts

export interface PrInfo {
  readonly number: number;
  readonly title: string;
  readonly branch: string;
  readonly body: string;
  readonly headSha: string;
  readonly base: string;
  readonly draft: boolean;
  /** GitHub's `mergeable`: null while GitHub is still working it out. */
  readonly mergeable: boolean | null;
  readonly mergeableState: string | null;
}

export interface OtherPr {
  readonly number: number;
  readonly title: string;
  readonly files: readonly {
    readonly path: string;
    readonly status: string;
    readonly oldPath?: string | null;
  }[];
}

export type CiState = 'success' | 'failure' | 'pending' | 'missing';

export interface Ci {
  readonly state: CiState;
  /** The conclusion when completed (failure, cancelled, timed_out…). */
  readonly conclusion: string | null;
  readonly url: string | null;
}

export interface Context {
  /** Every path under the numbered directories on the base branch (src/wiki/migrations, src/db/migrations, docs/adr). */
  readonly basePaths: readonly string[];
  readonly otherPrs: readonly OtherPr[];
  /** The registry's secret settings (their keys), from the base branch's src/config/registry.ts. */
  readonly secretKeys: ReadonlySet<string>;
  readonly ci: Ci;
}

/** A directory whose files carry a number that must be unique. */
export const NUMBERED_DIRS = ['src/wiki/migrations/', 'src/db/migrations/', 'docs/adr/'] as const;
export const MIGRATION_DIRS = ['src/wiki/migrations/', 'src/db/migrations/'] as const;

/** The directory and leading number of a numbered file (a migration or an ADR), else null. */
export function numbered(path: string): { dir: string; number: string } | null {
  const dir = NUMBERED_DIRS.find((d) => path.startsWith(d));
  if (!dir) return null;
  const m = /^(\d+)[_-]/.exec(path.slice(dir.length));
  if (!m || path.slice(dir.length).includes('/')) return null;
  return { dir, number: m[1]! };
}

/** The keys of the registry entries marked `secret: true`, read from src/config/registry.ts's text. */
export function secretKeysOf(registrySource: string): Set<string> {
  const keys = new Set<string>();
  const parts = registrySource.split(/(?=\bkey:\s*['"])/);
  for (const part of parts) {
    const m = /^key:\s*['"]([A-Z0-9_]+)['"]/.exec(part);
    if (m && /\bsecret:\s*true\b/.test(part)) keys.add(m[1]!);
  }
  return keys;
}

/**
 * Sign-in, sessions, CSRF and secrets. The brief named `src/admin/auth*` and `src/admin/session*`; that code lives in
 * src/auth (sign-in, tokens, the owner's session), src/admin/guard.ts (the dashboard's session and CSRF check) and
 * src/secrets (the encrypted store), so those are named too.
 */
export const SECURITY_PATHS: readonly RegExp[] = [
  /^src\/admin\/auth/,
  /^src\/admin\/session/,
  /^src\/admin\/guard\.ts$/,
  /^src\/auth\//,
  /^src\/secrets\//,
];

export const REGISTRY = 'src/config/registry.ts';

/** The wiki code whose changes are always reviewed in full. */
export const CORE_WIKI_PATHS: readonly RegExp[] = [
  /^src\/wiki\/revisions\.ts$/,
  /^src\/wiki\/side-effects[^/]*\.ts$/,
  /^src\/wiki\/enrichment[^/]*\.ts$/,
];

export const UPGRADES_FILE = 'src/wiki/upgrades.ts';

const ID_RE = /FB-\d+/g;

/** The FB entry ids named in the title, branch or body, in order of first mention. */
export function entryIds(pr: Pick<PrInfo, 'title' | 'branch' | 'body'>): string[] {
  const ids = new Set<string>();
  for (const s of [pr.title, pr.branch, pr.body]) for (const m of s.matchAll(ID_RE)) ids.add(m[0]);
  return [...ids];
}

const TEST_CALL = String.raw`\b(?:it|test|describe)(?:\.\w+)*\(`;

/** Where an added test named `<id> …` is (file:line), or null: `it('FB-1 …'` on one line, or wrapped after `it(`. */
export function findRegressionTest(files: readonly FileDiff[], id: string): string | null {
  const name = String.raw`['"\`]${id}(?!\d)`;
  const sameLine = new RegExp(`${TEST_CALL}\\s*${name}`);
  const opener = new RegExp(`${TEST_CALL}\\s*$`);
  const wrapped = new RegExp(`^\\s*${name}`);
  for (const f of files) {
    if (!f.path.startsWith('test/')) continue;
    for (const h of f.hunks) {
      for (let k = 0; k < h.lines.length; k++) {
        const l = h.lines[k]!;
        if (l.kind !== '+') continue;
        const prev = h.lines[k - 1];
        if (
          sameLine.test(l.text) ||
          (wrapped.test(l.text) && prev && prev.kind !== '-' && opener.test(prev.text))
        )
          return `${f.path}:${l.newLine}`;
      }
    }
  }
  return null;
}

export interface RemovedTestLine {
  readonly path: string;
  readonly line: number;
  readonly text: string;
  readonly fileDeleted: boolean;
}

/** Every removed or changed line under test/ (the diff's `-` lines). */
export function removedTestLines(files: readonly FileDiff[]): RemovedTestLine[] {
  const out: RemovedTestLine[] = [];
  for (const f of files) {
    const path = f.oldPath ?? f.path;
    if (!path.startsWith('test/') && !f.path.startsWith('test/')) continue;
    for (const h of f.hunks)
      for (const l of h.lines)
        if (l.kind === '-')
          out.push({ path, line: l.oldLine!, text: l.text, fileDeleted: f.status === 'deleted' });
  }
  return out;
}

export interface Heavy {
  /** New numbered migrations: path and number. */
  readonly newMigrations: { path: string; number: string }[];
  /** Migrations already numbered on the base branch that this PR changes, renames or deletes. */
  readonly changedMigrations: string[];
  /** Lines added to src/wiki/upgrades.ts. */
  readonly upgradeLines: { line: number; text: string }[];
  readonly docs: { path: string; status: FileStatus }[];
  /** Sign-in, sessions, CSRF and secrets: each file with why. */
  readonly security: { path: string; why: string }[];
  readonly coreWiki: string[];
}

/** The keys of secret settings a registry hunk touches: a changed `secret:` line, or a secret key in the hunk. */
function registrySecretChanges(f: FileDiff, secretKeys: ReadonlySet<string>): string[] {
  const found = new Set<string>();
  for (const h of f.hunks) {
    if (!h.lines.some((l) => l.kind !== ' ')) continue;
    for (const l of h.lines) {
      if (l.kind !== ' ' && /\bsecret:\s*true\b/.test(l.text)) found.add('a `secret: true` line');
      for (const key of secretKeys) if (new RegExp(`\\b${key}\\b`).test(l.text)) found.add(key);
    }
    // A changed line inside a secret entry whose key is out of the hunk's context: the entry's `secret: true` is.
    if (h.lines.some((l) => l.kind === ' ' && /\bsecret:\s*true\b/.test(l.text))) found.add('a secret entry');
  }
  return [...found];
}

export function heavyChanges(files: readonly FileDiff[], secretKeys: ReadonlySet<string>): Heavy {
  const heavy: Heavy = {
    newMigrations: [],
    changedMigrations: [],
    upgradeLines: [],
    docs: [],
    security: [],
    coreWiki: [],
  };
  for (const f of files) {
    const paths = [f.path, ...(f.oldPath ? [f.oldPath] : [])];
    if (paths.some((p) => MIGRATION_DIRS.some((d) => p.startsWith(d)))) {
      const n = numbered(f.path);
      if (f.status === 'added' && n) heavy.newMigrations.push({ path: f.path, number: n.number });
      else heavy.changedMigrations.push(`${f.oldPath ? `${f.oldPath} → ` : ''}${f.path} (${f.status})`);
    }
    if (f.path === UPGRADES_FILE)
      for (const h of f.hunks)
        for (const l of h.lines)
          if (l.kind === '+') heavy.upgradeLines.push({ line: l.newLine!, text: l.text });
    if (paths.some((p) => p.startsWith('docs/adr/') || p === 'docs/PLAN.md'))
      heavy.docs.push({ path: f.path, status: f.status });
    const security = paths.find((p) => SECURITY_PATHS.some((r) => r.test(p)));
    if (security) heavy.security.push({ path: f.path, why: 'sign-in, session, CSRF or secret code' });
    if (f.path === REGISTRY) {
      const keys = registrySecretChanges(f, secretKeys);
      if (keys.length) heavy.security.push({ path: f.path, why: `secret settings: ${keys.join(', ')}` });
    }
    if (paths.some((p) => CORE_WIKI_PATHS.some((r) => r.test(p)))) heavy.coreWiki.push(f.path);
  }
  return heavy;
}

export const isHeavy = (h: Heavy): boolean =>
  h.newMigrations.length +
    h.changedMigrations.length +
    h.upgradeLines.length +
    h.docs.length +
    h.security.length +
    h.coreWiki.length >
  0;

export interface Clash {
  readonly path: string;
  readonly number: string;
  /** Where else the number is: "main: <path>" or "#<n>: <path>". */
  readonly with: string[];
}

/** New migrations and ADRs whose number is already on the base branch or added by another open PR (same directory). */
export function numberingClashes(
  files: readonly FileDiff[],
  ctx: Pick<Context, 'basePaths' | 'otherPrs'>,
): Clash[] {
  const clashes: Clash[] = [];
  for (const f of files) {
    if (f.status !== 'added') continue;
    const n = numbered(f.path);
    if (!n) continue;
    const same = (p: string): boolean => {
      const o = numbered(p);
      return o !== null && o.dir === n.dir && o.number === n.number && p !== f.path;
    };
    const others = [
      ...ctx.basePaths.filter(same).map((p) => `main: ${p}`),
      ...ctx.otherPrs.flatMap((pr) =>
        pr.files
          .filter((x) => x.status === 'added' && (same(x.path) || x.path === f.path))
          .map((x) => `#${pr.number}: ${x.path}`),
      ),
    ];
    if (others.length) clashes.push({ path: f.path, number: n.number, with: others });
  }
  return clashes;
}

/** The files this PR shares with each other open PR (renames by either path). */
export function overlaps(
  files: readonly FileDiff[],
  otherPrs: readonly OtherPr[],
): { pr: OtherPr; files: string[] }[] {
  const mine = new Set(files.flatMap((f) => [f.path, ...(f.oldPath ? [f.oldPath] : [])]));
  return otherPrs.map((pr) => ({
    pr,
    files: [
      ...new Set(
        pr.files.flatMap((x) => [x.path, ...(x.oldPath ? [x.oldPath] : [])]).filter((p) => mine.has(p)),
      ),
    ].sort(),
  }));
}

export function ciOf(runs: readonly CheckRun[]): Ci {
  const check = runs.find((r) => r.name === CHECK_JOB);
  if (!check)
    return { state: 'missing', conclusion: null, url: runs.map(runUrl).find((u) => u !== null) ?? null };
  const url = runUrl(check);
  if (check.status !== 'completed') return { state: 'pending', conclusion: null, url };
  return { state: check.conclusion === 'success' ? 'success' : 'failure', conclusion: check.conclusion, url };
}

export interface Facts {
  readonly pr: PrInfo;
  readonly files: FileDiff[];
  readonly total: { added: number; removed: number; lines: number };
  readonly removedTests: RemovedTestLine[];
  readonly regression: { id: string; at: string | null }[];
  readonly heavy: Heavy;
  readonly clashes: Clash[];
  readonly overlaps: { pr: OtherPr; files: string[] }[];
  readonly ci: Ci;
  readonly tier: 'light' | 'full';
  readonly reasons: string[];
}

export function gatherFacts(pr: PrInfo, files: FileDiff[], ctx: Context): Facts {
  const added = files.reduce((s, f) => s + f.added, 0);
  const removed = files.reduce((s, f) => s + f.removed, 0);
  const lines = added + removed;
  const heavy = heavyChanges(files, ctx.secretKeys);
  const clashes = numberingClashes(files, ctx);
  const reasons: string[] = [];
  if (heavy.newMigrations.length || heavy.changedMigrations.length) reasons.push('a migration');
  if (heavy.upgradeLines.length) reasons.push('a start-up pass (src/wiki/upgrades.ts)');
  if (heavy.docs.length) reasons.push('an ADR or PLAN change');
  if (heavy.security.length) reasons.push('a sign-in, session, CSRF or secret change');
  if (heavy.coreWiki.length) reasons.push(`core wiki code (${heavy.coreWiki.join(', ')})`);
  if (lines > LIGHT_MAX_LINES) reasons.push(`${lines} changed lines (over ${LIGHT_MAX_LINES})`);
  if (clashes.length) reasons.push('a numbering clash');
  return {
    pr,
    files,
    total: { added, removed, lines },
    removedTests: removedTestLines(files),
    regression: entryIds(pr).map((id) => ({ id, at: findRegressionTest(files, id) })),
    heavy,
    clashes,
    overlaps: overlaps(files, ctx.otherPrs),
    ci: ctx.ci,
    tier: reasons.length ? 'full' : 'light',
    reasons,
  };
}

// --------------------------------------------------------------------------------------------------------- the report

const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

export function formatReport(f: Facts): string {
  const out: string[] = [];
  const say = (s = ''): void => void out.push(s);
  const { pr } = f;
  say(`Review facts: #${pr.number} ${pr.title}`);
  say();
  say('1. Head');
  say(`   head:      ${pr.headSha} (${pr.branch})`);
  say(`   base:      ${pr.base}`);
  say(`   state:     ${pr.draft ? 'draft' : 'ready for review'}`);
  const mergeable =
    pr.mergeable === null ? 'unknown (GitHub is still working it out)' : pr.mergeable ? 'yes' : 'no';
  say(`   mergeable: ${mergeable}${pr.mergeableState ? ` (${pr.mergeableState})` : ''}`);
  say();
  say('2. Size');
  for (const file of f.files) {
    const rename = file.oldPath ? ` (renamed from ${file.oldPath})` : '';
    const kind = file.status === 'added' ? ' (new)' : file.status === 'deleted' ? ' (deleted)' : '';
    say(`   +${file.added} -${file.removed}  ${file.path}${rename}${kind}${file.binary ? ' (binary)' : ''}`);
  }
  say(
    `   total: ${plural(f.files.length, 'file')}, +${f.total.added} -${f.total.removed} (${f.total.lines} lines)`,
  );
  say();
  say('3. Tests weakened? (every removed or changed line under test/)');
  if (!f.removedTests.length) say('   None');
  else {
    say(`   ${plural(f.removedTests.length, 'line')}:`);
    for (const l of f.removedTests)
      say(`   ${l.path}:${l.line}${l.fileDeleted ? ' (file deleted)' : ''}: -${l.text}`);
  }
  say();
  say('4. Regression test');
  if (!f.regression.length) say('   No FB entry is named in the title, branch or body.');
  for (const r of f.regression)
    say(`   ${r.id}: ${r.at ? `yes, ${r.at}` : 'NO test named "' + r.id + ' …" is added'}`);
  say();
  say('5. Heavy changes');
  const h = f.heavy;
  if (!isHeavy(h)) say('   None');
  for (const m of h.newMigrations) say(`   new migration ${m.number}: ${m.path}`);
  for (const m of h.changedMigrations) say(`   existing migration changed: ${m}`);
  if (h.upgradeLines.length) {
    say(`   start-up passes: ${plural(h.upgradeLines.length, 'line')} added to ${UPGRADES_FILE}:`);
    for (const l of h.upgradeLines.slice(0, UPGRADE_LINES_SHOWN)) say(`     ${l.line}: +${l.text}`);
    if (h.upgradeLines.length > UPGRADE_LINES_SHOWN)
      say(`     … ${h.upgradeLines.length - UPGRADE_LINES_SHOWN} more`);
  }
  for (const d of h.docs) say(`   ADR or PLAN: ${d.path} (${d.status})`);
  for (const s of h.security) say(`   sign-in, session, CSRF or secrets: ${s.path} (${s.why})`);
  for (const c of h.coreWiki) say(`   core wiki code: ${c}`);
  say();
  say('6. Numbering clashes');
  if (!f.clashes.length) say('   None');
  for (const c of f.clashes) say(`   ${c.path} (number ${c.number}) clashes with ${c.with.join('; ')}`);
  say();
  say('7. Overlap with other open PRs');
  if (!f.overlaps.length) say('   No other open PR.');
  else if (f.overlaps.every((o) => o.files.length === 0))
    say(`   None (${plural(f.overlaps.length, 'other open PR')})`);
  for (const o of f.overlaps)
    if (o.files.length) say(`   #${o.pr.number} ${o.pr.title}: ${o.files.join(', ')}`);
  say();
  say('8. CI');
  const ci =
    f.ci.state === 'missing'
      ? `missing: no \`${CHECK_JOB}\` run on ${pr.headSha.slice(0, 9)}`
      : f.ci.state === 'failure'
        ? `failure (${f.ci.conclusion ?? 'failed'})`
        : f.ci.state;
  say(`   ${CHECK_JOB}: ${ci}`);
  if (f.ci.url) say(`   run: ${f.ci.url}`);
  say();
  say('9. Tier');
  say(
    f.tier === 'full'
      ? `   full: ${f.reasons.join('; ')}`
      : `   light: no heavy change, no numbering clash, ${f.total.lines} changed lines (at most ${LIGHT_MAX_LINES})`,
  );
  return out.join('\n');
}

// ---------------------------------------------------------------------------------------------------------------------

function gh(args: string[]): string {
  return execFileSync('gh', args, {
    encoding: 'utf8',
    maxBuffer: 256 << 20,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function git(args: string[]): string {
  return execFileSync('git', args, {
    encoding: 'utf8',
    maxBuffer: 512 << 20,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function getJson<T>(path: string, params: Record<string, string> = {}): T {
  const args = ['api', '-X', 'GET', path];
  for (const [k, v] of Object.entries(params)) args.push('-f', `${k}=${v}`);
  return JSON.parse(gh(args)) as T;
}

/** Every page of a REST list (paged by hand: `--paginate` can stop after the first page). */
function getAll<T>(path: string, params: Record<string, string> = {}, max = 30): T[] {
  const out: T[] = [];
  for (let page = 1; page <= max; page++) {
    const items = getJson<T[]>(path, { ...params, per_page: '100', page: String(page) });
    out.push(...items);
    if (items.length < 100) break;
  }
  return out;
}

function repo(): string {
  const fromEnv = process.env['GITHUB_REPOSITORY'];
  if (fromEnv) return fromEnv;
  const url = git(['remote', 'get-url', 'origin']);
  const r = repoFromRemote(url);
  if (!r) throw new Error(`review:facts: cannot read owner/repo from the remote ${url.trim()}`);
  return r;
}

interface RestPr {
  number: number;
  title: string;
  body: string | null;
  draft?: boolean;
  mergeable: boolean | null;
  mergeable_state?: string | null;
  head: { ref: string; sha: string };
  base: { ref: string };
}

interface RestFile {
  filename: string;
  status: string;
  previous_filename?: string;
}

function main(): void {
  const arg = process.argv.slice(2).find((a) => a !== '--');
  const n = Number(arg);
  if (!arg || !Number.isInteger(n) || n <= 0) {
    console.error('usage: npm run review:facts -- <pr-number>');
    process.exit(2);
  }
  const slug = repo();
  const raw = getJson<RestPr>(`repos/${slug}/pulls/${n}`);
  const pr: PrInfo = {
    number: raw.number,
    title: raw.title,
    branch: raw.head.ref,
    body: raw.body ?? '',
    headSha: raw.head.sha,
    base: raw.base.ref,
    draft: raw.draft === true,
    mergeable: raw.mergeable,
    mergeableState: raw.mergeable_state ?? null,
  };

  const baseRef = `refs/review-facts/base-${n}`;
  const headRef = `refs/review-facts/pr-${n}`;
  git([
    'fetch',
    '--quiet',
    '--no-tags',
    'origin',
    `+refs/heads/${pr.base}:${baseRef}`,
    `+refs/pull/${n}/head:${headRef}`,
  ]);
  const fetched = git(['rev-parse', headRef]).trim();
  if (fetched !== pr.headSha)
    console.error(
      `review:facts: note: GitHub said the head is ${pr.headSha}, the fetch got ${fetched}; reporting ${fetched}.`,
    );
  const files = parseDiff(git(['diff', '--no-color', '--no-ext-diff', '-M', `${baseRef}...${headRef}`]));

  const basePaths = git(['ls-tree', '--name-only', baseRef, ...NUMBERED_DIRS])
    .split('\n')
    .filter(Boolean);
  let secretKeys = new Set<string>();
  try {
    secretKeys = secretKeysOf(git(['show', `${baseRef}:${REGISTRY}`]));
  } catch {
    // No registry on the base: nothing is a secret setting.
  }
  const otherPrs: OtherPr[] = getAll<RestPr>(`repos/${slug}/pulls`, { state: 'open' })
    .filter((p) => p.number !== n)
    .map((p) => ({
      number: p.number,
      title: p.title,
      files: getAll<RestFile>(`repos/${slug}/pulls/${p.number}/files`).map((x) => ({
        path: x.filename,
        status: x.status,
        oldPath: x.previous_filename ?? null,
      })),
    }));
  const runs = getJson<{ check_runs: CheckRun[] }>(`repos/${slug}/commits/${fetched}/check-runs`, {
    per_page: '100',
  }).check_runs;

  const facts = gatherFacts({ ...pr, headSha: fetched }, files, {
    basePaths,
    otherPrs,
    secretKeys,
    ci: ciOf(runs),
  });
  console.log(formatReport(facts));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main();
  } catch (e) {
    console.error(`review:facts: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  }
}
