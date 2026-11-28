/**
 * R4 A2-03 (v3 F12, ADR 0081 D1 and D4): at scope write an agent's canon and lifecycle changes, its deletes and the
 * pack tools run directly (on the owner's Review page, with Revert); only scope propose makes them proposals. No tool
 * description, schema description or refusal hint says otherwise: the phrases the review found are gone, and the texts
 * it named say what happens at each scope.
 */
import { describe, expect, it } from 'vitest';
import * as z from 'zod';
import { DEFAULT_TOOLS_SETTINGS } from '../../src/config/index.js';
import { createBridgeTools } from '../../src/mcp/tools/index.js';
import type { ToolDeps } from '../../src/mcp/tools/index.js';
import { ARKONA_RENAME_HINT } from '../../src/packs/rename/guard.js';
import { ARKONA_SPLIT_HINT } from '../../src/packs/split/guard.js';

const tools = createBridgeTools({ settings: DEFAULT_TOOLS_SETTINGS } as unknown as ToolDeps, {
  exposePerOpTools: false,
});
/** A tool's description and every description in its input schema. */
const textOf = (name: string): string => {
  const t = tools.find((x) => x.name === name);
  if (!t) throw new Error(`no tool ${name}`);
  return `${t.description}\n${JSON.stringify(z.toJSONSchema(t.inputSchema))}`;
};

/** What the review found false at scope write (canon or lifecycle called a proposal there, the removed switches). */
const FALSE_AT_WRITE: readonly RegExp[] = [
  /whatever (your|the caller’s|the agent’s) scope/i,
  /canon still a canonical proposal/,
  /which has its own switch/,
  /If the owner sets it to follow the scope/,
  /in one approval/,
  /a separate (canonical )?proposal/,
  /as ONE (canonical )?proposal the owner approves/,
  /is one canonical proposal/,
  /\(a canonical proposal\)/,
  /, as one proposal\)/,
  /the restore is a proposal only the owner can accept as canon/,
  /or when it touches protected canon, it becomes a proposal/,
  /a job the owner approved \(a proposal, a rename\)/,
  // R4 A2-06: the consistency pick runs at once, as one job the owner confirms.
  /“Pick the right value”\), which becomes (ONE|one) proposal/,
];

describe('the wording of canon and lifecycle at scope write (R4 A2-03)', () => {
  it('no tool description or schema description says canon or lifecycle at scope write is a proposal', () => {
    for (const t of tools) {
      const text = textOf(t.name);
      for (const re of FALSE_AT_WRITE) expect(text, `${t.name}: ${String(re)}`).not.toMatch(re);
    }
  });

  it('nor do the rename and split hints', () => {
    for (const hint of [ARKONA_RENAME_HINT, ARKONA_SPLIT_HINT]) {
      for (const re of FALSE_AT_WRITE) expect(hint, String(re)).not.toMatch(re);
      expect(hint).toMatch(
        /direct at scope write \(on the owner’s Review page, with Revert; only when the owner asked for it in this conversation\)/,
      );
    }
  });

  it('the texts the review named say what happens at each scope', () => {
    const both = /direct at scope write[^.]*?, a proposal at scope propose/;
    expect(textOf('create_many_resources')).toMatch(both);
    expect(textOf('restore_resource')).toMatch(both);
    expect(textOf('lk_api_write')).toMatch(/at scope write it is direct, protected canon included/);
    for (const name of ['archive_page', 'unarchive_page', 'move_to_working', 'promote_page'])
      expect(textOf(name), name).toMatch(/as ONE job \(ONE proposal at scope propose\), kept together/);
    expect(textOf('create_character')).toMatch(
      /promotes the whole set as ONE job \(ONE proposal at scope propose\)/,
    );
    expect(textOf('arkona_create_character')).toMatch(
      /authoritative: canon \(direct at scope write, only when the owner asked for it in this conversation; a canonical proposal at scope propose\)/,
    );
    expect(textOf('arkona_create_relationship')).toMatch(
      /a canon character’s is canon: direct at scope write, only when the owner asked for it in this conversation; a canonical proposal at scope propose/,
    );
    expect(textOf('arkona_rename')).toMatch(
      /as ONE job of items \(at scope propose ONE canonical proposal the owner approves whole or item by item\)/,
    );
    // The split retires its source with no second approval.
    expect(textOf('arkona_split_owner')).toMatch(
      /the source is archived \(archive_page’s own plan\) with no second approval/,
    );
    expect(textOf('arkona_split_owner')).toMatch(
      /Archive the source once phase 1 has verified, with no second approval/,
    );
    // An agent resumes its own direct jobs, a rename it made at scope write included.
    expect(textOf('bridge_job_resume')).toMatch(/a package or a rename you made at scope write included/);
  });
});
