/** The coloured, lettered dot for a kind of ground carrier: on the map, its cards and the type filter. */

import { groundTypeColor, groundTypeLetter } from '@/domain/groundMap'

export function GroundTypeDot({ type }: { type: string }) {
  return (
    <span className="gnd-dot" style={{ background: groundTypeColor(type) }} aria-hidden="true">
      {groundTypeLetter(type)}
    </span>
  )
}
