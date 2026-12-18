/**
 * The live policy gate (PLAN §4; W7a.5, ADR 0145: it resolves a connection's principal and live scope; the job engine's
 * authorisation of LegendKeeper operations, the proposals it routed writes to and the approval tokens it honoured have
 * gone). A scope change applies to existing tokens at once; a change made outside this process within a second.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runMigrations } from '../../src/db/migrate.js';
import { openDatabase, type Db } from '../../src/db/open.js';
import { createPolicy, readOnlyReason, type Policy } from '../../src/policy/index.js';
import { makePat } from './helpers.js';

let db: Db;
let now = Date.UTC(2026, 10, 7, 12);
const clock = () => now;

function rig(): Policy {
  return createPolicy({ db, now: clock });
}

beforeEach(() => {
  db = openDatabase(':memory:');
  runMigrations(db);
  now = Date.UTC(2026, 10, 7, 12);
});
afterEach(() => db.close());

describe('live evaluation', () => {
  it('a scope change applies to an existing token at once, through the cache', () => {
    const policy = rig();
    const { principal, profileId } = makePat(db, policy, 'claude-code', 'read', clock);
    expect(policy.gate.scopeOf(principal.principalId)).toBe('read');
    policy.commands.setScope('owner', profileId, 'propose');
    expect(policy.gate.scopeOf(principal.principalId)).toBe('propose');
    policy.commands.setScope('owner', profileId, 'write');
    expect(policy.gate.scopeOf(principal.principalId)).toBe('write');
    policy.commands.setScope('owner', profileId, 'read');
    expect(policy.gate.scopeOf(principal.principalId)).toBe('read');
  });

  it('a change made outside this process is seen within one second', () => {
    const policy = rig();
    const { principal, profileId } = makePat(db, policy, 'p', 'read', clock);
    expect(policy.gate.scopeOf(principal.principalId)).toBe('read');
    db.prepare(`UPDATE agent_profiles SET scope = 'write' WHERE id = ?`).run(profileId); // e.g. the PAT CLI
    expect(policy.gate.scopeOf(principal.principalId)).toBe('read'); // cached
    now += 1000;
    expect(policy.gate.scopeOf(principal.principalId)).toBe('write');
  });

  it('a revoked or expired PAT, and an unknown principal, have no scope', () => {
    const policy = rig();
    const { principal, patId } = makePat(db, policy, 'p', 'write', clock);
    expect(policy.gate.scopeOf(principal.principalId)).toBe('write');
    expect(policy.commands.revoke('owner', patId)).toBe(true);
    expect(policy.gate.scopeOf(principal.principalId)).toBeUndefined();
    expect(policy.gate.resolve(principal.principalId)).toMatchObject({ active: false });
    expect(policy.gate.scopeOf('pat_ghost')).toBeUndefined();
    // An expired PAT.
    const exp = makePat(db, policy, 'q', 'write', clock);
    db.prepare('UPDATE auth_pats SET expires_at = ? WHERE id = ?').run(1, exp.patId);
    policy.store.bump();
    expect(policy.gate.scopeOf(exp.principal.principalId)).toBeUndefined();
  });

  it('trusts the principal id, not the profile name a caller claims', () => {
    const policy = rig();
    const { principal } = makePat(db, policy, 'reader', 'read', clock);
    makePat(db, policy, 'writer', 'write', clock);
    // Only the id is looked up: a caller naming the writer's profile still gets the reader's scope.
    expect(policy.gate.resolve(principal.principalId)).toMatchObject({ scope: 'read' });
  });

  it('says why a read-only connection is refused, and how the owner can change it', () => {
    expect(readOnlyReason('claude-code')).toMatch(/profile "claude-code" has scope "read"/);
    expect(readOnlyReason('claude-code')).toMatch(/LK-Bridge dashboard/);
  });
});
