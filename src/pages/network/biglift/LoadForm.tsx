/**
 * The load being worked: how many pieces, each piece's size and weight and
 * whether it can be tipped, where it is and where it goes, and when it is
 * ready. Laid out for one thumb on a phone.
 */
import { AirportSelect } from '@/components/AirportSelect'
import {
  EMPTY_PIECE,
  MAX_PIECES,
  readyInputToUtc,
  readyLine,
  readyUtcToInput,
  type BigLiftLoadDraft,
  type BigLiftPieceDraft,
} from '@/domain/bigLift'

export type Place = {
  /** "Everett, WA (KPAE)" */
  line: string
  /** Short code for a subject line, e.g. "PAE". */
  code: string
  /** IANA zone, when the airport is in the catalog. */
  tz: string | null
}

type Props = {
  load: BigLiftLoadDraft
  pickup: Place | null
  /** Time zone of an airport code, or null when it is not in the catalog. */
  tzOf: (code: string) => string | null
  onChange: (next: BigLiftLoadDraft) => void
  onClear: () => void
  /** Fold the form away and show the carriers. */
  onDone: () => void
}

const DIMS: Array<{ key: 'length' | 'width' | 'height' | 'weight'; label: string; hint: string }> = [
  { key: 'length', label: 'Long in', hint: 'Length in inches' },
  { key: 'width', label: 'Wide in', hint: 'Width in inches' },
  { key: 'height', label: 'High in', hint: 'Height in inches' },
  { key: 'weight', label: 'Weight lb', hint: 'Weight in pounds' },
]

export function LoadForm({ load, pickup, tzOf, onChange, onClear, onDone }: Props) {
  const count = load.pieces.length
  const tz = pickup?.tz ?? null

  function setPiece(i: number, patch: Partial<BigLiftPieceDraft>) {
    onChange({ ...load, pieces: load.pieces.map((p, at) => (at === i ? { ...p, ...patch } : p)) })
  }

  function setCount(n: number) {
    const next = Math.max(1, Math.min(MAX_PIECES, n))
    if (next === count) return
    if (next < count) {
      onChange({ ...load, pieces: load.pieces.slice(0, next) })
      return
    }
    // A new piece starts as a copy of the last one: most loads are several of the same crate.
    const last = load.pieces[count - 1] ?? EMPTY_PIECE
    const added = Array.from({ length: next - count }, () => ({ ...last }))
    onChange({ ...load, pieces: [...load.pieces, ...added] })
  }

  function removePiece(i: number) {
    if (count <= 1) return
    onChange({ ...load, pieces: load.pieces.filter((_, at) => at !== i) })
  }

  function setPickup(icao: string) {
    const code = icao.toUpperCase()
    // Keep the clock time the person typed when the pickup (and its time zone) changes.
    const typed = readyUtcToInput(load.readyUtc, tz)
    onChange({ ...load, pickup: code, readyUtc: typed ? readyInputToUtc(typed, tzOf(code)) : '' })
  }

  const readyInput = readyUtcToInput(load.readyUtc, tz)
  const readyText = readyLine(load.readyUtc, tz)

  return (
    <section className="opf-glass bl-load" aria-label="The load">
      <div className="bl-load__head">
        <h3 className="bl-h">The load</h3>
        <div className="bl-count">
          <span id="bl-count-label">Pieces</span>
          <div className="opf-stepper" role="group" aria-labelledby="bl-count-label">
            <button type="button" aria-label="One fewer piece" onClick={() => setCount(count - 1)} disabled={count <= 1}>
              −
            </button>
            <output aria-live="polite">{count}</output>
            <button type="button" aria-label="One more piece" onClick={() => setCount(count + 1)} disabled={count >= MAX_PIECES}>
              +
            </button>
          </div>
        </div>
      </div>

      <div className="bl-pieces">
        {load.pieces.map((p, i) => (
          <div className="bl-piece" key={i}>
            <div className="bl-piece__head">
              <span className="bl-piece__n">Piece {i + 1}</span>
              {count > 1 && (
                <button type="button" className="bl-piece__x" aria-label={`Remove piece ${i + 1}`} onClick={() => removePiece(i)}>
                  ×
                </button>
              )}
            </div>
            <div className="bl-dims">
              {DIMS.map((d) => (
                <label className="opf-field" key={d.key}>
                  <span>{d.label}</span>
                  <input
                    className="opf-input"
                    inputMode="decimal"
                    autoComplete="off"
                    aria-label={`Piece ${i + 1}: ${d.hint}`}
                    value={p[d.key]}
                    onChange={(e) => setPiece(i, { [d.key]: e.target.value.replace(/[^0-9.,]/g, '') })}
                  />
                </label>
              ))}
            </div>
            <label className="bl-check">
              <input type="checkbox" checked={p.canTip} onChange={(e) => setPiece(i, { canTip: e.target.checked })} />
              Can be tipped on its side or end
            </label>
          </div>
        ))}
      </div>
      {count > 1 && <p className="bl-hint">A new piece starts as a copy of the one before it. Change what differs.</p>}

      <div className="bl-route">
        <AirportSelect
          label="Pickup"
          value={load.pickup}
          onChange={setPickup}
          placeholder="Airport, city or code"
          inputClassName="opf-input mt-1"
          allowUnknown
        />
        <AirportSelect
          label="Drop-off"
          value={load.dropoff}
          onChange={(icao) => onChange({ ...load, dropoff: icao.toUpperCase() })}
          placeholder="Airport, city or code"
          inputClassName="opf-input mt-1"
          allowUnknown
        />
        <label className="opf-field">
          <span>Ready time</span>
          <input
            className="opf-input"
            type="datetime-local"
            value={readyInput}
            onChange={(e) => onChange({ ...load, readyUtc: readyInputToUtc(e.target.value, tz) })}
          />
          <p className="bl-hint">
            {tz ? `Local time at ${pickup?.code || 'the pickup'}` : 'In UTC until a pickup airport is set'}
            {readyText ? ` · ${readyText}` : ''}
          </p>
        </label>
      </div>

      <div className="bl-load__foot">
        <button type="button" className="bl-btn bl-btn--gold" onClick={onDone}>
          Done — show carriers
        </button>
        <button type="button" className="bl-link" onClick={onClear}>
          Clear the load
        </button>
      </div>
    </section>
  )
}
