// Gate helper for task 6.a: creates a poll on a running server and prints its id.
// Usage: npx tsx scripts/6.a-create.ts <origin> <question>
import { newPollId, toB64u } from '@sealed/protocol/core';
import { deriveAdmin, newAdminSecret } from '@sealed/protocol/crypto';

const [origin, question] = process.argv.slice(2);
if (!origin || !question) throw new Error('usage: 6.a-create.ts <origin> <question>');
const pollId = newPollId();
const admin = deriveAdmin(newAdminSecret(), pollId);
const res = await fetch(`${origin}/api/polls`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({
    poll_id: pollId,
    def: {
      questions: [{ kind: 'single', prompt: question, options: ['Noodles', 'Tacos'] }],
      eligibility: 'link',
      max_voters: 10,
      results: 'sealed',
      unseal: 'organiser',
      revote: false,
    },
    seal_pk: toB64u(admin.sealPk),
    admin_hash: admin.adminHash,
  }),
});
if (res.status !== 201) {
  console.error(`create poll answered ${res.status}: ${await res.text()}`);
  process.exit(1);
}
console.log(pollId);
process.exit(0);
