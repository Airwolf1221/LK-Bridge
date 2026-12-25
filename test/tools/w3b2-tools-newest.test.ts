/**
 * W3b.2 (ADR 0117; the owner's trial of W3b): bridge_info said `current: true` while the chat's tool schemas lacked
 * wiki_delete, wiki_findings, wiki_merge's fold option and wiki_revert's together. The bridge cannot see a chat's list,
 * only the one its connection last fetched: the report says so, and names the newest tools so a person can tell. The
 * newest are derived from the stage each tool (and each later option) arrived in, never kept by hand: every tool the
 * bridge can list has a stage.
 */
import { describe, expect, it } from 'vitest';
import * as z from 'zod';
import { DEFAULT_TOOLS_SETTINGS } from '../../src/config/index.js';
import type { McpToolProvider } from '../../src/mcp/server.js';
import { createBridgeTools, type ToolDeps } from '../../src/mcp/tools/index.js';
import { lkDraftTool } from '../../src/mcp/tools/lk-draft.js';
import { lkReadTool } from '../../src/mcp/tools/lk-read.js';
import { wikiTools } from '../../src/mcp/tools/wiki.js';
import { wikiWriteTools } from '../../src/mcp/tools/wiki-write.js';
import {
  LATER_OPTIONS,
  STAGES,
  TOOL_STAGES,
  newestOf as newestOfAll,
  stageIndex,
  stageOf,
} from '../../src/mcp/tool-stages.js';
import { toolsVersionOf, versionReport } from '../../src/mcp/tools-version.js';

const tool = (name: string) =>
  ({
    name,
    description: name,
    inputSchema: z.object({}),
    handler: () => ({ content: [] }),
  }) as unknown as McpToolProvider;

/** Earlier stages exclude tools added since. W6.0b (ADR 0167): lk_draft is the newest tool; W6.0 (ADR 0166): lk_read. */
/** TOOL-1 (brief #334): the later options before it, for the stages the tests below look back to. */
/** FB-147: the options before FB-147's (wiki_entity life). */
/** TOOL-5 (brief #338) came after FB-147; looking back past FB-147 leaves out both. */
/** WRITE-6 (issue #304) came after TOOL-5; TOOL-9 (brief #342) after WRITE-6; TOOL-10 (brief #343) after TOOL-9. */
const BEFORE_TOOL_8 = LATER_OPTIONS.filter((o) => o.stage !== 'TOOL-8');
const BEFORE_TOOL_10 = BEFORE_TOOL_8.filter((o) => o.stage !== 'TOOL-10');
const BEFORE_TOOL_9 = BEFORE_TOOL_10.filter((o) => o.stage !== 'TOOL-9');
const BEFORE_WRITE_6 = BEFORE_TOOL_9.filter((o) => o.stage !== 'WRITE-6');
const BEFORE_TOOL_5 = BEFORE_WRITE_6.filter((o) => o.stage !== 'TOOL-5');
const BEFORE_FB_147 = BEFORE_TOOL_5.filter((o) => o.stage !== 'FB-147');
const BEFORE_TOOL_1 = BEFORE_FB_147.filter((o) => o.stage !== 'TOOL-1');
const beforeW6b = () => everyTool().filter((t) => t.name !== 'lk_draft');
const beforeW6 = () => beforeW6b().filter((t) => t.name !== 'lk_read');
const beforeEnrichment = () => beforeW6().filter((t) => t.name !== 'wiki_enrichment');
const beforeW5c2 = () => beforeEnrichment().filter((t) => t.name !== 'wiki_map');
/** Every tool but W5b.1's and later. */
const beforeW5b = () => beforeW5c2().filter((t) => t.name !== 'wiki_timeline');
/** Every tool but W4f's and later (the stages before it). */
const beforeW4f = () => beforeW5b().filter((t) => t.name !== 'wiki_type');

/** Every tool the bridge can make: its own and the wiki's (W7a.2, ADR 0145: the rest are withdrawn). */
function everyTool(): McpToolProvider[] {
  const deps = { settings: DEFAULT_TOOLS_SETTINGS } as unknown as ToolDeps;
  return [
    ...createBridgeTools(deps, { wiki: () => null }),
    // W6.0 (ADR 0166): listed only for the profiles LK_READ_PROFILES names, but a tool the bridge can list all the same.
    lkReadTool(deps),
    // W6.0b (ADR 0167): likewise, for the profiles LK_DRAFT_PROFILES names.
    lkDraftTool(deps),
    ...wikiTools(deps, () => null),
    ...wikiWriteTools(deps, () => null),
  ];
}

