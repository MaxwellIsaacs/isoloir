export const ERROR_CODES = {
  bad_request: 400,
  invalid_proof: 400,
  invalid_signature: 400,
  unknown_root: 400,
  unauthorized: 401,
  not_found: 404,
  poll_exists: 409,
  duplicate_nullifier: 409,
  duplicate_commitment: 409,
  invite_used: 409,
  invite_required: 403,
  roll_full: 409,
  closed: 410,
  not_closed: 409,
  too_large: 413,
  rate_limited: 429,
  verifier_unavailable: 503,
} as const;

export type ErrorCode = keyof typeof ERROR_CODES;
/** `offline` is client-only: a network failure, no HTTP status. */
export type ClientErrorCode = ErrorCode | 'offline';

export function isErrorCode(s: unknown): s is ErrorCode {
  return typeof s === 'string' && Object.prototype.hasOwnProperty.call(ERROR_CODES, s);
}

export class SealedError extends Error {
  readonly code: ClientErrorCode;
  readonly status: number | undefined;
  retryAfterSeconds?: number;
  constructor(code: ClientErrorCode, message: string, retryAfterSeconds?: number) {
    super(message);
    this.name = 'SealedError';
    this.code = code;
    this.status = code === 'offline' ? undefined : ERROR_CODES[code];
    if (retryAfterSeconds !== undefined) this.retryAfterSeconds = retryAfterSeconds;
  }
}

export function errorBody(code: ErrorCode, message: string): { error: { code: ErrorCode; message: string } } {
  return { error: { code, message } };
}
