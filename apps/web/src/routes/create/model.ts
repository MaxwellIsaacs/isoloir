import { LIMITS } from '@sealed/protocol/core';

export type Kind = 'single' | 'multi' | 'ranked';

export interface QuestionForm {
  kind: Kind;
  prompt: string;
  options: string[];
  /** Text of the max picks field. Empty means no limit. */
  maxPicks: string;
}

export interface CreateFormState {
  questions: QuestionForm[];
  eligibility: 'link' | 'invite';
  inviteCount: string;
  labels: string;
  results: 'sealed' | 'live';
  closing: 'manual' | 'date';
  /** Value of a datetime-local input, in the local zone. */
  closesLocal: string;
  autoOpen: boolean;
  revote: boolean;
}

export const emptyQuestion = (): QuestionForm => ({ kind: 'single', prompt: '', options: ['', ''], maxPicks: '' });

export const emptyForm = (): CreateFormState => ({
  questions: [emptyQuestion()],
  eligibility: 'link',
  inviteCount: '10',
  labels: '',
  results: 'sealed',
  closing: 'manual',
  closesLocal: '',
  autoOpen: true,
  revote: false,
});

/** True when anything the "More options" disclosure holds differs from the default. */
export function hasAdvanced(f: CreateFormState): boolean {
  const d = emptyForm();
  return (
    f.questions.length > 1 ||
    f.questions[0]!.kind !== 'single' ||
    f.eligibility !== d.eligibility ||
    f.results !== d.results ||
    f.closing !== d.closing ||
    f.revote !== d.revote
  );
}

/** The first question has its prompt and two filled options. */
export function isReady(f: CreateFormState): boolean {
  const q = f.questions[0];
  return !!q && q.prompt.trim() !== '' && q.options.filter((o) => o.trim() !== '').length >= 2;
}

/** Splits pasted text into option lines. Returns null when the text has a single line. */
export function splitPaste(text: string): string[] | null {
  const lines = text.split(/\r\n|\r|\n/).map((l) => l.trim());
  const filled = lines.filter((l) => l !== '');
  return filled.length > 1 ? filled : null;
}

/** Replaces option `at` with the pasted lines. Surplus empty options are trimmed, never below two. */
export function applyPaste(options: string[], at: number, lines: string[]): string[] {
  const current = options[at] ?? '';
  const head = options.slice(0, at);
  const tail = options.slice(at + 1);
  const inserted = current.trim() === '' ? lines : [current, ...lines];
  let next = [...head, ...inserted, ...tail].slice(0, LIMITS.optionsMax);
  while (next.length > LIMITS.optionsMin && next[next.length - 1]!.trim() === '' && next.length > head.length + inserted.length) {
    next = next.slice(0, -1);
  }
  while (next.length < LIMITS.optionsMin) next.push('');
  return next;
}

export function duplicateOptions(options: string[]): string | null {
  const seen = new Set<string>();
  for (const o of options) {
    const key = o.trim().toLowerCase();
    if (!key) continue;
    if (seen.has(key)) return o.trim();
    seen.add(key);
  }
  return null;
}

const DRAFT_KEY = 'sealed/v1/draft';

const isStr = (x: unknown): x is string => typeof x === 'string';

function sanitize(raw: unknown): CreateFormState | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (!Array.isArray(r.questions) || r.questions.length === 0) return null;
  const d = emptyForm();
  const questions: QuestionForm[] = [];
  for (const q of r.questions.slice(0, LIMITS.questionsMax) as unknown[]) {
    if (!q || typeof q !== 'object') return null;
    const o = q as Record<string, unknown>;
    if (!isStr(o.prompt) || !Array.isArray(o.options) || !o.options.every(isStr)) return null;
    const kind: Kind = o.kind === 'multi' || o.kind === 'ranked' ? o.kind : 'single';
    const options = (o.options as string[]).slice(0, LIMITS.optionsMax);
    while (options.length < LIMITS.optionsMin) options.push('');
    questions.push({ kind, prompt: o.prompt, options, maxPicks: isStr(o.maxPicks) ? o.maxPicks : '' });
  }
  return {
    questions,
    eligibility: r.eligibility === 'invite' ? 'invite' : 'link',
    inviteCount: isStr(r.inviteCount) ? r.inviteCount : d.inviteCount,
    labels: isStr(r.labels) ? r.labels : '',
    results: r.results === 'live' ? 'live' : 'sealed',
    closing: r.closing === 'date' ? 'date' : 'manual',
    closesLocal: isStr(r.closesLocal) ? r.closesLocal : '',
    autoOpen: typeof r.autoOpen === 'boolean' ? r.autoOpen : true,
    revote: r.revote === true,
  };
}

export function loadDraft(storage: Storage | undefined = safeSession()): CreateFormState | null {
  try {
    const raw = storage?.getItem(DRAFT_KEY);
    return raw ? sanitize(JSON.parse(raw)) : null;
  } catch {
    return null;
  }
}

export function saveDraft(form: CreateFormState, storage: Storage | undefined = safeSession()): void {
  try {
    storage?.setItem(DRAFT_KEY, JSON.stringify(form));
  } catch {
    // A full or blocked storage only costs the draft.
  }
}

export function clearDraft(storage: Storage | undefined = safeSession()): void {
  try {
    storage?.removeItem(DRAFT_KEY);
  } catch {
    // nothing to clear
  }
}

function safeSession(): Storage | undefined {
  try {
    return globalThis.sessionStorage;
  } catch {
    return undefined;
  }
}
