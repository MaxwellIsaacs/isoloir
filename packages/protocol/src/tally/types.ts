// The shapes of spec 6.5 and 6.7 come from the shared schema in core.
import type { Question as CoreQuestion, Tally as CoreTally, TallyQuestion as CoreTallyQuestion } from '../core/index.js';

export type Question = CoreQuestion;
export type QuestionKind = CoreQuestion['kind'];
export type Tally = CoreTally;
export type TallyQuestion = CoreTallyQuestion;
export type TallyRound = NonNullable<CoreTallyQuestion['rounds']>[number];

/** single = option index, multi = ascending indices, ranked = indices in preference order. */
export type Answer = number | number[];
