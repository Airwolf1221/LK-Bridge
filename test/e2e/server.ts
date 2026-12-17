/**
 * Fixture for the Playwright smoke test (`npm run test:e2e`): the REAL bridge (auth, runtime, admin API, the built
 * dashboard in `ui/dist`) on 127.0.0.1, a mock LegendKeeper behind it whose writes are slowed down so a job can be
 * watched, and a tiny control server (port + 1) the test uses to start work. Throwaway secrets only; nothing real.
 */
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { hashPassword } from '../../src/auth/password.js';
import { loadAuthConfig } from '../../src/config/auth.js';
import { DEFAULT_TOOLS_SETTINGS, defaultAdminSettings, loadConfig } from '../../src/config/index.js';
import { runMigrations } from '../../src/db/migrate.js';
import { openDatabase } from '../../src/db/open.js';
import { systemClock } from '../../src/lk/index.js';
import { createBridge } from '../../src/server.js';
import { WikiService } from '../../src/wiki/service.js';
import {
  addLongDocument,
  addManyDocuments,
  buildReaderWorld,
  type ReaderWorld,
} from '../wiki/reader-world.js';
import { addTimelineWorld, type TimelineWorld } from '../wiki/w5b1-timeline-world.js';
import { makeTimeline } from '../../src/wiki/timelines.js';
import { addE2eMap } from '../wiki/maps/e2e-map.js';
import { randomBytes } from 'node:crypto';
import { MockLk, type MockRequest, type MockResponse } from '../contract/mock-lk.js';
import { SidebarModel } from '../facts/sidebar-model.js';
import { LkModel } from '../jobs/lk-model.js';
import { mintClientId } from '../../src/jobs/index.js';
import { getSection, toMarkdown, type LkBlock } from '../../src/markdown/index.js';
import { coreTextChanges, reword } from '../../src/packs/engine/core.js';
import { textChangeWords } from '../../src/jobs/text-change.js';
import { planPageWrite, sha256 } from '../../src/pages/index.js';
import { observationFromResource } from '../../src/tree/classify.js';
import {
  MANIFEST_FORMAT,
  MANIFEST_VERSION,
  newSnapshotId,
  type Manifest,
} from '../../src/snapshots/index.js';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';

const PORT = Number(process.env.E2E_PORT ?? 8799);
export const OWNER_PASSWORD = 'e2e-password-not-a-secret';
const API_KEY = 'mock-key-not-real';
/** The mock project's LegendKeeper id (served as project "test", the single-project form's default name). */
const PROJECT = 'proj_mock';
const secret = () => randomBytes(48).toString('base64');
const delay = Number(process.env.E2E_WRITE_DELAY_MS ?? 700);

