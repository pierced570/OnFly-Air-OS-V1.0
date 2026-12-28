/**
 * OnFly's own operator list, shown inside "Who to call".
 *
 * The finder lists the FAA directory. The app also keeps its own operators
 * (the `operators` table: onboarded through the app, or brought over from the
 * old app). This joins the two for the screen:
 *
 *   - Each of our operators is tied to an FAA-list operator by certificate
 *     number when it can be, otherwise by name.
 *   - A match that is not sure is only ever offered to a person as "may be
 *     the same as ...". It is never joined without one.
 *   - One with no match still comes up in Look up as its own kind of result,
 *     and near a pickup by distance from its base.
 *
 * Nothing here changes a finder status, an operator record or how the call
 * list ranks. Being on our operator list is not a booking approval either:
 * insurance and certificate are still checked in the app before any booking.
 *
 * Internal only. Pure TypeScript.
 */

import type { Place, PlaceLookup } from '@/domain/finderPlaces'
import { haversineNm } from '@/domain/geo'
import {
  normalizeOperatorAlias,
  operatorNameCandidates,
  type FinderIndex,
  type FinderOperator,
} from '@/domain/operatorDirectory'

/** One row of the app's own operator list, as far as the finder needs it. */
export type OurOperator = {
  id: string
  name: string
  /** Base airport code as the record holds it; '' when none. */
  baseIcao: string
  /** Certificate number as the record holds it; '' when none. */
  certificate: string
  /** The app's own onboarding step; '' when none was recorded. */
  onboardingStatus: string
  /** What the old app said, for a record brought over from it. */
  oldApp: { onboarding: string; approval: string } | null
}

function record(v: unknown): Record<string, unknown> | null {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null
}

function text(v: unknown): string {
  return typeof v === 'string' ? v.trim() : ''
}

/** A row of the operators table, or the same thing already read. Null for anything else. */
export function normalizeOurOperator(raw: unknown): OurOperator | null {
  const r = record(raw)
  if (!r) return null
  const id = text(r.id)
  const name = text(r.name)
  if (!id || !name) return null
  const old = record(record(r.capabilities)?.lovable) ?? record(r.oldApp)
  const onboarding = text(old?.onboarding_status ?? old?.onboarding)
  const approval = text(old?.approval_tier ?? old?.approval)
  return {
    id,
    name,
    baseIcao: text(r.base_icao ?? r.baseIcao).toUpperCase(),
    certificate: text(r.certificate_no ?? r.certificate),
    onboardingStatus: text(r.onboarding_status ?? r.onboardingStatus),
    oldApp: old ? { onboarding, approval } : null,
  }
}

export const OUR_LIST_CHIP = "On OnFly's operator list"
export const OUR_LIST_ONLY = 'On our operator list, not on the FAA list'
export const NO_TRACKED_AIRCRAFT = 'No aircraft of theirs is tracked'
export const OUR_LIST_IS_NOT_APPROVAL =
  'Being on the operator list is not a booking approval. Insurance and certificate are still checked before any booking.'

const words = (raw: string) => raw.replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim()

/** The onboarding state the database holds, in plain words. */
export function onboardingLine(our: OurOperator): string {
  const step = our.onboardingStatus.toLowerCase()
  if (step === 'packet_submitted') return 'Onboarding: they sent in their packet. It has not been checked yet.'
  if (step) return `Onboarding: ${words(step)}.`
  const old = our.oldApp
  if (old && (old.onboarding || old.approval)) {
    const said = [
      old.onboarding ? `onboarding "${words(old.onboarding)}"` : '',
      old.approval ? `approval "${words(old.approval)}"` : '',
    ].filter(Boolean)
    return `Onboarding: nothing recorded in this app yet. The old app said ${said.join(' and ')}.`
  }
  if (old) return 'Onboarding: nothing recorded in this app yet. Brought over from the old app.'
  return 'Onboarding: nothing recorded yet.'
}

/** How a sure match was made. */
export type MatchedBy = 'certificate' | 'name' | 'alias'

export const MATCHED_BY_WORDS: Record<MatchedBy, string> = {
  certificate: 'Matched by certificate number.',
  name: 'Matched by name.',
  alias: 'Matched by a name OnFly uses for them.',
}

/** Why a match is not sure. */
export type MaybeWhy = 'close name' | 'shared name' | 'other certificate'

