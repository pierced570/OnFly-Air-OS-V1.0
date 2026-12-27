/**
 * Tips — "what the old hands know": where an operator's planes really sit.
 *
 * Two sources, one list:
 *  - the tips file (told by people, or seen in 30 days of flight tracking),
 *  - tips a dispatcher adds in the app, one plain line at a time.
 *
 * A tip is never deleted. One with no sighting or confirmation for 60 days is
 * shown as old and stops raising its operator on the call list.
 *
 * Tracked tips say where a plane has been — never that it is available.
 * Internal only: tips never go to a client or to another operator.
 */

import {
  AIRCRAFT_CLASSES,
  isKnownToOnFly,
  normalizeOperatorAlias,
  type AircraftClass,
  type FinderIndex,
  type FinderOperator,
} from '@/domain/operatorDirectory'
import { placeNm, type Place, type PlaceLookup } from '@/domain/finderPlaces'
import {
  TIP_CONFIDENCES,
  TIP_FREQUENCIES,
  tipKey,
  type TipConfidence,
  type TipFrequency,
  type TipPack,
} from '@/domain/operatorIntelPack'

/** A tip older than this, with nothing newer behind it, shows as old. */
export const TIP_OLD_AFTER_DAYS = 60
/** A trip this close to a tip's airport brings the tip up. */
export const TIP_RANGE_NM = 100

export type OperatorTip = {
  id: string
  /** Airport code as written: "IAD", "OH22". */
  airport: string
  /** Directory key; '' when the operator is not in the directory. */
  operatorKey: string
  operatorName: string
  aircraft: string
  cls: AircraftClass | null
  howOften: TipFrequency
  /** One plain sentence. */
  text: string
  /** Only for operators that are not in the directory. */
  phone: string
  source: string
  saidBy: string
  confidence: TipConfidence
  tails: string[]
  /** Plane-days seen there in the tracked 30 days. */
  planeDays: number | null
  stays: number | null
  /** YYYY-MM-DD. */
  dateAdded: string
  /** YYYY-MM-DD someone last said "still true"; '' when never. */
  lastConfirmed: string
  /** `file` came with the tips file; `added` was typed in the app. */
  origin: 'file' | 'added'
}

/** A tip typed in the app, as it is stored. */
export type AddedTip = {
  id: string
  airport: string
  operatorKey: string
  operatorName: string
  aircraft: string
  cls: AircraftClass | null
  howOften: TipFrequency
  text: string
  saidBy: string
  /** ISO time it was added. */
  at: string
}

/** What the app keeps about tips: the ones added here, and "still true" taps. */
export type TipBook = {
  added: AddedTip[]
  /** Tip id → ISO time it was last confirmed. */
  confirmed: Record<string, string>
}

export const EMPTY_TIP_BOOK: TipBook = { added: [], confirmed: {} }

const FREQUENCY_WORD: Record<TipFrequency, string> = {
  'Seen once': 'once had',
  Sometimes: 'sometimes has',
  Often: 'often has',
  'Most of the time': 'usually has',
}

function article(noun: string): string {
  return /^[aeio]/i.test(noun) ? 'an' : 'a'
}

/** The sentence for a tip that came without one (tracked tips). */
export function tipSentence(operatorName: string, howOften: TipFrequency, aircraft: string, where: string): string {
  const plane = aircraft || 'plane'
  return `${operatorName} ${FREQUENCY_WORD[howOften]} ${article(plane)} ${plane} at ${where}.`
}

const day = (iso: string) => iso.slice(0, 10)

/**
 * Every tip on file: the pack joined to the directory, then the ones added in
 * the app, with "still true" taps applied. A told-once tip that someone
 * confirms becomes told-and-confirmed.
 */
