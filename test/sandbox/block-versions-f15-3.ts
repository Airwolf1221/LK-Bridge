/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-explicit-any -- LK results are untyped JSON */
/**
 * v3 F15.3 (investigation), opt-in, WRITES then cleans up, on the test world only: does the version a BLOCK write
 * answers equal the document's version afterwards, and is the next write of a chain, sent with that answered version as
 * its If-Match, accepted? Written for the owner; never run by an agent or in CI. On the server:
 *
 *   sudo -u lkbridge /opt/lk-bridge/app/deploy/sandbox-test.sh --project test -- block-versions-f15-3
 *
 * Why. The live relabel job of F15.1 (job jbv7zkcm2ru140pt) wrote two `updateBlock`s to Main. Step 3, which rewrote a
 * paragraph holding a mention and changed only the mention's label, succeeded. Step 4, chained to step 3 with
 * `ifMatchFrom`, was refused VERSION_CONFLICT ("changed since 60457e4c53e59c50, now e9bbe281bf106a27"). Yet the F15
 * split's long chains (hundreds of `deleteBlock`s, `insertBlock`s and plain-text `updateBlock`s) went through. The
 * suspicion: LegendKeeper bumps the document's version a SECOND time, after answering, when a write touches a mention
 * (re-resolving the link). This check measures that, and nothing else; it changes no bridge behaviour.
 *
 * What it does. A throwaway root holds two target pages (`T1`, `T2`, which the mentions point at) and one scratch page
 * per case, each with three page documents (`A`, `B`, `J`) seeded with the same four paragraphs: a lead, the two
 * paragraphs the case writes (X, Y) and a tail. The ten cases are the kinds of block write the bridge chains:
 *
 *   U1 updateBlock, plain paragraph, text changed          I1 insertBlock, plain paragraph
 *   U2 updateBlock, mention paragraph, LABEL changed       I2 insertBlock, paragraph holding a mention
 *   U3 updateBlock, mention paragraph, TARGET changed      D1 deleteBlock, plain paragraph
 *   U4 updateBlock, mention paragraph, only the text       D2 deleteBlock, paragraph holding a mention
 *      around the (unchanged) mention changed             M1 moveBlock, plain paragraph
 *                                                         M2 moveBlock, paragraph holding a mention
 *
 * and, for each, on its own document so nothing carries over:
 *
 *   `.1` (document A) ONE write with If-Match (the version of a fresh read, taken once the document has settled), then
 *        the answer's body `version`, its `ETag`, and a fresh read at +0, +1 s and +5 s after the answer, side by side;
 *   `.2` (document B) TWO writes of the same kind, the second sent at once with the first's answered version as its
 *        If-Match (the body's, else the ETag: exactly what the engine's `bindIfMatch` chains) straight to LegendKeeper
 *        through the governor, so only LegendKeeper judges it. If the second is refused, the fresh version at that
 *        moment, and whether the same write then succeeds with it, are recorded;
 *   `.3` (document J) the same two writes as ONE JOB through the real engine (`batch_ops`, the second step
 *        `ifMatchFrom: { step: 1 }`), as the relabel job ran: whether its second step is refused, with what code, and
 *        whether anything was sent to LegendKeeper for it (the engine compares the chained version with a fresh read
 *        inside the lock first and raises VERSION_CONFLICT itself when they differ: src/jobs/step-exec.ts).
 *
 * And `S1`: each seeded document is read twice, 1.5 s apart, before its first use; a version that moved in between is a
 * late bump after the SEED write (a replaceDocumentBlocks, mentions included in the mention cases).
 *
 * Verdicts (assumptions-r2's): PASS the answer, the ETag and every read agree (and the second write was accepted);
 * NOTED a discrepancy or a refusal: a fact about LegendKeeper this run records, never a failure; INCONCLUSIVE a write
 * that did not land or an answer the check could not read; FAIL only a set-up or clean-up failure. The report ends with
 * a table and a few computed lines; send back everything between its two rules.
 *
 * Safety, as assumptions-r2: it refuses to run unless the key's own project is exactly the sandbox project; every
 * request goes through the governor (`lk.call` with the governor's `fetch`, or the engine), every versioned write
 * carries If-Match, nothing is written outside the one throwaway root, and the root is deleted at the end (each page
 * one small cascade, then the root), even after a failure. Plain names, no prefix, no status tag, so the guards stand
 * aside. Cost: about 120 writes and 190 reads, about ten minutes at the bridge's write pacing.
 */
import { BridgeLkError, BudgetWaitError } from '../../src/lk/errors.js';
import { parseEtag } from '../../src/lk/governor/headers.js';
import { mintClientId, type OpParams, type StepSpec } from '../../src/jobs/index.js';
import type { SoakRuntime } from './soak.js';
import { sandboxRun, type SandboxRun } from './steps.js';
import { runSettled } from './wait.js';
import { wholeError } from './whole.js';

type Obj = Record<string, any>;
export type BlockVersionsVerdict = 'pass' | 'noted' | 'inconclusive' | 'fail';