describe('the stage each tool arrived in', () => {
  it('every tool the bridge can list has one, of the known stages', () => {
    const tools = everyTool();
    // W7a.2 (ADR 0145): the wiki's 38 tools and five of the bridge's; W6.0 (ADR 0166): and lk_read;
    // W6.0b (ADR 0167): and lk_draft.
    expect(tools).toHaveLength(45);
    const missing = tools.filter((t) => stageOf(t) === undefined).map((t) => t.name);
    expect(missing, 'add these to TOOL_STAGES in src/mcp/tool-stages.ts').toEqual([]);
    for (const t of tools) expect(STAGES, t.name).toContain(stageOf(t));
  });

  it('every entry names a tool, and every later option is later than its tool', () => {
    const names = new Set(everyTool().map((t) => t.name));
    for (const n of Object.keys(TOOL_STAGES)) expect(names, n).toContain(n);
    expect(new Set(STAGES).size).toBe(STAGES.length);
    for (const o of LATER_OPTIONS) {
      expect(names, o.tool).toContain(o.tool);
      expect(stageIndex(o.stage), o.words).toBeGreaterThan(stageIndex(TOOL_STAGES[o.tool]!));
    }
  });

  // TOOL-8 (brief #341) came after TOOL-10: wiki_sweep record sameAs and different is the newest option.
  it('TOOL-8: wiki_sweep record sameAs and different is the newest option, for every connection', () => {
    const words = ['wiki_sweep record sameAs and different (a note the page already has, in other words)'];
    expect(newestOfAll(everyTool())).toEqual({ stage: 'TOOL-8', words });
    expect(newestOfAll(beforeW6())).toEqual({ stage: 'TOOL-8', words });
  });

  // TOOL-10 (brief #343) came after TOOL-9: before TOOL-8, rulings on a fact of wiki_set_facts is the newest option.
  it('TOOL-10: before TOOL-8, rulings on wiki_set_facts is the newest option, for every connection', () => {
    const words = ['rulings on a fact of wiki_set_facts (the owner’s ruling it rests on)'];
    expect(newestOfAll(everyTool(), BEFORE_TOOL_8)).toEqual({ stage: 'TOOL-10', words });
    expect(newestOfAll(beforeW6(), BEFORE_TOOL_8)).toEqual({ stage: 'TOOL-10', words });
  });

  // TOOL-9 (brief #342) came after WRITE-6: before TOOL-10, wiki_collection version and wiki_revision takeOver.
  it('TOOL-9: before TOOL-10, wiki_collection version and wiki_revision takeOver are the newest options', () => {
    const words = [
      'wiki_collection version (a whole list, a query or a delete names the version read)',
      'wiki_revision takeOver (another connection’s stale draft carried on)',
    ];
    expect(newestOfAll(everyTool(), BEFORE_TOOL_10)).toEqual({ stage: 'TOOL-9', words });
    expect(newestOfAll(beforeW6(), BEFORE_TOOL_10)).toEqual({ stage: 'TOOL-9', words });
  });

  // WRITE-6 (issue #304) came after TOOL-5: before TOOL-9, allowTypeChange on wiki_edit is the newest option.
  it('WRITE-6: before TOOL-9, allowTypeChange is the newest option, for every connection', () => {
    const words = [
      'allowTypeChange on wiki_edit and wiki_revision (a heading made a passage, or a passage a heading)',
    ];
    expect(newestOfAll(everyTool(), BEFORE_TOOL_9)).toEqual({ stage: 'WRITE-6', words });
    expect(newestOfAll(beforeW6(), BEFORE_TOOL_9)).toEqual({ stage: 'WRITE-6', words });
  });

  // TOOL-5 (brief #338) came after FB-147: before WRITE-6, its options of wiki_enrichment and the write tools are the newest.
  it('TOOL-5: before WRITE-6, wiki_enrichment retry and the write tools’ workstream are the newest options, for every connection', () => {
    const words = [
      'wiki_enrichment next retry (skipped and partly done pages)',
      'workstream on wiki_edit, wiki_set_facts, wiki_create, wiki_rename, wiki_merge and wiki_rehome (a change applied at once)',
    ];
    expect(newestOfAll(everyTool(), BEFORE_WRITE_6)).toEqual({ stage: 'TOOL-5', words });
    expect(newestOfAll(beforeW6(), BEFORE_WRITE_6)).toEqual({ stage: 'TOOL-5', words });
  });

  // FB-147 came after TOOL-1: before TOOL-5, its option of wiki_entity is the newest to every connection.
  it('FB-147: before TOOL-5, wiki_entity life is the newest option, for every connection', () => {
    const words = ['wiki_entity life and lifeFrom (a person’s life in chapters)'];
    expect(newestOfAll(everyTool(), BEFORE_TOOL_5)).toEqual({ stage: 'FB-147', words });
    expect(newestOfAll(beforeW6(), BEFORE_TOOL_5)).toEqual({ stage: 'FB-147', words });
  });

  // TOOL-1 (brief #334) came after W6.0b: before FB-147, its options of wiki_merge and wiki_open_questions are the newest.
  it('TOOL-1: before FB-147, wiki_merge preview and wiki_open_questions question are the newest options, for every connection', () => {
    const words = [
      'wiki_merge preview (what it would change, changing nothing)',
      'wiki_open_questions question (one question by its id)',
    ];
    expect(newestOfAll(everyTool(), BEFORE_FB_147)).toEqual({ stage: 'TOOL-1', words });
    expect(newestOfAll(beforeW6(), BEFORE_FB_147)).toEqual({ stage: 'TOOL-1', words });
  });

  it('W6.0b: before TOOL-1, lk_draft is the newest tool, for a connection shown it', () => {
    expect(newestOfAll(everyTool(), BEFORE_TOOL_1)).toEqual({ stage: 'W6.0b', words: ['lk_draft'] });
  });

  // FB-145 came between W6.0 and W6.0b: its option of wiki_type is the newest to a connection not shown lk_draft.
  it('FB-145: wiki_type enrichAgain is the newest option; before it, W6.0’s lk_read for a connection shown it', () => {
    expect(newestOfAll(beforeW6b(), BEFORE_TOOL_1)).toEqual({
      stage: 'FB-145',
      words: ['wiki_type enrichAgain (every finished page of the type enriched again)'],
    });
    const beforeFb145 = BEFORE_TOOL_1.filter((o) => o.stage !== 'FB-145');
    expect(newestOfAll(beforeW6b(), beforeFb145)).toEqual({ stage: 'W6.0', words: ['lk_read'] });
  });

  it('E-24 announces options only for visible tools and keeps earlier stages discoverable', () => {
    // Before TOOL-1, every connection is told of FB-145's option, whether shown lk_read or not.
    expect(newestOfAll(beforeW6(), BEFORE_TOOL_1)).toEqual({
      stage: 'FB-145',
      words: ['wiki_type enrichAgain (every finished page of the type enriched again)'],
    });
    const beforeFb145 = BEFORE_TOOL_1.filter((o) => o.stage !== 'FB-145');
    // Before it, a connection not shown lk_read (every profile but those LK_READ_PROFILES names) is told of FB-133's.
    expect(newestOfAll(beforeW6(), beforeFb145)).toEqual({
      stage: 'FB-133',
      words: ['wiki_rename correction (a name corrected in place)'],
    });
    const beforeCorrection = beforeFb145.filter((o) => o.stage !== 'FB-133');
    expect(newestOfAll(beforeW6(), beforeCorrection)).toEqual({
      stage: 'FB-134',
      words: ['wiki_sweep handed (a lost handout listed again)'],
    });
    const beforeHanded = beforeCorrection.filter((o) => o.stage !== 'FB-134');
    expect(newestOfAll(beforeW6(), beforeHanded)).toEqual({
      stage: 'FB-140',
      words: ['wiki_delete images, into the bin with the owner’s words'],
    });
    const beforeBin = beforeHanded.filter((o) => o.stage !== 'FB-140');
    expect(newestOfAll(beforeW6(), beforeBin)).toEqual({
      stage: 'FB-122',
      words: ['wiki_enrichment recover'],
    });
    const beforeRecover = beforeBin.filter((o) => o.stage !== 'FB-122');
    expect(newestOfAll(beforeW6(), beforeRecover)).toEqual({
      stage: 'Enrichment checks',
      words: ['wiki_enrichment checks and resolve'],
    });
    const beforeChecks = beforeRecover.filter((o) => o.stage !== 'Enrichment checks');
    expect(newestOfAll(beforeW6(), beforeChecks)).toEqual({
      stage: 'FB-111',
      words: ['wiki_enrichment release with reason'],
    });
    const beforeRelease = beforeChecks.filter((o) => o.stage !== 'FB-111');
    expect(newestOfAll(beforeW6(), beforeRelease)).toEqual({
      stage: 'Map places',
      words: ['wiki_map places and start with places', 'wiki_create places for maps'],
    });
    const beforePlaces = beforeRelease.filter((o) => o.stage !== 'Map places');
    expect(newestOfAll(beforeW6(), beforePlaces)).toEqual({
      stage: 'FB-107',
      words: ['wiki_map start with image and optional place', 'wiki_create image and place for maps'],
    });
    const beforeMapStart = beforePlaces.filter((o) => o.stage !== 'FB-107');
    expect(newestOfAll(beforeW6(), beforeMapStart)).toEqual({
      stage: 'ADR 0160',
      words: ['wiki_enrichment'],
    });
    const tools = beforeEnrichment();
    expect(newestOfAll(tools, beforeMapStart)?.stage).toBe('December review');
    expect(newestOfAll(tools, beforeMapStart)?.words.join(' ')).toMatch(
      /showGaps.*related.*includeLives.*answerVersion.*revisionAfter.*undatedAfter.*tags.*add_tag/,
    );
    expect(newestOfAll([tool('wiki_search')])?.words).toEqual([
      'wiki_search continuation, missing with showGaps, tag and tags',
    ]);
    expect(newestOfAll([tool('wiki_feedback')])?.stage).toBe('ADR 0155');
    const earlier = beforeMapStart.filter((o) => o.stage !== 'December review');
    expect(newestOfAll(tools, earlier)?.stage).toBe('ADR 0156');
    expect(newestOfAll([tool('wiki_workstream')], earlier)?.words[0]).toContain('retire');
  });
  it('E-24 schema change: should a new action or filter be announced in LATER_OPTIONS?', () => {
    const inputs = everyTool()
      .map((t) => {
        const schema = z.toJSONSchema(t.inputSchema, { io: 'input', unrepresentable: 'any' });
        const fields = schema.properties ?? {};
        return [t.name, Object.keys(fields).sort().join(' '), JSON.stringify(fields.action)].join(' ');
      })
      .sort();
    expect(inputs).toMatchInlineSnapshot(`
      [
        "bridge_errors_recent grouped limit project sinceMinutes ",
        "bridge_info project ",
        "bridge_job_status jobId project wait_seconds ",
        "calendar_date date detail endMinutes kcy minutes project ",
        "list_projects  ",
        "lk_draft action aliases blocks edits name page project tab tabs tags version {"type":"string","enum":["list","read","create","update","write","edit","add_tab","rename_tab","order_tabs","delete_tab","delete"]}",
        "lk_read depth form limit offset page pages project query tab under ",
        "wiki_as_of date entity includeFalse project ",
        "wiki_ask about context point project question revision sides ",
        "wiki_chapter_check chapter continuity number project story ",
        "wiki_chapter_context chapter continuity date number project story ",
        "wiki_chapter_insert act at continuity project story summary title ",
        "wiki_chapter_move act continuity from project story summary to ",
        "wiki_chapter_plan act continuity gate markdown number plannedDate pov project questions status story summary title ",
        "wiki_chapter_save act chapter charactersPresent continuity inWorldDate locations markdown number overrideGate place pov project status story summary title ",
        "wiki_collection action add asOf collection delete description entity list offset project query remove summary title version {"type":"string","enum":["list","read","make","change"]}",
        "wiki_create description distinct documents facts image name nameFrom names person place places project revision summary type workstream ",
        "wiki_delete document documentName entity factsTo images ownerWords plainText preview project redirect revision summary ",
        "wiki_edit after allowTypeChange before block description document documentOrder entity markdown names project revision section summary tags workstream ",
        "wiki_enrichment action entity handout limit neighbour note outcome project reason retry revisions type workstream {"type":"string","enum":["next","record","release","status","checks","resolve","recover"]}",
        "wiki_entity asOf entity life lifeFrom project questions ",
        "wiki_feedback action canon confidence did differentFrom entry expected fixedIn happened item items kind limit of offset open ownerWords project severity status text title tool workaround workstream {"type":"string","enum":["report","note","status","edit","list","read"]}",
        "wiki_findings action entity finding group kind limit offset project reason revision revisions state {"description":"list (the default) or resolve (a sweep, same_event or loose_end finding).","type":"string","enum":["list","resolve"]}",
        "wiki_guide page project topic type ",
        "wiki_image asOf batch cursor entity file import limit prepare project queue retired unreviewed ",
        "wiki_impact depth item limit project ",
        "wiki_map action asOf at certainty end entity feature from group image map meaning name offset path place places project start summary to type version {"type":"string","enum":["start","places","read","where","at","held","distance","link","date","rename"]}",
        "wiki_merge allowTypeChange as from into preview project revision summary workstream ",
        "wiki_open_questions action answerVersion answeredBefore answeredFrom carryOut connection direction entity includeLives limit offset outcome project question reason revisions sort state text workstream {"description":"list (the default), or mark an answer.","type":"string","enum":["list","mark"]}",
        "wiki_promote_from_chapter chapter continuity items names number ownerAsked project story ",
        "wiki_read block document documentName from fromChar fromRow maxChars project section ",
        "wiki_rehome document facts project revision summary to workstream ",
        "wiki_rename correction document entity from name nameKind project retrospective revision summary workstream ",
        "wiki_revert project revision summary together ",
        "wiki_revision action index markdown names operations project revision summary takeOver workstream {"type":"string","enum":["open","add","remove","replace","preview","apply","abandon","show"]}",
        "wiki_ruling decidedOn project revision scope summary supersedes words ",
        "wiki_search after continuation limit missing offset project showGaps stubs tag tags text type ",
        "wiki_set_facts entity facts project revision summary workstream ",
        "wiki_story continuity project story ",
        "wiki_story_create acts continuity newContinuity principal project span summary title ",
        "wiki_sweep action different entity left limit note outcome project questions revisions run sameAs {"type":"string","enum":["next","handed","record","summary"]}",
        "wiki_timeline action all asOf clearRange collection description entities fields from limit offset ownerWords project summary timeline title to undatedAfter version {"type":"string","enum":["read","list","save","change","delete"]}",
        "wiki_type change enrichAgain ownerWords preview project revision settles summary ",
        "wiki_why fact project ",
        "wiki_workstream action decision decisionId limit offset project revisionAfter state summary title workstream {"type":"string","enum":["list","open","decide","retire","show","close","reopen"]}",
      ]
    `);
  });
  it('earlier stages: FB-072’s; before them W5b.3’s, W5c.2’s maps, W5b.2’s, W5b.1’s timelines, W5a.3’s, W4f’s, W5a’s, W4e’s, W4d’s, W4c’s and W4b’s', () => {
    // FB-072 (ADR 0149): wiki_image's file, prepare and upload.
    expect(
      newestOfAll(
        beforeEnrichment(),
        LATER_OPTIONS.filter((o) => stageIndex(o.stage) <= stageIndex('FB-072')),
      ),
    ).toEqual({
      stage: 'FB-072',
      words: ['wiki_image’s file (ChatGPT’s attachment), prepare and import’s upload; either may be a ZIP'],
    });
    const lo = LATER_OPTIONS.filter((o) => stageIndex(o.stage) < stageIndex('FB-072'));
    // W5b.3 (ADR 0144): occasions listed apart, and the queue of answers to carry out with its mark.
    expect(newestOfAll(beforeEnrichment(), lo)).toEqual({
      stage: 'W5b.3',
      words: [
        'wiki_findings’ group (same_event pairs or occasions) and an occasion’s resolve',
        'wiki_open_questions’ to_carry_out queue (answeredBefore) and mark',
      ],
    });
    // W5c.2 (ADR 0143): maps for agents, maps in documents, the map finding and the guide's topic maps.
    expect(
      newestOfAll(
        beforeEnrichment(),
        lo.filter((o) => o.stage !== 'W5b.3'),
      ),
    ).toEqual({
      stage: 'W5c.2',
      words: [
        'wiki_map',
        'wiki_edit’s map block (::map {…})',
        'wiki_findings’s kind map',
        'wiki_guide’s topic maps',
      ],
    });
    // W5b.2 (ADR 0141): the timeline block, resolving a likely duplicate pair as different events, and its topic.
    expect(
      newestOfAll(
        beforeW5c2(),
        lo.filter((o) => o.stage !== 'W5c.2' && o.stage !== 'W5b.3'),
      ),
    ).toEqual({
      stage: 'W5b.2',
      words: [
        'wiki_edit’s timeline block (::timeline {…})',
        'wiki_findings’ resolve of a same_event pair (“different events: …”)',
        'wiki_guide’s topic same-event',
      ],
    });
    // W5b.1 (ADR 0140): the timeline tool and the guide's topic timelines.
    expect(
      newestOfAll(
        beforeW5c2(),
        lo.filter((o) => o.stage !== 'W5b.2' && o.stage !== 'W5c.2' && o.stage !== 'W5b.3'),
      ),
    ).toEqual({
      stage: 'W5b.1',
      words: ['wiki_timeline', 'wiki_guide’s topic timelines'],
    });
    // W5a.3 (ADR 0139): agents import art, place it by its uid, and the guide's topic art.
    expect(
      newestOfAll(
        beforeW5b(),
        lo.filter(
          (o) => o.stage !== 'W5b.1' && o.stage !== 'W5b.2' && o.stage !== 'W5c.2' && o.stage !== 'W5b.3',
        ),
      ),
    ).toEqual({
      stage: 'W5a.3',
      words: [
        'wiki_image’s import (base64, a data: URI or an https url; name, credit, depicts, outfit, period, alsoHeld)',
        'wiki_edit’s image by its uid (![caption](e_…))',
        'wiki_guide’s topic art',
      ],
    });
    // W4f (ADR 0135): type changes on the owner's instruction, the feedback log's owner statuses and edit, and the
    // types topic for one type.
    expect(
      newestOfAll(
        beforeW5b(),
        lo.filter(
          (o) =>
            o.stage !== 'W5a.3' &&
            o.stage !== 'W5b.1' &&
            o.stage !== 'W5b.2' &&
            o.stage !== 'W5c.2' &&
            o.stage !== 'W5b.3',
        ),
      ),
    ).toEqual({
      stage: 'W4f',
      words: [
        'wiki_type',
        'wiki_feedback’s owner statuses and edit (with the owner’s words)',
        'wiki_guide’s topic types for one type',
      ],
    });
    // W5a (ADR 0133): the gallery's queues and dates, its guide topic, the type listing and the image operations.
    expect(
      newestOfAll(
        beforeW4f(),
        lo.filter(
          (o) =>
            o.stage !== 'W4f' &&
            o.stage !== 'W5a.3' &&
            o.stage !== 'W5b.1' &&
            o.stage !== 'W5b.2' &&
            o.stage !== 'W5c.2' &&
            o.stage !== 'W5b.3',
        ),
      ),
    ).toEqual({
      stage: 'W5a',
      words: [
        'wiki_image’s queue (unidentified, unreviewed) and batch',
        'wiki_image’s asOf',
        'wiki_guide’s topic gallery',
        'wiki_search’s type (every entity of a type, paged)',
        'the image note and link operations (add_image_note, link_images, …)',
        'wiki_workstream’s close and reopen',
      ],
    });
    // W4e (ADR 0132): wiki_delete retires a document.
    expect(
      newestOfAll(
        beforeW4f(),
        lo.filter(
          (o) =>
            o.stage !== 'W5a' &&
            o.stage !== 'W4f' &&
            o.stage !== 'W5a.3' &&
            o.stage !== 'W5b.1' &&
            o.stage !== 'W5b.2' &&
            o.stage !== 'W5c.2' &&
            o.stage !== 'W5b.3',
        ),
      ),
    ).toEqual({
      stage: 'W4e',
      words: ['wiki_delete’s document (retiring a document)'],
    });
    const newestOf = (tools: Parameters<typeof newestOfAll>[0]) =>
      newestOfAll(
        tools,
        lo.filter(
          (o) =>
            o.stage !== 'W4e' &&
            o.stage !== 'W5a' &&
            o.stage !== 'W4f' &&
            o.stage !== 'W5a.3' &&
            o.stage !== 'W5b.1' &&
            o.stage !== 'W5b.2' &&
            o.stage !== 'W5c.2' &&
            o.stage !== 'W5b.3',
        ),
      );
    // W4d (ADRs 0130, 0131): the feedback log's tool, a retrospective rename and the guide's topic types.
    expect(newestOf(beforeW4f())).toEqual({
      stage: 'W4d',
      words: ['wiki_feedback', 'wiki_rename’s retrospective', 'wiki_guide’s topic types'],
    });
    const beforeW4d = (t: { name: string }) =>
      !['wiki_feedback', 'wiki_rename', 'wiki_guide'].includes(t.name);
    expect(newestOf(beforeW4f().filter(beforeW4d))).toEqual({ stage: 'W4c', words: ['wiki_collection'] });
    // W4b's: the fiction tools, the sweep, the image tool and one option.
    expect(newestOf(beforeW4f().filter((t) => beforeW4d(t) && t.name !== 'wiki_collection'))).toEqual({
      stage: 'W4b',
      words: [
        'wiki_chapter_check',
        'wiki_chapter_context',
        'wiki_chapter_insert',
        'wiki_chapter_move',
        'wiki_chapter_plan',
        'wiki_chapter_save',
        'wiki_image',
        'wiki_promote_from_chapter',
        'wiki_story',
        'wiki_story_create',
        'wiki_sweep',
        'wiki_ask’s about a document (a chapter plan’s Question Gate)',
      ],
    });
    // W3b's, among the tools W3b knew.
    expect(
      newestOf(
        beforeW4f().filter(
          (t) =>
            beforeW4d(t) &&
            !/^wiki_(story|chapter|promote|sweep|image|collection)/.test(t.name) &&
            t.name !== 'wiki_ask',
        ),
      ),
    ).toEqual({
      stage: 'W3b',
      words: [
        'wiki_delete',
        'wiki_findings',
        'wiki_merge’s as: "documents" (fold-in)',
        'wiki_revert’s together',
        'wiki_revision’s remove and replace',
      ],
    });
    // A connection shown no wiki tools is told of the newest it has.
    const noWiki = beforeW4f().filter((t) => !t.name.startsWith('wiki_'));
    expect(newestOf(noWiki)?.stage).toBe('v2 D1'); // calendar_date (W7a.2: the later bridge tools are withdrawn)
    // Retired names are never listed, so they never count.
    expect(newestOf([{ name: 'wiki_delete', retired: true }])).toBeNull();
  });
});

