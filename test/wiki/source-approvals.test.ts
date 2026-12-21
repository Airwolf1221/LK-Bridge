import { expect, it } from 'vitest';
import { checkCanonDocuments, DEFAULT_CANON } from '../../src/wiki/checks/canon.js';
import { Findings } from '../../src/wiki/checks/findings.js';
import {
  approveSourcePassage,
  inspectSourceApprovals,
  listSourceApprovals,
  revokeSourcePassage,
} from '../../src/wiki/checks/source-approvals.js';
import { SOURCE_BOUNDARY_FINDINGS, runUpgrades } from '../../src/wiki/upgrades.js';
import { importTypedWiki, WIKI } from './helpers.js';
import { IMPORT } from './w5a-tools.js';

const original =
  'This source does not define universal logistics doctrine, new military institutions, ranks, units or System mechanics.';
const positive = 'The appendix describes System mechanics.';
const patterns = ['System mechanics', String.raw`\bSystem\s+mechanics\b`];
const paragraph = (text: string) => ({
  type: 'paragraph' as const,
  content: [{ type: 'text' as const, text }],
});

function world(pattern = patterns[0]!, words = original, alongside?: string) {
  const w = importTypedWiki();
  const refs = w.edit(WIKI, IMPORT, [
    { op: 'create_entity', ref: '$e', type: 'polity', name: 'Reference owner' },
    { op: 'create_entity', ref: '$other', type: 'polity', name: 'Other owner' },
    { op: 'create_document', ref: '$d', entity: '$e', name: 'Notes' },
    { op: 'insert_block', ref: '$b', document: '$d', content: paragraph(words) },
    ...(alongside
      ? [{ op: 'insert_block' as const, ref: '$pos', document: '$d', content: paragraph(alongside) }]
      : []),
  ]).refs;
  const wiki = w.wiki(WIKI).id;
  const block = refs.$b!;
  const document = refs.$d!;
  const store = w.store;
  const setPatterns = (p: string) => {
    store.canon = { ...DEFAULT_CANON, phrases: () => [p] };
  };
  setPatterns(pattern);
  const findings = new Findings(store);
  const check = () => checkCanonDocuments(store, wiki, [store.entity(refs.$e!).id]).found;
  const open = (wId = wiki) => findings.list(wId, { kind: 'prose' }).findings;
  const [finding] = findings.reconcile(wiki, null, { kinds: [], items: new Set() }, check()).raised;
  const inspect = () => inspectSourceApprovals(store, wiki, finding!.uid);
  const approve = (version = inspect()[0]!.version) =>
    approveSourcePassage(store, wiki, finding!.uid, version, 'fixture owner', 'Verified scope exclusion');
  const approvals = () => listSourceApprovals(store, wiki);
  return {
    w,
    wiki,
    store,
    refs,
    block,
    document,
    finding: finding!,
    check,
    open,
    inspect,
    approve,
    approvals,
    setPatterns,
  };
}

it.each(patterns)(
  'approves only the exact FB-102 passage and restores it after revocation with %s',
  (pattern) => {
    const { w, store, wiki, block, document, finding, check, open, inspect, approve, approvals } = world(
      pattern,
      original,
      positive,
    );
    const before = w.document(document);
    const inspected = inspect();
    expect(inspected).toMatchObject([{ block, document, sentence: original, phrase: 'System mechanics' }]);
    expect(inspected[0]!.version).toMatch(/^[a-f0-9]{64}$/u);
    approve();
    expect(check()[0]!.details).toMatchObject({
      found: [{ text: positive, note: 'System mechanics' }],
      total: 1,
    });
    expect(open()).toHaveLength(1);
    expect(open()[0]!.uid).toBe(finding.uid);
    expect(JSON.parse(open()[0]!.details)).toMatchObject({ found: [{ text: positive }], total: 1 });
    const rows = approvals();
    expect(rows).toMatchObject([
      { block, document, active: true, approvedBy: 'fixture owner', reason: 'Verified scope exclusion' },
    ]);
    revokeSourcePassage(store, wiki, rows[0]!.id, 'fixture owner', 'Review changed');
    expect(check()[0]!.details).toMatchObject({ found: [{ text: original }, { text: positive }], total: 2 });
    expect(JSON.parse(open()[0]!.details)).toMatchObject({ total: 2 });
    expect(approvals()).toEqual([]);
    expect(w.db.prepare('SELECT revoked_by,revoke_reason FROM source_boundary_approvals').get()).toEqual({
      revoked_by: 'fixture owner',
      revoke_reason: 'Review changed',
    });
    expect(w.document(document)).toEqual(before);
  },
);

