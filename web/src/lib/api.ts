const BASE = '/api'

async function req<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${BASE}${path}`, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
  })
  const text = await res.text()
  let json: any = null
  try { json = text ? JSON.parse(text) : null } catch { /* non-json */ }
  if (!res.ok) {
    const msg = json?.error ?? `${res.status} ${res.statusText}`
    throw new Error(msg)
  }
  return json as T
}

export type ElectionState = 'registration' | 'voting' | 'closed'

export interface ElectionMeta {
  election_id: string
  question: string
  options: string[]
  state: ElectionState
  registered_voters: number
  total_slots: number
  total_votes: number
  voter_root: string | null
}

export interface ElectionResults {
  question: string
  options: string[]
  state: ElectionState
  tally: Record<string, number>
  total_votes: number
  chain_valid: boolean
  chain_blocks: number
}

export interface ChainBlock {
  index: number
  timestamp: number
  previous_hash: string
  hash: string
  vote_count: number
  nullifiers: string[]
}

export interface ChainPayload {
  election_id: string
  question: string
  chain_valid: boolean
  blocks: ChainBlock[]
}

export interface CreateResponse {
  election_id: string
  admin_token: string
  passphrase: string
  max_voters: number
}

export interface PathResponse {
  leaf_index: number
  merkle_path: string[]
  voter_root: string
}

export const api = {
  create: (body: { question: string; options: string[]; voter_count: number; passphrase?: string }) =>
    req<CreateResponse>('/elections', { method: 'POST', body: JSON.stringify(body) }),

  get: (id: string) => req<ElectionMeta>(`/elections/${id}`),

  register: (id: string, passphrase: string, commitment: string) =>
    req<{ leaf_index: number; message: string }>(`/elections/${id}/register`, {
      method: 'POST',
      body: JSON.stringify({ passphrase, commitment }),
    }),

  path: (id: string, leaf: number) => req<PathResponse>(`/elections/${id}/path/${leaf}`),

  open: (id: string, admin_token: string) =>
    req<{ voter_root: string; registered_voters: number; message: string }>(`/elections/${id}/open`, {
      method: 'POST',
      body: JSON.stringify({ admin_token }),
    }),

  vote: (id: string, body: { nullifier: string; choice_index: number; voter_root: string; proof: string }) =>
    req<{ accepted: boolean }>(`/elections/${id}/votes`, { method: 'POST', body: JSON.stringify(body) }),

  results: (id: string) => req<ElectionResults>(`/elections/${id}/results`),

  chain: (id: string) => req<ChainPayload>(`/elections/${id}/chain`),

  close: (id: string, admin_token: string) =>
    req<{ message: string; total_votes: number; chain_valid: boolean }>(`/elections/${id}/close`, {
      method: 'POST',
      body: JSON.stringify({ admin_token }),
    }),
}
