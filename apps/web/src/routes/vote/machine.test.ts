import { describe, expect, it, vi } from 'vitest';
import { ERROR_CODES } from '../../../../../packages/protocol/src/core/index.js';
import { makePoll, makeReceipt, FAKE_PROOF, FAKE_KEY } from '../../../../../packages/protocol/src/testing/index.js';
import { createVault } from '../../lib/vault';
import { copy } from './copy';
import { createKeep } from './keep';
import {
  dispositionFor,
  initialState,
  reduce,
  runLoad,
  type Deps,
  type Effect,
  type Event,
  type State,
} from './machine';

// `npm test` runs before the build, so package entry points (which point at dist) may not exist.
vi.mock('@sealed/protocol/core', () => import('../../../../../packages/protocol/src/core/index.js'));
vi.mock('@sealed/protocol/crypto', () => import('../../../../../packages/protocol/src/crypto/index.js'));

function run(events: Event[], from: State = initialState): { state: State; effects: Effect[][] } {
  let state = from;
  const effects: Effect[][] = [];
  for (const e of events) {
    const r = reduce(state, e);
    state = r.state;
    effects.push(r.effects);
  }
  return { state, effects };
}
const types = (all: Effect[][]) => all.flat().map((e) => e.type);
const loaded = (over: Partial<Extract<Event, { type: 'loaded' }>> = {}): Event => ({
  type: 'loaded',
  status: 'open',
  cast: false,
  hasCredential: false,
  joined: false,
  ...over,
});

function memoryStorage(): Storage {
  const m = new Map<string, string>();
  return {
    get length() {
      return m.size;
    },
    key: (i) => [...m.keys()][i] ?? null,
    getItem: (k) => m.get(k) ?? null,
    setItem: (k, v) => void m.set(k, v),
    removeItem: (k) => void m.delete(k),
    clear: () => m.clear(),
  };
}

