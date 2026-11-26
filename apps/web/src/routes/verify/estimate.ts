// Time estimates for the recount. Pure functions, no clock of their own.

/** One proof takes about a second on a laptop (docs/toolchain-spike.md). */
export const PER_PROOF_MS = 1000;
/** Setup before the first proof: the circuit, the reference string and the roll. */
export const SETUP_MS = 8000;
/** The page says how long it will take before starting, and offers the command line, above this. */
export const BIG_POLL = 500;
/** The estimate needs this many proofs before it says anything. */
export const MIN_PROOFS = 3;

/** Before starting: a rough total for a poll with this many ballots. */
export function estimateTotalMs(ballots: number): number {
  return SETUP_MS + Math.max(0, ballots) * PER_PROOF_MS;
}

/**
 * Milliseconds left once at least three proofs are checked, from the measured average so far.
 * It is null until then. It never goes below zero.
 */
export function estimateRemainingMs(done: number, total: number, proofsElapsedMs: number): number | null {
  if (!(done >= MIN_PROOFS) || !(total >= done)) return done >= total && done > 0 ? 0 : null;
  const perProof = Math.max(0, proofsElapsedMs) / done;
  return Math.max(0, Math.round((total - done) * perProof));
}

/** "40 seconds", "3 minutes", "1 hour 5 minutes". Never says zero; rounds up. */
export function formatDuration(ms: number): string {
  const s = Math.max(1, Math.ceil(Math.max(0, ms) / 1000));
  if (s < 60) return `${s} ${s === 1 ? 'second' : 'seconds'}`;
  const m = Math.ceil(s / 60);
  if (m < 60) return `${m} ${m === 1 ? 'minute' : 'minutes'}`;
  const h = Math.floor(m / 60);
  const rest = m % 60;
  const hours = `${h} ${h === 1 ? 'hour' : 'hours'}`;
  return rest === 0 ? hours : `${hours} ${rest} ${rest === 1 ? 'minute' : 'minutes'}`;
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} bytes`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} kB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}
