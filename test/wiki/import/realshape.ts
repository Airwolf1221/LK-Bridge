/**
 * W2a.1 (ADR 0106): a test world in the shapes the first real import met (12 December 2026, base
 * 20261212T004512Z-full), where the fixture of W2a did not:
 *
 * - The pack's governance sources all sit on the AI REPOSITORY root itself (Arkona's `cn8v87hh`, here `root`): their
 *   tabs are the root's. Under W2a's rule ("any listed id on the page's path") every page of the world was governance.
 *   The root also has a tab the pack does not name.
 * - Canon sits under an area index (`[INDEX] Main CANON`), not directly under the root.
 * - A Repository Governance index holds governance pages of its own, one of them a `[BSRC]` page.
 * - The confirmed Universal Chronology (`settings.chronology.resourceId`): a Main table, an age table
 *   (`Historical Event | Date | KCY`) and that age's timeline, its events in LegendKeeper's real shape (`type`,
 *   `formattedStart`, `startDate`, `detail` sometimes absent, `uri` as `lk://documents/…` and
 *   `lk://resources/…/docs/…`), a placeholder, a row linked to its event through `chronology_links`, rows matched by
 *   name, and rows with no timeline event (one dated, one not).
 * - Life-date readings (one a gap), a rename in the tree log.
 * - Over 100 pages, so the sanity guard applies.
 *
 * Nothing touches a live system.
 */
import type { Db } from '../../../src/db/open.js';
import { buildFixture, minutesOf, PROJECT, type Built, type PageSpec } from './fixture.js';

type Obj = Record<string, unknown>;
const t = (text: string, marks: Obj = {}) => ({ text, ...marks });
const m = (resourceId: string, text: string) => ({ mention: { resourceId, text } });
const p = (id: string, ...content: unknown[]) => ({ id, kind: 'paragraph', content });
const row = (id: string, key: string, ...content: unknown[]) => ({ id, rank: id, key, content });
const cell = (id: string, ...content: unknown[]) => ({
  id,
  kind: 'tableCell',
  children: [p(`${id}p`, ...content)],
});
const tableRow = (id: string, ...cells: unknown[]) => ({ id, kind: 'tableRow', children: cells });

export const CHARACTERS = 40;
export const POLITIES = 20;

