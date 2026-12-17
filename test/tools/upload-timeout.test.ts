/**
 * UPLOAD_PUT_TIMEOUT_MS: a long transfer's own deadline (default 120 s), validated at start-up, instead of the governor's
 * 30-second LegendKeeper request timeout. W7a.2 (ADR 0145): the signed-URL PUT that first used it went with
 * lk_upload_image; FB-072 (ADR 0149) bounds a ChatGPT file's download by it, and the governor keeps its per-call
 * deadline for W6.
 */
import { describe, expect, it } from 'vitest';
import { ConfigError, DEFAULT_TOOLS_SETTINGS, loadToolsConfig } from '../../src/config/index.js';
import { setup, track } from '../unit/governor-helpers.js';

describe('UPLOAD_PUT_TIMEOUT_MS', () => {
  it('defaults to 120 s and is validated at start-up', () => {
    expect(loadToolsConfig({}).upload.putTimeoutMs).toBe(120_000);
    expect(DEFAULT_TOOLS_SETTINGS.upload.putTimeoutMs).toBe(120_000);
    expect(loadToolsConfig({ UPLOAD_PUT_TIMEOUT_MS: '300000' }).upload.putTimeoutMs).toBe(300_000);
    for (const bad of ['1000', '600001', 'soon', '1.5']) {
      expect(() => loadToolsConfig({ UPLOAD_PUT_TIMEOUT_MS: bad }), bad).toThrow(ConfigError);
    }
    try {
      loadToolsConfig({ UPLOAD_PUT_TIMEOUT_MS: 'soon' });
    } catch (e) {
      expect((e as Error).message).toContain('UPLOAD_PUT_TIMEOUT_MS');
      expect((e as Error).message).not.toContain('soon');
    }
  });

  it('the governor honours a per-call deadline instead of requestTimeoutMs', async () => {
    const hang = (env: ReturnType<typeof setup>) =>
      env.setResponder((req, i) =>
        i === 0
          ? new Promise<Response>((_, reject) =>
              req.signal?.addEventListener('abort', () => reject(req.signal?.reason as Error)),
            )
          : new Response('{}', { status: 200 }),
      );
    // Longer than the 30 s default: not aborted at 30 s, aborted at 120 s.
    const env = setup({ requestTimeoutMs: 30_000 });
    hang(env);
    const p = track(env.call({ timeoutMs: 120_000 }));
    await env.clock.advance(30_001);
    expect(env.seen[0]!.signal?.aborted).toBe(false);
    await env.clock.advance(90_000);
    expect(env.seen[0]!.signal?.aborted).toBe(true);
    await env.clock.advance(2_000);
    expect(p.done && !p.error).toBe(true);
    // Without one, the governor's own timeout still applies.
    const env2 = setup({ requestTimeoutMs: 30_000 });
    hang(env2);
    track(env2.call());
    await env2.clock.advance(30_000);
    expect(env2.seen[0]!.signal?.aborted).toBe(true);
  });
});
