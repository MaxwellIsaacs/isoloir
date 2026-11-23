import { compile, createFileManager } from '@noir-lang/noir_wasm';
import { Noir } from '@noir-lang/noir_js';
import { Barretenberg, UltraHonkBackend } from '@aztec/bb.js';
import { createHash } from 'node:crypto';
const t0 = Date.now(); const T = (m) => console.log(((Date.now()-t0)/1000).toFixed(1)+'s', m);
const fm = createFileManager(new URL('./circuit', import.meta.url).pathname);
const { program } = await compile(fm);
T('compiled noir_version=' + program.noir_version + ' bytecode sha256=' + createHash('sha256').update(program.bytecode).digest('hex').slice(0,16));
const { program: p2 } = await compile(createFileManager(new URL('./circuit', import.meta.url).pathname));
console.log('deterministic bytecode:', p2.bytecode === program.bytecode);
const api = await Barretenberg.new({ threads: 2 });
T('bb up');
const fr = (n) => { const b = new Uint8Array(32); let x = BigInt(n); for (let i = 31; i >= 0; i--) { b[i] = Number(x & 255n); x >>= 8n; } return b; };
const hex = (u) => '0x' + Buffer.from(u).toString('hex');
const H = async (...xs) => (await api.pedersenHash({ inputs: xs, hashIndex: 0 })).hash;
const secret = fr(123456789n), scope = fr(42n);
const commitment = await H(secret);
// zero-subtree tree, one leaf at index 0
let zeros = [fr(0n)]; for (let i = 0; i < 16; i++) zeros.push(await H(zeros[i], zeros[i]));
let cur = commitment; const path = [];
for (let i = 0; i < 16; i++) { path.push(zeros[i]); cur = await H(cur, zeros[i]); }
const root = cur; const nullifier = await H(secret, scope);
T('hashed (33 pedersen)');
const noir = new Noir(program);
const inputs = { secret: hex(secret), leaf_index: 0, merkle_path: path.map(hex), voter_root: hex(root), scope: hex(scope), nullifier: hex(nullifier), signal: hex(fr(7n)) };
const { witness } = await noir.execute(inputs);
T('witness ok (so JS pedersen == Noir pedersen)');
const backend = new UltraHonkBackend(program.bytecode, api);
const proof = await backend.generateProof(witness);
T('proved; proof bytes=' + proof.proof.length + ' publicInputs=' + JSON.stringify(proof.publicInputs).slice(0,200));
console.log('verify good:', await backend.verifyProof(proof));
T('verified');
const bad = { proof: proof.proof, publicInputs: [...proof.publicInputs] }; bad.publicInputs[3] = hex(fr(8n));
let r; try { r = await backend.verifyProof(bad); } catch (e) { r = 'threw ' + e.message.slice(0,80); }
console.log('verify with changed signal:', r);
const vk = await backend.getVerificationKey(); console.log('vk bytes', vk.length, 'sha', createHash('sha256').update(vk).digest('hex').slice(0,16));
console.log('rss MB', Math.round(process.memoryUsage().rss/1e6));
await api.destroy();