describe('ballot page machine', () => {
  it('a choice made before the credential is ready is sent when it arrives', () => {
    const a = run([loaded({ joined: true }), { type: 'choose', answers: [1], instant: true }]);
    expect(a.state.phase).toBe('sending');
    expect(a.state.stage).toBe('waiting');
    expect(types(a.effects)).not.toContain('send');
    const b = run([{ type: 'credReady' }], a.state);
    expect(b.state.stage).toBe('posting');
    expect(types(b.effects)).toEqual(['send']);
    expect(run([{ type: 'sent' }], b.state).state.phase).toBe('cast');

    // The same through the undo window.
    const c = run([loaded({ joined: true }), { type: 'choose', answers: [0], instant: false }, { type: 'windowEnded' }, { type: 'credReady' }]);
    expect(c.state.stage).toBe('posting');
    expect(types(c.effects).filter((t) => t === 'send')).toHaveLength(1);
  });

  it('changing the choice in the undo window sends only the last one', () => {
    const r = run([
      loaded({ hasCredential: true }),
      { type: 'choose', answers: [0], instant: false },
      { type: 'choose', answers: [2], instant: false },
      { type: 'windowEnded' },
      { type: 'windowEnded' },
    ]);
    expect(r.state.answers).toEqual([2]);
    expect(types(r.effects).filter((t) => t === 'send')).toHaveLength(1);
    // Each tap restarts the window.
    expect(types(r.effects).filter((t) => t === 'startUndo')).toHaveLength(2);
    expect(types(r.effects).filter((t) => t === 'cancelUndo').length).toBeGreaterThanOrEqual(2);
  });

  it('undo returns to ready and sends nothing', () => {
    const r = run([loaded({ hasCredential: true }), { type: 'choose', answers: [1], instant: false }, { type: 'undo' }, { type: 'windowEnded' }]);
    expect(r.state.phase).toBe('ready');
    expect(r.state.answers).toBeNull();
    expect(types(r.effects)).not.toContain('send');
  });

  it('every server error code maps to a state with copy', () => {
    const codes = [...Object.keys(ERROR_CODES), 'offline', 'not_on_roll', 'unsupported', 'out_of_memory', 'failed', 'storage'] as Parameters<typeof dispositionFor>[0][];
    for (const code of codes) {
      const d = dispositionFor(code);
      expect(d, code).toBeDefined();
      const sending = run([loaded({ hasCredential: true }), { type: 'choose', answers: [0], instant: true }]).state;
      const after = reduce(sending, { type: 'sendFailed', code }).state;
      if (after.phase === 'cast') {
        expect(code).toBe('duplicate_nullifier');
        expect(after.already).toBe(true);
      } else if (after.phase === 'sending' || after.phase === 'chosen' || after.phase === 'ready') {
        if (d.kind === 'refresh') {
          // Handled silently: the roll is fetched again and the ballot is retried once.
          expect(after.cred, code).toBe('proving');
          continue;
        }
        expect(after.notice, code).not.toBeNull();
        const n = copy.notices[after.notice!];
        expect(n.title.length, code).toBeGreaterThan(0);
        expect(n.body.length, code).toBeGreaterThan(0);
      } else if (after.phase === 'unsupported') {
        expect(copy.phases[after.unsupported].title.length).toBeGreaterThan(0);
      } else {
        const p = copy.phases[after.phase as keyof typeof copy.phases];
        expect(p, `${code} -> ${after.phase}`).toBeDefined();
        expect(p.title.length).toBeGreaterThan(0);
      }
      const loadState = reduce(initialState, { type: 'loadFailed', code }).state;
      expect(loadState.phase, code).not.toBe('loading');
    }
    expect(dispositionFor('closed')).toEqual({ kind: 'phase', phase: 'closed' });
    expect(dispositionFor('rate_limited').kind).toBe('retry');
    expect(dispositionFor('unknown_root').kind).toBe('refresh');
    expect(copy.phases.invite_needed.title).toBe('This poll is by invitation. Open the link you were sent.');
  });

  it('retries count down and send again, and unknown_root refreshes once', () => {
    const sending = run([loaded({ hasCredential: true }), { type: 'choose', answers: [0], instant: true }]).state;
    const rl = run([{ type: 'sendFailed', code: 'rate_limited', retryAfter: 2 }, { type: 'tick' }, { type: 'tick' }], sending);
    expect(types(rl.effects)).toEqual(['send']);
    expect(rl.state.stage).toBe('posting');
    const stale = run([{ type: 'sendFailed', code: 'unknown_root' }], sending);
    expect(types(stale.effects)).toEqual(['refresh']);
    const twice = run([{ type: 'credReady' }, { type: 'sendFailed', code: 'unknown_root' }], stale.state);
    expect(types(twice.effects)).not.toContain('refresh');
    expect(twice.state.stage).toBe('refused');
  });

  it('a stored credential is reused and a stored cast shows the cast state', async () => {
    const storage = memoryStorage();
    const vault = createVault(() => storage);
    const keep = createKeep(() => storage);
    const poll = makePoll({ poll_id: '0123456789abcdef', seal_pk: FAKE_KEY, status: 'open' });
    const calls: string[] = [];
    const deps: Deps = {
      api: {
        getPoll: async () => poll,
        getRoll: async () => {
          calls.push('roll');
          return { commitments: [], root: `0x${'0'.repeat(64)}` };
        },
        join: async () => {
          calls.push('join');
          return { index: 0, receipt: makeReceipt() };
        },
        castBallot: async () => ({ receipt: makeReceipt() }),
        revote: async () => ({ receipt: makeReceipt() }),
      },
      vault,
      keep,
      prover: {
        warm: async () => {
          calls.push('warm');
        },
        commitment: async () => {
          calls.push('commitment');
          return `0x${'1'.repeat(64)}`;
        },
        prepareCredential: async (input) => {
          calls.push('prove');
          return { root: `0x${'2'.repeat(64)}`, nullifier: `0x${'3'.repeat(64)}`, bk_pk: FAKE_KEY, proof: FAKE_PROOF, ...(input && {}) } as never;
        },
        progress: () => 0,
      },
    };
    const id = poll.poll.poll_id;
    const events: Event[] = [];
    const io = { emit: (e: Event) => void events.push(e) };

    // First visit: join, roll, prove, and the secret is stored.
    await runLoad(deps, id, io);
    expect(calls).toEqual(['warm', 'commitment', 'join', 'roll', 'prove']);
    expect(events.at(-1)).toEqual({ type: 'credReady' });
    const stored = vault.get('voter', id)!;
    expect(stored.credential).toBeDefined();
    expect(stored.joined?.index).toBe(0);

    // Second visit: nothing is proved or sent, the stored credential is used, and since task 9.a
    // the prover is not even warmed (no wasm or reference string is fetched).
    calls.length = 0;
    events.length = 0;
    await runLoad(deps, id, io);
    expect(calls).toEqual([]);
    expect(events[0]).toMatchObject({ type: 'loaded', hasCredential: true, joined: true, cast: false });
    expect(reduce(initialState, events[0]!).state.cred).toBe('prepared');

    // After a cast, the cast state shows straight away and the prover is not touched.
    vault.update('voter', id, (v) => ({ ...v!, cast: { receipt: makeReceipt(), at: '2026-01-01T00:00:00.000Z' } }));
    calls.length = 0;
    events.length = 0;
    await runLoad(deps, id, io);
    expect(calls).toEqual([]);
    expect(events).toEqual([{ type: 'loaded', status: 'open', cast: true, hasCredential: true, joined: true }]);
    expect(reduce(initialState, events[0]!).state.phase).toBe('cast');
  });
});
