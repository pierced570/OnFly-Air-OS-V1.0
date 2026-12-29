import type { MapMode, MapSpot } from '@/domain/tripMap'

/** What a data source hands the map. */
export type SpotFeed = {
  mode: MapMode
  spots: MapSpot[]
  /** Credit that must be on screen while last-seen positions are. */
  credit: string
  /** Bundled sample positions, not a live feed. */
  sample: boolean
  /** The file did not load. */
  failed?: boolean
}
