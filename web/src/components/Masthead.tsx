import { useState } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { loadVoter } from '../lib/storage'

interface Props {
  /** Unused; accepted for back-compat. */
  meta?: string
}

export function Masthead(_props: Props) {
  const loc = useLocation()
  const nav = useNavigate()
  const [accountOpen, setAccountOpen] = useState(false)

  // If we're on an election page and already have a ballot stub for that
  // election, Vote should go straight to the ballot. Otherwise it prompts
  // for an invite link / election id.
  function onVote() {
    const m = loc.pathname.match(/^\/election\/([a-f0-9]{64})/i)
    if (m) {
      const id = m[1]
      const { leafIndex, secretHex } = loadVoter(id)
      if (secretHex && leafIndex !== null) {
        nav(`/election/${id}/vote`)
        return
      }
    }
    const raw = window.prompt('paste your election link or enter an election id:')
    if (!raw) return
    const parsed = parseInvite(raw.trim())
    if (!parsed) return alert('could not read that. expect an election URL or a 64-char election id.')
    nav(`/election/${parsed.id}/register`)
  }

  return (
    <>
      <header className="topbar">
        <Link to="/" className="topbar__brand">Seale<em>d</em>.</Link>
        <nav className="topbar__nav">
          {loc.pathname !== '/' && <Link to="/">Index</Link>}
          <button type="button" onClick={onVote} className="topbar__link">Vote</button>
          <Link to="/create">Create</Link>
          <Link to="/about">About</Link>
          <button type="button" onClick={() => setAccountOpen(true)} className="topbar__link">Account</button>
        </nav>
      </header>
      {accountOpen && <AccountDialog onClose={() => setAccountOpen(false)} />}
    </>
  )
}

function AccountDialog({ onClose }: { onClose: () => void }) {
  const [email, setEmail] = useState('')
  const [pw, setPw] = useState('')
  const [phase, setPhase] = useState<'idle' | 'signing' | 'signed'>('idle')

  function submit(e: React.FormEvent) {
    e.preventDefault()
    setPhase('signing')
    // Stubbed — no real auth. This is a prop in the UI.
    setTimeout(() => setPhase('signed'), 700)
  }

  return (
    <div className="dialog-scrim" onClick={onClose} role="dialog" aria-modal="true">
      <div className="dialog" onClick={(e) => e.stopPropagation()}>
        <button className="dialog__close" onClick={onClose} aria-label="close">×</button>

        {phase !== 'signed' ? (
          <>
            <p className="eyebrow">account · sign in</p>
            <h2 className="display" style={{ fontSize: 'clamp(36px, 4vw, 56px)', lineHeight: 1, marginTop: 12, marginBottom: 8 }}>
              welcome <em className="italic">back.</em>
            </h2>
            <p className="marginalia" style={{ marginBottom: 28, maxWidth: '38ch' }}>
              accounts are stubbed in this build — anything you type signs in.
            </p>

            <form onSubmit={submit} style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
              <div className="field">
                <label className="eyebrow">email</label>
                <input
                  className="field__input"
                  style={{ fontSize: 20 }}
                  type="email"
                  placeholder="you@elsewhere.org"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  autoFocus
                />
              </div>
              <div className="field">
                <label className="eyebrow">password</label>
                <input
                  className="field__input"
                  style={{ fontSize: 20 }}
                  type="password"
                  placeholder="••••••••"
                  value={pw}
                  onChange={(e) => setPw(e.target.value)}
                />
              </div>
              <div style={{ display: 'flex', gap: 16, alignItems: 'center', marginTop: 8 }}>
                <button type="submit" className="btn-primary" disabled={phase === 'signing'}>
                  {phase === 'signing' ? 'signing in…' : 'sign in →'}
                </button>
                <button type="button" className="dialog__linklike">forgot passphrase?</button>
              </div>
            </form>
          </>
        ) : (
          <>
            <p className="eyebrow">account</p>
            <h2 className="display" style={{ fontSize: 'clamp(36px, 4vw, 56px)', lineHeight: 1, marginTop: 12 }}>
              signed <em className="italic">in.</em>
            </h2>
            <p className="marginalia" style={{ marginTop: 16, maxWidth: '38ch' }}>
              {email || 'you'} — this is a stub. nothing is persisted.
            </p>
            <div style={{ marginTop: 28, display: 'flex', gap: 16 }}>
              <button className="btn-primary" onClick={onClose}>continue →</button>
            </div>
          </>
        )}
      </div>
    </div>
  )
}

export function parseInvite(input: string): { id: string; code?: string } | null {
  // URL form
  try {
    const u = new URL(input)
    const m = u.pathname.match(/\/election\/([a-f0-9]{64})/i)
    if (m) return { id: m[1], code: u.searchParams.get('code') ?? undefined }
  } catch { /* not a URL */ }
  // Plain 64-hex id
  if (/^[a-f0-9]{64}$/i.test(input)) return { id: input.toLowerCase() }
  return null
}
