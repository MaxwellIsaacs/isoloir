import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Masthead } from '../components/Masthead'
import { Colophon } from '../components/Colophon'
import { SectionLabel } from '../components/SectionLabel'
import { Marginalia } from '../components/Marginalia'
import { api } from '../lib/api'
import { saveAdminToken } from '../lib/storage'

export function Create() {
  const nav = useNavigate()
  const [question, setQuestion] = useState('')
  const [options, setOptions] = useState<string[]>(['', ''])
  const [voterCount, setVoterCount] = useState(25)
  const [passphrase, setPassphrase] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)

  function setOpt(i: number, v: string) {
    setOptions((prev) => prev.map((o, j) => (j === i ? v : o)))
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    setErr(null)
    const cleaned = options.map((o) => o.trim()).filter(Boolean)
    if (!question.trim()) return setErr('question is required')
    if (cleaned.length < 2) return setErr('at least two options')
    if (voterCount < 1) return setErr('need at least one voter')
    setBusy(true)
    try {
      const res = await api.create({
        question: question.trim(),
        options: cleaned,
        voter_count: voterCount,
        passphrase: passphrase.trim() || undefined,
      })
      saveAdminToken(res.election_id, res.admin_token)
      sessionStorage.setItem(`passphrase:${res.election_id}`, res.passphrase)
      nav(`/election/${res.election_id}/manage?new=1`)
    } catch (e: any) {
      setErr(e.message ?? String(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <main className="page">
      <Masthead meta="compose · new election" />

      <section className="grid12" style={{ alignItems: 'start', marginBottom: 'var(--stack-lg)' }}>
        <div style={{ gridColumn: '1 / span 8' }}>
          <SectionLabel num="00">the draft</SectionLabel>
          <h1 className="display" style={{ fontSize: 'var(--fs-h1)', marginTop: 16 }}>
            create a poll <br/><em className="italic">worth sealing.</em>
          </h1>
        </div>
        <div style={{ gridColumn: '10 / span 3' }}>
          <Marginalia num="i.">
            you will receive an admin token and a set of single-use invite codes. distribute the codes however you control your audience.
          </Marginalia>
        </div>
      </section>

      <form onSubmit={submit} className="grid12" style={{ rowGap: 'var(--stack-lg)' }}>
        <div style={{ gridColumn: '1 / span 8' }} className="field">
          <SectionLabel num="01">the question</SectionLabel>
          <textarea
            className="field__textarea"
            rows={2}
            placeholder="should we adopt this proposal?"
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            required
          />
        </div>

        <div style={{ gridColumn: '1 / span 8' }}>
          <SectionLabel num="02">the options</SectionLabel>
          <div style={{ marginTop: 16, display: 'flex', flexDirection: 'column' }}>
            {options.map((o, i) => (
              <div key={i} className="field field--mono" style={{ paddingTop: 12 }}>
                <label className="eyebrow">
                  {String(i).padStart(2, '0')}
                </label>
                <input
                  className="field__input"
                  placeholder={i === 0 ? 'yes' : i === 1 ? 'no' : 'abstain'}
                  value={o}
                  onChange={(e) => setOpt(i, e.target.value)}
                />
              </div>
            ))}
          </div>
          <button
            type="button"
            onClick={() => setOptions((p) => [...p, ''])}
            style={{
              marginTop: 20,
              fontFamily: 'var(--mono)',
              fontSize: 12,
              letterSpacing: '0.16em',
              textTransform: 'uppercase',
              color: 'var(--seal)',
              borderBottom: '1px dashed var(--seal)',
              paddingBottom: 3,
            }}
          >
            + add option
          </button>
        </div>

        <div style={{ gridColumn: '1 / span 4' }} className="field field--num">
          <SectionLabel num="03">voter cap</SectionLabel>
          <input
            type="number"
            min={1}
            max={65536}
            className="field__input"
            value={voterCount}
            onChange={(e) => setVoterCount(Number(e.target.value))}
          />
          <p className="marginalia" style={{ maxWidth: '32ch', marginTop: 8 }}>
            max eligible voters. first N through the passphrase get a slot.
          </p>
        </div>

        <div style={{ gridColumn: '1 / span 8' }} className="field field--mono">
          <SectionLabel num="04">passphrase <span style={{ color: 'var(--ash)', textTransform: 'none', letterSpacing: 0 }}>· optional</span></SectionLabel>
          <input
            className="field__input"
            placeholder="leave blank to auto-generate"
            value={passphrase}
            onChange={(e) => setPassphrase(e.target.value)}
            autoComplete="off"
          />
          <p className="marginalia" style={{ maxWidth: '44ch', marginTop: 8 }}>
            the single shared secret voters will paste to claim a slot. a three-word phrase if you leave it empty.
          </p>
        </div>

        {err && <div className="error" style={{ gridColumn: '1 / span 8' }}>{err}</div>}

        <div style={{ gridColumn: '1 / span 8' }}>
          <button type="submit" className="cta" disabled={busy}>
            {busy ? 'sealing…' : 'seal the election'}
          </button>
        </div>
      </form>

      <Colophon />
    </main>
  )
}
