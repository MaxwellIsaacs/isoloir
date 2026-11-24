import { describe, expect, it } from 'vitest';
import { ERROR_CODES, SealedError, errorBody } from './index.js';

describe('errors', () => {
  it('every error code maps to the status in the spec', () => {
    const spec: Record<string, number> = {
      bad_request: 400, invalid_proof: 400, invalid_signature: 400, unknown_root: 400,
      unauthorized: 401, not_found: 404, poll_exists: 409, duplicate_nullifier: 409,
      duplicate_commitment: 409, invite_used: 409, invite_required: 403, roll_full: 409,
      closed: 410, not_closed: 409, too_large: 413, rate_limited: 429, verifier_unavailable: 503,
    };
    expect({ ...ERROR_CODES }).toEqual(spec);
    for (const [code, status] of Object.entries(spec)) {
      expect(new SealedError(code as keyof typeof ERROR_CODES, 'm').status).toBe(status);
    }
    expect(new SealedError('offline', 'm').status).toBeUndefined();
    expect(errorBody('closed', 'Done.')).toEqual({ error: { code: 'closed', message: 'Done.' } });
    expect(new SealedError('rate_limited', 'm', 7).retryAfterSeconds).toBe(7);
  });
});
