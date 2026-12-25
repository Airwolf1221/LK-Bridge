/**
 * TOOL-5b (brief #401): undoes the once-only pass `enrichment-handout-edits-marked`, with the bridge stopped:
 *
 *     sudo systemctl stop lk-bridge
 *     npm run wiki:unmark-handout-edits -- /path/to/wiki.db
 *     sudo systemctl start lk-bridge
 *
 * The revisions the pass marked as enrichment are ordinary edits again; the start-up rebuild of the due state gives them
 * back the checks they raised. The pass stays recorded, so it does not run again.
 */
import Database from 'better-sqlite3';
import { existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { unmarkHandoutEdits } from './enrichment-handout-edits.js';

export function main(
  args: readonly string[],
  out: (s: string) => void = console.log,
  err: (s: string) => void = console.error,
): number {
  const path = args[0];
  if (!path) {
    err('Give the wiki database: npm run wiki:unmark-handout-edits -- /path/to/wiki.db');
    return 2;
  }
  if (!existsSync(path)) {
    err(`There is no wiki database at ${path}.`);
    return 2;
  }
  const db = new Database(path);
  try {
    db.pragma('busy_timeout = 5000');
    const n = unmarkHandoutEdits(db);
    if (n === null) {
      out('The pass has not run on this wiki, or was undone already: nothing was changed.');
      return 0;
    }
    out(
      `Unmarked ${n} revision(s): they are ordinary edits again. Start the bridge, and its rebuild of the due state gives back their checks.`,
    );
    return 0;
  } finally {
    db.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main(process.argv.slice(2));
}
