// Every word on the verify page, in one place for review. House rules: spec 2.2.
import type { StepId } from '@sealed/protocol/bundle';
import type { ReceiptFailure } from '@sealed/protocol/log';

const nf = (n: number) => new Intl.NumberFormat().format(n);

/** The twelve steps of a report, in the order verifyBundle runs them, in plain words. */
export const STEP_ORDER: readonly StepId[] = [
  'format',
  'chain',
  'checkpoint',
  'structure',
  'circuit',
  'roll',
  'signatures',
  'proofs',
  'nullifiers',
  'seal_key',
  'decrypt',
  'tally',
];

export const STEP_LABELS: Record<StepId, string> = {
  format: 'The file is a Sealed bundle',
  chain: 'No entry in the log was changed or removed',
  checkpoint: 'The server signed the log as it stands',
  structure: 'The entries follow the rules, in order',
  circuit: 'The proof system is the one the poll named',
  roll: 'The roll of voters was rebuilt',
  signatures: 'Every ballot is signed by its own key',
  proofs: 'Every ballot came from someone on the roll',
  nullifiers: 'Nobody voted twice',
  seal_key: 'The published key belongs to this poll',
  decrypt: 'Every ballot was opened',
  tally: 'The count matches the signed result',
};

export const RECEIPT_FAILURES: Record<ReceiptFailure, string> = {
  entry_missing: 'The log no longer contains your ballot.',
  entry_changed: 'The entry at your position has changed.',
  log_shrank: 'The log is shorter than when you voted.',
  bad_signature: "The signature on the log is not from this server's key.",
  log_rewritten: 'The log was rewritten after you voted.',
};

export const copy = {
  title: 'Check this poll',
  lede: 'Check your own receipt, or recount every ballot in this browser. Nothing is sent anywhere.',

  receiptHeading: 'My receipt',
  receiptChecking: 'Checking your receipt against the log',
  receiptOk: (position: number, of: number) => `Your ballot is in the log, at position ${nf(position)} of ${nf(of)}.`,
  entryHash: 'Entry hash',
  keepOpen: 'Keep this page open and tell the organiser. Your receipt is the evidence.',
  downloadReceipt: 'Download receipt',
  noReceipt: 'No receipt for this poll in this browser.',
  pasteLabel: 'Paste a receipt',
  pasteHelp: 'A receipt is a small block of text that starts with a curly bracket.',
  pasteButton: 'Check this receipt',
  pasteInvalid: 'That text is not a receipt.',
  pasteWrongPoll: 'That receipt is for a different poll.',
  receiptOffline: 'The log could not be fetched, so the receipt could not be checked.',
  receiptRetry: 'Try again',

  recountHeading: 'Recount',
  recountLede: 'Download the whole log and check every step yourself, in this browser, without asking the server to do it.',
  recountButton: 'Recount in this browser',
  stop: 'Stop',
  downloading: 'Downloading the bundle',
  downloaded: (size: string) => `Downloaded ${size}.`,
  stepsLabel: 'Steps of the recount',
  stepPending: 'waiting',
  stepRunning: 'checking',
  stepDone: 'checked',
  stepFailed: 'failed',
  progressLabel: 'Proofs checked',
  proofsChecked: (done: number, total: number) => `${nf(done)} of ${nf(total)} proofs checked`,
  timeLeft: (text: string) => `About ${text} left`,
  timeEstimating: 'Estimating the time left after the first three proofs',
  stopped: 'The recount was stopped. Nothing was concluded.',
  startAgain: 'Start again',

  passTitle: 'Recount matches the signed result.',
  noPublished: 'The recount is done. The server has not signed a result yet.',
  sealedTitle: 'Everything checks out. Results are not open yet.',
  sealedBody: 'The ballots are still sealed, so there is nothing to count yet. The log, the signatures and every proof are fine.',
  failTitle: (step: string) => `Recount failed at: ${step}.`,
  failKeep: 'Keep the evidence. Download it and share it with the organiser.',
  downloadAll: 'Download everything',
  recounted: 'Recounted',
  published: 'Published',
  option: 'Option',
  question: (n: number, of: number) => `Question ${n} of ${of}`,
  tableCaption: (n: number) => `Recounted and published counts for question ${n}`,
  ballotsCounted: (counted: number, spoiled: number) => `${nf(counted)} counted, ${nf(spoiled)} could not be read.`,
  loadFailed: 'The bundle could not be downloaded.',
  workerFailed: 'The recount could not run in this browser.',

  limitsHeading: 'What a pass does not prove',
  limits:
    'A pass shows that the log is intact, that every ballot has a valid proof and that the count is right. It does not show that the people on the roll are the people you meant to invite, or that nobody was watching while they voted.',
  honest: 'Read what Sealed cannot do',

  bigTitle: (ballots: number, time: string) => `${nf(ballots)} ballots will take roughly ${time} on this device.`,
  bigBody: 'The command line tool does the same recount and is usually faster. Run it from a clone of the code:',
  bigStill: 'You can also start it here and leave this tab open.',
};

export function stepLabel(id: StepId): string {
  return STEP_LABELS[id];
}
