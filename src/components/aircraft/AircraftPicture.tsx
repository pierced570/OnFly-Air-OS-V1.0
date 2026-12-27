/**
 * A picture of a typical aircraft of a type: the side outline on a tile.
 *
 * Never a photo of the assigned aircraft, so the caption always says
 * "Typical <type> — the actual aircraft may differ". When the type's outline
 * fails to load, the class silhouette takes its place; when that fails too,
 * the tile says so in words.
 */
import { useState } from 'react'
import '@/styles/aircraft-visuals.css'
import {
  classRenderPath,
  outlinePath,
  pictureCaption,
  profileForClass,
  type AircraftProfile,
} from '@/domain/aircraftProfiles'
import type { AircraftClass } from '@/domain/operatorDirectory'

type Props = {
  profile: AircraftProfile
  size?: 'thumb' | 'card'
  /** Pass false only where the parent prints the caption itself. */
  caption?: boolean
}

export function AircraftPicture({ profile, size = 'card', caption = true }: Props) {
  const classProfile = profileForClass(profile.cls)
  const sources = [outlinePath(profile), outlinePath(classProfile)]
  const [failed, setFailed] = useState<string[]>([])
  const src = sources.find((s) => !failed.includes(s)) ?? null
  const showing = src === sources[0] ? profile : classProfile
  const text = pictureCaption(showing)

  return (
    <figure className={`acv-pic acv-pic--${size}`}>
      <div className="acv-pic__tile" title={text}>
        {src ? (
          <img
            src={src}
            alt={`Side view of a typical ${showing.name}`}
            loading="lazy"
            decoding="async"
            onError={() => setFailed((f) => (f.includes(src) ? f : [...f, src]))}
          />
        ) : (
          <span className="none">No picture for this type yet</span>
        )}
      </div>
      {caption ? <figcaption className="acv-pic__cap">{text}</figcaption> : null}
    </figure>
  )
}

/**
 * The class render — a real-looking picture of a typical aircraft of a class.
 * A class with no picture in the app yet renders nothing.
 */
export function AircraftClassRender({ cls }: { cls: AircraftClass }) {
  const src = classRenderPath(cls)
  const [gone, setGone] = useState(false)
  if (!src || gone) return null
  const text = pictureCaption(profileForClass(cls))
  return (
    <figure className="acv-render">
      <img src={src} alt={text} loading="lazy" decoding="async" onError={() => setGone(true)} />
      <figcaption className="acv-pic__cap">{text}</figcaption>
    </figure>
  )
}