/** One write's answer and what a read said afterwards (the `.1` rows). */
export interface SingleRow {
  readonly case: string;
  readonly operation: string;
  readonly mention: string;
  readonly status: number;
  readonly body: string | null;
  readonly etag: string | null;
  readonly reads: readonly { readonly atMs: number; readonly version: string | null }[];
  readonly landed: boolean | null;
}
/** Two chained writes (the `.2` and `.3` rows). */
export interface ChainRow {
  readonly case: string;
  readonly via: 'raw' | 'job';
  readonly operation: string;
  readonly mention: string;
  /** The first write's answer: its status and the version the engine would chain (body's, else ETag). */
  readonly first: { readonly status: string; readonly chained: string | null };
  readonly gapMs: number | null;
  readonly secondIfMatch: string | null;
  /** The second write's outcome in one phrase (`200`, `412 VERSION_MISMATCH`, `refused VERSION_CONFLICT, nothing sent`). */
  readonly second: string;
  readonly refused: boolean;
  /** The document's version read right after a refusal, and whether the write then succeeded with it. */
  readonly fresh: string | null;
  readonly retried: 'accepted' | 'refused' | null;
  /** The version after the second write answered, then read again 5 s later. */
  readonly after: string | null;
  readonly settled: string | null;
}

export interface BlockVersionsItem {
  readonly id: string;
  readonly title: string;
  readonly verdict: BlockVersionsVerdict;
  readonly detail: string;
  readonly single?: SingleRow;
  readonly chain?: ChainRow;
}

export interface BlockVersionsOptions {
  /** The project's key and LegendKeeper address, for the raw requests (the governor's `fetch`, never a bare one). */
  readonly apiKey: string;
  readonly baseUrl?: string;
  /** R4.1: the run that prints each step and holds the clean-up (the test file's, for its `afterAll`). */
  readonly run?: SandboxRun;
  readonly sleep?: (ms: number) => Promise<void>;
  /** When, after a write's answer, the document is read (default 0, 1000 and 5000 ms). */
  readonly observeAtMs?: readonly [number, number, number];
  /** How long a seeded document is left between its two settling reads (default 1500 ms). */
  readonly settleMs?: number;
  /** Only these cases (tests). */
  readonly only?: readonly string[];
}

// ---- the cases -------------------------------------------------------------------------------------------------------

const para = (id: string, content: readonly Obj[]): Obj => ({ id, kind: 'paragraph', content });
const text = (s: string): Obj => ({ text: s });
const mention = (resourceId: string, label?: string): Obj => ({
  mention: { resourceId, ...(label !== undefined ? { text: label } : {}) },
});
const runsText = (content: unknown): string =>
  (Array.isArray(content) ? (content as Obj[]) : [])
    .map((r) =>
      typeof r?.text === 'string' ? r.text : typeof r?.mention?.text === 'string' ? r.mention.text : '',
    )
    .join('');
const findBlock = (list: unknown, id: string): Obj | null => {
  for (const b of Array.isArray(list) ? (list as Obj[]) : []) {
    if (b?.id === id) return b;
    const hit = findBlock(b?.children, id);
    if (hit) return hit;
  }
  return null;
};
const mentionOf = (b: Obj | null): Obj | null =>
  ((b?.content ?? []) as Obj[]).find((r) => r?.mention)?.mention ?? null;

/** A scratch document and the ids its paragraphs were given. */
interface Doc {
  readonly pageId: string;
  readonly docId: string;
  readonly lead: string;
  readonly X: string;
  readonly Y: string;
  readonly tail: string;
  /** The ids the insert cases give their two new paragraphs. */
  readonly fresh: readonly [string, string];
}
interface Targets {
  readonly T1: string;
  readonly T2: string;
}
type Which = 0 | 1;

/** One block write, as the raw request and as the engine's step both need it. */
interface BlockWrite {
  readonly opId: 'updateBlock' | 'insertBlock' | 'deleteBlock' | 'moveBlock';
  readonly method: 'PATCH' | 'POST' | 'DELETE';
  readonly suffix: string;
  readonly body?: Obj;
  readonly params: OpParams;
}
const blocksPath = (d: Doc) => `/resources/${d.pageId}/docs/${d.docId}/blocks`;
const write = (d: Doc, opId: BlockWrite['opId'], blockId: string | null, body?: Obj): BlockWrite => {
  const method = opId === 'updateBlock' ? 'PATCH' : opId === 'deleteBlock' ? 'DELETE' : 'POST';
  const suffix = `${blocksPath(d)}${blockId ? `/${blockId}` : ''}${opId === 'moveBlock' ? '/move' : ''}`;
  return {
    opId,
    method,
    suffix,
    ...(body ? { body } : {}),
    params: {
      path: { resourceId: d.pageId, documentId: d.docId, ...(blockId ? { blockId } : {}) },
      ...(body ? { body } : {}),
    },
  };
};

interface Case {
  readonly id: string;
  readonly operation: 'updateBlock' | 'insertBlock' | 'deleteBlock' | 'moveBlock';
  readonly what: string;
  /** What the write does to a mention, for the table. */
  readonly mention: string;
  /** The content of paragraph X (which 0) or Y (which 1) when the document is seeded. */
  readonly seed: (T: Targets, which: Which) => readonly Obj[];
  readonly write: (d: Doc, T: Targets, which: Which) => BlockWrite;
  /** Whether the document, as read after the write, shows it (so a write that did not land is not read as consistent). */
  readonly landed: (blocks: readonly Obj[], d: Doc, T: Targets, which: Which) => boolean;
}

