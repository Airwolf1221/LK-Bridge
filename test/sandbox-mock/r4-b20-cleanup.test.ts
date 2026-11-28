/**
 * R4 B20: a sandbox check's clean-up counts LegendKeeper's "already deleted" as cleaned, like a 404. The owner's
 * f12-direct run "failed" only because the index's cascade had already removed a page the clean-up then deleted:
 * LegendKeeper answered 409 ALREADY_DELETED, "The entity is already deleted.", and the governor raises that as an error
 * whose text is the message alone (the code is a property), so the check's test of the text for "ALREADY_DELETED"
 * missed it. The shared predicate (`alreadyGone`) reads the code too; the shared clean-up helper (`deleteProbe`) and
 * every check's clean-up use it. The faithful mock now answers a page's second delete as LegendKeeper does, so
 * f12-direct's dry run (test/sandbox-mock/f12-direct.test.ts) meets the live answer.
 */
import { describe, expect, it } from 'vitest';
import { fromLkResponse } from '../../src/lk/errors.js';
import { alreadyGone, deleteProbe, type RawLk } from '../sandbox/f4b-probe.js';

/** What the governor raises for a LegendKeeper error answer (the raw client's request goes through it). */
const lkError = (status: number, code: string, message: string) =>
  fromLkResponse({ status, body: { code, message, requestId: 'req-r4' }, opId: 'deleteResource' });

describe('alreadyGone (R4 B20)', () => {
  it('LegendKeeper’s 409 ALREADY_DELETED, as the governor raises it (the code a property, the text the message)', () => {
    const e = lkError(409, 'ALREADY_DELETED', 'The entity is already deleted.');
    expect(e.message).not.toMatch(/ALREADY_DELETED/); // why a test of the text alone missed it
    expect(alreadyGone(e)).toBe(true);
  });

  it('a 404 in either form, and the raw client’s own text form', () => {
    expect(alreadyGone(lkError(404, 'NOT_FOUND', 'Resource not found.'))).toBe(true);
    expect(alreadyGone(new Error('deleteResource: 404 NOT_FOUND Resource not found'))).toBe(true);
    expect(alreadyGone(new Error('deleteResource: 409 ALREADY_DELETED The entity is already deleted.'))).toBe(
      true,
    );
    expect(alreadyGone(new Error('The page is already deleted'))).toBe(true);
  });

  it('anything else is a real failure, to be reported', () => {
    expect(alreadyGone(lkError(409, 'HAS_CHILDREN', 'The resource has child resources.'))).toBe(false);
    expect(alreadyGone(lkError(500, 'INTERNAL', 'Something went wrong.'))).toBe(false);
    expect(alreadyGone(lkError(429, 'RATE_LIMITED', 'Rate limit exceeded.'))).toBe(false);
    expect(alreadyGone(new Error('fetch failed'))).toBe(false);
  });
});

describe('deleteProbe, the shared clean-up helper (R4 B20)', () => {
  const rawAnswering = (thrown: Error): RawLk => ({
    request: () => Promise.reject(thrown),
  });

  it('a page already deleted by a cascade counts as cleaned', async () => {
    await expect(
      deleteProbe(
        rawAnswering(lkError(409, 'ALREADY_DELETED', 'The entity is already deleted.')),
        'pg000001',
      ),
    ).resolves.toBeUndefined();
    await expect(
      deleteProbe(rawAnswering(lkError(404, 'NOT_FOUND', 'Resource not found.')), 'pg000001'),
    ).resolves.toBeUndefined();
  });

  it('any other failure is thrown, so the check reports what is left', async () => {
    await expect(
      deleteProbe(rawAnswering(lkError(500, 'INTERNAL', 'Something went wrong.')), 'pg000001'),
    ).rejects.toThrow('Something went wrong.');
  });
});
