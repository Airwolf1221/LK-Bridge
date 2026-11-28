/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment -- parsed JSON tool results; asymmetric matchers (expect.any) in object literals */
/**
 * R4 A5-02: a live read's budget answer (`READ_DELAYED`, or `BUDGET_EXHAUSTED` with its retry time) is the call's
 * answer, as it is. The planners threw it away and told the agent instead that the target "could not be read now"
 * (TARGET_UNREADABLE), that the Art page's sidebar could not be read (ART_PAGE_UNREADABLE), or that the identity page
 * could not be read (IDENTITY_UNREADABLE): a wrong reason, with no time to retry at.
 */
import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { MockRequest, MockResponse } from '../contract/mock-lk.js';
import { fixture } from '../images/world.js';
import { C } from '../packs/world.js';
import type { OwnersWorld } from '../packs/owners-world.js';
import { biography } from '../f7_1/world.js';
import { approveItems, f7dWorld, img, pageNamed, PROJECT, stage } from './world.js';

let w: OwnersWorld;
beforeAll(async () => {
  w = await f7dWorld();
});
afterAll(async () => {
  await w?.close();
});

const CHAR = 'Nadira al-Khalid';
type Answer = Awaited<ReturnType<OwnersWorld['call']>>;

/**
 * The next GET of the path ending in `end` answered by LegendKeeper's 429, its Retry-After (one second) longer than the
 * governor waits for an agent's read; that second is over before the next test. Answered ahead of the world's own
 * routes (its sidebar route answers a page's GET first).
 */
async function budgetOn(end: string, run: () => Promise<Answer>): Promise<Answer> {
  const retry = w.stack.runtime.projects.client(PROJECT)!.governor.settings.retry as {
    maxShortWaitMs: number;
  };
  const short = retry.maxShortWaitMs;
  retry.maxShortWaitMs = 200;
  let hit = false;
  const every = /./;
  const routes = [...w.overrides.entries()];
  w.overrides.clear();
  w.overrides.set(every, (req: MockRequest): MockResponse | undefined => {
    if (hit || req.method !== 'GET' || !req.path.replace(/\/$/, '').endsWith(end)) return undefined;
    hit = true;
    return {
      status: 429,
      body: { code: 'RATE_LIMITED', message: 'Too many requests', requestId: 'r-a502' },
      headers: { 'retry-after': '1' },
    };
  });
  for (const [re, fn] of routes) w.overrides.set(re, fn);
  try {
    const r = await run();
    expect(hit).toBe(true);
    return r;
  } finally {
    w.overrides.delete(every);
    retry.maxShortWaitMs = short;
    await new Promise((r) => setTimeout(r, 1_200));
  }
}

const expectBudgetAnswer = (r: Answer) => {
  expect(r.isError, r.text).toBe(true);
  expect(r.body.error, r.text).toMatchObject({ code: 'BUDGET_EXHAUSTED', retryAt: expect.any(String) });
};

describe('R4 A5-02: a budget answer is returned as it is, with its retry time', () => {
  it('the target’s read (arkona_create_character with a target): not TARGET_UNREADABLE', async () => {
    const r = await budgetOn(`/resources/${C.nadira}`, () =>
      w.call('arkona_create_character', {
        name: 'ignored',
        target: CHAR,
        pages: [biography()],
        dryRun: true,
        project: 'test',
      }),
    );
    expectBudgetAnswer(r);
  });

  it('an existing Art page’s sidebar read (a groups call): not ART_PAGE_UNREADABLE', async () => {
    // The Art page first.
    const first = await w.call('arkona_add_character_art', {
      character: CHAR,
      project: 'test',
      groups: [{ images: [img(await stage(w), 'Primary Reference - Portrait')] }],
    });
    expect(first.body.status, first.text).toBe('proposal_captured');
    expect((await approveItems(w, String(first.body.proposalId))).job?.status).toBe('succeeded');
    const art = pageNamed(w, `[BSRC] ${CHAR} - Character Art`)!;
    const id = await stage(w);
    const r = await budgetOn(`/resources/${art.id}`, () =>
      w.call('arkona_add_character_art', {
        character: CHAR,
        project: 'test',
        groups: [{ images: [img(id, 'Primary Reference - Side')] }],
        dryRun: true,
      }),
    );
    expectBudgetAnswer(r);
  });

  it('the identity page’s read (a groups call): not IDENTITY_UNREADABLE, and the uploads it staged are kept', async () => {
    const bytes = Buffer.concat([fixture('orientation-6.jpg'), Buffer.from([7, 7])]);
    const c = await w.stack.connect();
    const prep = await w.stack.call(c, 'prepare_image_upload', {
      project: 'test',
      sha256: createHash('sha256').update(bytes).digest('hex'),
      byte_length: bytes.length,
      content_type: 'image/jpeg',
      name: 'budget.jpg',
    });
    expect(prep.isError, prep.text).toBe(false);
    const uploadId = String(prep.body.upload_id);
    const sent = await fetch(new URL(`/uploads/${uploadId}`, w.stack.base), {
      method: 'POST',
      headers: {
        'content-type': 'application/octet-stream',
        authorization: `Upload ${String(prep.body.capability)}`,
      },
      body: bytes,
    });
    expect(sent.status).toBe(201);
    const r = await budgetOn(`/resources/${C.nadira}`, () =>
      w.call('arkona_add_character_art', {
        character: CHAR,
        project: 'test',
        groups: [
          {
            images: [
              { upload_id: uploadId, label: 'Primary Reference - Budget', interpretation: 'What it shows.' },
            ],
          },
        ],
        dryRun: true,
      }),
    );
    expectBudgetAnswer(r);
    expect(r.body.error.stagedNow).toEqual([expect.objectContaining({ from: `upload ${uploadId}` })]);
  });
});