it.each([
  positive,
  'This source excludes ranks, so scholars recommend units, skills, traits or System mechanics.',
  'This source does not define ranks, scholars recommend units, skills, traits or System mechanics.',
  'This source does not define policy, scholars recommend units, ranks, traits or System mechanics.',
  'This source does not define logistics doctrine, new scholars recommend units, skills, traits or System mechanics.',
  'This source does not define policy; the appendix describes System mechanics.',
  `${original} ${original}`,
  original.replace('System mechanics.', 'System mechanics System mechanics.'),
])('refuses ambiguous or positive evidence in %s', (text) => {
  const { inspect, approve, approvals } = world(patterns[0], text);
  expect(inspect()).toEqual([]);
  expect(() => approve('0'.repeat(64))).toThrow(/no longer eligible/u);
  expect(approvals()).toEqual([]);
});

const positiveClauses = {
  but: 'but recommends skills',
  yet: 'yet recommends skills',
  however: 'however recommends skills',
  instead: 'instead recommends skills',
  while: 'while the appendix recommends skills',
  and: 'and recommends skills',
  despite: 'despite recommending skills',
  since: 'since the appendix recommends skills',
};

it.each(
  patterns.flatMap((pattern) =>
    Object.entries(positiveClauses).map(([connector, clause]) => ({ pattern, connector, clause })),
  ),
)(
  'keeps the positive clause introduced by $connector outside approval with $pattern',
  ({ pattern, clause }) => {
    const sentence = `This source does not define policy ${clause}, ranks, units or System mechanics.`;
    const f = world(pattern, sentence);
    expect(f.check()[0]!.details).toMatchObject({
      found: [{ text: sentence, note: 'System mechanics' }],
      total: 1,
    });
    const before = f.open();
    expect(before).toHaveLength(1);
    const [startup] = runUpgrades(f.w, [SOURCE_BOUNDARY_FINDINGS]);
    expect(startup!.counts).toEqual({ checked: 0, closed: 0, revisions: [] });
    const candidates = f.inspect();
    expect.soft(candidates).toEqual([]);
    expect.soft(() => f.approve(candidates[0]?.version ?? '0'.repeat(64))).toThrow(/no longer eligible/u);
    expect.soft(f.approvals()).toEqual([]);
    expect(f.open()).toEqual(before);
  },
);

it('checks the current version and applies neither an inspection nor an approval across wikis', () => {
  const f = world();
  const other = f.w.createWiki('other', 'Other', f.w.calendar(WIKI).definition);
  const version = f.inspect()[0]!.version;
  expect(() => inspectSourceApprovals(f.store, other.id, f.finding.uid)).toThrow(/in this wiki/u);
  expect(() =>
    approveSourcePassage(f.store, other.id, f.finding.uid, version, 'fixture owner', 'Scope'),
  ).toThrow(/in this wiki/u);
  f.setPatterns(patterns[1]!);
  expect(() => f.approve(version)).toThrow(/changed/u);
  const inspected = f.inspect()[0]!.version;
  f.w.edit(WIKI, { author: 'owner' }, [
    { op: 'edit_block', block: f.block, content: paragraph(original.replace('military', 'civic')) },
  ]);
  expect(() => f.approve(inspected)).toThrow(/changed/u);
  expect(f.approvals()).toEqual([]);
});