const model = new LkModel(() => systemClock.now());
model.seedResource('res1', {
  name: 'Kingdom',
  blocks: [{ kind: 'paragraph', content: [{ text: 'Hello' }] }],
});
// v2 C1: a page for a write_page proposal (an infobox and an unsupported block: keep regions in the Markdown diff).
model.seedResource('res2', {
  name: 'Asagiri Miyabi',
  blocks: [
    { id: 'mh1', kind: 'heading', level: 2, content: [{ text: 'Biography' }] },
    { id: 'mp1', kind: 'paragraph', content: [{ text: 'Born on Kumikas 1st, 4A 881.' }] },
    { id: 'mib1', kind: 'infobox', layout: 'wrapRight', width: 40, rows: [] },
    { id: 'mh2', kind: 'heading', level: 2, content: [{ text: 'Relations' }] },
    { id: 'mp2', kind: 'paragraph', content: [{ text: 'Sister of Kaede.' }] },
    { id: 'mun1', kind: 'unsupported' },
  ],
});
// Amendment 1 to ADR 0072: a Character Core whose text calls itself compact in one sentence and names another
// character's page in another (the owner's bug of 24 November 2026), for a core_text proposal seen in a browser.
model.seedResource('res4', {
  name: '[BSRC] Shibukawa Akari - Character Core',
  blocks: [
    { id: 'ak1', kind: 'heading', level: 2, content: [{ text: 'Purpose' }] },
    {
      id: 'ak2',
      kind: 'paragraph',
      content: [
        { text: "This compact character reference owns Akari's individual identity, voice and history." },
      ],
    },
    {
      id: 'ak3',
      kind: 'paragraph',
      content: [{ text: 'Her tailor’s identity is owned by the separate compact character reference.' }],
    },
  ],
});
// v2 C2a: a page whose sidebar is modelled (versions, If-Match, rows), for a proposal that touches protected canon.
// v3 F3c (ADR 0051 decision 4): a Working page, made canon the only way the lifecycle guard allows (C2c): promote_page.
// So the fixture has the smallest AI REPOSITORY promote_page needs: its root, the two lifecycle indexes and a
// destination index, with Inae as a [BWRK] page under [INDEX] Working.
const ROOT = 'airoot01';
const INDEXES = { working: 'working1', archived: 'archive1', characters: 'charidx1' } as const;
model.seedResource(ROOT, { name: 'AI REPOSITORY', blocks: [] });
model.seedResource(INDEXES.working, { name: '[INDEX] Working', parentId: ROOT, blocks: [] });
model.seedResource(INDEXES.archived, { name: '[INDEX] Archived', parentId: ROOT, blocks: [] });
model.seedResource(INDEXES.characters, { name: '[INDEX] Characters', parentId: ROOT, blocks: [] });
model.seedResource('res3', { name: '[BWRK] Inae Mikumo', parentId: INDEXES.working, blocks: [] });
model.resources.get('res3')!.tags = ['Working'];
const sidebars = new SidebarModel(() => undefined);
sidebars.page('res3', [
  SidebarModel.kv('kvres301', 'PROPERTIES', [
    ['Reference Type', 'Character Core'],
    ['Status', 'Working'],
    ['Continuity Type', 'CANON'],
  ]),
]);
type Route = (req: MockRequest, parts: string[]) => MockResponse | undefined;
const lkRouter = model as unknown as { route: Route };
const ownRoute: Route = lkRouter.route.bind(model);
/** A resource as the model holds it now (its name, tags and parent change as promote_page writes them). */
const viewOf = (id: string) => {
  const r = model.resources.get(id);
  return r
    ? {
        id,
        name: r.name,
        tags: r.tags,
        ...(r.parentId ? { parentId: r.parentId } : {}),
        documents: r.documents.map((d) => ({ id: d, name: 'Main', type: 'page' })),
      }
    : undefined;
};
lkRouter.route = (req, parts) => sidebars.respond(req, viewOf) ?? ownRoute(req, parts);
const mock = new MockLk({ clock: systemClock, apiKey: API_KEY, respond: model.respond });
const lkUrl = await mock.start();

const dir = mkdtempSync(join(tmpdir(), 'lkb-e2e-'));

// W4a (ADR 0119): a wiki for the reader (the reader world of test/wiki/reader-world.ts), with a real WebP portrait in its
// image store. Written before the bridge starts; nothing here is real. W4f (ADR 0135): one wiki; the trial is gone.
let readerWorld: ReaderWorld | null = null;
let timelineWorld: TimelineWorld | null = null;
let timelineBlock: { document: string; saved: string; slug: string } | null = null;
const wikiPaths = {
  live: join(dir, 'wiki.db'),
  images: join(dir, 'wiki-images'),
};
{
  const sharp = (await import('sharp')).default;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="400"><defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#d9a35c"/><stop offset="1" stop-color="#5c3a2e"/></linearGradient></defs><rect width="320" height="400" fill="url(#g)"/><circle cx="160" cy="150" r="70" fill="#2b1d1a"/><path d="M40 400 C60 260 260 260 280 400 Z" fill="#2b1d1a"/></svg>`;
  const webp = await sharp(Buffer.from(svg)).webp({ quality: 80 }).toBuffer();
  const sha = createHash('sha256').update(webp).digest('hex');
  const at = join(wikiPaths.images, sha.slice(0, 2), sha.slice(2, 4));
  mkdirSync(at, { recursive: true });
  writeFileSync(join(at, `${sha}.webp`), webp);
  for (const [path, slug] of [[wikiPaths.live, 'test']] as const) {
    const w = WikiService.open(path);
    const world = buildReaderWorld(w, slug, { portraitSha: sha });
    readerWorld = world;
    addManyDocuments(w, slug, world);
    // W4c.4: the world's largest document, for the editor's panels deep in a long page.
    addLongDocument(w, slug, world);
    // W5c.1 (ADR 0142): a map of Arka with four political moments, for test/e2e/maps.spec.ts (tiles cut at start).
    await addE2eMap(w, slug, wikiPaths.images);
    w.db
      .prepare('UPDATE image_files SET bytes = ?, width = 320, height = 400 WHERE sha256 = ?')
      .run(webp.length, sha);
    w.close();
  }
}