export function buildTips(pack: TipPack, book: TipBook, index: FinderIndex): OperatorTip[] {
  const out: OperatorTip[] = []
  const confirm = (tip: OperatorTip): OperatorTip => {
    const at = book.confirmed[tip.id]
    if (!at) return tip
    return {
      ...tip,
      lastConfirmed: day(at),
      confidence: tip.confidence === 'Told once' ? 'Told and confirmed' : tip.confidence,
    }
  }

  for (const row of pack.tips) {
    const [airport, operatorKey, name, aircraft, classIdx, howOftenIdx, text, phone, sourceIdx, saidBy, confIdx, tails, planeDays, stays, addedIdx] = row
    const op = operatorKey ? index.byKey.get(operatorKey) : undefined
    const operatorName = op?.displayName ?? name
    const confidence = TIP_CONFIDENCES[confIdx] ?? 'Tracked'
    const howOften = TIP_FREQUENCIES[howOftenIdx] ?? 'Sometimes'
    const spot = index.spots.get(airport)
    const dateAdded = pack.dates[addedIdx] ?? ''
    out.push(
      confirm({
        id: tipKey(operatorKey || name, airport, aircraft, confidence === 'Tracked'),
        airport,
        operatorKey,
        operatorName,
        aircraft,
        cls: AIRCRAFT_CLASSES[classIdx] ?? null,
        howOften,
        text: text || tipSentence(operatorName, howOften, aircraft, spot?.name || airport),
        phone,
        source: pack.sources[sourceIdx] ?? '',
        saidBy,
        confidence,
        tails: tails ? tails.split(',') : [],
        planeDays,
        stays,
        dateAdded,
        // A tip that was told and confirmed was confirmed the day it went on file.
        lastConfirmed: confidence === 'Told and confirmed' ? dateAdded : '',
        origin: 'file',
      }),
    )
  }

  for (const t of book.added) {
    const op = t.operatorKey ? index.byKey.get(t.operatorKey) : undefined
    out.push(
      confirm({
        id: t.id,
        airport: t.airport,
        operatorKey: t.operatorKey,
        operatorName: op?.displayName ?? t.operatorName,
        aircraft: t.aircraft,
        cls: t.cls,
        howOften: t.howOften,
        text: t.text,
        phone: '',
        source: 'Added in the app',
        saidBy: t.saidBy,
        confidence: 'Told once',
        tails: [],
        planeDays: null,
        stays: null,
        dateAdded: day(t.at),
        lastConfirmed: '',
        origin: 'added',
      }),
    )
  }
  return out
}

/**
 * The last day anything backed the tip up: the day it was added, the last
 * "still true", or — for a tracked tip — the last day of the tracking it came
 * from.
 */
export function tipLastEvidence(tip: OperatorTip, trackingTo?: string | null): string {
  const days = [tip.dateAdded, tip.lastConfirmed]
  if (tip.confidence === 'Tracked' && trackingTo) days.push(trackingTo)
  return days.filter(Boolean).sort().pop() ?? ''
}

export function tipAgeDays(tip: OperatorTip, nowIso: string, trackingTo?: string | null): number | null {
  const last = tipLastEvidence(tip, trackingTo)
  const from = Date.parse(`${last}T00:00:00Z`)
  const to = Date.parse(nowIso)
  if (!last || !Number.isFinite(from) || !Number.isFinite(to)) return null
  return Math.floor((to - from) / 86_400_000)
}

export function isTipOld(tip: OperatorTip, nowIso: string, trackingTo?: string | null): boolean {
  const age = tipAgeDays(tip, nowIso, trackingTo)
  return age != null && age > TIP_OLD_AFTER_DAYS
}

/** A tip as shown: where it is, how far, how fresh. */
export type TipView = {
  tip: OperatorTip
  place: Place | null
  /** NM from the pickup; null when there is no pickup or the airport is not on the map. */
  nm: number | null
  old: boolean
  /** Days since anything backed it up. */
  ageDays: number | null
  /** Tracking saw the same thing a person said: tails and plane-days. */
  alsoTracked: { tails: string[]; planeDays: number | null } | null
}

/** Short label for where a tip came from. */
export function tipOriginLabel(tip: OperatorTip): string {
  if (tip.confidence === 'Told and confirmed') return 'Told and confirmed'
  if (tip.confidence === 'Told once') return 'Told once'
  return 'Tracked'
}

