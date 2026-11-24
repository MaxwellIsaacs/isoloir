const enc = encodeURIComponent;
const poll = (id: string) => `/api/polls/${enc(id)}`;

export const api = {
  polls: '/api/polls',
  log: '/api/log',
  health: '/api/health',
  serverKey: '/.well-known/sealed-key.json',
  poll,
  roll: (id: string) => `${poll(id)}/roll`,
  join: (id: string) => `${poll(id)}/join`,
  ballots: (id: string) => `${poll(id)}/ballots`,
  revotes: (id: string) => `${poll(id)}/revotes`,
  close: (id: string) => `${poll(id)}/close`,
  unseal: (id: string) => `${poll(id)}/unseal`,
  admin: (id: string) => `${poll(id)}/admin`,
  results: (id: string) => `${poll(id)}/results`,
  entries: (id: string) => `${poll(id)}/entries`,
  bundle: (id: string) => `${poll(id)}/bundle`,
  events: (id: string) => `${poll(id)}/events`,
} as const;

export const page = {
  vote: (id: string) => `/p/${enc(id)}`,
  results: (id: string) => `/p/${enc(id)}/results`,
  manage: (id: string, adminSecretB64u: string) => `/p/${enc(id)}/manage#k=${adminSecretB64u}`,
  verify: (id: string) => `/p/${enc(id)}/verify`,
  invite: (id: string, tokenB64u: string) => `/p/${enc(id)}#i=${tokenB64u}`,
} as const;