const db = openDatabase(join(dir, 'bridge.db'));
runMigrations(db);
const publicUrl = `http://127.0.0.1:${PORT}`;
const config = loadConfig({
  BRIDGE_PUBLIC_URL: publicUrl,
  LK_API_KEY: API_KEY,
  LK_PROJECT_ID: 'proj_mock',
  LK_BASE_URL: lkUrl,
  LK_READ_ONLY: 'false',
  WRITE_SPACING_MS: '0',
  WRITE_SPACING_STRETCHED_MS: '0',
  LOG_LEVEL: 'silent',
  SESSION_SECRET: secret(),
  JWT_SIGNING_KEY: secret(),
  // OPS2: the encrypted secret store (a throwaway key made here).
  SECRETS_MASTER_KEY: secret(),
  // W4a (ADR 0119): the wiki the reader reads (above).
  WIKI_ENABLED: 'true',
  WIKI_DB_PATH: wikiPaths.live,
  WIKI_IMAGE_DIR: wikiPaths.images,
});
const authConfig = loadAuthConfig({
  BRIDGE_PUBLIC_URL: publicUrl,
  OWNER_PASSWORD_HASH: await hashPassword(OWNER_PASSWORD, { memoryCost: 1024, timeCost: 1, parallelism: 1 }),
  SESSION_SECRET: secret(),
  JWT_SIGNING_KEY: secret(),
});
const { app, runtime } = await createBridge({
  config,
  authConfig,
  toolsSettings: DEFAULT_TOOLS_SETTINGS,
  db,
  version: 'e2e',
  logLevel: 'silent',
  pruneIntervalMs: 0,
  // v3 F8: the Settings page reads this environment (not the shell's: no INVOCATION_ID, so the restart is disabled).
  settingsEnv: { BRIDGE_PUBLIC_URL: publicUrl, LK_READ_ONLY: 'false', DB_PATH: join(dir, 'bridge.db') },
  exit: () => undefined,
  adminSettings: defaultAdminSettings({ budgetPushMs: 1000 }),
  lkTransport: async (input, init) => {
    if ((init?.method ?? 'GET').toUpperCase() !== 'GET') await new Promise((r) => setTimeout(r, delay));
    return fetch(input, init);
  },
});
// W4f (ADR 0135): the owner's pages write to the wiki only in primary, and the trial they wrote to in shadow is gone. The
// rest of this bridge stays in shadow (its LegendKeeper automation is what the dashboard's tests drive), so only the
// wiki's runtime is told it is primary.
(runtime.wiki as { mode: string }).mode = 'primary';
// W4a: the bridge's main() opens the wiki at start; createBridge leaves it to the caller, as here.
runtime.wiki.attach(WikiService.open(wikiPaths.live, { bridgeDbPath: join(dir, 'bridge.db') }));
await app.listen({ host: '127.0.0.1', port: PORT });

const engine = runtime.engine;
const origin = { kind: 'ui', tool: 'e2e' } as const;
const profile =
  runtime.policy.store.getProfileByLabel('Scribe') ??
  runtime.policy.commands.createProfile('owner', { label: 'Scribe', kind: 'claude', scope: 'propose' });

// The proposer is a real personal access token on the "Scribe" profile: the policy gate only knows real principals.
const proposerPat = runtime.policy.store.getProfileByLabel('Scribe')
  ? new (await import('../../src/auth/pats.js')).PatService({
      store: new (await import('../../src/auth/store.js')).AuthStore(db),
      event: () => undefined,
      now: () => Math.floor(Date.now() / 1000),
    }).create({ name: 'e2e proposer', profileId: profile.id })
  : undefined;
const proposer = proposerPat?.pat;

