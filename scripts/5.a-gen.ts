// Gate helper for task 5.a: writes a create-poll body and a join body as JSON files.
// Usage: npx tsx scripts/5.a-gen.ts <out-dir>
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { newPollId, toB64u } from '@sealed/protocol/core';
import { deriveAdmin, newAdminSecret, newVoterSecret } from '@sealed/protocol/crypto';
import { createZk } from '@sealed/zk/node';

const out = process.argv[2];
if (!out) throw new Error('usage: 5.a-gen.ts <out-dir>');
const pollId = newPollId();
const admin = deriveAdmin(newAdminSecret(), pollId);
const create = {
  poll_id: pollId,
  def: {
    questions: [{ kind: 'single', prompt: 'Where shall we eat?', options: ['Noodles', 'Tacos'] }],
    eligibility: 'link',
    max_voters: 10,
    results: 'sealed',
    unseal: 'organiser',
    revote: false,
  },
  seal_pk: toB64u(admin.sealPk),
  admin_hash: admin.adminHash,
};
const zk = await createZk();
const commitment = await zk.commitment(newVoterSecret());
writeFileSync(join(out, 'create.json'), JSON.stringify(create));
writeFileSync(join(out, 'join.json'), JSON.stringify({ commitment }));
writeFileSync(join(out, 'poll-id.txt'), pollId);
process.exit(0);
