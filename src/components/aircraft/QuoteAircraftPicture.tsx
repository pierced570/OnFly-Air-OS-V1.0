/**
 * The picture a client sees beside a quoted aircraft type: a typical aircraft
 * of that type, captioned "Typical <type> — the actual aircraft may differ".
 *
 * Client-safe: built only from the type name. It never shows an operator, a
 * registration, a price or any of OnFly's own numbers. Renders nothing when we
 * have no profile for the type, so an unknown type just shows no picture.
 */
import '@/styles/aircraft-visuals.css'
import { profileForModel } from '@/domain/aircraftProfiles'
import { AircraftPicture } from '@/components/aircraft/AircraftPicture'

type Props = {
  /** The quoted type as the client sees it, e.g. "Pilatus PC-12". */
  typeName: string | null | undefined
  /**
   * The surface the picture sits on. Quote cards are dark in both app themes,
   * so that is the default; "auto" follows the staff light/dark setting.
   */
  surface?: 'dark' | 'auto'
}

export function QuoteAircraftPicture({ typeName, surface = 'dark' }: Props) {
  const profile = profileForModel(typeName)
  if (!profile) return null
  return (
    <div className={surface === 'dark' ? 'acv acv--dark' : 'acv'} data-testid="quote-aircraft-picture">
      <AircraftPicture profile={profile} />
    </div>
  )
}