export const MAYBE_WHY_WORDS: Record<MaybeWhy, string> = {
  'close name': 'The names are close, not the same.',
  'shared name': 'More than one operator on the FAA list has this name.',
  'other certificate': 'Same name, but the certificate number on our record is not theirs.',
}

export type OurMatch =
  | { kind: 'matched'; our: OurOperator; operatorKey: string; by: MatchedBy }
  | { kind: 'maybe'; our: OurOperator; candidates: string[]; why: MaybeWhy }
  | { kind: 'none'; our: OurOperator }

export type OurOperatorLinks = {
  /** One answer per operator on our list, in the order given. */
  all: OurMatch[]
  byId: Map<string, OurMatch>
  /** FAA-list operator key → the records surely tied to it. */
  matchedByKey: Map<string, Extract<OurMatch, { kind: 'matched' }>[]>
  /** FAA-list operator key → the records that may be the same, for a person to confirm. */
  maybeByKey: Map<string, Extract<OurMatch, { kind: 'maybe' }>[]>
  /** Records with no sure match: they come up as their own results. */
  apart: Exclude<OurMatch, { kind: 'matched' }>[]
  counts: { matched: number; maybe: number; none: number }
}

export const EMPTY_OUR_LINKS: OurOperatorLinks = {
  all: [],
  byId: new Map(),
  matchedByKey: new Map(),
  maybeByKey: new Map(),
  apart: [],
  counts: { matched: 0, maybe: 0, none: 0 },
}

const MAX_CANDIDATES = 4

const certText = (raw: string) => raw.toUpperCase().replace(/[^A-Z0-9]/g, '')

/** The four-character designator the FAA list is keyed by. */
const DESIGNATOR = /^[A-Z0-9]{4}$/
/** A whole certificate number: the designator, three digits and a letter. */
const WHOLE_NUMBER = /^[A-Z0-9]{4}\d{3}[A-Z]$/

/**
 * The FAA-list operator a certificate number belongs to. A record may hold
 * the designator, or the whole certificate number, which starts with it.
 */
function keyForCertificate(index: FinderIndex, raw: string): string | null {
  const cert = certText(raw)
  if (!cert) return null
  if (index.byKey.has(cert)) return cert
  if (WHOLE_NUMBER.test(cert) && index.byKey.has(cert.slice(0, 4))) return cert.slice(0, 4)
  return null
}

/**
 * Whether the text in a record's certificate field reads as a certificate
 * number at all. The field is typed by hand, so "135" or "on file" is not a
 * number that disagrees with anybody's.
 */
function readsAsCertificate(raw: string): boolean {
  const cert = certText(raw)
  return DESIGNATOR.test(cert) || WHOLE_NUMBER.test(cert)
}

/** The names OnFly's own people gave an operator: "we call them" and the aliases. */
function ownNames(op: FinderOperator | undefined): string[] {
  if (!op) return []
  return [op.weCallThem, ...op.aliases].map((n) => normalizeOperatorAlias(n)).filter(Boolean)
}

/** Tie each operator on our list to the FAA list, or say that it could not be. */
export function matchOurOperators(index: FinderIndex, ours: readonly OurOperator[]): OurOperatorLinks {
  const links: OurOperatorLinks = {
    all: [],
    byId: new Map(),
    matchedByKey: new Map(),
    maybeByKey: new Map(),
    apart: [],
    counts: { matched: 0, maybe: 0, none: 0 },
  }
  const push = <T>(map: Map<string, T[]>, key: string, value: T) => {
    const list = map.get(key)
    if (list) list.push(value)
    else map.set(key, [value])
  }
  const matched = (our: OurOperator, operatorKey: string, by: MatchedBy) => {
    const m = { kind: 'matched' as const, our, operatorKey, by }
    links.all.push(m)
    links.byId.set(our.id, m)
    push(links.matchedByKey, operatorKey, m)
    links.counts.matched++
  }

  for (const our of ours) {
    if (links.byId.has(our.id)) continue
    const byCert = keyForCertificate(index, our.certificate)
    if (byCert) {
      matched(our, byCert, 'certificate')
      continue
    }
    const norm = normalizeOperatorAlias(our.name)
    const { exact, loose } = operatorNameCandidates(index, our.name)
    // A person already tied this name to exactly one operator.
    const tied = exact.filter((k) => ownNames(index.byKey.get(k)).includes(norm))
    if (tied.length === 1) {
      matched(our, tied[0]!, 'alias')
      continue
    }
    // Our record holds a certificate number, and it is not the one the FAA list has under this name.
    const otherCertificate =
      exact.length === 1 && readsAsCertificate(our.certificate) && !!index.byKey.get(exact[0]!)?.certificate
    if (exact.length === 1 && !otherCertificate) {
      matched(our, exact[0]!, 'name')
      continue
    }
    const candidates = [...exact, ...loose].slice(0, MAX_CANDIDATES)
    if (candidates.length) {
      const why: MaybeWhy = exact.length > 1 ? 'shared name' : exact.length === 1 ? 'other certificate' : 'close name'
      const m = { kind: 'maybe' as const, our, candidates, why }
      links.all.push(m)
      links.byId.set(our.id, m)
      links.apart.push(m)
      for (const key of candidates) push(links.maybeByKey, key, m)
      links.counts.maybe++
      continue
    }
    const m = { kind: 'none' as const, our }
    links.all.push(m)
    links.byId.set(our.id, m)
    links.apart.push(m)
    links.counts.none++
  }
  return links
}

