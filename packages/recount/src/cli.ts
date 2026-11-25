#!/usr/bin/env node
// sealed-recount: check a poll bundle without trusting the server (spec 6.7).
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { verifyBundle } from '@sealed/protocol/bundle';
import type { Engine, Report } from '@sealed/protocol/bundle';
import { describeResult } from '@sealed/protocol/tally';
import { CIRCUIT, createZk, MerkleTree, selfTest } from '@sealed/zk/node';

const VERSION = (createRequire(import.meta.url)('../package.json') as { version: string }).version;

const HELP = `usage: sealed-recount <bundle.json | https://origin/p/<id> | -> [options]

Checks a sealed poll bundle without trusting the server that published it.
A file path needs no network. "-" reads the bundle from standard input.
A poll URL fetches <origin>/api/polls/<id>/bundle and <origin>/.well-known/sealed-key.json.

options:
  --key <key>    base64url server public key the bundle must be signed by
  --json         print the report as JSON
  --quiet        print only the last line
  --threads <n>  worker threads for proof checking
  --help         show this text
  --version      show the version and the circuit hashes

exit codes: 0 verified, 1 verification failed, 2 usage or unreadable input, 3 recount tool is broken
`;

class Usage extends Error {}

interface Args {
  input: string;
  key?: string;
  json: boolean;
  quiet: boolean;
  threads?: number;
}

function parseArgs(argv: string[]): Args | 'help' | 'version' {
  const a: Args = { input: '', json: false, quiet: false };
  let haveInput = false;
  for (let i = 0; i < argv.length; i++) {
    const s = argv[i]!;
    if (s === '--help' || s === '-h') return 'help';
    if (s === '--version') return 'version';
    if (s === '--json') a.json = true;
    else if (s === '--quiet') a.quiet = true;
    else if (s === '--key' || s === '--threads') {
      const v = argv[++i];
      if (v === undefined) throw new Usage(`${s} needs a value`);
      if (s === '--key') a.key = v;
      else {
        const n = Number(v);
        if (!Number.isInteger(n) || n < 1 || n > 64) throw new Usage('--threads needs a whole number from 1 to 64');
        a.threads = n;
      }
    } else if (s !== '-' && s.startsWith('-')) throw new Usage(`unknown option ${s}`);
    else {
      if (haveInput) throw new Usage('give one input only');
      a.input = s;
      haveInput = true;
    }
  }
  if (!haveInput) throw new Usage('no input given');
  return a;
}

