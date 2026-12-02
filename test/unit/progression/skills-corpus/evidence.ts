import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, relative } from 'node:path';
import { format, resolveConfig } from 'prettier';
import { skillsV1 } from '../../../../src/progression/core/skill-rules.js';
import { canonicalJson } from '../../../../src/progression/core/values.js';
import { fixture, manifest, runScenario } from './corpus.js';

interface Group {
  title: string;
  scenario: string;
  seq: number;
  assumption: string;
}
const groups: Record<string, Group> = {
  A1: {
    title: 'Rooted graphs and terminal Mastery',
    scenario: 'S4',
    seq: 6,
    assumption: 'The synthetic Mastery costs one ordinary point and has two authored alternatives.',
  },
  A2: {
    title: 'XP and regime change',
    scenario: 'S1',
    seq: 5,
    assumption: 'The attested transition occurs at level 120 after earning 10,140 of 16,900 mortal XP.',
  },
  A3: {
    title: 'Independent point accounts',
    scenario: 'S1',
    seq: 7,
    assumption:
      'This subject reaches level 500 before the owner attests completion. Both threshold grants are due at completion.',
  },
  A4: {
    title: 'Resources, recovery and D62',
    scenario: 'S1',
    seq: 3,
    assumption:
      'The race allocation is 25 in each attribute. First manifestation opens and fills 150 AP. Synthetic calibration tests supply E explicitly.',
  },
  A5: {
    title: 'Action costs and lifecycle',
    scenario: 'S5',
    seq: 3,
    assumption:
      'The action costs 3.5 STA. Its interruption occurs at the same timestamp in known ledger order.',
  },
  A6: {
    title: 'Ownership, tree loss and respec',
    scenario: 'S4',
    seq: 13,
    assumption:
      'The current life has one full reset. A two-point entrance, dependent branch, terminal Mastery and investments in two other currencies carry their original terms.',
  },
  A7: {
    title: 'Attested exceptional access',
    scenario: 'S2',
    seq: 5,
    assumption:
      'The synthetic class alone cannot open the centre. The observed restoration cites the fixture owner.',
  },
  A8: {
    title: 'Ledger integrity and recovery',
    scenario: 'S3',
    seq: 9,
    assumption:
      'A condition-loss event affects only its own tree. Writer tests inject a dropped acknowledgement, stale head, two competing appends and a partially stored projection.',
  },
  A9: {
    title: 'Holder and search disclosure (engine only)',
    scenario: 'S2',
    seq: 2,
    assumption:
      'The profession offer and its prerequisite are author-only. Both holder surfaces use the public field allowlist.',
  },
  A10: {
    title: 'Shared graph and effect primitives',
    scenario: 'S4',
    seq: 11,
    assumption: 'An ordinary node and an achievement-gated Ascendant node grant the same synthetic ability.',
  },
};
interface Case {
  fullName: string;
  status: string;
  failureMessages: string[];
}
interface Result {
  name: string;
  status: string;
  assertionResults: Case[];
}
// Gate 1 is historical evidence for the frozen v1 rule revision and corpus.
const testPaths = ['corpus', 'graph', 'ledger', 'resources', 'shape', 'tolerance', 'xp'].map(
  (suite) => 'test/unit/progression/skills-' + suite,
);
const target = 'docs/progression';
const tick = String.fromCharCode(96);
const code = (s: string) => tick + s + tick;
const brief = (v: unknown) => code(canonicalJson(v));
function groupFor(file: string, name: string) {
  if (file === 'operations') return name.startsWith('A9') ? 'A9' : 'A8';
  if (file === 'D62' || file === 'skills-shape' || file === 'skills-tolerance') return 'A4';
  if (file === 'P14') return 'A7';
  if (file === 'P17') return 'A6';
  return /^(A(?:10|[1-9]))\b/.exec(file)?.[1] ?? /^(A[1-9])\b/.exec(name)?.[1];
}
function implementation(key: string) {
  if (key === 'version') return 'core/skill-rules.ts';
  if (key.startsWith('xp.') || key.startsWith('points.')) return 'core/skill-xp.ts';
  if (key.startsWith('attributes.')) return 'skills/effects.ts';
  if (key.startsWith('character.adult')) return 'core/skill-character.ts';
  if (key.startsWith('actions.')) return 'core/skill-actions.ts';
  if (key === 'recovery.stacking') return 'core/skill-character.ts';
  if (key.startsWith('recovery.') || key.startsWith('resources.') || key.startsWith('character.'))
    return 'core/skill-resources.ts';
  throw Error('Unmapped rule ' + key);
}
function parity() {
  const rows = [
    '# Skills Mechanics Reference parity',
    '',
    'Rule revision ' +
      code(skillsV1.version) +
      ' · SHA-256 ' +
      code(skillsV1.digest) +
      '. Decimal strings retain exact integer values. Recovery knots, rates and staRate use 10¹² fixed-point units. Array indices are zero-based.',
    '',
    '| Rule key | Value | Implementing file |',
    '| --- | --- | --- |',
  ];
  function walk(key: string, value: unknown) {
    if (value && typeof value === 'object') {
      for (const [part, v] of Object.entries(value)) walk(key ? key + '.' + part : part, v);
    } else
      rows.push(
        '| ' +
          code(key) +
          ' | ' +
          code(String(value)) +
          ' | ' +
          code('src/progression/' + implementation(key)) +
          ' |',
      );
  }
  const { digest: _hash, ...rules } = skillsV1;
  walk('', rules);
  return rows.join('\n') + '\n';
}
const scenarioFlag = process.argv.indexOf('--scenario');
if (scenarioFlag !== -1) {
  const id = process.argv[scenarioFlag + 1];
  if (!manifest.fixtures.some((f) => f.id === id)) throw Error('Expected a scenario ID from S1 to S5');
  runScenario(id!, (step) => console.log(canonicalJson(step)));
} else await writeEvidence();