function sameThing(a: OperatorTip, b: OperatorTip): boolean {
  if ((a.operatorKey || a.operatorName) !== (b.operatorKey || b.operatorName)) return false
  if (a.airport !== b.airport) return false
  if (a.cls && b.cls) return a.cls === b.cls
  return a.aircraft.toLowerCase() === b.aircraft.toLowerCase()
}

const CONFIDENCE_ORDER: Record<TipConfidence, number> = { 'Told and confirmed': 0, 'Told once': 1, Tracked: 2 }

/**
 * Tips to show, best first: what people said before what tracking saw, fresh
 * before old, near before far. When a person and tracking say the same thing
 * the tracked line folds into the told one.
 */
export function viewTips(
  tips: readonly OperatorTip[],
  opts: {
    lookup: PlaceLookup
    now: string
    trackingTo?: string | null
    pickup?: { lat: number; lon: number } | null
    /** Keep only tips within this many NM of the pickup. */
    withinNm?: number | null
  },
): TipView[] {
  const views: TipView[] = []
  for (const tip of tips) {
    const place = opts.lookup(tip.airport)
    const nm = opts.pickup ? placeNm(place, opts.pickup.lat, opts.pickup.lon) : null
    if (opts.withinNm != null && (nm == null || nm > opts.withinNm)) continue
    const ageDays = tipAgeDays(tip, opts.now, opts.trackingTo)
    views.push({ tip, place, nm, ageDays, old: ageDays != null && ageDays > TIP_OLD_AFTER_DAYS, alsoTracked: null })
  }
  const told = views.filter((v) => v.tip.confidence !== 'Tracked')
  const out = views.filter((v) => {
    if (v.tip.confidence !== 'Tracked') return true
    const match = told.find((t) => sameThing(t.tip, v.tip))
    if (!match) return true
    match.alsoTracked = { tails: v.tip.tails, planeDays: v.tip.planeDays }
    return false
  })
  return out.sort(
    (a, b) =>
      (a.old ? 1 : 0) - (b.old ? 1 : 0) ||
      CONFIDENCE_ORDER[a.tip.confidence] - CONFIDENCE_ORDER[b.tip.confidence] ||
      (a.nm ?? Infinity) - (b.nm ?? Infinity) ||
      (b.tip.planeDays ?? 0) - (a.tip.planeDays ?? 0) ||
      a.tip.id.localeCompare(b.tip.id),
  )
}

/** Tips per operator key, for the ranking. Tips for operators outside the directory are skipped. */
export function groupTipsByOperator(views: readonly TipView[]): Map<string, TipView[]> {
  const map = new Map<string, TipView[]>()
  for (const v of views) {
    if (!v.tip.operatorKey) continue
    const list = map.get(v.tip.operatorKey)
    if (list) list.push(v)
    else map.set(v.tip.operatorKey, [v])
  }
  return map
}

// ---------------------------------------------------------------------------
// "Add a tip" — one plain line in, a reviewed tip out
// ---------------------------------------------------------------------------

export type TipDraft = {
  /** The line as typed. */
  text: string
  operator: FinderOperator | null
  /** Other operators the name could mean, best first. */
  operatorChoices: FinderOperator[]
  /** The words taken as the operator's name. */
  operatorWords: string
  airport: Place | null
  /** Other airports the place could mean. */
  airportChoices: Place[]
  /** The words taken as the place. */
  airportWords: string
  aircraft: string
  cls: AircraftClass | null
  howOften: TipFrequency
  /** What still has to be filled in before it can be saved. */
  missing: ('operator' | 'airport')[]
}

