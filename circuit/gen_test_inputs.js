// Generates valid Prover.toml values using @aztec/bb.js Pedersen hash (BarretenbergSync API)
// Run: node gen_test_inputs.js
const { BarretenbergSync } = require('@aztec/bb.js');

function toBytes32(n) {
  const buf = new Uint8Array(32);
  const hex = BigInt(n).toString(16).padStart(64, '0');
  for (let i = 0; i < 32; i++) {
    buf[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return buf;
}

function bytesToHex(bytes) {
  return '0x' + Buffer.from(bytes).toString('hex');
}

async function pedersenHash(bb, inputs) {
  const result = bb.pedersenHash({ inputs, hashIndex: 0 });
  return result.hash;
}

async function main() {
  const bb = await BarretenbergSync.new();

  const secret = toBytes32(42);
  const electionId = toBytes32(1);
  const zero = toBytes32(0);

  // commitment = pedersen_hash([secret])
  const commitment = await pedersenHash(bb, [secret]);
  console.log('commitment:', bytesToHex(commitment));

  // For a trivial 1-voter tree at depth 16, all siblings are zero hashes
  // voter_root = hash up from commitment with all zero siblings (leaf_index = 0, always left)
  let current = commitment;
  for (let i = 0; i < 16; i++) {
    current = await pedersenHash(bb, [current, zero]);
  }
  const voterRoot = current;
  console.log('voter_root:', bytesToHex(voterRoot));

  // nullifier = pedersen_hash([secret, election_id])
  const nullifier = await pedersenHash(bb, [secret, electionId]);
  console.log('nullifier:', bytesToHex(nullifier));

  // Print Prover.toml
  const zeros = Array(16).fill('"0"').join(', ');
  console.log('\n--- Prover.toml ---');
  console.log(`secret = "42"`);
  console.log(`leaf_index = "0"`);
  console.log(`merkle_path = [${zeros}]`);
  console.log(`voter_root = "${bytesToHex(voterRoot)}"`);
  console.log(`election_id = "1"`);
  console.log(`nullifier = "${bytesToHex(nullifier)}"`);
  console.log(`choice_index = "0"`);

  bb.destroy();
}
main().catch(console.error);