const plainSeed = (_T: Targets, w: Which) => [text(`Plain paragraph ${w === 0 ? 'X' : 'Y'}.`)];
const mentionSeed = (T: Targets, w: Which) => [
  text('See '),
  mention(T.T1, w === 0 ? 'Alpha' : 'Beta'),
  text(' for more.'),
];
const target = (d: Doc, w: Which) => (w === 0 ? d.X : d.Y);
const labelOf = (w: Which) => (w === 0 ? 'Alpha' : 'Beta');

export const CASES: readonly Case[] = [
  {
    id: 'U1',
    operation: 'updateBlock',
    what: 'a plain paragraph, its text changed',
    mention: 'none',
    seed: plainSeed,
    write: (d, _T, w) =>
      write(d, 'updateBlock', target(d, w), {
        content: [text(`Plain paragraph ${w === 0 ? 'X' : 'Y'}, edited.`)],
      }),
    landed: (bs, d, _T, w) => /edited\.$/.test(runsText(findBlock(bs, target(d, w))?.content)),
  },
  {
    id: 'U2',
    operation: 'updateBlock',
    what: 'a paragraph holding a mention, only the mention’s label changed',
    mention: 'label changed',
    seed: mentionSeed,
    write: (d, T, w) =>
      write(d, 'updateBlock', target(d, w), {
        content: [text('See '), mention(T.T1, `${labelOf(w)} relabelled`), text(' for more.')],
      }),
    landed: (bs, d, _T, w) => mentionOf(findBlock(bs, target(d, w)))?.text === `${labelOf(w)} relabelled`,
  },
  {
    id: 'U3',
    operation: 'updateBlock',
    what: 'a paragraph holding a mention, the mention’s TARGET changed (T1 to T2)',
    mention: 'target changed',
    seed: mentionSeed,
    write: (d, T, w) =>
      write(d, 'updateBlock', target(d, w), {
        content: [text('See '), mention(T.T2, labelOf(w)), text(' for more.')],
      }),
    landed: (bs, d, T, w) => mentionOf(findBlock(bs, target(d, w)))?.resourceId === T.T2,
  },
  {
    id: 'U4',
    operation: 'updateBlock',
    what: 'a paragraph holding a mention, only the text around the unchanged mention changed',
    mention: 'carried unchanged',
    seed: mentionSeed,
    write: (d, T, w) =>
      write(d, 'updateBlock', target(d, w), {
        content: [text('Look at '), mention(T.T1, labelOf(w)), text(' instead.')],
      }),
    landed: (bs, d, _T, w) => /^Look at /.test(runsText(findBlock(bs, target(d, w))?.content)),
  },
  {
    id: 'I1',
    operation: 'insertBlock',
    what: 'a plain paragraph inserted after the lead',
    mention: 'none',
    seed: plainSeed,
    write: (d, _T, w) =>
      write(d, 'insertBlock', null, {
        block: para(d.fresh[w], [text(`Inserted plain paragraph ${w + 1}.`)]),
        after: d.lead,
      }),
    landed: (bs, d, _T, w) => findBlock(bs, d.fresh[w]) !== null,
  },
  {
    id: 'I2',
    operation: 'insertBlock',
    what: 'a paragraph holding a mention, inserted after the lead',
    mention: 'inserted',
    seed: plainSeed,
    write: (d, T, w) =>
      write(d, 'insertBlock', null, {
        block: para(d.fresh[w], [text('See '), mention(T.T1, `Inserted ${w + 1}`), text(' for more.')]),
        after: d.lead,
      }),
    landed: (bs, d, T, w) => mentionOf(findBlock(bs, d.fresh[w]))?.resourceId === T.T1,
  },
  {
    id: 'D1',
    operation: 'deleteBlock',
    what: 'a plain paragraph deleted',
    mention: 'none',
    seed: plainSeed,
    write: (d, _T, w) => write(d, 'deleteBlock', target(d, w)),
    landed: (bs, d, _T, w) => findBlock(bs, target(d, w)) === null,
  },
  {
    id: 'D2',
    operation: 'deleteBlock',
    what: 'a paragraph holding a mention deleted',
    mention: 'removed',
    seed: mentionSeed,
    write: (d, _T, w) => write(d, 'deleteBlock', target(d, w)),
    landed: (bs, d, _T, w) => findBlock(bs, target(d, w)) === null,
  },
  {
    id: 'M1',
    operation: 'moveBlock',
    what: 'a plain paragraph moved after the tail',
    mention: 'none',
    seed: plainSeed,
    write: (d, _T, w) => write(d, 'moveBlock', target(d, w), { after: d.tail }),
    landed: (bs, d, _T, w) => {
      const ids = bs.map((b) => b.id);
      return ids.indexOf(target(d, w)) > ids.indexOf(d.tail);
    },
  },
  {
    id: 'M2',
    operation: 'moveBlock',
    what: 'a paragraph holding a mention moved after the tail',
    mention: 'moved',
    seed: mentionSeed,
    write: (d, _T, w) => write(d, 'moveBlock', target(d, w), { after: d.tail }),
    landed: (bs, d, _T, w) => {
      const ids = bs.map((b) => b.id);
      return ids.indexOf(target(d, w)) > ids.indexOf(d.tail);
    },
  },
];

interface Answer {
  readonly status: number;
  readonly code?: string;
  readonly headers?: Headers;
  readonly body?: any;
  readonly errors?: readonly Obj[];
}

