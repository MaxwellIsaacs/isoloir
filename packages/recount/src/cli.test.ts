import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = join(fileURLToPath(new URL('.', import.meta.url)), '../../..');
const cli = join(root, 'packages/recount/src/cli.ts');
const fx = (n: string) => join(root, 'fixtures/bundles', n);
const manifest = JSON.parse(readFileSync(fx('manifest.json'), 'utf8')) as {
  fixtures: Record<string, { expect: { ok: boolean; failed_step: string | null } }>;
};

interface Run {
  code: number | null;
  stdout: string;
  stderr: string;
  last: string;
}

function run(args: string[], stdin?: string): Promise<Run> {
  return new Promise((resolve, reject) => {
    const p = spawn(process.execPath, ['--import', 'tsx', cli, ...args], { cwd: root, env: { ...process.env, FORCE_COLOR: '1' } });
    let stdout = '';
    let stderr = '';
    p.stdout.on('data', (d) => (stdout += d));
    p.stderr.on('data', (d) => (stderr += d));
    p.on('error', reject);
    p.on('close', (code) => {
      const lines = stdout.trimEnd().split('\n');
      resolve({ code, stdout, stderr, last: lines[lines.length - 1] ?? '' });
    });
    p.stdin.end(stdin ?? '');
  });
}

describe('sealed-recount', () => {
  it('an honest bundle exits 0 and ends with RECOUNT MATCHES THE SIGNED TALLY', async () => {
    const r = await run([fx('single-5.json')]);
    expect(r.code).toBe(0);
    expect(r.last).toBe('RECOUNT MATCHES THE SIGNED TALLY');
    expect(r.stdout).toContain('Where shall we eat?');
  });

  it('a sealed bundle exits 0 and says results are not open yet', async () => {
    const r = await run([fx('sealed-2.json')]);
    expect(r.code).toBe(0);
    expect(r.last).toBe('SEALED: everything checks out, results are not open yet');
  });

  it('each tampered fixture exits 1 and names its failing step', async () => {
    const bad = Object.entries(manifest.fixtures).filter(([, v]) => !v.expect.ok);
    expect(bad.length).toBeGreaterThanOrEqual(8);
    for (const [name, v] of bad) {
      const r = await run([fx(name)]);
      expect(r.code, name).toBe(1);
      expect(r.last, name).toMatch(new RegExp(`^RECOUNT FAILED at ${v.expect.failed_step}: `));
    }
  }, 900_000);

  it('json output is a schema valid report', async () => {
    const r = await run([fx('single-5.json'), '--json']);
    expect(r.code).toBe(0);
    const rep = JSON.parse(r.stdout);
    expect(rep.ok).toBe(true);
    expect(rep.poll_id).toBe('a1b2c3d4e5f6g7h8');
    expect(typeof rep.entries).toBe('number');
    expect(rep.sealed).toBe(false);
    expect(Array.isArray(rep.steps)).toBe(true);
    for (const s of rep.steps) {
      expect(typeof s.id).toBe('string');
      expect(typeof s.ok).toBe('boolean');
      expect(typeof s.detail).toBe('string');
    }
    expect(rep.tally.counted).toBe(5);
  });

  it('a pinned key that does not match exits 1 at checkpoint', async () => {
    const r = await run([fx('single-5.json'), '--key', 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA']);
    expect(r.code).toBe(1);
    expect(r.last).toMatch(/^RECOUNT FAILED at checkpoint: /);
  });

  it('stdin input works', async () => {
    const r = await run(['-', '--quiet'], readFileSync(fx('single-5.json'), 'utf8'));
    expect(r.code).toBe(0);
    expect(r.stdout.trim()).toBe('RECOUNT MATCHES THE SIGNED TALLY');
  });

  it('a missing file or invalid json exits 2', async () => {
    expect((await run(['/nonexistent.json'])).code).toBe(2);
    expect((await run(['-'], '{not json')).code).toBe(2);
    expect((await run([])).code).toBe(2);
  });

  it('url input fetches bundle and key from the given origin only', async () => {
    const bundle = JSON.parse(readFileSync(fx('single-5.json'), 'utf8')) as { server_key: { key_id: string; pk: string } };
    const hits: string[] = [];
    const server = createServer((req, res) => {
      hits.push(req.url ?? '');
      res.setHeader('content-type', 'application/json');
      if (req.url === '/api/polls/abc123/bundle') res.end(JSON.stringify(bundle));
      else if (req.url === '/.well-known/sealed-key.json') res.end(JSON.stringify({ ...bundle.server_key, alg: 'ed25519' }));
      else {
        res.statusCode = 404;
        res.end('{}');
      }
    });
    await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
    try {
      const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      const r = await run([`${origin}/p/abc123`]);
      expect(r.code).toBe(0);
      expect(r.last).toBe('RECOUNT MATCHES THE SIGNED TALLY');
      expect(r.stdout).toContain(`server key: ${bundle.server_key.key_id}`);
      expect(hits.sort()).toEqual(['/.well-known/sealed-key.json', '/api/polls/abc123/bundle']);
      const bad = await run([`${origin}/p/abc123`, '--key', 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA']);
      expect(bad.code).toBe(1);
    } finally {
      await new Promise((ok) => server.close(ok));
    }
  });

  it('output has no ansi codes when not a tty', async () => {
    const ok = await run([fx('single-5.json')]);
    const bad = await run([fx('bad-proof.json')]);
    // eslint-disable-next-line no-control-regex
    expect(ok.stdout + ok.stderr + bad.stdout + bad.stderr).not.toMatch(/\x1b\[/);
  });

  it('version prints the circuit hashes', async () => {
    const r = await run(['--version']);
    const m = JSON.parse(readFileSync(fx('manifest.json'), 'utf8')) as { circuit: { bytecode_sha256: string; vk_sha256: string } };
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('sealed-recount 0.1.0');
    expect(r.stdout).toContain(m.circuit.bytecode_sha256);
    expect(r.stdout).toContain(m.circuit.vk_sha256);
  });
});
