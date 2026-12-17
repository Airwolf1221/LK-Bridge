/* eslint-disable @typescript-eslint/no-unsafe-member-access -- parsed JSON replies */
/**
 * v3 F5b follow-up (ADR 0068 amendment): a dashboard action acts only on the project in view. The dashboard sends the
 * selected project in the address (`?project=`, `useProjectApi`); a mutating route that names a project takes it from
 * the address, and a body naming another project is refused (`400 PROJECT_MISMATCH`) before anything is done
 * (`projectFor`, src/admin/routes/util.ts).
 *
 * W7a.2 (ADR 0145): the Tagging, audits, appraisal, chronology and automation routes this test once covered went with
 * the LegendKeeper-era dashboard; the maintenance run route is the one left that takes a project in its body.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startTwoProjects, type TwoProjects } from '../projects/helpers.js';

// A two-project bridge (`alpha`, `beta`), each project its own mock LegendKeeper and key.
let two: TwoProjects;
let job: string;

beforeAll(async () => {
  two = await startTwoProjects();
  const list = await two.admin.get('/maintenance');
  job = String((list.json.jobs as { id: string }[])[0]!.id);
});
afterAll(async () => two.close());

describe('the maintenance run route names its project in the address', () => {
  it('a body naming another project than the address is refused (400 PROJECT_MISMATCH), and nothing runs', async () => {
    const state = async () => {
      const jobs = (await two.admin.get('/maintenance')).json.jobs as {
        id: string;
        running: boolean;
        lastRun: unknown;
      }[];
      const j = jobs.find((x) => x.id === job)!;
      return { running: j.running, lastRun: j.lastRun };
    };
    const before = await state();
    const res = await two.admin.post(`/maintenance/${job}/run?project=alpha`, { project: 'beta' });
    expect(res.status, JSON.stringify(res.json)).toBe(400);
    expect(res.json.error.code).toBe('PROJECT_MISMATCH');
    expect(await state()).toEqual(before);
  });

  it('the project in the address, or the same in the body, is accepted', async () => {
    for (const body of [{}, { project: 'alpha' }]) {
      const res = await two.admin.post(`/maintenance/${job}/run?project=alpha`, body);
      expect(res.status, JSON.stringify(res.json)).toBe(202);
    }
  });
});
