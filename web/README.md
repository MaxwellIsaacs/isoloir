# Sealed — web

Frontend for VoterChain. Six pages, one brand, one accent color.

## Run it

```bash
# terminal 1 — backend (from workspace root)
cargo run --package voter-chain-host

# terminal 2 — frontend (from web/)
npm install
npm run dev
# → http://127.0.0.1:5173
```

The dev server proxies `/api/*` to `http://localhost:3000` and sets the
`Cross-Origin-Opener-Policy` / `Cross-Origin-Embedder-Policy` headers
required for multi-threaded Barretenberg WASM proving.

The circuit artifact is served from `public/circuit/voter_chain_circuit.json`
— copy it again from `circuit/target/` if you recompile the circuit.

## Routes

| Route | Purpose |
|-------|---------|
| `/` | manifesto, CTAs |
| `/create` | organizer composes a new election |
| `/election/:id/manage?new=1` | admin console — open/close voting, share invite links, see chain |
| `/election/:id` | public results + client-side chain verification |
| `/election/:id/register?code=…` | voter redeems invite, establishes secret, submits commitment |
| `/election/:id/vote` | voter picks a choice, generates the ZK proof, submits |

## End-to-end smoke

1. `POST /create` a 3-voter election
2. copy an invite code → `/election/:id/register?code=…`
3. save the backup code, submit commitment
4. flip back to `/election/:id/manage` → `open voting`
5. navigate to `/election/:id/vote` → pick a choice → `seal this ballot`
6. wait 1–3s (the prover runs in-browser)
7. land on `sealed.` → visit `/election/:id` → click `run verification`
   to confirm the chain links back to the genesis block

## Notes

- Build (`npm run build`) currently OOMs on bb.js — use dev mode.
- Chain verification confirms **linkage** (indices, previous-hash chain)
  client-side. Full block-hash re-computation requires the server to
  return vote bodies, which the current `/chain` endpoint elides.
- No tests. The backend is covered; this is a prototype frontend.
