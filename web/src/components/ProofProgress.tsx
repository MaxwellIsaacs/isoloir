import { useEffect, useState } from 'react'
import { Seal } from './Seal'

const STEPS = [
  'warming the prover…',
  'executing witness…',
  'proving knowledge of secret…',
  'sealing nullifier…',
  'submitting…',
]

interface Props { caption?: string; stepIndex?: number }

export function ProofProgress({ caption = 'generating your anonymous proof.', stepIndex }: Props) {
  const [i, setI] = useState(0)

  useEffect(() => {
    if (stepIndex !== undefined) { setI(stepIndex); return }
    const t = setInterval(() => setI((x) => Math.min(x + 1, STEPS.length - 1)), 1100)
    return () => clearInterval(t)
  }, [stepIndex])

  return (
    <div className="proof-overlay void-scope" role="status" aria-live="polite">
      <Seal size="lg" spin />
      <p className="proof-overlay__caption">{caption}</p>
      <ol className="proof-overlay__steps">
        {STEPS.map((s, idx) => (
          <li key={s} data-on={idx < i ? '1' : idx === i ? '2' : '0'}>
            {idx < i ? '✓ ' : idx === i ? '· ' : '  '}{s}
          </li>
        ))}
      </ol>
    </div>
  )
}
