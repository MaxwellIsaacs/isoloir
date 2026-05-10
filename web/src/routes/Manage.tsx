import { useEffect, useMemo, useState } from 'react'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import { Masthead } from '../components/Masthead'
import { Colophon } from '../components/Colophon'
import { SectionLabel } from '../components/SectionLabel'
import { StateChip } from '../components/StateChip'
import { MonoHex } from '../components/MonoHex'
import { Marginalia } from '../components/Marginalia'
import { api, type ChainPayload, type ElectionMeta } from '../lib/api'
import { loadAdminToken, saveAdminToken } from '../lib/storage'
import { shortHex } from '../lib/hex'

export function Manage() {
  const { id = '' } = useParams()
  const [sp] = useSearchParams()
  const freshlyCreated = sp.get('new') === '1'

  const [meta, setMeta] = useState<ElectionMeta | null>(null)
  const [chain, setChain] = useState<ChainPayload | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [adminToken, setAdminToken] = useState(() => loadAdminToken(id) ?? '')
  const [showToken, setShowToken] = useState(freshlyCreated)

  const passphrase: string = useMemo(() => {
    return sessionStorage.getItem(`passphrase:${id}`) ?? ''
  }, [id])

  async function refresh() {
    try {
      const [m, c] = await Promise.all([api.get(id), api.chain(id)])
      setMeta(m)
      setChain(c)
    } catch (e: any) {
      setErr(e.message ?? String(e))
    }
  }

  useEffect(() => {
    refresh()
    const t = setInterval(refresh, 5000)
    return () => clearInterval(t)
  }, [id])

  async function openVoting() {
    setBusy(true); setErr(null)
    try {
      await api.open(id, adminToken)
      saveAdminToken(id, adminToken)
      refresh()
    } catch (e: any) { setErr(e.message ?? String(e)) }
    finally { setBusy(false) }
  }

  async function close() {
    setBusy(true); setErr(null)
    try {
      await api.close(id, adminToken)
      refresh()
    } catch (e: any) { setErr(e.message ?? String(e)) }
    finally { setBusy(false) }
  }

  const baseOrigin = typeof window !== 'undefined' ? window.location.origin : ''

  return (
    <main className="page">
      <Masthead meta={`operator console · ${shortHex(id)}`} />

      {/* status hero */}
      <section className="grid12" style={{ marginBottom: 'var(--stack-xl)' }}>
        <div style={{ gridColumn: '1 / span 8' }}>
          <SectionLabel num="00">state</SectionLabel>
          <h1 className="display" style={{ fontSize: 'var(--fs-h1)', marginTop: 12, marginBottom: 20 }}>
            {meta ? (
              <>
                {meta.state === 'registration' && <>registration <em className="italic">open.</em></>}
                {meta.state === 'voting' && <>voting <em className="italic">open.</em></>}
                {meta.state === 'closed' && <><em className="italic">sealed.</em></>}
              </>
            ) : (
              <em className="italic">loading…</em>
            )}
          </h1>
          {meta && <StateChip state={meta.state} />}
        </div>

        <div style={{ gridColumn: '9 / span 4', marginTop: 40 }}>
          <div className="stack-sm">
            <div>
              <div className="eyebrow">registered</div>
              <div className="display" style={{ fontSize: 'clamp(52px, 6vw, 92px)' }}>
                {meta?.registered_voters ?? '—'}
                <span style={{ color: 'var(--ash)' }}> / {meta?.total_slots ?? '—'}</span>
              </div>
            </div>
            <div>
              <div className="eyebrow">votes cast</div>
              <div className="display italic" style={{ fontSize: 'var(--fs-h2)' }}>
                {meta?.total_votes ?? '—'}
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* admin token */}
      {(freshlyCreated || showToken) && adminToken && (
        <section className="grid12" style={{ marginBottom: 'var(--stack-xl)' }}>
          <div style={{ gridColumn: '1 / span 8' }}>
            <SectionLabel num="⚠">admin token · save this now</SectionLabel>
            <p className="note-warn" style={{ marginTop: 16 }}>
              this is the only key that controls this election. it will not be shown again. store it somewhere only you can reach.
            </p>
            <MonoHex value={adminToken} block truncate={false} />
          </div>
          <div style={{ gridColumn: '10 / span 3' }}>
            <Marginalia num="i.">
              the token lives in this browser's localStorage. if you clear it, paste the token back in below to resume control.
            </Marginalia>
          </div>
        </section>
      )}

      {/* admin token input if missing */}
      {!adminToken && (
        <section className="grid12" style={{ marginBottom: 'var(--stack-xl)' }}>
          <div style={{ gridColumn: '1 / span 6' }} className="field field--mono">
            <SectionLabel num="⤬">admin token</SectionLabel>
            <input
              className="field__input"
              placeholder="paste your admin token"
              value={adminToken}
              onChange={(e) => setAdminToken(e.target.value)}
              onBlur={() => adminToken && saveAdminToken(id, adminToken)}
            />
          </div>
        </section>
      )}

      {/* actions */}
      <section className="grid12" style={{ marginBottom: 'var(--stack-xl)', alignItems: 'center' }}>
        <div style={{ gridColumn: '1 / span 8', display: 'flex', gap: 'var(--gutter)', flexWrap: 'wrap' }}>
          {meta?.state === 'registration' && (
            <button onClick={openVoting} className="cta" disabled={busy || (meta.registered_voters ?? 0) === 0}>
              {busy ? 'opening…' : 'open voting'}
            </button>
          )}
          {meta?.state === 'voting' && (
            <button onClick={close} className="cta cta--seal" disabled={busy}>
              {busy ? 'closing…' : 'close the election'}
            </button>
          )}
          <Link to={`/election/${id}`} className="btn-ghost">public view →</Link>
        </div>
      </section>

      {err && <div className="error" style={{ marginBottom: 'var(--stack-lg)' }}>{err}</div>}

      {/* invite distribution */}
      {passphrase && (
        <section style={{ marginBottom: 'var(--stack-xl)' }}>
          <div className="grid12" style={{ marginBottom: 20 }}>
            <div style={{ gridColumn: '1 / span 9' }}>
              <SectionLabel num="01">distribute</SectionLabel>
            </div>
            <div style={{ gridColumn: '10 / span 3' }}>
              <span className="eyebrow">first {meta?.total_slots ?? '—'} through the door</span>
            </div>
          </div>

          <div className="grid12">
            <div style={{ gridColumn: '1 / span 8' }}>
              <p className="lede italic" style={{ maxWidth: '48ch', marginBottom: 'var(--stack-lg)' }}>
                two things go to your voters: one link, one passphrase.
              </p>

              <div className="handoff">
                <div className="handoff__num">01</div>
                <div className="handoff__body">
                  <h3 className="handoff__title display">
                    the link <em className="italic">you send someone.</em>
                  </h3>
                  <p className="handoff__note">
                    the registration URL. same for everyone. post it, email it, text it.
                  </p>
                  <MonoHex value={`${baseOrigin}/election/${id}/register`} truncate={false} block />
                </div>
              </div>

              <div className="handoff">
                <div className="handoff__num">02</div>
                <div className="handoff__body">
                  <h3 className="handoff__title display">
                    the passphrase <em className="italic">to get in.</em>
                  </h3>
                  <p className="handoff__note">
                    share this in a trusted channel where only your stakeholders can see it. the first {meta?.total_slots ?? 'N'} voters who redeem it claim the only slots.
                  </p>
                  <div className="passphrase-box">
                    <span className="passphrase-box__value">{passphrase}</span>
                    <button
                      className="passphrase-box__copy"
                      onClick={() => navigator.clipboard.writeText(passphrase)}
                    >copy</button>
                  </div>
                  <div style={{ display: 'flex', gap: 20, alignItems: 'center', marginTop: 16 }}>
                    <span className="eyebrow">cap · {meta?.registered_voters ?? 0} / {meta?.total_slots ?? '—'} claimed</span>
                  </div>
                </div>
              </div>
            </div>

            <div style={{ gridColumn: '10 / span 3' }}>
              <Marginalia num="ii.">
                one shared secret, first-come-first-served. the operator never sees who used it, only that the cap was reached.
              </Marginalia>
            </div>
          </div>
        </section>
      )}

      {/* chain */}
      {chain && chain.blocks.length > 0 && (
        <section style={{ marginBottom: 'var(--stack-lg)' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: 20 }}>
            <SectionLabel num="02">audit chain</SectionLabel>
            <span className="eyebrow">{chain.chain_valid ? 'chain valid' : 'tamper detected'}</span>
          </div>
          <div className="blocks">
            {chain.blocks.map((b) => (
              <div key={b.index} className="block-row">
                <span className="block-row__idx">{String(b.index).padStart(2, '0')}</span>
                <span className="block-row__hash">{b.hash}</span>
                <span className="block-row__meta">{b.vote_count} vote{b.vote_count === 1 ? '' : 's'}</span>
              </div>
            ))}
          </div>
        </section>
      )}

      <Colophon />
    </main>
  )
}
