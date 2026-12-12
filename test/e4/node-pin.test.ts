/**
 * v2 E4 (backlog 7): CI runs exactly the server's Node. `.nvmrc` (which CI's setup-node reads) names the version
 * deploy/install-node.sh installs by default, and both are Node 24 (package.json's engines).
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const file = (p: string) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');

describe('the Node version CI uses', () => {
  it('is the one the server installs, Node 24', () => {
    const nvmrc = file('.nvmrc').trim();
    const installer = /NODE_VERSION="\$\{NODE_VERSION:-(v\d+\.\d+\.\d+)\}"/.exec(
      file('deploy/install-node.sh'),
    )?.[1];
    expect(nvmrc).toBe(installer);
    expect(nvmrc).toMatch(/^v24\./);
    // W1: every job sets Node up through the shared action, which reads .nvmrc.
    expect(file('.github/actions/setup/action.yml')).toMatch(/node-version-file: \.nvmrc/);
    const ci = file('.github/workflows/ci.yml');
    expect(ci).not.toMatch(/actions\/setup-node/);
    expect(ci.match(/- uses: \.\/\.github\/actions\/setup$/gm)?.length).toBe(
      ci.match(/^ {2}[a-z0-9-]+:\n {4}runs-on/gm)!.length - 1,
    );
    expect((JSON.parse(file('package.json')) as { engines: { node: string } }).engines.node).toBe('>=24');
  });
});