// v3 F3c (ADR 0051 decision 4): the repository tree of the small AI REPOSITORY above, built as the tests' worlds build
// it (one observation per page), and the two lifecycle indexes confirmed as the owner does on the dashboard.
runtime.projects.setSetting(PROJECT, 'aiRepositoryRootId', ROOT);
let observedAt = Date.now() * 1000;
/** The tree observes these pages as the model holds them now. */
const observe = (ids: readonly string[]) => {
  const tree = runtime.tree;
  const ctx = { projectId: PROJECT, rootId: ROOT, settings: tree.settings(PROJECT), by: 'build' as const };
  observedAt = Math.max(observedAt, Date.now() * 1000);
  for (const id of ids) {
    const obs = observationFromResource(id === 'res3' ? { ...viewOf(id), properties: [] } : viewOf(id));
    if (obs) tree.store.applyObservation(ctx, obs, ++observedAt);
  }
  tree.store.recomputePaths(PROJECT, ROOT);
};
/** Inae back to Working ([BWRK] under [INDEX] Working, Status Working), so each run of the test promotes her afresh. */
const resetInae = () => {
  const r = model.resources.get('res3')!;
  r.name = '[BWRK] Inae Mikumo';
  r.parentId = INDEXES.working;
  r.tags = ['Working'];
  const status = sidebars.pages.get('res3')!.props[0]!.rows!.find((x) => x.key === 'Status')!;
  status.content = [{ text: 'Working' }];
  observe(['res3']);
};
{
  runtime.tree.store.ensureRoot(PROJECT, ROOT);
  observe([ROOT, INDEXES.working, INDEXES.archived, INDEXES.characters, 'res3']);
  runtime.tree.store.setConfirmed(PROJECT, Date.now(), 'build');
  const found = runtime.lifecycle.find(PROJECT);
  if (found.working.status !== 'found' || found.archived.status !== 'found')
    throw new Error(`e2e: lifecycle indexes not found: ${JSON.stringify(found)}`);
  runtime.lifecycle.update('owner', PROJECT, {
    workingIndexId: found.working.node!.id,
    archiveIndexId: found.archived.node!.id,
  });
}

async function propose(text: string): Promise<string> {
  const r = await engine.run(
    'replaceDocumentBlocks',
    {
      path: { resourceId: 'res1', documentId: 'd_res1' },
      body: {
        blocks: [
          { kind: 'paragraph', content: [{ text }] },
          { kind: 'paragraph', content: [{ text: 'A second paragraph' }] },
        ],
      },
    },
    {
      project: PROJECT,
      origin: {
        kind: 'mcp',
        tool: 'lk_api_write',
        principal: { principalId: proposer?.id ?? 'unknown', profile: profile.label, label: 'e2e proposer' },
      },
    },
  );
  return r.status === 'proposal_captured' ? r.proposalId : 'none';
}

/**
 * v2 C1: a write_page proposal, planned as the tool plans one (B1's converter, the high-level operation with the page's
 * Markdown before and after), so the dashboard's Markdown diff can be seen in a real browser. The tool itself needs the
 * repository tree, which this harness does not build; test/pages covers the tool end to end.
 */
async function proposePageWrite(): Promise<string> {
  const path = { resourceId: 'res2', documentId: 'd_res2' };
  const who = {
    kind: 'mcp' as const,
    tool: 'write_page',
    principal: { principalId: proposer?.id ?? 'unknown', profile: profile.label, label: 'e2e proposer' },
  };
  const read = await engine.run('getDocumentBlocks', { path }, { project: PROJECT, origin: who });
  if (read.status !== 'succeeded') return 'none';
  const current = read.result as { version: string; blocks: never[] };
  const section = getSection(toMarkdown({ blocks: current.blocks }).markdown, 'Biography').markdown;
  const markdown = section.replace('Born on Kumikas 1st', 'Born at dawn on Kumikas 1st');
  const plan = planPageWrite(
    current,
    { mode: 'replace_section', section: 'Biography', markdown },
    { mintBlockId: mintClientId },
  );
  const r = await engine.run(
    'replaceDocumentBlocks',
    { path, ifMatch: plan.version, body: { blocks: plan.blocks } },
    {
      project: PROJECT,
      origin: who,
      verifyAfterWrite: true,
      journalOperation: {
        tool: 'write_page',
        mode: 'replace_section',
        section: 'Biography',
        markdownSha256: sha256(markdown),
      },
      proposal: {
        operation: {
          tool: 'write_page',
          page: { id: 'res2', name: 'Asagiri Miyabi' },
          document: { id: 'd_res2', name: 'Main' },
          mode: 'replace_section',
          section: 'Biography',
          markdown,
          plannedOn: plan.version,
          counts: plan.counts,
          before: plan.before,
          after: plan.after,
        },
        summary: 'write_page replace_section “Biography” on “Asagiri Miyabi” (Main)',
        prefetched: [{ op: 'getDocumentBlocks', path, body: read.result }],
      },
    },
  );
  return r.status === 'proposal_captured' ? r.proposalId : 'none';
}

