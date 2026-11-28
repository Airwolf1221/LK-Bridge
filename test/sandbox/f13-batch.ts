/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-explicit-any -- LK results and tool results are untyped JSON */
/**
 * v3 F13 (ADR 0083), opt-in, WRITES then cleans up: the pack's creation tools and an agent's choice of a plan's items,
 * through the bridge's own tools at scope `write`, read back live. Written for the owner; never run by an agent or in
 * CI. On the server:
 *
 *   sudo -u lkbridge /opt/lk-bridge/app/deploy/sandbox-test.sh --project test -- f13-batch
 *
 * It runs on a temporary database that starts as a READ-ONLY copy of the project's settings, repository tree, registry
 * and packs from the bridge's database (`copyBridgeState`); it never writes to the bridge's database. The Arkona pack's
 * governance is pointed, in the TEMPORARY database only, at a throwaway governance page under the check's own index
 * (`ensureSandboxGovernance`). One temporary principal exists there only: an AGENT at scope `write`. Each step reports
 * PASS or FAIL:
 *
 * - **B0** a throwaway index `[INDEX] lk-bridge f13 check <time>` with its governance page, the pack approved (temporary
 *   database), and inside it a throwaway continents parent `[NAV] Arkona’s Continents`;
 * - **B1** `arkona_create_territory` (C4): a throwaway continent under that parent (its index, Reference and required
 *   categories, Conflicts inside Historical Events), ONE job;
 * - **B2** `arkona_create_owner` (C1): a compact Polity in the continent's Polities, then a batch of three owners at scope
 *   `write`: an Institution that promotes that nation, a second homed on it with `homeKey`, an Event depending on the
 *   first (`dependencyKeys`), as ONE job;
 * - **B3** `create_many_resources` (C2) of two owners is refused (`USE_ARKONA_CREATE_OWNER`) with ONE suggested batch of
 *   both, and nothing is written;
 * - **B4** `arkona_rename` (C3): a throwaway Working compact character renamed with `exclude` on one of its two
 *   restatements (the dry run's `planVersion`);
 * - **B5** read back LIVE: the continent in its parent with its categories in order, the nation index made once with both
 *   Institutions in it, the character's new name, the restatement left out still naming the old one and the other
 *   renamed.
 *
 * Clean-up: the throwaway index deleted with everything under it (the continent, the owners, the governance page), and
 * the character's Working set, even after a failure or a step's timeout, and again from the test file's `afterAll`; a
 * page already deleted counts as cleaned. Cost: about 120 writes and 260 reads.
 */
import { pino } from 'pino';
import { PatService } from '../../src/auth/pats.js';
import { AuthStore } from '../../src/auth/store.js';
import type { Principal } from '../../src/jobs/index.js';
import type { McpToolContext } from '../../src/mcp/server.js';
import { ProjectStore } from '../../src/projects/index.js';
import { alreadyGone, deleteProbe, type RawLk } from './f4b-probe.js';
import { ensureSandboxGovernance } from './governance.js';
import { snapshotPagesOnly } from './page-snapshot.js';
import type { SoakRuntime } from './soak.js';
import { sandboxRun, type SandboxRun } from './steps.js';
import { waitForJob, type WaitOptions } from './wait.js';
import { copyBridgeState } from './write-scope.js';

type Obj = Record<string, any>;

export interface F13CheckItem {
  readonly id: string;
  readonly title: string;
  readonly verdict: 'pass' | 'fail';
  readonly detail: string;
}

/** Letters only (a character's name parts), from the time. */
const letters = (stamp: string) =>
  stamp
    .replace(/\D/g, '')
    .slice(-6)
    .split('')
    .map((d) => 'abcdefghij'[Number(d)])
    .join('');

