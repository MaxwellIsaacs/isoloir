import type { Bus } from './context.js';

/** Plain in-process pub/sub keyed by poll id. A throwing listener never stops the others. */
export function createBus(): Bus {
  const listeners = new Map<string, Set<() => void>>();
  return {
    emit(pollId) {
      const set = listeners.get(pollId);
      if (!set) return;
      for (const fn of [...set]) {
        try {
          fn();
        } catch {
          /* one bad subscriber must not block the rest */
        }
      }
    },
    on(pollId, fn) {
      let set = listeners.get(pollId);
      if (!set) listeners.set(pollId, (set = new Set()));
      set.add(fn);
      return () => {
        set.delete(fn);
        if (set.size === 0 && listeners.get(pollId) === set) listeners.delete(pollId);
      };
    },
  };
}
