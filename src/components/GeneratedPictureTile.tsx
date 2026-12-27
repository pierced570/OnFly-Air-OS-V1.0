/**
 * One generated picture (a typical van, freighter or aircraft class), with
 * the line that says it is a typical picture. Draws nothing until the picture
 * has been pulled into the app, so a screen is never left with a broken image.
 */
import '@/styles/generated-pictures.css'
import { TYPICAL_PICTURE_NOTE, generatedPicture } from '@/domain/generatedPictures'

export function GeneratedPictureTile({
  name,
  size = 'wide',
  note = true,
  label,
}: {
  name: string | null | undefined
  /** `wide` fills its column; `thumb` is a small picture beside a row. */
  size?: 'wide' | 'thumb'
  /** Show the "typical picture" line under it. */
  note?: boolean
  /** Said before the note, e.g. "A wide-body twin freighter". */
  label?: string
}) {
  const picture = generatedPicture(name)
  if (!picture) return null
  return (
    <figure className={`gpic gpic--${size}`}>
      <img src={picture.src} alt={picture.shows} loading="lazy" decoding="async" width={1280} height={853} />
      {note && size === 'wide' ? (
        <figcaption>{label ? `${label}. ${TYPICAL_PICTURE_NOTE}` : TYPICAL_PICTURE_NOTE}</figcaption>
      ) : null}
    </figure>
  )
}
