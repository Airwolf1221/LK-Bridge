import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { RecordEntry } from '../../../../src/progression/core/skill-ledger.js';
import { replaySkills, skillCommand } from '../../../../src/progression/core/skill-ledger.js';
import { skillsV1 } from '../../../../src/progression/core/skill-rules.js';
import { canonicalJson, digest } from '../../../../src/progression/core/values.js';
import { graphRegistry, loadGraph, type GraphRef } from '../../../../src/progression/skills/definitions.js';
import { MemorySkillStore } from '../../../../src/progression/skills/store.js';
import { skillProjection, type SkillProjection } from '../../../../src/progression/skills/views.js';

function json(name: string): unknown {
  return JSON.parse(
    readFileSync(new URL('../../../fixtures/skills/' + name + '.json', import.meta.url), 'utf8'),
  );
}
interface Manifest {
  version: string;
  digest: string;
  rule: { version: string; digest: string };
  graphs: GraphRef[];
  fixtures: { id: string; digest: string }[];
}
interface Fixture {
  id: string;
  version: string;
  ledger: RecordEntry[];
  checkpoints: { seq: number; expected: Record<string, unknown> }[];
}
export const manifest = json('manifest') as Manifest;
export const graphs = (json('graphs') as unknown[]).map((input) => loadGraph(input, skillsV1));
const resolve = graphRegistry(...graphs);
export function verifyManifest() {
  const { digest: hash, ...data } = manifest;
  assert.equal(digest(data), hash);
  assert.deepEqual(data.rule, { version: skillsV1.version, digest: skillsV1.digest });
  assert.deepEqual(
    graphs.map(({ graphId, version, digest }) => ({ graphId, version, digest })),
    data.graphs,
  );
  assert.deepEqual(
    data.fixtures.map((f) => f.id),
    ['S1', 'S2', 'S3', 'S4', 'S5'],
  );
}
export function fixture(id: string): Fixture {
  const f = json(id) as Fixture;
  assert.equal(f.id, id);
  assert.equal(f.version, manifest.version);
  assert.equal(digest(f), manifest.fixtures.find((s) => s.id === id)?.digest);
  return f;
}
function select(projection: SkillProjection, path: string): unknown {
  if (!projection) return null;
  const nodes = Object.fromEntries(projection.nodes.map((n) => [n.graphId + '/' + n.nodeId, n]));
  let value: unknown = { ...projection, nodes };
  for (const key of path.split('.')) {
    if (typeof value !== 'object' || value === null || !Object.hasOwn(value, key)) return null;
    value = (value as Record<string, unknown>)[key];
  }
  return typeof value === 'bigint' ? String(value) : JSON.parse(canonicalJson(value));
}
export function runScenario(id: string, trace?: (step: unknown) => void) {
  verifyManifest();
  const f = fixture(id);
  const ch = new MemorySkillStore(graphs).character(id);
  const excerpts = [];
  for (const [i, record] of f.ledger.entries()) {
    const read = ch.read(),
      action = skillCommand(record);
    const plan = ch.validate(action);
    assert.deepEqual(ch.dryRun(action), plan);
    assert.deepEqual(ch.read(), read);
    assert.equal(plan.ok, true, plan.reasons.join(', '));
    assert.equal(ch.commit(plan.event, read.head).appended, true);
    assert.deepEqual(ch.ledger()[i], record);
    const check = ch.readback();
    assert.equal(check.matches, true);
    assert.deepEqual(check.observed, plan.diff.after);
    trace?.({ read, validation: plan, record, readback: check });
    const point = f.checkpoints.find((c) => c.seq === i + 1);
    if (!point) continue;
    const replay = replaySkills(f.ledger.slice(0, i + 1), undefined, resolve);
    const replayed = skillProjection(replay, graphs, resolve, skillsV1);
    const before: Record<string, unknown> = {},
      observed: Record<string, unknown> = {};
    for (const [key, expected] of Object.entries(point.expected)) {
      before[key] = select(plan.diff.before, key);
      observed[key] = select(plan.diff.after, key);
      assert.deepEqual(observed[key], expected, id + ' #' + record.seq + ' ' + key);
      assert.deepEqual(select(replayed, key), expected, 'replay ' + id + ' ' + key);
    }
    assert.deepEqual(replayed, plan.diff.after);
    excerpts.push({
      seq: record.seq,
      eventId: record.eventId,
      body: record.body,
      before,
      expected: point.expected,
      observed,
      head: check.head,
    });
  }
  assert.equal(excerpts.length, f.checkpoints.length);
  assert.deepEqual(ch.ledger(), f.ledger);
  return { id, excerpts, head: ch.read().head, events: f.ledger.length };
}
