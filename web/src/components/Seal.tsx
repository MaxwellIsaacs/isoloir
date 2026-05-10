interface Props {
  size?: 'sm' | 'md' | 'lg'
  spin?: boolean
  label?: string
}

export function Seal({ size = 'md', spin = false, label = 'SEALED · ANONYMOUS BALLOT · ' }: Props) {
  const cls = ['seal']
  if (size === 'lg') cls.push('seal--lg')
  if (size === 'sm') cls.push('seal--sm')
  if (spin) cls.push('seal--spin')

  const text = (label + label + label).slice(0, 120)

  return (
    <svg className={cls.join(' ')} viewBox="0 0 100 100" aria-hidden="true">
      <defs>
        <path id="seal-ring-path" d="M 50,50 m -38,0 a 38,38 0 1,1 76,0 a 38,38 0 1,1 -76,0" />
      </defs>
      <circle className="seal__ring" cx="50" cy="50" r="48" />
      <circle className="seal__ring" cx="50" cy="50" r="44" strokeDasharray="1 2" />
      <circle className="seal__ring" cx="50" cy="50" r="30" />
      <circle className="seal__ring" cx="50" cy="50" r="28" strokeDasharray="0.5 1.5" />
      <text className="seal__text">
        <textPath href="#seal-ring-path" startOffset="0">
          {text}
        </textPath>
      </text>
      <text className="seal__core" x="50" y="52">S</text>
    </svg>
  )
}
