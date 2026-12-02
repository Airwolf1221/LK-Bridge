import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { skillCommand, type RecordEntry } from '../core/skill-ledger.js';
import { digest, requireRule } from '../core/values.js';
import { loadGraph, type Graph } from '../skills/definitions.js';
import { skillsV1 } from '../core/skill-rules.js';
import type { RacialVariantRegistry } from '../core/racial-variants.js';

export const sourceSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('fixture'),
    scenario: z.enum(['S1', 'S2', 'S3', 'S4', 'S5']),
    seq: z.string().regex(/^[1-9][0-9]*$/),
  }),
  z.strictObject({ kind: z.literal('hidden'), digest: z.string().regex(/^[a-f0-9]{64}$/) }),
]);
export type Source = z.infer<typeof sourceSchema>;

export interface DefinitionProvider {
  version: string;
  graphs: readonly Graph[];
  variants?: RacialVariantRegistry;
  command(source: Extract<Source, { kind: 'fixture' }>): ReturnType<typeof skillCommand>;
}

function corpusFile(name: string): unknown {
  // The source and built modules have the same depth under the release checkout.
  return JSON.parse(
    readFileSync(new URL('../../../test/fixtures/skills/' + name + '.json', import.meta.url), 'utf8'),
  );
}
let corpus: DefinitionProvider | undefined;
export function syntheticCorpus(): DefinitionProvider {
  if (corpus) return corpus;
  const { digest: hash, ...manifest } = corpusFile('manifest') as {
    digest: string;
    version: string;
    rule: { digest: string };
    graphs: unknown[];
    fixtures: { id: string; digest: string }[];
  };
  requireRule(
    hash === digest(manifest) &&
      hash === '68868002e90fa771d33074efc04ae4b6d1852330328dfc03bf006374b1c1e9e0' &&
      manifest.rule.digest === skillsV1.digest,
    'CORPUS_REVISION',
  );
  const graphs = (corpusFile('graphs') as unknown[]).map((input) => loadGraph(input, skillsV1));
  requireRule(
    digest(graphs.map(({ graphId, version, digest }) => ({ graphId, version, digest }))) ===
      digest(manifest.graphs),
    'GRAPH_REVISION',
  );
  const fixtures = new Map(
    manifest.fixtures.map((ref) => {
      const fixture = corpusFile(ref.id) as { id: string; version: string; ledger: RecordEntry[] };
      requireRule(digest(fixture) === ref.digest && fixture.version === manifest.version, 'FIXTURE_REVISION');
      return [ref.id, fixture.ledger];
    }),
  );
  corpus = {
    version: hash,
    graphs,
    command(source) {
      const entry = fixtures.get(source.scenario)?.[Number(source.seq) - 1];
      requireRule(entry && entry.seq === String(source.seq), 'FIXTURE_EVENT_UNAVAILABLE');
      return structuredClone(skillCommand(entry));
    },
  };
  return corpus;
}
