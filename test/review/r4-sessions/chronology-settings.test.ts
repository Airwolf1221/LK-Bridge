/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment -- parsed JSON replies in tests */
/**
 * CR-2026-11 round 4 (sessions), as ADR 0081 now has it (the owner, 26 November 2026: "A code at sign-in is enough"): a
 * project's settings need no fresh authenticator code (ADR 0062 decision 5 had asked for one). A project's confirmed
 * chronology is stored as the project setting `chronology`; its own route went with the Chronology page in W7a.2. A
 * session signed in but not stepped up changes the generic project settings route; each change is audited.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chronologyWorld, type ChronologyWorld } from '../../chronology/world.js';
import { PUBLIC_URL } from '../../tools/helpers.js';
import { ownerSession, type Owner } from './helpers.js';

let w: ChronologyWorld;
let owner: Owner;
let name: string;
beforeAll(async () => {
  w = await chronologyWorld();
  owner = ownerSession(w.stack, PUBLIC_URL); // signed in, never stepped up
  name = w.stack.runtime.projects.defaultProject().name;
}, 60_000);
afterAll(async () => w?.close());

describe("a project's chronology settings", () => {
  it('SE-15: the project settings route takes the same session’s change without a step-up', async () => {
    const r = await owner.call('PUT', `/api/admin/projects/${name}/settings`, {
      key: 'chronologyResourceId',
      value: 'r4chron01',
    });
    expect({ status: r.status, code: r.json?.error?.code ?? null }, r.text).toEqual({
      status: 200,
      code: null,
    });
  });

  // W7a.2 (ADR 0145): SE-16 went with its route, PUT /api/admin/projects/:name/chronology (the Chronology page).
});
