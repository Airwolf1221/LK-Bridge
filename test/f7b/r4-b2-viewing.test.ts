/**
 * R4 B2: the routes to see a character's art, in the owner's order, in what an agent reads with the art: every result's
 * `howToView` and `arkona_get_art`'s description. The inline images first; if the agent cannot see them, the likely
 * cause is a stale chat or connector, which the person refreshes or reconnects; browsing the urls is a last resort, and
 * ChatGPT's browser cannot open them; never a description of a character from an image the agent could not see.
 */
import { describe, expect, it } from 'vitest';
import { HOW_TO_VIEW } from '../../src/art/view/get-art.js';
import { DEFAULT_TOOLS_SETTINGS } from '../../src/config/index.js';
import { createBridgeTools, type ToolDeps } from '../../src/mcp/tools/index.js';

/** The four points, each found after the one before. */
function inOrder(text: string): void {
  const points = [
    /inline images first/,
    /stale chat or connector: ask the person to refresh or reconnect the bridge’s connector/,
    /web browsing tool is a last resort/,
    /ChatGPT’s browser cannot open these urls/,
    /Never describe a character from an image you could not see/,
  ];
  let at = 0;
  for (const p of points) {
    const m = p.exec(text.slice(at));
    expect(m, `${String(p)} after character ${at}`).not.toBeNull();
    at += m!.index + m![0].length;
  }
}

describe('seeing character art: the owner’s order of routes (R4 B2)', () => {
  it('every result’s howToView gives them in order', () => {
    inOrder(HOW_TO_VIEW);
    expect(HOW_TO_VIEW).not.toMatch(/^Open each url with your web browsing tool/);
  });

  it('arkona_get_art’s description gives them in order', () => {
    const tool = createBridgeTools({ settings: DEFAULT_TOOLS_SETTINGS } as unknown as ToolDeps, {
      exposePerOpTools: false,
    }).find((t) => t.name === 'arkona_get_art')!;
    inOrder(tool.description);
    expect(tool.description).toMatch(
      /never substitute an image found elsewhere: say you could not see the art/,
    );
  });
});
