/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-call -- tool JSON */
/**
 * W4f (ADR 0135; FB-028, the owner's decision of 15 December 2026): names put in order without dates, on FB-028's own
 * case: a life whose names are Layana al-Veyran, then Naeri, then Naeri al-Khalid, then Naeri Abd al-Khalid, as the
 * import left them (no in-world dates; the import's current name the first of them, the others ended at an unknown
 * time). Ordered: the current name is the last that has not ended; the earlier ones read "formerly", in their order; no
 * date is invented; a name with neither a date nor a place reads "also known as" and never becomes current; as-of
 * answers never claim a date the order does not give; an order the dates contradict is refused, naming both; Revert
 * undoes it. `wiki_entity`, the reader's header and earlier names, and search's labels follow. Fixtures only.
 */
import { describe, expect, it } from 'vitest';
import type { McpToolProvider } from '../../src/mcp/server.js';
import type { ToolDeps } from '../../src/mcp/tools/shape.js';
import { WIKI_GUIDE } from '../../src/mcp/tools/wiki-write.js';
import { wikiTools } from '../../src/mcp/tools/wiki.js';
import { entityPage, readDate, search } from '../../src/wiki/reader.js';
import type { WikiService } from '../../src/wiki/service.js';
import type { WikiError } from '../../src/wiki/store.js';
import { importTypedWiki, WIKI, yearOf } from './helpers.js';

const OWNER = { author: 'owner' };
const AGENT = { author: 'mcp:Claude desktop/writer', summary: 'FB-028: the order of her names' };
const Y = 1250918; // 4A 611
const ORDER = ['Layana al-Veyran', 'Naeri', 'Naeri al-Khalid', 'Naeri Abd al-Khalid'];
const deps = {
  selector: { select: () => ({ ok: true, project: { id: 'p1', name: WIKI, isDefault: true } }) },
  projects: { anyClient: () => undefined, agentDefault: () => ({ id: 'p1', name: WIKI }) },
} as unknown as ToolDeps;

async function entityTool(svc: WikiService, args: Record<string, unknown>) {
  const tool = wikiTools(deps, () => svc, { mode: 'primary' }).find(
    (t: McpToolProvider) => t.name === 'wiki_entity',
  )!;
  const r = await tool.handler(tool.inputSchema.parse({ asOf: '4A 700', ...args }), {} as never);
  return JSON.parse((r.content[0] as { text: string }).text.split('\n')[0]!);
}

/** FB-028's life as the import left it: its first name current, the others ended at an unknown time, none dated. */
function fb028() {
  const w = importTypedWiki();
  const r = w.edit(WIKI, OWNER, [
    { op: 'create_entity', ref: '$p', type: 'character', name: 'Naeri Abd al-Khalid', firstLife: '$l' },
  ]);
  const life = (r.refs as Record<string, string>).$l!;
  const lifeId = w.store.entity(life).id;
  const first = w.db
    .prepare<[number], { uid: string }>("SELECT uid FROM facts WHERE subject_id = ? AND property = 'name'")
    .get(lifeId)!.uid;
  const unknown = { kind: 'unknown' as const };
  w.edit(WIKI, OWNER, [
    { op: 'set_fact', fact: first, value: { text: 'Layana al-Veyran' }, start: unknown },
    ...['Naeri', 'Naeri al-Khalid', 'Naeri Abd al-Khalid'].map((name) => ({
      op: 'set_fact',
      subject: life,
      property: 'name',
      value: { text: name },
      start: unknown,
      end: unknown,
    })),
  ]);
  return { w, life, lifeId };
}

const datesOf = (w: WikiService, id: number) =>
  w.db
    .prepare<[number], { value_text: string; start_date: string | null; end_date: string | null }>(
      "SELECT value_text, start_date, end_date FROM facts WHERE subject_id = ? AND property = 'name' AND deleted = 0 ORDER BY id",
    )
    .all(id);

