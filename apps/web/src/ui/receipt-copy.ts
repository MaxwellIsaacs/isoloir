// The one place that words a failed receipt check, shared by the verify page and the log page.
import type { ReceiptFailure } from '@sealed/protocol/log';

export const RECEIPT_FAILURES: Record<ReceiptFailure, string> = {
  entry_missing: 'The log no longer contains your ballot.',
  entry_changed: 'The entry at your position has changed.',
  log_shrank: 'The log is shorter than when you voted.',
  bad_signature: "The signature on the log is not from this server's key.",
  log_rewritten: 'The log was rewritten after you voted.',
};

export const receiptCopy = {
  ok: 'The receipt is confirmed',
  bad: 'The receipt does not check out',
  failure: (reason: string): string => (RECEIPT_FAILURES as Record<string, string>)[reason] ?? receiptCopy.bad,
};
