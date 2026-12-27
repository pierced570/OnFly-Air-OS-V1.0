/** Fits / Tight / Does not fit, in words with the reason. Colour is never the only signal. */
import '@/styles/aircraft-visuals.css'
import { fitSentence, type FitResult } from '@/domain/cargoFit'

export function FitStatusLine({ result }: { result: FitResult }) {
  const { lead, rest } = fitSentence(result)
  return (
    <div className={`acv-status acv-is-${result.status}`} role="status">
      <span className="acv-dot" aria-hidden="true" />
      <span className="why">
        <b>{lead}</b>
        {rest}
        {result.estimate ? ' (aircraft sizes are an estimate)' : ''}
      </span>
    </div>
  )
}