export async function runF13Check(
  sb: SoakRuntime,
  raw: RawLk,
  name: string,
  o: { readonly bridgeDbPath: string; readonly run?: SandboxRun; readonly wait?: WaitOptions },
): Promise<F13CheckItem[]> {
  const steps = o.run ?? sandboxRun({ name: 'f13-batch', out: () => undefined });
  const rt = sb.runtime;
  const pid = sb.projectId;
  const wait = o.wait ?? {};
  const items: F13CheckItem[] = [];
  const check = async (id: string, title: string, fn: () => Promise<string>): Promise<boolean> => {
    try {
      items.push({ id, title, verdict: 'pass', detail: await steps.step(id, title, fn) });
      return true;
    } catch (e) {
      items.push({ id, title, verdict: 'fail', detail: e instanceof Error ? e.message : String(e) });
      return false;
    }
  };
  const copied = copyBridgeState({
    bridgeDbPath: o.bridgeDbPath,
    target: sb.db,
    projectId: pid,
    runtime: rt,
    registry: true,
  });
  if (!copied.packs.includes('arkona') || !rt.packs.get('arkona')?.rules.indexTaxonomy) {
    items.push({
      id: 'B0',
      title: 'the Arkona pack, with its index rules, is attached to this project',
      verdict: 'fail',
      detail: `packs attached: ${copied.packs.join(', ') || 'none'}; deploy F13 first`,
    });
    return items;
  }
  const settings = (new ProjectStore(sb.db).byId(pid)?.settings ?? {}) as Obj;
  const rootId = typeof settings.aiRepositoryRootId === 'string' ? settings.aiRepositoryRootId : null;
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const tag = letters(stamp);
  const territory = `Lkbf ${tag.charAt(0).toUpperCase()}${tag.slice(1)}`;
  const nation = `${territory} Realm`;
  const surname = `Probe${tag}`;
  const character = `Lkb ${surname}`;
  const renamed = `Lkb ${surname}x`;
  const made: { index: string | null; character: string[] } = { index: null, character: [] };
  steps.defer('the throwaway index and the character’s set deleted', async () => {
    const problems: string[] = [];
    for (const id of [...made.character, made.index]) {
      if (!id) continue;
      try {
        await deleteProbe(raw, id);
      } catch (e) {
        if (!alreadyGone(e)) problems.push(`${id}: ${(e as Error).message}`);
      }
    }
    if (problems.length > 0) {
      items.push({
        id: 'cleanup',
        title: 'the throwaway pages deleted',
        verdict: 'fail',
        detail: `${problems.join('; ')}. Delete them by hand.`,
      });
      throw new Error(problems.join('; '));
    }
    items.push({
      id: 'cleanup',
      title: 'the throwaway pages deleted',
      verdict: 'pass',
      detail: 'nothing left',
    });
  });

  // ------------------------------------------------------------------------------------------ the agent
  const pats = new PatService({
    store: new AuthStore(sb.db),
    event: () => undefined,
    now: () => Math.floor(Date.now() / 1000),
  });
  const profile = rt.policy.commands.createProfile('owner', {
    label: 'lk-bridge f13 agent',
    kind: 'other',
    scope: 'write',
  });
  const created = pats.create({ name: 'lk-bridge f13 agent', profileId: profile.id, expiresInDays: 1 });
  const agent: Principal | undefined = rt.policy.store.lookupPrincipal(created.pat.id)?.principal;
  const silent = pino({ level: 'silent' }) as unknown as McpToolContext['log'];
  const tool = async (toolName: string, args: Obj): Promise<Obj> => {
    if (!agent) throw new Error('the temporary agent could not be resolved');
    const provider = rt.tools.find((x) => x.name === toolName);
    if (!provider) throw new Error(`the bridge has no tool ${toolName}`);
    const parsed = provider.inputSchema.safeParse({ project: name, ...args });
    if (!parsed.success) throw new Error(`${toolName}: the arguments were refused: ${parsed.error.message}`);
    const res = await provider.handler(parsed.data, {
      caller: undefined,
      signal: AbortSignal.timeout(15 * 60_000),
      log: silent,
      principal: agent,
      scope: 'write',
      showLowLevelTools: true,
    });
    const text = (res.content as readonly { text?: string }[]).map((c) => c.text ?? '').join('\n');
    const lines = text.split('\n');
    try {
      return JSON.parse(lines.slice(0, -1).join('\n')) as Obj;
    } catch {
      try {
        return JSON.parse(text) as Obj;
      } catch {
        return { text };
      }
    }
  };
  const direct = async (toolName: string, args: Obj): Promise<Obj> => {
    const body = await tool(toolName, args);
    if (body.error) throw new Error(`${toolName} was refused: ${JSON.stringify(body.error).slice(0, 1500)}`);
    if (body.status === 'proposal_captured') throw new Error(`${toolName} became a proposal at scope write`);
    const jobId = typeof body.jobId === 'string' ? body.jobId : '';
    if (!jobId) throw new Error(`${toolName} started no job (status ${String(body.status)})`);
    const job = await waitForJob(rt.engine, pid, jobId, toolName, wait);
    if (job.status !== 'succeeded')
      throw new Error(`${toolName}: job ${jobId} ${job.status} ${JSON.stringify(job.lastError)}`);
    await rt.tree.whenIdle();
    return body;
  };
  /** A page's children in their place's order (listResources answers by id: sorted by `rank`). */
  const kids = async (id: string): Promise<Obj[]> =>
    (
      ((await raw.request('listResources', 'GET', `/resources?parentId=${id}&limit=100`)).data ?? []) as Obj[]
    ).sort((a, b) =>
      String(a.rank ?? '') < String(b.rank ?? '') ? -1 : String(a.rank ?? '') > String(b.rank ?? '') ? 1 : 0,
    );
  const text = (purpose: string) =>
    `## Purpose\n\n${purpose}\n\n## Source Boundaries\n\nThis page only.\n\n## Unresolved Material\n\nNone yet.\n`;
  const page: Record<string, string> = {};

  try {
    const ok0 = await check(
      'B0',
      'a throwaway index and governance page, the pack approved (temporary database), a throwaway continents parent',
      async () => {
        const index = await raw.request('createResource', 'POST', '/resources', {
          name: `[INDEX] lk-bridge f13 check ${stamp}`,
          ...(rootId ? { parentId: rootId } : {}),
        });
        made.index = String(index.id);
        const g = await ensureSandboxGovernance({
          rt,
          raw,
          projectName: name,
          packId: 'arkona',
          parentId: made.index,
          label: `lk-bridge f13 governance ${stamp}`,
          always: true,
        });
        const parent = await raw.request('createResource', 'POST', '/resources', {
          name: '[NAV] Arkona’s Continents',
          parentId: made.index,
          tags: ['Navigation'],
        });
        page.continents = String(parent.id);
        await rt.tree.sweep(pid, 'manual');
        await rt.tree.whenIdle();
        if (!rt.tree.queries.node(pid, page.continents).data)
          throw new Error('the tree’s sweep did not find the throwaway continents parent');
        return `index ${made.index}; ${g.detail}; continents parent ${page.continents}`;
      },
    );
    if (!ok0) return items;

    const ok1 = await check(
      'B1',
      `arkona_create_territory: the continent ${territory}, ONE job`,
      async () => {
        const body = await direct('arkona_create_territory', {
          kind: 'continent',
          name: territory,
          parent: page.continents,
          scope: 'A throwaway continent of the F13 sandbox check',
          temporalScope: 'The check only',
        });
        const t = body.territory as { made: { role: string; name: string; id: string }[] };
        for (const m of t.made) page[m.role] = m.id;
        if (!page.index) throw new Error(`no index made: ${JSON.stringify(t.made)}`);
        return `job ${String(body.jobId)}: ${t.made.length} pages (${t.made.map((m) => m.name).join(', ')})`;
      },
    );
    if (!ok1) return items;

    const ok2 = await check(
      'B2',
      'arkona_create_owner: a compact Polity, then a batch of three owners (homeKey, dependencyKeys), ONE job',
      async () => {
        const institution = (over: Obj) => ({
          type: 'Institution',
          descriptor: 'Institution Reference',
          status: 'authoritative',
          referenceType: 'Institution Reference',
          scope: 'A throwaway institution of the F13 check',
          temporalScope: 'The check only',
          ...over,
        });
        await direct('arkona_create_owner', {
          type: 'Polity',
          name: nation,
          descriptor: 'Polity Reference',
          home: page['category:Polities'],
          status: 'authoritative',
          referenceType: 'Polity Reference',
          scope: 'A throwaway polity of the F13 check',
          temporalScope: 'The check only',
          markdown: text(`The reference for ${nation}.`),
        });
        const body = await direct('arkona_create_owner', {
          owners: [
            institution({
              key: 'court',
              name: `${territory} Court`,
              nation,
              promoteNation: true,
              home: nation,
              markdown: text(`The court of ${nation}, where ${character} once served.`),
            }),
            institution({
              key: 'mint',
              name: `${territory} Mint`,
              homeKey: 'court',
              markdown: text(`The mint of ${nation}, where ${character} kept the ledgers.`),
            }),
            {
              key: 'founding',
              type: 'Event',
              name: `${territory} Founding`,
              descriptor: 'Event Reference',
              home: page['category:Historical Events'],
              status: 'authoritative',
              referenceType: 'Event Reference',
              scope: 'A throwaway event of the F13 check',
              temporalScope: 'The check only',
              dependencyKeys: ['court'],
              markdown: text(`The founding of ${nation}.`),
            },
          ],
        });
        const owners = body.owners as { key: string; home: string; name: string; id: string }[];
        for (const ow of owners) page[`owner:${ow.key}`] = ow.id;
        return owners.map((ow) => `${ow.key}: ${ow.name} in ${ow.home}`).join('; ');
      },
    );
    if (!ok2) return items;

    const ok3 = await check(
      'B3',
      'create_many_resources of two owners: refused (USE_ARKONA_CREATE_OWNER) with ONE suggested batch',
      async () => {
        const policy = rt.packs.get('arkona')!;
        const templateId = rt.packs.attachment(policy.id, pid)?.templates.polity ?? null;
        if (!templateId) throw new Error('the pack has no polity template here');
        const before = (await kids(page['category:Institutions']!)).length;
        const body = await tool('create_many_resources', {
          items: ['Guild', 'Wardens'].map((n) => ({
            key: n.toLowerCase(),
            name: `${territory} ${n} - Institution Reference`,
            template: templateId,
            parent: page['category:Institutions'],
            status: 'authoritative',
            facts: {
              'Reference Type': 'Institution Reference',
              Scope: 'A throwaway',
              'Temporal Scope': 'The check only',
            },
          })),
        });
        if (body.error?.code !== 'USE_ARKONA_CREATE_OWNER')
          throw new Error(`not refused as expected: ${JSON.stringify(body).slice(0, 800)}`);
        const batch = (body.error.suggestion as Obj[]).find((x) => x.tool === 'arkona_create_owner');
        if ((batch?.args?.owners?.length ?? 0) !== 2)
          throw new Error(`the suggestion: ${JSON.stringify(batch)}`);
        const after = (await kids(page['category:Institutions']!)).length;
        if (after !== before) throw new Error(`${after - before} page(s) were written`);
        return `refused; suggestion arkona_create_owner with ${String(batch!.args.owners.length)} entries; nothing written`;
      },
    );
    if (!ok3) return items;

    const ok4 = await check(
      'B4',
      `arkona_rename: ${character} → ${renamed} with exclude on one restatement`,
      async () => {
        const gap = { value: 'Unestablished', reason: 'a sandbox probe, deleted when the check ends' };
        const c = await direct('arkona_create_character', {
          name: character,
          depth: 'compact',
          status: 'working',
          identity: {
            givenName: 'Lkb',
            surname,
            race: gap,
            namingCulture: gap,
            lifeState: gap,
            temporalScope: gap,
          },
          pages: [
            {
              role: 'compact',
              scope: 'A sandbox probe of item selection',
              markdown: `## Purpose\n\nThe compact reference for ${character}, a sandbox probe.\n\n## Source Boundaries\n\nIdentity only.\n\n## Unresolved Material\n\nEverything else.\n`,
            },
          ],
        });
        made.character = (c.pages as { id: string }[]).map((p) => p.id).reverse();
        page.character = made.character.at(-1)!;
        // The full-text index reads the snapshots: the restatements are found once the pages are in one.
        await snapshotPagesOnly(sb, [made.index!, ...made.character, ...Object.values(page)], 'f13-batch');
        const dry = await tool('arkona_rename', {
          subject: page.character,
          newName: renamed,
          family: `${surname}x`,
          dryRun: true,
        });
        if (dry.error) throw new Error(`the dry run was refused: ${JSON.stringify(dry.error).slice(0, 800)}`);
        const sel = dry.selection as {
          planVersion: string;
          items: { id: string; group: string; label: string }[];
        };
        const restatements = sel.items.filter((i) => i.group === 'Textual restatements');
        if (restatements.length < 2)
          throw new Error(
            `${restatements.length} restatement item(s): ${sel.items.map((i) => i.label).join('; ')}`,
          );
        page.excluded = restatements[0]!.label;
        const body = await direct('arkona_rename', {
          subject: page.character,
          newName: renamed,
          family: `${surname}x`,
          exclude: [restatements[0]!.id],
          planVersion: sel.planVersion,
        });
        return `job ${String(body.jobId)}; left out: ${restatements[0]!.label}`;
      },
    );
    if (!ok4) return items;

    await check(
      'B5',
      'read back live: the order, the shared nation index, the rename and the left-out restatement',
      async () => {
        const get = async (id: string) => await raw.request('getResource', 'GET', `/resources/${id}`);
        const inParent = (await kids(page.continents!)).map((x) => String(x.name));
        if (!inParent.includes(`[INDEX] ${territory}`))
          throw new Error(`continents parent holds: ${inParent.join(', ')}`);
        const inside = (await kids(page.index!)).map((x) => String(x.name));
        const navs = inside.filter((n) => n.startsWith('[NAV]'));
        if (navs.join('|') !== [...navs].sort().join('|'))
          throw new Error(`out of order: ${inside.join(', ')}`);
        const events = (await kids(page['category:Historical Events']!)).map((x) => String(x.name));
        if (!events.includes(`[NAV] ${territory} Conflicts`))
          throw new Error(`Historical Events holds: ${events.join(', ')}`);
        const polities = await kids(page['category:Polities']!);
        const nationIndexes = polities.filter((x) => x.name === `[INDEX] ${nation}`);
        if (nationIndexes.length !== 1)
          throw new Error(`${nationIndexes.length} nation index(es) in Polities`);
        const inNation = (await kids(String(nationIndexes[0]!.id))).map((x) => String(x.name));
        for (const n of [`${territory} Court`, `${territory} Mint`])
          if (!inNation.some((x) => x.includes(n)))
            throw new Error(`${n} not in the nation index: ${inNation.join(', ')}`);
        const ch = await get(page.character!);
        if (!String(ch.name).includes(renamed)) throw new Error(`the character is named ${String(ch.name)}`);
        return `LIVE ${territory}: ${inside.length} pages in order; nation index once (${inNation.length} pages); "${String(ch.name)}"; left out: ${page.excluded}`;
      },
    );
  } finally {
    await steps.cleanup();
  }
  return items;
}

/** The report as the real run prints it: every item whole. */
export function formatF13Report(items: readonly F13CheckItem[]): string {
  return [
    '',
    'LK-Bridge sandbox: batches, creation steering, territories and item selection (F13, ADR 0083)',
    ...items.map((i) => `[${i.verdict.toUpperCase()}] (${i.id}) ${i.title}\n        ${i.detail}`),
    '',
  ].join('\n');
}