export function realShapedSpecs(o: { styleNotes?: number } = {}): PageSpec[] {
  const specs: PageSpec[] = [
    {
      id: 'root',
      parentId: null,
      name: 'AI REPOSITORY',
      docs: [
        {
          id: 'l41y28c8',
          name: 'Source Formatting',
          rank: 'a',
          blocks: [{ id: 'sf1', kind: 'heading', level: 1, content: [t('Page Names and Templates')] }],
        },
        {
          id: 'bfrv43jr',
          name: 'Controlled Native Tagging Standard',
          rank: 'b',
          blocks: [p('ts1', t('Tags.'))],
        },
        { id: 'xd9gzkel', name: 'Repository Automation', rank: 'c', blocks: [p('ra1', t('Automation.'))] },
        { id: 'p5rcvxze', name: 'Character Architecture', rank: 'd', blocks: [p('ca1', t('Characters.'))] },
        { id: 'wlc00001', name: 'Welcome', rank: 'e', blocks: [p('we1', t('Welcome to the repository.'))] },
      ],
    },
    { id: 'rg', parentId: 'root', name: '[INDEX] Repository Governance' },
    {
      id: 'rg-agents',
      parentId: 'rg',
      name: '[BSRC] Agent Instructions',
      docs: [{ id: 'd-agents', name: 'Main', blocks: [p('ag1', t('Read before you write.'))] }],
    },
    {
      id: 'rg-log',
      parentId: 'rg',
      name: 'Change Log',
      docs: [{ id: 'd-log', name: 'Main', blocks: [p('lg1', t('12 December: first import.'))] }],
    },
    { id: 'canon', parentId: 'root', name: '[INDEX] Main CANON' },
    { id: 'chars', parentId: 'canon', name: '[INDEX] Characters' },
    { id: 'pols', parentId: 'canon', name: '[INDEX] Polities' },
  ];
  for (let i = 1; i <= CHARACTERS; i++) {
    const name = `Character ${String(i).padStart(2, '0')}`;
    specs.push(
      { id: `c${i}`, parentId: 'chars', name: `[INDEX] ${name}` },
      {
        id: `c${i}-core`,
        parentId: `c${i}`,
        name: `[BSRC] ${name} - Character Core`,
        rows: [
          row('a', 'Status', t('CANON')),
          row('b', 'Reference Type', t('Character Core')),
          row('c', 'Subject', m(`c${i}`, name)),
          row('d', 'Race / Species', t('Human')),
          row('e', 'Temporal Scope', t(`Born ${400 + i} 5A`)),
        ],
        // The sidebar's TAGS block, which LegendKeeper's API shows as unsupported (W2a.2: tags come from the tree).
        ...(i === 1 ? { extraSidebar: [{ kind: 'unsupported', id: 'tags', title: 'TAGS' }] } : {}),
        docs: [{ id: `d-c${i}`, name: 'Main', blocks: [p(`c${i}p`, t(`${name} lives.`))] }],
      },
    );
  }
  for (let i = 1; i <= POLITIES; i++) {
    const name = `Polity ${String(i).padStart(2, '0')}`;
    specs.push({
      id: `p${i}`,
      parentId: 'pols',
      name: `[BSRC] ${name} - Polity Reference`,
      rows: [row('a', 'Reference Type', t('Polity Reference')), row('b', 'Subject', t(name))],
      docs: [{ id: `d-p${i}`, name: 'Main', blocks: [p(`p${i}p`, t(`${name} rules.`))] }],
    });
  }
  // The Universal Chronology: a Main table, the Fifth Age's table and timeline.
  const header = tableRow(
    'hr',
    cell('h1', t('Historical Event')),
    cell('h2', t('Date')),
    cell('h3', t('KCY')),
  );
  specs.push({
    id: 'chrono',
    parentId: 'canon',
    name: '[BSRC] Universal Chronology',
    rows: [row('a', 'Reference Type', t('Chronology Reference'))],
    docs: [
      {
        id: 'd-main',
        name: 'Main',
        rank: 'a',
        blocks: [
          {
            id: 'mt',
            kind: 'table',
            children: [
              tableRow('mh', cell('m1', t('Age')), cell('m2', t('Event count'))),
              tableRow('mr1', cell('m3', t('Fifth Arkonan Age')), cell('m4', t('6'))),
            ],
          },
        ],
      },
      {
        id: 'd-5a-table',
        name: 'Fifth Arkonan Age - Table',
        rank: 'b',
        blocks: [
          {
            id: 'at',
            kind: 'table',
            children: [
              header,
              // Linked to its event through chronology_links (its words differ from the event's name).
              tableRow(
                'r1',
                cell('r1a', m('p1', 'Polity 01'), t(' is founded')),
                cell('r1b', t('5A 900')),
                cell('r1c', t('…')),
              ),
              tableRow(
                'r2',
                cell('r2a', t('The Red Ford')),
                cell('r2b', t('Isar 3rd, 5A 910')),
                cell('r2c', t('…')),
              ),
              tableRow(
                'r3',
                cell('r3a', t('Crowning of Character 01')),
                cell('r3b', t('5A 920')),
                cell('r3c', t('…')),
              ),
              tableRow(
                'r4',
                cell('r4a', t('Fall of the Bridge')),
                cell('r4b', t('5A 925')),
                cell('r4c', t('…')),
              ),
              // No timeline event: one dated, one not.
              tableRow(
                'r5',
                cell('r5a', t('The Silence of '), m('p2', 'Polity 02')),
                cell('r5b', t('5A 905')),
                cell('r5c', t('…')),
              ),
              tableRow(
                'r6',
                cell('r6a', t('A forgotten oath')),
                cell('r6b', t('Unknown')),
                cell('r6c', t('…')),
              ),
            ],
          },
        ],
      },
      {
        id: 'd-5a-time',
        name: 'Fifth Arkonan Age - Timeline',
        type: 'time',
        rank: 'c',
        events: [
          {
            id: 'ev1',
            laneId: 'lane1',
            rank: 'a',
            type: 'event',
            name: 'Founding of Polity 01',
            start: minutesOf('5A 900'),
            formattedStart: '5A 900',
            startDate: {
              year: 900,
              month: 1,
              monthName: 'Camue',
              day: 1,
              hour: 0,
              minute: 0,
              era: { id: 'e5', name: 'Fifth Arkonan Age', abbr: '5A' },
            },
            detail: 1,
            // A link to a document: the page that holds it.
            uri: 'lk://documents/d-p1',
          },
          {
            id: 'ev2',
            laneId: 'lane1',
            rank: 'b',
            type: 'event',
            name: 'The Red Ford',
            start: minutesOf('Isar 3rd, 5A 910'),
            end: minutesOf('Isar 5th, 5A 910'),
            formattedStart: 'Isar 3rd, 5A 910',
            formattedEnd: 'Isar 5th, 5A 910',
            // No detail: a day.
          },
          {
            id: 'ev3',
            laneId: 'lane1',
            rank: 'c',
            type: 'event',
            name: 'Crowning of Character 01',
            start: minutesOf('5A 920'),
            detail: 1,
            uri: 'lk://resources/c1-core/docs/d-c1',
          },
          {
            id: 'ev4',
            laneId: 'lane1',
            rank: 'd',
            type: 'note',
            name: 'Fall of the Bridge',
            start: minutesOf('5A 925'),
            detail: 1,
          },
          {
            id: 'ev5',
            laneId: 'lane1',
            rank: 'e',
            type: 'placeholder',
            name: '',
            start: minutesOf('5A 930'),
          },
        ],
      },
    ],
  });
  specs.push(
    { id: 'working', parentId: 'root', name: '[INDEX] Working' },
    {
      id: 'wrk',
      parentId: 'working',
      name: '[BWRK] Character 02 - Biography',
      rows: [
        row('a', 'Reference Type', t('Character Biography')),
        row('b', 'Subject', m('c2', 'Character 02')),
      ],
      docs: [{ id: 'd-wrk', name: 'Main', blocks: [p('w1', t('Draft.'))] }],
    },
    { id: 'archived', parentId: 'root', name: '[INDEX] Archived' },
    {
      id: 'old',
      parentId: 'archived',
      name: '[BARC] Old Notes',
      docs: [{ id: 'd-old', name: 'Main', blocks: [p('o1', t('Old.'))] }],
    },
    { id: 'legacy', parentId: 'root', name: '[INDEX] Legacy Canon Archive' },
    {
      id: 'oldcanon',
      parentId: 'legacy',
      name: '[BSRC] The Old Canon',
      docs: [{ id: 'd-oc', name: 'Main', blocks: [p('oc1', t('Before.'))] }],
    },
  );
  // A listed page that is no barrier (unprefixed, holding no canon): its pages inherit governance.
  if (o.styleNotes) {
    specs.push({
      id: 'style',
      parentId: 'root',
      name: 'Style Notes',
      docs: [{ id: 'd-style', name: 'Main', blocks: [p('st1', t('Style.'))] }],
    });
    for (let i = 1; i <= o.styleNotes; i++)
      specs.push({
        id: `style${i}`,
        parentId: 'style',
        name: `Style Note ${i}`,
        docs: [{ id: `d-style${i}`, name: 'Main', blocks: [p(`st${i}p`, t('A note.'))] }],
      });
  }
  return specs;
}

