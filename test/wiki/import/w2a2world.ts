/**
 * W2a.2 (ADR 0107): a test world in the shapes the first real import (12 December 2026) lost or mishandled.
 *
 *   AI REPOSITORY (root)        tabs: Source Formatting (the pack's), Welcome and Story Map (unlisted)
 *   ├─ [INDEX] Main CANON
 *   │  ├─ [INDEX] Places                                    groups indexes only (navigation)
 *   │  │  └─ [INDEX] Shenxia                                the continent; its Index lists exactly its children
 *   │  │     ├─ [BSRC] Shenxia - Place Reference            sidebar: Dependencies, Related Sources, See Also; tags
 *   │  │     ├─ [BSRC] Shenxia - Rivers                     a filtered collection of its children (navigation)
 *   │  │     └─ [INDEX] Shenxia - Imperial State            the polity that rules it in 5A 931
 *   │  │        └─ [BSRC] Shenxia - Imperial State - Polity Reference   Canonical Display Name "Shenxia"
 *   │  ├─ [INDEX] Lin Mei
 *   │  │  └─ [BSRC] Lin Mei - Character Core               tags from the tree (race, culture, free)
 *   │  ├─ [BSRC] Battle of the Jade Ford - Conflict Reference   an event page (the same name as a timeline event)
 *   │  ├─ [BSRC] Siege of Lanzhou - Conflict Reference      an event page (the same date as a timeline event)
 *   │  └─ [BSRC] Fifth Age Chronology - Chronology Reference   its timeline's events
 *   ├─ [INDEX] Narratives
 *   │  └─ [INDEX] Main CANON
 *   │     └─ [INDEX] The Hollow Crown
 *   │        ├─ Story Map
 *   │        │  ├─ Act 3 Map                                 ranked before Act 2 in LegendKeeper
 *   │        │  └─ Act 2 Map
 *   │        │     └─ Chapter 1 Plan
 *   │        └─ Chapter 1 - The Gate
 *   └─ [INDEX] Design References
 *      ├─ Fiction Writing Reference
 *      └─ Arkona - Narrative Story Planning & Drafting Workflow
 *
 * Nothing touches a live system.
 */
import type { Db } from '../../../src/db/open.js';
import { buildFixture, minutesOf, PROJECT, type Built, type PageSpec } from './fixture.js';

type Obj = Record<string, unknown>;
const t = (text: string, marks: Obj = {}) => ({ text, ...marks });
const m = (resourceId: string, text: string, documentId?: string) => ({
  mention: { resourceId, text, ...(documentId ? { documentId } : {}) },
});
const p = (id: string, ...content: unknown[]) => ({ id, kind: 'paragraph', content });
const row = (id: string, key: string, ...content: unknown[]) => ({ id, rank: id, key, content });
const coll = (id: string, title: string, items: { resourceId: string; documentId?: string }[]) => ({
  kind: 'resourceCollection',
  id,
  title,
  items: items.map((i, n) => ({ id: `${id}${n}`, rank: String.fromCharCode(97 + n), ...i })),
});

