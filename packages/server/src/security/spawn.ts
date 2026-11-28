// Shared helper for the 8.a security suite: starts the real server as a child process, from
// source through tsx (the test stage runs before any dist exists), and talks to it over http.
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
export const repoRoot = join(here, '..', '..', '..', '..');
export const serverMain = join(here, '..', 'main.ts');
export const launcher = join(here, '..', 'testing', 'launch.ts');
export const artifactsDir = join(repoRoot, 'packages', 'zk', 'artifacts');

export interface SpawnOptions {
  /** Variables the child gets, in addition to nothing else (unless `inheritEnv`). */
  env?: Record<string, string>;
  dataDir?: string;
  /** Pass the parent environment through (the default). With false the child runs under `env -i`. */
  inheritEnv?: boolean;
  /** Run the test launcher with these parameters instead of main.ts. */
  launch?: { artifactDir?: string; tamperedVector?: boolean };
  /** Do not wait for the listening line; resolve when the process exits instead. */
  expectExit?: boolean;
}

export interface Running {
  origin: string;
  port: number;
  dataDir: string;
  child: ChildProcess;
  stderr(): string;
  /** SIGKILL (default) or another signal, resolves when the process is gone. */
  kill(signal?: NodeJS.Signals): Promise<void>;
  /** Removes the data directory (only when this helper created it). */
  cleanup(): void;
}

export interface Exited {
  code: number | null;
  stderr: string;
  port: number;
  dataDir: string;
  cleanup(): void;
}

export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const port = (s.address() as { port: number }).port;
      s.close(() => resolve(port));
    });
  });
}

export function tmpDir(prefix = 'sealed-sec-'): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

const HIGH_LIMITS: Record<string, string> = {
  SEALED_LIMIT_CREATE: '100000',
  SEALED_LIMIT_JOIN: '100000',
  SEALED_LIMIT_JOIN_PER_POLL: '100000',
  SEALED_LIMIT_BALLOT: '100000',
  SEALED_LIMIT_READ: '100000',
  SEALED_LIMIT_ADMIN: '100000',
};
/** Limits high enough that a test which is not about limits never meets one. */
export const noLimits = HIGH_LIMITS;

function childEnv(opts: SpawnOptions, port: number, dataDir: string): { command: string; args: string[]; env: NodeJS.ProcessEnv } {
  const own: Record<string, string> = { SEALED_PORT: String(port), SEALED_HOST: '127.0.0.1', SEALED_DATA_DIR: dataDir, ...opts.env };
  const entry = opts.launch ? [launcher, JSON.stringify(opts.launch)] : [serverMain];
  const nodeArgs = ['--import', 'tsx', ...entry];
  if (opts.inheritEnv === false) {
    // `env -i`: nothing from the parent. The reference string directory is bb.js's own variable and is
    // passed only so the box's cached copy is found; it is not a Sealed setting and cannot change a verdict.
    const keep: Record<string, string> = { ...own };
    if (process.env.CRS_PATH) keep.CRS_PATH = process.env.CRS_PATH;
    return { command: '/usr/bin/env', args: ['-i', ...Object.entries(keep).map(([k, v]) => `${k}=${v}`), process.execPath, ...nodeArgs], env: {} };
  }
  return { command: process.execPath, args: nodeArgs, env: { ...process.env, ...own } };
}

async function start(opts: SpawnOptions) {
  const port = await freePort();
  const ownsDir = opts.dataDir === undefined;
  const dataDir = opts.dataDir ?? tmpDir();
  const { command, args, env } = childEnv(opts, port, dataDir);
  const child = spawn(command, args, { cwd: repoRoot, env, stdio: ['ignore', 'ignore', 'pipe'] });
  const err = { text: '' };
  const exited: { code: number | null | undefined } = { code: undefined };
  child.stderr!.on('data', (d: Buffer) => {
    err.text += d.toString();
  });
  child.once('exit', (code, signal) => {
    exited.code = code ?? (signal ? -1 : null);
  });
  return { child, port, dataDir, ownsDir, err, exited };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * The poll view's counts are quantised to whole seconds (task 9.a, services/polls). A test that
 * reads the view right after a write waits for the next second so it sees the write.
 */
export const nextCountsBin = async (): Promise<void> => {
  await sleep(1000 - (Date.now() % 1000) + 20);
};

/** Starts the server and waits for its listening line and a healthy /api/health. */
export async function spawnServer(opts: SpawnOptions = {}): Promise<Running> {
  const s = await start(opts);
  const cleanup = () => {
    if (s.ownsDir) rmSync(s.dataDir, { recursive: true, force: true });
  };
  const deadline = Date.now() + 90_000;
  let origin: string | undefined;
  while (origin === undefined) {
    if (s.exited.code !== undefined) {
      cleanup();
      throw new Error(`server exited with ${String(s.exited.code)} before listening:\n${s.err.text}`);
    }
    const m = /sealed listening on (http:\/\/[^\s"]+)/.exec(s.err.text);
    if (m) origin = m[1];
    else if (Date.now() > deadline) {
      s.child.kill('SIGKILL');
      cleanup();
      throw new Error(`server did not listen in time:\n${s.err.text}`);
    } else await sleep(50);
  }
  const running: Running = {
    origin,
    port: s.port,
    dataDir: s.dataDir,
    child: s.child,
    stderr: () => s.err.text,
    async kill(signal: NodeJS.Signals = 'SIGKILL') {
      if (s.exited.code !== undefined) return;
      const gone = new Promise<void>((resolve) => s.child.once('exit', () => resolve()));
      s.child.kill(signal);
      await gone;
    },
    cleanup,
  };
  return running;
}

/** Starts the server expecting it to refuse: resolves with its exit code once it is gone (killed after 60 s). */
export async function spawnUntilExit(opts: SpawnOptions = {}): Promise<Exited> {
  const s = await start(opts);
  const code = await new Promise<number | null>((resolve) => {
    const timer = setTimeout(() => s.child.kill('SIGKILL'), 60_000);
    s.child.once('exit', (c) => {
      clearTimeout(timer);
      resolve(c);
    });
  });
  return { code, stderr: s.err.text, port: s.port, dataDir: s.dataDir, cleanup: () => (s.ownsDir ? rmSync(s.dataDir, { recursive: true, force: true }) : undefined) };
}

export interface HttpResult {
  status: number;
  headers: Headers;
  text: string;
  json: any; // eslint-disable-line @typescript-eslint/no-explicit-any
}

/** Extra headers added to every request and a place that records every response, for the privacy tests. */
export const trace: { headers: Record<string, string>; responses: HttpResult[] | null } = { headers: {}, responses: null };

/** One request, never throws on a non 2xx status. `body` objects are sent as JSON. */
export async function http(origin: string, method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<HttpResult> {
  const init: RequestInit = { method, headers: { ...(body !== undefined && typeof body !== 'string' ? { 'content-type': 'application/json' } : {}), ...trace.headers, ...headers } };
  if (body !== undefined) init.body = typeof body === 'string' ? body : JSON.stringify(body);
  const res = await fetch(origin + path, init);
  const text = await res.text();
  let json: unknown = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* not json */
  }
  const out = { status: res.status, headers: res.headers, text, json };
  trace.responses?.push(out);
  return out;
}

import { connect } from 'node:net';

/** True when nothing accepts connections on the port. */
export function refused(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const sock = connect({ port, host: '127.0.0.1' });
    sock.once('connect', () => {
      sock.destroy();
      resolve(false);
    });
    sock.once('error', () => resolve(true));
  });
}
