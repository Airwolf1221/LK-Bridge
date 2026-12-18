/**
 * End to end, without a browser: the REAL bridge (auth, runtime, admin API, SSE stream) on a local port with a mock
 * LegendKeeper, and the REAL dashboard code in jsdom talking to it over HTTP, with a real EventSource-style stream.
 * The Overview and Request Budgets load from the bridge and go live on its stream. (test/e2e/ repeats the key flows
 * in a real browser; this one runs in `npm run ci`. W7a.5, ADR 0145: the live job it followed went with the engine.)
 */
import { request } from 'node:http';
import type * as RTL from '@testing-library/react';
import type UserEvent from '@testing-library/user-event';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { apiConfig } from '../../ui/src/api';
import { App } from '../../ui/src/app';
import type { SourceFactory, SourceLike } from '../../ui/src/stream';
import type { SessionInfo } from '../../ui/src/types';
import { systemClock } from '../../src/lk/index.js';
import { LkModel } from '../jobs/lk-model.js';
import { PUBLIC_URL, startAdminStack, type AdminStack } from '../admin/helpers.js';

// Node environment on purpose: the bridge's own start-up code resolves file URLs with Node's `URL`, which a jsdom
// environment replaces. The bridge starts first; a jsdom window is installed afterwards for React and Testing Library.
let R: typeof RTL;
let userEvent: typeof UserEvent;
let screen: typeof RTL.screen;
let waitFor: typeof RTL.waitFor;
let within: typeof RTL.within;

const realFetch = globalThis.fetch;
let stack: AdminStack;
const model = new LkModel(() => systemClock.now());
model.seedResource('res1', {
  name: 'Kingdom',
  blocks: [{ kind: 'paragraph', content: [{ text: 'Hello' }] }],
});

/** An EventSource over node:http, sending the owner's cookie: what the browser does for the real dashboard. */
class NodeSource implements SourceLike {
  onerror: ((e: Event) => void) | null = null;
  onopen: ((e: Event) => void) | null = null;
  readyState = 0;
  private readonly handlers = new Map<string, ((e: MessageEvent<string>) => void)[]>();
  private req: ReturnType<typeof request>;
  constructor(path: string) {
    const u = new URL(stack.base);
    this.req = request(
      {
        host: u.hostname,
        port: u.port,
        path,
        headers: { cookie: stack.cookie, accept: 'text/event-stream' },
      },
      (res) => {
        this.readyState = 1;
        this.onopen?.(new Event('open'));
        let buf = '';
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => {
          buf += chunk;
          let i: number;
          while ((i = buf.indexOf('\n\n')) >= 0) {
            const raw = buf.slice(0, i);
            buf = buf.slice(i + 2);
            let event = 'message';
            let data = '';
            for (const line of raw.split('\n')) {
              if (line.startsWith('event: ')) event = line.slice(7);
              else if (line.startsWith('data: ')) data += line.slice(6);
            }
            if (data) for (const h of this.handlers.get(event) ?? []) h({ data } as MessageEvent<string>);
          }
        });
      },
    );
    this.req.on('error', () => undefined);
    this.req.end();
  }
  addEventListener(type: string, l: (e: MessageEvent<string>) => void): void {
    this.handlers.set(type, [...(this.handlers.get(type) ?? []), l]);
  }
  close(): void {
    this.readyState = 2;
    this.req.destroy();
  }
}
const createSource: SourceFactory = (url) => new NodeSource(url);

beforeAll(async () => {
  stack = await startAdminStack({
    respond: model.respond,
    admin: { budgetPushMs: 100, streamHeartbeatMs: 500 },
  });
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<!doctype html><html><body></body></html>', {
    url: `${PUBLIC_URL}/ui/`,
    pretendToBeVisual: true,
  });
  const g = globalThis as Record<string, unknown>;
  g.window = dom.window;
  g.document = dom.window.document;
  // Everything else a component or Testing Library reaches for, except what Node already has (URL, fetch, …).
  for (const key of Object.getOwnPropertyNames(dom.window)) {
    if (key in g || key.startsWith('_')) continue;
    try {
      g[key] = (dom.window as unknown as Record<string, unknown>)[key];
    } catch {
      // read-only on this platform: skip
    }
  }
  Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true });
  g.IS_REACT_ACT_ENVIRONMENT = true;
  R = await import('@testing-library/react');
  userEvent = (await import('@testing-library/user-event')).default;
  await import('@testing-library/jest-dom/vitest');
  ({ screen, waitFor, within } = R);
});
afterEach(() => R?.cleanup());
afterAll(async () => {
  vi.unstubAllGlobals();
  R?.cleanup();
  await stack?.close();
});

async function mount(path: string) {
  // The page's fetch() reaches the real bridge with the owner's cookie and the Origin a browser would send.
  // Only the page's own (relative) requests are redirected: the bridge's calls to the mock LegendKeeper share this global.
  vi.stubGlobal('fetch', (input: string | URL | Request, init: RequestInit = {}) =>
    typeof input === 'string' && input.startsWith('/')
      ? realFetch(`${stack.base}${input}`, {
          ...init,
          headers: { ...(init.headers as Record<string, string>), cookie: stack.cookie, origin: PUBLIC_URL },
        })
      : realFetch(input, init),
  );
  apiConfig.base = '';
  const sessionRes = await realFetch(`${stack.base}/api/admin/session`, {
    headers: { cookie: stack.cookie },
  });
  const session = (await sessionRes.json()) as SessionInfo;
  apiConfig.csrfToken = session.csrfToken;
  window.history.replaceState({}, '', path);
  return R.render(<App session={session} createSource={createSource} />);
}

/** A link in the main navigation, its sidebar group opened first if it is closed (v3 F3c). */
async function nav(user: ReturnType<typeof UserEvent.setup>, name: RegExp): Promise<HTMLElement> {
  const main = screen.getByRole('navigation', { name: 'Main' });
  const link = within(main).getByRole('link', { name, hidden: true });
  const closed = link.closest<HTMLElement>('ul[hidden]');
  if (closed) await user.click(main.querySelector<HTMLElement>(`[aria-controls="${closed.id}"]`)!);
  return link;
}

describe('the real dashboard on the real bridge', { timeout: 40_000 }, () => {
  // W7a.5 (ADR 0145): the job engine went, and with it the live job this once followed; the pages left still load
  // from the real bridge and go live on its stream.
  it('opens the Overview, goes live, and reaches Request Budgets through the sidebar', async () => {
    const user = userEvent.setup();
    await mount('/ui');
    expect(await screen.findByRole('heading', { level: 1, name: 'Overview' })).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByRole('status', { name: /Live updates: Live/ })).toBeInTheDocument(),
    );
    await user.click(await nav(user, /^Request Budgets/));
    expect(await screen.findByRole('heading', { level: 1, name: 'Request Budgets' })).toBeInTheDocument();
    await waitFor(() => expect(document.querySelector('[data-tier="write-min"]')).not.toBeNull());
  });
});
