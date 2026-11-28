/**
 * R4 A2-01 (docs/reviews/r4.md): the automation's governance paragraphs say what the bridge does since F12 and the
 * owner's ruling of the F6d follow-up (ADR 0081 amendment 2):
 *
 * - no paragraph the bridge writes, for any code and any setting, holds a wording the once-only amendment replaces, so
 *   a run amends nothing once a paragraph is current (`index_tags`' own transformation used to match it, and its
 *   paragraph was amended at the start of every run: a governance job, a Review record and an approval carried each
 *   time);
 * - the stop conditions name no safety rails, and say a refused change pauses the code with no proposal in its place;
 * - a paragraph written in the old stop conditions is amended once, through the ordinary paragraph path, the pack's
 *   approval carried over it, and never again.
 *
 * The real stack against the mock LegendKeeper (F5b's automation world, its Repository Automation governance).
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { paragraphText, STOP_CONDITIONS } from '../../src/automation/governance.js';
import { SWITCHABLE } from '../../src/automation/registry.js';
import { OLD_WORDINGS } from '../../src/automation/service.js';
import type { ChangeRow, Mode } from '../../src/automation/store.js';
import { automationWorld, PROJECT, type AutomationWorld } from './world.js';

vi.setConfig({ testTimeout: 180_000, hookTimeout: 180_000 });

/** The wordings paragraphs once carried, as the bridge wrote them (each is amended once, at the next run). */
const OLD_TEXTS = {
  caps: 'at most 25 pages a run for this code and 100 for every code together',
  canonDecides: 'what the canon guard decides',
  canonProposal: 'stays a canonical proposal',
  canonAlways: 'always the owner’s canonical approval, whatever the mode',
  forced: 'nothing is forced into a proposal: every guard judges each job',
  stop: 'the canon guard, the lifecycle guard and the safety rails are never bypassed, and a change one of them catches becomes an ordinary proposal and pauses the code',
};
/** The same, as patterns of their own (so this test does not lean on the service's list). */
const OLD_PATTERNS = [
  /at most \d+ pages a run/,
  /what the canon guard decides/,
  /stays a canonical proposal/,
  /always the owner’s canonical approval, whatever the mode/,
  /nothing is forced into a proposal/,
  /safety rails/,
  /becomes an ordinary proposal/,
];

const change = (
  id: number,
  from: Mode,
  to: Mode,
  principal = 'owner',
  reason: string | null = null,
): ChangeRow => ({
  id,
  projectId: PROJECT,
  code: 'x',
  from,
  to,
  principal,
  at: Date.UTC(2026, 10, 20 + id),
  reason,
  governanceJobId: null,
  governanceState: 'written',
});
/** Every kind of history a paragraph is written from: on, at either mode, changed, switched off by the owner or the bridge. */
const HISTORIES: ChangeRow[][] = [
  [change(1, 'off', 'propose')],
  [change(1, 'off', 'apply')],
  [change(1, 'off', 'propose'), change(2, 'propose', 'apply')],
  [change(1, 'off', 'propose'), change(2, 'propose', 'off')],
  [change(1, 'off', 'apply'), change(2, 'apply', 'off', 'automation', 'VERIFICATION_FAILED on “a page”')],
];

describe('R4 A2-01: the paragraphs the bridge writes', () => {
  it('no paragraph of any code, at any setting, holds an old wording', () => {
    for (const e of SWITCHABLE)
      for (const h of HISTORIES) {
        const text = paragraphText(e, h);
        for (const r of OLD_PATTERNS) expect(r.test(text), `${e.code}: ${String(r)}`).toBe(false);
      }
  });

  it('the stop conditions: a refused change pauses the code, no proposal is made in its place, no rails', () => {
    expect(STOP_CONDITIONS).toMatch(
      /a change a guard refuses pauses the code for the owner’s review, and no proposal is made in its place/,
    );
    expect(STOP_CONDITIONS).not.toMatch(/rails|ordinary proposal/);
  });

  it('every old wording is one the once-only amendment recognises', () => {
    for (const [k, t] of Object.entries(OLD_TEXTS))
      expect(
        OLD_WORDINGS.some((r) => r.test(t)),
        k,
      ).toBe(true);
  });
});

describe('R4 A2-01: a run amends a paragraph once, and never again', () => {
  let w: AutomationWorld;
  beforeAll(async () => {
    w = await automationWorld();
    await w.snapshot();
  });
  afterAll(async () => w?.close());
  const a = () => w.stack.runtime.automation;
  const amendments = (code: string) =>
    (
      w.stack.db
        .prepare(
          "SELECT COUNT(*) AS n FROM automation_governance_jobs WHERE project_id = ? AND code = ? AND kind = 'amend'",
        )
        .get(PROJECT, code) as { n: number }
    ).n;
  afterEach(() => vi.restoreAllMocks());

  it('index_tags switched on: neither of two runs amends its paragraph', async () => {
    await a().setMode('owner', PROJECT, 'index_tags', 'propose');
    const before = amendments('index_tags');
    const only = { codes: new Set(['index_tags']) };
    await a().run(PROJECT, 'manual', only);
    await a().run(PROJECT, 'manual', only);
    expect(amendments('index_tags')).toBe(before);
    expect((await a().governanceState(PROJECT)).ok).toBe(true);
    await a().setMode('owner', PROJECT, 'index_tags', 'off');
  });

  it('a paragraph in the old stop conditions is amended once, the approval carried, and then never again', async () => {
    const CODE = 'blank_paragraphs';
    const only = { codes: new Set([CODE]) };
    await a().setMode('owner', PROJECT, CODE, 'propose');
    const rec = a().store.paragraph(PROJECT, CODE)!;
    const oldText = rec.text.replace(
      STOP_CONDITIONS,
      STOP_CONDITIONS.replace(/the canon guard and .*in its place/, OLD_TEXTS.stop),
    );
    expect(oldText).toContain('safety rails');
    // A paragraph written before: the old wording, recorded and in the page, the pack approved over it.
    w.editAutomationPage((blocks) => {
      blocks.find((x) => x.id === rec.blockId)!.content = [{ text: oldText }];
    });
    a().store.setParagraph({ ...rec, text: oldText });
    await w.stack.runtime.packs.commands.approve('owner', 'arkona');
    expect((await a().governanceState(PROJECT)).ok, 'the checker accepts the old wording').toBe(true);
    const before = amendments(CODE);
    // The next run amends it once, through the paragraph path (a job), the approval carried: no drift.
    const run = await a().run(PROJECT, 'manual', only);
    expect(run.state, run.summary ?? '').not.toBe('failed');
    const amended = a().store.paragraph(PROJECT, CODE)!;
    expect(amended.text).not.toContain('safety rails');
    expect(amended.text).toContain('no proposal is made in its place');
    expect(amendments(CODE)).toBe(before + 1);
    expect((await w.stack.runtime.packs.governance('arkona')).state).toBe('current');
    // Once: the next run writes no further governance job.
    await a().run(PROJECT, 'manual', only);
    expect(amendments(CODE)).toBe(before + 1);
    expect(a().store.paragraph(PROJECT, CODE)!.jobId).toBe(amended.jobId);
    await a().setMode('owner', PROJECT, CODE, 'off');
  });
});
