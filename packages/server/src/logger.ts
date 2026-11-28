// The only place in the server allowed to print. One JSON line per event, on stderr.
// Fields that could identify a client are refused: thrown in tests, dropped in production.
// The time of a line is rounded to the minute (task 9.a): the log must not bin arrivals more
// finely than the hash chain already does.

export type LogFields = Record<string, string | number | boolean>;

const FORBIDDEN = new Set(['ip', 'address', 'remote', 'ua', 'user_agent', 'x-forwarded-for']);

function strict(): boolean {
  return process.env.NODE_ENV === 'test' || process.env.VITEST !== undefined;
}

function emit(level: 'info' | 'warn' | 'error', event: string, fields?: LogFields): void {
  const clean: LogFields = {};
  for (const [key, value] of Object.entries(fields ?? {})) {
    if (FORBIDDEN.has(key.toLowerCase())) {
      if (strict()) throw new Error(`logger: field "${key}" is not allowed in log lines`);
      continue;
    }
    clean[key] = value;
  }
  const line = JSON.stringify({ t: minute(new Date()), level, event, ...clean });
  process.stderr.write(line + '\n');
}

/** 2026-01-02T03:04Z: the minute, never the second. */
export function minute(date: Date): string {
  return date.toISOString().slice(0, 16) + 'Z';
}

export const log = {
  info: (event: string, fields?: LogFields): void => emit('info', event, fields),
  warn: (event: string, fields?: LogFields): void => emit('warn', event, fields),
  error: (event: string, fields?: LogFields): void => emit('error', event, fields),
};
