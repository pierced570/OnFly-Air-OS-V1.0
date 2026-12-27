/**
 * Ground carrier sign-up — pure logic, no I/O.
 *
 * A carrier fills in the public form at /ground/join. Their answers travel to
 * OnFly as plain text plus an "Add to directory" link that carries the same
 * answers in its query string. That link is opened by a dispatcher, so
 * everything decoded from it is untrusted: known keys only, strict types,
 * length caps, no markup. The dispatcher reviews the card before anything is
 * added, and a sign-up never arrives approved.
 */

import {
  GROUND_VEHICLE_KINDS,
  isoDateOrNull,
  type GroundVehicle,
  type GroundVehicleKind,
} from './groundVendors'

/** Public page a carrier fills in — the link a dispatcher texts out. */
export const GROUND_JOIN_PATH = '/ground/join'

// ---------------------------------------------------------------------------
// Shape
// ---------------------------------------------------------------------------

export const GROUND_SIGNUP_VEHICLES = [
  { key: 'cargo_van', label: 'Cargo van', plural: 'cargo vans', kind: 'cargo_van' },
  { key: 'sprinter', label: 'Sprinter', plural: 'sprinters', kind: 'sprinter' },
  { key: 'box_truck', label: 'Box truck', plural: 'box trucks', kind: 'box_truck' },
  {
    key: 'hotshot',
    label: 'Hotshot truck and trailer',
    plural: 'hotshot trucks with trailers',
    kind: 'flatbed',
  },
  { key: 'flatbed', label: 'Flatbed', plural: 'flatbeds', kind: 'flatbed' },
] as const satisfies ReadonlyArray<{
  key: string
  label: string
  plural: string
  kind: GroundVehicleKind
}>

export type GroundSignupVehicleKey = (typeof GROUND_SIGNUP_VEHICLES)[number]['key']

export type GroundSignup = {
  company: string
  contact: string
  phone: string
  email: string
  /** City, ST or an airport code — as the carrier typed it. */
  home: string
  radiusMi: number | null
  /** How many of each they run. Kinds they do not have are absent. */
  vehicles: Partial<Record<GroundSignupVehicleKey, number>>
  liftgate: boolean
  forklift: boolean
  maxWeightLb: number | null
  maxLengthIn: number | null
  is247: boolean
  /** Minutes from the call to wheels rolling. */
  calloutMin: number | null
  ratePerMile: number | null
  rateMinimum: number | null
  /** Flat fee added for nights, weekends and holidays. */
  rateAfterHours: number | null
  rateWaitPerHour: number | null
  cargoCover: number | null
  autoLiability: number | null
  insurer: string
  /** YYYY-MM-DD (UTC date). */
  insuranceExpiry: string | null
  rampAccess: boolean
  /** Airports where they hold a badge, as typed ("CAK, CLE"). */
  badges: string
  notes: string
}

/** What the form holds while it is being typed — every box is a string. */
export type GroundSignupDraft = {
  company: string
  contact: string
  phone: string
  email: string
  home: string
  radiusMi: string
  vehicles: Record<GroundSignupVehicleKey, number>
  liftgate: boolean
  forklift: boolean
  maxWeightLb: string
  maxLengthIn: string
  is247: boolean
  calloutMin: string
  ratePerMile: string
  rateMinimum: string
  rateAfterHours: string
  rateWaitPerHour: string
  cargoCover: string
  autoLiability: string
  insurer: string
  insuranceExpiry: string
  rampAccess: boolean
  badges: string
  notes: string
}

export function emptyGroundSignupDraft(): GroundSignupDraft {
  return {
    company: '',
    contact: '',
    phone: '',
    email: '',
    home: '',
    radiusMi: '',
    vehicles: { cargo_van: 0, sprinter: 0, box_truck: 0, hotshot: 0, flatbed: 0 },
    liftgate: false,
    forklift: false,
    maxWeightLb: '',
    maxLengthIn: '',
    is247: false,
    calloutMin: '',
    ratePerMile: '',
    rateMinimum: '',
    rateAfterHours: '',
    rateWaitPerHour: '',
    cargoCover: '',
    autoLiability: '',
    insurer: '',
    insuranceExpiry: '',
    rampAccess: false,
    badges: '',
    notes: '',
  }
}

// ---------------------------------------------------------------------------
// Limits
// ---------------------------------------------------------------------------