/** The pack's governance list as Arkona's: every source on the root, with its tab (and a source found by name). */
export function realGovernance(o: { styleNotes?: boolean } = {}): unknown[] {
  return [
    {
      key: 'character-architecture',
      project: 'arkona',
      resourceId: 'root',
      documentId: 'p5rcvxze',
      name: 'Character Architecture',
    },
    {
      key: 'source-formatting',
      project: 'arkona',
      resourceId: 'root',
      documentId: 'l41y28c8',
      name: 'Source Formatting',
    },
    {
      key: 'tagging-standard',
      project: 'arkona',
      resourceId: 'root',
      documentId: 'bfrv43jr',
      name: 'Controlled Native Tagging Standard',
    },
    {
      key: 'repository-automation',
      project: 'arkona',
      resourceId: 'root',
      documentId: 'xd9gzkel',
      name: 'Repository Automation',
    },
    {
      key: 'narrative-workflow',
      project: 'arkona',
      resourceId: '',
      documentId: '',
      page: 'Arkona - Narrative Story Planning & Drafting Workflow',
      name: 'Narrative Story Planning & Drafting Workflow',
    },
    ...(o.styleNotes
      ? [{ key: 'style', project: 'arkona', resourceId: 'style', documentId: 'd-style', name: 'Style Notes' }]
      : []),
  ];
}