const shown = (v: string | null | undefined) => v ?? '(none)';

export async function runBlockVersionsCheck(
  sb: SoakRuntime,
  o: BlockVersionsOptions,
): Promise<BlockVersionsItem[]> {
  const steps = o.run ?? sandboxRun({ name: 'block-versions-f15-3', out: () => undefined });
  const items: BlockVersionsItem[] = [];
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const observeAt = o.observeAtMs ?? ([0, 1000, 5000] as const);
  const settleMs = o.settleMs ?? 1500;
  const engine = sb.runtime.engine;
  const pid = sb.projectId;
  const origin = { kind: 'test' as const, client: 'sandbox-f15-3', tool: 'sandbox-block-versions-f15-3' };
  const base = (o.baseUrl ?? sb.runtime.config.lk.baseUrl).replace(/\/+$/, '');
  const tag = mintClientId(8);
  let keyCount = 0;
  const record = (item: BlockVersionsItem) => items.push(item);
  const wait = { sleep };

  // ---- through the engine (setup, reads and clean-up) ------------------------------------------------------------------
  const run = async (op: string, params: OpParams = {}, extra: Obj = {}): Promise<any> =>
    runSettled(
      { engine, projectId: pid },
      op,
      params,
      { origin, priority: 'P1', project: pid, ...extra },
      wait,
    );
  const readDoc = async (d: Doc): Promise<{ version: string | null; blocks: Obj[] }> => {
    const r = (await run('getDocumentBlocks', {
      path: { resourceId: d.pageId, documentId: d.docId },
    })) as Obj;
    return { version: typeof r.version === 'string' ? r.version : null, blocks: (r.blocks ?? []) as Obj[] };
  };

  // ---- raw requests: the governor's own fetch, so LegendKeeper's exact status, headers and body come back -----------
  const rawOnce = async (w: BlockWrite, ifMatch: string): Promise<Answer> => {
    try {
      const res = await sb.lk.call<Response>({
        operationId: w.opId,
        priority: 'P1',
        ...(w.body !== undefined ? { input: { body: w.body } } : {}),
        ...(w.method === 'POST' ? { idempotencyKey: `lkb.sandbox.f15-3.${tag}.${keyCount++}` } : {}),
        run: () =>
          sb.lk.fetch(`${base}/api/v3/projects/${pid}${w.suffix}`, {
            method: w.method,
            headers: {
              authorization: `Bearer ${o.apiKey}`,
              ...(w.body !== undefined ? { 'content-type': 'application/json' } : {}),
              'if-match': ifMatch,
            },
            ...(w.body !== undefined ? { body: JSON.stringify(w.body) } : {}),
          }),
      });
      const raw = await res.text();
      let body: any;
      try {
        body = raw ? JSON.parse(raw) : undefined;
      } catch {
        body = { unparsed: raw.slice(0, 200) };
      }
      return { status: res.status, headers: res.headers, body };
    } catch (e) {
      if (e instanceof BudgetWaitError) throw e;
      if (e instanceof BridgeLkError)
        return {
          status: e.status ?? 0,
          ...(e.code ? { code: e.code } : {}),
          ...(e.errors.length > 0 ? { errors: e.errors } : {}),
        };
      throw e;
    }
  };
  /** A write waits when the governor parks it for budget; it is never sent twice (a BudgetWaitError means nothing was sent). */
  const send = async (w: BlockWrite, ifMatch: string): Promise<Answer> => {
    for (let attempt = 0; ; attempt++) {
      try {
        return await rawOnce(w, ifMatch);
      } catch (e) {
        if (!(e instanceof BudgetWaitError) || attempt >= 5) throw e;
        await sleep(Math.max(1000, e.retryAtMs - Date.now()));
      }
    }
  };
  const ok2xx = (r: Answer) => r.status >= 200 && r.status <= 299;
  const said = (r: Answer) => `${r.status}${r.code ? ` ${r.code}` : ''}`;
  /** What the engine chains from a write's answer (src/jobs/engine.ts bindIfMatch): the body's version, else the ETag. */
  const versions = (r: Answer) => {
    const body =
      typeof r.body?.version === 'string' && r.body.version !== '' ? (r.body.version as string) : null;
    const etag = r.headers ? (parseEtag(r.headers) ?? null) : null;
    return { body, etag, chained: body ?? etag };
  };

  // ---- guard: the key belongs to exactly the sandbox project --------------------------------------------------------
  const projects = (await steps.step('guard', 'the key belongs to the sandbox project', () =>
    run('listProjects'),
  )) as { data?: { id: string }[] };
  const ids = (projects.data ?? []).map((x) => x.id);
  if (ids.length !== 1 || ids[0] !== pid)
    throw new Error(
      `Refusing to run: the key's project is [${ids.join(', ')}], not the sandbox project ${pid}.`,
    );

  // ---- the throwaway root and what the run makes ----------------------------------------------------------------------
  const stamp = new Date().toISOString();
  const root = (await steps.step('root', 'the throwaway root', () =>
    run('createResource', { body: { name: `lk-bridge f15-3 ${stamp}` } }),
  )) as Obj;
  const rootId = String(root.id);
  const pages: string[] = [];
  steps.defer('the throwaway pages and root deleted', async () => {
    const goneAlready = (e: unknown) => {
      const m = (e as Error).message ?? '';
      const lk = (e as { lk?: { status?: number; code?: string } }).lk;
      return (
        /\b404\b|NOT_FOUND|ALREADY_DELETED|already deleted|is deleted|was deleted|not found/i.test(m) ||
        lk?.status === 404 ||
        lk?.code === 'NOT_FOUND' ||
        lk?.code === 'ALREADY_DELETED' ||
        (e as { code?: string }).code === 'NOT_FOUND'
      );
    };
    const isGone = async (id: string) => {
      try {
        const r = (await run('getResource', { path: { resourceId: id } })) as Obj;
        return r?.deletedAt != null;
      } catch (e) {
        return goneAlready(e);
      }
    };
    const remove = async (id: string): Promise<string | null> => {
      for (let attempt = 0; ; attempt++) {
        try {
          await run(
            'deleteResource',
            { path: { resourceId: id }, query: { cascade: true } },
            { confirm: 'cascade' },
          );
          return null;
        } catch (e) {
          if (goneAlready(e)) return null;
          const m = (e as Error).message;
          if (attempt >= 3 || !/could not (be read|be listed|all be checked)|budget/i.test(m))
            return (await isGone(id)) ? null : m;
          await sleep(65_000);
        }
      }
    };
    const left: string[] = [];
    for (const id of [...pages].reverse()) {
      const why = await remove(id);
      if (why) left.push(`page ${id} (${why})`);
    }
    const why = await remove(rootId);
    if (why) left.push(`root ${rootId} (${why})`);
    if (left.length === 0)
      record({
        id: 'cleanup',
        title: 'the throwaway root and its pages deleted',
        verdict: 'pass',
        detail: `root ${rootId} and ${pages.length} page(s)`,
      });
    else
      record({
        id: 'cleanup',
        title: 'the throwaway root and its pages deleted',
        verdict: 'fail',
        detail: `left: ${left.join('; ')}. Delete them by hand (the root and everything under it).`,
      });
  });

  try {
    // ---- set-up: two mention targets, then one page per case with its three seeded documents ---------------------------
    const mkPage = async (
      name: string,
      documents?: readonly { name: string; type: 'page' }[],
    ): Promise<Obj> => {
      const made = (await run('createResource', {
        body: { name, parentId: rootId, ...(documents ? { documents } : {}) },
      })) as Obj;
      pages.push(String(made.id));
      return made;
    };
    const targets = await steps.step(
      'targets',
      'two pages for the mentions to point at',
      async (): Promise<Targets> => {
        const t1 = await mkPage('f15-3 target T1');
        const t2 = await mkPage('f15-3 target T2');
        return { T1: String(t1.id), T2: String(t2.id) };
      },
    );
    const cases = CASES.filter((c) => !o.only || o.only.includes(c.id));
    const VARIANTS = [
      ['A', 'one write'],
      ['B', 'two chained writes, raw'],
      ['J', 'two chained writes, one job'],
    ] as const;
    const docs = new Map<string, Doc>();
    await steps.step('seed', `${cases.length} scratch pages of three seeded documents each`, async () => {
      for (const c of cases) {
        const made = await mkPage(
          `f15-3 case ${c.id}`,
          VARIANTS.map(([name]) => ({ name, type: 'page' as const })),
        );
        const list = (made.documents ?? []) as Obj[];
        for (const [name] of VARIANTS) {
          const docId = String(list.find((x) => x.name === name)?.id ?? '');
          if (docId === '') throw new Error(`case ${c.id}: the new page has no document ${name}`);
          const d: Doc = {
            pageId: String(made.id),
            docId,
            lead: mintClientId(8),
            X: mintClientId(8),
            Y: mintClientId(8),
            tail: mintClientId(8),
            fresh: [mintClientId(8), mintClientId(8)],
          };
          const v0 = (await run('getDocumentBlocks', {
            path: { resourceId: d.pageId, documentId: d.docId },
          })) as Obj;
          await run('replaceDocumentBlocks', {
            path: { resourceId: d.pageId, documentId: d.docId },
            body: {
              blocks: [
                para(d.lead, [text('Lead paragraph.')]),
                para(d.X, c.seed(targets, 0)),
                para(d.Y, c.seed(targets, 1)),
                para(d.tail, [text('Tail paragraph.')]),
              ],
            },
            ifMatch: v0.version as string,
          });
          docs.set(`${c.id}.${name}`, d);
        }
      }
    });

    /** Reads a document until two reads `settleMs` apart agree; how many times the version moved on its own meanwhile. */
    const settle = async (d: Doc): Promise<{ version: string; moves: number }> => {
      let moves = 0;
      let v = (await readDoc(d)).version;
      for (let i = 0; i < 6; i++) {
        if (settleMs > 0) await sleep(settleMs);
        const n = (await readDoc(d)).version;
        if (n === v && v !== null) return { version: v, moves };
        moves++;
        v = n;
      }
      if (v === null) throw new Error('the document answered no version');
      return { version: v, moves };
    };
    const moved: string[] = [];
    const settled: string[] = [];

    for (const c of cases) {
      const T = targets;
      const base = { case: c.id, operation: c.operation, mention: c.mention } as const;

      // ---------------------------------------------------------------------------------------- .1 one write, observed
      await (async () => {
        const id = `${c.id}.1`;
        const title = `${c.operation}: ${c.what}; the answered version against fresh reads`;
        try {
          await steps.step(id, title, async () => {
            const d = docs.get(`${c.id}.A`)!;
            const s = await settle(d);
            settled.push(`${id}:${s.moves}`);
            if (s.moves > 0) moved.push(`${c.id}.A`);
            const w = c.write(d, T, 0);
            const r = await send(w, s.version);
            const answeredAt = Date.now();
            if (!ok2xx(r)) {
              record({
                id,
                title,
                verdict: 'inconclusive',
                detail: `the write was refused: ${said(r)} (If-Match ${s.version})`,
              });
              return;
            }
            const v = versions(r);
            const reads: { atMs: number; version: string | null }[] = [];
            let landed: boolean | null = null;
            for (const at of observeAt) {
              const delay = answeredAt + at - Date.now();
              if (delay > 0) await sleep(delay);
              const read = await readDoc(d);
              reads.push({ atMs: Date.now() - answeredAt, version: read.version });
              if (landed === null) landed = c.landed(read.blocks, d, T, 0);
            }
            const row: SingleRow = {
              ...base,
              status: r.status,
              body: v.body,
              etag: v.etag,
              reads,
              landed,
            };
            const diffs: string[] = [];
            if (v.body !== null && v.etag !== null && v.body !== v.etag)
              diffs.push(`the body says ${v.body} but the ETag says ${v.etag}`);
            if (v.chained === null) diffs.push('the write answered no version (no body version, no ETag)');
            for (const x of reads)
              if (x.version !== v.chained)
                diffs.push(`a read ${x.atMs} ms after the answer gives ${shown(x.version)}`);
            const detail = `answered ${shown(v.chained)} (body ${shown(v.body)}, ETag ${shown(v.etag)}); reads ${reads
              .map((x) => `${x.atMs} ms: ${shown(x.version)}`)
              .join('; ')}`;
            if (landed !== true)
              record({
                id,
                title,
                verdict: 'inconclusive',
                detail: `the write did not read back as made (${detail})`,
                single: row,
              });
            else if (diffs.length > 0)
              record({ id, title, verdict: 'noted', detail: `${diffs.join('; ')}. ${detail}`, single: row });
            else record({ id, title, verdict: 'pass', detail, single: row });
          });
        } catch (e) {
          record({
            id,
            title,
            verdict: 'inconclusive',
            detail: `the check could not complete: ${wholeError(e)}`,
          });
        }
      })();

      // ----------------------------------------------------------------------- .2 two chained writes, raw, LK judges
      await (async () => {
        const id = `${c.id}.2`;
        const title = `${c.operation}: ${c.what}; two writes, the second with the first's answered version, sent at once`;
        try {
          await steps.step(id, title, async () => {
            const d = docs.get(`${c.id}.B`)!;
            const s = await settle(d);
            settled.push(`${id}:${s.moves}`);
            if (s.moves > 0) moved.push(`${c.id}.B`);
            const r1 = await send(c.write(d, T, 0), s.version);
            const answered1 = Date.now();
            if (!ok2xx(r1)) {
              record({
                id,
                title,
                verdict: 'inconclusive',
                detail: `the first write was refused: ${said(r1)} (If-Match ${s.version})`,
              });
              return;
            }
            const v1 = versions(r1);
            if (v1.chained === null) {
              record({
                id,
                title,
                verdict: 'inconclusive',
                detail: 'the first write answered no version to chain from',
              });
              return;
            }
            const w2 = c.write(d, T, 1);
            const sentAt = Date.now();
            const r2 = await send(w2, v1.chained);
            const answered2 = Date.now();
            const refused = !ok2xx(r2);
            let fresh: string | null = null;
            let retried: ChainRow['retried'] = null;
            if (refused) {
              fresh = (await readDoc(d)).version;
              if (fresh !== null) {
                const r3 = await send(w2, fresh);
                retried = ok2xx(r3) ? 'accepted' : 'refused';
              }
            }
            const v2 = refused ? null : versions(r2);
            const after = refused ? null : (await readDoc(d)).version;
            const delay = answered2 + observeAt[2] - Date.now();
            if (delay > 0) await sleep(delay);
            const late = (await readDoc(d)).version;
            const row: ChainRow = {
              ...base,
              via: 'raw',
              first: { status: String(r1.status), chained: v1.chained },
              gapMs: sentAt - answered1,
              secondIfMatch: v1.chained,
              second: refused ? said(r2) : String(r2.status),
              refused,
              fresh,
              retried,
              after: refused ? null : (v2?.chained ?? null),
              settled: late,
            };
            const bits: string[] = [];
            if (refused)
              bits.push(
                `the second write was refused (${said(r2)}) with the first's answered version ${v1.chained}; the document then read ${shown(fresh)}; the same write with that version: ${retried ?? 'not tried'}`,
              );
            if (!refused && v2?.chained !== after)
              bits.push(
                `the second write answered ${shown(v2?.chained)} but a read straight after gave ${shown(after)}`,
              );
            if (!refused && late !== v2?.chained)
              bits.push(
                `5 s after the second answer the document reads ${shown(late)}, not ${shown(v2?.chained)}`,
              );
            const detail = `first answered ${v1.chained} (body ${shown(v1.body)}, ETag ${shown(v1.etag)}); second sent ${row.gapMs} ms later with it: ${row.second}${
              refused ? '' : `, answered ${shown(v2?.chained)}`
            }`;
            record({
              id,
              title,
              verdict: bits.length > 0 ? 'noted' : 'pass',
              detail: bits.length > 0 ? `${bits.join('; ')}. ${detail}` : detail,
              chain: row,
            });
          });
        } catch (e) {
          record({
            id,
            title,
            verdict: 'inconclusive',
            detail: `the check could not complete: ${wholeError(e)}`,
          });
        }
      })();

      // ------------------------------------------------------------------------ .3 the same two writes as one job
      await (async () => {
        const id = `${c.id}.3`;
        const title = `${c.operation}: ${c.what}; the same two writes as one job, the second step with ifMatchFrom the first`;
        try {
          await steps.step(id, title, async () => {
            const d = docs.get(`${c.id}.J`)!;
            const s = await settle(d);
            settled.push(`${id}:${s.moves}`);
            if (s.moves > 0) moved.push(`${c.id}.J`);
            const w1 = c.write(d, T, 0);
            const w2 = c.write(d, T, 1);
            const step1: StepSpec = { op: w1.opId, params: { ...w1.params, ifMatch: s.version } };
            const step2: StepSpec = { op: w2.opId, params: w2.params, ifMatchFrom: { step: 1 } };
            const sub = await engine.submit({
              kind: 'batch_ops',
              project: pid,
              steps: [step1, step2],
              onError: 'stop',
              priority: 'P1',
              origin,
              title: `f15-3 ${c.id} chained`,
            });
            if (!('jobId' in sub))
              throw new Error(`the job became a proposal, not a job: ${JSON.stringify(sub).slice(0, 300)}`);
            let job = await engine.wait(pid, sub.jobId, 25_000);
            for (let i = 0; i < 24 && !['succeeded', 'failed', 'cancelled'].includes(job.status); i++)
              job = await engine.wait(pid, sub.jobId, 25_000);
            const results = engine.stepResults(pid, sub.jobId) ?? [];
            const plans = engine.stepPlans(pid, sub.jobId) ?? [];
            const first = results.find((x) => x.stepNo === 1);
            const second = results.find((x) => x.stepNo === 2);
            const firstValue = (first?.value ?? {}) as Obj;
            const chained1 =
              typeof firstValue.version === 'string'
                ? firstValue.version
                : typeof firstValue.etag === 'string'
                  ? firstValue.etag
                  : null;
            const sentSecond = plans.find((x) => x.stepNo === 2)?.maybeSent ?? false;
            const err = (second?.error ?? job.lastError ?? null) as Obj | null;
            const refused = second?.status !== 'succeeded';
            const afterNow = (await readDoc(d)).version;
            const row: ChainRow = {
              ...base,
              via: 'job',
              first: { status: first?.status ?? 'none', chained: chained1 },
              gapMs: null,
              secondIfMatch: chained1,
              second: refused
                ? `${second?.status ?? 'not run'}${err?.code ? ` ${String(err.code)}` : ''}${sentSecond ? ', sent to LegendKeeper' : ', nothing sent'}`
                : 'succeeded',
              refused,
              fresh: refused ? afterNow : null,
              retried: null,
              after: afterNow,
              settled: null,
            };
            const delay = observeAt[2];
            if (delay > 0) await sleep(delay);
            const late = (await readDoc(d)).version;
            const final: ChainRow = { ...row, settled: late };
            const detail = `job ${job.status}; step 1 ${first?.status ?? 'none'} (answered ${shown(chained1)}); step 2 ${final.second}${
              err?.message ? `: ${String(err.message).slice(0, 300)}` : ''
            }; the document read ${shown(afterNow)}, then ${shown(late)} 5 s later`;
            if (first?.status !== 'succeeded')
              record({
                id,
                title,
                verdict: 'inconclusive',
                detail: `step 1 did not succeed: ${detail}`,
                chain: final,
              });
            else record({ id, title, verdict: refused ? 'noted' : 'pass', detail, chain: final });
          });
        } catch (e) {
          record({
            id,
            title,
            verdict: 'inconclusive',
            detail: `the check could not complete: ${wholeError(e)}`,
          });
        }
      })();
    }

    record({
      id: 'S1',
      title: 'a seeded document’s version stays put after its seed write (two reads, apart)',
      verdict: moved.length > 0 ? 'noted' : 'pass',
      detail:
        moved.length > 0
          ? `the version moved on its own between the two reads in: ${moved.join(', ')} (a late bump after the seed write, replaceDocumentBlocks)`
          : `no seeded document moved between two reads ${settleMs} ms apart (${settled.length} documents)`,
    });
  } finally {
    await steps.cleanup();
  }
  // The report lists the items in the order they ran, the clean-up last.
  return [...items.filter((i) => i.id !== 'cleanup'), ...items.filter((i) => i.id === 'cleanup')];
}