export const GROUND_SIGNUP_LIMITS = {
  company: 80,
  contact: 60,
  phone: 24,
  email: 120,
  home: 60,
  insurer: 60,
  badges: 80,
  notes: 600,
  /** Longest link value accepted — anything longer is refused unread. */
  encoded: 4000,
  vehiclesPerKind: 99,
} as const

const NUMBER_CAPS = {
  radiusMi: 3000,
  maxWeightLb: 100_000,
  maxLengthIn: 1200,
  calloutMin: 1440,
  ratePerMile: 100,
  rateMinimum: 100_000,
  rateAfterHours: 100_000,
  rateWaitPerHour: 10_000,
  cargoCover: 100_000_000,
  autoLiability: 100_000_000,
} as const

type NumberField = keyof typeof NUMBER_CAPS

const NUMBER_LABELS: Record<NumberField, string> = {
  radiusMi: 'How far you will drive',
  maxWeightLb: 'Heaviest piece',
  maxLengthIn: 'Longest piece',
  calloutMin: 'Minutes to roll',
  ratePerMile: 'Rate per loaded mile',
  rateMinimum: 'Minimum charge',
  rateAfterHours: 'After-hours fee',
  rateWaitPerHour: 'Waiting per hour',
  cargoCover: 'Cargo cover',
  autoLiability: 'Auto liability',
}

// ---------------------------------------------------------------------------
// Cleaning
// ---------------------------------------------------------------------------

/**
 * One line of plain text: control characters and angle brackets removed,
 * whitespace collapsed, cut to `max`. Keeps the text inert wherever it is
 * shown or pasted.
 */
export function cleanSignupText(value: unknown, max: number, multiline = false): string {
  if (typeof value !== 'string') return ''
  let s = value.normalize('NFC')
  s = multiline
    ? s.replace(/\r\n?/g, '\n').replace(/[^\S\n]+/g, ' ').replace(/\n{3,}/g, '\n\n')
    : s.replace(/\s+/g, ' ')
  let out = ''
  for (const ch of s) {
    const code = ch.codePointAt(0)!
    if (ch === '<' || ch === '>') continue
    if (code === 0x7f || (code < 0x20 && !(multiline && ch === '\n'))) continue
    // Zero-width and direction-override characters can disguise text.
    if ((code >= 0x200b && code <= 0x200f) || (code >= 0x202a && code <= 0x202e)) continue
    if (code >= 0x2066 && code <= 0x2069) continue
    out += ch
  }
  return out.trim().slice(0, max).trim()
}

function digitsOf(phone: string): string {
  return phone.replace(/\D/g, '')
}

