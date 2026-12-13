/**
 * W2b.1 (ADR 0109): the CI's image budgets run only when the image code changes, and the decision errs towards running.
 */
import { describe, expect, it } from 'vitest';
import { decide, imageFiles } from '../../scripts/ci-image-changes.js';

describe('which changes are image code', () => {
  it('takes the image pass, the image store, the image pipeline, the image perf world and budgets, and the workflow', () => {
    const image = [
      'src/wiki/import/images.ts',
      'src/wiki/images/store.ts',
      'src/wiki/images/sub/deep.ts',
      'src/images/convert.ts',
      'test/wiki/perf/images.perf.ts',
      'test/wiki/perf/image-probe.ts',
      'test/wiki/perf/imagegen.ts',
      'test/wiki/perf/lkworld.ts',
      'vitest.perf.config.ts',
      '.github/workflows/ci.yml',
      'scripts/ci-image-changes.ts',
    ];
    const other = [
      'src/wiki/import/importer.ts',
      'src/wiki/import/rulings.ts',
      'src/wiki/service.ts',
      'src/imagesx/thing.ts',
      'test/wiki/perf/import.perf.ts',
      'test/wiki/perf/budgets.perf.ts',
      'test/wiki/import/images.test.ts',
      'docs/design/W-wiki.md',
      '.github/actions/setup/action.yml',
    ];
    expect(imageFiles([...image, ...other])).toEqual(image);
  });
});

describe('the decision', () => {
  it('skips the image budgets for a pull request that touches no image code', () => {
    expect(decide('pull_request', 'abc', 'def', ['src/wiki/import/rulings.ts'])).toEqual({
      images: false,
      why: 'no image code among the 1 changed files',
    });
  });

  it('runs them for a pull request or push that does', () => {
    expect(decide('pull_request', 'abc', 'def', ['src/images/store.ts']).images).toBe(true);
    expect(decide('push', 'abc', 'def', ['.github/workflows/ci.yml']).images).toBe(true);
  });

  it('runs them whenever it cannot tell', () => {
    expect(decide('workflow_dispatch', '', '', null).images).toBe(true);
    expect(decide('schedule', 'abc', 'def', []).images).toBe(true);
    expect(decide('push', '0000000000000000000000000000000000000000', 'def', null).images).toBe(true);
    expect(decide('pull_request', 'abc', 'def', null).images).toBe(true);
  });
});