describe('what bridge_info can know about the tool list', () => {
  it('names the newest tools and options the connection is shown, with their stage', () => {
    // wiki_delete left out: its document option (W4e) would be the newest; wiki_findings too, for its group and an
    // occasion's resolve (W5b.3, after its kind map of W5c.2 and its W5b.2 resolve).
    expect(toolsVersionOf(['wiki_findings', 'search'].map(tool), '1.0.0')).toMatchObject({
      newest: ['wiki_findings’ group (same_event pairs or occasions) and an occasion’s resolve'],
      newestStage: 'W5b.3',
    });
    // TOOL-1: wiki_merge's newest option is now TOOL-1's preview, so W3b's option is shown here by wiki_revert alone.
    const v = toolsVersionOf(['wiki_revert', 'search'].map(tool), '1.0.0');
    expect(v.newest).toEqual(['wiki_revert’s together']);
    expect(v.newestStage).toBe('W3b');
    const r = versionReport(v, v.id);
    expect(r).toMatchObject({
      lastFetched: v.id,
      lastFetchedIsCurrent: true,
      newest: v.newest,
      newestStage: 'W3b',
    });
    expect(r.knows).toMatch(/the list this connection last fetched/);
    expect(r.note).toMatch(
      /The newest tools and options \(W3b\) are wiki_revert’s together: if your tool list lacks any of them, it is older\./,
    );
  });

  it('a connection shown only older tools is told of the newest it has; one shown no known tool, of none', () => {
    expect(toolsVersionOf([tool('list_projects')], '1.0.0')).toMatchObject({
      newest: ['list_projects'],
      newestStage: 'v2 A1',
    });
    const v = toolsVersionOf([tool('not_a_tool')], '1.0.0');
    expect(v.newest).toBeUndefined();
    expect(versionReport(v, null)).not.toHaveProperty('newest');
  });
});
