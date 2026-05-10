export function Ticker() {
  const phrase = (
    <>
      <span>the operator sees <em>results</em>.</span>
      <span>not who said what.</span>
      <span>pedersen · bn254 · ultrahonk</span>
      <span>invite-only, end-to-end anonymous.</span>
      <span>no wallets. no gas. no spreadsheets.</span>
    </>
  )
  return (
    <div className="ticker" aria-hidden="true">
      <div className="ticker__track">
        {phrase}{phrase}{phrase}
      </div>
    </div>
  )
}
