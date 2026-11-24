/**
 * Whole percentages by the largest remainder method: floor every share, then give the missing
 * points to the largest fractional remainders (ties go to the earlier option). When the counts
 * add up to something above zero the result always sums to 100.
 */
export function largestRemainder(counts: readonly number[]): number[] {
  const total = counts.reduce((a, b) => a + b, 0);
  if (total <= 0) return counts.map(() => 0);
  const exact = counts.map((c) => (c * 100) / total);
  const out = exact.map((x) => Math.floor(x));
  let missing = 100 - out.reduce((a, b) => a + b, 0);
  const order = exact
    .map((x, i) => ({ i, rem: x - Math.floor(x) }))
    .sort((a, b) => b.rem - a.rem || a.i - b.i);
  for (let k = 0; missing > 0 && order.length > 0; k = (k + 1) % order.length) {
    out[order[k]!.i]! += 1;
    missing -= 1;
  }
  return out;
}

/** Independent whole percentages of `of`, for picks that do not add up to the ballots (multi choice). */
export function independentPercents(counts: readonly number[], of: number): number[] {
  if (of <= 0) return counts.map(() => 0);
  return counts.map((c) => Math.min(100, Math.round((c * 100) / of)));
}

/** Option indices by count, highest first. Equal counts keep their original order. */
export function orderOptions(counts: readonly number[]): number[] {
  return counts.map((_, i) => i).sort((a, b) => counts[b]! - counts[a]! || a - b);
}

/** Ranked questions: by final round count (eliminated options last, later eliminations first), then first round count, then original order. */
export function orderRanked(finalCounts: readonly (number | null)[], firstCounts: readonly number[], eliminatedAt: readonly (number | null)[]): number[] {
  const idx = finalCounts.map((_, i) => i);
  return idx.sort((a, b) => {
    const fa = finalCounts[a];
    const fb = finalCounts[b];
    if (fa !== null && fb === null) return -1;
    if (fa === null && fb !== null) return 1;
    if (fa !== null && fb !== null && fa !== fb) return fb! - fa!;
    if (fa === null && fb === null) {
      const ea = eliminatedAt[a] ?? 0;
      const eb = eliminatedAt[b] ?? 0;
      if (ea !== eb) return eb - ea;
    }
    return (firstCounts[b] ?? 0) - (firstCounts[a] ?? 0) || a - b;
  });
}
