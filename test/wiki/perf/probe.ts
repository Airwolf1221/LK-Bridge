/**
 * W1: run in a fresh Node process by the budgets, so start-up and memory are the wiki's own, not the test runner's.
 *
 *   probe.ts cold <world.db>    opens the store and answers one as-of query; prints the milliseconds of each
 *   probe.ts steady <world.db>  runs a mixed workload (as-of, search, impact, edits) and prints the resident memory
 */
import { readFileSync } from 'node:fs';
import { WikiService } from '../../../src/wiki/service.js';

const [mode, path] = process.argv.slice(2) as [string, string];
const sample = JSON.parse(readFileSync(`${path}.sample.json`, 'utf8')) as {
  characters: string[];
  events: string[];
  blocks: string[];
  words: string[];
};
const Y = 1_250_918;

if (mode === 'cold') {
  const t0 = performance.now();
  const w = WikiService.open(path);
  const t1 = performance.now();
  w.asOf('arkona', sample.characters[0]!, { kind: 'year', year: Y - 100 });
  const t2 = performance.now();
  w.close();
  console.log(JSON.stringify({ openMs: t1 - t0, firstAnswerMs: t2 - t1 }));
} else {
  const w = WikiService.open(path);
  let peak = 0;
  for (let i = 0; i < 3_000; i++) {
    const c = sample.characters[(i * 7) % sample.characters.length]!;
    w.asOf('arkona', c, { kind: 'year', year: Y - (i % 1500) });
    if (i % 3 === 0)
      w.search(
        'arkona',
        `${sample.words[i % sample.words.length]!} ${sample.words[(i * 13) % sample.words.length]!}`,
      );
    if (i % 5 === 0) w.impact(sample.events[i % sample.events.length]!);
    if (i % 10 === 0)
      w.edit('arkona', { author: 'probe' }, [
        {
          op: 'edit_block',
          block: sample.blocks[i % sample.blocks.length]!,
          content: { type: 'paragraph', content: [{ type: 'text', text: `Steady edit ${i}.` }] },
        },
      ]);
    if (i % 250 === 0) peak = Math.max(peak, process.memoryUsage().rss);
  }
  peak = Math.max(peak, process.memoryUsage().rss);
  w.close();
  console.log(JSON.stringify({ rssBytes: peak, maxRssBytes: process.resourceUsage().maxRSS * 1024 }));
}