/** Places people say instead of an airport code. First code is the default. */
const PLACE_WORDS: Record<string, string[]> = {
  dc: ['IAD', 'DCA', 'BWI'],
  'washington dc': ['IAD', 'DCA', 'BWI'],
  washington: ['IAD', 'DCA', 'BWI'],
  dulles: ['IAD'],
  'reagan': ['DCA'],
  baltimore: ['BWI', 'MTN'],
  nyc: ['TEB', 'HPN', 'EWR', 'JFK', 'LGA'],
  'new york': ['TEB', 'HPN', 'EWR', 'JFK', 'LGA'],
  teterboro: ['TEB'],
  'white plains': ['HPN'],
  newark: ['EWR'],
  chicago: ['MDW', 'ORD', 'PWK', 'DPA'],
  midway: ['MDW'],
  ohare: ['ORD'],
  dallas: ['ADS', 'DAL', 'DFW'],
  addison: ['ADS'],
  'love field': ['DAL'],
  'fort worth': ['AFW', 'FTW', 'DFW'],
  houston: ['HOU', 'IAH'],
  la: ['VNY', 'LAX', 'BUR'],
  'los angeles': ['VNY', 'LAX', 'BUR'],
  'van nuys': ['VNY'],
  miami: ['OPF', 'MIA', 'FLL'],
  'opa locka': ['OPF'],
  detroit: ['YIP', 'DTW', 'PTK'],
  'willow run': ['YIP'],
  pontiac: ['PTK'],
  atlanta: ['PDK', 'ATL', 'FTY'],
  boston: ['BED', 'BOS'],
  philly: ['PHL', 'PNE'],
  philadelphia: ['PHL', 'PNE'],
  columbus: ['CMH', 'LCK', 'OSU'],
  cleveland: ['CLE', 'BKL', 'CGF'],
  akron: ['CAK'],
  cincinnati: ['CVG', 'LUK'],
  louisville: ['SDF', 'LOU'],
  memphis: ['MEM'],
  nashville: ['BNA'],
  charlotte: ['CLT'],
  norfolk: ['ORF'],
  'bay area': ['OAK', 'SJC', 'SFO'],
  'san francisco': ['SFO', 'OAK', 'SJC'],
  seattle: ['BFI', 'SEA', 'PAE'],
  'paine field': ['PAE'],
  phoenix: ['PHX', 'SDL', 'DVT'],
  denver: ['APA', 'DEN', 'BJC'],
  laredo: ['LRD'],
  'el paso': ['ELP'],
}

/** Aircraft people name in a tip, with the class each belongs to. */
const AIRCRAFT_WORDS: [RegExp, string, AircraftClass][] = [
  [/\bbonanzas?\b/i, 'Bonanza', 'Single-engine piston'],
  [/\b(cessna )?(172|182|206|207|210)s?\b/i, 'Cessna single', 'Single-engine piston'],
  [/\b(saratoga|cherokee six|lance)s?\b/i, 'Piper single', 'Single-engine piston'],
  [/\bbarons?\b/i, 'Baron', 'Twin piston'],
  [/\b(navajo|chieftain)s?\b/i, 'Navajo', 'Twin piston'],
  [/\b(cessna |c-?)?(310|340|402|404|414|421)s?\b/i, 'Cessna twin', 'Twin piston'],
  [/\b(seneca|aztec|aerostar)s?\b/i, 'Piper twin', 'Twin piston'],
  [/\b(grand )?caravans?\b|\bc-?208b?\b/i, 'Caravan', 'Single-engine turboprop'],
  [/\bpc-?12s?\b|\bpilatus\b/i, 'PC-12', 'Single-engine turboprop'],
  [/\btbm ?\d*\b/i, 'TBM', 'Single-engine turboprop'],
  [/\bkodiaks?\b/i, 'Kodiak', 'Single-engine turboprop'],
  [/\bking ?airs?( ?\d{2,3})?\b/i, 'King Air', 'Twin turboprop'],
  [/\b(metro(liner)?|merlin)s?\b/i, 'Metro', 'Twin turboprop'],
  [/\b(beech )?(1900|99)s?\b/i, 'Beech 1900', 'Twin turboprop'],
  [/\b(shorts?|sd-?3-?60|sherpa)\b/i, 'Shorts 360', 'Twin turboprop'],
  [/\b(saab ?340|emb-?120|brasilia|atr ?\d*)\b/i, 'Regional turboprop', 'Twin turboprop'],
  [/\b(conquest|cheyenne|mu-?2)s?\b/i, 'Twin turboprop', 'Twin turboprop'],
  [/\b(lear(jet)?)s?( ?\d{2})?\b/i, 'Learjet', 'Light jet'],
  [/\bcitations?\b|\bcj\d?\b/i, 'Citation', 'Light jet'],
  [/\bphenoms?\b/i, 'Phenom', 'Light jet'],
  [/\bfalcons?( ?\d{2,3})?\b/i, 'Falcon', 'Midsize jet'],
  [/\bhawkers?\b/i, 'Hawker', 'Midsize jet'],
  [/\b(challenger|gulfstream|global)s?\b/i, 'Large-cabin jet', 'Heavy jet'],
  [/\bdc-?9s?\b/i, 'DC-9', 'Heavy jet'],
  [/\b(boeing )?7[2-6]7s?\b/i, 'Boeing freighter', 'Heavy jet'],
  [/\b(hercules|l-?382|c-?130)\b/i, 'Hercules', 'Other prop'],
  [/\b(convair|cv-?\d{3})s?\b/i, 'Convair', 'Other prop'],
]

