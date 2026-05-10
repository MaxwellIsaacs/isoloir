interface Props {
  num?: string
  children: React.ReactNode
}
export function Marginalia({ num, children }: Props) {
  return (
    <aside className="marginalia">
      {num && <span className="marginalia__num">{num}</span>}
      {children}
    </aside>
  )
}
