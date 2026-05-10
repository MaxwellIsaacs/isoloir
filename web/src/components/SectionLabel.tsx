interface Props {
  num: string
  children: React.ReactNode
}
export function SectionLabel({ num, children }: Props) {
  return (
    <span className="section-label">
      <span className="section-label__num">{num}</span>
      <span>/</span>
      <span>{children}</span>
    </span>
  )
}
