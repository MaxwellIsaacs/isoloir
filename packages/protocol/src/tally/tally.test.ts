import { describe, expect, it } from 'vitest';
import { describeResult, tally, tallyQuestion, validateAnswers } from './index.js';
import type { Answer, Question } from './types.js';

const single = (n: number): Question => ({ kind: 'single', prompt: 'q', options: opts(n) });
const multi = (n: number, max_picks?: number): Question => ({
  kind: 'multi',
  prompt: 'q',
  options: opts(n),
  ...(max_picks === undefined ? {} : { max_picks }),
});
const ranked = (n: number): Question => ({ kind: 'ranked', prompt: 'q', options: opts(n) });
function opts(n: number): string[] {
  return Array.from({ length: n }, (_, i) => `Opt${i}`);
}

// Independent slow reference: recompute from scratch each round by sorting.
function reference(n: number, ballots: number[][]): number[] {
  if (ballots.length === 0) return [];
  const firstRound = Array.from({ length: n }, (_, o) => ballots.filter((b) => b[0] === o).length);
  let alive = Array.from({ length: n }, (_, i) => i);
  for (;;) {
    const score = (o: number): number =>
      ballots.filter((b) => b.filter((x) => alive.includes(x))[0] === o).length;
    const live = ballots.filter((b) => b.some((x) => alive.includes(x))).length;
    const ranking = [...alive].sort((a, b) => score(b) - score(a) || a - b);
    const best = score(ranking[0] as number);
    if (best * 2 > live || alive.length === 1) return [ranking[0] as number];
    if (alive.every((o) => score(o) === best)) return [...alive].sort((a, b) => a - b);
    const worst = [...alive].sort(
      (a, b) => score(a) - score(b) || (firstRound[a] as number) - (firstRound[b] as number) || b - a,
    )[0] as number;
    alive = alive.filter((o) => o !== worst);
  }
}

