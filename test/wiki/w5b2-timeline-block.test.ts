/* eslint-disable @typescript-eslint/no-unsafe-member-access -- tool JSON */
/**
 * W5b.2 (ADR 0141): the timeline block in documents. A saved timeline by uid, or the block's own lanes and range, with
 * a caption: written in annotated Markdown on a line of its own and read back losslessly (names and dates in words both
 * ways); through the schema and back; a uid that is not a saved timeline refused (`INVALID`); a deleted timeline shown
 * as no longer in the wiki and the block kept; reverted exactly. Fixtures only.
 */
import { describe, expect, it } from 'vitest';
import { blockContentSchema, type BlockContent } from '../../src/wiki/content.js';
import { blockMarkdown } from '../../src/wiki/markdown.js';
import { renderDocument } from '../../src/wiki/render.js';
import { blocksToDoc, docToBlocks, docToHtml } from '../../src/wiki/schema.js';
import { deleteTimeline, makeTimeline } from '../../src/wiki/timelines.js';
import { freshWiki, WIKI } from './helpers.js';
import { buildTimelineWorld } from './w5b1-timeline-world.js';
import { call, toolsOf } from './w5a-tools.js';
import { WIKI_GUIDE } from '../../src/mcp/tools/wiki-write.js';

function world() {
  const svc = freshWiki(61);
  const w = buildTimelineWorld(svc, WIKI);
  const saved = makeTimeline(svc, WIKI, {
    title: 'The Ford',
    lanes: [{ kind: 'entity', entity: w.kael }],
    from: '5A 800',
    to: '5A 900',
  });
  return { svc, w, tools: toolsOf(svc), saved: saved.timeline!.uid };
}

const blocksOf = (svc: ReturnType<typeof world>['svc'], doc: string) =>
  svc.db
    .prepare<[string], { uid: string; content: string; version: number }>(
      `SELECT b.uid, b.content, b.version FROM blocks b JOIN documents d ON d.id = b.document_id
        WHERE d.uid = ? AND b.deleted = 0 ORDER BY b.position`,
    )
    .all(doc)
    .map((b) => ({ uid: b.uid, version: b.version, content: JSON.parse(b.content) as BlockContent }));

async function placed(x: ReturnType<typeof world>, markdown: string) {
  const doc = x.w.biography;
  const last = blocksOf(x.svc, doc).pop()!.uid;
  const r = await call(x.tools, 'wiki_edit', { document: doc, after: last, markdown });
  return { r, doc, block: blocksOf(x.svc, doc).pop()! };
}

