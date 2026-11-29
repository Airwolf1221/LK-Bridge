/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-assignment -- LK results are untyped JSON */
/**
 * v3 F14 (ADR 0084), opt-in, WRITES then cleans up, on the test world only: the chronology prose clean-up end to end. A
 * throwaway chronology re-dated as a migration is, a prose page holding its old dates and KCYs in a link, in bold and
 * beside a mention, the migration map built from two snapshots, the prose check, and `chronology_prose_fix` at scope
 * `write`, read back live. Written for the owner; never run by an agent or in CI. On the server:
 *
 *   sudo -u lkbridge /opt/lk-bridge/app/deploy/sandbox-test.sh --project test -- f14-prose
 *
 * It runs on a temporary database that starts as a READ-ONLY copy of the project's settings, repository tree and packs
 * from the bridge's database (`copyBridgeState`); it never writes to the bridge's database, and it never touches test's
 * own chronology: it builds a THROWAWAY one and confirms it in the temporary database only. Its snapshots are of its own
 * pages (and the AI REPOSITORY's root, for their place), never the test world. Each step prints PASS or FAIL:
 *
 * - **P1** a throwaway index `lk-bridge f14 check <time>` under the AI REPOSITORY holding a throwaway chronology (a Main
 *   document with its index table, two ages: the calendar's last two eras, each a table of two rows and a timeline),
 *   confirmed in the temporary database; a full snapshot of it ("before"); then two rows re-dated (the "migration"); a
 *   prose page beside it; a second full snapshot ("now"); PRINTED as `F14 CHRONOLOGY …`;
 * - **P2** the prose page: an old date in a link, an old date in bold, an old date beside a mention, a KCY of the old
 *   calendar, and a current date (never touched);
 * - **P3** the migration map built from the two snapshots with NO LegendKeeper request, then the prose check: the
 *   findings (old dates and the KCY, fixable) PRINTED as `F14 MAP …` and `F14 PROSE …`;
 * - **P4** `chronology_prose_fix` on the prose page at scope `write`: ONE job, verified;
 * - **P5** read back LIVE: only the mentions changed; every run's other text, its bold and its link, the mention and the
 *   current date exactly as they were.
 *
 * Clean-up: the throwaway index deleted with everything under it (the chronology and the prose page), even after a
 * failure (test/sandbox/steps.ts). Cost: about 20 writes and 50 reads.
 */
import { pino } from 'pino';
import { formatKcy } from '../../src/calendar/index.js';
import { PatService } from '../../src/auth/pats.js';
import { AuthStore } from '../../src/auth/store.js';
import { buildMigrationMap } from '../../src/chronology/map-build.js';
import { mintClientId } from '../../src/jobs/ids.js';
import type { OpParams, Principal } from '../../src/jobs/index.js';
import type { McpToolContext } from '../../src/mcp/server.js';
import { alreadyGone, type RawLk } from './f4b-probe.js';
import type { SoakRuntime } from './soak.js';
import { sandboxRun, type SandboxRun } from './steps.js';
import { waitForJob, type WaitOptions } from './wait.js';
import { wholeError } from './whole.js';
import { copyBridgeState } from './write-scope.js';

type Obj = Record<string, any>;
export interface F14CheckItem {
  readonly id: string;
  readonly title: string;
  readonly verdict: 'pass' | 'fail';
  readonly detail: string;
}

const t = (text: string, extra: Obj = {}) => ({ text, ...extra });
const cell = (content: unknown[], header = false) => ({
  kind: 'tableCell',
  ...(header ? { header: true } : {}),
  children: [{ kind: 'paragraph', content }],
});
const row = (cells: unknown[][], header = false) => ({
  kind: 'tableRow',
  children: cells.map((c) => cell(c, header)),
});

/**
 * A FULL snapshot of these pages only (the temporary database): their pieces captured now (a change snapshot of them,
 * `capturePages`), then written again as a full snapshot holding exactly them, so the migration map has a "before" and
 * a "now" of the check's own pages and never the test world's.
 */