const FREQUENCY_WORDS: [RegExp, TipFrequency][] = [
  [/\b(always|usually|most (of the time|days|nights)|nearly always|almost always|every (day|night))\b/i, 'Most of the time'],
  [/\b(often|a lot|regularly|frequently|most weeks)\b/i, 'Often'],
  [/\b(sometimes|now and then|occasionally|some (days|nights)|once in a while)\b/i, 'Sometimes'],
  [/\b(once|one time|last (week|night|month)|yesterday|today)\b/i, 'Seen once'],
]

/** Words that end an operator's name in a sentence. */
const VERB_WORDS = new Set([
  'has', 'have', 'had', 'keeps', 'keep', 'kept', 'parks', 'park', 'parked', 'bases', 'based', 'leaves', 'leave',
  'sits', 'sit', 'stations', 'stationed', 'runs', 'run', 'flies', 'fly', 'got', 'is', 'are', 'was', 'were',
  'sometimes', 'often', 'usually', 'always', 'occasionally', 'regularly', 'normally', 'still', 'now',
])

const cleanWord = (w: string) => w.replace(/^[^A-Za-z0-9&]+|[^A-Za-z0-9&]+$/g, '')

function wordsOf(text: string): string[] {
  return text.split(/\s+/).map(cleanWord).filter(Boolean)
}

/** Operators whose name starts with these words, known-to-OnFly first. */
function operatorsByPrefix(index: FinderIndex, norm: string): FinderOperator[] {
  const hits = new Map<string, FinderOperator>()
  for (const [alias, keys] of index.byAlias) {
    if (alias !== norm && !alias.startsWith(`${norm} `)) continue
    for (const k of keys) {
      const op = index.byKey.get(k)
      if (op?.active) hits.set(k, op)
    }
  }
  return [...hits.values()].sort(
    (a, b) =>
      (isKnownToOnFly(a) ? 0 : 1) - (isKnownToOnFly(b) ? 0 : 1) ||
      b.aircraft.length - a.aircraft.length ||
      a.displayName.localeCompare(b.displayName),
  )
}

function findOperator(
  index: FinderIndex,
  words: string[],
): { operator: FinderOperator | null; choices: FinderOperator[]; words: string; at: number; len: number } {
  // The name normally leads the sentence and ends at the verb.
  const verbAt = words.findIndex((w) => VERB_WORDS.has(w.toLowerCase()))
  const lead = verbAt > 0 ? verbAt : Math.min(words.length, 6)
  const tryPhrase = (at: number, len: number) => {
    const phrase = words.slice(at, at + len).join(' ')
    const norm = normalizeOperatorAlias(phrase)
    if (!norm) return null
    const exact = (index.byAlias.get(norm) ?? []).map((k) => index.byKey.get(k)!).filter((o) => o?.active)
    if (exact.length) {
      const sorted = [...exact].sort((a, b) => (isKnownToOnFly(a) ? 0 : 1) - (isKnownToOnFly(b) ? 0 : 1))
      return { operator: sorted[0]!, choices: sorted.slice(1), words: phrase, at, len }
    }
    return null
  }
  // Exact names first, longest first, starting where the sentence starts.
  for (let len = Math.min(lead, 6); len >= 1; len--) {
    const hit = tryPhrase(0, len)
    if (hit) return hit
  }
  for (let len = Math.min(words.length, 5); len >= 1; len--) {
    for (let at = 1; at + len <= words.length; at++) {
      // One short common word is not a name ("Air", "Jet").
      if (len === 1 && (words[at]!.length < 3 || VERB_WORDS.has(words[at]!.toLowerCase()))) continue
      const hit = tryPhrase(at, len)
      if (hit) return hit
    }
  }
  // Then the start of a name: "Royal has a Lear at Willow Run".
  for (let len = Math.min(lead, 4); len >= 1; len--) {
    const phrase = words.slice(0, len).join(' ')
    const norm = normalizeOperatorAlias(phrase)
    if (!norm || norm.length < 3) continue
    const hits = operatorsByPrefix(index, norm)
    if (!hits.length) continue
    const known = hits.filter((o) => isKnownToOnFly(o))
    // One clear answer is taken; several are offered, none is guessed.
    const sure = hits.length === 1 ? hits[0]! : known.length === 1 ? known[0]! : null
    return { operator: sure, choices: (sure ? hits.filter((o) => o !== sure) : hits).slice(0, 6), words: phrase, at: 0, len }
  }
  return { operator: null, choices: [], words: '', at: -1, len: 0 }
}

