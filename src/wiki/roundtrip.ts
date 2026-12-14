/**
 * W3a (ADR 0113): the annotated Markdown round trip, checked on a whole wiki. Every document is written as the agents
 * read it and read back as an edit of the whole document would read it; a block that does not come back identical is
 * reported with its document and a short diff, and the run ends with the count. Read-only: the wiki file is opened
 * with SQLite's `readonly` and `query_only`, nothing is written, and no LegendKeeper request is made.
 *
 * Run it on the server as the service user, on the live wiki or a copy:
 *
 *   sudo -u lkbridge /opt/lk-bridge/app/deploy/lk-run.sh npm run --silent wiki:roundtrip -- --wiki /var/lib/lk-bridge/wiki.db
 *
 * Options: --slug <wiki> (default: every wiki in the file), --json (print the report as JSON only), --limit <n> (report
 * at most n blocks in full; the count is always whole). Exit 0 when everything round-trips, 1 when not, 2 on a usage
 * or file error.
 */
import Database from 'better-sqlite3';
import { readdirSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { sameContent } from './annotated.js';
import { normalContent, type BlockContent } from './content.js';
import { WIKI_APPLICATION_ID, wikiMigrationsDir } from './db.js';
import { planEdit } from './edit.js';
import { blockMarkdown } from './markdown.js';
import { WikiService } from './service.js';
import { canonical, WikiError } from './store.js';
import { heldMessage, readWikiLock } from './writer-lock.js';

export interface RoundtripFailure {
  readonly wiki: string;
  readonly document: string;
  readonly documentName: string;
  /** The block that did not come back (absent when the whole document could not be read back). */
  readonly block?: string;
  /** What went wrong: the writer could not express it, it read back different, or the document could not be read. */
  readonly kind: 'inexact' | 'differs' | 'unreadable';
  readonly diff: string;
}

export interface RoundtripReport {
  readonly wikis: number;
  readonly documents: number;
  readonly blocks: number;
  /** Blocks stored in a form other than their normal form (they read the same; an edit would normalise them). */
  readonly notNormal: number;
  readonly failures: RoundtripFailure[];
  readonly ms: number;
}

/** A short diff of two JSON texts: the first place they part, with a little of each side. */
export function shortDiff(a: string, b: string, context = 60): string {
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  let j = 0;
  while (j < a.length - i && j < b.length - i && a[a.length - 1 - j] === b[b.length - 1 - j]) j++;
  const from = Math.max(0, i - context);
  const cut = (s: string) => {
    const mid = s.slice(i, s.length - j);
    return `${from > 0 ? '…' : ''}${s.slice(from, i)}[${mid.length > 2 * context ? `${mid.slice(0, 2 * context)}…` : mid}]${s.slice(s.length - j, s.length - j + context)}${s.length - j + context < s.length ? '…' : ''}`;
  };
  return `stored:    ${cut(a)}\nread back: ${cut(b)}`;
}

/** Checks every document of the wiki(s) in `svc`. */
export function roundtripReport(svc: WikiService, o: { slug?: string } = {}): RoundtripReport {
  const t0 = performance.now();
  const wikis = svc.db
    .prepare<[], { id: number; slug: string }>('SELECT id, slug FROM wikis ORDER BY id')
    .all()
    .filter((w) => o.slug === undefined || w.slug === o.slug);
  if (o.slug !== undefined && wikis.length === 0)
    throw new WikiError('NOT_FOUND', `No wiki “${o.slug}” in this file.`);
  const failures: RoundtripFailure[] = [];
  let documents = 0;
  let blocks = 0;
  let notNormal = 0;
  for (const w of wikis) {
    const docs = svc.db
      .prepare<[number], { uid: string; name: string }>(
        'SELECT uid, name FROM documents WHERE wiki_id = ? AND deleted = 0 ORDER BY id',
      )
      .all(w.id);
    for (const d of docs) {
      documents++;
      const doc = svc.document(d.uid);
      const ctx = svc.markdownContext();
      const parts: string[] = [];
      let prev: BlockContent['frames'] = [];
      for (const b of doc.blocks) {
        blocks++;
        if (canonical(normalContent(b.content)) !== canonical(b.content)) notNormal++;
        const r = blockMarkdown(b, ctx, prev ?? []);
        if (!r.exact)
          failures.push({
            wiki: w.slug,
            document: d.uid,
            documentName: d.name,
            block: b.uid,
            kind: 'inexact',
            diff: `written:   ${r.markdown.slice(0, 200)}${r.markdown.length > 200 ? '…' : ''}`,
          });
        parts.push(r.markdown);
        prev = b.content.frames ?? [];
      }
      // The whole document read back as an edit reads it: nothing may change.
      try {
        const plan = planEdit({
          document: d.uid,
          blocks: doc.blocks,
          markdown: parts.join('\n\n'),
          section: d.uid,
          resolve: (t) => svc.resolveMention(w.slug, t),
          ctx,
        });
        const byUid = new Map(doc.blocks.map((b) => [b.uid, b]));
        for (const op of plan.ops) {
          if (op.op === 'edit_block') {
            const stored = byUid.get(op.block)!;
            if (failures.some((f) => f.block === op.block)) continue;
            if (sameContent(stored.content, op.content)) continue;
            failures.push({
              wiki: w.slug,
              document: d.uid,
              documentName: d.name,
              block: op.block,
              kind: 'differs',
              diff: shortDiff(canonical(normalContent(stored.content)), canonical(normalContent(op.content))),
            });
          } else
            failures.push({
              wiki: w.slug,
              document: d.uid,
              documentName: d.name,
              ...(op.op === 'insert_block' ? {} : { block: op.block }),
              kind: 'differs',
              diff: `the document read back would ${op.op.replace('_block', '')} a block`,
            });
        }
      } catch (e) {
        failures.push({
          wiki: w.slug,
          document: d.uid,
          documentName: d.name,
          kind: 'unreadable',
          diff: e instanceof Error ? e.message : String(e),
        });
      }
    }
  }
  return {
    wikis: wikis.length,
    documents,
    blocks,
    notNormal,
    failures,
    ms: Math.round(performance.now() - t0),
  };
}

export function summariseRoundtrip(r: RoundtripReport, limit = 200): string {
  const lines: string[] = [];
  for (const f of r.failures.slice(0, limit)) {
    lines.push(`${f.documentName} (${f.document})${f.block ? `, block ${f.block}` : ''}: ${f.kind}`);
    lines.push(...f.diff.split('\n').map((l) => `    ${l}`));
  }
  if (r.failures.length > limit) lines.push(`… and ${r.failures.length - limit} more (use --json for all).`);
  if (r.notNormal > 0)
    lines.push(
      `${r.notNormal} block(s) are stored in a form other than their normal form: they read the same, and an edit stores them normalised.`,
    );
  const blocksFailing = new Set(r.failures.map((f) => f.block ?? f.document)).size;
  lines.push(
    r.failures.length === 0
      ? `Round trip clean: ${r.blocks} blocks in ${r.documents} documents all come back identical (${r.ms} ms).`
      : `Round trip: ${blocksFailing} of ${r.blocks} blocks (in ${r.documents} documents) do not come back identical (${r.ms} ms).`,
  );
  return lines.join('\n');
}

/** Opens a wiki file read-only, refusing one whose migrations lag this code (the reader would not match it). */
export function openReadOnly(path: string): WikiService {
  const db = new Database(path, { readonly: true, fileMustExist: true });
  if (db.pragma('application_id', { simple: true }) !== WIKI_APPLICATION_ID) {
    db.close();
    throw new Error(`${path} is not a wiki database.`);
  }
  db.pragma('query_only = ON');
  const applied = new Set(
    db
      .prepare<[], { version: string }>('SELECT version FROM schema_migrations')
      .all()
      .map((r) => r.version),
  );
  const pending = readdirSync(wikiMigrationsDir())
    .filter((f) => /^\d{4}_.*\.sql$/.test(f))
    .map((f) => f.slice(0, 4))
    .filter((v) => !applied.has(v));
  if (pending.length) {
    db.close();
    throw new Error(
      `${path} has not had migrations ${pending.join(', ')} yet: start the bridge once (it migrates the wiki), then run this again.`,
    );
  }
  return new WikiService(db);
}

function main(argv: string[]): number {
  const arg = (name: string) => {
    const i = argv.indexOf(name);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const path = arg('--wiki');
  if (!path) {
    process.stderr.write(
      'Usage: npm run wiki:roundtrip -- --wiki <file> [--slug <wiki>] [--json] [--limit <n>]\n',
    );
    return 2;
  }
  // OPS3 (ADR 0115): read-only, so it takes no writer lock; it says when a writer holds the wiki, since what it reads
  // may be half written.
  const held = readWikiLock(path);
  if (held && held.info.kind !== 'gone')
    process.stderr.write(
      `Note: ${heldMessage(path, held.holder, held.info)} The round trip reads the wiki as it is now.\n`,
    );
  let svc: WikiService;
  try {
    svc = openReadOnly(path);
  } catch (e) {
    process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`);
    return 2;
  }
  try {
    const slug = arg('--slug');
    const report = roundtripReport(svc, slug ? { slug } : {});
    if (argv.includes('--json')) process.stdout.write(`${JSON.stringify(report)}\n`);
    else process.stdout.write(`${summariseRoundtrip(report, Number(arg('--limit') ?? 200))}\n`);
    return report.failures.length === 0 ? 0 : 1;
  } finally {
    svc.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  process.exitCode = main(process.argv.slice(2));
