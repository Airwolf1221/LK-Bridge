/** W4b.2 (ADR 0121): the date the wiki became primary, as the frozen notice gives it (London; src/wiki/freeze.ts). */
export function frozenSince(since: number | null): string {
  if (since === null) return 'the switch-over';
  return new Date(since).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'Europe/London',
  });
}
