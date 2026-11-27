// Helpers for the log page specs. They talk to the real server through its public API.
import { randomBytes } from 'node:crypto';
import { newPollId, toB64u, type JoinResponse, type PollDef } from '@sealed/protocol/core';
import { deriveAdmin, newAdminSecret } from '@sealed/protocol/crypto';
import { makePollDef } from '@sealed/protocol/testing';

async function post(origin: string, path: string, body: unknown): Promise<Response> {
  return fetch(`${origin}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
}

/** Creates a poll through the API and returns its id. */
export async function createPoll(origin: string, overrides: Partial<PollDef> = {}): Promise<string> {
  const id = newPollId();
  const admin = deriveAdmin(newAdminSecret(), id);
  const res = await post(origin, '/api/polls', {
    poll_id: id,
    def: makePollDef(overrides),
    seal_pk: toB64u(admin.sealPk),
    admin_hash: admin.adminHash,
  });
  if (res.status !== 201 && res.status !== 200) throw new Error(`create poll answered ${res.status}: ${await res.text()}`);
  return id;
}

/** Joins a link poll with a random commitment. Returns the real receipt. */
export async function joinPoll(origin: string, id: string): Promise<JoinResponse> {
  const commitment = `0x00${randomBytes(31).toString('hex')}`;
  const res = await post(origin, `/api/polls/${id}/join`, { commitment });
  if (!res.ok) throw new Error(`join answered ${res.status}: ${await res.text()}`);
  return (await res.json()) as JoinResponse;
}

export async function serverKey(origin: string): Promise<{ key_id: string; pk: string; alg: string }> {
  const res = await fetch(`${origin}/.well-known/sealed-key.json`);
  return (await res.json()) as { key_id: string; pk: string; alg: string };
}

// The shared `sealedServer` fixture sets limit variables the server does not read, so a spec that creates
// many polls would hit the 10 polls per hour limit. This spec file runs its own server with the real names.
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test as base } from './fixtures.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

async function launch(dataDir: string): Promise<{ child: ChildProcess; origin: string }> {
  const env = {
    ...process.env,
    SEALED_PORT: '0',
    SEALED_HOST: '127.0.0.1',
    SEALED_DATA_DIR: dataDir,
    SEALED_LIMIT_CREATE: '100000',
    SEALED_LIMIT_JOIN: '100000',
    SEALED_LIMIT_JOIN_PER_POLL: '100000',
    SEALED_LIMIT_BALLOT: '100000',
    SEALED_LIMIT_READ: '100000',
    SEALED_LIMIT_ADMIN: '100000',
  };
  const child = spawn(process.execPath, [join(root, 'packages/server/dist/main.js')], { cwd: root, env, stdio: ['ignore', 'ignore', 'pipe'] });
  let stderr = '';
  const origin = await new Promise<string>((ok, no) => {
    const timer = setTimeout(() => no(new Error(`the server did not start: ${stderr}`)), 120000);
    child.stderr!.on('data', (d: Buffer) => {
      stderr += d.toString();
      const m = /sealed listening on (http:\/\/[^\s"]+)/.exec(stderr);
      if (m) {
        clearTimeout(timer);
        ok(m[1]!);
      }
    });
    child.on('exit', (code) => no(new Error(`the server exited with ${String(code)}: ${stderr}`)));
  });
  for (let i = 0; i < 100; i++) {
    const r = await fetch(`${origin}/api/health`).catch(() => null);
    if (r?.status === 200) break;
    await new Promise((r2) => setTimeout(r2, 100));
  }
  return { child, origin };
}

export const test = base.extend<{ baseURL: string }, { logServer: { origin: string } }>({
  logServer: [
    // eslint-disable-next-line no-empty-pattern
    async ({}, use) => {
      const dataDir = await mkdtemp(join(tmpdir(), 'sealed-6b-'));
      const { child, origin } = await launch(dataDir);
      try {
        await use({ origin });
      } finally {
        child.kill('SIGTERM');
        await new Promise((r) => setTimeout(r, 300));
        child.kill('SIGKILL');
        await rm(dataDir, { recursive: true, force: true });
      }
    },
    { scope: 'worker', timeout: 300000 },
  ],
  baseURL: async ({ logServer }, use) => {
    await use(logServer.origin);
  },
});