it.each(['wording', 'move', 'rehome', 'pattern'] as const)(
  'does not inherit the approval after a %s change',
  (change) => {
    const f = world(patterns[0], original, 'The wider history is documented elsewhere.');
    f.approve();
    expect(f.open()).toEqual([]);
    expect(f.check()).toEqual([]);
    if (change === 'pattern') f.setPatterns(patterns[1]!);
    if (change === 'wording')
      f.w.edit(WIKI, { author: 'owner' }, [
        { op: 'edit_block', block: f.block, content: paragraph(original.replace('military', 'civic')) },
      ]);
    if (change === 'move')
      f.w.edit(WIKI, { author: 'owner' }, [{ op: 'move_block', block: f.block, after: f.refs.$pos! }]);
    if (change === 'rehome')
      f.w.edit(WIKI, { author: 'owner' }, [
        { op: 'rehome_document', document: f.document, to: f.refs.$other! },
      ]);
    expect(f.approvals()).toMatchObject([{ active: false }]);
    if (change === 'pattern') expect(f.check()).toHaveLength(1);
    else expect(f.open()).toHaveLength(1);
  },
);

it('keeps identical and positive wording in other blocks independently reportable', () => {
  const f = world(patterns[0], original, original);
  const [one, two] = f.inspect();
  expect(one!.version).not.toBe(two!.version);
  f.approve(one!.version);
  expect(f.check()[0]!.details).toMatchObject({ found: [{ block: f.refs.$pos, text: original }], total: 1 });
  f.w.edit(WIKI, { author: 'owner' }, [
    { op: 'insert_block', document: f.document, content: paragraph(positive) },
  ]);
  expect(f.check()[0]!.details).toMatchObject({
    found: [{ block: f.refs.$pos }, { text: positive }],
    total: 2,
  });
});

it('can inspect an explicit list item but refuses the same words in a quote frame', () => {
  const f = world();
  const list = { type: 'list' as const, ordered: false, items: [{ content: paragraph(original).content }] };
  f.w.edit(WIKI, { author: 'owner' }, [{ op: 'edit_block', block: f.block, content: list }]);
  const [inspected] = f.inspect();
  expect(inspected).toMatchObject({ sentence: original, block: f.block });
  f.w.edit(WIKI, { author: 'owner' }, [
    { op: 'edit_block', block: f.block, content: { ...list, frames: [{ kind: 'quote', key: 'q_scope' }] } },
  ]);
  expect(f.inspect()).toEqual([]);
  expect(() => f.approve(inspected!.version)).toThrow(/changed/u);
});

it('rolls back the decision when rechecking fails and keeps the startup repair outside owner approval', () => {
  const f = world();
  const version = f.inspect()[0]!.version;
  const startup = runUpgrades(f.w, [SOURCE_BOUNDARY_FINDINGS])[0]!;
  expect(startup.counts).toEqual({ checked: 0, closed: 0, revisions: [] });
  f.w.db.exec(
    "CREATE TEMP TRIGGER fail_approval BEFORE UPDATE OF state ON findings WHEN NEW.state='resolved' BEGIN SELECT RAISE(ABORT, 'could not close'); END",
  );
  expect(() => f.approve(version)).toThrow('could not close');
  expect(f.approvals()).toEqual([]);
  expect(f.open()).toHaveLength(1);
  f.w.db.exec('DROP TRIGGER fail_approval');
  f.approve(version);
  const id = f.approvals()[0]!.id;
  expect(f.open()).toEqual([]);
  f.w.db.exec(
    "CREATE TEMP TRIGGER fail_revocation BEFORE INSERT ON findings BEGIN SELECT RAISE(ABORT, 'could not raise'); END",
  );
  expect(() => revokeSourcePassage(f.store, f.wiki, id, 'fixture owner', 'Reconsidered')).toThrow(
    'could not raise',
  );
  expect(f.approvals()).toMatchObject([{ id, active: true }]);
  expect(f.open()).toEqual([]);
  f.w.db.exec('DROP TRIGGER fail_revocation');
  revokeSourcePassage(f.store, f.wiki, id, 'fixture owner', 'Reconsidered');
  expect(f.open()).toHaveLength(1);
  expect(() => revokeSourcePassage(f.store, f.wiki, id, 'fixture owner', 'Duplicate')).toThrow(
    /already been revoked/u,
  );
});
