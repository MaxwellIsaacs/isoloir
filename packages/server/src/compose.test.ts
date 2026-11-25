import { spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, connect } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it, vi } from 'vitest';

// `npm test` runs before the build, so the package entry points (which point at dist) do not
// exist yet. The code under test gets the sources of the same modules instead.
vi.mock('@sealed/protocol/core', () => import('../../protocol/src/core/index.js'));
vi.mock('@sealed/protocol/crypto', () => import('../../protocol/src/crypto/index.js'));
vi.mock('@sealed/protocol/log', () => import('../../protocol/src/log/index.js'));
vi.mock('@sealed/protocol/testing', () => import('../../protocol/src/testing/index.js'));
vi.mock('@sealed/zk/node', () => import('../../zk/src/node.js'));

import type { SelfTestVector } from '@sealed/zk/node';
import { compose } from './compose.js';
import { loadConfig } from './config.js';

const here = dirname(fileURLToPath(import.meta.url));
const pkg = join(here, '..');
const artifacts = join(pkg, '..', 'zk', 'artifacts');
const root = join(pkg, '..', '..');
// The launcher runs from source through tsx (which follows the root tsconfig paths), because
// `npm test` runs before any dist exists.
const launcher = join(here, 'testing', 'launch.ts');

const dirs: string[] = [];
function tmp(): string {
  const d = mkdtempSync(join(tmpdir(), 'sealed-compose-'));
  dirs.push(d);
  return d;
}
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const port = (s.address() as { port: number }).port;
      s.close(() => resolve(port));
    });
  });
}

function refused(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const sock = connect({ port, host: '127.0.0.1' });
    sock.once('connect', () => {
      sock.destroy();
      resolve(false);
    });
    sock.once('error', () => resolve(true));
  });
}

function copyArtifacts(): string {
  const dir = tmp();
  for (const f of readdirSync(artifacts)) copyFileSync(join(artifacts, f), join(dir, f));
  return dir;
}

/** Runs the server through the test launcher and waits for it to exit. */
async function runLauncher(arg: object): Promise<{ code: number | null; stderr: string; port: number; listened: boolean }> {
  const port = await freePort();
  const child = spawn(process.execPath, ['--import', 'tsx', launcher, JSON.stringify(arg)], {
    cwd: root,
    env: { ...process.env, SEALED_PORT: String(port), SEALED_HOST: '127.0.0.1', SEALED_DATA_DIR: tmp() },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', (d: Buffer) => (stderr += d.toString()));
  const code = await new Promise<number | null>((resolve) => {
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
    }, 60000);
    child.once('exit', (c) => {
      clearTimeout(timer);
      resolve(c);
    });
  });
  const listened = stderr.includes('sealed listening');
  return { code, stderr, port, listened };
}

describe('compose', () => {
  it('compose runs the verifier self test before returning', async () => {
    const dataDir = tmp();
    const config = loadConfig({ SEALED_DATA_DIR: dataDir, SEALED_PORT: '0' });
    const vector = JSON.parse(readFileSync(join(artifacts, 'selftest.json'), 'utf8')) as SelfTestVector;
    const tampered = { ...vector, pub: { ...vector.pub, signal: `0x${'00'.repeat(31)}09` as typeof vector.pub.signal } };
    // A vector the real proof does not match must stop compose: the self test is part of it.
    await expect(compose(config, { zk: { threads: 1 }, selfTestVector: tampered })).rejects.toThrow(/self[- ]test|does not verify/i);
    expect(existsSync(join(dataDir, 'sealed.db'))).toBe(false);
    const ctx = await compose(config, { zk: { threads: 1 } });
    try {
      expect(ctx.verifier.state()).toBe('ready');
      expect(ctx.signer.keyId).toMatch(/^[0-9a-f]{16}$/);
      expect(ctx.limits).toBe(config.limits);
      expect(ctx.clock()).toBeInstanceOf(Date);
      expect(typeof ctx.bus.emit).toBe('function');
    } finally {
      await ctx.close();
    }
  });

  it('the server exits non zero and never listens when the circuit artifact is corrupt', async () => {
    const dir = copyArtifacts();
    const file = join(dir, 'sealed_ballot.json');
    const bytes = readFileSync(file);
    bytes[Math.floor(bytes.length / 2)]! ^= 1;
    writeFileSync(file, bytes);
    const r = await runLauncher({ artifactDir: dir });
    expect(r.code).toBe(1);
    expect(r.listened).toBe(false);
    expect(await refused(r.port)).toBe(true);
    expect(r.stderr).toContain('"event":"fatal"');
    expect(r.stderr).toMatch(/circuit artifact/);
  });

  it('the server exits non zero when the self test vector is tampered with', async () => {
    const dir = copyArtifacts();
    mkdirSync(dir, { recursive: true });
    const r = await runLauncher({ artifactDir: dir, tamperedVector: true });
    expect(r.code).toBe(1);
    expect(r.listened).toBe(false);
    expect(await refused(r.port)).toBe(true);
    expect(r.stderr).toContain('"event":"fatal"');
    expect(r.stderr).toMatch(/self ?test|does not verify/i);
  });
});
