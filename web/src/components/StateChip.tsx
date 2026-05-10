interface Props { state: 'registration' | 'voting' | 'closed' | string }
export function StateChip({ state }: Props) {
  const label = state === 'registration' ? 'registration open' : state === 'voting' ? 'voting open' : state === 'closed' ? 'sealed' : state
  return <span className={`chip chip--${state}`}>{label}</span>
}
