/**
 * R1.1 (ADR 0151): one page per person. The reader's entity page with `onPerson`, on the reader world (Mehrana: a
 * person with two lives).
 *
 * - A life's address opens the person's page, at that life (`arrival.life`); without `onPerson` it is the life's own
 *   page, as before.
 * - The open life: the one `life` names, else the one the date falls in. Each life has its address and its dates.
 * - The header has the person's facts and the open life's identity facts; the sidebar the open life's memberships.
 * - The documents: the open life's first (marked), then the person's; each with its length in characters.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { seededRandom } from '../../src/wiki/ids.js';
import { entityPage, readDate } from '../../src/wiki/reader.js';
import { WikiService } from '../../src/wiki/service.js';
import { buildReaderWorld, type ReaderWorld } from './reader-world.js';

const W = 'arkona';
let svc: WikiService;
let x: ReaderWorld;
let lifeDoc: string;

beforeAll(() => {
  let t = Date.UTC(2026, 11, 18);
  svc = WikiService.open(':memory:', { now: () => (t += 1000), random: seededRandom(7), liveChecks: false });
  x = buildReaderWorld(svc, W);
  lifeDoc = svc.edit(W, { author: 'importer' }, [
    {
      op: 'create_document',
      ref: '$d',
      entity: x.life1,
      name: 'Childhood in Ashar City',
      scope: ['First life'],
    },
  ]).refs.$d!;
  svc.edit(W, { author: 'importer' }, [
    {
      op: 'insert_block',
      document: lifeDoc,
      content: { type: 'paragraph', content: [{ type: 'text', text: 'She grew up by the well.' }] },
    },
  ]);
});

const present = () => readDate(svc, W, undefined);

describe('one page per person', () => {
  it('keeps a life’s own page without onPerson', () => {
    expect(entityPage(svc, W, x.life1, present()).uid).toBe(x.life1);
  });

  it('opens a life’s address on the person’s page, at that life', () => {
    const page = entityPage(svc, W, x.life1, present(), { onPerson: true });
    expect(page.uid).toBe(x.mehrana);
    expect(page.arrival.life).toBe(x.life1);
    expect(page.openLife).toMatchObject({ uid: x.life1, name: 'Mehrana al-Khalid', chosen: true });
    // The header: the person's own facts and this life's identity facts (its birth and death).
    const values = page.identity.map((f) => `${f.label}: ${f.value}`);
    expect(values.some((v) => v.includes('5A 880'))).toBe(true);
    expect(values.some((v) => v.includes('5A 905'))).toBe(true);
    expect(values.some((v) => v.includes('Djinn'))).toBe(false);
  });

  it('opens the life the date falls in, unless one is named; each life with its address and dates', () => {
    const page = entityPage(svc, W, x.mehrana, present(), { onPerson: true });
    expect(page.arrival.life).toBeUndefined();
    expect(page.openLife).toMatchObject({ uid: x.life2, chosen: false });
    expect(page.lives.map((l) => [l.name, l.address, l.dates, l.current])).toEqual([
      ['Mehrana', 'mehrana-life-2', 'from 5A 906', true],
      ['Mehrana al-Khalid', 'mehrana-al-khalid-life-1', '5A 880 – 5A 905', false],
    ]);
    // The open life's membership in the sidebar.
    expect(page.sidebar.belongs.map((f) => f.value)).toContain('Kingdom of Ashar');

    const first = entityPage(svc, W, x.mehrana, present(), {
      onPerson: true,
      life: 'mehrana-al-khalid-life-1',
    });
    expect(first.openLife).toMatchObject({ uid: x.life1, chosen: true });
    expect(first.sidebar.belongs.map((f) => f.value)).not.toContain('Kingdom of Ashar');
  });

  it('lists the open life’s documents first, then the person’s, each with its length', () => {
    const page = entityPage(svc, W, x.mehrana, present(), { onPerson: true, life: x.life1 });
    expect(page.documents.map((d) => [d.name, d.life ?? false])).toEqual([
      ['Childhood in Ashar City', true],
      ['Biography', false],
      ['Personality', false],
    ]);
    expect(page.documents[0]!.chars).toBe('She grew up by the well.'.length);
    expect(page.documents.find((d) => d.name === 'Personality')!.chars).toBe(
      'She hums when thinking, always.'.length,
    );
    // The other life has none of its own.
    const second = entityPage(svc, W, x.mehrana, present(), { onPerson: true });
    expect(second.documents.map((d) => d.name)).toEqual(['Biography', 'Personality']);
  });
});
