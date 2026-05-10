import { useEffect, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { SectionLabel } from '../components/SectionLabel'
import { StateChip } from '../components/StateChip'
import { Seal } from '../components/Seal'
import { ProofProgress } from '../components/ProofProgress'
import { Masthead } from '../components/Masthead'
import { api, type ElectionMeta } from '../lib/api'
import { loadVoter, clearVoter } from '../lib/storage'
import { restoreIdentity, generateVoteProof } from '../lib/prover'
import { shortHex } from '../lib/hex'

type Phase = 'loading' | 'picking' | 'proving' | 'sealed' | 'error' | 'missing-secret' | 'not-open'

export function Vote() {
  const { id = '' } = useParams()
  const [meta, setMeta] = useState<ElectionMeta | null>(null)
  const [choice, setChoice] = useState<number | null>(null)
  const [phase, setPhase] = useState<Phase>('loading')
  const [err, setErr] = useState<string | null>(null)
  const [proofStep, setProofStep] = useState(0)

  useEffect(() => {
    (async () => {
      try {
        const m = await api.get(id)
        setMeta(m)
        if (m.state !== 'voting') { setPhase('not-open'); return }
        const v = loadVoter(id)
        if (!v.secretHex || v.leafIndex === null) { setPhase('missing-secret'); return }
        setPhase('picking')
      } catch (e: any) { setPhase('error'); setErr(e.message ?? String(e)) }
    })()
  }, [id])

  async function submit() {
    if (choice === null || !meta) return
    setPhase('proving'); setErr(null)
    try {
      setProofStep(0)
      const v = loadVoter(id)
      if (!v.secretHex || v.leafIndex === null) throw new Error('missing voter identity')
      const path = await api.path(id, v.leafIndex)
      setProofStep(1)
      const identity = await restoreIdentity(v.secretHex)
      setProofStep(2)
      const proof = await generateVoteProof({
        identity,
        leafIndex: v.leafIndex,
        merklePathHex: path.merkle_path,
        voterRootHex: path.voter_root,
        electionIdHex: id,
        choiceIndex: choice,
      })
      setProofStep(3)
      const res = await api.vote(id, {
        nullifier: proof.nullifier,
        choice_index: choice,
        voter_root: proof.voterRoot,
        proof: proof.proof,
      })
      setProofStep(4)
      if (!res.accepted) throw new Error('server rejected the vote')
      clearVoter(id)
      setPhase('sealed')
    } catch (e: any) {
      setErr(e.message ?? String(e))
      setPhase('error')
    }
  }

  if (phase === 'proving') {
    return <ProofProgress stepIndex={proofStep} caption="sealing your ballot. your vote cannot be traced to you." />
  }

  if (phase === 'sealed') {
    return (
      <main className="page" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: '100vh', flexDirection: 'column', gap: 'var(--stack-md)' }}>
        <Seal size="lg" />
        <h1 className="display" style={{ fontSize: 'var(--fs-h1)' }}>
          <em className="italic">sealed.</em>
        </h1>
        <p className="lede italic" style={{ maxWidth: '36ch', textAlign: 'center' }}>
          your vote is in the chain. your vote cannot be traced to you.
        </p>
        <Link to={`/election/${id}`} className="cta cta--sm">see the results</Link>
      </main>
    )
  }

  return (
    <main className="page">
      <Masthead meta={`ballot · ${shortHex(id)}`} />

      {phase === 'not-open' && meta && (
        <section className="grid12" style={{ marginBottom: 'var(--stack-xl)' }}>
          <div style={{ gridColumn: '1 / span 9' }}>
            <SectionLabel num="—">not yet</SectionLabel>
            <h1 className="display" style={{ fontSize: 'var(--fs-h1)', marginTop: 16 }}>
              {meta.state === 'registration' ? <>registration is <em className="italic">still open.</em></> : <>this election is <em className="italic">sealed.</em></>}
            </h1>
            <p className="lede italic" style={{ maxWidth: '48ch', marginTop: 24 }}>
              {meta.state === 'registration'
                ? 'the organizer has not opened voting yet. your ballot stub is saved — come back once voting opens.'
                : 'voting has been closed. results are live on the election page.'}
            </p>
            <div style={{ marginTop: 'var(--stack-md)', display: 'flex', gap: 24 }}>
              <Link to={`/election/${id}`} className="cta cta--sm">go to the election</Link>
            </div>
          </div>
        </section>
      )}

      <section className="grid12" style={{ marginBottom: 'var(--stack-xl)' }}>
        <div style={{ gridColumn: '1 / span 10' }}>
          <SectionLabel num="00">ballot</SectionLabel>
          <h1 className="display italic" style={{ fontSize: 'var(--fs-h1)', marginTop: 16 }}>
            {meta?.question ?? 'loading…'}
          </h1>
          <div style={{ marginTop: 'var(--stack-md)' }}>
            {meta && <StateChip state={meta.state} />}
          </div>
        </div>
      </section>

      {phase === 'missing-secret' && (
        <section className="grid12">
          <div style={{ gridColumn: '1 / span 8', display: 'flex', flexDirection: 'column', gap: 20 }}>
            <p className="lede italic">no ballot stub on this device.</p>
            <p className="marginalia" style={{ maxWidth: '48ch' }}>
              paste the 64-character secret you saved at registration to restore your ballot.
            </p>
            <RestoreForm id={id} onRestored={() => window.location.reload()} />
          </div>
        </section>
      )}

      {phase === 'picking' && meta && (
        <>
          <section style={{ marginBottom: 'var(--stack-lg)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: 20 }}>
              <SectionLabel num="01">your choice</SectionLabel>
              <span className="eyebrow">single select</span>
            </div>
            <div className="option-list">
              {meta.options.map((opt, i) => (
                <button
                  key={opt}
                  className="option"
                  aria-pressed={choice === i}
                  onClick={() => setChoice(i)}
                >
                  <span className="option__idx">{String(i).padStart(2, '0')}</span>
                  <span className="option__label">{opt}</span>
                  <span className="option__mark" aria-hidden="true" />
                </button>
              ))}
            </div>
          </section>

          <section className="grid12" style={{ marginTop: 'var(--stack-lg)' }}>
            <div style={{ gridColumn: '1 / span 8' }}>
              <button
                className="cta cta--seal"
                disabled={choice === null}
                onClick={submit}
              >
                seal this ballot
              </button>
              <p className="marginalia" style={{ marginTop: 20, maxWidth: '48ch' }}>
                we will generate a zero-knowledge proof in this browser. expect a few seconds. do not close this tab.
              </p>
            </div>
          </section>
        </>
      )}

      {phase === 'error' && (
        <section className="grid12">
          <div style={{ gridColumn: '1 / span 8' }}>
            <div className="error">{err}</div>
            <Link to={`/election/${id}`} className="cta cta--sm" style={{ marginTop: 24 }}>back →</Link>
          </div>
        </section>
      )}
    </main>
  )
}

function RestoreForm({ id, onRestored }: { id: string; onRestored: () => void }) {
  const [secret, setSecret] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  return (
    <form
      onSubmit={async (e) => {
        e.preventDefault()
        setBusy(true); setErr(null)
        try {
          const { restoreIdentity } = await import('../lib/prover')
          const idn = await restoreIdentity(secret.trim())
          // crude: find our leaf index by looking at the registered voter list is not exposed — voter needs leaf_index too.
          // We ask the user to also paste it; see inline.
          const leafStr = prompt('your position number (from registration) ?') ?? ''
          const leaf = Number(leafStr)
          if (!Number.isFinite(leaf)) throw new Error('need leaf index')
          localStorage.setItem(`voter:${id}:secret`, idn.secretHex)
          localStorage.setItem(`voter:${id}:leaf_index`, String(leaf))
          onRestored()
        } catch (e: any) { setErr(e.message ?? String(e)) }
        finally { setBusy(false) }
      }}
      style={{ display: 'flex', flexDirection: 'column', gap: 16, maxWidth: 640 }}
    >
      <input
        className="field__input mono"
        style={{ fontSize: 14 }}
        placeholder="paste 64-character secret"
        value={secret}
        onChange={(e) => setSecret(e.target.value)}
      />
      <button type="submit" className="btn-primary" disabled={busy || !secret}>{busy ? 'restoring…' : 'restore'}</button>
      {err && <div className="error">{err}</div>}
    </form>
  )
}