async function fetchJson(url: string): Promise<unknown> {
  let res: Response;
  try {
    // A redirect could send us to another origin, so it is an error.
    res = await fetch(url, { redirect: 'error' });
  } catch (e) {
    throw new Usage(`cannot fetch ${url}: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (!res.ok) throw new Usage(`cannot fetch ${url}: status ${res.status}`);
  try {
    return await res.json();
  } catch {
    throw new Usage(`${url} did not return valid JSON`);
  }
}

async function load(a: Args): Promise<{ bundle: unknown; key?: string; fetchedKey?: { key_id: string; pk: string } }> {
  if (/^https?:\/\//i.test(a.input)) {
    let u: URL;
    try {
      u = new URL(a.input);
    } catch {
      throw new Usage('that is not a valid URL');
    }
    const m = /^\/p\/([^/]+)\/?$/.exec(u.pathname);
    if (!m) throw new Usage('a poll URL looks like https://origin/p/<id>');
    const bundle = await fetchJson(`${u.origin}/api/polls/${encodeURIComponent(m[1]!)}/bundle`);
    const k = (await fetchJson(`${u.origin}/.well-known/sealed-key.json`)) as { key_id?: unknown; pk?: unknown };
    if (typeof k?.pk !== 'string' || typeof k.key_id !== 'string') throw new Usage('the server key document is malformed');
    const fetchedKey = { key_id: k.key_id, pk: k.pk };
    return { bundle, key: a.key ?? fetchedKey.pk, fetchedKey };
  }
  let text: string;
  try {
    text = a.input === '-' ? readFileSync(0, 'utf8') : readFileSync(a.input, 'utf8');
  } catch (e) {
    throw new Usage(`cannot read ${a.input === '-' ? 'standard input' : a.input}: ${e instanceof Error ? e.message : String(e)}`);
  }
  let bundle: unknown;
  try {
    bundle = JSON.parse(text);
  } catch {
    throw new Usage('the input is not valid JSON');
  }
  return { bundle, ...(a.key === undefined ? {} : { key: a.key }) };
}

function summary(report: Report, bundle: unknown): string[] {
  const out: string[] = [];
  const b = bundle as { entries?: { body?: { def?: { questions?: { prompt: string; options?: string[] }[] } } }[]; server_key?: { key_id?: string } } | null;
  const questions = report.steps[0]?.ok ? (b?.entries?.[0]?.body?.def?.questions ?? []) : [];
  out.push('');
  out.push(`poll id: ${report.poll_id}`);
  questions.forEach((q, i) => out.push(`question ${i + 1}: ${q.prompt}`));
  out.push(`roll size: ${report.roll}`);
  out.push(`ballots: ${report.ballots}`);
  if (report.tally) {
    out.push(`counted: ${report.tally.counted}`);
    out.push(`spoiled: ${report.tally.spoiled}`);
    report.tally.questions.forEach((t, i) => {
      const q = questions[i];
      out.push(`result ${i + 1}:`);
      t.counts.forEach((c, j) => out.push(`  ${q?.options?.[j] ?? `option ${j + 1}`}: ${c ?? 0}`));
      if (q) out.push(`  ${describeResult(q as never, t).sentence}`);
    });
  }
  const kid = (b?.server_key as { key_id?: string } | undefined)?.key_id;
  if (kid) out.push(`server key id: ${kid}`);
  return out;
}

function lastLine(report: Report): string {
  if (!report.ok) {
    const f = report.steps.find((s) => !s.ok) ?? report.steps[report.steps.length - 1];
    return `RECOUNT FAILED at ${f?.id ?? 'format'}: ${f?.detail ?? 'unknown'}`;
  }
  return report.sealed ? 'SEALED: everything checks out, results are not open yet' : 'RECOUNT MATCHES THE SIGNED TALLY';
}

async function main(argv: string[]): Promise<number> {
  let a: Args | 'help' | 'version';
  try {
    a = parseArgs(argv);
  } catch (e) {
    process.stderr.write(`sealed-recount: ${(e as Error).message}\n\n${HELP}`);
    return 2;
  }
  if (a === 'help') {
    process.stdout.write(HELP);
    return 0;
  }
  if (a === 'version') {
    process.stdout.write(
      `sealed-recount ${VERSION}\ncircuit noir ${CIRCUIT.noir}, bb ${CIRCUIT.bb}\nbytecode_sha256 ${CIRCUIT.bytecode_sha256}\nvk_sha256 ${CIRCUIT.vk_sha256}\n`,
    );
    return 0;
  }

  let loaded: Awaited<ReturnType<typeof load>>;
  try {
    loaded = await load(a);
  } catch (e) {
    process.stderr.write(`sealed-recount: ${(e as Error).message}\n`);
    return 2;
  }

  let zk: Awaited<ReturnType<typeof createZk>> | undefined;
  try {
    zk = await createZk(a.threads === undefined ? {} : { threads: a.threads });
    await selfTest(zk);
  } catch (e) {
    process.stderr.write(`recount tool is broken: ${e instanceof Error ? e.message : String(e)}\n`);
    await zk?.destroy().catch(() => undefined);
    return 3;
  }
  const z = zk;
  try {
    const engine: Engine = {
      verifyProof: (p, pub) => z.verify(p, pub as never),
      rootsOf: async (c) => (await MerkleTree.fromLeaves(z, c as never)).roots,
      circuit: { noir: CIRCUIT.noir, bb: CIRCUIT.bb, bytecode_sha256: CIRCUIT.bytecode_sha256, vk_sha256: CIRCUIT.vk_sha256 },
    };
    const tty = process.stdout.isTTY === true;
    const report = await verifyBundle(loaded.bundle, engine, {
      ...(loaded.key === undefined ? {} : { expectedServerPk: loaded.key }),
      onProgress: (p) => {
        if (tty && !a.json && !a.quiet && p.step === 'proofs') process.stdout.write(`\rchecking proofs ${p.done} of ${p.total}${p.done === p.total ? '\n' : ''}`);
      },
    });
    if (a.json) {
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    } else {
      const lines: string[] = [];
      if (!a.quiet) {
        if (loaded.fetchedKey) lines.push(`server key: ${loaded.fetchedKey.key_id} ${loaded.fetchedKey.pk}`);
        for (const s of report.steps) lines.push(`${s.ok ? 'ok    ' : 'FAILED'}  ${s.id}  ${s.detail}`);
        lines.push(...summary(report, loaded.bundle));
        lines.push('');
      }
      lines.push(lastLine(report));
      process.stdout.write(`${lines.join('\n')}\n`);
    }
    return report.ok ? 0 : 1;
  } finally {
    await z.destroy().catch(() => undefined);
  }
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (e) => {
    process.stderr.write(`sealed-recount: ${e instanceof Error ? e.message : String(e)}\n`);
    process.exit(3);
  },
);
