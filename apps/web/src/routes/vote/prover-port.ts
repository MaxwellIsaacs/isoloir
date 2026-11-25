// The one place the ballot page gets its prover. Production: the shared worker prover.
// Tests: a double installed by the browser test before the page loads.
import { getProver } from '../../prover/index';
import type { Credential } from '../../prover/messages';

export interface ProverPort {
  warm(): Promise<void>;
  commitment(secret: string): Promise<string>;
  prepareCredential(input: { pollId: string; secret: string; bkPk: Uint8Array; commitments: string[] }): Promise<Credential>;
  /** 0..1 */
  progress(): number;
}

type TestProver = Partial<Omit<ProverPort, 'progress'>> & Pick<ProverPort, 'commitment' | 'prepareCredential'> & { progress?: () => number };

declare global {
  interface Window {
    __SEALED_TEST_PROVER__?: TestProver;
  }
}

let override: ProverPort | null = null;

export function setProverForTests(p: TestProver | null): void {
  override = p && {
    warm: () => (p.warm ? p.warm() : Promise.resolve()),
    commitment: (s) => p.commitment(s),
    prepareCredential: (i) => p.prepareCredential(i),
    progress: () => (p.progress ? p.progress() : 0),
  };
}

if (typeof window !== 'undefined' && window.__SEALED_TEST_PROVER__) setProverForTests(window.__SEALED_TEST_PROVER__);

export function getVoteProver(): ProverPort {
  if (override) return override;
  const prover = getProver();
  return {
    warm: () => prover.warm(),
    commitment: (s) => prover.commitment(s as never),
    prepareCredential: (i) => prover.prepareCredential({ ...i, secret: i.secret as never, commitments: i.commitments as never }),
    progress: () => prover.status.value.progress,
  };
}
