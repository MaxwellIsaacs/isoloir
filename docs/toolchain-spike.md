# Toolchain spike (run on the build box before the spec was written)

Script: `docs/spike/spike.mjs`. Packages: `@noir-lang/noir_wasm@1.0.0`, `@noir-lang/noir_js@1.0.0`,
`@aztec/bb.js@5.3.0`, Node 22. Circuit: `circuits/sealed_ballot`.

Measured on the 4-core, 7.5 GB ThinkPad:

- `compile(createFileManager(dir))` from `@noir-lang/noir_wasm` compiles the circuit in about 4 s
  with no nargo. Two compiles give byte-identical bytecode. `noir_version` reported: `1.0.0+275d3ab...`.
- `Barretenberg.new({threads: 2})` then `api.pedersenHash({inputs: [fr...], hashIndex: 0})` returns
  `{hash}`. Inputs and output are 32-byte big-endian `Uint8Array`s. A witness built from these
  hashes satisfies the circuit, so bb.js Pedersen equals Noir `std::hash::pedersen_hash`.
- `new UltraHonkBackend(program.bytecode, api)`, `generateProof(witness)` gives
  `{proof: Uint8Array(14656), publicInputs: string[4]}` in about 4.5 s.
  `verifyProof({proof, publicInputs})` is `true` in about 1 s. With `publicInputs[3]` (the signal)
  changed it is `false`.
- Verification key: 3680 bytes from `backend.getVerificationKey()`.
- Peak memory of the Node process: about 750 MB. Do not run many of these at once on this box.
- The first `Barretenberg.new` downloads the reference string (CRS) from
  `crs.aztec-cdn.foundation` into `~/.bb-crs` (about 15 s, 16 MB compressed G1 plus Grumpkin).
  In Node the directory is `process.env.CRS_PATH`; `gates/run.sh` points it at a shared cache.
  In the browser bb.js fetches the same hosts. Sealed must serve the CRS from its own origin
  (`/crs/`), see task 3.c. The host names are hard-coded in `@aztec/bb.js/dest/*/crs/net_crs.js`.
- npm downloads of the large tarballs time out now and then on this network. `gates/run.sh`
  retries `npm ci` three times with long fetch timeouts.
- Playwright: the pinned nixpkgs ships Playwright browsers 1.64.1 (Chromium build 1248). The dev
  shell sets `PLAYWRIGHT_BROWSERS_PATH`. `@playwright/test` must be exactly `1.64.1`.
- `node:sqlite` (`DatabaseSync`) works in Node 22.23.5 (SQLite 3.54.0). It prints an
  ExperimentalWarning, which is fine.