const EMAIL_RE = /^[^\s@<>"',;:()[\]\\]+@[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?\.[A-Za-z]{2,}$/

/** A finite number in (0, cap], or null for blank. `undefined` = not a number. */
function numberIn(value: unknown, cap: number): number | null | undefined {
  if (value === null || value === undefined || value === '') return null
  const n =
    typeof value === 'number' ? value : Number(String(value).replace(/[$,\s]/g, ''))
  if (!Number.isFinite(n) || n < 0) return undefined
  if (n === 0) return null
  if (n > cap) return undefined
  return Math.round(n * 100) / 100
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

export type GroundSignupErrors = Partial<Record<keyof GroundSignup, string>>

export type GroundSignupResult =
  | { ok: true; value: GroundSignup }
  | { ok: false; errors: GroundSignupErrors }

/**
 * Check a form draft (or a decoded link) and return the clean sign-up.
 * Required: company, a name, a phone, an email, a home base, one vehicle.
 */
export function validateGroundSignup(input: unknown): GroundSignupResult {
  const r = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>
  const L = GROUND_SIGNUP_LIMITS
  const errors: GroundSignupErrors = {}

  const company = cleanSignupText(r.company, L.company)
  const contact = cleanSignupText(r.contact, L.contact)
  const phone = cleanSignupText(r.phone, L.phone)
  const email = cleanSignupText(r.email, L.email).toLowerCase()
  const home = cleanSignupText(r.home, L.home)

  if (company.length < 2) errors.company = 'Enter your company name.'
  if (contact.length < 2) errors.contact = 'Enter the name of the person we should ask for.'
  const digits = digitsOf(phone)
  if (digits.length < 10 || digits.length > 15 || /[^\d\s().+\-x]/i.test(phone)) {
    errors.phone = 'Enter a mobile number with area code.'
  }
  if (!EMAIL_RE.test(email)) errors.email = 'Enter an email address we can reach.'
  if (home.length < 3) errors.home = 'Enter your home city and state, or the nearest airport.'

  const vehicles: GroundSignup['vehicles'] = {}
  const rawVehicles =
    r.vehicles && typeof r.vehicles === 'object' ? (r.vehicles as Record<string, unknown>) : {}
  for (const v of GROUND_SIGNUP_VEHICLES) {
    const n = Number(rawVehicles[v.key])
    if (!Number.isFinite(n) || n <= 0) continue
    vehicles[v.key] = Math.min(L.vehiclesPerKind, Math.floor(n))
  }
  if (!Object.keys(vehicles).length) errors.vehicles = 'Add at least one vehicle.'

  const nums = {} as Record<NumberField, number | null>
  for (const field of Object.keys(NUMBER_CAPS) as NumberField[]) {
    const n = numberIn(r[field], NUMBER_CAPS[field])
    if (n === undefined) {
      errors[field] = `${NUMBER_LABELS[field]}: enter a number, or leave it blank.`
      nums[field] = null
    } else {
      nums[field] = n
    }
  }

  let insuranceExpiry: string | null = null
  if (typeof r.insuranceExpiry === 'string' && r.insuranceExpiry.trim()) {
    insuranceExpiry = isoDateOrNull(r.insuranceExpiry)
    if (!insuranceExpiry) errors.insuranceExpiry = 'Enter the expiry as a date.'
  }

  if (Object.keys(errors).length) return { ok: false, errors }
  return {
    ok: true,
    value: {
      company,
      contact,
      phone,
      email,
      home,
      radiusMi: nums.radiusMi,
      vehicles,
      liftgate: r.liftgate === true,
      forklift: r.forklift === true,
      maxWeightLb: nums.maxWeightLb,
      maxLengthIn: nums.maxLengthIn,
      is247: r.is247 === true,
      calloutMin: nums.calloutMin,
      ratePerMile: nums.ratePerMile,
      rateMinimum: nums.rateMinimum,
      rateAfterHours: nums.rateAfterHours,
      rateWaitPerHour: nums.rateWaitPerHour,
      cargoCover: nums.cargoCover,
      autoLiability: nums.autoLiability,
      insurer: cleanSignupText(r.insurer, L.insurer),
      insuranceExpiry,
      rampAccess: r.rampAccess === true,
      badges: cleanSignupText(r.badges, L.badges),
      notes: cleanSignupText(r.notes, L.notes, true),
    },
  }
}

// ---------------------------------------------------------------------------
// Link encoding
// ---------------------------------------------------------------------------

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'

function toBase64Url(bytes: Uint8Array): string {
  let out = ''
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i]!
    const b = bytes[i + 1]
    const c = bytes[i + 2]
    out += B64[a >> 2]
    out += B64[((a & 3) << 4) | ((b ?? 0) >> 4)]
    if (b !== undefined) out += B64[((b & 15) << 2) | ((c ?? 0) >> 6)]
    if (c !== undefined) out += B64[c & 63]
  }
  return out
}

function fromBase64Url(text: string): Uint8Array | null {
  if (text.length % 4 === 1) return null
  const out = new Uint8Array(Math.floor((text.length * 3) / 4))
  let o = 0
  for (let i = 0; i < text.length; i += 4) {
    const n = [0, 1, 2, 3].map((k) => (i + k < text.length ? B64.indexOf(text[i + k]!) : -2))
    if (n.includes(-1)) return null
    const [a, b, c, d] = n as [number, number, number, number]
    out[o++] = (a << 2) | (b >> 4)
    if (c !== -2) out[o++] = ((b & 15) << 4) | (c >> 2)
    if (d !== -2) out[o++] = ((c & 3) << 6) | d
  }
  return out.subarray(0, o)
}

/** FNV-1a, 32 bit — catches a cut-off or altered link. Not a signature. */
function checksum(text: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return (h >>> 0).toString(16).padStart(8, '0')
}