describe('tally', () => {
  it('single choice counts and finds the winner', () => {
    const t = tallyQuestion(single(3), [0, 2, 2, 1, 2]);
    expect(t.counts).toEqual([1, 1, 3]);
    expect(t.winner).toEqual([2]);
    expect(tallyQuestion(single(3), []).winner).toEqual([]);
  });

  it('single choice tie lists every tied option', () => {
    expect(tallyQuestion(single(4), [0, 3, 3, 0, 1]).winner).toEqual([0, 3]);
  });

  it('multi choice respects max_picks and rejects duplicates', () => {
    const q = multi(4, 2);
    expect(validateAnswers([q], [[0, 3]])).toBe(true);
    expect(validateAnswers([q], [[]])).toBe(true);
    expect(validateAnswers([q], [[0, 1, 2]])).toBe(false);
    expect(validateAnswers([q], [[1, 1]])).toBe(false);
    expect(validateAnswers([q], [[2, 1]])).toBe(false);
    expect(validateAnswers([q], [[4]])).toBe(false);
    expect(validateAnswers([multi(3)], [[0, 1, 2]])).toBe(true);
    expect(validateAnswers([q], [1])).toBe(false);
    expect(validateAnswers([q], [])).toBe(false);
    expect(validateAnswers([single(2)], [1.5])).toBe(false);
    expect(validateAnswers([ranked(3)], [[]])).toBe(false);
    expect(validateAnswers([ranked(3)], [[0, 0]])).toBe(false);
    expect(validateAnswers([ranked(3)], [[2, 0, 1]])).toBe(true);
    expect(tallyQuestion(q, [[0, 1], [1], []]).counts).toEqual([1, 2, 0, 0]);
  });

  it('ranked: majority in round one ends immediately', () => {
    const t = tallyQuestion(ranked(3), [[0, 1], [0], [0, 2], [1], [2]]);
    expect(t.winner).toEqual([0]);
    expect(t.counts).toEqual([3, 1, 1]);
    expect(t.rounds).toEqual([{ counts: [3, 1, 1], eliminated: null, exhausted: 0 }]);
  });

  it('ranked: elimination transfers to the next continuing preference', () => {
    // 0:2, 1:2, 2:1 -> 2 out, its ballot goes to 1 which wins 3 of 5.
    const t = tallyQuestion(ranked(3), [[0], [0], [1], [1], [2, 1]]);
    expect(t.winner).toEqual([1]);
    expect(t.rounds).toEqual([
      { counts: [2, 2, 1], eliminated: 2, exhausted: 0 },
      { counts: [2, 3, null], eliminated: null, exhausted: 0 },
    ]);
  });

  it('ranked: exhausted ballots leave the count and are reported', () => {
    const t = tallyQuestion(ranked(3), [[0], [0], [1], [1], [2]]);
    // 2 out (ballot exhausted), 0 and 1 tie at 2 of 4.
    expect(t.rounds?.[1]).toEqual({ counts: [2, 2, null], eliminated: null, exhausted: 1 });
    expect(t.winner).toEqual([0, 1]);
    expect(describeResult(ranked(3), t).sentence).toBe('Opt0 and Opt1 tie in round 2 with 2 ballots each.');
  });

  it('ranked: elimination tie is broken by first round count then highest index', () => {
    // Round 1: 0:3, 1:2, 2:2, 3:2 hmm -> make 1 and 2 tied low with equal first round: highest index goes.
    const a = tallyQuestion(ranked(4), [[0], [0], [0], [3], [3], [1, 3], [2, 3]]);
    expect(a.rounds?.[0]?.eliminated).toBe(2);
    // Tied low in round 2 but different first-round counts: fewest first-round goes.
    // Round 1: 0:2, 1:2, 2:1, 3:2. 2 out -> ballot to 1. Then 0:2, 1:3, 3:2; 0 and 3 tied, equal first, highest (3) out.
    const b = tallyQuestion(ranked(4), [[0], [0], [1], [1], [2, 1], [3], [3]]);
    expect(b.rounds?.map((r) => r.eliminated)).toEqual([2, 3, null]);
    // First round tiebreak: option 0 has more first-round votes than 1, yet 1 has fewer later? 0:2,1:1,2:2,3:... construct directly.
    // After 3 out, 1 gets +1 from [3,1]: counts 0:2, 1:2, 2:2 -> three way tie stops. Use different data:
    const c = tallyQuestion(ranked(4), [[0], [0], [1], [2], [2], [3, 1], [3, 1], [3, 2], [1, 0]]);
    expect(c.counts).toEqual([2, 2, 2, 3]);
    expect(c.rounds?.[0]?.eliminated).toBe(2);
  });

  it('ranked: matches a brute force reference on 500 random elections', () => {
    let seed = 12345;
    const rnd = (n: number): number => {
      seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
      return (seed >>> 8) % n;
    };
    for (let e = 0; e < 500; e++) {
      const n = 2 + rnd(5);
      const count = rnd(14);
      const ballots: number[][] = [];
      for (let i = 0; i < count; i++) {
        const order = Array.from({ length: n }, (_, k) => k);
        for (let k = n - 1; k > 0; k--) {
          const j = rnd(k + 1);
          [order[k], order[j]] = [order[j] as number, order[k] as number];
        }
        ballots.push(order.slice(0, 1 + rnd(n)));
      }
      const t = tallyQuestion(ranked(n), ballots);
      expect(t.winner, JSON.stringify(ballots)).toEqual(reference(n, ballots));
    }
  });

  it('spoiled ballots are counted as spoiled and in no option', () => {
    const qs = [single(2), ranked(2)];
    const r = tally(qs, [[0, [0, 1]], null, [5, [0]], [1, [1, 1]], [1, [1]]], 9);
    expect(r.counted).toBe(2);
    expect(r.spoiled).toBe(3);
    expect(r.questions[0]?.counts).toEqual([1, 1]);
    expect(r.questions[1]?.counts).toEqual([1, 1]);
  });

  it('counted plus spoiled equals ballots and tally is byte stable in canonical json', () => {
    const qs = [single(2), multi(3, 2)];
    const ballots: (Answer[] | null)[] = [[0, [1]], null, [1, [0, 2]], [0, [0, 1, 2]]];
    const a = tally(qs, ballots, 7);
    const b = tally(qs, ballots, 7);
    expect(a.counted + a.spoiled).toBe(a.ballots);
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    expect(Object.keys(a)).toEqual(['roll', 'ballots', 'counted', 'spoiled', 'questions']);
    expect(Object.keys(a.questions[0] as object)).toEqual(['kind', 'counts', 'winner']);
    expect(JSON.stringify(a)).toBe(
      '{"roll":7,"ballots":4,"counted":2,"spoiled":2,"questions":[{"kind":"single","counts":[1,1],"winner":[0,1]},{"kind":"multi","counts":[1,1,1],"winner":[0,1,2]}]}',
    );
  });

  it('describeResult sentences contain no dashes or bars', () => {
    const q = { kind: 'single', prompt: 'q', options: ['Thai', 'Pizza', 'Soup'] } as Question;
    const win = describeResult(q, tallyQuestion(q, [0, 0, 0, 0, 0, 0, 0, 1, 1, 2, 2, 2]));
    expect(win).toEqual({ kind: 'winner', sentence: 'Thai wins with 7 of 12 ballots.' });
    const tie = describeResult(q, tallyQuestion(q, [0, 0, 1, 1]));
    expect(tie).toEqual({ kind: 'tie', sentence: 'Thai and Pizza tie with 2 ballots each.' });
    const none = describeResult(q, tallyQuestion(q, []));
    expect(none).toEqual({ kind: 'none', sentence: 'No ballots were cast.' });
    const rq = { kind: 'ranked', prompt: 'q', options: ['Thai', 'Pizza', 'Soup'] } as Question;
    const rw = describeResult(
      rq,
      tallyQuestion(rq, [[0], [0], [1], [1], [2, 1]]),
    );
    expect(rw.sentence).toBe('Pizza wins in round 2 with 3 of 5 continuing ballots.');
    const mq = multi(3);
    const all = [
      win,
      tie,
      none,
      rw,
      describeResult(mq, tallyQuestion(mq, [[0], [0, 1]])),
      describeResult(mq, tallyQuestion(mq, [[0], [1]])),
    ];
    for (const r of all) expect(r.sentence).not.toMatch(/[|–—]|-/);
  });
});
