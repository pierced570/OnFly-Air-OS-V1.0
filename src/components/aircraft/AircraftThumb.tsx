/**
 * Small picture + type + door size, for cards and lists.
 *
 *   <AircraftThumb model="Navajo / Chieftain" cls="Twin piston" />
 *   <AircraftThumb typeCode="C208" piece={piece} people={2} />
 *
 * Renders nothing when the type cannot be placed, so it is safe to drop in.
 */
import '@/styles/aircraft-visuals.css'
import {
  doorSizeLine,
  pictureCaption,
  profileForModel,
  profileForTypeCode,
  type AircraftProfile,
  type Confidence,
} from '@/domain/aircraftProfiles'
import { checkFit, fitSentence, type CargoPiece } from '@/domain/cargoFit'
import type { AircraftClass } from '@/domain/operatorDirectory'
import { AircraftPicture } from '@/components/aircraft/AircraftPicture'

type Props = {
  /** Directory model string or a type name. */
  model?: string | null
  cls?: AircraftClass | null
  /** ICAO type code, tried before the model. */
  typeCode?: string | null
  /** Skip the lookup when you already hold the profile. */
  profile?: AircraftProfile | null
  /** With a piece, a fits / tight / does not fit line is added. */
  piece?: CargoPiece | null
  people?: number
}

const SURE: Record<Confidence, string> = {
  published: 'published size',
  typical: 'typical size',
  estimate: 'estimate — confirm with the operator',
}

export function resolveThumbProfile(p: Pick<Props, 'model' | 'cls' | 'typeCode' | 'profile'>): AircraftProfile | null {
  return p.profile ?? profileForTypeCode(p.typeCode) ?? profileForModel(p.model, p.cls)
}

export function AircraftThumb(props: Props) {
  const profile = resolveThumbProfile(props)
  if (!profile) return null
  const fit = checkFit(props.piece, profile, { people: props.people })
  return (
    <div className="acv acv-thumb" title={pictureCaption(profile)}>
      <AircraftPicture profile={profile} size="thumb" caption={false} />
      <div className="acv-thumb__body">
        <div className="acv-thumb__name">Typical {profile.classLevel ? profile.name.toLowerCase() : profile.name}</div>
        <div className="acv-thumb__line">
          Door <span className="acv-mono">{doorSizeLine(profile.door)}</span> · {SURE[profile.confidence]}
        </div>
        {fit ? (
          <div className={`acv-thumb__fit acv-is-${fit.status}`}>
            {fitSentence(fit).lead}
            {fitSentence(fit).rest}
          </div>
        ) : null}
      </div>
    </div>
  )
}