function findAircraft(text: string, op: FinderOperator | null): { aircraft: string; cls: AircraftClass | null; span: [number, number] | null } {
  for (const [re, name, cls] of AIRCRAFT_WORDS) {
    const m = re.exec(text)
    if (!m) continue
    // Prefer the class this operator really holds for that model name.
    const own = op?.aircraft.find((a) => a.active && a.model.toLowerCase().includes(name.toLowerCase()))
    const said = m[0].trim().replace(/s$/i, '')
    const label = /^\d+$/.test(said) || said.length < 3 ? name : said.replace(/\b[a-z]/g, (c) => c.toUpperCase())
    return { aircraft: label, cls: own?.cls ?? cls, span: [m.index, m.index + m[0].length] }
  }
  // "has a <something> at/in …"
  const m = /\b(?:has|have|keeps?|parks?|bases?|leaves?|got)\s+(?:an?|the|one|two|\d+)\s+(.+?)\s+(?:at|in|out of|near|on|sitting|parked|based)\b/i.exec(text)
  if (m) {
    const label = m[1]!.trim()
    const own = op?.aircraft.find((a) => a.active && a.model.toLowerCase().includes(label.toLowerCase()))
    if (label.split(/\s+/).length <= 4) return { aircraft: label, cls: own?.cls ?? null, span: [m.index, m.index + m[0].length] }
  }
  return { aircraft: '', cls: null, span: null }
}

export type PlaceSearch = (text: string) => Place[]

function findAirport(
  text: string,
  words: string[],
  skip: Set<number>,
  op: FinderOperator | null,
  index: FinderIndex,
  lookup: PlaceLookup,
  search?: PlaceSearch,
): { airport: Place | null; choices: Place[]; words: string } {
  const sitsAt = new Set(op?.spots.map((s) => s.spot.code) ?? [])
  const pick = (places: Place[], said: string) => {
    const unique = places.filter((p, i) => places.findIndex((q) => q.code === p.code) === i)
    if (!unique.length) return null
    // Where this operator's planes really sit wins over the textbook answer.
    const home = unique.find((p) => sitsAt.has(p.code))
    const airport = home ?? unique[0]!
    return { airport, choices: unique.filter((p) => p !== airport).slice(0, 5), words: said }
  }

  // 1. A code written as a code: "IAD", "KIAD", "OH22".
  for (let i = 0; i < words.length; i++) {
    if (skip.has(i)) continue
    const w = words[i]!
    if (!/^[A-Z][A-Z0-9]{2,3}$/.test(w)) continue
    const place = lookup(w)
    if (place) return { airport: place, choices: [], words: w }
  }

  // 2. A place by name, longest phrase first; what follows "at / in / out of" first.
  const lower = words.map((w) => w.toLowerCase())
  const prep = lower.findIndex((w, i) => !skip.has(i) && (w === 'at' || w === 'in' || w === 'near' || (w === 'of' && lower[i - 1] === 'out')))
  const starts = prep >= 0 ? [prep + 1, ...lower.map((_, i) => i).filter((i) => i !== prep + 1)] : lower.map((_, i) => i)
  for (const len of [3, 2, 1]) {
    for (const at of starts) {
      if (at + len > lower.length) continue
      let blocked = false
      for (let i = at; i < at + len; i++) if (skip.has(i)) blocked = true
      if (blocked) continue
      const phrase = lower.slice(at, at + len).join(' ').replace(/[^a-z0-9 ]/g, '')
      if (!phrase) continue
      const codes = PLACE_WORDS[phrase]
      if (codes) {
        const hit = pick(codes.map((c) => lookup(c)).filter((p): p is Place => p != null), phrase)
        if (hit) return hit
      }
      // A two-letter word is only ever a place when it is a known nickname ("DC", "LA").
      if (phrase.length < 4) continue
      const named: Place[] = []
      for (const spot of index.spots.values()) {
        if (spot.name.toLowerCase() === phrase) {
          const p = lookup(spot.code)
          if (p) named.push(p)
        }
      }
      if (named.length) {
        const hit = pick(named, phrase)
        if (hit) return hit
      }
      // Only what follows "at / in" is worth a search of every town in the catalog.
      if (search && prep >= 0 && at === prep + 1) {
        const hit = pick(search(phrase), phrase)
        if (hit) return hit
      }
    }
  }
  void text
  return { airport: null, choices: [], words: '' }
}

