import type { PollView } from '../context.js';
import type { Label } from './template.js';

/** True once the results can be read: unsealed, or a live poll. */
export function resultsOpen(view: Pick<PollView, 'status' | 'def'>): boolean {
  return view.status === 'unsealed' || view.def.results === 'live';
}

/** The question and label for a poll's share image. Nothing else about the poll goes on it. */
export function pollImage(view: PollView): { question: string; label: Label } {
  return {
    question: view.def.questions[0]?.prompt ?? 'Isoloir poll',
    label: resultsOpen(view) ? 'RESULTS OPEN' : 'SEALED POLL',
  };
}