/** Short keys keep the link small enough to text. */
const WIRE_KEYS: Record<keyof GroundSignup, string> = {
  company: 'c',
  contact: 'n',
  phone: 'p',
  email: 'e',
  home: 'h',
  radiusMi: 'r',
  vehicles: 'v',
  liftgate: 'lg',
  forklift: 'fk',
  maxWeightLb: 'mw',
  maxLengthIn: 'ml',
  is247: 'a',
  calloutMin: 'co',
  ratePerMile: 'rm',
  rateMinimum: 'rn',
  rateAfterHours: 'ra',
  rateWaitPerHour: 'rw',
  cargoCover: 'ic',
  autoLiability: 'ia',
  insurer: 'in',
  insuranceExpiry: 'ix',
  rampAccess: 'rp',
  badges: 'b',
  notes: 't',
}

const WIRE_VERSION = 1

/** Answers → the value of the `signup` query parameter. */
export function encodeGroundSignup(signup: GroundSignup): string {
  const wire: Record<string, unknown> = { z: WIRE_VERSION }
  for (const key of Object.keys(WIRE_KEYS) as Array<keyof GroundSignup>) {
    const value = signup[key]
    if (value === null || value === '' || value === false) continue
    wire[WIRE_KEYS[key]] = value === true ? 1 : value
  }
  const body = toBase64Url(new TextEncoder().encode(JSON.stringify(wire)))
  return `${body}.${checksum(body)}`
}

export type GroundSignupDecode =
  | { ok: true; value: GroundSignup }
  | { ok: false; reason: 'too_long' | 'damaged' | 'unreadable' | 'incomplete' }

/**
 * The `signup` query parameter → answers. Untrusted input: refused when it is
 * too long, cut off or altered, not the expected shape, or missing a required
 * answer. Unknown keys are ignored; every value is re-validated and cleaned.
 */
export function decodeGroundSignup(encoded: unknown): GroundSignupDecode {
  if (typeof encoded !== 'string' || !encoded) return { ok: false, reason: 'unreadable' }
  if (encoded.length > GROUND_SIGNUP_LIMITS.encoded) return { ok: false, reason: 'too_long' }
  const m = /^([A-Za-z0-9_-]+)\.([0-9a-f]{8})$/.exec(encoded)
  if (!m) return { ok: false, reason: 'damaged' }
  const [, body, sum] = m as unknown as [string, string, string]
  if (checksum(body) !== sum) return { ok: false, reason: 'damaged' }
  const bytes = fromBase64Url(body)
  if (!bytes) return { ok: false, reason: 'damaged' }
  let wire: unknown
  try {
    wire = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  } catch {
    return { ok: false, reason: 'unreadable' }
  }
  if (!wire || typeof wire !== 'object' || Array.isArray(wire)) {
    return { ok: false, reason: 'unreadable' }
  }
  const w = wire as Record<string, unknown>
  if (w.z !== WIRE_VERSION) return { ok: false, reason: 'unreadable' }
  const candidate: Record<string, unknown> = {}
  for (const key of Object.keys(WIRE_KEYS) as Array<keyof GroundSignup>) {
    const value = Object.prototype.hasOwnProperty.call(w, WIRE_KEYS[key])
      ? w[WIRE_KEYS[key]]
      : undefined
    candidate[key] =
      key === 'liftgate' || key === 'forklift' || key === 'is247' || key === 'rampAccess'
        ? value === 1 || value === true
        : value
  }
  // Text answers must arrive as text — a number or object in their place is refused.
  for (const key of ['company', 'contact', 'phone', 'email', 'home', 'insurer', 'badges', 'notes'] as const) {
    if (candidate[key] !== undefined && typeof candidate[key] !== 'string') {
      return { ok: false, reason: 'unreadable' }
    }
  }
  const checked = validateGroundSignup(candidate)
  if (!checked.ok) return { ok: false, reason: 'incomplete' }
  return checked
}

/** Path + query a dispatcher opens to review the sign-up. */
export function groundSignupReviewPath(signup: GroundSignup): string {
  return `/network?tab=couriers&signup=${encodeGroundSignup(signup)}`
}

// ---------------------------------------------------------------------------
// Words
// ---------------------------------------------------------------------------

function money(n: number): string {
  return `$${n.toLocaleString('en-US', {
    minimumFractionDigits: Number.isInteger(n) ? 0 : 2,
    maximumFractionDigits: 2,
  })}`
}

function count(n: number): string {
  return n.toLocaleString('en-US')
}

