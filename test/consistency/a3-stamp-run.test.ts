/**
 * A3 (the canon scans' world stamp): within a run (`stampRun`), the world's stamp reads and hashes the pack's rules only
 * when their key moves (the pack's version, approval, last change or attachment), and works out everything else as
 * before; the stamp is the one it would be outside a run. Outside a run, and when the key cannot be known, the rules are
 * read on every call, as before A3.
 */
import { describe, expect, it } from 'vitest';
import { Appraisal } from '../../src/appraisal/service.js';
import { Consistency, type ConsistencyDeps } from '../../src/consistency/service.js';

const P = 'alpha';

/** A Consistency over stubs: counts its reads of the rules; the key, the rules and the tree's version are settable. */
function rig(o: { keyed?: boolean } = {}) {
  const s = {
    reads: 0,
    key: 'k1' as string | null,
    pack: { consistency: { a: 1 } } as Record<string, unknown>,
    attached: true,
    tree: 1,
  };
  const appraisal = {
    rules: () => {
      s.reads++;
      if (!s.attached) throw new Error('not attached');
      // A new object each read, as the pack store's parse gives.
      return structuredClone(s.pack);
    },
    index: { ensure: () => Promise.resolve({ state: { baseSnapshotId: 'b', pages: 3 } }) },
    ...(o.keyed === false ? {} : { rulesKey: () => s.key }),
  };
  const d = {
    db: { prepare: () => ({ get: () => ({ types: '0:0', entries: '0:0', roles: '0:0' }) }) },
    appraisal,
    tree: { queries: { version: () => s.tree } },
    chronology: {
      config: () => {
        throw new Error('no chronology');
      },
      calendar: () => null,
    },
    projectSettings: () => ({}),
    now: () => 0,
  } as unknown as ConsistencyDeps;
  return { c: new Consistency(d), s };
}

describe('the world stamp within a run', () => {
  it('reads the rules once while their key holds, and gives the stamp it gives outside a run', async () => {
    const { c, s } = rig();
    const outside = await c.worldStamp(P);
    expect(s.reads).toBe(1);
    const inside = await c.stampRun(P, async () => {
      const xs: (string | null)[] = [];
      for (let i = 0; i < 5; i++) xs.push(await c.worldStamp(P));
      return xs;
    });
    expect(s.reads).toBe(2);
    expect(new Set(inside)).toEqual(new Set([outside]));
  });

  it('reads them again when their key moves, and keeps moving the stamp with everything else', async () => {
    const { c, s } = rig();
    await c.stampRun(P, async () => {
      const a = await c.worldStamp(P);
      // A change of the tree alone: the stamp moves, the rules are not read again.
      s.tree = 2;
      const b = await c.worldStamp(P);
      expect(b).not.toBe(a);
      expect(s.reads).toBe(1);
      // A new pack version: read again, and the stamp is the one outside a run gives.
      s.pack = { consistency: { a: 2 } };
      s.key = 'k2';
      const inRun = await c.worldStamp(P);
      expect(s.reads).toBe(2);
      expect(inRun).not.toBe(b);
      return inRun;
    });
    const outside = await c.worldStamp(P);
    expect(s.reads).toBe(3);
    await c.stampRun(P, async () => expect(await c.worldStamp(P)).toBe(outside));
  });

  it('keeps "no world" (rules that cannot be read) as long as the key, and stops when it moves', async () => {
    const { c, s } = rig();
    s.attached = false;
    s.key = 'detached';
    await c.stampRun(P, async () => {
      expect(await c.worldStamp(P)).toBeNull();
      expect(await c.worldStamp(P)).toBeNull();
      expect(s.reads).toBe(1);
      s.attached = true;
      s.key = 'attached';
      expect(await c.worldStamp(P)).not.toBeNull();
      expect(s.reads).toBe(2);
    });
  });

  it('reads the rules every time outside a run, after one, and when the key cannot be known', async () => {
    const { c, s } = rig();
    await c.worldStamp(P);
    await c.worldStamp(P);
    expect(s.reads).toBe(2);
    await c.stampRun(P, async () => {
      await c.worldStamp(P);
      // Nested and overlapping runs share the kept rules until the last ends.
      await Promise.all([
        c.stampRun(P, async () => c.worldStamp(P)),
        c.stampRun(P, async () => c.worldStamp(P)),
      ]);
    });
    expect(s.reads).toBe(3);
    await c.worldStamp(P);
    expect(s.reads).toBe(4);
    // A run ended by a throw ends too.
    await expect(c.stampRun(P, () => Promise.reject(new Error('x')))).rejects.toThrow('x');
    await c.worldStamp(P);
    expect(s.reads).toBe(5);

    const unkeyed = rig({ keyed: false });
    await unkeyed.c.stampRun(P, async () => {
      await unkeyed.c.worldStamp(P);
      await unkeyed.c.worldStamp(P);
    });
    expect(unkeyed.s.reads).toBe(2);
    // A null key (no store to ask) is never kept either.
    const nullKey = rig();
    nullKey.s.key = null;
    await nullKey.c.stampRun(P, async () => {
      await nullKey.c.worldStamp(P);
      await nullKey.c.worldStamp(P);
    });
    expect(nullKey.s.reads).toBe(2);
  });
});

describe('the rules’ key', () => {
  it('moves with the pack’s version, approval, last change and attachment, and is null without a head', () => {
    const head = { version: 3, approvedVersion: 2 as number | null, updatedAt: 100 };
    let attached = true;
    let hasPack = true;
    const packs = {
      get: () => null,
      attachment: () => (attached ? {} : null),
      store: { head: () => (hasPack ? { ...head } : null) },
    };
    // The method alone, on the packs it reads (the service's constructor wants the whole runtime).
    const a = { rulesKey: (p: string) => Appraisal.prototype.rulesKey.call({ d: { packs } }, p) };
    const keys = new Set<string | null>();
    const take = () => {
      const k = a.rulesKey(P);
      expect(a.rulesKey(P)).toBe(k);
      keys.add(k);
    };
    take();
    head.version = 4;
    take();
    head.approvedVersion = 4;
    take();
    head.updatedAt = 101;
    take();
    attached = false;
    take();
    hasPack = false;
    take();
    expect(keys.size).toBe(6);
    expect(keys.has(null)).toBe(false);
    const noHead = { d: { packs: { get: () => null, attachment: () => ({}), store: {} } } };
    expect(Appraisal.prototype.rulesKey.call(noHead, P)).toBeNull();
  });
});
