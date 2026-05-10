import { useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { Masthead, parseInvite } from '../components/Masthead'
import { Colophon } from '../components/Colophon'
import { Ticker } from '../components/Ticker'
import { Seal } from '../components/Seal'
import { Marginalia } from '../components/Marginalia'
import { SectionLabel } from '../components/SectionLabel'

export function Home() {
  return (
    <main className="page">
      <Masthead meta="vol. 001 · anonymous polling" />

      {/* hero */}
      <section className="hero">
        <div className="hero__plate">
          <h1 className="display hero__mark">
            Seale<em className="italic">d</em>.
          </h1>
          <aside className="hero__rhs">
            <Seal size="lg" />
            <p className="hero__tag">
              <em className="italic">anonymous</em> polling <br/>
              for questions that <br/>
              <em className="italic">matter</em>.
            </p>
          </aside>
        </div>

        <p className="hero__lede">
          <span className="hero__lede-kicker">the operator sees results.</span>
          not who said what. a zero-knowledge protocol for unions, tenants, students, and anyone else who needs their vote to actually be a secret.
        </p>

        <div className="hero__scroll">scroll <span aria-hidden>↓</span></div>
      </section>

      <Ticker />

      {/* epigraph */}
      <section className="grid12" style={{ marginTop: 'var(--stack-xl)', marginBottom: 'var(--stack-xl)' }}>
        <div style={{ gridColumn: '2 / span 8' }}>
          <p className="display italic" style={{ fontSize: 'clamp(28px, 3.6vw, 52px)', lineHeight: 1.15 }}>
            “the most important votes are the ones where people <br />
            fear the person asking.”
          </p>
          <p className="mono" style={{ marginTop: 'var(--stack-md)', fontSize: 11, letterSpacing: '0.2em', textTransform: 'uppercase', color: 'var(--ash)' }}>
            — spec.md, §the authenticity problem
          </p>
        </div>
      </section>

      <hr className="hr hr--strong" />

      {/* three slabs */}
      <section className="grid12" style={{ marginTop: 'var(--stack-lg)', marginBottom: 'var(--stack-xl)' }}>
        <Slab
          num="01"
          title="the problem."
          body="every existing poll is a contradiction. HR asks if you trust your manager. the university asks you to rate your professor. the landlord’s management company runs the satisfaction survey. anonymity is a policy — not a guarantee."
          margin="administrators routinely decrypt what they promised they couldn’t see."
          n="i."
        />
        <Slab
          num="02"
          title="the seal."
          body="the operator controls eligibility. the cryptography controls privacy. we split trust in half. before you vote, your browser derives a secret that never leaves the device. the server receives a commitment — a fingerprint — and nothing else."
          margin="scarcity of eligibility is what makes results mean something."
          n="ii."
          offset
        />
        <Slab
          num="03"
          title="the proof."
          body="a zero-knowledge proof asserts: i know a secret whose fingerprint is in this voter roll, and i am casting this ballot. the server verifies the proof and records the vote. no link remains."
          margin="pedersen · bn254 · ultrahonk. ~1–3s in a browser with shared-array threads."
          n="iii."
        />
      </section>

      <hr className="hr" />

      {/* CTAs */}
      <section className="begin">
        <header className="begin__head">
          <SectionLabel num="⤬">begin</SectionLabel>
          <p className="marginalia begin__note">
            no account, no login, no seat. a link and a browser — on purpose.
          </p>
        </header>

        <div className="begin__grid">
          <article className="begin__card">
            <span className="begin__num">01</span>
            <h3 className="begin__title display">
              run <em className="italic">an election.</em>
            </h3>
            <p className="begin__body">
              set a question, a cap, and a passphrase. share the link. the rest runs in your voters' browsers.
            </p>
            <Link to="/create" className="cta cta--sm">compose</Link>
          </article>

          <article className="begin__card">
            <span className="begin__num">02</span>
            <h3 className="begin__title display">
              cast <em className="italic">a ballot.</em>
            </h3>
            <p className="begin__body">
              paste the election link you were given. the passphrase goes in on the next page.
            </p>
            <EnterCodeForm />
          </article>
        </div>
      </section>

      <Colophon />
    </main>
  )
}

function Slab({
  num, title, body, margin, n, offset = false,
}: { num: string; title: string; body: string; margin: string; n: string; offset?: boolean }) {
  return (
    <>
      <div style={{ gridColumn: offset ? '3 / span 6' : '1 / span 6', marginTop: offset ? 'var(--stack-lg)' : 0 }}>
        <SectionLabel num={num}>{title}</SectionLabel>
        <h3 className="display" style={{ fontSize: 'var(--fs-h2)', marginTop: 20, marginBottom: 20 }}>
          {title}
        </h3>
        <p style={{ fontSize: 'var(--fs-lede)', lineHeight: 1.5, color: 'var(--ink-2)', maxWidth: '38ch' }}>
          {body}
        </p>
      </div>
      <div style={{ gridColumn: offset ? '10 / span 2' : '8 / span 3', marginTop: offset ? 'calc(var(--stack-lg) + 56px)' : 56 }}>
        <Marginalia num={n}>{margin}</Marginalia>
      </div>
    </>
  )
}

function EnterCodeForm() {
  const nav = useNavigate()
  const [value, setValue] = useState('')
  const [err, setErr] = useState<string | null>(null)

  function submit(e: React.FormEvent) {
    e.preventDefault()
    setErr(null)
    const parsed = parseInvite(value.trim())
    if (!parsed) return setErr('paste the election link, or a 64-char election id')
    nav(`/election/${parsed.id}/register`)
  }

  return (
    <form onSubmit={submit} className="begin__form">
      <div className="begin__input-row">
        <input
          className="begin__input"
          placeholder="paste the election link…"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          autoComplete="off"
        />
        <button type="submit" className="begin__submit" aria-label="enter">→</button>
      </div>
      {err && <span className="error" style={{ marginTop: 10, padding: '6px 10px' }}>{err}</span>}
    </form>
  )
}