/**
 * Amendment 1 to ADR 0072: a Core's compact wording replaced, planned as `core_compact_wording`'s fix plans it (the
 * shared helper's self-reference rule, the proposal's text changes), so the highlighted change can be seen in a
 * browser. The audit itself needs snapshots this harness does not take; test/f7_1 covers the fix end to end.
 */
async function proposeWording(): Promise<string> {
  const path = { resourceId: 'res4', documentId: 'd_res4' };
  const who = {
    kind: 'mcp' as const,
    tool: 'audits.core_wording',
    principal: { principalId: proposer?.id ?? 'unknown', profile: profile.label, label: 'e2e proposer' },
  };
  const read = await engine.run('getDocumentBlocks', { path }, { project: PROJECT, origin: who });
  if (read.status !== 'succeeded') return 'none';
  const current = read.result as { version: string; blocks: LkBlock[] };
  const planned = reword(current.blocks, 'core', 'Shibukawa Akari');
  const page = { id: 'res4', name: '[BSRC] Shibukawa Akari - Character Core' };
  const textChanges = coreTextChanges({ page, replacements: planned.replacements });
  const r = await engine.run(
    'replaceDocumentBlocks',
    { path, ifMatch: current.version, body: { blocks: planned.blocks } },
    {
      project: PROJECT,
      origin: who,
      verifyAfterWrite: true,
      proposal: {
        operations: [
          {
            tool: 'audits.core_wording',
            page,
            pageParts: textChanges.map((c) => `wording: ${textChangeWords({ ...c, page: '' })}`),
            textChanges,
          },
        ],
        summary: `Replace ${planned.replacements.length} phrase(s) where Shibukawa Akari's Character Core calls itself compact`,
        prefetched: [{ op: 'getDocumentBlocks', path, body: read.result }],
      },
    },
  );
  return r.status === 'proposal_captured' ? r.proposalId : 'none';
}

/**
 * v2 C2a: an agent at scope propose makes Inae canon (Status Working → Authoritative): a proposal only "accept as canon"
 * can run. v3 F3c (ADR 0051 decision 4): through promote_page, over MCP with the proposer's token, as an agent does.
 * Writing the Status row directly is refused by the C2c lifecycle guard (a lifecycle change goes through its tools).
 */
