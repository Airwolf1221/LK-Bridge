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
  addLargeDocument,
  addLongDocument,
  addManyDocuments,
  buildReaderWorld,
  type ReaderWorld,
} from '../wiki/reader-world.js';
import { addTimelineWorld, type TimelineWorld } from '../wiki/w5b1-timeline-world.js';
import { makeTimeline } from '../../src/wiki/timelines.js';
import { EVENT_CATEGORIES, runUpgrades } from '../../src/wiki/upgrades.js';
import { addE2eMap } from '../wiki/maps/e2e-map.js';
import { randomBytes } from 'node:crypto';
import { MockLk, type MockRequest, type MockResponse } from '../contract/mock-lk.js';
import { SidebarModel } from '../facts/sidebar-model.js';
import { LkModel } from '../jobs/lk-model.js';
import { observationFromResource } from '../../src/tree/classify.js';

const PORT = Number(process.env.E2E_PORT ?? 8799);
export const OWNER_PASSWORD = 'e2e-password-not-a-secret';
const API_KEY = 'mock-key-not-real';
/** The mock project's LegendKeeper id (served as project "test", the single-project form's default name). */
const PROJECT = 'proj_mock';
const secret = () => randomBytes(48).toString('base64');

/**
 * R1.2 (ADR 0151): the event categories seeded, as the start-up pass seeds them, and some of the timeline world's events
 * given one (the rest stay uncategorised), so the vertical timeline's tracks and colours are seen.
 */
function withCategories(w: WikiService, t: TimelineWorld): TimelineWorld {
  runUpgrades(w, [EVENT_CATEGORIES]);
  const set = (event: string, category: string) => ({
    op: 'set_fact' as const,
    subject: event,
    property: 'category',
    value: { enum: category },
  });
  w.edit('test', { author: 'owner', summary: 'Categories for the timeline world’s events' }, [
    set(t.founding, 'Political'),
    set(t.siege, 'Military'),
    set(t.contested, 'Military'),
    set(t.approx, 'Personal'),
    set(t.yearEvent, 'Religious & Divine'),
    set(t.monthEvent, 'Military'),
  ]);
  return t;
}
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
    // R1.1 (ADR 0151): a document the size of Arkona's largest, for the cached switch's budget and the contents.
    addLargeDocument(w, slug, world);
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
      if (!timelineWorld) timelineWorld = withCategories(w, addTimelineWorld(w, 'test', readerWorld!));
      res.end(JSON.stringify(timelineWorld));
    } else if (url.pathname === '/wiki-timeline-block') {
      // W5b.2 (ADR 0141): a saved timeline and a document on Kael with two timeline blocks (the saved one, and Kael's own
      // lane over a range written in words), added once.
      const w = runtime.wiki?.wiki();
      if (!w) throw new Error('no wiki');
      if (!timelineWorld) timelineWorld = withCategories(w, addTimelineWorld(w, 'test', readerWorld!));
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
