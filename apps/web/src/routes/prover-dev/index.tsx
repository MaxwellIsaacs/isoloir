// Developer harness for the browser prover. Plain elements on purpose: it does not use the design system.
import { useRef, useState } from 'preact/hooks';
import { H, fromB64u, toField, utf8, randomBytes } from '@sealed/protocol/core';
import { newBallotKey, newVoterSecret, signalOf } from '@sealed/protocol/crypto';
import { getProver, type PublicInputs } from '../../prover/index';

interface Run {
  pub: PublicInputs;
  proof: Uint8Array;
  warm_ms: number;
  prove_ms: number;
  verify_ms: number;
  threads: number;
  isolated: boolean;
}

const ms = (t0: number) => Math.round(performance.now() - t0);

async function runOnce(): Promise<Run> {
  const prover = getProver();
  const t0 = performance.now();
  await prover.warm();
  const warm_ms = ms(t0);
  const secret = newVoterSecret();
  const { bkPk } = newBallotKey();
  const mine = await prover.commitment(secret);
  const others = Array.from({ length: 4 }, () => toField(randomBytes(32)));
  const commitments = [...others.slice(0, 2), mine, ...others.slice(2)];
  const pollId = '0123456789abcdef';
  const t1 = performance.now();
  const cred = await prover.prepareCredential({ pollId, secret, bkPk, commitments });
  const prove_ms = ms(t1);
  const proof = fromB64u(cred.proof);
  const pub: PublicInputs = {
    root: cred.root,
    scope: toField(H('sealed/v1/scope', utf8(pollId))),
    nullifier: cred.nullifier,
    signal: signalOf(bkPk),
  };
  const t2 = performance.now();
  const ok = await prover.verify(proof, pub);
  const verify_ms = ms(t2);
  if (!ok) throw new Error('the proof did not verify');
  const info = prover.info();
  return { pub, proof, warm_ms, prove_ms, verify_ms, threads: info?.threads ?? 0, isolated: info?.isolated ?? false };
}

export default function Route() {
  const [result, setResult] = useState('');
  const [busy, setBusy] = useState(false);
  const last = useRef<Run | null>(null);

  const guard = async (job: () => Promise<unknown>) => {
    setBusy(true);
    try {
      setResult(JSON.stringify(await job()));
    } catch (e) {
      setResult(JSON.stringify({ ok: false, error: e instanceof Error ? e.message : String(e) }));
    } finally {
      setBusy(false);
    }
  };

  const run = () =>
    guard(async () => {
      const r = await runOnce();
      last.current = r;
      const { warm_ms, prove_ms, verify_ms, threads, isolated } = r;
      return { ok: true, warm_ms, prove_ms, verify_ms, threads, isolated, proof_bytes: r.proof.length };
    });

  const tampered = () =>
    guard(async () => {
      const r = last.current ?? (last.current = await runOnce());
      const bad = { ...r.pub, signal: toField(H('sealed/v1/ballot-key', utf8('another key'))) };
      const accepted = await getProver().verify(r.proof, bad);
      return { rejected: !accepted };
    });

  return (
    <>
      <h1>Prover harness</h1>
      <p>
        <button type="button" id="run" disabled={busy} onClick={run}>
          Run
        </button>{' '}
        <button type="button" id="run-tampered" disabled={busy} onClick={tampered}>
          Run tampered
        </button>{' '}
        <button type="button" id="ping">
          Ping
        </button>
      </p>
      <p id="pings" data-count="0">
        {busy ? 'Working' : 'Idle'}
      </p>
      <pre id="result">{result}</pre>
    </>
  );
}
