import { useEffect, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { Masthead } from '../components/Masthead'
import { Colophon } from '../components/Colophon'
import { SectionLabel } from '../components/SectionLabel'
import { StateChip } from '../components/StateChip'
import { MonoHex } from '../components/MonoHex'
import { Marginalia } from '../components/Marginalia'
import { api, type ChainPayload, type ElectionResults } from '../lib/api'
import { loadVoter } from '../lib/storage'
import { shortHex } from '../lib/hex'
import { verifyChainLinkage } from '../lib/chain'

type Verify = { state: 'idle' | 'checking' | 'verified' | 'tampered'; detail?: string; checked?: number }

export function Election() {
  const { id = '' } = useParams()
  const [res, setRes] = useState<ElectionResults | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [verify, setVerify] = useState<Verify>({ state: 'idle' })
  const voter = loadVoter(id)

  async function refresh() {
    try { setRes(await api.results(id)) }
    catch (e: any) { setErr(e.message ?? String(e)) }
  }

  useEffect(() => {
    refresh()
    const t = setInterval(refresh, 8000)
    return () => clearInterval(t)
  }, [id])

  async function runVerify() {
    setVerify({ state: 'checking' })
    try {
      const payload: ChainPayload = await api.chain(id)
      // brief delay so the transition reads as an act, not an ajax blip
      await new Promise((r) => setTimeout(r, 600))
      const out = verifyChainLinkage(payload)
      if (out.ok) setVerify({ state: 'verified', checked: out.checked })
      else setVerify({ state: 'tampered', detail: out.reason, checked: out.checked })
    } catch (e: any) {
      setVerify({ state: 'tampered', detail: e.message ?? String(e) })
    }
  }

  const total = res?.total_votes ?? 0
  const sortedOptions = res?.options ?? []

  return (
    <main className="page">
      <Masthead meta={`election · ${shortHex(id)}`} />

      {/* header */}
      <section className="grid12" style={{ marginBottom: 'var(--stack-xl)' }}>
        <div style={{ gridColumn: '1 / span 9' }}>
          <SectionLabel num="00">the question</SectionLabel>
          <h1 className="display" style={{ fontSize: 'var(--fs-h1)', marginTop: 16 }}>
            {res?.question ?? <em className="italic">loading…</em>}
          </h1>
          <div style={{ marginTop: 'var(--stack-md)', display: 'flex', gap: 20, alignItems: 'center', flexWrap: 'wrap' }}>
            {res && <StateChip state={res.state} />}
            <MonoHex value={id} label="id" />
            <span className="mono" style={{ fontSize: 12, color: 'var(--ash)' }}>
              {total} vote{total === 1 ? '' : 's'} · {res?.chain_blocks ?? 0} block{res?.chain_blocks === 1 ? '' : 's'}
            </span>
          </div>
        </div>
        <div style={{ gridColumn: '10 / span 3', display: 'flex', alignItems: 'flex-end', justifyContent: 'flex-end' }}>
          {res?.state === 'registration' && (
            <span className="marginalia">registration open — use your invite link.</span>
          )}
        </div>
      </section>

      {/* Voting CTA — the dominant action when the election is open. */}
      {res?.state === 'voting' && (
        <section className="vote-call" style={{ marginBottom: 'var(--stack-xl)' }}>
          <div className="grid12" style={{ alignItems: 'center' }}>
            <div style={{ gridColumn: '1 / span 8' }}>
              <SectionLabel num="⤬">your turn</SectionLabel>
              <h2 className="display" style={{ fontSize: 'var(--fs-h2)', marginTop: 12, marginBottom: 16 }}>
                voting is <em className="italic">open.</em>
              </h2>
              {voter.leafIndex !== null && voter.secretHex ? (
                <p className="lede italic" style={{ maxWidth: '44ch' }}>
                  your ballot stub is on this device. open the ballot to pick a choice and seal a proof.
                </p>
              ) : (
                <p className="lede italic" style={{ maxWidth: '48ch' }}>
                  no ballot stub on this device. paste a claim code to register first, or restore your stub on the ballot screen.
                </p>
              )}
            </div>
            <div style={{ gridColumn: '9 / span 4', display: 'flex', justifyContent: 'flex-end', gap: 16, flexWrap: 'wrap' }}>
              {voter.leafIndex !== null && voter.secretHex ? (
                <Link to={`/election/${id}/vote`} className="cta cta--seal">open the ballot</Link>
              ) : (
                <>
                  <Link to={`/election/${id}/register`} className="cta cta--sm">register</Link>
                  <Link to={`/election/${id}/vote`} className="btn-ghost">restore stub</Link>
                </>
              )}
            </div>
          </div>
        </section>
      )}

      {err && <div className="error" style={{ marginBottom: 'var(--stack-lg)' }}>{err}</div>}

      {/* tally */}
      <section style={{ marginBottom: 'var(--stack-xl)' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: 20 }}>
          <SectionLabel num="01">live tally</SectionLabel>
          <span className="eyebrow">{total} submitted</span>
        </div>
        <div className="tally">
          {sortedOptions.map((opt) => {
            const count = res?.tally[opt] ?? 0
            const pct = total > 0 ? Math.round((count / total) * 100) : 0
            return (
              <div key={opt} className="tally__row">
                <div className="tally__label">{opt}</div>
                <div className="tally__count">{count} · {pct}%</div>
                <div className="tally__bar" style={{ ['--pct' as any]: `${pct}%` }} />
              </div>
            )
          })}
          {sortedOptions.length === 0 && <p className="marginalia">no options yet.</p>}
        </div>
      </section>

      {/* verify */}
      <section style={{ marginBottom: 'var(--stack-xl)' }}>
        <div className="grid12">
          <div style={{ gridColumn: '1 / span 8' }}>
            <SectionLabel num="02">verify this election</SectionLabel>

            <div className="verify">
              <div className="verify__status" data-state={verify.state === 'idle' ? 'checking' : verify.state}>
                {verify.state === 'idle' && <><em className="italic">ready to verify.</em></>}
                {verify.state === 'checking' && <><em className="italic">checking chain linkage…</em></>}
                {verify.state === 'verified' && <>✓ <em>verified.</em></>}
                {verify.state === 'tampered' && <>✗ tampered.</>}
              </div>
              {verify.state === 'verified' && (
                <p className="marginalia" style={{ maxWidth: '48ch' }}>
                  {verify.checked} blocks checked in your browser. indices are sequential, previous-hashes link cleanly back to the genesis block. the operator has not reordered or altered the record.
                </p>
              )}
              {verify.state === 'tampered' && (
                <p className="error">{verify.detail ?? 'chain integrity broken'}</p>
              )}
              <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap' }}>
                <button onClick={runVerify} className="btn-primary" disabled={verify.state === 'checking'}>
                  {verify.state === 'checking' ? 'verifying…' : 'run verification'}
                </button>
                <a
                  href={`/api/elections/${id}/chain`}
                  target="_blank"
                  rel="noreferrer"
                  className="btn-ghost"
                >download chain ↗</a>
              </div>
            </div>
          </div>
          <div style={{ gridColumn: '10 / span 3' }}>
            <Marginalia num="iv.">
              verification runs entirely in your browser. we re-walk the chain from block zero and confirm every link. if the server lies, the chain breaks.
            </Marginalia>
          </div>
        </div>
      </section>

      <Colophon />
    </main>
  )
}
