/**
 * W3a (ADR 0113): `npm run wiki:clone -- --from arkona --to arkona-trial`: clones the live wiki into the trial wiki's
 * file, replacing any trial there (`--discard` only throws the trial away). The live wiki is opened read-only and is
 * never changed; a running bridge notices the new trial file and reopens it on its next call. No LegendKeeper request.
 *
 * Paths: `--wiki <file>` (default WIKI_DB_PATH, or wiki.db beside DB_PATH) and `--trial <file>` (default
 * WIKI_TRIAL_DB_PATH, or wiki-trial.db beside the wiki).
 */
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { wikiDbPath, wikiTrialDbPath } from '../config/index.js';
import { openReadOnly } from './roundtrip.js';
import { cloneWiki, TrialWiki, trialSlug, type CloneResult } from './trial.js';
import { LOCKED_EXIT, lockForCommand } from './writer-lock.js';

export function cloneSummary(r: CloneResult): string {
  return `Cloned ${r.from} into the trial wiki ${r.to} (${r.path}): ${r.entities} entities, ${r.documents} documents, ${r.blocks} blocks, in ${r.ms} ms. The live wiki is unchanged.`;
}

async function main(argv: string[]): Promise<number> {
  const arg = (name: string) => {
    const i = argv.indexOf(name);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const wikiPath =
    arg('--wiki') ?? wikiDbPath(process.env.DB_PATH ?? './data/bridge.db', process.env.WIKI_DB_PATH);
  const trialPath = arg('--trial') ?? wikiTrialDbPath(wikiPath, process.env.WIKI_TRIAL_DB_PATH);
  if (trialPath === ':memory:' || wikiPath === ':memory:') {
    process.stderr.write('The wiki and the trial wiki need files: give --wiki and --trial.\n');
    return 2;
  }
  if (resolve(trialPath) === resolve(wikiPath)) {
    process.stderr.write('The trial wiki needs a file of its own, not the live wiki’s.\n');
    return 2;
  }
  // OPS3 (ADR 0115): the trial wiki's file is the one this writes (the live wiki is only read): one writer at a time.
  const lock = lockForCommand(trialPath, `wiki:clone ${argv.join(' ')}`.trim());
  if (!lock) return LOCKED_EXIT;
  try {
    return await cloneLocked(argv, wikiPath, trialPath, arg);
  } finally {
    lock.release();
  }
}

async function cloneLocked(
  argv: string[],
  wikiPath: string,
  trialPath: string,
  arg: (name: string) => string | undefined,
): Promise<number> {
  if (argv.includes('--discard')) {
    const had = new TrialWiki(trialPath).discard();
    process.stdout.write(
      had ? `Threw away the trial wiki (${trialPath}).\n` : `There was no trial wiki at ${trialPath}.\n`,
    );
    return 0;
  }
  const from = arg('--from');
  if (!from) {
    process.stderr.write(
      'Usage: npm run wiki:clone -- --from <wiki> [--to <wiki>-trial] [--wiki <file>] [--trial <file>]\n       npm run wiki:clone -- --discard [--trial <file>]\n',
    );
    return 2;
  }
  const to = arg('--to') ?? trialSlug(from);
  if (to !== trialSlug(from))
    process.stderr.write(
      `Note: agents look for the trial as ${trialSlug(from)}; ${to} will not be found by the tools.\n`,
    );
  let live;
  try {
    live = openReadOnly(wikiPath);
  } catch (e) {
    process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`);
    return 2;
  }
  try {
    process.stdout.write(`${cloneSummary(await cloneWiki(live.db, trialPath, from, to))}\n`);
    return 0;
  } catch (e) {
    process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`);
    return 1;
  } finally {
    live.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  void main(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
