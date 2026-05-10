import { useState } from 'react'
import { Masthead } from '../components/Masthead'
import { Colophon } from '../components/Colophon'
import { SectionLabel } from '../components/SectionLabel'
import { Marginalia } from '../components/Marginalia'
import { Seal } from '../components/Seal'

export function About() {
  const [nerdOpen, setNerdOpen] = useState(false)

  return (
    <main className="page">
      <Masthead />

      {/* hero */}
      <section className="grid12" style={{ alignItems: 'start', marginBottom: 'var(--stack-xl)' }}>
        <div style={{ gridColumn: '1 / span 9' }}>
          <SectionLabel num="00">about</SectionLabel>
          <h1 className="display" style={{ fontSize: 'var(--fs-h1)', marginTop: 16 }}>
            a secret ballot <br/><em className="italic">as math.</em>
          </h1>
        </div>
        <div style={{ gridColumn: '10 / span 3', display: 'flex', justifyContent: 'flex-end' }}>
          <Seal size="lg" />
        </div>
      </section>

      {/* plain description */}
      <section className="grid12" style={{ marginBottom: 'var(--stack-xl)' }}>
        <div style={{ gridColumn: '1 / span 7' }} className="stack-md">
          <p className="lede">
            sealed is an invite-only polling tool. the organizer controls who can vote. the cryptography controls who sees the result.
          </p>
          <p style={{ fontSize: 17, lineHeight: 1.55, maxWidth: '58ch' }}>
            voters are handed a passphrase and a link. their browser generates a secret that never leaves the device, and sends the server only a one-way fingerprint. when they vote, a zero-knowledge proof asserts "i hold a secret in the roll" without revealing which one. the operator can count votes, publish results, and verify integrity. what they cannot do — no matter how privileged their access — is learn how any specific person voted.
          </p>
          <p className="lede italic" style={{ color: 'var(--seal)' }}>
            the operator sees results. not who said what.
          </p>
        </div>
        <div style={{ gridColumn: '9 / span 4' }}>
          <Marginalia num="i.">
            designed for unions, tenants, students, and anyone else whose honest vote depends on the person in charge not being able to see it.
          </Marginalia>
        </div>
      </section>

      <hr className="hr hr--strong" />

      {/* nerd toggle */}
      <section className="grid12" style={{ marginTop: 'var(--stack-lg)', marginBottom: nerdOpen ? 'var(--stack-xl)' : 'var(--stack-xl)' }}>
        <div style={{ gridColumn: '1 / span 9' }}>
          <button
            className="nerd-toggle"
            onClick={() => setNerdOpen((o) => !o)}
            aria-expanded={nerdOpen}
          >
            <span className="nerd-toggle__num">02</span>
            <span className="nerd-toggle__label display">
              {nerdOpen ? 'hide' : 'show'} the math — <em className="italic">for nerds.</em>
            </span>
            <span className="nerd-toggle__glyph" aria-hidden>{nerdOpen ? '×' : '+'}</span>
          </button>
        </div>
      </section>

      {nerdOpen && (
        <>
          {/* primitives */}
          <section className="grid12 nerd" style={{ marginBottom: 'var(--stack-xl)' }}>
            <div style={{ gridColumn: '1 / span 9' }}>
              <SectionLabel num="03">primitives</SectionLabel>
              <h2 className="display" style={{ fontSize: 'var(--fs-h2)', marginTop: 12, marginBottom: 28 }}>
                what's <em className="italic">under the hood.</em>
              </h2>

              <dl className="spec">
                <SpecRow term="curve" def="bn254 (alt_bn128). all field elements are 32-byte big-endian scalars reduced mod r." />
                <SpecRow term="hash" def="pedersen hash over bn254, hash_index = 0. used for commitments, nullifiers, and every internal merkle node. matches noir stdlib pedersen_hash and barretenberg cli." />
                <SpecRow term="commitment" def="commitment = pedersen([secret]). the secret is 32 random bytes reduced into the scalar field and kept in the browser's localStorage. the server only ever sees the commitment." />
                <SpecRow term="nullifier" def="nullifier = pedersen([secret, election_id]). deterministic per voter per election. the server rejects duplicates but cannot reverse it to an identity." />
                <SpecRow term="merkle tree" def="fixed depth 16 (up to 65,536 voters per election). empty slots are the zero field element. the voter_root is published when the organizer opens voting." />
                <SpecRow term="circuit" def="noir 1.0.0-beta.20. private inputs: secret, leaf_index, 16 sibling hashes. public inputs: voter_root, election_id, nullifier, choice_index. asserts commitment is in the tree and nullifier is correctly derived." />
                <SpecRow term="proving system" def="ultrahonk via barretenberg. client-side proving in the browser via @aztec/bb.js (matching nightly build 5.0.0-nightly.20260324). ~1–3s with shared-array threads, ~5s without." />
                <SpecRow term="verification" def="the server re-runs the proof's public-input commitment and verifies via the bb pipe backend. rejects malformed, stale-root, or already-used-nullifier submissions." />
                <SpecRow term="audit chain" def="sha-256 chained blocks of (nullifier, choice, voter_root, hash(proof)). a block is sealed every 10 accepted votes or at election close. 'verify this election' re-walks the chain client-side." />
              </dl>
            </div>

            <div style={{ gridColumn: '10 / span 3' }}>
              <Marginalia num="ii.">
                secrets are generated and used only in the voter's browser. the server's audit chain is tamper-evident, not tamper-proof — verification is what makes it trustworthy.
              </Marginalia>
            </div>
          </section>

          {/* threat model */}
          <section className="grid12 nerd" style={{ marginBottom: 'var(--stack-xl)' }}>
            <div style={{ gridColumn: '1 / span 9' }}>
              <SectionLabel num="04">threat model</SectionLabel>
              <h2 className="display" style={{ fontSize: 'var(--fs-h2)', marginTop: 12, marginBottom: 28 }}>
                what we <em className="italic">can</em> and <em className="italic">cannot</em> defend against.
              </h2>

              <div className="threats">
                <ThreatRow
                  title="operator curiosity"
                  verdict="mitigated"
                  detail="the zk proof binds the nullifier to the secret without revealing either. no record links a vote to a voter."
                />
                <ThreatRow
                  title="operator tampering"
                  verdict="detectable"
                  detail="the audit chain is publicly downloadable. any insertion, deletion, or reorder breaks a block hash."
                />
                <ThreatRow
                  title="double voting"
                  verdict="blocked"
                  detail="nullifiers are deterministic. a second submission produces the same nullifier and is rejected."
                />
                <ThreatRow
                  title="passphrase leak"
                  verdict="partial"
                  detail="anyone with the passphrase can claim one of the N slots. the organizer is trusted to distribute it to stakeholders."
                />
                <ThreatRow
                  title="network-level deanonymization"
                  verdict="out of scope"
                  detail="ip/timing correlation is the voter's concern. use tor or a vpn for that level of threat."
                />
                <ThreatRow
                  title="coercion / vote-buying"
                  verdict="out of scope"
                  detail="receipt-freeness and coercion resistance (à la civitas / jcj) are not in v1. the voter can always prove their vote to a coercer who watches them cast it."
                />
              </div>
            </div>
          </section>

          {/* prior art */}
          <section className="grid12 nerd" style={{ marginBottom: 'var(--stack-xl)' }}>
            <div style={{ gridColumn: '1 / span 9' }}>
              <SectionLabel num="05">prior art</SectionLabel>
              <h2 className="display" style={{ fontSize: 'var(--fs-h2)', marginTop: 12, marginBottom: 28 }}>
                where this <em className="italic">comes from.</em>
              </h2>

              <div className="priors">
                <PriorRow
                  name="semaphore"
                  year="2019 →"
                  origin="privacy & scaling explorations"
                  stack="circom · groth16 · poseidon · ethereum"
                  takeaway="the direct ancestor. same commitment + merkle + nullifier primitive. semaphore is ethereum-native and on-chain; sealed runs the same shape on a single web server, with pedersen instead of poseidon and plonk-style ultrahonk instead of groth16. if you want composability with ethereum contracts, use semaphore. if you want a paste-a-link poll, sealed is the simpler cut."
                />
                <PriorRow
                  name="maci"
                  year="2020 →"
                  origin="vitalik / PSE"
                  stack="snarks · message encryption · coordinator"
                  takeaway="addresses collusion and vote-buying on top of semaphore's anonymity. the coordinator shuffles encrypted votes before tallying. heavier operational model — not a two-page web app."
                />
                <PriorRow
                  name="belenios"
                  year="2012 →"
                  origin="inria"
                  stack="threshold elgamal · homomorphic tally · bulletin board"
                  takeaway="an older, mature design used for real academic and union elections. homomorphic rather than zk — votes are encrypted and tallied without decryption. more infrastructure, stronger receipt-freeness story, and established auditability."
                />
                <PriorRow
                  name="civitas / jcj"
                  year="2005–2008"
                  origin="juels · catalano · jakobsson"
                  stack="mixnet · re-encryption · credentials"
                  takeaway="the formal treatment of coercion-resistant voting. unreasonable to run as a webapp, but every secret-ballot system owes its threat-model language to this paper."
                />
                <PriorRow
                  name="helios"
                  year="2008 →"
                  origin="ben adida"
                  stack="el gamal · zero-knowledge tallying"
                  takeaway="browser-based voting that predates modern zk. universities have used it for real student elections. no zk-snarks, no merkle-based eligibility — a precursor more than a competitor."
                />
              </div>
            </div>
          </section>

          {/* what sealed is not */}
          <section className="grid12 nerd" style={{ marginBottom: 'var(--stack-xl)' }}>
            <div style={{ gridColumn: '1 / span 8' }}>
              <SectionLabel num="06">what sealed is not</SectionLabel>
              <ul className="nots">
                <li><strong>a blockchain.</strong> the audit chain is a tamper-evident log, not a distributed ledger. one server runs each election.</li>
                <li><strong>a replacement for legally binding elections.</strong> receipt-freeness and formal auditability are not at the bar a real government ballot requires.</li>
                <li><strong>anonymous from a network adversary.</strong> ip and timing can still correlate an identity to a submission. use tor if that matters.</li>
                <li><strong>permanent.</strong> the reference server is in-memory. persistence is an obvious next step.</li>
              </ul>
            </div>
          </section>
        </>
      )}

      <Colophon />
    </main>
  )
}

function SpecRow({ term, def }: { term: string; def: string }) {
  return (
    <>
      <dt>{term}</dt>
      <dd>{def}</dd>
    </>
  )
}

function ThreatRow({ title, verdict, detail }: { title: string; verdict: string; detail: string }) {
  return (
    <div className="threat">
      <div className="threat__title">
        <span className="threat__name">{title}</span>
        <span className={`threat__verdict threat__verdict--${verdict.replace(/[^a-z]/g, '')}`}>
          {verdict}
        </span>
      </div>
      <p className="threat__detail">{detail}</p>
    </div>
  )
}

function PriorRow({ name, year, origin, stack, takeaway }: {
  name: string; year: string; origin: string; stack: string; takeaway: string;
}) {
  return (
    <article className="prior">
      <header className="prior__head">
        <h3 className="prior__name display">{name}</h3>
        <div className="prior__meta">
          <div>{year}</div>
          <div>{origin}</div>
        </div>
      </header>
      <div className="prior__stack mono">{stack}</div>
      <p className="prior__take">{takeaway}</p>
    </article>
  )
}
