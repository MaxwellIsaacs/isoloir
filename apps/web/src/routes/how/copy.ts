// All words on /how. Interface copy rules apply (design/design-rules.org).
export const TITLE = 'How a ballot stays sealed';

export const LEDE =
  'Watch one ballot go through Isoloir, in this browser, with real values. Nothing here is a canned string and nothing leaves this page.';

export const MODEL_NOTE =
  'This page runs a small model of the protocol: a roll of eight voters, a tree three levels deep. It uses SHA-256 where the real system uses Pedersen, so that it runs here in plain code without a prover. The sealing step uses the real X25519 and XChaCha20 ciphers.';

export const STEPS = [
  { id: 'join', short: 'Join', title: 'You get on the roll.' },
  { id: 'prove', short: 'Prove', title: 'You prove you are on the roll, without saying where.' },
  { id: 'seal', short: 'Seal', title: 'You choose, and the choice is sealed.' },
  { id: 'log', short: 'Log', title: 'Your ballot goes into the log.' },
  { id: 'count', short: 'Count', title: 'The poll closes and the seal key is published.' },
  { id: 'recount', short: 'Recount', title: 'Anyone can count it again.' },
] as const;

export const JOIN = {
  intro:
    'Your device makes a random secret. It computes a commitment from the secret and sends only the commitment. The commitment becomes one leaf of a tree, and the root of the tree is what every ballot is later checked against.',
  button: 'Make my secret',
  again: 'Make another secret',
  secret: 'Your secret',
  commitment: 'Your commitment',
  root: 'Roll root',
  rootBefore: 'Roll root before you joined',
  server: 'The server sees the commitment, never the secret.',
  treeLabel: 'The roll as a tree of eight leaves',
  spare: 'You have not made a secret yet, so this step uses a spare one. Make yours in step 1.',
};

export const PROVE = {
  intro:
    'To vote you show that your commitment is somewhere under the root, and you hand over a nullifier: a fingerprint of your secret and this poll. The server learns the root, the poll, the nullifier and a key for your ballot. It does not learn which leaf is yours.',
  publicTitle: 'What the server is shown',
  root: 'Root',
  scope: 'Poll scope',
  nullifier: 'Nullifier',
  keyPrint: 'Ballot key fingerprint',
  privateSummary: 'what stays on your device',
  privateSecret: 'Your secret',
  privateLeaf: 'Your leaf position',
  privatePath: 'The three hashes beside your path',
  twice: 'Try to vote twice',
  notOnRoll: 'Try with a secret that is not on the roll',
  reallyZk:
    'The real proof is a zero-knowledge proof made by a circuit. It shows all of this without revealing the secret or the leaf position. Here the check runs in the open so you can see it.',
  circuitLink: 'Read the circuit source',
  circuitTitle: 'The ballot circuit',
  circuitHint: 'The text of circuits/sealed_ballot/src/main.nr, as it was when this page was built.',
};

export const SEAL = {
  intro:
    'Your choice is padded to a fixed length and sealed to the poll key, which nobody holds until the poll closes. Pick an option and watch what comes out.',
  group: 'Your choice',
  padded: 'Padded plaintext length',
  ciphertext: 'Ciphertext',
  lengthsTitle: 'Every choice seals to the same length',
  lengthsNote: 'The length does not give your choice away.',
  serverTitle: 'What the server sees',
  serverSig: 'Signature',
  serverNot: 'Not in view: your choice, your secret, which leaf is yours.',
};

export const LOG = {
  intro:
    'The server writes every poll, join and ballot into a log. Each entry carries its own hash and the hash of the entry before it. Change one entry and the hashes after it no longer fit.',
  tamper: 'Tamper with an entry',
  restore: 'Restore the log',
  matches: 'matches',
  mismatch: 'does not match',
  headTitle: 'Signed head',
  receiptTitle: 'The receipt you keep',
  receiptNote: 'Keep this. Anyone can check that your ballot is in the log without learning what it says.',
  tamperedNote: 'Entry 1 was changed by one bit. Every hash from there on does not match.',
};

export const COUNT = {
  intro:
    'When the poll closes the server publishes the seal key. Every sealed ballot can now be opened by anyone, and the bars fill from what comes out.',
  button: 'Close the poll',
  key: 'Seal key',
  keyHidden: 'Not published yet.',
  you: 'you',
  tallyLabel: 'Totals',
};

export const RECOUNT = {
  intro:
    'Nothing in the count needs trust in the server. Anyone can take the log, the signed head and the published key, and run these checks again.',
  button: 'Recount',
  needClose: 'Close the poll first, so the key is published.',
  names: {
    chain: 'The chain of hashes holds',
    signature: 'The signatures verify',
    proofs: 'Each proof stand-in matches its public inputs',
    nullifiers: 'No nullifier appears twice',
    decrypt: 'Every ballot opens with the published key',
    totals: 'The totals match',
  },
  pass: 'Passed',
  fail: 'Failed',
  skipped: 'Not run',
  waiting: 'Not run yet',
  brokenAtChain: 'The recount fails at the chain step, because you changed an entry in step 4.',
};

export const CLOSING = {
  lead: 'This is what Isoloir protects. Here is what it does not.',
  link: 'What Isoloir does not do',
};