/** "3 cargo vans, 1 box truck" */
export function groundSignupFleetLine(signup: Pick<GroundSignup, 'vehicles'>): string {
  return GROUND_SIGNUP_VEHICLES.filter((v) => signup.vehicles[v.key])
    .map((v) => {
      const n = signup.vehicles[v.key]!
      return `${n} ${n === 1 ? v.label.toLowerCase() : v.plural}`
    })
    .join(', ')
}

export function groundSignupRatesLine(signup: GroundSignup): string {
  return [
    signup.ratePerMile != null ? `${money(signup.ratePerMile)} per loaded mile` : null,
    signup.rateMinimum != null ? `${money(signup.rateMinimum)} minimum` : null,
    signup.rateAfterHours != null ? `${money(signup.rateAfterHours)} after-hours fee` : null,
    signup.rateWaitPerHour != null ? `${money(signup.rateWaitPerHour)} per hour waiting` : null,
  ]
    .filter(Boolean)
    .join(', ')
}

export function groundSignupInsuranceLine(signup: GroundSignup): string {
  return [
    signup.cargoCover != null ? `cargo ${money(signup.cargoCover)}` : null,
    signup.autoLiability != null ? `auto liability ${money(signup.autoLiability)}` : null,
    signup.insurer ? `insurer ${signup.insurer}` : null,
    signup.insuranceExpiry ? `expires ${signup.insuranceExpiry}` : null,
  ]
    .filter(Boolean)
    .join(', ')
}

export function groundSignupHoursLine(signup: GroundSignup): string {
  return [
    signup.is247 ? '24/7' : 'Not 24/7',
    signup.calloutMin != null ? `rolling ${count(signup.calloutMin)} min after the call` : null,
  ]
    .filter(Boolean)
    .join(', ')
}

export function groundSignupBiggestPieceLine(signup: GroundSignup): string {
  return [
    signup.maxWeightLb != null ? `${count(signup.maxWeightLb)} lb` : null,
    signup.maxLengthIn != null ? `${count(signup.maxLengthIn)} in longest side` : null,
  ]
    .filter(Boolean)
    .join(', ')
}

export function groundSignupEmailSubject(signup: Pick<GroundSignup, 'company'>): string {
  return `Ground carrier sign-up — ${signup.company}`
}

/**
 * Every answer in plain text, one per line, then the "Add to directory" link.
 * Blank answers are written as "not given" so nothing is silently missing.
 */
export function groundSignupEmailText(signup: GroundSignup, addToDirectoryUrl: string): string {
  const or = (s: string) => s || 'not given'
  return [
    `${signup.company} signed up as a ground carrier.`,
    '',
    `Company: ${signup.company}`,
    `Ask for: ${signup.contact}`,
    `Mobile: ${signup.phone}`,
    `Email: ${signup.email}`,
    `Home base: ${signup.home}`,
    `Will drive: ${signup.radiusMi != null ? `up to ${count(signup.radiusMi)} miles` : 'not given'}`,
    `Vehicles: ${or(groundSignupFleetLine(signup))}`,
    `Liftgate: ${signup.liftgate ? 'yes' : 'no'}`,
    `Forklift: ${signup.forklift ? 'yes' : 'no'}`,
    `Biggest piece: ${or(groundSignupBiggestPieceLine(signup))}`,
    `Hours: ${groundSignupHoursLine(signup)}`,
    `Rates: ${or(groundSignupRatesLine(signup))}`,
    `Insurance (as stated, not verified): ${or(groundSignupInsuranceLine(signup))}`,
    `FBO ramp access: ${signup.rampAccess ? 'yes' : 'no'}`,
    `Airport badges: ${or(signup.badges)}`,
    `Notes: ${or(signup.notes)}`,
    '',
    'Add to directory (opens the Ground tab with these answers to review):',
    addToDirectoryUrl,
  ].join('\n')
}

// ---------------------------------------------------------------------------
// Sign-up → directory row
// ---------------------------------------------------------------------------

export type GroundSignupVendorDraft = {
  name: string
  phone: string
  email: string
  /** Typed home base — the store places it on the map. */
  home: string
  service_radius_mi: number | null
  is_24_7: boolean
  rate_per_mile: number | null
  rate_minimum: number | null
  /** Always null: the expiry counts once a certificate has been seen. */
  insurance_expiry: null
  /** Never approved on arrival. */
  status: 'new'
  notes: string
  vehicles: Array<Omit<GroundVehicle, 'id'>>
}

