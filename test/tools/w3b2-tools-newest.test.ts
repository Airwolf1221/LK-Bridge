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
import { genericPackTool } from '../../src/mcp/tools/packs.js';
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
import { proposalTools } from '../../src/policy/mcp.js';
import type { ProposalService } from '../../src/policy/proposals.js';

const tool = (name: string) =>
  ({
    name,
    description: name,
    inputSchema: z.object({}),
    handler: () => ({ content: [] }),
  }) as unknown as McpToolProvider;

/** Every tool the bridge can make: its own, the per-operation tools, the wiki's, the proposal tools and a pack's. */
/** Every tool but W5c.2's own (the stages before it). */
const beforeW5c2 = () => everyTool().filter((t) => t.name !== 'wiki_map');
/** Every tool but W5b.1's and later. */
const beforeW5b = () => beforeW5c2().filter((t) => t.name !== 'wiki_timeline');
/** Every tool but W4f's and later (the stages before it). */
const beforeW4f = () => beforeW5b().filter((t) => t.name !== 'wiki_type');

function everyTool(): McpToolProvider[] {
  const deps = { settings: DEFAULT_TOOLS_SETTINGS } as unknown as ToolDeps;
  return [
    ...createBridgeTools(deps, { exposePerOpTools: true }),
    ...wikiTools(deps, () => null),
    ...wikiWriteTools(deps, () => null),
    ...proposalTools({} as ProposalService),
    genericPackTool(deps, 'arkona', 'arkona_', 'create_something'),
  ];
}

describe('the stage each tool arrived in', () => {
  it('every tool the bridge can list has one, of the known stages', () => {
    const tools = everyTool();
    expect(tools.length).toBeGreaterThan(200); // the 89 per-operation tools among them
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

  it('the newest are those of the latest stage: FB-072’s; before them W5b.3’s, W5c.2’s maps, W5b.2’s, W5b.1’s timelines, W5a.3’s, W4f’s, W5a’s, W4e’s, W4d’s, W4c’s and W4b’s', () => {
    // FB-072 (ADR 0149): wiki_image's file, prepare and upload.
    expect(newestOfAll(everyTool())).toEqual({
      stage: 'FB-072',
      words: ['wiki_image’s file (ChatGPT’s attachment), prepare and import’s upload; either may be a ZIP'],
    });
    const lo = LATER_OPTIONS.filter((o) => o.stage !== 'FB-072');
    // W5b.3 (ADR 0144): occasions listed apart, and the queue of answers to carry out with its mark.
    expect(newestOfAll(everyTool(), lo)).toEqual({
      stage: 'W5b.3',
      words: [
        'wiki_findings’ group (same_event pairs or occasions) and an occasion’s resolve',
        'wiki_open_questions’ to_carry_out queue (answeredBefore) and mark',
      ],
    });
    // W5c.2 (ADR 0143): maps for agents, maps in documents, the map finding and the guide's topic maps.
    expect(
      newestOfAll(
        everyTool(),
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
    expect(newestOf(noWiki)?.stage).toBe('I1.2');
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
    const v = toolsVersionOf(['wiki_merge', 'wiki_revert', 'search'].map(tool), '1.0.0');
    expect(v.newest).toEqual(['wiki_merge’s as: "documents" (fold-in)', 'wiki_revert’s together']);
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
      /The newest tools and options \(W3b\) are wiki_merge’s as: .*: if your tool list lacks any of them, it is older\./,
    );
  });

  it('a connection shown only older tools is told of the newest it has; one shown no known tool, of none', () => {
    expect(toolsVersionOf([tool('search')], '1.0.0')).toMatchObject({
      newest: ['search'],
      newestStage: 'v2 B2',
    });
    const v = toolsVersionOf([tool('not_a_tool')], '1.0.0');
    expect(v.newest).toBeUndefined();
    expect(versionReport(v, null)).not.toHaveProperty('newest');
  });
});