describe('FB-028: names put in order without dates', () => {
  it('makes the last that has not ended current, the earlier ones formerly in their order, and invents no date', async () => {
    const { w, life, lifeId } = fb028();
    expect(w.store.entity(life).display_name).toBe('Layana al-Veyran');
    const before = datesOf(w, lifeId);

    const r = w.edit(WIKI, AGENT, [{ op: 'order_names', entity: life, names: ORDER }]);
    // No date is ever invented.
    expect(datesOf(w, lifeId)).toEqual(before);
    expect(w.store.entity(life).display_name).toBe('Naeri Abd al-Khalid');
    expect(JSON.stringify(w.revisionInWords(r.revision))).toMatch(
      /Naeri Abd al-Khalid’s name: Naeri, from unknown until unknown: put in order, after “Layana al-Veyran”.*Naeri Abd al-Khalid’s name: Naeri Abd al-Khalid, from unknown until unknown: put in order, after “Naeri al-Khalid”/,
    );

    const view = w.entity(WIKI, life);
    expect(view.names.map((n) => [n.name, n.current, n.after ?? null])).toEqual([
      ['Layana al-Veyran', false, null],
      ['Naeri', false, 'Layana al-Veyran'],
      ['Naeri al-Khalid', false, 'Naeri'],
      ['Naeri Abd al-Khalid', true, 'Naeri al-Khalid'],
    ]);

    // wiki_entity: in order, the earlier ones formerly, each after the one before.
    const e = await entityTool(w, { entity: life });
    expect(e.name).toBe('Naeri Abd al-Khalid');
    expect(
      e.names.map((n: Record<string, unknown>) => [n.name, n.formerly ?? false, n.after ?? null]),
    ).toEqual([
      ['Layana al-Veyran', true, null],
      ['Naeri', true, 'Layana al-Veyran'],
      ['Naeri al-Khalid', true, 'Naeri'],
      ['Naeri Abd al-Khalid', false, 'Naeri al-Khalid'],
    ]);
    // Found by an earlier name: formerly.
    expect((await entityTool(w, { entity: 'Naeri al-Khalid' })).foundBy).toBe('formerly Naeri al-Khalid');

    // The reader: the header claims no name for a date the order does not give; the earlier names in order.
    const page = entityPage(w, WIKI, life, readDate(w, WIKI, '4A 700'));
    expect(page.name).toMatchObject({ name: 'Naeri Abd al-Khalid', truth: 'possibly' });
    expect(page.names.map((n) => n.name)).toEqual(ORDER);
    // Search's labels.
    const hit = search(w, WIKI, 'Layana al-Veyran').names.find((n) => n.uid === life)!;
    expect(hit).toMatchObject({ name: 'Naeri Abd al-Khalid', formerly: true });
    expect(hit.alsoKnownAs).toBeUndefined();
  });

  it('never claims a date the order does not give, as of a date', async () => {
    const { w, life } = fb028();
    w.edit(WIKI, AGENT, [{ op: 'order_names', entity: life, names: ORDER }]);
    const at = w.asOf(WIKI, life, yearOf(Y));
    expect(at.livedName).toBeNull();
    expect(at.names.every((n) => n.truth === 'possibly')).toBe(true);
    expect(at.names.find((n) => n.name === 'Naeri')!.reason).toBe(
      'its place in the order of names is known (after Layana al-Veyran), not its dates',
    );
    const e = await entityTool(w, { entity: life, asOf: '4A 611' });
    expect(e.nameAsOf).toBe('(the order of its names gives no date: none is claimed for this one)');
  });

  it('reads a name with neither a date nor a place “also known as”, never current over the ordered ones', async () => {
    const { w, life } = fb028();
    // An open name, undated and unplaced: before the order it would be the current name's rival.
    w.edit(WIKI, OWNER, [
      { op: 'set_fact', subject: life, property: 'name', value: { text: 'Nae of the Shoals' } },
    ]);
    w.edit(WIKI, AGENT, [{ op: 'order_names', entity: life, names: ORDER }]);
    expect(w.store.entity(life).display_name).toBe('Naeri Abd al-Khalid');
    const aka = w.entity(WIKI, life).names.find((n) => n.name === 'Nae of the Shoals')!;
    expect(aka).toMatchObject({ current: false, alsoKnownAs: true });
    expect(w.entity(WIKI, life).names.at(-1)!.name).toBe('Nae of the Shoals');
    const e = await entityTool(w, { entity: life });
    expect(e.names.find((n: { name: string }) => n.name === 'Nae of the Shoals')).toEqual({
      name: 'Nae of the Shoals',
      alsoKnownAs: true,
    });
    expect(search(w, WIKI, 'Nae of the Shoals').names.find((n) => n.uid === life)).toMatchObject({
      alsoKnownAs: true,
      formerly: false,
    });
  });

  it('places a dated name by its dates, and refuses an order that contradicts them, naming both', () => {
    const w = importTypedWiki();
    const r = w.edit(WIKI, OWNER, [
      { op: 'create_entity', ref: '$p', type: 'character', name: 'Saren', firstLife: '$l' },
    ]);
    const life = (r.refs as Record<string, string>).$l!;
    w.edit(WIKI, OWNER, [{ op: 'rename_entity', entity: life, name: 'Saren Vael', start: yearOf(Y) }]);
    w.edit(WIKI, OWNER, [
      { op: 'rename_entity', entity: life, name: 'Saren of Arka', start: yearOf(Y + 20) },
    ]);
    let e: WikiError | undefined;
    try {
      w.edit(WIKI, AGENT, [{ op: 'order_names', entity: life, names: ['Saren of Arka', 'Saren Vael'] }]);
    } catch (x) {
      e = x as WikiError;
    }
    expect(e?.code).toBe('ORDER_CONTRADICTS');
    expect(e?.message).toMatch(
      /“Saren Vael” \(f_\w+, 4A 611 to 4A 631\) would come after “Saren of Arka” \(f_\w+, from 4A 631\), but its dates put it before\..*Nothing was changed\./,
    );
    // Ordered as the dates allow, with an undated name after the last dated one: it is current.
    w.edit(WIKI, OWNER, [
      { op: 'set_fact', subject: life, property: 'name', value: { text: 'Saren the Elder' } },
    ]);
    w.edit(WIKI, AGENT, [{ op: 'order_names', entity: life, names: ['Saren of Arka', 'Saren the Elder'] }]);
    expect(w.store.entity(life).display_name).toBe('Saren the Elder');
    expect(w.entity(WIKI, life).names.map((n) => n.name)).toEqual([
      'Saren',
      'Saren Vael',
      'Saren of Arka',
      'Saren the Elder',
    ]);
  });

  it('refuses an order that goes round, a name it does not have, and a retrospective name', () => {
    const { w, life } = fb028();
    w.edit(WIKI, AGENT, [{ op: 'order_names', entity: life, names: ['Naeri', 'Naeri al-Khalid'] }]);
    // Reordered: the first given loses what it came after when that is now put after it.
    w.edit(WIKI, AGENT, [{ op: 'order_names', entity: life, names: ['Naeri al-Khalid', 'Naeri'] }]);
    expect(w.entity(WIKI, life).names.find((n) => n.name === 'Naeri')!.after).toBe('Naeri al-Khalid');
    expect(() =>
      w.edit(WIKI, AGENT, [{ op: 'order_names', entity: life, names: ['Naeri', 'Mehrana'] }]),
    ).toThrow(
      /“Mehrana” is not a name of Naeri \(e_\w+\) \(its names: Layana al-Veyran, Naeri, Naeri al-Khalid, Naeri Abd al-Khalid\)/,
    );
    expect(() =>
      w.edit(WIKI, AGENT, [{ op: 'order_names', entity: life, names: ['Naeri', 'Naeri'] }]),
    ).toThrow(/given twice/);
  });

  it('is undone by Revert: the order goes and the current name is as it was', () => {
    const { w, life } = fb028();
    const r = w.edit(WIKI, AGENT, [{ op: 'order_names', entity: life, names: ORDER }]);
    expect(w.store.entity(life).display_name).toBe('Naeri Abd al-Khalid');
    w.revert(WIKI, r.revision, OWNER);
    expect(w.store.entity(life).display_name).toBe('Layana al-Veyran');
    expect(w.entity(WIKI, life).names.some((n) => n.after)).toBe(false);
  });

  it('the guide says how to record the order', () => {
    expect(WIKI_GUIDE.order).toMatch(
      // W4g.2 (ADR 0138): any one-at-a-time field, the name by default.
      /order_names \{entity, field \(default name; or any one-at-a-time field, a culture\), names: \[earliest … latest\]\}; no date is written/,
    );
    expect(WIKI_GUIDE.order!.length).toBeLessThan(1600);
  });
});