export function w2a2Specs(): PageSpec[] {
  return [
    {
      id: 'root',
      parentId: null,
      name: 'AI REPOSITORY',
      docs: [
        { id: 'd-sf', name: 'Source Formatting', rank: 'a', blocks: [p('sf1', t('Name pages well.'))] },
        { id: 'd-welcome', name: 'Welcome', rank: 'b', blocks: [p('we1', t('Welcome, agents.'))] },
        {
          id: 'd-rootmap',
          name: 'Story Map',
          rank: 'c',
          blocks: [p('rm1', t('The repository’s story map.'))],
        },
      ],
    },
    { id: 'canon', parentId: 'root', name: '[INDEX] Main CANON' },
    { id: 'places', parentId: 'canon', name: '[INDEX] Places' },
    {
      id: 'shenxia',
      parentId: 'places',
      name: '[INDEX] Shenxia',
      docs: [
        {
          id: 'd-shenxia-index',
          name: 'Main',
          blocks: [
            p('si1', t('Routes to the sources of Shenxia.')),
            // LegendKeeper's list of the index's children: navigation.
            {
              id: 'si2',
              kind: 'resourceCollection',
              title: 'Subpages',
              items: [{ resourceId: 'sx-place' }, { resourceId: 'sx-rivers' }, { resourceId: 'sxstate' }],
            },
          ],
        },
      ],
    },
    {
      id: 'sx-place',
      parentId: 'shenxia',
      name: '[BSRC] Shenxia - Place Reference',
      tags: ['CANON', 'Place', 'Geography', 'Jade', 'Unknown'],
      rows: [
        row('a', 'Status', t('Authoritative')),
        row('b', 'Reference Type', t('Place Reference')),
        row('c', 'Subject', m('shenxia', 'Shenxia')),
        row('d', 'Mystery Field', t('?!')),
      ],
      extraSidebar: [
        coll('dep', 'Dependencies', [
          { resourceId: 'sxstate-ref', documentId: 'd-sxs' },
          { resourceId: 'fwr' },
          { resourceId: 'gone' },
        ]),
        coll('rel', 'Related Sources', [
          { resourceId: 'sx-rivers' },
          { resourceId: 'sxstate' },
          { resourceId: 'sxstate-ref' },
          { resourceId: 'jade' },
        ]),
        coll('see', 'See Also', [{ resourceId: 'lin' }]),
        { kind: 'unsupported', id: 'tags', title: 'TAGS' },
      ],
      docs: [
        {
          id: 'd-sx',
          name: 'Main',
          blocks: [
            p(
              'sx1',
              t('The continent of '),
              m('shenxia', 'Shenxia'),
              t(' is ruled by '),
              m('sxstate', 'the Imperial State'),
              t(' (see '),
              m('sxstate-ref', 'its reference'),
              t('), as the '),
              m('sm', 'story map'),
              t(' tells.'),
            ),
            // A curated set of pages: converted to a list of mentions.
            {
              id: 'sx2',
              kind: 'resourceCollection',
              title: 'Great Rivers',
              items: [{ resourceId: 'sx-rivers' }, { resourceId: 'jade' }],
            },
          ],
        },
      ],
    },
    {
      id: 'sx-rivers',
      parentId: 'shenxia',
      name: '[BSRC] Shenxia - Rivers',
      rows: [row('a', 'Reference Type', t('Place Reference')), row('b', 'Subject', m('shenxia', 'Shenxia'))],
      docs: [
        {
          id: 'd-rivers',
          name: 'Main',
          blocks: [
            p('rv1', t('The Jade runs east.')),
            {
              id: 'rv2',
              kind: 'resourceCollection',
              title: 'Children',
              items: [],
              filter: {
                type: 'filter',
                filterType: 'field',
                field: 'parentId',
                operator: 'equals',
                value: 'x',
              },
            },
          ],
        },
      ],
    },
    { id: 'sxstate', parentId: 'shenxia', name: '[INDEX] Shenxia - Imperial State' },
    {
      id: 'sxstate-ref',
      parentId: 'sxstate',
      name: '[BSRC] Shenxia - Imperial State - Polity Reference',
      rows: [
        row('a', 'Reference Type', t('Polity Reference')),
        row('b', 'Subject', t('Shenxia - Imperial State')),
        row('c', 'Canonical Display Name', t('Shenxia')),
      ],
      docs: [
        { id: 'd-sxs', name: 'Main', blocks: [p('ss1', t('The imperial state of 5A 931.'))] },
        { id: 'd-sxs2', name: 'Court', rank: 'b', blocks: [p('ss2', t('The court.'))] },
      ],
    },
    { id: 'lin', parentId: 'canon', name: '[INDEX] Lin Mei' },
    {
      id: 'lin-core',
      parentId: 'lin',
      name: '[BSRC] Lin Mei - Character Core',
      tags: ['ignored: the tree holds this page'],
      rows: [
        row('a', 'Reference Type', t('Character Core')),
        row('b', 'Subject', m('lin', 'Lin Mei')),
        row('c', 'Race / Species', t('Foxian')),
        row('d', 'Naming Culture', t('Shenxian')),
      ],
      docs: [{ id: 'd-lin', name: 'Main', blocks: [p('ln1', t('Lin Mei of '), m('shenxia', 'Shenxia'))] }],
    },
    {
      id: 'jade',
      parentId: 'canon',
      name: '[BSRC] Battle of the Jade Ford - Conflict Reference',
      rows: [row('a', 'Reference Type', t('Conflict Reference')), row('b', 'Temporal Scope', t('5A 907'))],
      docs: [{ id: 'd-jade', name: 'Main', blocks: [p('jd1', t('A battle at the ford.'))] }],
    },
    {
      id: 'lanzhou',
      parentId: 'canon',
      name: '[BSRC] Siege of Lanzhou - Conflict Reference',
      rows: [row('a', 'Reference Type', t('Conflict Reference')), row('b', 'Temporal Scope', t('5A 912'))],
      docs: [{ id: 'd-lz', name: 'Main', blocks: [p('lz1', t('The siege.'))] }],
    },
    {
      id: 'chrono',
      parentId: 'canon',
      name: '[BSRC] Fifth Age Chronology - Chronology Reference',
      rows: [row('a', 'Reference Type', t('Chronology Reference'))],
      docs: [
        {
          id: 'd-time',
          name: 'Timeline',
          type: 'time',
          events: [
            {
              id: 'ev1',
              laneId: 'lane1',
              name: 'Battle of the Jade Ford',
              start: minutesOf('5A 903'),
              detail: 1,
            },
            { id: 'ev2', laneId: 'lane1', name: 'The Lanzhou Siege', start: minutesOf('5A 912'), detail: 1 },
            { id: 'ev3', laneId: 'lane1', name: 'A Quiet Year', start: minutesOf('5A 920'), detail: 1 },
          ],
        },
      ],
    },
    { id: 'narratives', parentId: 'root', name: '[INDEX] Narratives' },
    { id: 'nmain', parentId: 'narratives', name: '[INDEX] Main CANON' },
    { id: 'story', parentId: 'nmain', name: '[INDEX] The Hollow Crown' },
    {
      id: 'sm',
      parentId: 'story',
      name: 'Story Map',
      docs: [
        {
          id: 'd-sm',
          name: 'Main',
          blocks: [
            p('sm1', t('Act two turns at '), m('am2', 'the Act 2 Map'), t(' in '), m('shenxia', 'Shenxia')),
          ],
        },
      ],
    },
    {
      id: 'am3',
      parentId: 'sm',
      name: 'Act 3 Map',
      docs: [{ id: 'd-am3', name: 'Main', blocks: [p('a31', t('Act three.'))] }],
    },
    {
      id: 'am2',
      parentId: 'sm',
      name: 'Act 2 Map',
      docs: [{ id: 'd-am2', name: 'Main', blocks: [p('a21', t('Act two.'))] }],
    },
    {
      id: 'cp1',
      parentId: 'am2',
      name: 'Chapter 1 Plan',
      // W4b.1 (ADR 0120): the old sidebar's narrative fields.
      rows: [row('cpq', 'Question Gate', t('Open')), row('cpd', 'Planned Date', t('Camue 1st, 4A 645'))],
      docs: [{ id: 'd-cp1', name: 'Main', blocks: [p('c11', t('Chapter one, planned.'))] }],
    },
    {
      id: 'ch1',
      parentId: 'story',
      name: 'Chapter 1 - The Gate',
      rows: [row('chd', 'In-world Date', t('Camue 2nd, 4A 645')), row('chs', 'Draft Status', t('Draft'))],
      docs: [{ id: 'd-ch1', name: 'Main', blocks: [p('ch11', t('The gate opened.'))] }],
    },
    // W4b.1: a person's life map, in an index named after them.
    { id: 'lmidx', parentId: 'nmain', name: '[INDEX] Lin Mei' },
    {
      id: 'lm',
      parentId: 'lmidx',
      name: 'Life Map',
      docs: [{ id: 'd-lm', name: 'Main', blocks: [p('lm1', t('Her life, in order.'))] }],
    },
    { id: 'design', parentId: 'root', name: '[INDEX] Design References' },
    {
      id: 'fwr',
      parentId: 'design',
      name: 'Fiction Writing Reference',
      docs: [
        {
          id: 'd-fwr',
          name: 'Main',
          blocks: [
            p('fw1', t('Show, do not tell.')),
            p('fw2', t('Save each chapter with arkona_chapter_save.')),
          ],
        },
      ],
    },
    {
      id: 'nsw',
      parentId: 'design',
      name: 'Arkona - Narrative Story Planning & Drafting Workflow',
      docs: [{ id: 'd-nsw', name: 'Main', blocks: [p('ns1', t('Plan the story, then draft.'))] }],
    },
  ];
}