async function writeEvidence() {
  const temp = mkdtempSync(join(tmpdir(), 'skills-evidence-'));
  try {
    const reportFile = join(temp, 'vitest.json');
    const run = spawnSync(
      process.execPath,
      [
        'node_modules/vitest/vitest.mjs',
        'run',
        ...testPaths,
        '--maxWorkers=2',
        '--reporter=json',
        '--outputFile=' + reportFile,
      ],
      { encoding: 'utf8' },
    );
    if (run.error) throw run.error;
    const { testResults } = JSON.parse(readFileSync(reportFile, 'utf8')) as { testResults: Result[] };
    const commit = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    const results = new Map<string, { file: string; test: Case }[]>();
    for (const file of testResults)
      for (const test of file.assertionResults) {
        const key = groupFor(basename(file.name, '.test.ts'), test.fullName);
        if (!key || !groups[key]) throw Error('Unassigned test ' + test.fullName);
        const cases = results.get(key) ?? [];
        cases.push({ file: relative(process.cwd(), file.name), test });
        results.set(key, cases);
      }
    for (const cases of results.values())
      cases.sort(
        (a, b) => a.file.localeCompare(b.file, 'en') || a.test.fullName.localeCompare(b.test.fullName, 'en'),
      );
    const logs = [
      '# Gate 1 · Offline Skills evidence',
      '',
      'Generated by ' +
        code('npm run progression:evidence') +
        '. Every group below uses the same tested commit, rule revision and corpus.',
      '',
      '| Input | Pinned value |',
      '| --- | --- |',
      '| Git commit | ' + code(commit) + ' |',
      '| Corpus | ' + code(manifest.version) + ' · ' + code(manifest.digest) + ' |',
      '| Rules | ' + code(manifest.rule.version) + ' · ' + code(manifest.rule.digest) + ' |',
      ...manifest.graphs.map(
        (g) => '| Graph ' + code(g.graphId) + ' | ' + code(g.version) + ' · ' + code(g.digest) + ' |',
      ),
      '',
      'The owner design export (handoff A–H, especially D, E and H) and engineering assessment supply the acceptance criteria. The K3 addendum supplies D62. The synthetic ledgers, graph definitions and expected checkpoints live under ' +
        code('test/fixtures/skills/') +
        '. Each record pins its parent, rule digest and full state digest. Graph purchases also pin the definition and original terms. Current resources are expressed in trillionths of a point and maxima in whole points.',
      '',
      '## Scenario replay',
      '',
      'For the complete per-event read, dry-run diff, commit record and replayed readback, run ' +
        code('npm run --silent progression:evidence -- --scenario S1') +
        '. Replace S1 with any fixture ID below. Each line is a complete JSON object.',
      '',
      '| Fixture | Fixture SHA-256 | Events | Replay and operation head |',
      '| --- | --- | ---: | --- |',
    ];
    const scenarios = new Map<string, ReturnType<typeof runScenario>>();
    let failed = run.status !== 0;
    for (const f of manifest.fixtures) {
      try {
        const s = runScenario(f.id);
        scenarios.set(f.id, s);
        logs.push(
          '| ' +
            f.id +
            ' | ' +
            code(f.digest) +
            ' | ' +
            s.events +
            ' | PASS · ' +
            code(String(s.head)) +
            ' |',
        );
      } catch (e) {
        logs.push('| ' + f.id + ' | ' + code(f.digest) + ' | — | FAIL · ' + String(e) + ' |');
        failed = true;
      }
    }
    for (const [id, g] of Object.entries(groups)) {
      const cases = results.get(id) ?? [];
      const files = [...new Set(cases.map((c) => c.file))].sort();
      const s = scenarios.get(g.scenario);
      const row = s?.excerpts.find((c) => c.seq === String(g.seq));
      const passed = cases.filter((c) => c.test.status === 'passed').length;
      const ok = !!row && cases.length > 0 && passed === cases.length;
      failed ||= !ok;
      logs.push(
        '',
        '## ' + id + ' · ' + g.title,
        '',
        '**' +
          (ok ? 'PASS' : 'FAIL') +
          '** · ' +
          passed +
          '/' +
          cases.length +
          ' assigned tests passed. Replay ' +
          (s ? 'PASS' : 'FAIL') +
          ' for ' +
          g.scenario +
          '.',
        '',
        'Run ' +
          code('npm test -- ' + files.join(' ')) +
          '. The command includes the other groups that share those files.',
        '',
        g.assumption,
      );
      if (row) {
        const record = fixture(g.scenario).ledger[g.seq - 1]!;
        logs.push(
          '',
          'Ledger excerpt ' +
            code(row.eventId) +
            ' · sequence ' +
            row.seq +
            ' · source ' +
            code(record.source) +
            ' · ' +
            brief(row.body) +
            '.',
          '',
          '| Checkpoint field | Before | Expected after | Observed after |',
          '| --- | --- | --- | --- |',
        );
        for (const [key, value] of Object.entries(row.expected))
          logs.push(
            '| ' +
              code(key) +
              ' | ' +
              brief(row.before[key]) +
              ' | ' +
              brief(value) +
              ' | ' +
              brief(row.observed[key]) +
              ' |',
          );
      } else logs.push('', 'Expected checkpoint missing or replay failed.');
      logs.push(
        '',
        '<details><summary>Executed assertions</summary>',
        '',
        ...cases.map(
          (c) =>
            '- ' +
            c.test.status +
            ' · ' +
            c.test.fullName +
            (c.test.status === 'failed' ? ' · ' + c.test.failureMessages.join(' ') : ''),
        ),
        '',
        '</details>',
      );
    }
    logs.push(
      '',
      '## Scope and unsupported cases',
      '',
      'The five ledgers exercise in-memory read, validate, dry-run, compare-and-append, replay and readback. Recovery tests also compare independently integrated AP trajectories. A8 fault cases use an in-memory projection store. The author, holder and search projection tests cover the engine portion of A9.',
      '',
      'K4 native writes, provider concurrency, independent native readback, search indexing in LK, meter representation, document preservation and canon migration require a separately authorised adapter and provider fixtures. Actual divine refill, regional mana factors and reverse apotheosis lack approved universal inputs. Cross-version graph migration and superseding Skills events require explicit migration or correction contracts. Production graph content and real character assignments are outside Gate 1.',
      '',
      'Only the superseded System progression models are within the retirement scope. Xiulian as a tradition and its source attestations remain in scope for Skills qualification.',
      '',
      '[Skills rule parity](./skills-v1-parity.md)',
    );
    const options = await resolveConfig('package.json');
    for (const [name, body] of [
      ['gate1-evidence.md', logs.join('\n') + '\n'],
      ['skills-v1-parity.md', parity()],
    ] as const) {
      const path = join(target, name),
        formatted = await format(body, { ...options, filepath: path });
      if (process.argv.includes('--check')) {
        const existing = readFileSync(path, 'utf8');
        // Documentation may be committed one commit after the measured code.
        const normalise = (s: string) => s.replace(/(\| Git commit\s*\|\s*`)[0-9a-f]{40}(`)/, '$1COMMIT$2');
        if (normalise(existing) !== normalise(formatted)) throw Error('Stale ' + path);
      } else writeFileSync(path, formatted);
    }
    if (failed) process.exitCode = 1;
    console.log('Gate 1 ' + (failed ? 'FAIL' : 'PASS') + ' · ' + target + '/gate1-evidence.md');
  } finally {
    rmSync(temp, { force: true, recursive: true });
  }
}