async function proposeCanon(): Promise<string> {
  if (!proposerPat) return 'none';
  resetInae();
  const client = new Client({ name: 'lk-bridge-e2e', version: '1.0.0' });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${publicUrl}/mcp`), {
      requestInit: { headers: { authorization: `Bearer ${proposerPat.token}` } },
    }),
  );
  try {
    const res = await client.callTool({
      name: 'promote_page',
      arguments: { page: 'res3', destination: INDEXES.characters, project: 'test' },
    });
    const text = (res.content as { type: string; text?: string }[])[0]?.text ?? '';
    const body = JSON.parse(text.split('\n').slice(0, -1).join('\n')) as {
      status?: string;
      proposalId?: string;
      requiresCanonicalApproval?: boolean;
    };
    return body.status === 'proposal_captured' && typeof body.proposalId === 'string'
      ? body.proposalId
      : `none: ${text.slice(0, 500)}`;
  } finally {
    await client.close();
  }
}

/**
 * v3 F5b (ADR 0068): the Arkona pack's governance for the Automation page's tests, on first use: one governance page
 * holding every pinned section (as the sandbox checks do), "Approved Narrow Automations" LAST with the block-id sweep's
 * paragraph at its end (the model appends inserted blocks), every source pointed at it, and the pack approved.
 */
let automationReady: Promise<void> | null = null;
function setUpAutomation(): Promise<void> {
  automationReady ??= (async () => {
    const packs = runtime.packs;
    packs.ensureSeeded();
    const pack = packs.get('arkona')!;
    const sweep =
      'Assign Block IDs Sweep (owner approval, 17 November 2026): enabling it is the activation, and this approval establishes no wider repair whitelist.';
    const supplementary =
      'Under the Exact Tag Grammar’s provision for a deliberately approved exception, the author has approved these existing tags as permitted supplementary tags on any eligible owner (author ruling, 23 November 2026): Cosmology, Chronology and Setting Framework.';
    // R4 B19: a section the bridge parses is left out while its rule is a draft, as the sandbox's page does
    // (test/sandbox/governance-blocks.ts): the Reference Type Vocabulary and the index tag rule are "unpublished" then,
    // never refusing the approval, where a placeholder paragraph under their headings could not be read and the pack's
    // approval failed (the F5b browser test's setup since F6a). The section the vocabulary is published under stays.
    const parsed = new Set(
      [pack.rules.referenceTypes?.section, pack.rules.indexTaxonomy?.section].filter(
        (h): h is string => typeof h === 'string',
      ),
    );
    const headings = [...new Set(pack.governance.flatMap((g) => g.sections ?? []))].filter(
      (h) => h !== 'Approved Narrow Automations' && !parsed.has(h),
    );
    const under = pack.rules.referenceTypes?.under;
    if (under && !headings.includes(under)) headings.push(under);
    let n = 0;
    const blocks: { id: string; kind: string; level?: number; content: { text: string }[] }[] = [
      { id: `gv${n++}`, kind: 'heading', level: 1, content: [{ text: 'e2e governance' }] },
    ];
    for (const h of headings)
      blocks.push(
        { id: `gv${n++}`, kind: 'heading', level: 2, content: [{ text: h }] },
        {
          id: `gv${n++}`,
          kind: 'paragraph',
          content: [{ text: h === 'Approved Supplementary Tags' ? supplementary : `The rules of ${h}.` }],
        },
      );
    blocks.push(
      { id: `gv${n++}`, kind: 'heading', level: 2, content: [{ text: 'Approved Narrow Automations' }] },
      { id: `gv${n}`, kind: 'paragraph', content: [{ text: sweep }] },
    );
    const gov = model.seedResource('gov00001', { name: 'Repository Automation', parentId: ROOT, blocks });
    packs.store.setGovernance(
      'arkona',
      pack.governance.map((g) => ({
        ...g,
        project: 'test',
        resourceId: gov.resourceId,
        documentId: gov.documentId,
      })),
    );
    await packs.commands.approve('owner', 'arkona');
  })();
  return automationReady;
}

/** The snapshot fixture (see `/snapshot-fixture`): ids of the snapshots written. */
async function seedSnapshots(): Promise<string[]> {
  const svc = runtime.snapshots;
  const hash = (s: string) => sha256(s);
  const page = (i: number, edit: number) => {
    const id = `e2epg${String(i).padStart(3, '0')}`;
    const name = `E2E Page ${String(i).padStart(3, '0')}`;
    return {
      id,
      parentId: 'root0001',
      rank: null,
      name,
      kind: 'bsrc',
      resource: { sha256: hash(`${id}:resource`), size: 400 },
      sidebar: { sha256: hash(`${id}:sidebar`), size: 900 },
      documents: [
        { id: `${id}d`, type: 'page', name: 'Main', sha256: hash(`${id}:main:${edit}`), size: 12_000 },
      ],
    };
  };
  const manifest = (kind: 'full' | 'change', at: number, pages: Manifest['pages']): Manifest => ({
    format: MANIFEST_FORMAT,
    version: MANIFEST_VERSION,
    id: newSnapshotId(kind, at, randomBytes(3).toString('hex')),
    project: { id: PROJECT, name: 'test' },
    kind,
    takenAt: new Date(at).toISOString(),
    startedAt: new Date(at - 1000).toISOString(),
    rootId: 'root0001',
    complete: true,
    trigger: kind === 'full' ? { trigger: 'schedule' } : { tool: 'write_page' },
    pages,
    library: null,
    counts: {
      pages: pages.length,
      pieces: pages.length * 3,
      logicalBytes: pages.length * 13_300,
      reads: 0,
      downloads: 0,
      newObjects: 0,
      newBytes: 0,
      missing: 0,
    },
  });
  const now = Date.now();
  const ids: string[] = [];
  const full = manifest(
    'full',
    now - 3_600_000,
    Array.from({ length: 120 }, (_, i) => page(i, 0)),
  );
  ids.push((await svc.writeSnapshot(full)).id);
  for (let k = 1; k <= 3; k++)
    ids.push((await svc.writeSnapshot(manifest('change', now - 3_600_000 + k * 60_000, [page(7, k)]))).id);
  return ids;
}

// Control server: the test starts work here. Loopback only.
createServer((req, res) => {
  void (async () => {
    const url = new URL(req.url ?? '/', 'http://x');
    res.setHeader('content-type', 'application/json');
    if (url.pathname === '/job') {
      const steps = Number(url.searchParams.get('steps') ?? 5);
      const r = await engine.submit({
        project: PROJECT,
        kind: 'batch_ops',
        title: url.searchParams.get('title') ?? 'E2E batch',
        origin,
        steps: Array.from({ length: steps }, (_, i) => ({
          op: 'replaceDocumentBlocks',
          params: {
            path: { resourceId: 'res1', documentId: 'd_res1' },
            body: { blocks: [{ kind: 'paragraph', content: [{ text: `Step ${i}` }] }] },
          },
        })),
      });
      res.end(JSON.stringify(r));
    } else if (url.pathname === '/proposal') {
      res.end(JSON.stringify({ proposalId: await propose(url.searchParams.get('text') ?? 'Proposed text') }));
    } else if (url.pathname === '/canon-proposal') {
      res.end(JSON.stringify({ proposalId: await proposeCanon() }));
    } else if (url.pathname === '/canon-status') {
      res.end(
        JSON.stringify({ status: sidebars.rows('res3').find((r) => r.key === 'Status')?.text ?? null }),
      );
    } else if (url.pathname === '/wording-proposal') {
      res.end(JSON.stringify({ proposalId: await proposeWording() }));
    } else if (url.pathname === '/page-proposal') {
      res.end(JSON.stringify({ proposalId: await proposePageWrite() }));
    } else if (url.pathname === '/automation-setup') {
      await setUpAutomation();
      res.end(JSON.stringify({ ok: (await runtime.automation.governanceState(PROJECT)).ok }));
    } else if (url.pathname === '/automation-fixture') {
      // v3 F5b: a night's run as the Overview's tile shows it (one page applied, two proposed).
      const a = runtime.automation;
      const runId = `aut_${randomBytes(8).toString('hex')}`;
      a.store.startRun(runId, PROJECT, 'nightly');
      a.store.addItem({
        runId,
        projectId: PROJECT,
        code: 'blank_paragraphs',
        pageId: 'res1',
        pageName: 'Kingdom',
        outcome: 'applied',
        reasonCode: null,
        reason: 'written, read back and verified',
        jobId: 'jfixture00000001',
        proposalId: null,
      });
      for (const page of ['res2', 'res3'])
        a.store.addItem({
          runId,
          projectId: PROJECT,
          code: 'out_of_order',
          pageId: page,
          pageName: page,
          outcome: 'proposed',
          reasonCode: null,
          reason: null,
          jobId: null,
          proposalId: 'pfixture00000001',
        });
      a.store.finishRun(runId, 'succeeded', 'blank_paragraphs: 1 page; out_of_order: 2 pages', null);
      res.end(JSON.stringify({ runId }));
    } else if (url.pathname === '/wiki-agent-edit') {
      // W4c.5 (ADR 0126): an agent's revision in the wiki, as wiki_create makes it, for Review to show live.
      const w = runtime.wiki?.wiki();
      if (!w) throw new Error('no wiki');
      const r = w.edit(
        'test',
        { author: 'mcp:Claude desktop/writer', tool: 'wiki_create', summary: 'Make the E2E Harbour' },
        [{ op: 'create_entity', type: 'place', name: 'E2E Harbour', distinct: true }],
      );
      res.end(JSON.stringify({ revision: r.revision }));
    } else if (url.pathname === '/wiki-timeline-world') {
      // W5b.1 (ADR 0140): the timeline world's people, places and events (test/wiki/w5b1-timeline-world.ts), added once
      // to the reader's world for the timeline's browser test.
      const w = runtime.wiki?.wiki();
      if (!w) throw new Error('no wiki');
      if (!timelineWorld) timelineWorld = addTimelineWorld(w, 'test', readerWorld!);
      res.end(JSON.stringify(timelineWorld));
    } else if (url.pathname === '/wiki-timeline-block') {
      // W5b.2 (ADR 0141): a saved timeline and a document on Kael with two timeline blocks (the saved one, and Kael's own
      // lane over a range written in words), added once.
      const w = runtime.wiki?.wiki();
      if (!w) throw new Error('no wiki');
      if (!timelineWorld) timelineWorld = addTimelineWorld(w, 'test', readerWorld!);
      if (!timelineBlock) {
        const saved = makeTimeline(w, 'test', {
          title: 'The Ford in its years',
          lanes: [{ kind: 'entity', entity: timelineWorld.kael }],
          from: '5A 800',
          to: '5A 880',
        }).timeline!;
        const r = w.edit('test', { author: 'owner', summary: 'A chronicle with timelines' }, [
          { op: 'create_document', entity: timelineWorld.kael, name: 'Chronicle', ref: '$d' },
          {
            op: 'insert_block',
            document: '$d',
            content: { type: 'paragraph', content: [{ type: 'text', text: 'Kael’s years at the Ford.' }] },
          },
          {
            op: 'insert_block',
            document: '$d',
            content: { type: 'timeline', timeline: saved.uid, caption: 'The saved timeline' },
          },
          {
            op: 'insert_block',
            document: '$d',
            content: {
              type: 'timeline',
              lanes: [{ kind: 'entity', entity: timelineWorld.kael }],
              from: '5A 840',
              to: '5A 850',
              caption: 'The siege years',
            },
          },
        ]);
        timelineBlock = { document: r.refs.$d!, saved: saved.uid, slug: saved.slug };
      }
      res.end(JSON.stringify(timelineBlock));
    } else if (url.pathname === '/workstream-fixture') {
      // v3 F5c (ADR 0069, H8): a write recorded under a workstream label, as an agent's would be.
      const r = await engine.submit({
        project: PROJECT,
        kind: 'batch_ops',
        title: 'E2E workstream write',
        origin: { ...origin, workstream: 'E2E stream' },
        steps: [
          {
            op: 'replaceDocumentBlocks',
            params: {
              path: { resourceId: 'res1', documentId: 'd_res1' },
              body: { blocks: [{ kind: 'paragraph', content: [{ text: 'Workstream text' }] }] },
            },
          },
        ],
      });
      if ('jobId' in r) await engine.wait(PROJECT, r.jobId, 10_000);
      res.end(JSON.stringify(r));
    } else if (url.pathname === '/snapshot-fixture') {
      // The 25 November 2026 freeze (ADR 0042 amendment 2): snapshots to browse, written through the real service
      // (manifests and index; the pieces are hashes only: browsing reads no object). 120 pages in a full snapshot an
      // hour ago, then three change snapshots of "E2E Page 007".
      res.end(JSON.stringify({ snapshots: await seedSnapshots() }));
    } else if (url.pathname === '/inconsistency-fixture') {
      // I1 (ADR 0094): an agent's report, recorded through the real store as inconsistency_report records one (the tool
      // itself, its checks and the Fix are tested on the real stack: test/inconsistencies/mehrana.test.ts).
      const passage = (role: 'authority' | 'stale', blockId: string, text: string, correction?: string) => ({
        passageId: `ps_e2e_${blockId}`,
        role,
        pageId: role === 'authority' ? 'res1' : 'res2',
        pageName: role === 'authority' ? 'Kingdom' : 'Asagiri Miyabi',
        lifecycle: 'Authoritative',
        documentId: role === 'authority' ? 'd_res1' : 'd_res2',
        blockId,
        field: null,
        section: role === 'authority' ? null : 'Relations',
        text,
        ...(correction ? { correction } : {}),
      });
      const made = runtime.inconsistencies.store.addReport(PROJECT, {
        subject: 'Asagiri Miyabi',
        subjectKey: 'page:res2',
        aspect: 'sibling',
        conflict: 'Kingdom names her brother Ren; her page says she is Kaede’s sister.',
        reasoning: 'Kingdom is Authoritative and names Ren.',
        authorityPageId: 'res1',
        passages: [
          passage('authority', 'kp1', 'Miyabi is the sister of Ren.'),
          passage('stale', 'mp2', 'Sister of Kaede.', 'Sister of Ren.'),
        ],
        dedupeKey: `e2e-${Date.now()}`,
        principalId: 'pr_e2e_agent',
        principalLabel: 'E2E sweeper',
        run: 'e2e-run',
      });
      res.end(JSON.stringify({ id: made.id }));
    } else if (url.pathname === '/ready') {
      res.end('{"ready":true}');
    } else {
      res.statusCode = 404;
      res.end('{}');
    }
  })().catch((e: unknown) => {
    res.statusCode = 500;
    res.end(JSON.stringify({ error: String(e) }));
  });
}).listen(PORT + 1, '127.0.0.1');

process.stdout.write(`e2e bridge ready at ${publicUrl}\n`);
for (const sig of ['SIGTERM', 'SIGINT'] as const) {
  process.once(sig, () => {
    void runtime
      .shutdown(500)
      .then(() => app.close())
      .then(() => process.exit(0));
  });
}
