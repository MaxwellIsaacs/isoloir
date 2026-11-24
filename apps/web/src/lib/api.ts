import {
  AdminResponse,
  api as paths,
  Bundle,
  CastBallotResponse,
  CreatePollResponse,
  EntriesResponse,
  ErrorBody,
  EventsState,
  GetPollResponse,
  HealthResponse,
  isErrorCode,
  JoinResponse,
  LifecycleResponse,
  ResultsResponse,
  RollResponse,
  SealedError,
  ServerEntriesResponse,
  ServerKeyResponse,
  type Ballot,
  type CloseRequest,
  type CreatePollRequest,
  type ErrorCode,
  type JoinRequest,
  type RevoteRequest,
  type UnsealRequest,
} from '@sealed/protocol/core';
import type { z } from 'zod';

export interface ApiOptions {
  /** Injected in tests. Defaults to the global fetch, looked up at call time. */
  fetch?: typeof fetch;
  /** Injected in tests. Defaults to the global EventSource. */
  EventSource?: typeof EventSource;
}

export interface Page {
  from?: number;
  limit?: number;
}

function fallbackCode(status: number): ErrorCode {
  if (status === 401) return 'unauthorized';
  if (status === 404) return 'not_found';
  if (status === 410) return 'closed';
  if (status === 413) return 'too_large';
  if (status === 429) return 'rate_limited';
  if (status === 503) return 'verifier_unavailable';
  return 'bad_request';
}

async function toError(res: Response): Promise<SealedError> {
  let code: ErrorCode = fallbackCode(res.status);
  let message = `The server answered ${res.status}.`;
  try {
    const parsed = ErrorBody.safeParse(await res.json());
    if (parsed.success) {
      message = parsed.data.error.message;
      if (isErrorCode(parsed.data.error.code)) code = parsed.data.error.code;
    }
  } catch {
    // keep the fallback
  }
  let retry: number | undefined;
  if (code === 'rate_limited') {
    const n = Number(res.headers.get('retry-after'));
    retry = Number.isFinite(n) && n >= 0 ? n : 0;
  }
  return new SealedError(code, message, retry);
}

export function createApi(origin = '', options: ApiOptions = {}) {
  const base = origin.replace(/\/+$/, '');

  async function call<S extends z.ZodType>(
    schema: S,
    method: 'GET' | 'POST',
    path: string,
    init: { body?: unknown; token?: string; query?: Record<string, number | undefined> } = {},
  ): Promise<z.infer<S>> {
    const doFetch = options.fetch ?? globalThis.fetch.bind(globalThis);
    const params = new URLSearchParams();
    for (const [k, v] of Object.entries(init.query ?? {})) if (v !== undefined) params.set(k, String(v));
    const qs = params.toString();
    const headers: Record<string, string> = { accept: 'application/json' };
    if (init.body !== undefined) headers['content-type'] = 'application/json';
    if (init.token) headers.authorization = `Bearer ${init.token}`;
    let res: Response;
    try {
      res = await doFetch(`${base}${path}${qs ? `?${qs}` : ''}`, {
        method,
        headers,
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
      });
    } catch {
      throw new SealedError('offline', 'The network is not reachable.');
    }
    if (!res.ok) throw await toError(res);
    let json: unknown;
    try {
      json = await res.json();
    } catch {
      throw new SealedError('bad_request', 'The server sent a reply that is not JSON.');
    }
    const parsed = schema.safeParse(json);
    if (!parsed.success) throw new SealedError('bad_request', 'The server sent a reply in an unexpected shape.');
    return parsed.data;
  }

  return {
    createPoll: (req: CreatePollRequest) => call(CreatePollResponse, 'POST', paths.polls, { body: req }),
    getPoll: (id: string) => call(GetPollResponse, 'GET', paths.poll(id)),
    getRoll: (id: string) => call(RollResponse, 'GET', paths.roll(id)),
    join: (id: string, req: JoinRequest) => call(JoinResponse, 'POST', paths.join(id), { body: req }),
    castBallot: (id: string, ballot: Ballot) => call(CastBallotResponse, 'POST', paths.ballots(id), { body: ballot }),
    revote: (id: string, req: RevoteRequest) => call(CastBallotResponse, 'POST', paths.revotes(id), { body: req }),
    close: (id: string, adminToken: string, req: CloseRequest = {}) =>
      call(LifecycleResponse, 'POST', paths.close(id), { body: req, token: adminToken }),
    unseal: (id: string, adminToken: string, req: UnsealRequest) =>
      call(LifecycleResponse, 'POST', paths.unseal(id), { body: req, token: adminToken }),
    getAdmin: (id: string, adminToken: string) => call(AdminResponse, 'GET', paths.admin(id), { token: adminToken }),
    getResults: (id: string) => call(ResultsResponse, 'GET', paths.results(id)),
    getEntries: (id: string, page: Page = {}) => call(EntriesResponse, 'GET', paths.entries(id), { query: { ...page } }),
    getBundle: (id: string) => call(Bundle, 'GET', paths.bundle(id)),
    getServerLog: (page: Page = {}) => call(ServerEntriesResponse, 'GET', paths.log, { query: { ...page } }),
    getHealth: () => call(HealthResponse, 'GET', paths.health),
    getServerKey: () => call(ServerKeyResponse, 'GET', paths.serverKey),
    /** Live state over server-sent events. Returns the unsubscribe function. */
    subscribe(id: string, onState: (state: EventsState) => void): () => void {
      const ES = options.EventSource ?? globalThis.EventSource;
      if (!ES) return () => undefined;
      const source = new ES(`${base}${paths.events(id)}`);
      source.addEventListener('state', (ev) => {
        try {
          const parsed = EventsState.safeParse(JSON.parse((ev as MessageEvent<string>).data));
          if (parsed.success) onState(parsed.data);
        } catch {
          // ignore a malformed event
        }
      });
      return () => source.close();
    },
  };
}

export type Api = ReturnType<typeof createApi>;