/**
 * A person said "yes, same operator": the aliases to save on the FAA-list
 * operator so the name ties to it from now on, for the whole team. Only the
 * aliases change: never the status, and never the operator record.
 */
export function aliasesWithOurName(op: Pick<FinderOperator, 'aliases'>, our: Pick<OurOperator, 'name'>): string[] {
  const norm = normalizeOperatorAlias(our.name)
  if (!norm || op.aliases.some((a) => normalizeOperatorAlias(a) === norm)) return [...op.aliases]
  return [...op.aliases, our.name]
}

export type OurSearchHit = { match: OurMatch; score: number }

/** Look up our operators by name, base airport code or certificate number. Best first. */
export function searchOurOperators(links: OurOperatorLinks, rawQuery: string, limit = 20): OurSearchHit[] {
  const q = rawQuery.trim()
  if (q.length < 2) return []
  const lower = q.toLowerCase()
  const norm = normalizeOperatorAlias(q)
  const code = q.toUpperCase().replace(/[^A-Z0-9]/g, '')
  const hits: OurSearchHit[] = []
  for (const match of links.all) {
    const { our } = match
    const nameNorm = normalizeOperatorAlias(our.name)
    const nameLower = our.name.toLowerCase()
    let score = 0
    if (norm && nameNorm === norm) score = 95
    else if (nameLower.startsWith(lower)) score = 75
    else if (norm && nameNorm.split(' ').some((w) => w.startsWith(norm))) score = 62
    else if (nameLower.includes(lower)) score = 50
    if (code.length >= 3) {
      if (certText(our.certificate) === code) score = Math.max(score, 90)
      const base = our.baseIcao
      if (base && (base === code || base.replace(/^K(?=[A-Z0-9]{3}$)/, '') === code)) score = Math.max(score, 40)
    }
    if (score) hits.push({ match, score })
  }
  hits.sort((a, b) => b.score - a.score || a.match.our.name.localeCompare(b.match.our.name))
  return hits.slice(0, limit)
}

export type OurNearby = {
  match: Exclude<OurMatch, { kind: 'matched' }>
  base: Place
  /** NM from the pickup to their base. */
  nm: number
}

/**
 * Our operators with no sure FAA-list match whose base is within range of the
 * pickup, closest first. They sit beside the ranked call list, not in it, so
 * nobody else's place on the list moves. A matched one is already there
 * through its FAA-list card.
 */
export function ourOperatorsNear(
  links: OurOperatorLinks,
  pickup: { lat: number; lon: number } | null,
  maxNm: number,
  places: PlaceLookup,
): OurNearby[] {
  if (!pickup) return []
  const out: OurNearby[] = []
  for (const match of links.apart) {
    const base = places(match.our.baseIcao)
    if (!base || base.lat == null || base.lon == null) continue
    const nm = haversineNm(base.lat, base.lon, pickup.lat, pickup.lon)
    if (nm <= maxNm) out.push({ match, base, nm })
  }
  return out.sort((a, b) => a.nm - b.nm || a.match.our.name.localeCompare(b.match.our.name))
}
