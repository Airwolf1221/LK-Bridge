/* eslint-disable @typescript-eslint/no-unsafe-member-access -- tool results are JSON */
/**
 * R4 B4: narrative signposting. A continuity's Life or Chronology Map is made with `create_resource` under that
 * continuity, with no prefix and no status, from a narrative template (the Story Map's is fine). The narrative tools
 * (`arkona_story_create` and the chapter tools) say so, their refusals point to it, and `create_resource`'s description,
 * its `status` argument and the guide's narrative section say the same; the path itself works.
 */
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getSection } from '../../src/markdown/index.js';
import { NARRATIVE_MAP_HINT, NARRATIVE_NO_LIFECYCLE_MESSAGE } from '../../src/narrative/scope.js';
import { STATUS_DESCRIPTION } from '../../src/mcp/tools/create-support.js';
import { N, narrativeWorld, type NarrativeWorld } from './world.js';

/** What every pointer must say: the tool, the place, no prefix, no status, a narrative template. */
const POINTS = [
  /Life or Chronology Map/,
  /create_resource/,
  /under that continuity|`?parent`? the continuity/,
  /no prefix and no status/,
  /AI Narrative Story Map/,
];
const saysHow = (text: string, what: string, self = false) => {
  // create_resource's own description says "made here", not its own name.
  for (const p of POINTS.filter((x) => !self || String(x) !== '/create_resource/'))
    expect(text, `${what}: ${String(p)}`).toMatch(p);
};

let w: NarrativeWorld;
beforeAll(async () => {
  w = await narrativeWorld();
}, 180_000);
afterAll(async () => w?.close());

describe('how to make a Life or Chronology Map (R4 B4)', () => {
  it('arkona_story_create and every chapter tool say it', () => {
    const tools = w.stack.runtime.tools;
    for (const name of [
      'arkona_story_create',
      'arkona_chapter_plan',
      'arkona_chapter_save',
      'arkona_chapter_insert',
      'arkona_chapter_move',
      'arkona_chapter_context',
      'arkona_chapter_check',
    ]) {
      const t = tools.find((x) => x.name === name);
      expect(t, name).toBeDefined();
      saysHow(t!.description, name);
      expect(t!.description, name).toContain(NARRATIVE_MAP_HINT);
    }
  });

  it('create_resource’s description and its status argument say it; the lifecycle refusal no longer says “a proposal”', () => {
    const t = w.stack.runtime.tools.find((x) => x.name === 'create_resource')!;
    saysHow(t.description, 'create_resource', true);
    expect(t.description).toMatch(/Life or Chronology Map is made here/);
    expect(t.description).toMatch(
      /Under Narratives a page has no prefix and no status \(leave `status` out\)/,
    );
    expect(STATUS_DESCRIPTION).toMatch(/Under Narratives leave it out: narrative pages have no status/);
    expect(NARRATIVE_NO_LIFECYCLE_MESSAGE).toContain(NARRATIVE_MAP_HINT);
    expect(NARRATIVE_NO_LIFECYCLE_MESSAGE).not.toMatch(/as a proposal/);
  });

  it('the refusals point to it: a page directly under Narratives, a status under Narratives, a map asked of a chapter tool', async () => {
    const atRoot = await w.tool('create_resource', {
      name: 'Life Map',
      template: 'AI Narrative Story Map',
      parent: N.narratives,
    });
    expect(atRoot.error?.code).toBe('NARRATIVE_INDEX');
    saysHow(String(atRoot.error?.message), 'NARRATIVE_INDEX');
    const withStatus = await w.tool('create_resource', {
      name: 'Life Map',
      template: 'AI Narrative Story Map',
      parent: N.main,
      status: 'working',
    });
    expect(withStatus.error?.code).toBe('NARRATIVE_NO_LIFECYCLE');
    saysHow(String(withStatus.error?.message), 'NARRATIVE_NO_LIFECYCLE');
    // A chapter tool asked for a continuity's map as if it were a story.
    const plan = await w.tool('arkona_chapter_plan', { story: 'Chronology Map', number: 1 });
    expect(plan.error?.code).toBe('STORY_NOT_FOUND');
    saysHow(String(plan.error?.message), 'STORY_NOT_FOUND');
  });

  it('the path works: create_resource under the continuity, no status, the Story Map template', async () => {
    const r = await w.tool('create_resource', {
      name: 'Chronology Map',
      template: 'AI Narrative Story Map',
      parent: N.main,
    });
    expect(r.status, JSON.stringify(r)).toBe('written');
    const page = w.repo.children(N.main).find((x) => x.name === 'Chronology Map');
    expect(page?.tags).toEqual(['Narrative', 'Chronology Map']);
  });

  it('the guide’s narrative section and its status paragraph say it', () => {
    const guide = readFileSync(new URL('../../docs/bridge-guide.md', import.meta.url), 'utf8');
    const fiction = getSection(guide, 'Arkona fiction').markdown.replace(/\s+/g, ' ');
    expect(fiction).toMatch(/A continuity's Life or Chronology Map\*\* is no story, act, chapter or plan/);
    expect(fiction).toMatch(/`create_resource` under that continuity/);
    expect(fiction).toMatch(/\*\*no prefix and no `status`\*\*/);
    expect(fiction).toMatch(/"AI Narrative Story Map", is fine/);
    expect(guide.replace(/\s+/g, ' ')).toMatch(
      /Every page create outside Narratives takes `status` \(a narrative page has none: leave it out there\)/,
    );
  });
});
