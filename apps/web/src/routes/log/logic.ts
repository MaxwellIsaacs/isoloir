import { isPollId, pollIdDigest } from '@sealed/protocol/core';

/** Finds the first poll id inside pasted text: a bare id, or a link that contains one. */
export function extractPollId(text: string): string | null {
  for (const part of text.toLowerCase().split(/[^0-9a-z]+/)) if (isPollId(part)) return part;
  return null;
}

/** The fingerprint the server log shows for a poll, computed locally. */
export function fingerprintOfInput(text: string): string | null {
  const id = extractPollId(text);
  return id === null ? null : pollIdDigest(id);
}

export const PAGE = 50;
