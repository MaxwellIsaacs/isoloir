// Two small things the vault schema has no field for, kept under the same key prefix as the vault:
// the invite token a voter arrived with, and the choice they made (shown back to them only).
import type { Answer } from '@sealed/protocol/crypto';

const PREFIX = 'sealed/v1/';

export interface Keep {
  getInvite(pollId: string): string | undefined;
  setInvite(pollId: string, token: string): void;
  getChoice(pollId: string): Answer[] | undefined;
  setChoice(pollId: string, answers: Answer[]): void;
}

export function createKeep(getStorage: () => Storage = () => globalThis.localStorage): Keep {
  const read = (key: string): string | null => {
    try {
      return getStorage().getItem(key);
    } catch {
      return null;
    }
  };
  const write = (key: string, value: string): void => {
    try {
      getStorage().setItem(key, value);
    } catch {
      // the vault itself reports unavailable storage; these extras are optional
    }
  };
  return {
    getInvite(pollId) {
      const v = read(`${PREFIX}${pollId}/invite`);
      return v && /^[A-Za-z0-9_-]+$/.test(v) ? v : undefined;
    },
    setInvite(pollId, token) {
      write(`${PREFIX}${pollId}/invite`, token);
    },
    getChoice(pollId) {
      const raw = read(`${PREFIX}${pollId}/choice`);
      if (!raw) return undefined;
      try {
        const v: unknown = JSON.parse(raw);
        const ok = (a: unknown) => Number.isSafeInteger(a) && (a as number) >= 0;
        if (Array.isArray(v) && v.every((a) => ok(a) || (Array.isArray(a) && a.every(ok)))) return v as Answer[];
      } catch {
        // fall through
      }
      return undefined;
    },
    setChoice(pollId, answers) {
      write(`${PREFIX}${pollId}/choice`, JSON.stringify(answers));
    },
  };
}
