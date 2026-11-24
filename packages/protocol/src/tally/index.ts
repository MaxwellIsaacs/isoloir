import type { Answer, Question, Tally, TallyQuestion, TallyRound } from './types.js';

export type { Answer, Question, Tally, TallyQuestion, TallyRound, QuestionKind } from './types.js';

export const MODULE = 'tally';

function isIndex(v: unknown, n: number): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 && v < n;
}

function validOne(q: Question, a: unknown): boolean {
  const n = q.options.length;
  if (q.kind === 'single') return isIndex(a, n);
  if (!Array.isArray(a)) return false;
  if (q.kind === 'multi') {
    const max = q.max_picks ?? n;
    if (a.length > max) return false;
    for (let i = 0; i < a.length; i++) {
      if (!isIndex(a[i], n)) return false;
      if (i > 0 && (a[i] as number) <= (a[i - 1] as number)) return false;
    }
    return true;
  }
  if (q.kind === 'ranked') {
    if (a.length < 1 || a.length > n) return false;
    const seen = new Set<number>();
    for (const v of a) {
      if (!isIndex(v, n) || seen.has(v)) return false;
      seen.add(v);
    }
    return true;
  }
  return false;
}

export function validateAnswers(questions: Question[], answers: unknown): answers is Answer[] {
  if (!Array.isArray(answers) || answers.length !== questions.length) return false;
  return questions.every((q, i) => validOne(q, answers[i]));
}

function winnersOf(counts: number[]): number[] {
  let best = 0;
  for (const c of counts) if (c > best) best = c;
  if (best === 0) return [];
  const out: number[] = [];
  counts.forEach((c, i) => {
    if (c === best) out.push(i);
  });
  return out;
}

function runoff(n: number, ballots: number[][]): TallyQuestion {
  const first: number[] = new Array<number>(n).fill(0);
  for (const b of ballots) first[b[0] as number] = (first[b[0] as number] as number) + 1;
  if (ballots.length === 0) return { kind: 'ranked', counts: first, winner: [], rounds: [] };

  const continuing: boolean[] = new Array<boolean>(n).fill(true);
  const rounds: TallyRound[] = [];
  let winner: number[];
  for (;;) {
    const counts: number[] = new Array<number>(n).fill(0);
    let exhausted = 0;
    for (const b of ballots) {
      const pick = b.find((o) => continuing[o]);
      if (pick === undefined) exhausted++;
      else counts[pick] = (counts[pick] as number) + 1;
    }
    const alive: number[] = [];
    continuing.forEach((c, i) => {
      if (c) alive.push(i);
    });
    const total = ballots.length - exhausted;
    const shown = counts.map((c, i) => (continuing[i] ? c : null));
    const top = Math.max(...alive.map((i) => counts[i] as number));
    const leaders = alive.filter((i) => counts[i] === top);
    if (top * 2 > total || alive.length === 1 || leaders.length === alive.length) {
      rounds.push({ counts: shown, eliminated: null, exhausted });
      winner = leaders;
      break;
    }
    const low = Math.min(...alive.map((i) => counts[i] as number));
    const lowest = alive.filter((i) => counts[i] === low);
    const fewestFirst = Math.min(...lowest.map((i) => first[i] as number));
    const out = Math.max(...lowest.filter((i) => first[i] === fewestFirst));
    rounds.push({ counts: shown, eliminated: out, exhausted });
    continuing[out] = false;
  }
  return { kind: 'ranked', counts: first, winner, rounds };
}

export function tallyQuestion(q: Question, answers: Answer[]): TallyQuestion {
  const n = q.options.length;
  if (q.kind === 'ranked') return runoff(n, answers as number[][]);
  const counts: number[] = new Array<number>(n).fill(0);
  for (const a of answers) {
    const picks = typeof a === 'number' ? [a] : a;
    for (const p of picks) counts[p] = (counts[p] as number) + 1;
  }
  return { kind: q.kind, counts, winner: winnersOf(counts) };
}

export function tally(
  questions: Question[],
  ballots: (Answer[] | null)[],
  rollSize: number,
): Tally {
  const good: Answer[][] = [];
  for (const b of ballots) if (b !== null && validateAnswers(questions, b)) good.push(b);
  return {
    roll: rollSize,
    ballots: ballots.length,
    counted: good.length,
    spoiled: ballots.length - good.length,
    questions: questions.map((q, i) => tallyQuestion(q, good.map((b) => b[i] as Answer))),
  };
}

function names(q: Question, idx: number[]): string {
  const n = idx.map((i) => q.options[i] ?? `Option ${i + 1}`);
  if (n.length <= 1) return n.join('');
  return `${n.slice(0, -1).join(', ')} and ${n[n.length - 1]}`;
}

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

export function describeResult(
  q: Question,
  t: TallyQuestion,
): { kind: 'winner' | 'tie' | 'none'; sentence: string } {
  if (t.winner.length === 0) return { kind: 'none', sentence: 'No ballots were cast.' };
  const top = t.counts[t.winner[0] as number] as number;
  if (t.kind === 'ranked') {
    const rounds = t.rounds ?? [];
    const last = rounds[rounds.length - 1];
    const finalCounts = (last?.counts ?? []).map((c) => c ?? 0);
    const total = finalCounts.reduce((a, b) => a + b, 0);
    const own = (last?.counts[t.winner[0] as number] ?? top) as number;
    if (t.winner.length === 1) {
      return {
        kind: 'winner',
        sentence: `${names(q, t.winner)} wins in round ${rounds.length} with ${own} of ${total} continuing ballots.`,
      };
    }
    return {
      kind: 'tie',
      sentence: `${names(q, t.winner)} tie in round ${rounds.length} with ${plural(own, 'ballot', 'ballots')} each.`,
    };
  }
  if (t.winner.length === 1) {
    if (t.kind === 'single') {
      const total = t.counts.reduce((a, b) => a + b, 0);
      return { kind: 'winner', sentence: `${names(q, t.winner)} wins with ${top} of ${total} ballots.` };
    }
    return { kind: 'winner', sentence: `${names(q, t.winner)} wins with ${plural(top, 'pick', 'picks')}.` };
  }
  const unit = t.kind === 'single' ? plural(top, 'ballot', 'ballots') : plural(top, 'pick', 'picks');
  return { kind: 'tie', sentence: `${names(q, t.winner)} tie with ${unit} each.` };
}
