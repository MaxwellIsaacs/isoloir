// Local copies of the shapes in spec 6.5 and 6.7. Task 7.a points these at the shared schema.
export type QuestionKind = 'single' | 'multi' | 'ranked';

export interface Question {
  kind: QuestionKind;
  prompt: string;
  options: string[];
  max_picks?: number;
}

/** single = option index, multi = ascending indices, ranked = indices in preference order. */
export type Answer = number | number[];

export interface TallyRound {
  /** Counts of continuing options only; eliminated options are null. */
  counts: (number | null)[];
  eliminated: number | null;
  exhausted: number;
}

export interface TallyQuestion {
  kind: QuestionKind;
  counts: number[];
  winner: number[];
  rounds?: TallyRound[];
}

export interface Tally {
  roll: number;
  ballots: number;
  counted: number;
  spoiled: number;
  questions: TallyQuestion[];
}
