/**
 * v3 F7b (ADR 0071, D7): the bridge guide's "Seeing character art", one row for it in "How to decide" and nothing
 * more, and the tool's description stating its cost in the owner's words.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { COST_LINE } from '../../src/art/view/get-art.js';

const guide = readFileSync(new URL('../../docs/bridge-guide.md', import.meta.url), 'utf8');
const section = guide.slice(guide.indexOf('### Seeing character art'), guide.indexOf('### Arkona appraisal'));
const decide = guide.slice(guide.indexOf('## How to decide'), guide.indexOf('\n## Find and read a page'));

describe('D7: Seeing character art', () => {
  it('says when to call it, that it is literal and the authority governs, how to view links, and never to substitute', () => {
    expect(section).toMatch(
      /Before you describe, draw on or write about a character's appearance, call `arkona_get_art`/,
    );
    expect(section).toMatch(/literal visual reference/);
    expect(section).toMatch(/The authority text governs/);
    // R4 B2: the owner's order of routes: the inline images first; a stale chat or connector, refreshed by the person;
    // browsing the urls a last resort, which ChatGPT's browser cannot do; never a description of an unseen image.
    expect(section).toMatch(/How to see it: the inline images first/);
    expect(section).toMatch(
      /most likely cause is a stale chat or connector:\s+tell the person to refresh or reconnect/,
    );
    expect(section).toMatch(/\*\*web browsing tool\*\* is a \*\*last resort\*\*, never with code/);
    expect(section).toMatch(/ChatGPT's browser cannot open these urls/);
    expect(section).toMatch(/Never describe a character from an image you could not see/);
    expect(section).toMatch(/never use an image found elsewhere \(a web or image search/);
    expect(section).toMatch(/say that you could not see the art/);
  });
  it('"How to decide" has one row for it, and names it nowhere else', () => {
    expect(decide.match(/arkona_get_art/g)).toHaveLength(1);
    expect(decide).toMatch(/^\| See a character's art .*`arkona_get_art` \(the inline images first\).*\|$/m);
  });
  it('the description’s cost line is the owner’s sentence', () => {
    expect(COST_LINE).toBe('Cost: none for links; 1 read per image downloaded for inline (cached).');
  });
});