/** Largest first — the stated biggest piece belongs to the largest vehicle. */
const KIND_BY_SIZE: GroundVehicleKind[] = ['flatbed', 'box_truck', 'sprinter', 'cargo_van']
/** Where a liftgate most likely is when the carrier says they have one. */
const LIFTGATE_ORDER: GroundVehicleKind[] = ['box_truck', 'sprinter', 'cargo_van']

/**
 * The directory row a sign-up becomes. One vehicle line per type, sized from
 * the type's typical figures and held to what the carrier said they can take.
 * Answers with no field of their own are written into the notes, so nothing
 * the carrier told us is lost.
 */
export function groundSignupToVendorDraft(
  signup: GroundSignup,
  opts: { todayIso: string },
): GroundSignupVendorDraft {
  const kinds = KIND_BY_SIZE.filter((kind) =>
    GROUND_SIGNUP_VEHICLES.some((v) => v.kind === kind && signup.vehicles[v.key]),
  )
  const biggest = kinds[0]
  const liftgateKind = signup.liftgate ? LIFTGATE_ORDER.find((k) => kinds.includes(k)) : undefined
  const vehicles = kinds.map((kind) => {
    const typical = GROUND_VEHICLE_KINDS.find((k) => k.kind === kind)!.typical
    const hold = (typicalValue: number, stated: number | null) =>
      stated == null ? typicalValue : kind === biggest ? stated : Math.min(typicalValue, stated)
    return {
      kind,
      payload_lbs: hold(typical.payload_lbs, signup.maxWeightLb),
      cargo_l_in: hold(typical.cargo_l_in, signup.maxLengthIn),
      cargo_w_in: typical.cargo_w_in,
      cargo_h_in: typical.cargo_h_in,
      liftgate: kind === liftgateKind,
      notes: '',
    }
  })

  const insurance = groundSignupInsuranceLine(signup)
  const afterHours = [
    signup.rateAfterHours != null ? `after-hours fee ${money(signup.rateAfterHours)}` : null,
    signup.rateWaitPerHour != null ? `waiting ${money(signup.rateWaitPerHour)} per hour` : null,
  ].filter(Boolean)
  const biggestPiece = groundSignupBiggestPieceLine(signup)
  const notes = [
    `Signed up online ${opts.todayIso.slice(0, 10)}. Ask for ${signup.contact}.`,
    `Fleet: ${groundSignupFleetLine(signup)}.`,
    `Liftgate: ${signup.liftgate ? 'yes' : 'no'}. Forklift: ${signup.forklift ? 'yes' : 'no'}.`,
    biggestPiece ? `Biggest piece: ${biggestPiece}.` : null,
    signup.calloutMin != null ? `Rolls ${count(signup.calloutMin)} min after the call.` : null,
    afterHours.length ? `Also charges: ${afterHours.join(', ')}.` : null,
    `Insurance as stated, not verified: ${insurance || 'not given'}.`,
    `FBO ramp access: ${signup.rampAccess ? 'yes' : 'no'}. Airport badges: ${signup.badges || 'none given'}.`,
    'Vehicle sizes are typical for the type, held to what the carrier said — confirm on the first call.',
    signup.notes ? `Carrier's note: ${signup.notes}` : null,
  ]
    .filter(Boolean)
    .join('\n')

  return {
    name: signup.company,
    phone: signup.phone,
    email: signup.email,
    home: signup.home,
    service_radius_mi: signup.radiusMi,
    is_24_7: signup.is247,
    rate_per_mile: signup.ratePerMile,
    rate_minimum: signup.rateMinimum,
    insurance_expiry: null,
    status: 'new',
    notes,
    vehicles,
  }
}

/** Same carrier? Company name or phone number matches, ignoring punctuation. */
export function sameGroundCarrier(
  signup: Pick<GroundSignup, 'company' | 'phone'>,
  vendor: { name: string; phone: string },
): boolean {
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '')
  if (norm(signup.company) && norm(signup.company) === norm(vendor.name)) return true
  const a = digitsOf(signup.phone).slice(-10)
  const b = digitsOf(vendor.phone).slice(-10)
  return a.length === 10 && a === b
}
