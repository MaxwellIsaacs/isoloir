// Helpers for the 9.a audits: a server whose log and database the test can read, and a recorder of
// every request and response a browser context makes.
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { BrowserContext } from '@playwright/test';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export interface AuditServer {
  origin: string;
  dataDir: string;
  stderr(): string;
  stop(): Promise<void>;
}

/** Headers a test sends on every request so it can look for them afterwards. */
export const PROBE_ADDRESS = '203.0.113.77';
export const PROBE_AGENT = 'SealedPrivacyProbe/9.9 (distinctive)';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Starts the built server as a child process with its own data directory, trusting the proxy header. */
export async function startAuditServer(extraEnv: Record<string, string> = {}): Promise<AuditServer> {
  const dataDir = mkdtempSync(join(tmpdir(), 'sealed-9a-'));
  const env = {
    ...process.env,
    SEALED_PORT: '0',
    SEALED_HOST: '127.0.0.1',
    SEALED_DATA_DIR: dataDir,
    SEALED_TRUST_PROXY: '1',
    SEALED_LIMIT_CREATE: '100000',
    SEALED_LIMIT_JOIN: '100000',
    SEALED_LIMIT_JOIN_PER_POLL: '100000',
    SEALED_LIMIT_BALLOT: '100000',
    SEALED_LIMIT_READ: '100000',
    SEALED_LIMIT_ADMIN: '100000',
    ...extraEnv,
  };
  const child: ChildProcess = spawn(process.execPath, [join(root, 'packages/server/dist/main.js')], { cwd: root, env, stdio: ['ignore', 'ignore', 'pipe'] });
  let stderr = '';
  let exited: number | null | undefined;
  child.stderr!.on('data', (d: Buffer) => {
    stderr += d.toString();
  });
  child.on('exit', (code) => {
    exited = code ?? -1;
  });
  const deadline = Date.now() + 120_000;
  let origin: string | undefined;
  while (!origin) {
    if (exited !== undefined) throw new Error(`server exited with ${exited}: ${stderr}`);
    const m = /sealed listening on (http:\/\/[^\s"]+)/.exec(stderr);
    if (m) origin = m[1];
    else if (Date.now() > deadline) {
      child.kill('SIGKILL');
      throw new Error(`server did not listen in time:\n${stderr}`);
    } else await sleep(50);
  }
  for (;;) {
    const r = await fetch(`${origin}/api/health`).catch(() => null);
    if (r && r.status === 200 && ((await r.json()) as { verifier: string }).verifier === 'ready') break;
    if (Date.now() > deadline) throw new Error('the verifier did not become ready');
    await sleep(200);
  }
  return {
    origin,
    dataDir,
    stderr: () => stderr,
    async stop() {
      if (child.exitCode === null && child.signalCode === null) {
        await new Promise<void>((done) => {
          const t = setTimeout(() => child.kill('SIGKILL'), 5000);
          child.once('exit', () => {
            clearTimeout(t);
            done();
          });
          child.kill('SIGTERM');
        });
      }
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

export interface Exchange {
  /** Which browser context made it. */
  who: string;
  method: string;
  url: string;
  resourceType: string;
  requestHeaders: Record<string, string>;
  postData: string;
  status: number;
  responseHeaders: Record<string, string>;
  /** Response body as text, empty for binary or streamed bodies. */
  body: string;
  bodyBytes: number;
  /** When the request was issued, as the test process saw it. */
  at: number;
}

/** Records every exchange of a context, including headers the browser adds on its own. */
export function record(context: BrowserContext, who: string, into: Exchange[]): void {
  context.on('request', (req) => {
    const ex: Exchange = {
      who,
      method: req.method(),
      url: req.url(),
      resourceType: req.resourceType(),
      requestHeaders: {},
      postData: req.postData() ?? '',
      status: 0,
      responseHeaders: {},
      body: '',
      bodyBytes: 0,
      at: Date.now(),
    };
    into.push(ex);
    void (async () => {
      try {
        ex.requestHeaders = await req.allHeaders();
        const res = await req.response();
        if (!res) return;
        ex.status = res.status();
        ex.responseHeaders = await res.allHeaders();
        const type = ex.responseHeaders['content-type'] ?? '';
        if (/json|text|javascript|svg|event-stream/.test(type) && !/event-stream/.test(type)) {
          const buf = await res.body().catch(() => Buffer.alloc(0));
          ex.bodyBytes = buf.length;
          ex.body = buf.toString('utf8');
        } else {
          const sizes = await req.sizes().catch(() => null);
          ex.bodyBytes = sizes?.responseBodySize ?? 0;
        }
      } catch {
        // a navigation away aborts late requests; the record keeps what it has
      }
    })();
  });
}

/** Everything in an exchange that was sent to the server, as one searchable string. */
export function sentText(ex: Exchange): string {
  return `${ex.method} ${ex.url}\n${Object.entries(ex.requestHeaders)
    .map(([k, v]) => `${k}: ${v}`)
    .join('\n')}\n${ex.postData}`;
}

/** Headers any browser sends on its own; nothing in them is chosen by the app. */
export const STANDARD_REQUEST_HEADERS = new Set([
  ':authority',
  ':method',
  ':path',
  ':scheme',
  'accept',
  'accept-encoding',
  'accept-language',
  'cache-control',
  'connection',
  'content-length',
  'content-type',
  'host',
  'origin',
  'pragma',
  'priority',
  'purpose',
  'referer',
  'sec-ch-ua',
  'sec-ch-ua-mobile',
  'sec-ch-ua-platform',
  'sec-fetch-dest',
  'sec-fetch-mode',
  'sec-fetch-site',
  'sec-purpose',
  'upgrade-insecure-requests',
  'user-agent',
  'x-forwarded-for',
]);

export const isApi = (ex: Exchange): boolean => new URL(ex.url).pathname.startsWith('/api/');

/** Waits for the next whole second: the server quantises counts and events to seconds. */
export async function nextSecond(): Promise<void> {
  await sleep(1000 - (Date.now() % 1000) + 20);
}