describe('the timeline block', () => {
  it('places a saved timeline by uid, and reads it back the same in Markdown and through the schema', async () => {
    const x = world();
    const { r, doc, block } = await placed(
      x,
      `::timeline {"timeline":"${x.saved}","caption":"Kael at the Ford"}`,
    );
    expect(r.isError, JSON.stringify(r.body)).toBe(false);
    expect(block.content).toEqual({ type: 'timeline', timeline: x.saved, caption: 'Kael at the Ford' });
    const md = (await call(x.tools, 'wiki_read', { document: doc })).body.markdown as string;
    expect(md).toContain(`::timeline {"timeline":"${x.saved}","caption":"Kael at the Ford"}`);
    // The schema and back.
    expect(docToBlocks(blocksToDoc([block]))[0]!.content).toEqual(block.content);
    // Sent back unchanged: nothing changes.
    const again = await call(x.tools, 'wiki_edit', {
      document: doc,
      block: block.uid,
      markdown: md.split('\n\n').pop(),
    });
    expect(again.isError, JSON.stringify(again.body)).toBe(false);
    expect(blocksOf(x.svc, doc).pop()!.version).toBe(block.version);
  });

  it('keeps its own lanes and range: entities by name and dates in words, stored as uids and calendar dates', async () => {
    const x = world();
    const { r, doc, block } = await placed(
      x,
      '::timeline {"lanes":["e:Kael Dorn","all:type=person"],"from":"5A 820","to":"5A 850","caption":"Twenty years"}',
    );
    expect(r.isError, JSON.stringify(r.body)).toBe(false);
    expect(block.content).toMatchObject({
      type: 'timeline',
      lanes: [
        { kind: 'entity', entity: x.w.kael },
        { kind: 'all', type: 'person' },
      ],
      from: { kind: 'year' },
      to: { kind: 'year' },
      caption: 'Twenty years',
    });
    expect(blockContentSchema.parse(block.content)).toEqual(block.content);
    const md = blockMarkdown(block, x.svc.markdownContext(WIKI));
    expect(md.exact).toBe(true);
    expect(md.markdown).toContain(
      '::timeline {"lanes":["e:Kael Dorn","all:type=person"],"from":"5A 820","to":"5A 850","caption":"Twenty years"}',
    );
    // Sent back unchanged: the same block, not a new version.
    const again = await call(x.tools, 'wiki_edit', { document: doc, markdown: md.markdown });
    expect(again.isError, JSON.stringify(again.body)).toBe(false);
    expect(blocksOf(x.svc, doc).pop()!.version).toBe(block.version);
    // Drawn in the HTML: the lanes as address parameters, the range in words, and where Timelines opens it.
    const html = renderDocument(x.svc, WIKI, doc).html;
    expect(html).toContain(`data-lanes="[&quot;e:${x.w.kael}&quot;,&quot;all:type=person&quot;]"`);
    expect(html).toContain('data-from-text="5A 820"');
    expect(html).toContain('data-to-text="5A 850"');
    expect(html).toContain('<figcaption>Twenty years</figcaption>');
  });

  it('refuses a uid that is not a saved timeline, and a lane or a date it cannot read', async () => {
    const x = world();
    const notOne = await placed(x, `::timeline {"timeline":"${x.w.kael}"}`);
    expect(notOne.r).toMatchObject({ isError: true, body: { error: { code: 'INVALID' } } });
    expect(JSON.stringify(notOne.r.body)).toMatch(/is not a saved timeline of this wiki/);
    const missing = await placed(x, '::timeline {"timeline":"tl_0000000000000000"}');
    expect(missing.r).toMatchObject({ isError: true, body: { error: { code: 'INVALID' } } });
    const both = await placed(x, `::timeline {"timeline":"${x.saved}","lanes":["all"]}`);
    expect(both.r).toMatchObject({ isError: true, body: { error: { code: 'INVALID' } } });
    const lane = await placed(x, '::timeline {"lanes":["Kael"]}');
    expect(JSON.stringify(lane.r.body)).toMatch(/is not a lane/);
    const date = await placed(x, '::timeline {"lanes":["all"],"from":"the day the moon fell"}');
    expect(date.r.isError).toBe(true);
    expect(JSON.stringify(date.r.body)).toMatch(/the day the moon fell/);
  });

  it('shows a deleted timeline as no longer in the wiki, keeps the block, and draws it again when the delete is reverted', async () => {
    const x = world();
    const { doc, block } = await placed(x, `::timeline {"timeline":"${x.saved}"}`);
    expect(renderDocument(x.svc, WIKI, doc).html).toContain('data-title="The Ford"');
    const del = deleteTimeline(x.svc, WIKI, { timeline: x.saved, version: 1 });
    const html = renderDocument(x.svc, WIKI, doc).html;
    expect(html).toContain('This timeline is no longer in the wiki');
    expect(blocksOf(x.svc, doc).pop()).toEqual(block);
    x.svc.revert(WIKI, del.revision, { author: 'owner' });
    expect(renderDocument(x.svc, WIKI, doc).html).toContain('data-title="The Ford"');
  });

  it('is reverted exactly, and a paragraph that begins with “::” stays a paragraph', async () => {
    const x = world();
    const before = blocksOf(x.svc, x.w.biography);
    const { r } = await placed(x, '::timeline {"lanes":["all"]}');
    x.svc.revert(WIKI, r.body.revision as string, { author: 'owner' });
    expect(blocksOf(x.svc, x.w.biography)).toEqual(before);
    const para: BlockContent = {
      type: 'paragraph',
      content: [{ type: 'text', text: '::timeline {"lanes":["all"]}' }],
    };
    const md = blockMarkdown({ uid: 'b_0000000000000000', content: para }, x.svc.markdownContext(WIKI));
    expect(md.exact).toBe(true);
    expect(md.markdown).toContain('\\::timeline');
    expect(docToHtml(blocksToDoc([{ uid: 'b_0000000000000001', content: para }]))).toContain('<p');
  });

  it('is shown in the guide’s markdown topic, which stays under 1,600 characters', () => {
    expect(WIKI_GUIDE.markdown).toContain('::timeline {"timeline":"tl_…"');
    expect(WIKI_GUIDE.markdown!.length).toBeLessThan(1600);
    expect(WIKI_GUIDE.timelines).toMatch(/topic markdown/);
    expect(WIKI_GUIDE.timelines!.length).toBeLessThan(1600);
  });
});
