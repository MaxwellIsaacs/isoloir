import { createHash, timingSafeEqual } from 'node:crypto';
import { SealedError, fromB64u, minuteStamp, pollIdDigest, scopeOf } from '@sealed/protocol/core';
import type { Checkpoint, LogEntry, PollDef, Receipt, ServerLogEntry } from '@sealed/protocol/core';
import { SERVER_LOG_ID, makeEntry, makeReceipt, makeServerEntry } from '@sealed/protocol/log';
import { MerkleTree, type Zk } from '@sealed/zk/node';
import type { Bus, Ledger, PollView, Signer, Verifier } from '../context.js';
import { log } from '../logger.js';
import { StoreConflict, type Effects, type Store } from '../store/index.js';

export const POLL_CACHE_MAX = 200;

export interface LedgerDeps {
  store: Store;
  signer: Signer;
  verifier: Verifier;
  /** Hashing for the incremental roll tree. */
  hasher: Pick<Zk, 'pedersen'>;
  clock: () => Date;
  bus: Bus;
}

/** Derived, in-memory view of one poll's roll. Always rebuildable from the database. */
interface RollState {
  tree: MerkleTree;
  commitments: string[];
  roots: Set<string>;
  current: string;
}

const SERVER_TYPES = new Set<string>(['poll', 'close', 'tally']);

function conflictToError(e: StoreConflict): Error {
  switch (e.code) {
    case 'poll_exists':
      return new SealedError('poll_exists', 'A poll with this id already exists.');
    case 'duplicate_commitment':
      return new SealedError('duplicate_commitment', 'This voter is already on the roll.');
    case 'duplicate_nullifier':
      return new SealedError('duplicate_nullifier', 'This ballot was already counted.');
    case 'invite_used':
      return new SealedError('invite_used', 'This invite was already used.');
    case 'invite_required':
      return new SealedError('invite_required', 'This poll needs a valid invite.');
    case 'roll_full':
      return new SealedError('roll_full', 'The roll is full.');
    case 'closed':
      return new SealedError('closed', 'This poll is closed.');
    default:
      return new Error('the log moved while appending');
  }
}

function isZodError(e: unknown): boolean {
  return typeof e === 'object' && e !== null && (e as { name?: unknown }).name === 'ZodError';
}

