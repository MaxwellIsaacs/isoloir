import { useEffect, useState } from 'react'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import { Masthead } from '../components/Masthead'
import { Colophon } from '../components/Colophon'
import { SectionLabel } from '../components/SectionLabel'
import { Marginalia } from '../components/Marginalia'
import { MonoHex } from '../components/MonoHex'
import { Seal } from '../components/Seal'
import { api } from '../lib/api'
import { generateIdentity, type VoterIdentity } from '../lib/prover'
import { loadVoter, saveVoter } from '../lib/storage'
function normalizePassphrase(input: string): string {
  return input.trim().toLowerCase()
}

type Phase = 'init' | 'generating' | 'backup' | 'registering' | 'registered' | 'error'

export function Register() {
  const { id = '' } = useParams()
  const [sp] = useSearchParams()
  const [code, setCode] = useState<string>(() =>
    normalizePassphrase(sp.get('passphrase') ?? sp.get('code') ?? ''),
  )

  const [phase, setPhase] = useState<Phase>('init')
  const [identity, setIdentity] = useState<VoterIdentity | null>(null)
  const [leafIndex, setLeafIndex] = useState<number | null>(null)
  const [totalSlots, setTotalSlots] = useState<number | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [confirmed, setConfirmed] = useState(false)

  useEffect(() => {
    const existing = loadVoter(id)
    if (existing.secretHex && existing.leafIndex !== null) {
      setLeafIndex(existing.leafIndex)
      setPhase('registered')
    }
  }, [id])

  async function begin() {
    setErr(null)
    setPhase('generating')
    try {
      const meta = await api.get(id)
      setTotalSlots(meta.total_slots)
      if (meta.state !== 'registration') throw new Error(`election is ${meta.state}, not accepting registrations`)
      const idn = await generateIdentity()
      setIdentity(idn)
      setPhase('backup')
    } catch (e: any) {
      setErr(e.message ?? String(e))
      setPhase('error')
    }
  }

  async function finish() {
    if (!identity) return
    setErr(null); setPhase('registering')
    try {
      const clean = normalizePassphrase(code)
      const reg = await api.register(id, clean, identity.commitmentHex)
      saveVoter(id, identity.secretHex, reg.leaf_index)
      setLeafIndex(reg.leaf_index)
      setPhase('registered')
    } catch (e: any) {
      setErr(e.message ?? String(e))
      setPhase('error')
    }
  }

  return (
    <main className="page">
      <Masthead meta={`register · ${id ? id.slice(0, 8) : ''}`} />

      <section className="grid12" style={{ marginBottom: 'var(--stack-xl)' }}>
        <div style={{ gridColumn: '1 / span 9' }}>
          <SectionLabel num="01">registration</SectionLabel>
          <h1 className="display" style={{ fontSize: 'var(--fs-h1)', marginTop: 12 }}>
            {phase === 'registered'
              ? <>you are on <em className="italic">the roll.</em></>
              : phase === 'generating'
              ? <><em className="italic">generating</em> your secret.</>
              : <>establish <em className="italic">a secret.</em></>}
          </h1>
        </div>
        <div style={{ gridColumn: '10 / span 3' }}>
          <Marginalia num="i.">
            your browser will generate a 32-byte secret that never leaves this device. you send the server only its fingerprint.
          </Marginalia>
        </div>
      </section>

      {phase === 'init' && (
        <section className="grid12">
          <div style={{ gridColumn: '1 / span 8', display: 'flex', flexDirection: 'column', gap: 'var(--stack-md)' }}>
            <p className="lede" style={{ maxWidth: '44ch' }}>
              type the passphrase you were given. we'll mint an anonymous identity for you here in your browser.
            </p>
            <div className="field" style={{ maxWidth: 640 }}>
              <label className="eyebrow">passphrase</label>
              <input
                className="field__input"
                placeholder="three-words-like-this"
                value={code}
                onChange={(e) => setCode(e.target.value)}
                autoComplete="off"
                spellCheck={false}
              />
            </div>
            <button onClick={begin} className="cta" disabled={!code}>
              establish my secret
            </button>
          </div>
        </section>
      )}

      {phase === 'generating' && (
        <section className="grid12" style={{ alignItems: 'center' }}>
          <div style={{ gridColumn: '1 / span 6' }}>
            <p className="lede italic" style={{ maxWidth: '36ch' }}>warming the prover. this takes a few seconds — we are loading cryptography into your browser.</p>
          </div>
          <div style={{ gridColumn: '8 / span 5', display: 'flex', justifyContent: 'center' }}>
            <Seal size="lg" spin />
          </div>
        </section>
      )}

      {phase === 'backup' && identity && (
        <section className="grid12" style={{ rowGap: 'var(--stack-lg)' }}>
          <div style={{ gridColumn: '1 / span 12' }}>
            <SectionLabel num="02">your ballot stub</SectionLabel>
            <p className="lede italic" style={{ maxWidth: '52ch', marginTop: 12 }}>
              this is your anonymous secret. if you clear this browser before voting, you will need it to restore your ballot.
            </p>
          </div>

          <div style={{ gridColumn: '1 / span 12' }}>
            <MonoHex value={identity.secretHex} truncate={false} block />
          </div>

          <div style={{ gridColumn: '1 / span 8' }}>
            <Marginalia num="ii.">
              the server never sees this. sharing it with anyone gives them the power to vote on your behalf and read your ballot stub.
            </Marginalia>
          </div>

          <div style={{ gridColumn: '1 / span 12', display: 'flex', flexDirection: 'column', gap: 16 }}>
            <label style={{ display: 'flex', gap: 12, alignItems: 'baseline', fontFamily: 'var(--mono)', fontSize: 12, letterSpacing: '0.1em' }}>
              <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
              i have saved my secret.
            </label>
            <button className="cta" disabled={!confirmed} onClick={finish}>
              submit my commitment
            </button>
          </div>
        </section>
      )}

      {phase === 'registering' && (
        <section className="grid12" style={{ alignItems: 'center' }}>
          <div style={{ gridColumn: '1 / span 6' }}>
            <p className="lede italic">sending commitment to the roll…</p>
          </div>
          <div style={{ gridColumn: '8 / span 5', display: 'flex', justifyContent: 'center' }}>
            <Seal size="md" spin />
          </div>
        </section>
      )}

      {phase === 'registered' && (
        <section className="grid12" style={{ rowGap: 'var(--stack-lg)' }}>
          <div style={{ gridColumn: '1 / span 8' }}>
            <SectionLabel num="✓">registered</SectionLabel>
            <h2 className="display" style={{ fontSize: 'var(--fs-h2)', marginTop: 16 }}>
              position · <em className="italic">{String(leafIndex ?? 0).padStart(2, '0')}</em>
              {totalSlots !== null && <span style={{ color: 'var(--ash)' }}> / {String(totalSlots).padStart(2, '0')}</span>}
            </h2>
            <p className="lede italic" style={{ maxWidth: '42ch', marginTop: 24 }}>
              return when voting opens. your ballot will be waiting.
            </p>
            <div style={{ marginTop: 'var(--stack-md)', display: 'flex', gap: 24 }}>
              <Link to={`/election/${id}`} className="cta cta--sm">go to the election</Link>
            </div>
          </div>
        </section>
      )}

      {phase === 'error' && (
        <section className="grid12">
          <div style={{ gridColumn: '1 / span 8' }}>
            <div className="error">{err}</div>
            <button className="cta cta--sm" onClick={() => setPhase('init')} style={{ marginTop: 24 }}>try again</button>
          </div>
        </section>
      )}

      <Colophon />
    </main>
  )
}
