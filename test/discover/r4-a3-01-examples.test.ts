/**
 * R4 A3-01: every JSON example in a tool description is a call an agent can copy. It parses through its tool's own input
 * schema, and no key of it is silently stripped (the schemas strip unknown keys, so `subfolders` at the top level of
 * upload_image's example used to vanish and misfile the image).
 *
 * W7a.2 (ADR 0145): the tools whose descriptions had examples (upload_image, arkona_create_owner, get_resource,
 * set_facts and the rest) are withdrawn, so this now checks all 43 tools an agent sees, and the reader of examples is
 * checked on its own so the rule still holds for the next example a description gains.
 */
import { describe, expect, it } from 'vitest';
import { DEFAULT_TOOLS_SETTINGS } from '../../src/config/index.js';
import { createBridgeTools } from '../../src/mcp/tools/index.js';
import type { ToolDeps } from '../../src/mcp/tools/index.js';
import { toolsOf } from '../wiki/w5a-tools.js';

const tools = [
  ...createBridgeTools({ settings: DEFAULT_TOOLS_SETTINGS } as unknown as ToolDeps, { wiki: () => null }),
  ...toolsOf(null as never).values(),
];

/** The balanced `{ … }` that starts at `from` (strings and escapes respected), or null. */
function objectAt(text: string, from: number): string | null {
  let depth = 0;
  let inString = false;
  for (let i = from; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      if (c === '\\') i++;
      else if (c === '"') inString = false;
    } else if (c === '"') inString = true;
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return text.slice(from, i + 1);
  }
  return null;
}

/** Every JSON object that follows "Example:" in a description, and an alternative given after it ("… or { … }"). */
function examplesOf(
  description: string,
): { readonly raw: string; readonly value?: unknown; readonly error?: string }[] {
  const out: { raw: string; value?: unknown; error?: string }[] = [];
  for (const m of description.matchAll(/\bExamples?:\s*(?=\{)/g)) {
    let at = m.index + m[0].length;
    for (;;) {
      const raw = objectAt(description, at);
      if (raw === null) break;
      try {
        out.push({ raw, value: JSON.parse(raw) as unknown });
      } catch (e) {
        out.push({ raw, error: e instanceof Error ? e.message : String(e) });
      }
      const next = /^\s+or\s+(?=\{)/.exec(description.slice(at + raw.length));
      if (!next) break;
      at += raw.length + next[0].length;
    }
  }
  return out;
}

/** The paths of keys in `input` that `output` lacks (a key the schema stripped). */
function stripped(input: unknown, output: unknown, path = ''): string[] {
  if (Array.isArray(input))
    return Array.isArray(output) ? input.flatMap((v, i) => stripped(v, output[i], `${path}[${i}]`)) : [];
  if (typeof input !== 'object' || input === null) return [];
  if (typeof output !== 'object' || output === null) return [];
  const o = output as Record<string, unknown>;
  return Object.entries(input as Record<string, unknown>).flatMap(([k, v]) =>
    k in o ? stripped(v, o[k], `${path}.${k}`) : [`${path}.${k}`],
  );
}

describe('the JSON examples in tool descriptions (R4 A3-01)', () => {
  const withExamples = tools
    .map((t) => ({ t, examples: examplesOf(t.description) }))
    .filter((x) => x.examples.length > 0);

  it('covers the 43 tools, and reads an example and its alternative as an agent would', () => {
    expect(tools).toHaveLength(43);
    const read = examplesOf(
      'Pass a page. Example: {"page":"Asagiri Miyabi","detail":{"depth":2}} or {"page":"Ilsari"}. Example: {not json}',
    );
    expect(read.map((x) => x.value ?? x.error !== undefined)).toEqual([
      { page: 'Asagiri Miyabi', detail: { depth: 2 } },
      { page: 'Ilsari' },
      true,
    ]);
  });

  it('every one is JSON', () => {
    for (const { t, examples } of withExamples)
      for (const [i, ex] of examples.entries())
        expect(ex.error, `${t.name} example ${i + 1}: ${ex.raw.slice(0, 120)}`).toBeUndefined();
  });

  it('each parses through its tool’s schema with no key stripped', () => {
    for (const { t, examples } of withExamples) {
      for (const [i, { value: ex }] of examples.entries()) {
        if (ex === undefined) continue; // not JSON: the test above fails it
        const r = t.inputSchema.safeParse(ex);
        expect(r.success, `${t.name} example ${i + 1}: ${JSON.stringify(r.error?.issues ?? null)}`).toBe(
          true,
        );
        expect(stripped(ex, r.data), `${t.name} example ${i + 1}`).toEqual([]);
      }
    }
  });
});
