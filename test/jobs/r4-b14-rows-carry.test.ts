/**
 * R4 B14 (ADR 0081's deferred pre-image cost): the rows a job has just read of a sidebar property serve its next row
 * writes as their pre-images (src/jobs/rows-carry.ts), and the estimates count a job's reads by the step executor's own
 * rule (`writeReads`, `verifyReads`).
 */
import { describe, expect, it } from 'vitest';
import { RowsCarry, writeReads, type PlannedStep } from '../../src/jobs/rows-carry.js';
import { verifyReads } from '../../src/jobs/internal-steps.js';

const row = (id: string, text: string) => ({ id, key: id.toUpperCase(), content: [{ text }] });
const rowsBody = { data: [row('r1', 'one'), row('r2', 'two'), row('r3', 'three')], version: 'v1' };

describe('RowsCarry: what a job read of a property’s rows, until it writes the page', () => {
  it('a row it has not written since stands as that row’s pre-image; a written row does not', () => {
    const c = new RowsCarry();
    c.read('job1', 'page1', 'prop1', rowsBody);
    expect(c.preImage('job1', 'page1', 'prop1', 'r2')).toEqual(row('r2', 'two'));
    c.wrote('job1', 'updatePropertyRow', { resourceId: 'page1', propertyId: 'prop1', rowId: 'r1' });
    expect(c.preImage('job1', 'page1', 'prop1', 'r1')).toBeUndefined();
    expect(c.preImage('job1', 'page1', 'prop1', 'r2')).toEqual(row('r2', 'two'));
    // Another job, another property, another page: nothing.
    expect(c.preImage('job2', 'page1', 'prop1', 'r2')).toBeUndefined();
    expect(c.preImage('job1', 'page1', 'prop2', 'r2')).toBeUndefined();
    expect(c.preImage('job1', 'page2', 'prop1', 'r2')).toBeUndefined();
  });

  it('any other write to the page takes out everything read of it; a write to another page leaves it', () => {
    const c = new RowsCarry();
    c.read('job1', 'page1', 'prop1', rowsBody);
    c.read('job1', 'page2', 'prop9', rowsBody);
    c.wrote('job1', 'updateResource', { resourceId: 'page2' });
    expect(c.preImage('job1', 'page1', 'prop1', 'r3')).toEqual(row('r3', 'three'));
    expect(c.preImage('job1', 'page2', 'prop9', 'r3')).toBeUndefined();
    c.wrote('job1', 'createPropertyRow', { resourceId: 'page1', propertyId: 'prop1' });
    expect(c.preImage('job1', 'page1', 'prop1', 'r3')).toBeUndefined();
  });

  it('keeps the newest jobs only', () => {
    const c = new RowsCarry(2);
    c.read('a', 'p', 'k', rowsBody);
    c.read('b', 'p', 'k', rowsBody);
    c.read('c', 'p', 'k', rowsBody);
    expect(c.preImage('a', 'p', 'k', 'r1')).toBeUndefined();
    expect(c.preImage('c', 'p', 'k', 'r1')).toEqual(row('r1', 'one'));
  });
});

describe('writeReads: the reads the executor makes for each planned step', () => {
  const rowWrite = (rowId: string, options: PlannedStep['options'] = {}, ifMatch?: string): PlannedStep => ({
    op: 'updatePropertyRow',
    params: {
      path: { resourceId: 'page1', propertyId: 'prop1', rowId },
      body: { content: [{ text: 'x' }] },
      ...(ifMatch ? { ifMatch } : {}),
    },
    options,
  });

  it('chained row writes on one property: the first reads the rows, the others take theirs from that read', () => {
    const steps: PlannedStep[] = [
      rowWrite('r1'),
      rowWrite('r2', { ifMatchFrom: { step: 1 } }),
      rowWrite('r3', { ifMatchFrom: { step: 2 } }),
      // r1 again: written since, so read.
      rowWrite('r1', { ifMatchFrom: { step: 3 } }),
    ];
    expect(writeReads(steps)).toEqual([1, 0, 0, 1]);
  });

  it('a write without a version reads (nothing to chain from); another write to the page drops the carried rows', () => {
    expect(writeReads([rowWrite('r1'), rowWrite('r2')])).toEqual([1, 1]);
    expect(
      writeReads([
        rowWrite('r1'),
        { op: 'updateResource', params: { path: { resourceId: 'page1' }, body: { name: 'x' } } },
        rowWrite('r2', { ifMatchFrom: { step: 1 } }),
      ])[2],
    ).toBe(1);
  });

  it('a Last Major Revision write takes its pre-image from its decision’s read', () => {
    const steps: PlannedStep[] = [
      {
        op: 'bridge.lmr',
        params: { body: { resourceId: 'page1', key: 'Last Major Revision', after: [] } },
      },
      {
        op: 'updatePropertyRow',
        params: { path: { resourceId: 'page1', propertyId: 'page1', rowId: 'page1' }, body: {} },
        options: { decisionFrom: { step: 1 }, ifMatchFrom: { step: 1, key: 'lmr' } },
      },
    ];
    expect(writeReads(steps)).toEqual([0, 0]);
  });

  it('a page write asked to read its blocks back reads twice (before, for its guard; after, to verify)', () => {
    const page = (verifyAfterWrite: boolean): PlannedStep => ({
      op: 'replaceDocumentBlocks',
      params: { path: { resourceId: 'page1', documentId: 'doc1' }, body: { blocks: [] } },
      options: verifyAfterWrite ? { verifyAfterWrite: true } : {},
    });
    expect(writeReads([page(false)])).toEqual([1]);
    expect(writeReads([page(true)])).toEqual([2]);
  });
});

describe('verifyReads: the verify step’s reads as it makes them', () => {
  it('a page once however many targets read it; a listing once per parent; a document each', () => {
    expect(
      verifyReads([
        {
          kind: 'resource',
          resourceId: 'a',
          placement: { parentId: 'p' },
          fields: { name: 'x', parentId: 'p' },
        },
        { kind: 'resource', resourceId: 'b', placement: { parentId: 'p' }, fields: { name: 'y', tags: [] } },
        { kind: 'registered', resourceId: 'a' },
        { kind: 'registered', resourceId: 'a' },
        { kind: 'sidebar', resourceId: 'a' },
        { kind: 'facts', resourceId: 'c' },
        { kind: 'blocks', resourceId: 'a', documentId: 'd1' },
        { kind: 'blocks', resourceId: 'a', documentId: 'd2' },
      ]),
    ).toBe(1 /* the listing of p */ + 2 /* pages a and c */ + 2 /* two documents */);
  });
});