function more(db: Db): void {
  const now = Date.UTC(2026, 11, 12);
  db.prepare("UPDATE registry_types SET root_index_id = 'chars' WHERE project_id = ?").run(PROJECT);
  const reading = db.prepare(
    `INSERT INTO consistency_facts (project_id, page_id, seq, kind, source, pattern, subject_key, subject_text, matched_as, value_text, start_min, end_min, precision, shape, gap, excerpt)
     VALUES (?, ?, ?, 'birth', 'temporalScope', 'birth.scope', ?, ?, 'page', ?, ?, ?, ?, ?, ?, ?)`,
  );
  for (let i = 1; i <= 3; i++) {
    const name = `Character ${String(i).padStart(2, '0')}`;
    const at = minutesOf(`5A ${400 + i}`);
    reading.run(
      PROJECT,
      `c${i}-core`,
      1,
      name.toLowerCase(),
      name,
      `5A ${400 + i}`,
      at,
      at,
      'year',
      'year',
      0,
      `Born 5A ${400 + i}`,
    );
  }
  // A gap: the check's note that a death date is missing, which is not a reading.
  db.prepare(
    `INSERT INTO consistency_facts (project_id, page_id, seq, kind, source, pattern, subject_key, subject_text, matched_as, value_text, gap, excerpt)
     VALUES (?, 'c1-core', 2, 'death', 'temporalScope', 'death.gap', 'character 01', 'Character 01', 'page', 'death unestablished', 1, 'Death unestablished')`,
  ).run(PROJECT);
  db.prepare(
    "INSERT INTO tree_log (project_id, at, source, node_id, node_name, change, field, old_value, new_value) VALUES (?, ?, 'write', 'p3', ?, 'updated', 'name', ?, ?)",
  ).run(
    PROJECT,
    now - 86_400_000,
    '[BSRC] Polity 03 - Polity Reference',
    JSON.stringify('[BSRC] Old Polity Three - Polity Reference'),
    JSON.stringify('[BSRC] Polity 03 - Polity Reference'),
  );
  db.prepare(
    `INSERT INTO chronology_links (project_id, table_document_id, row_id, timeline_document_id, event_id, age, updated_at)
     VALUES (?, 'd-5a-table', 'r1', 'd-5a-time', 'ev1', 'Fifth Arkonan Age', ?)`,
  ).run(PROJECT, now);
}

export function buildRealShaped(o: { styleNotes?: number; path?: string } = {}): Built {
  return buildFixture({
    specs: realShapedSpecs(o),
    governance: realGovernance({ styleNotes: (o.styleNotes ?? 0) > 0 }),
    settings: {
      chronology: { resourceId: 'chrono', columns: { event: 'Historical Event', date: 'Date' } },
    },
    more,
    ...(o.path ? { path: o.path } : {}),
  });
}