const RULES = {
  referenceTypes: {
    categories: [
      { category: 'Character', types: [{ name: 'Character Core', role: 'Character Core' }] },
      { category: 'Polity', types: [{ name: 'Polity Reference', role: 'Polity Reference' }] },
      {
        category: 'Event',
        types: [{ name: 'Conflict Reference', role: 'Conflict Reference' }, { name: 'Chronology Reference' }],
      },
      { category: 'Place', types: [{ name: 'Place Reference', role: 'Place Reference' }] },
    ],
  },
  tags: {
    authoritative: 'CANON',
    working: 'Working',
    never: ['Unknown', 'Unestablished', 'None'],
    au: { continuityType: 'AU', tag: 'AU' },
    race: { Foxian: 'Foxian', Human: 'Human' },
    culture: { Canthan: 'Canthan', Shenxian: 'Shenxian' },
    exceptional: ['Kami'],
  },
  sidebar: { property: 'PROPERTIES', dependencies: 'Dependencies', related: 'Related Sources' },
};

function more(db: Db): void {
  const now = Date.UTC(2026, 11, 12);
  // The tree's tags for Lin Mei's core page (the tree, not the snapshot, is read first).
  db.prepare(
    `INSERT INTO tree_nodes (project_id, id, raw_name, display_name, kind, parent_id, rank, depth, path_ids, path_names, tags,
       struct_observed_at, last_read_at, last_read_by, created_at, updated_at)
     VALUES (?, 'lin-core', '[BSRC] Lin Mei - Character Core', 'Lin Mei - Character Core', 'bsrc', 'lin', 'a', 3, '[]', '[]', ?, ?, ?, 'build', ?, ?)`,
  ).run(
    PROJECT,
    JSON.stringify(['CANON', 'Character', 'Foxian', 'Canthan', 'Favourite']),
    now,
    now,
    now,
    now,
  );
}

export function buildW2a2(o: { path?: string } = {}): Built {
  return buildFixture({
    specs: w2a2Specs(),
    governance: [
      {
        key: 'source-formatting',
        project: 'arkona',
        resourceId: 'root',
        documentId: 'd-sf',
        name: 'Source Formatting',
      },
    ],
    rules: RULES,
    more,
    ...(o.path ? { path: o.path } : {}),
  });
}
