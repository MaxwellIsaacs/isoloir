// Child process for the crash test: appends join entries in a loop until it is killed.
import { createHash } from 'node:crypto';
import { openStore } from './index.js';
import type { Checkpoint, LogEntry } from '@sealed/protocol/core';

const [path] = process.argv.slice(2);
if (!path) throw new Error('usage: kill-child <db path>');
const store = openStore(path);
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const cp = (size: number, head: string): Checkpoint => ({ poll_id: '0123456789abcdef', size, head, at: '2026-01-01T12Z', key_id: '0123456789abcdef', sig: 'AAAA' });
const mk = (seq: number, prev: string, type: string, body: unknown): LogEntry =>
  ({ seq, prev, type, body, hash: sha(JSON.stringify([seq, type, body, prev])) }) as unknown as LogEntry;

const poll = mk(0, '0'.repeat(64), 'poll', {
  v: 1,
  poll_id: '0123456789abcdef',
  def: { questions: [], eligibility: 'link', max_voters: 1000000, results: 'sealed', unseal: 'organiser', revote: false },
  seal_pk: 'AAAA',
  admin_hash: 'c'.repeat(64),
  created: '2026-01-01T12:00Z',
  key_id: '0123456789abcdef',
});
store.createPoll({ pollId: '0123456789abcdef', entry: poll, checkpoint: cp(1, poll.hash), adminHash: 'c'.repeat(64) });
process.stdout.write('ready\n');
let prev = poll.hash;
for (let seq = 1; ; seq++) {
  const commitment = '0x' + seq.toString(16).padStart(64, '0');
  const e = mk(seq, prev, 'join', { commitment });
  store.appendEntry('0123456789abcdef', e, cp(seq + 1, e.hash), { join: { commitment } });
  prev = e.hash;
}
