/**
 * Fixture for the Playwright smoke test (`npm run test:e2e`): the REAL bridge (auth, runtime, admin API, the built
 * dashboard in `ui/dist`) on 127.0.0.1, a mock LegendKeeper behind it, and a tiny control server (port + 1) the test
 * uses to add wiki fixtures. Throwaway secrets only; nothing real. (W7a.5, ADR 0145: the job engine and proposals went,
 * and with them the slowed writes, the jobs and the proposals this started.)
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
import { Enrichment } from '../../src/wiki/enrichment.js';
import { ENRICHMENT_INFERRED } from '../../src/wiki/enrichment-inference.js';
import { addLifeWorld } from '../wiki/life-world.js';
import { addLifeTabWorld } from '../wiki/life-tab-world.js';
import { world as fb146World } from '../wiki/fb146-world.js';
import { WikiService } from '../../src/wiki/service.js';
import {
  addLargeDocument,
  addLongDocument,
  addAhdAlShuala,
  addManyDocuments,
  buildReaderWorld,
  type ReaderWorld,
} from '../wiki/reader-world.js';
import { addTimelineWorld, type TimelineWorld } from '../wiki/w5b1-timeline-world.js';
import { Feedback } from '../../src/wiki/feedback.js';
import { textDate } from '../../src/wiki/written-dates.js';
import { makeTimeline } from '../../src/wiki/timelines.js';
import { seedReviewed, withCategories } from '../wiki/r1-timeline-world.js';
import { EVENT_CATEGORIES, runUpgrades } from '../../src/wiki/upgrades.js';
import { addE2eMap } from '../wiki/maps/e2e-map.js';
import {
  keepCalendar,
  reviewImageCredits,
  reviewInverseLabels,
  reviewNamingCulture,
  reviewSeededChecklists,
} from '../wiki/helpers.js';
import { randomBytes } from 'node:crypto';
import { dressWorld } from '../wiki/dress-world.js';
import { MockLk } from '../contract/mock-lk.js';
import { LkModel } from '../jobs/lk-model.js';

const PORT = Number(process.env.E2E_PORT ?? 8799);
export const OWNER_PASSWORD = 'e2e-password-not-a-secret';
const API_KEY = 'mock-key-not-real';
const secret = () => randomBytes(48).toString('base64');

const model = new LkModel(() => systemClock.now());
model.seedResource('res1', {
  name: 'Kingdom',
  blocks: [{ kind: 'paragraph', content: [{ text: 'Hello' }] }],
});
const mock = new MockLk({ clock: systemClock, apiKey: API_KEY, respond: model.respond });
const lkUrl = await mock.start();

const dir = mkdtempSync(join(tmpdir(), 'lkb-e2e-'));

// W4a (ADR 0119): a wiki for the reader (the reader world of test/wiki/reader-world.ts), with a real WebP portrait in its
// image store. Written before the bridge starts; nothing here is real. W4f (ADR 0135): one wiki; the trial is gone.
let readerWorld: ReaderWorld | null = null;
let shaForReader: string;
let lifeWorld: ReturnType<typeof addLifeWorld> | undefined;
let lifeTabWorld: ReturnType<typeof addLifeTabWorld> | undefined;
let looseEndsWorld: { revision: string } | undefined;
let lifeArt: { sha: string; bytes: number };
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
  const portrait = await sharp(Buffer.from(svg.replace('#d9a35c', '#8bb6ab').replace('#5c3a2e', '#263d46')))
    .webp()
    .toBuffer();
  lifeArt = { sha: createHash('sha256').update(portrait).digest('hex'), bytes: portrait.length };
  const folder = join(wikiPaths.images, lifeArt.sha.slice(0, 2), lifeArt.sha.slice(2, 4));
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, lifeArt.sha + '.webp'), portrait);
  for (const [path, slug] of [[wikiPaths.live, 'test']] as const) {
    const w = WikiService.open(path);
    const world = buildReaderWorld(w, slug, { portraitSha: sha });
    readerWorld = world;
    shaForReader = sha;
    addManyDocuments(w, slug, world);
    // R2.2 (ADR 0152): a ceremony that is a stub with nothing, for test/e2e/wiki-small-pages.spec.ts.
    addAhdAlShuala(w, slug);
    // W4c.4: the world's largest document, for the editor's panels deep in a long page.
    addLongDocument(w, slug, world);
    // R1.1 (ADR 0151): a document the size of Arkona's largest, for the cached switch's budget and the contents.
    addLargeDocument(w, slug, world);
    // W5c.1 (ADR 0142): a map of Arka with four political moments, for test/e2e/maps.spec.ts (tiles cut at start).
    await addE2eMap(w, slug, wikiPaths.images);
    // R1.2 (ADR 0151): the event categories seeded before the start (the start-up pass then has nothing to do), and its
    // revision reviewed, so Review starts empty as its browser test expects.
    runUpgrades(w, [EVENT_CATEGORIES]);
    seedReviewed(w, slug);
    // CAL-1 (ADR 0163): the browser tests are about other things; the world keeps the calendar they were written for.
    keepCalendar(w);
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
  settingsEnv: { BRIDGE_PUBLIC_URL: publicUrl, DB_PATH: join(dir, 'bridge.db') },
  exit: () => undefined,
  adminSettings: defaultAdminSettings({ budgetPushMs: 1000 }),
});
// W4f (ADR 0135): the owner's pages write to the wiki only in primary, and the trial they wrote to in shadow is gone. Only
// the wiki's runtime is told it is primary (the rest of this bridge's history pages are tested in shadow).
(runtime.wiki as { mode: string }).mode = 'primary';
// W4a: the bridge's main() opens the wiki at start; createBridge leaves it to the caller, as here.
const live = WikiService.open(wikiPaths.live, { bridgeDbPath: join(dir, 'bridge.db') });
runtime.wiki.attach(live);
// E1 (ADR 0146): the first start's seeded checklists wait on Review for the owner; these tests begin with nothing there.
reviewSeededChecklists(live);
reviewNamingCulture(live);
// FB-135: the reverse labels' start-up pass is the bridge's, on Review likewise.
reviewInverseLabels(live);
// FB-148: the image credits' start-up pass is the bridge's, on Review likewise.
reviewImageCredits(live);
// A profile for the token the dashboard test makes (W7a.5: the proposer that once made it went with the job engine).
if (!runtime.policy.store.getProfileByLabel('Scribe'))
  runtime.policy.commands.createProfile('owner', { label: 'Scribe', kind: 'claude', scope: 'propose' });
await app.listen({ host: '127.0.0.1', port: PORT });

let wardrobe: ReturnType<typeof dressWorld> | undefined;
// Control server: the test adds wiki fixtures here. Loopback only.
createServer((req, res) => {
  try {
    const url = new URL(req.url ?? '/', 'http://x');
    res.setHeader('content-type', 'application/json');
    if (url.pathname === '/reserve-programme') {
      const queue = new Enrichment(live, 'test', 'Coast writer', 'fixture-grant');
      const batch = queue.next({ type: 'programme', limit: 1 });
      live.db
        .prepare(
          `INSERT INTO enrichment_check_holds(token,entity_id,neighbour,author,principal_id,expires,application_seq)
        SELECT ?,e.id,n.id,'Harbour writer','fixture-check',?,0 FROM entities e JOIN entities n ON n.wiki_id=e.wiki_id
        WHERE e.uid=? AND n.display_name='Beacon Restoration' LIMIT 1`,
        )
        .run(live.store.uid('en'), batch.expires, batch.entities[0]!.entity);
      res.end(JSON.stringify({ count: batch.entities.length }));
    } else if (url.pathname === '/enrichment-fixture') {
      const author = 'mcp:Claude desktop/writer';
      const type = 'programme';
      const { refs } = live.edit('test', { author: 'owner' }, [
        { op: 'create_entity', type, name: 'Beacon Restoration', ref: '$beacon' },
        { op: 'create_entity', type, name: 'Harbour Survey', ref: '$survey' },
        { op: 'create_entity', type, name: 'Coastal Patrol', ref: '$patrol' },
      ]);
      const workstream = live.workstream('test', 'Enrichment: Programmes', author);
      live.edit('test', { author, workstream, summary: 'Check the restoration and the survey' }, [
        { op: 'create_document', entity: refs.$beacon, name: 'Works', ref: '$d' },
        {
          op: 'insert_block',
          document: '$d',
          content: {
            type: 'paragraph',
            content: [{ type: 'text', text: 'The keepers restore one beacon each spring.' }],
          },
        },
        { op: 'create_document', entity: refs.$survey, name: 'Charts' },
      ]);
      live.changeWorkstream(
        'test',
        workstream,
        { action: 'close', summary: 'All programmes checked.' },
        author,
      );
      live.edit('test', { author: 'owner', summary: 'Add a new chart' }, [
        { op: 'create_document', entity: refs.$survey, name: 'Soundings' },
        { op: 'create_entity', type, name: 'River Watch' },
      ]);
      res.end(JSON.stringify(ENRICHMENT_INFERRED.run(live, {})));
    } else if (url.pathname === '/wiki-life-world') {
      const w = runtime.wiki?.wiki();
      if (!w) throw new Error('no wiki');
      lifeWorld ??= addLifeWorld(w, 'test', lifeArt.sha, lifeArt.bytes);
      res.end(JSON.stringify(lifeWorld));
    } else if (url.pathname === '/wiki-life-tab-world') {
      // FB-147: a person whose life is told in chapters (test/e2e/zzz-life-tab.spec.ts).
      const w = runtime.wiki?.wiki();
      if (!w) throw new Error('no wiki');
      lifeTabWorld ??= addLifeTabWorld(w, 'test');
      res.end(JSON.stringify({ ...lifeTabWorld, address: w.store.entity(lifeTabWorld.aria).slug }));
    } else if (url.pathname === '/wiki-loose-ends') {
      // FB-146 (#272): a coronation moved by an agent, leaving two passages with the old date
      // (test/e2e/zzzzzzz-loose-ends.spec.ts).
      const w = runtime.wiki?.wiki();
      if (!w) throw new Error('no wiki');
      if (!looseEndsWorld) {
        const x = fb146World(w, 'test');
        const r = w.edit('test', { author: 'mcp:e2e/agent' }, [
          { op: 'set_fact', fact: x.refs.$date!, value: { date: x.NEW } },
        ]);
        looseEndsWorld = { revision: r.revision };
      }
      res.end(JSON.stringify(looseEndsWorld));
    } else if (url.pathname === '/wiki-empty-map') {
      const image = live.resolveMention('test', 'The Salahad, painted');
      const result = live.edit('test', { author: 'owner' }, [
        { op: 'create_entity', ref: '$map', type: 'map', name: 'Salahad Coast' },
        { op: 'set_fact', subject: image, property: 'authority', value: { enum: 'approved_reference' } },
        { op: 'link', from: image, property: 'depicts', to: '$map' },
        { op: 'link', from: '$map', property: 'main_portrait', to: image },
      ]);
      res.end(JSON.stringify({ map: result.refs.$map }));
    } else if (url.pathname === '/wiki-dress') {
      wardrobe ??= dressWorld(live, 'test', wikiPaths.images);
      void wardrobe.then(
        () => res.end('{}'),
        (error: unknown) => {
          res.statusCode = 500;
          res.end(JSON.stringify({ error: String(error) }));
        },
      );
    } else if (url.pathname === '/wiki-live-reader') {
      const w = runtime.wiki?.wiki();
      if (!w || !readerWorld) throw new Error('no wiki');
      if (!w.store.entityByAddress(w.wiki('test').id, 'fangyi')) {
        const ops: unknown[] = [
          { op: 'create_entity', ref: '$person', type: 'character', name: 'Fangyi', firstLife: '$life' },
          { op: 'set_fact', subject: '$life', property: 'title', value: { text: 'Harbour keeper' } },
          { op: 'create_document', ref: '$bio', entity: '$person', name: 'Biography' },
          { op: 'create_document', ref: '$other', entity: '$person', name: 'Notes' },
        ];
        const add = (content: unknown) => ops.push({ op: 'insert_block', document: '$bio', content });
        for (let i = 0; i < 12; i++) {
          const title = i === 5 ? 'The Conduit Ordeal' : 'Voyage ' + (i + 1);
          add({ type: 'heading', level: 2, content: [{ type: 'text', text: title }] });
          if (i === 2)
            add({
              type: 'image',
              state: 'local',
              image: readerWorld.portrait,
              file: shaForReader,
              title: 'A portrait',
            });
          for (let j = 1; j <= 6; j++)
            add({
              type: 'paragraph',
              content: [
                {
                  type: 'text',
                  text: `Entry ${i + 1}.${j}. The tide turned before dawn. From the quay the captain watched the last lanterns fade and waited for the fleet to leave the harbour.`,
                },
              ],
            });
        }
        w.edit('test', { author: 'importer' }, ops);
      }
      res.end('{}');
    } else if (url.pathname === '/wiki-live-event' || url.pathname === '/wiki-live-many') {
      const w = runtime.wiki?.wiki();
      if (!w) throw new Error('no wiki');
      const many = url.pathname.endsWith('many');
      const date = textDate(w.calendar('test'), '5A 400');
      if ('why' in date) throw new Error(date.why);
      for (let batch = 0; batch < (many ? 11 : 1); batch++) {
        const ops: unknown[] = [];
        for (let i = 0; i < (many ? 100 : 1); i++) {
          const ref = '$event' + i;
          const name = many ? 'The voyage of ship ' + (batch * 100 + i) : 'The arrival of the ice fleet';
          ops.push(
            { op: 'create_entity', type: 'event', name, ref, distinct: true },
            { op: 'set_fact', subject: ref, property: 'date', value: { date: date.date } },
          );
        }
        w.edit(
          'test',
          { author: many ? 'importer' : 'mcp:Claude desktop/writer', summary: 'Record the ice fleet' },
          ops,
        );
      }
      res.end('{}');
    } else if (url.pathname === '/question-fixture') {
      const author = 'mcp:Claude desktop/writer';
      const mark = url.searchParams.get('mark');
      const answer = url.searchParams.get('answer');
      if (answer) {
        live.answerQuestion('test', answer, { answer: 'The light is visible at low tide.' });
        res.end('{}');
      } else if (mark) {
        // TOOL-6: the revision cited has to do with the question (it names it).
        const revision = live.edit('test', { author, summary: `Record the sheltered anchorage (${mark})` }, [
          { op: 'create_entity', type: 'place', name: 'Sheltered Anchorage', distinct: true },
        ]).revision;
        live.markAnswer('test', mark, {
          answerVersion: live.questions('test', { uid: mark, state: 'answered' }).questions[0]!
            .answerVersion!,
          outcome: 'carried_out',
          author,
          revisions: [revision],
        });
        res.end(JSON.stringify({ revision }));
      } else {
        const workstream = live.workstream('test', 'Coastal survey', author);
        const places = [
          'Coral Haven',
          'Lantern Bay',
          'Stormwatch',
          'Pearl Inlet',
          'Grey Sound',
          'Kestrel Point',
        ];
        const records = live.edit(
          'test',
          { author, workstream },
          places.map((name, i) => ({
            op: 'create_entity',
            type: 'place',
            name,
            distinct: true,
            ref: '$port' + i,
          })),
        ).refs;
        const topics = [
          ['Can ships anchor here in winter?', 'Yes, inside the breakwater.'],
          ['Does the ferry call here?', 'Only on market days.'],
          ['Who maintains the beacon?', 'The harbour master.'],
          ['Is the old quay still in use?', 'It serves the fishing fleet.'],
          ['Where does the coastal road end?', 'At the customs house.'],
          ['Is there a toll for visitors?', 'Only for merchant vessels.'],
          ['Which flag marks the shoals?', 'A red pennant.'],
          ['Are pilots required at night?', 'Yes, from dusk until dawn.'],
          ['When does the market open?', 'At first light.'],
          ['Is the channel buoyed?', 'Only on the eastern side.'],
        ] as const;
        for (let i = 0; i < 60; i++) {
          const [text, answer] = topics[Math.floor(i / 6)]!;
          const question = live.edit('test', { author, workstream }, [
            {
              op: 'open_question',
              ref: '$q',
              text: places[i % 6] + ' — ' + text,
              items: [records['$port' + (i % 6)]!],
            },
          ]).refs.$q!;
          live.answerQuestion('test', question, { answer });
          if (i % 5 === 2)
            live.markAnswer('test', question, {
              answerVersion: live.questions('test', { uid: question, state: 'answered' }).questions[0]!
                .answerVersion!,
              author,
              outcome: 'nothing_to_change',
              reason: 'Already in the harbour notes.',
            });
        }
        const pending = live.edit('test', { author, workstream }, [
          {
            op: 'open_question',
            ref: '$q',
            text: 'When is the harbour light visible?',
            items: [records.$port0!],
          },
        ]).refs.$q!;
        res.end(JSON.stringify({ pending }));
      }
    } else if (url.pathname === '/workstream-fixture') {
      const author = 'mcp:Claude desktop/writer';
      const title = 'Harbours of the western coast';
      const uid = url.searchParams.get('uid');
      if (!uid) {
        const old = live.workstream('test', 'Mountain passes', 'mcp:ChatGPT/enrichment');
        live.db.prepare('UPDATE workstreams SET created_at=created_at-8*86400000 WHERE uid=?').run(old);
        const done = live.workstream('test', 'Winter festivals', author);
        live.changeWorkstream('test', done, { action: 'close', summary: 'Dates checked.' }, author);
        const workstream = live.workstream('test', title, author);
        res.end(JSON.stringify({ workstream }));
      } else if (url.searchParams.has('annotations')) {
        const many = url.searchParams.get('annotations') === 'many';
        for (let i = 1; i <= (many ? 28 : 1); i++) {
          live.changeWorkstream(
            'test',
            uid,
            { action: 'decide', decision: many ? 'Chart annotation ' + i : 'One more chart annotation' },
            author,
          );
        }
        res.end('{}');
      } else if (url.searchParams.has('close')) {
        live.changeWorkstream(
          'test',
          uid,
          { action: 'close', summary: 'Ports checked. The inland routes are next.' },
          author,
        );
        res.end('{}');
      } else {
        live.changeWorkstream(
          'test',
          uid,
          { action: 'decide', decision: 'Use the names on the oldest surviving chart.' },
          author,
        );
        const make = (name: string) =>
          live.edit('test', { author, workstream: uid, summary: 'Record ' + name }, [
            { op: 'create_entity', type: 'place', name, distinct: true },
          ]);
        make('Silver Quay');
        make('Saltwater Reach');
        live.edit('test', { author, workstream: uid, summary: 'Ask about the harbour boundary' }, [
          { op: 'open_question', text: 'Does the harbour extend beyond the old lighthouse?' },
        ]);
        new Feedback(live, 'test').report(
          {
            workstream: uid,
            title: 'The map loses its scale on reopening',
            kind: 'defect',
            severity: 'friction',
            report: {
              did: { tool: 'wiki_map', steps: 'Open a map twice.' },
              happened: 'The scale changed.',
              expected: 'The scale should stay the same.',
              canon: { effect: 'none' },
              confidence: 'certain',
            },
          },
          { author },
        );
        res.end('{}');
      }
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
    } else if (url.pathname === '/wiki-event-day') {
      const w = runtime.wiki?.wiki();
      if (!w) throw new Error('no wiki');
      const d = textDate(w.calendar('test'), 'Malakh 9th, 3A 95');
      if ('why' in d) throw new Error(d.why);
      const names = [
        'Bailu defeats Ren Guji at Tianzhang',
        'Ren Guji attacks Tianzhang',
        'Skysplitter chooses to remain under Bailu’s protection',
        'Skysplitter consents to surrender and chooses Bailu’s protection',
      ];
      for (const [i, name] of names.entries()) {
        w.edit('test', { author: 'importer' }, [
          { op: 'create_entity', type: 'event', name, ref: '$e', distinct: true },
          { op: 'set_fact', subject: '$e', property: 'date', value: { date: d.date } },
          {
            op: 'set_fact',
            subject: '$e',
            property: 'category',
            value: { enum: i < 2 ? 'Military' : 'Personal' },
          },
        ]);
      }
      res.end(JSON.stringify(names));
    } else if (url.pathname === '/wiki-dash10-places') {
      // DASH-10: eighty waymarks within the Waymark Reach, enough to scroll in Browse, Search and Geography, added once.
      const w = runtime.wiki?.wiki();
      if (!w) throw new Error('no wiki');
      if (!w.store.entityByAddress(w.wiki('test').id, 'waymark-reach')) {
        const ops: unknown[] = [{ op: 'create_entity', ref: '$reach', type: 'place', name: 'Waymark Reach' }];
        for (let i = 1; i <= 80; i++)
          ops.push(
            {
              op: 'create_entity',
              ref: `$w${i}`,
              type: 'place',
              name: `Waymark ${String(i).padStart(3, '0')}`,
            },
            { op: 'link', from: `$w${i}`, property: 'contained_in', to: '$reach' },
          );
        w.edit('test', { author: 'importer' }, ops);
      }
      res.end('{}');
    } else if (url.pathname === '/wiki-timeline-world') {
      // W5b.1 (ADR 0140): the timeline world's people, places and events (test/wiki/w5b1-timeline-world.ts), added once
      // to the reader's world for the timeline's browser test.
      const w = runtime.wiki?.wiki();
      if (!w) throw new Error('no wiki');
      if (!timelineWorld)
        timelineWorld = withCategories(w, 'test', addTimelineWorld(w, 'test', readerWorld!));
      res.end(JSON.stringify(timelineWorld));
    } else if (url.pathname === '/wiki-timeline-block') {
      // W5b.2 (ADR 0141): a saved timeline and a document on Kael with two timeline blocks (the saved one, and Kael's own
      // lane over a range written in words), added once.
      const w = runtime.wiki?.wiki();
      if (!w) throw new Error('no wiki');
      if (!timelineWorld)
        timelineWorld = withCategories(w, 'test', addTimelineWorld(w, 'test', readerWorld!));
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
  } catch (e: unknown) {
    res.statusCode = 500;
    res.end(JSON.stringify({ error: String(e) }));
  }
}).listen(PORT + 1, '127.0.0.1');

process.stdout.write(`e2e bridge ready at ${publicUrl}\n`);
for (const sig of ['SIGTERM', 'SIGINT'] as const) {
  process.once(sig, () => {
    void runtime
      .shutdown()
      .then(() => app.close())
      .then(() => process.exit(0));
  });
}