async function fullOfPages(sb: SoakRuntime, pageIds: readonly string[], note: string): Promise<string> {
  const rt = sb.runtime;
  const snaps = rt.snapshots;
  const started = Date.now();
  const r = await snaps.capturePages(sb.projectId, pageIds, { trigger: { check: 'f14-prose', note } });
  if (!r.snapshotId) throw new Error(`the pages were not snapshotted: ${r.summary}`);
  const change = await snaps.manifest(r.snapshotId);
  if (!change) throw new Error(`the change snapshot ${r.snapshotId} cannot be read`);
  const full = snaps.buildManifest({
    projectId: sb.projectId,
    kind: 'full',
    startedAt: started,
    rootId: rt.tree.queries.root(sb.projectId).data?.id ?? null,
    trigger: { check: 'f14-prose', note: `${note}: the check's own pages only (the temporary database)` },
    pages: [...change.pages],
    library: null,
    counts: { reads: 0, downloads: 0, newObjects: 0, newBytes: 0 },
  });
  const row = await snaps.writeSnapshot(full);
  // The next snapshot must be taken after this one (the readers order snapshots by time).
  while (Date.now() <= row.takenAt) await new Promise((res) => setTimeout(res, 2));
  return row.id;
}

export async function runF14Check(
  sb: SoakRuntime,
  raw: RawLk,
  name: string,
  o: { readonly bridgeDbPath: string; readonly run?: SandboxRun; readonly wait?: WaitOptions },
): Promise<F14CheckItem[]> {
  const steps = o.run ?? sandboxRun({ name: 'f14-prose', out: () => undefined });
  const rt = sb.runtime;
  const pid = sb.projectId;
  const items: F14CheckItem[] = [];
  const check = async (id: string, title: string, fn: () => Promise<string>): Promise<boolean> => {
    try {
      items.push({ id, title, verdict: 'pass', detail: await steps.step(id, title, fn) });
      return true;
    } catch (e) {
      items.push({ id, title, verdict: 'fail', detail: wholeError(e) });
      return false;
    }
  };
  copyBridgeState({ bridgeDbPath: o.bridgeDbPath, target: sb.db, projectId: pid, runtime: rt });
  const profile = rt.policy.commands.createProfile('owner', {
    label: `f14 check ${Date.now()}`,
    kind: 'other',
    scope: 'write',
  });
  const pats = new PatService({
    store: new AuthStore(sb.db),
    event: () => undefined,
    now: () => Math.floor(Date.now() / 1000),
  });
  const who: Principal = rt.policy.store.lookupPrincipal(
    pats.create({ name: 'f14 check', profileId: profile.id, expiresInDays: 1 }).pat.id,
  )!.principal;
  const silent = pino({ level: 'silent' }) as unknown as McpToolContext['log'];
  const tool = async (tn: string, args: Obj): Promise<Obj> => {
    const provider = rt.tools.find((x) => x.name === tn);
    if (!provider) throw new Error(`${tn} is not a tool of this bridge`);
    const parsed = provider.inputSchema.safeParse({ project: name, ...args });
    if (!parsed.success) throw new Error(`${tn}: ${parsed.error.message}`);
    const res = await provider.handler(parsed.data, {
      caller: undefined,
      signal: AbortSignal.timeout(10 * 60_000),
      log: silent,
      principal: who,
      scope: 'write',
      showLowLevelTools: false,
    });
    const text = (res.content as readonly { text?: string }[]).map((c) => c.text ?? '').join('\n');
    const body = JSON.parse(text.split('\n').slice(0, -1).join('\n')) as Obj;
    if (res.isError === true)
      throw new Error(`${tn}: ${String(body.error?.code)} ${String(body.error?.message)}`);
    return body;
  };
  // The bridge's own writes (through the engine, so the repository tree follows the throwaway pages).
  const run = async (op: string, params: OpParams): Promise<Obj> => {
    const r = await rt.engine.run(op, params, {
      project: pid,
      origin: { kind: 'test', client: 'sandbox', tool: 'f14-prose' },
      priority: 'P1',
    });
    if (r.status !== 'succeeded') throw new Error(`${op}: ${r.status} ${JSON.stringify(r).slice(0, 400)}`);
    return r.result as Obj;
  };

  const stamp = new Date().toISOString().replace(/\D/g, '').slice(0, 14);
  const made: { index: string | null } = { index: null };
  steps.defer('the throwaway index deleted with everything under it', async () => {
    const left: string[] = [];
    if (made.index)
      try {
        await raw.request('deleteResource', 'DELETE', `/resources/${made.index}?cascade=true`);
      } catch (e) {
        if (!alreadyGone(e)) left.push(`${made.index}: ${(e as Error).message}`);
      }
    items.push({
      id: 'cleanup',
      title: 'the throwaway index deleted with the chronology and the prose page (404 counts as cleaned)',
      verdict: left.length === 0 ? 'pass' : 'fail',
      detail: left.length === 0 ? 'nothing left' : `left behind: ${left.join('; ')}. Delete by hand.`,
    });
  });

  const ctx = {
    chronology: '',
    prose: '',
    proseDoc: '',
    before: '',
    now: '',
    old: ['', ''] as [string, string],
    moved: ['', ''] as [string, string],
    oldKcy: '',
    newKcy: '',
    current: '',
  };
  try {
    const root = rt.projects.list().find((p) => p.id === pid)?.settings.aiRepositoryRootId;
    const ok1 = await check(
      'P1',
      'a throwaway chronology, confirmed in the temporary database, migrated between two snapshots',
      async () => {
        const cals = ((await run('listCalendars', {})).data ?? []) as Obj[];
        const confirmed = rt.chronology.config(pid).calendarId;
        const def = cals.find((c) => c.id === confirmed) ?? (cals.length === 1 ? cals[0] : null);
        if (!def) throw new Error(`no calendar to use (${cals.length} calendars, none confirmed)`);
        const cal = rt.chronology.remember(pid, def);
        const eras = cal.engine.eras.slice(-2);
        if (eras.length < 2) throw new Error('the calendar has fewer than two eras');
        const style = rt.chronology.config(pid).style;
        const day = (era: (typeof eras)[number], years: number, d: number) => {
          const y0 = cal.engine.eventDate(era.startsAt).year;
          return cal.engine.formatTable(
            cal.engine.compose({ era, year: y0 + years, monthIndex: 0, day: d }),
            3,
            style.date,
          );
        };
        const kcy = (d: string) => formatKcy(cal.parser.parse(d, style.date).kcy, style.kcy);
        const index = await run('createResource', {
          body: { name: `[INDEX] lk-bridge f14 check ${stamp}`, ...(root ? { parentId: root } : {}) },
        });
        made.index = String(index.id);
        const page = await run('createResource', {
          body: {
            name: `lk-bridge f14 chronology ${stamp}`,
            parentId: made.index,
            documents: [
              { name: 'Main', type: 'page' },
              ...eras.map((e) => ({ name: `${e.name} - Table`, type: 'page' })),
            ],
          },
        });
        ctx.chronology = String(page.id);
        const docs = (page.documents ?? []) as Obj[];
        const mainDoc = String(docs.find((d) => d.name === 'Main')?.id);
        const tables = eras.map((e) => String(docs.find((d) => d.name === `${e.name} - Table`)?.id));
        const timelines: string[] = [];
        for (const e of eras) {
          const tl = await run('createDocument', {
            path: { resourceId: ctx.chronology },
            body: { name: `${e.name} - Timeline`, type: 'time', calendarId: String(def.id) },
          });
          timelines.push(String(tl.id));
          await run('createLane', {
            path: { resourceId: ctx.chronology, documentId: String(tl.id) },
            body: { id: mintClientId(24), name: 'Historical Events', rank: 'aV', size: 'sm' },
          });
        }
        const write = async (documentId: string, blocks: Obj[]) => {
          const path = { resourceId: ctx.chronology, documentId };
          const doc = await run('getDocumentBlocks', { path });
          await run('replaceDocumentBlocks', { path, body: { blocks }, ifMatch: String(doc.version) });
        };
        // The older era: two rows that the "migration" moves; the newer: two rows it keeps.
        ctx.old = [day(eras[0]!, 40, 1), day(eras[0]!, 60, 3)];
        ctx.moved = [day(eras[0]!, 20, 1), day(eras[0]!, 30, 3)];
        ctx.current = day(eras[1]!, 2, 5);
        ctx.oldKcy = kcy(ctx.old[0]);
        ctx.newKcy = kcy(ctx.moved[0]);
        const table = (rows: [string, string][]) => [
          {
            kind: 'table',
            children: [
              row([[t('Historical Event')], [t('Date')], [t('KCY')]], true),
              ...rows.map(([ev, d]) => row([[t(ev)], [t(d)], [t(kcy(d))]])),
            ],
          },
        ];
        const rowsOld: [string, string][] = [
          ['The f14 gate is raised', ctx.old[0]],
          ['The f14 walls fall', ctx.old[1]],
        ];
        await write(tables[0]!, table(rowsOld));
        await write(
          tables[1]!,
          table([
            ['The f14 tower stands', ctx.current],
            ['The f14 tower falls', day(eras[1]!, 3, 7)],
          ]),
        );
        await write(mainDoc, [
          {
            kind: 'table',
            children: [
              row(
                [[t('Age')], [t('Event count')], [t('Complete dated table')], [t('Interactive timeline')]],
                true,
              ),
              ...eras.map((e, i) =>
                row([
                  [t(e.name)],
                  [t('2')],
                  [
                    {
                      mention: {
                        resourceId: ctx.chronology,
                        documentId: tables[i],
                        text: `${e.name} - Table`,
                      },
                    },
                  ],
                  [
                    {
                      mention: {
                        resourceId: ctx.chronology,
                        documentId: timelines[i],
                        text: `${e.name} - Timeline`,
                      },
                    },
                  ],
                ]),
              ),
            ],
          },
        ]);
        await rt.tree.processPending();
        rt.projects.setSetting(pid, 'chronology', null);
        rt.projects.setSetting(pid, 'chronologyResourceId', ctx.chronology);
        const found = await rt.chronology.lookup(pid, 'P1');
        if (!found.proposed)
          throw new Error(`the throwaway chronology was not found: ${found.problems.join('; ')}`);
        rt.chronology.update('owner', pid, found.proposed);
        const pages = [...(root ? [root] : []), made.index, ctx.chronology];
        ctx.before = await fullOfPages(sb, pages, 'before the migration');
        // The migration: the older era's two rows re-dated in place (their row ids kept), as the owner's was.
        const doc = await run('getDocumentBlocks', {
          path: { resourceId: ctx.chronology, documentId: tables[0]! },
        });
        const blocks = JSON.parse(
          JSON.stringify(doc.blocks)
            .split(`"${ctx.old[0]}"`)
            .join(`"${ctx.moved[0]}"`)
            .split(`"${ctx.old[1]}"`)
            .join(`"${ctx.moved[1]}"`)
            .split(`"${kcy(ctx.old[0])}"`)
            .join(`"${kcy(ctx.moved[0])}"`)
            .split(`"${kcy(ctx.old[1])}"`)
            .join(`"${kcy(ctx.moved[1])}"`),
        );
        await run('replaceDocumentBlocks', {
          path: { resourceId: ctx.chronology, documentId: tables[0]! },
          body: { blocks },
          ifMatch: String(doc.version),
        });
        return `F14 CHRONOLOGY page=${ctx.chronology} ages=${eras.map((e) => e.name).join(', ')} moved ${ctx.old[0]} → ${ctx.moved[0]}, ${ctx.old[1]} → ${ctx.moved[1]}; before=${ctx.before} (temporary database)`;
      },
    );
    if (!ok1) return items;

    const ok2 = await check(
      'P2',
      'a prose page: old dates in a link, in bold and beside a mention; an old KCY; a current date',
      async () => {
        const page = await run('createResource', {
          body: {
            name: `lk-bridge f14 prose ${stamp}`,
            parentId: made.index!,
            documents: [{ name: 'Main', type: 'page' }],
          },
        });
        ctx.prose = String(page.id);
        ctx.proseDoc = String(((page.documents ?? []) as Obj[]).find((d) => d.name === 'Main')?.id);
        const path = { resourceId: ctx.prose, documentId: ctx.proseDoc };
        const doc = await run('getDocumentBlocks', { path });
        await run('replaceDocumentBlocks', {
          path,
          ifMatch: String(doc.version),
          body: {
            blocks: [
              {
                kind: 'paragraph',
                content: [
                  t('The gate was raised on '),
                  t(ctx.old[0], { link: 'https://example.org/f14' }),
                  t(` (${ctx.oldKcy} KCY).`),
                ],
              },
              {
                kind: 'paragraph',
                content: [t('The walls fell on '), t(ctx.old[1], { bold: true }), t(', the chronicle says.')],
              },
              {
                kind: 'paragraph',
                content: [
                  { mention: { resourceId: ctx.chronology, text: 'the chronology' } },
                  t(` names the tower’s day as ${ctx.current}.`),
                ],
              },
            ],
          },
        });
        await rt.tree.processPending();
        const root = rt.projects.list().find((p) => p.id === pid)?.settings.aiRepositoryRootId;
        ctx.now = await fullOfPages(
          sb,
          [...(root ? [root] : []), made.index!, ctx.chronology, ctx.prose],
          'after the migration',
        );
        return `F14 PROSE PAGE ${ctx.prose}; now=${ctx.now}`;
      },
    );
    if (!ok2) return items;

    const ok3 = await check(
      'P3',
      'the map from the two snapshots (no LegendKeeper request), then the prose check',
      async () => {
        const calls0 = rt.engine.queries.listJobs(pid, { limit: 1 }).length;
        void calls0;
        const s = rt.snapshots;
        const built = await buildMigrationMap(
          {
            index: s.index,
            piece: (sha) => s.store.getJson<unknown>(sha),
            retention: { keepFullDays: s.settings.keepFullDays, keepWeekly: s.settings.keepWeekly },
          },
          {
            lastWrite: (ids) => rt.migrationMaps.lastWrite(pid, ids),
            projectId: pid,
            config: rt.chronology.config(pid),
            calendar: rt.chronology.calendar(pid)!,
            beforeSnapshotId: ctx.before,
          },
        );
        const map = rt.migrationMaps.save(pid, { ...built, actor: 'owner' });
        if (map.counts.dateChanged !== 2) throw new Error(`the map counts ${JSON.stringify(map.counts)}`);
        await rt.audits.run(pid, 'manual');
        const open = rt.audits.store.list(pid, {
          code: ['chronology_prose_kcy', 'chronology_prose_old_date'],
          pageId: ctx.prose,
          state: 'open',
          limit: 50,
        }).findings;
        const dates = open
          .filter((f) => f.code === 'chronology_prose_old_date')
          .map((f) => String(f.fix?.args.from));
        if (!dates.includes(ctx.old[0]) || !dates.includes(ctx.old[1]))
          throw new Error(
            `old-date findings: ${JSON.stringify(dates)}; the run: ${rt.chronologyProse.lastRun(pid)?.summary ?? 'none'}`,
          );
        return `F14 MAP ${map.id} ${JSON.stringify(map.counts)}; F14 PROSE ${open.length} fixable on the page (${open.map((f) => `${String(f.fix?.args.from)} → ${String(f.fix?.args.to)}`).join('; ')}); ${rt.chronologyProse.lastRun(pid)?.summary ?? ''}`;
      },
    );
    if (!ok3) return items;

    const ok4 = await check(
      'P4',
      'chronology_prose_fix on the prose page at scope write: one job, verified',
      async () => {
        const body = await tool('chronology_prose_fix', { page: ctx.prose });
        if (body.status === 'proposal_captured') throw new Error('it became a proposal at scope write');
        const jobId = typeof body.jobId === 'string' ? body.jobId : '';
        if (jobId) {
          const job = await waitForJob(rt.engine, pid, jobId, 'chronology_prose_fix', o.wait ?? {});
          if (job.status !== 'succeeded')
            throw new Error(`job ${jobId} ${job.status} ${JSON.stringify(job.lastError)}`);
        }
        if (body.verified !== true && body.status !== 'written')
          throw new Error(`not verified: ${JSON.stringify(body).slice(0, 800)}`);
        return `job ${jobId || '(answered)'}; ${(body.findings as Obj[]).map((f) => `${String(f.from)} → ${String(f.to)} ${String(f.outcome)}`).join('; ')}`;
      },
    );
    if (!ok4) return items;

    await check('P5', 'read back LIVE: only the mentions changed', async () => {
      const doc = await raw.request(
        'getDocumentBlocks',
        'GET',
        `/resources/${ctx.prose}/docs/${ctx.proseDoc}/blocks`,
      );
      const blocks = (doc.blocks ?? []) as Obj[];
      const runs = blocks.map((b) => (b.content ?? []) as Obj[]);
      const link = runs[0]?.[1];
      const bold = runs[1]?.[1];
      if (link?.text !== ctx.moved[0] || link?.link !== 'https://example.org/f14')
        throw new Error(`the link run is ${JSON.stringify(link)}`);
      if (bold?.text !== ctx.moved[1] || bold?.bold !== true)
        throw new Error(`the bold run is ${JSON.stringify(bold)}`);
      if (runs[0]?.[2]?.text !== ` (${ctx.newKcy} KCY).`)
        throw new Error(`the KCY run is ${JSON.stringify(runs[0]?.[2])}`);
      if (runs[0]?.[0]?.text !== 'The gate was raised on ' || runs[1]?.[2]?.text !== ', the chronicle says.')
        throw new Error(`other runs changed: ${JSON.stringify(runs.slice(0, 2))}`);
      const m = runs[2]?.[0];
      if (!m?.mention || m.mention.resourceId !== ctx.chronology)
        throw new Error(`the mention is ${JSON.stringify(m)}`);
      const tail = String(runs[2]?.[1]?.text ?? '');
      if (tail !== ` names the tower’s day as ${ctx.current}.`)
        throw new Error(`the third paragraph reads ${JSON.stringify(tail)}`);
      return `LIVE ${JSON.stringify(runs.map((r) => r.map((x) => x.text ?? `[${String(x.mention?.text)}]`).join('')))}`;
    });
  } finally {
    await steps.cleanup();
  }
  return items;
}

/** The report as the real run prints it: every item whole. */
export function formatF14Report(items: readonly F14CheckItem[]): string {
  return [
    '',
    'LK-Bridge sandbox: the chronology prose clean-up (F14, ADR 0084)',
    ...items.map((i) => `[${i.verdict.toUpperCase()}] (${i.id}) ${i.title}\n        ${i.detail}`),
    '',
  ].join('\n');
}
