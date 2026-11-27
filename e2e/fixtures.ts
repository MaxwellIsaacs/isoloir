// AGGREGATOR: written once by task 1.a. Only task 7.a may edit this file.
import { test as base, expect } from '@playwright/test';
import type { Page, Route } from '@playwright/test';
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export interface SealedServer {
  /** Current origin, for example http://127.0.0.1:41234. Stable across restart(). */
  readonly origin: string;
  readonly dataDir: string;
  /**
   * Stops the process and starts it again on the same port with the same data directory.
   * `env` replaces the extra environment of the new process (for example a test clock offset).
   */
  restart(env?: Record<string, string>): Promise<void>;
  stop(): Promise<void>;
}

interface Running {
  child: ChildProcess;
  origin: string;
  port: number;
}

async function waitFor<T>(what: string, fn: () => Promise<T | undefined>, ms: number): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn().catch(() => undefined);
    if (v !== undefined) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

async function startServer(dataDir: string, port: number, extraEnv: Record<string, string> = {}): Promise<Running> {
  const env = {
    ...process.env,
    SEALED_PORT: String(port),
    SEALED_HOST: '127.0.0.1',
    SEALED_DATA_DIR: dataDir,
    SEALED_LIMIT_CREATE: '100000',
    SEALED_LIMIT_JOIN: '100000',
    SEALED_LIMIT_JOIN_PER_POLL: '100000',
    SEALED_LIMIT_BALLOT: '100000',
    SEALED_LIMIT_READ: '100000',
    SEALED_LIMIT_ADMIN: '100000',
    ...extraEnv,
  };
  const child = spawn(process.execPath, [join(root, 'packages/server/dist/main.js')], { cwd: root, env, stdio: ['ignore', 'ignore', 'pipe'] });
  let stderr = '';
  let exited: number | null | undefined;
  child.on('exit', (code) => {
    exited = code ?? -1;
  });
  child.stderr!.on('data', (d: Buffer) => {
    stderr += d.toString();
  });
  const origin = await waitFor(
    'the sealed listening line',
    async () => {
      if (exited !== undefined) throw new Error(`server exited with ${exited}: ${stderr}`);
      const m = /sealed listening on (http:\/\/[^\s"]+)/.exec(stderr);
      return m ? m[1] : undefined;
    },
    120000,
  ).catch((e: unknown) => {
    child.kill('SIGKILL');
    throw e;
  });
  await waitFor(
    'GET /api/health',
    async () => {
      const r = await fetch(`${origin}/api/health`);
      return r.status === 200 ? true : undefined;
    },
    120000,
  );
  return { child, origin, port: Number(new URL(origin).port) };
}

function stopProcess(child: ChildProcess): Promise<void> {
  return new Promise((done) => {
    if (child.exitCode !== null || child.signalCode !== null) return done();
    const timer = setTimeout(() => child.kill('SIGKILL'), 5000);
    child.once('exit', () => {
      clearTimeout(timer);
      done();
    });
    child.kill('SIGTERM');
  });
}

export interface ThirdPartyRecorder {
  /** Every non-loopback URL a page tried to reach in this test. */
  urls: string[];
}

export interface MockRequest {
  method: string;
  url: URL;
  params: Record<string, string>;
  headers: Record<string, string>;
  json(): unknown;
  text(): string;
}
export interface MockResponse {
  status?: number;
  json?: unknown;
  body?: string | Buffer;
  headers?: Record<string, string>;
}
export type MockHandler = MockResponse | ((req: MockRequest) => MockResponse | Promise<MockResponse>);
export type MockHandlers = Record<string, MockHandler>;

function compile(key: string): { method: string | null; re: RegExp; params: string[] } {
  const m = /^([A-Z]+)\s+(\/.*)$/.exec(key);
  const method = m ? m[1]! : null;
  const path = m ? m[2]! : key;
  const params: string[] = [];
  const src = path
    .split('/')
    .map((seg) => {
      if (seg === '*') return '.*';
      if (seg.startsWith(':')) {
        params.push(seg.slice(1));
        return '([^/]+)';
      }
      return seg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    })
    .join('/');
  return { method, re: new RegExp(`^${src}$`), params };
}

/**
 * Fulfils `**\/api/**` and `**\/.well-known/**` requests from a handler map, so interface tasks can
 * test against a mocked server. Keys are `"GET /api/polls/:id"` (method optional, `:name` captures a
 * segment, `*` matches the rest). Unmatched requests answer 501 `{error: {code: "not_mocked"}}`.
 */
export async function mockApi(page: Page, handlers: MockHandlers): Promise<void> {
  // The footer of every page asks for the server key id. A spec's own handler for that path wins.
  const defaults: MockHandlers = {
    'GET /.well-known/sealed-key.json': { json: { key_id: '0123456789abcdef', pk: 'A'.repeat(43), alg: 'ed25519' } },
  };
  const merged: MockHandlers = { ...defaults, ...handlers };
  const table = Object.entries(merged).map(([key, handler]) => ({ ...compile(key), handler }));
  const serve = async (route: Route) => {
    const request = route.request();
    const url = new URL(request.url());
    for (const entry of table) {
      if (entry.method && entry.method !== request.method()) continue;
      const m = entry.re.exec(url.pathname);
      if (!m) continue;
      const params: Record<string, string> = {};
      entry.params.forEach((name, i) => {
        params[name] = decodeURIComponent(m[i + 1] ?? '');
      });
      const req: MockRequest = {
        method: request.method(),
        url,
        params,
        headers: request.headers(),
        json: () => JSON.parse(request.postData() ?? 'null'),
        text: () => request.postData() ?? '',
      };
      const res = typeof entry.handler === 'function' ? await entry.handler(req) : entry.handler;
      const headers = { 'content-type': 'application/json', ...(res.headers ?? {}) };
      await route.fulfill({
        status: res.status ?? 200,
        headers,
        body: res.body ?? JSON.stringify(res.json ?? {}),
      });
      return;
    }
    await route.fulfill({
      status: 501,
      contentType: 'application/json',
      body: JSON.stringify({ error: { code: 'not_mocked', message: `no mock for ${request.method()} ${url.pathname}` } }),
    });
  };
  await page.route('**/api/**', serve);
  await page.route('**/.well-known/**', serve);
}

type TestFixtures = {
  baseURL: string;
  noThirdParty: ThirdPartyRecorder;
  noConsoleErrors: void;
  /** Patterns of console error text a spec accepts. Extend with test.use({ consoleErrorAllow: [/.../] }). */
  consoleErrorAllow: RegExp[];
};
type WorkerFixtures = { sealedServer: SealedServer };

export const test = base.extend<TestFixtures, WorkerFixtures>({
  sealedServer: [
    // eslint-disable-next-line no-empty-pattern
    async ({}, use) => {
      const dataDir = await mkdtemp(join(tmpdir(), 'sealed-e2e-'));
      let running: Running | null = await startServer(dataDir, 0);
      let port = running.port;
      const server: SealedServer = {
        get origin() {
          return `http://127.0.0.1:${port}`;
        },
        dataDir,
        async restart(env) {
          if (running) await stopProcess(running.child);
          running = await startServer(dataDir, port, env);
          port = running.port;
        },
        async stop() {
          if (running) await stopProcess(running.child);
          running = null;
        },
      };
      try {
        await use(server);
      } finally {
        await server.stop();
        await rm(dataDir, { recursive: true, force: true });
      }
    },
    { scope: 'worker', timeout: 300000 },
  ],

  baseURL: async ({ sealedServer }, use) => {
    await use(sealedServer.origin);
  },

  noThirdParty: [
    async ({ context }, use) => {
      const recorder: ThirdPartyRecorder = { urls: [] };
      await context.route('**/*', async (route) => {
        const url = route.request().url();
        let ok: boolean;
        try {
          const u = new URL(url);
          ok = u.protocol === 'data:' || u.protocol === 'blob:' || ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname);
        } catch {
          ok = false;
        }
        if (ok) {
          await route.fallback();
        } else {
          recorder.urls.push(url);
          await route.abort('blockedbyclient');
        }
      });
      await use(recorder);
      expect(recorder.urls, `third-party requests were attempted:\n${recorder.urls.join('\n')}`).toEqual([]);
    },
    { auto: true },
  ],

  consoleErrorAllow: [[], { option: true }],

  noConsoleErrors: [
    async ({ context, consoleErrorAllow }, use) => {
      const problems: string[] = [];
      const watch = (page: Page) => {
        page.on('pageerror', (err) => problems.push(`pageerror: ${err.message}`));
        page.on('console', (msg) => {
          if (msg.type() !== 'error') return;
          const text = msg.text();
          if (consoleErrorAllow.some((re) => re.test(text))) return;
          problems.push(`console.error: ${text}`);
        });
      };
      context.pages().forEach(watch);
      context.on('page', watch);
      await use();
      expect(problems, `the page reported errors:\n${problems.join('\n')}`).toEqual([]);
    },
    { auto: true },
  ],
});

export { expect };