export function createLedger(deps: LedgerDeps): Ledger {
  const { store, signer, verifier, hasher, clock, bus } = deps;

  // One promise chain per key: appends to a poll run in order, different polls run side by side.
  const tails = new Map<string, Promise<unknown>>();
  function serial<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prior = tails.get(key) ?? Promise.resolve();
    const run = prior.then(fn, fn);
    const tail = run.catch(() => undefined);
    tails.set(key, tail);
    void tail.then(() => {
      if (tails.get(key) === tail) tails.delete(key);
    });
    return run;
  }

  // LRU of roll states, at most POLL_CACHE_MAX polls. Map order is recency order.
  const cache = new Map<string, Promise<RollState>>();
  function remember(pollId: string, p: Promise<RollState>): void {
    cache.delete(pollId);
    cache.set(pollId, p);
    while (cache.size > POLL_CACHE_MAX) {
      const oldest = cache.keys().next().value;
      if (oldest === undefined) break;
      cache.delete(oldest);
    }
  }
  function rollState(pollId: string): Promise<RollState> {
    const hit = cache.get(pollId);
    if (hit) {
      remember(pollId, hit);
      return hit;
    }
    const built = (async (): Promise<RollState> => {
      const commitments = store.getCommitments(pollId);
      const { tree, roots } = await MerkleTree.fromLeaves(hasher, commitments);
      return { tree, commitments: [...commitments], roots: new Set(roots), current: tree.root() };
    })();
    remember(pollId, built);
    built.catch(() => {
      if (cache.get(pollId) === built) cache.delete(pollId);
    });
    return built;
  }

  function requirePoll(pollId: string): void {
    if (!store.getPoll(pollId)) throw new SealedError('not_found', 'No such poll.');
  }

  function lastEntry(pollId: string): { entry: LogEntry | null; size: number } {
    const head = store.getHead(pollId);
    if (!head || head.size === 0) return { entry: null, size: 0 };
    const entry = store.getEntries(pollId, head.size - 1, 1)[0];
    if (!entry) throw new Error('the log head points at a missing entry');
    return { entry, size: head.size };
  }

  /** Appends a head entry to the server log. The poll's own append is already committed. */
  async function appendServerHead(pollId: string, cp: Checkpoint): Promise<void> {
    try {
      await serial(SERVER_LOG_ID, async () => {
        const head = store.getHead(SERVER_LOG_ID);
        const prev = head && head.size > 0 ? (store.getEntries(SERVER_LOG_ID, head.size - 1, 1)[0] ?? null) : null;
        const entry = makeServerEntry(prev as ServerLogEntry | null, { poll: pollIdDigest(pollId), size: cp.size, head: cp.head });
        const checkpoint = signer.checkpoint(SERVER_LOG_ID, entry.seq + 1, entry.hash);
        store.appendEntry(SERVER_LOG_ID, entry as unknown as LogEntry, checkpoint);
      });
    } catch (e) {
      log.warn('server log append failed', { name: e instanceof Error ? e.name : 'unknown' });
    }
  }

  async function commit(
    pollId: string,
    type: LogEntry['type'],
    body: unknown,
    effects: Effects | undefined,
    create?: { adminHash: string; sealSkEscrow?: string; invites?: string[]; closesAt?: string },
  ): Promise<{ entry: LogEntry; checkpoint: Checkpoint; receipt: Receipt }> {
    // Load the roll before writing so a join can update it right after the commit.
    const state = effects?.join ? await rollState(pollId) : null;
    const { entry: prev, size } = create ? { entry: null, size: 0 } : lastEntry(pollId);
    let entry: LogEntry;
    try {
      entry = makeEntry(prev, type, body);
    } catch (e) {
      if (isZodError(e)) throw new SealedError('bad_request', 'The entry is not well formed.');
      throw e;
    }
    const checkpoint = signer.checkpoint(pollId, size + 1, entry.hash);
    try {
      if (create) store.createPoll({ pollId, entry, checkpoint, ...create });
      else store.appendEntry(pollId, entry, checkpoint, effects);
    } catch (e) {
      if (e instanceof StoreConflict) throw conflictToError(e);
      throw e;
    }
    // The database has the entry. Only now does derived memory move.
    if (state && effects?.join) {
      try {
        const { root } = await state.tree.insert(effects.join.commitment);
        state.commitments.push(effects.join.commitment);
        state.roots.add(root);
        state.current = root;
      } catch (e) {
        cache.delete(pollId); // rebuilt from the database on next use
        log.warn('roll state dropped after a failed update', { name: e instanceof Error ? e.name : 'unknown' });
      }
    }
    const receipt = makeReceipt(entry, checkpoint);
    if (SERVER_TYPES.has(type)) await appendServerHead(pollId, checkpoint);
    bus.emit(pollId);
    return { entry, checkpoint, receipt };
  }

  return {
    async createPoll(input) {
      const { pollId, def, sealPk, adminHash, sealSk, invites } = input;
      const body = {
        v: 1,
        poll_id: pollId,
        def,
        seal_pk: sealPk,
        admin_hash: adminHash,
        ...(invites ? { invites } : {}),
        created: minuteStamp(clock()),
        key_id: signer.keyId,
        circuit: {
          noir: verifier.circuit.noir,
          bb: verifier.circuit.bb,
          bytecode_sha256: verifier.circuit.bytecode_sha256,
          vk_sha256: verifier.circuit.vk_sha256,
        },
      };
      return serial(pollId, async () => {
        const made = await commit(pollId, 'poll', body, undefined, {
          adminHash,
          ...(sealSk === undefined ? {} : { sealSkEscrow: sealSk }),
          ...(invites ? { invites } : {}),
          ...(def.closes ? { closesAt: def.closes } : {}),
        });
        if (def.results === 'live' && sealSk !== undefined) {
          // The key is public from the start: voting stays open, only the key is revealed.
          const unsealed = await commit(pollId, 'unseal', { seal_sk: sealSk }, { revealSealSk: sealSk });
          return { checkpoint: unsealed.checkpoint };
        }
        return { checkpoint: made.checkpoint };
      });
    },

    append(pollId, type, body, effects) {
      return serial(pollId, async () => {
        requirePoll(pollId);
        return commit(pollId, type, body, effects, undefined);
      });
    },

    poll(pollId): PollView | null {
      const row = store.getPoll(pollId);
      if (!row) return null;
      return {
        pollId: row.pollId,
        def: row.def as PollDef,
        status: row.status,
        sealPk: row.sealPk,
        ...(row.sealSk === undefined ? {} : { sealSk: row.sealSk }),
        rollSize: row.rollSize,
        ballotCount: row.ballotCount,
        scope: scopeOf(row.pollId),
        ...(row.closesAt === undefined ? {} : { closesAt: row.closesAt }),
      };
    },

    rootHistory(pollId) {
      return serial(pollId, async () => {
        requirePoll(pollId);
        const state = await rollState(pollId);
        return { has: (root: string) => state.roots.has(root), current: state.current };
      });
    },

    roll(pollId) {
      return serial(pollId, async () => {
        requirePoll(pollId);
        const state = await rollState(pollId);
        return { commitments: [...state.commitments], root: state.current };
      });
    },

    isAdmin(pollId, bearerToken) {
      const row = store.getPoll(pollId);
      let supplied = Buffer.alloc(32);
      let wellFormed = false;
      if (typeof bearerToken === 'string' && bearerToken.length > 0 && bearerToken.length <= 128) {
        try {
          const raw = fromB64u(bearerToken);
          supplied = createHash('sha256').update(raw).digest();
          wellFormed = true;
        } catch {
          /* not base64url */
        }
      }
      const expected = row && /^[0-9a-f]{64}$/.test(row.adminHash) ? Buffer.from(row.adminHash, 'hex') : Buffer.alloc(32, 1);
      const same = timingSafeEqual(supplied, expected);
      return same && wellFormed && row !== null;
    },
  };
}
