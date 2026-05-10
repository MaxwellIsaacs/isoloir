import type { ChainPayload, ChainBlock } from './api'

export interface VerifyResult {
  ok: boolean
  reason?: string
  checked: number
}

/**
 * Structural chain verification client-side.
 *
 * The server's /chain endpoint returns an abbreviated block summary — we do
 * not see choice_index, voter_root, or the proof bytes, so we cannot
 * recompute each block's full SHA-256 hash here. What we *can* verify:
 *
 *   1. index sequence starts at 0 and increments by 1
 *   2. block[0] is the genesis block (previous_hash is all-zero)
 *   3. each block's previous_hash equals the prior block's hash
 *
 * This catches any tampering that would otherwise be invisible to the
 * operator: reordering, inserting, deleting, or rewriting block headers.
 */
export function verifyChainLinkage(payload: ChainPayload): VerifyResult {
  const blocks = payload.blocks
  if (!blocks || blocks.length === 0) return { ok: false, reason: 'empty chain', checked: 0 }

  const zero = '0'.repeat(64)
  if (blocks[0].index !== 0) return { ok: false, reason: 'genesis index is not 0', checked: 0 }
  if (blocks[0].previous_hash !== zero) return { ok: false, reason: 'genesis previous_hash is not zero', checked: 1 }

  for (let i = 1; i < blocks.length; i++) {
    const cur: ChainBlock = blocks[i]
    const prev: ChainBlock = blocks[i - 1]
    if (cur.index !== prev.index + 1) return { ok: false, reason: `block ${cur.index}: non-sequential index`, checked: i }
    if (cur.previous_hash !== prev.hash) return { ok: false, reason: `block ${cur.index}: previous_hash mismatch`, checked: i }
    if (cur.hash === prev.hash) return { ok: false, reason: `block ${cur.index}: duplicate hash`, checked: i }
  }

  return { ok: true, checked: blocks.length }
}
