import { useState } from 'react'

interface Props {
  value: string
  truncate?: boolean
  block?: boolean
  label?: string
}

export function MonoHex({ value, truncate = true, block = false, label }: Props) {
  const [copied, setCopied] = useState(false)
  const shown = !truncate || value.length <= 20 ? value : `${value.slice(0, 8)}…${value.slice(-6)}`

  function copy() {
    navigator.clipboard.writeText(value).then(() => {
      setCopied(true)
      setTimeout(() => setCopied(false), 1200)
    })
  }

  return (
    <button
      className={block ? 'mono-hex mono-hex--block' : 'mono-hex'}
      onClick={copy}
      title={value}
    >
      {label && <span style={{ color: 'var(--text-muted)' }}>{label}</span>}
      <span>{shown}</span>
      <span className="mono-hex__copy">{copied ? 'copied' : 'copy'}</span>
    </button>
  )
}
