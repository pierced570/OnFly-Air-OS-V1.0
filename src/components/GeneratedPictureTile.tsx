/**
 * One generated picture (a typical van, freighter or aircraft class), with
 * the line that says it is a typical picture. Draws nothing (or the fallback)
 * until the picture has been pulled into the app, so a screen is never left
 * with a broken image.
 */
import { useState, type ReactNode } from 'react'
import '@/styles/generated-pictures.css'
import { TYPICAL_PICTURE_NOTE, generatedPicture } from '@/domain/generatedPictures'

export type GeneratedPictureSize = 'wide' | 'thumb' | 'row'

export function GeneratedPictureTile({
  name,
  size = 'wide',
  note = true,
  label,
  fallback = null,
}: {
  name: string | null | undefined
  /** `wide` fills its column; `thumb` sits beside a heading; `row` sits in a list row. */
  size?: GeneratedPictureSize
  /** Show the "typical picture" line under a wide picture. */
  note?: boolean
  /** Said before the note, e.g. "A wide-body twin freighter". */
  label?: string
  /** Drawn instead when the picture is not in the app (an icon, usually). */
  fallback?: ReactNode
}) {
  const picture = generatedPicture(name)
  const [gone, setGone] = useState(false)
  if (!picture || gone) return <>{fallback}</>
  return (
    <figure className={`gpic gpic--${size}`}>
      <img
        src={picture.src}
        alt={picture.shows}
        loading="lazy"
        decoding="async"
        width={1280}
        height={853}
        onError={() => setGone(true)}
      />
      {note && size === 'wide' ? (
        <figcaption>{label ? `${label}. ${TYPICAL_PICTURE_NOTE}` : TYPICAL_PICTURE_NOTE}</figcaption>
      ) : null}
    </figure>
  )
}