// ---- the report ------------------------------------------------------------------------------------------------------

const MARK = { pass: 'PASS', noted: 'NOTED', inconclusive: 'INCONCLUSIVE', fail: 'FAIL' } as const;
const pad = (s: string, n: number) => (s.length >= n ? s : s + ' '.repeat(n - s.length));

export function formatBlockVersionsReport(items: readonly BlockVersionsItem[]): string {
  const singles = items.filter((i) => i.single);
  const chains = items.filter((i) => i.chain);
  const W = 18;
  const rule = '='.repeat(150);
  const out: string[] = [
    '',
    rule,
    'LK-Bridge sandbox, F15.3: what version a block write answers, and whether a chained If-Match is accepted',
    rule,
    '',
    'Part 1. One write, the answered version against fresh reads of the document (+0 is straight after the answer)',
    [pad('case', 6), pad('operation', 12), pad('mention', 18), pad('answer: body', W), pad('answer: ETag', W)]
      .concat(
        (singles[0]?.single?.reads ?? []).map((r) => pad(`read +${r.atMs} ms`, W)),
        ['result'],
      )
      .join(' '),
    ...singles.map((i) => {
      const s = i.single!;
      return [
        pad(s.case, 6),
        pad(s.operation, 12),
        pad(s.mention, 18),
        pad(shown(s.body), W),
        pad(shown(s.etag), W),
      ]
        .concat(
          s.reads.map((r) => pad(shown(r.version), W)),
          [MARK[i.verdict]],
        )
        .join(' ');
    }),
    '',
    'Part 2. Two writes of the same kind on one document, the second sent with the first’s answered version as its If-Match',
    '  raw = straight to LegendKeeper through the governor (only LegendKeeper judges it); job = one engine job, second step ifMatchFrom the first',
    [
      pad('case', 6),
      pad('via', 4),
      pad('operation', 12),
      pad('mention', 18),
      pad('1st answered', W),
      pad('2nd If-Match', W),
      pad('gap', 7),
      pad('2nd write', 36),
      pad('fresh read after', W),
      pad('retry', 9),
      'result',
    ].join(' '),
    ...chains.map((i) => {
      const c = i.chain!;
      return [
        pad(c.case, 6),
        pad(c.via, 4),
        pad(c.operation, 12),
        pad(c.mention, 18),
        pad(shown(c.first.chained), W),
        pad(shown(c.secondIfMatch), W),
        pad(c.gapMs === null ? 'engine' : `${c.gapMs} ms`, 7),
        pad(c.second, 36),
        pad(c.refused ? shown(c.fresh) : `(${shown(c.after)})`, W),
        pad(c.retried ?? '-', 9),
        MARK[i.verdict],
      ].join(' ');
    }),
    '',
  ];

  // What the table says, computed, so a reader (and the owner's reply) need not count.
  const noted = (list: readonly BlockVersionsItem[]) =>
    list.filter((i) => i.verdict === 'noted').map((i) => i.id);
  const inconsistent = noted(items.filter((i) => i.single));
  const refusedRaw = items.filter((i) => i.chain?.via === 'raw' && i.chain.refused).map((i) => i.id);
  const refusedJob = items.filter((i) => i.chain?.via === 'job' && i.chain.refused).map((i) => i.id);
  const notedChains = noted(items.filter((i) => i.chain));
  const mentionCase = (id: string) => {
    const k = items.find((i) => i.id === id)?.single ?? items.find((i) => i.id === id)?.chain;
    return k ? k.mention !== 'none' : false;
  };
  out.push(
    'What it shows',
    `  Part 1: ${singles.length - inconsistent.length} of ${singles.length} writes answered the version a fresh read then gave, at every time observed${
      inconsistent.length > 0 ? `; NOT so for ${inconsistent.join(', ')}` : ''
    }.`,
    `  Part 2, raw: the second write was ${refusedRaw.length === 0 ? 'accepted in every case' : `REFUSED by LegendKeeper in ${refusedRaw.join(', ')}`}.`,
    `  Part 2, job: the second step was ${refusedJob.length === 0 ? 'accepted in every case' : `REFUSED in ${refusedJob.join(', ')}`}.`,
  );
  const withMention = [...inconsistent, ...refusedRaw, ...refusedJob].filter(mentionCase);
  const withoutMention = [...inconsistent, ...refusedRaw, ...refusedJob].filter((id) => !mentionCase(id));
  if (withMention.length + withoutMention.length > 0)
    out.push(
      `  Of those, ${withMention.length} involve a mention (${withMention.join(', ') || 'none'}) and ${withoutMention.length} do not (${withoutMention.join(', ') || 'none'}).`,
    );
  if (notedChains.length > 0 && refusedRaw.length === 0 && refusedJob.length === 0)
    out.push(`  Chains NOTED without a refusal (a later bump seen): ${notedChains.join(', ')}.`);
  out.push('');
  for (const i of items.filter((x) => !x.single && !x.chain))
    out.push(`[${MARK[i.verdict]}] (${i.id}) ${i.title}\n        ${i.detail}`);
  out.push(
    '',
    'Every row, in full',
    ...items
      .filter((i) => i.single || i.chain)
      .map((i) => `[${MARK[i.verdict]}] (${i.id}) ${i.title}\n        ${i.detail}`),
    '',
    rule,
    `${items.filter((i) => i.verdict === 'pass').length} PASS, ${items.filter((i) => i.verdict === 'noted').length} NOTED, ${
      items.filter((i) => i.verdict === 'inconclusive').length
    } INCONCLUSIVE, ${items.filter((i) => i.verdict === 'fail').length} FAIL. Send back everything between the two rules.`,
    '',
  );
  return out.join('\n');
}
