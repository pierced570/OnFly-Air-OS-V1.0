/**
 * Generated pictures (Higgsfield): which picture goes with which class of
 * aircraft, ground vehicle or freighter.
 *
 * A picture is only ever a picture of the *kind* of thing: never this
 * operator's aircraft, and never a source for door, cabin or fit sizes (those
 * are drawn from the numbers in aircraftProfiles.ts).
 *
 * A name here is only shown once the picture has been pulled into
 * `public/aircraft/generated/` by `scripts/aircraft/pull-generated.mjs`, which
 * lists it in `scripts/aircraft/generated.json`. Until then every lookup gives
 * null and the screen shows what it showed before.
 */
import manifest from '../../scripts/aircraft/generated.json'
import type { GroundVehicleKind } from '@/domain/groundVendors'
import type { AircraftClass } from '@/domain/operatorDirectory'

export type GeneratedPicture = {
  name: string
  /** Site path of the picture for screens. */
  src: string
  /** Smaller JPEG copy, for emails. */
  email: string
  /** What it shows, in plain words: used as the alt text. */
  shows: string
}

type ManifestRow = { file: string; from?: string; shows: string }

/** The pictures that are really in the app, by name. */
export function picturesFromManifest(rows: readonly ManifestRow[]): Map<string, GeneratedPicture> {
  const out = new Map<string, GeneratedPicture>()
  for (const row of rows) {
    const match = /^generated\/([a-z0-9][a-z0-9-]*)\.webp$/.exec(row.file ?? '')
    if (!match) continue
    const name = match[1]
    out.set(name, {
      name,
      src: `/aircraft/generated/${name}.webp`,
      email: `/aircraft/generated/${name}.jpg`,
      shows: (row.shows ?? '').trim(),
    })
  }
  return out
}

const HAVE = picturesFromManifest(manifest as ManifestRow[])

/** One generated picture by name, or null when it is not in the app. */
export function generatedPicture(
  name: string | null | undefined,
  have: ReadonlyMap<string, GeneratedPicture> = HAVE,
): GeneratedPicture | null {
  return name ? (have.get(name) ?? null) : null
}

// ---------------------------------------------------------------------------
// Aircraft classes that have no JetGrade render

const CLASS_PICTURE: Partial<Record<AircraftClass, string>> = {
  'Single-engine piston': 'single-piston',
  'Twin piston': 'twin-piston',
  'Single-engine turboprop': 'single-turboprop',
}

export function classPictureName(cls: AircraftClass): string | null {
  return CLASS_PICTURE[cls] ?? null
}

// ---------------------------------------------------------------------------
// Ground vehicles

const VEHICLE_PICTURE: Record<GroundVehicleKind, string> = {
  cargo_van: 'van-cargo',
  sprinter: 'van-high-roof',
  box_truck: 'truck-box',
  flatbed: 'truck-hotshot',
}

export function vehiclePictureName(kind: GroundVehicleKind): string {
  return VEHICLE_PICTURE[kind]
}

/**
 * The carrier sign-up form asks about five vehicles. A hotshot rig and a
 * flatbed are the same kind to the matcher but not the same thing to look at.
 */
const SIGNUP_VEHICLE_PICTURE: Record<string, string> = {
  cargo_van: 'van-cargo',
  sprinter: 'van-high-roof',
  box_truck: 'truck-box',
  hotshot: 'truck-hotshot',
  flatbed: 'truck-flatbed',
}

export function signupVehiclePictureName(key: string): string | null {
  return SIGNUP_VEHICLE_PICTURE[key] ?? null
}

/** The picture for a carrier's line of work as the ground list words it. */
export function carrierTypePictureName(type: string | null | undefined): string | null {
  const t = String(type ?? '').toLowerCase()
  if (!t) return null
  if (/hot ?shot|flatbed/.test(t)) return 'truck-hotshot'
  if (/sprinter/.test(t)) return 'van-high-roof'
  if (/expedite|box truck|small truck|straight truck|air freight|aog/.test(t)) return 'truck-box'
  if (/van|courier/.test(t)) return 'van-cargo'
  return null
}

// ---------------------------------------------------------------------------
// Freighters on the Big lift list

/**
 * Kinds of freighter, each with the words that name it on a carrier's
 * aircraft line. The first kind *named in the line* wins, so
 * "737, 727 and 757 freighter" shows the 737.
 */
const FREIGHTER_KINDS: ReadonlyArray<{ name: string; label: string; words: RegExp }> = [
  { name: 'freighter-wide-body', label: 'a 747-size nose-loading freighter', words: /\b747\b|nose[- ]?load/i },
  { name: 'freighter-outsized', label: 'an outsized-cargo freighter', words: /\ban-?124\b|\ban-?225\b/i },
  { name: 'freighter-ramp-turboprop', label: 'a rear-ramp turboprop freighter', words: /\bc-?130\b|\bl-?382\b|\bl-?100\b|hercules/i },
  { name: 'freighter-wide-twin', label: 'a wide-body twin freighter', words: /\b767\b|\b777\b|\ba300\b|\ba330\b|\bmd-?11\b|\bdc-?10\b/i },
  { name: 'freighter-trijet', label: 'a 727-size freighter', words: /\b727\b/i },
  { name: 'freighter-rear-engine', label: 'a rear-engine jet freighter', words: /\bdc-?9\b|\bmd-?8\d\b|\bmd-?90\b|\bcrj\b/i },
  { name: 'freighter-narrow-body', label: 'a narrow-body jet freighter', words: /\b737\b|\b757\b|\ba32[01]\b/i },
  { name: 'freighter-boxy-turboprop', label: 'a box-shaped turboprop freighter', words: /\bshorts?\b|\bsd-?3\b|\bskyvan\b/i },
  { name: 'freighter-classic-prop', label: 'a classic propeller freighter', words: /\bdc-?6\b|\bc-?46\b|\bdc-?4\b|\bdc-?7\b/i },
  { name: 'freighter-small-jet', label: 'a small jet freighter', words: /learjet|\blear\b|falcon/i },
]

export type FreighterPictureChoice = { name: string; label: string }

/** The kind of freighter a carrier's aircraft line names first, if any. */
export function freighterPictureFor(aircraftLine: string | null | undefined): FreighterPictureChoice | null {
  const text = String(aircraftLine ?? '')
  let best: { at: number; choice: FreighterPictureChoice } | null = null
  for (const kind of FREIGHTER_KINDS) {
    const hit = kind.words.exec(text)
    if (hit && (best == null || hit.index < best.at)) {
      best = { at: hit.index, choice: { name: kind.name, label: kind.label } }
    }
  }
  return best?.choice ?? null
}

// ---------------------------------------------------------------------------
// Loading and the everyday job

export const LOADING_FORKLIFT_PICTURE = 'loading-forklift'
export const LOADING_PALLET_JACK_PICTURE = 'loading-pallet-jack'
export const TECHS_AND_PART_PICTURE = 'job-techs-and-part'

/** The line under any generated picture, so nobody reads it as the real thing. */
export const TYPICAL_PICTURE_NOTE = 'A typical picture, not the actual one.'
