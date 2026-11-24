export interface Limits {
  create: number;
  join: number;
  joinPerPoll: number;
  ballot: number;
  read: number;
  admin: number;
}

export const DEFAULT_LIMITS: Limits = { create: 10, join: 60, joinPerPoll: 10, ballot: 60, read: 600, admin: 120 };

function int(value: string | undefined, fallback: number, name: string): number {
  if (value === undefined || value === '') return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0) throw new Error(`${name} must be a non-negative integer`);
  return n;
}

export function loadLimits(env: Record<string, string | undefined>): Limits {
  return {
    create: int(env.SEALED_LIMIT_CREATE, DEFAULT_LIMITS.create, 'SEALED_LIMIT_CREATE'),
    join: int(env.SEALED_LIMIT_JOIN, DEFAULT_LIMITS.join, 'SEALED_LIMIT_JOIN'),
    joinPerPoll: int(env.SEALED_LIMIT_JOIN_PER_POLL, DEFAULT_LIMITS.joinPerPoll, 'SEALED_LIMIT_JOIN_PER_POLL'),
    ballot: int(env.SEALED_LIMIT_BALLOT, DEFAULT_LIMITS.ballot, 'SEALED_LIMIT_BALLOT'),
    read: int(env.SEALED_LIMIT_READ, DEFAULT_LIMITS.read, 'SEALED_LIMIT_READ'),
    admin: int(env.SEALED_LIMIT_ADMIN, DEFAULT_LIMITS.admin, 'SEALED_LIMIT_ADMIN'),
  };
}