/**
 * Read one plain line — "GTA sometimes has a Bonanza in DC" — and say what it
 * means. Nothing is saved here: the screen shows the result and asks.
 */
export function parseTipLine(
  line: string,
  ctx: { index: FinderIndex; lookup: PlaceLookup; search?: PlaceSearch },
): TipDraft {
  const text = line.trim().replace(/\s+/g, ' ')
  const words = wordsOf(text)
  const op = findOperator(ctx.index, words)
  const skip = new Set<number>()
  for (let i = op.at; i >= 0 && i < op.at + op.len; i++) skip.add(i)

  const operator = op.operator
  const plane = findAircraft(text, operator)
  // Words that name the aircraft are not a place ("Baron", "King Air 200").
  if (plane.aircraft) {
    const planeWords = new Set(wordsOf(plane.span ? text.slice(plane.span[0], plane.span[1]) : plane.aircraft).map((w) => w.toLowerCase()))
    words.forEach((w, i) => {
      if (planeWords.has(w.toLowerCase()) && !['at', 'in', 'near', 'of', 'out'].includes(w.toLowerCase())) skip.add(i)
    })
  }
  const where = findAirport(text, words, skip, operator, ctx.index, ctx.lookup, ctx.search)

  let howOften: TipFrequency = 'Sometimes'
  for (const [re, value] of FREQUENCY_WORDS) {
    if (re.test(text)) {
      howOften = value
      break
    }
  }

  const missing: TipDraft['missing'] = []
  if (!operator) missing.push('operator')
  if (!where.airport) missing.push('airport')
  return {
    text,
    operator,
    operatorChoices: op.choices,
    operatorWords: op.words,
    airport: where.airport,
    airportChoices: where.choices,
    airportWords: where.words,
    aircraft: plane.aircraft,
    cls: plane.cls,
    howOften,
    missing,
  }
}

/** Turn a reviewed draft into the tip that gets stored. Null until it names an operator and an airport. */
export function tipFromDraft(
  draft: TipDraft,
  meta: { at: string; saidBy: string; id?: string },
): AddedTip | null {
  if (!draft.operator || !draft.airport) return null
  const text = draft.text.endsWith('.') || draft.text.endsWith('!') || draft.text.endsWith('?') ? draft.text : `${draft.text}.`
  return {
    id: meta.id ?? `added|${draft.operator.key}|${draft.airport.code}|${meta.at}`.toLowerCase(),
    airport: draft.airport.code,
    operatorKey: draft.operator.key,
    operatorName: draft.operator.displayName,
    aircraft: draft.aircraft,
    cls: draft.cls,
    howOften: draft.howOften,
    text: text.charAt(0).toUpperCase() + text.slice(1),
    saidBy: meta.saidBy,
    at: meta.at,
  }
}
