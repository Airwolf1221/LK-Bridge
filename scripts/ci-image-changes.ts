/**
 * W2b.1 (ADR 0109): whether a CI run must run the image performance budgets. They generate and convert about 2,800
 * images (W2b, ADR 0108), so the `perf-images` job runs only when a pull request (or a push) touches the image code:
 * the image pass, the image store and the bridge's image pipeline, the image perf world and budgets, and the workflow
 * that runs them (this script included). The rest of `perf` (the W1 and W2a budgets) runs every time.
 *
 *   npx tsx scripts/ci-image-changes.ts <event name> <base sha> <head sha>
 *
 * prints `images=true` or `images=false` (for $GITHUB_OUTPUT), and the files that decided it. It errs towards running:
 * a manual run, an event it does not know, a base it cannot read (a new branch's push, a shallow history) or a diff git
 * cannot make all mean `images=true`.
 */
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

/** The image code, as repository-relative path patterns (`*`: within one path segment; `**`: any depth). */
export const IMAGE_PATHS: readonly string[] = [
  'src/wiki/import/images*',
  'src/wiki/images/**',
  'src/images/**',
  // The image perf world and budgets (lkworld.ts is the LegendKeeper-shaped world the image budgets lay images into).
  'test/wiki/perf/images.perf.ts',
  'test/wiki/perf/image-probe.ts',
  'test/wiki/perf/imagegen.ts',
  'test/wiki/perf/lkworld.ts',
  'vitest.perf.config.ts',
  // The workflow itself, and this script.
  '.github/workflows/**',
  'scripts/ci-image-changes.ts',
];

const ZERO = /^0+$/;

function toRegExp(glob: string): RegExp {
  let rx = '';
  for (let i = 0; i < glob.length; i++) {
    const ch = glob[i]!;
    if (ch === '*' && glob[i + 1] === '*') {
      rx += '.*';
      i++;
    } else if (ch === '*') rx += '[^/]*';
    else rx += ch.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${rx}$`);
}

const MATCHERS = IMAGE_PATHS.map(toRegExp);

/** The changed files that are image code. */
export function imageFiles(changed: readonly string[]): string[] {
  return changed.filter((f) => MATCHERS.some((m) => m.test(f)));
}

export interface Decision {
  readonly images: boolean;
  readonly why: string;
}

/**
 * The decision for one run. `diff` lists the files changed between base and head (null: it could not be made).
 */
export function decide(event: string, base: string, head: string, diff: readonly string[] | null): Decision {
  if (event !== 'pull_request' && event !== 'push')
    return { images: true, why: `a ${event || 'unknown'} run: every budget runs` };
  if (!base || ZERO.test(base) || !head)
    return { images: true, why: 'no base to compare with: every budget runs' };
  if (diff === null) return { images: true, why: 'git could not list the changed files: every budget runs' };
  const hits = imageFiles(diff);
  return hits.length
    ? { images: true, why: `image code changed: ${hits.join(', ')}` }
    : { images: false, why: `no image code among the ${diff.length} changed files` };
}

function changedFiles(event: string, base: string, head: string): string[] | null {
  try {
    // A pull request: what it changes since it left its base (the merge base); a push: the commits it brought.
    const range = event === 'pull_request' ? `${base}...${head}` : `${base}..${head}`;
    return execFileSync('git', ['diff', '--name-only', range], { encoding: 'utf8' })
      .split('\n')
      .map((x) => x.trim())
      .filter(Boolean);
  } catch {
    return null;
  }
}

function main(args: string[]): void {
  const [event = '', base = '', head = ''] = args;
  const comparable = (event === 'pull_request' || event === 'push') && base && !ZERO.test(base) && head;
  const d = decide(event, base, head, comparable ? changedFiles(event, base, head) : null);
  console.log(`images=${d.images}`);
  console.error(d.why);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main(process.argv.slice(2));
