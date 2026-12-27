/**
 * Ready now — aircraft an operator says are ready, for 24 hours.
 *
 * Filled by hand, or by pasting an availability email into a box. The parser
 * is forgiving: one aircraft per line or per block. Nothing is saved until a
 * person has looked at what was understood.
 *
 * This reads text someone pasted. It never opens a mailbox and never sends or
 * replies to anything.
 */

import { DateTime } from 'luxon'
import {
  normalizeOperatorAlias,
  type FinderIndex,
  type FinderOperator,
} from '@/domain/operatorDirectory'
import type { Place, PlaceLookup } from '@/domain/finderPlaces'

/** A ready-now line is dropped from the list this long after it was said. */
export const READY_TTL_HOURS = 24

export type ReadyAircraft = {
  id: string
  /** Directory key; '' when the operator is not in the directory. */
  operatorKey: string
  operatorName: string
  /** Airport code as shown: "IAD". */
  airport: string
  aircraft: string
  tail: string
  /** When it is ready, as written: "now", "0600L", "after 2 PM". */
  readyText: string
  /** The same as an instant, when it could be worked out. */
  readyAt: string | null
  maxWeightLb: number | null
  /** Door size as written: "44 x 36 in". */
  door: string
  note: string
  /** ISO time the operator said so (or it was typed in). */
  saidAt: string
  source: 'typed' | 'email'
}

export function readyExpiresAt(r: Pick<ReadyAircraft, 'saidAt'>): string {
  const t = Date.parse(r.saidAt)
  return new Date((Number.isFinite(t) ? t : 0) + READY_TTL_HOURS * 3_600_000).toISOString()
}

export function isReadyLive(r: Pick<ReadyAircraft, 'saidAt'>, nowIso: string): boolean {
  const said = Date.parse(r.saidAt)
  const now = Date.parse(nowIso)
  if (!Number.isFinite(said) || !Number.isFinite(now)) return false
  return now - said < READY_TTL_HOURS * 3_600_000
}

/** The lines still inside their 24 hours, newest first. */
export function liveReady(list: readonly ReadyAircraft[], nowIso: string): ReadyAircraft[] {
  return list.filter((r) => isReadyLive(r, nowIso)).sort((a, b) => b.saidAt.localeCompare(a.saidAt))
}

/** "14:05Z". */
export function formatSaidAt(iso: string): string {
  const t = DateTime.fromISO(iso, { zone: 'utc' })
  return t.isValid ? `${t.toFormat('HH:mm')}Z` : ''
}

/** "ready now, said at 14:05Z" — with the day when it was not said today. */
export function readyLine(r: ReadyAircraft, nowIso: string): string {
  const said = DateTime.fromISO(r.saidAt, { zone: 'utc' })
  const now = DateTime.fromISO(nowIso, { zone: 'utc' })
  const sameDay = said.isValid && now.isValid && said.hasSame(now, 'day')
  const at = said.isValid ? `said at ${said.toFormat('HH:mm')}Z${sameDay ? '' : ` ${said.toFormat('LLL d')}`}` : ''
  const when = r.readyText && !/^(now|ready|ready now|avail(able)?|immediate(ly)?)$/i.test(r.readyText.trim()) ? `ready ${r.readyText.trim()}` : 'ready now'
  return [when, at].filter(Boolean).join(', ')
}

// ---------------------------------------------------------------------------
// Parsing an availability email
// ---------------------------------------------------------------------------

export type ReadyDraft = {
  airport: Place | null
  /** The airport as written, when it could not be matched. */
  airportText: string
  aircraft: string
  tail: string
  readyText: string
  readyAt: string | null
  maxWeightLb: number | null
  door: string
  /** The text this row was read from. */
  raw: string
}

export type ReadyEmailParse = {
  operator: FinderOperator | null
  /** The operator's name as written, when it could not be matched. */
  operatorText: string
  /** When the email says it was sent, as an instant; null when it does not say. */
  sentAt: string | null
  rows: ReadyDraft[]
  /** Lines that looked like content but were not understood. */
  unread: string[]
}

const TAIL_RE = /\bN\d{1,5}[A-Z]{0,2}\b/
const WEIGHT_RE = /(\d{1,3}(?:,\d{3})+|\d{2,6})\s*(?:lbs?\b|pounds?\b|#)/i
const WEIGHT_LABEL_RE = /(?:max(?:imum)?\s*(?:weight|payload|load|wt)|payload|weight|wt)\s*[:=-]?\s*(\d{1,3}(?:,\d{3})+|\d{2,6})/i
const DOOR_RE = /(\d{2,3}(?:\.\d+)?)\s*(?:"|in(?:ches)?\.?)?\s*(?:x|×|by)\s*(\d{2,3}(?:\.\d+)?)\s*(?:"|in(?:ches)?\b\.?)?/i
const TIME_RE = /\b(?:(\d{1,2})[:.](\d{2})\s*(am|pm)?|(\d{1,2})\s*(am|pm)|([01]\d|2[0-3])([0-5]\d)\s*(?:hrs?|h)?)\s*(z|zulu|utc|l|lcl|local|et|est|edt|ct|cst|cdt|mt|mst|mdt|pt|pst|pdt)?\b/i
const NOW_RE = /\b(now|immediate(?:ly)?|asap|on the ramp|ready to go)\b/i

const ZONES: Record<string, string> = {
  z: 'utc', zulu: 'utc', utc: 'utc',
  et: 'America/New_York', est: 'America/New_York', edt: 'America/New_York',
  ct: 'America/Chicago', cst: 'America/Chicago', cdt: 'America/Chicago',
  mt: 'America/Denver', mst: 'America/Denver', mdt: 'America/Denver',
  pt: 'America/Los_Angeles', pst: 'America/Los_Angeles', pdt: 'America/Los_Angeles',
}

const LABELS: [RegExp, 'airport' | 'aircraft' | 'ready' | 'weight' | 'door' | 'tail' | 'operator'][] = [
  [/^(airport|location|loc|base|position|positioned|at|where|city)\b/i, 'airport'],
  [/^(aircraft|airplane|plane|type|a\/c|ac|equipment|model)\b/i, 'aircraft'],
  [/^(ready|avail(?:able|ability)?|time|eta|when|etd)\b/i, 'ready'],
  [/^(max(?:imum)?\s*(?:weight|payload|load|wt)|payload|weight|wt|capacity)\b/i, 'weight'],
  [/^(door|cargo door|door size|opening)\b/i, 'door'],
  [/^(tail|registration|reg|n-?number)\b/i, 'tail'],
  [/^(operator|carrier|company|from)\b/i, 'operator'],
]

/** Aircraft names an availability list uses. Kept short: anything else is taken as written. */
const AIRCRAFT_RE =
  /\b((?:beech(?:craft)?\s+)?(?:bonanza|baron)(?:\s+[a-z]?\d{2})?|king\s?air\s?(?:[a-z]?\d{2,3})?|(?:grand\s+)?caravan|c-?208b?|pc-?12|pilatus|navajo|chieftain|pa-?31|cessna\s+\d{3}[a-z]?|c-?(?:310|340|402|404|414|421)|metro(?:liner)?(?:\s+(?:ii|iii|23))?|merlin|beech\s?(?:1900|99)[a-z]?|shorts?\s?3?[36]0|lear(?:jet)?\s?\d{2}[a-z]?|falcon\s?\d{2,3}|citation\s?[a-z0-9]*|hawker\s?\d*[a-z]*|dc-?9(?:-\d+f?)?|(?:boeing\s+)?7[2-6]7(?:-\d+f?)?|convair\s?\d*|saab\s?340|emb-?1[12]0|atr\s?\d{2}|tbm\s?\d*|kodiak|aztec|seneca)\b/i

function toNumber(text: string): number | null {
  const n = Number(text.replace(/,/g, ''))
  return Number.isFinite(n) ? n : null
}

function readWeight(text: string): number | null {
  const labelled = WEIGHT_LABEL_RE.exec(text)
  if (labelled) return toNumber(labelled[1]!)
  const m = WEIGHT_RE.exec(text)
  return m ? toNumber(m[1]!) : null
}

function readDoor(text: string): string {
  const m = DOOR_RE.exec(text)
  return m ? `${m[1]} x ${m[2]} in` : ''
}

/**
 * Work out an instant from "0600L", "2:30 PM ET", "14:00Z". A local time uses
 * the airport's zone. The day is the day the email was said; a time already
 * well past rolls to the next day.
 */
export function readReadyTime(
  text: string,
  ctx: { saidAt: string; zone?: string | null },
): { readyText: string; readyAt: string | null } {
  const t = text.trim()
  if (!t) return { readyText: '', readyAt: null }
  const m = TIME_RE.exec(t)
  if (!m) return { readyText: NOW_RE.test(t) ? 'now' : t, readyAt: null }
  let hour = Number(m[1] ?? m[4] ?? m[6])
  const minute = Number(m[2] ?? m[7] ?? 0)
  const ampm = (m[3] ?? m[5] ?? '').toLowerCase()
  if (ampm === 'pm' && hour < 12) hour += 12
  if (ampm === 'am' && hour === 12) hour = 0
  if (hour > 23 || minute > 59) return { readyText: t, readyAt: null }
  const tag = (m[8] ?? '').toLowerCase()
  const zone = ZONES[tag] ?? ctx.zone ?? null
  const readyText = m[0].trim()
  if (!zone) return { readyText, readyAt: null }
  const said = DateTime.fromISO(ctx.saidAt, { zone: 'utc' }).setZone(zone)
  if (!said.isValid) return { readyText, readyAt: null }
  let at = said.set({ hour, minute, second: 0, millisecond: 0 })
  // "0600" said at 22:00 means tomorrow morning.
  if (at < said.minus({ hours: 6 })) at = at.plus({ days: 1 })
  return { readyText, readyAt: at.toUTC().toISO({ suppressMilliseconds: true }) }
}

function findPlace(text: string, lookup: PlaceLookup): { place: Place | null; token: string } {
  // "Dulles (IAD)" / "KIAD" / "IAD"
  const tokens = text.match(/\b[A-Z][A-Z0-9]{2,3}\b/g) ?? []
  for (const tok of tokens) {
    if (TAIL_RE.test(tok)) continue
    if (/^(LBS?|MAX|AVL|AVAIL|ETA|ETD|UTC|EST|EDT|CST|CDT|MST|MDT|PST|PDT|NOW|ASAP|AOG|PAX|RON|TBD|FOR|THE|AND)$/.test(tok)) continue
    const place = lookup(tok)
    if (place) return { place, token: tok }
  }
  return { place: null, token: '' }
}

function readAircraft(text: string): string {
  const m = AIRCRAFT_RE.exec(text)
  return m ? m[0].trim().replace(/\s+/g, ' ') : ''
}

function emptyDraft(raw: string): ReadyDraft {
  return { airport: null, airportText: '', aircraft: '', tail: '', readyText: '', readyAt: null, maxWeightLb: null, door: '', raw }
}

function splitLabel(line: string): { kind: (typeof LABELS)[number][1]; value: string } | null {
  const m = /^\s*([A-Za-z/ .#-]{2,24}?)\s*[:=]\s*(.+)$/.exec(line)
  if (!m) return null
  const label = m[1]!.trim()
  for (const [re, kind] of LABELS) if (re.test(label)) return { kind, value: m[2]!.trim() }
  return null
}

function operatorFromText(text: string, index: FinderIndex): FinderOperator | null {
  // An email address on file beats a name: "dispatch@gtaair.com".
  const emails = text.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g) ?? []
  for (const email of emails) {
    const lower = email.toLowerCase()
    const domain = lower.split('@')[1]!
    const hit = index.operators.find((o) => {
      const c = `${o.contact} ${o.notes}`.toLowerCase()
      return c.includes(lower) || c.includes(`@${domain}`)
    })
    if (hit) return hit
  }
  // Then a name on the sender or subject line, longest phrase first. The body
  // is full of words that are also somebody's name ("King", "Air").
  for (const line of text.split(/\r?\n/).slice(0, 12)) {
    if (!/^\s*(subject|from)\s*:/i.test(line)) continue
    const cleaned = line.replace(/^\s*(subject|from)\s*:\s*/i, '').replace(/^((fw|fwd|re)\s*:\s*)+/i, '').replace(/<[^>]*>/g, ' ')
    const words = cleaned.split(/\s+/).map((w) => w.replace(/[^A-Za-z0-9&]/g, '')).filter(Boolean)
    for (let len = Math.min(5, words.length); len >= 1; len--) {
      for (let at = 0; at + len <= words.length; at++) {
        const phrase = words.slice(at, at + len).join(' ')
        if (len === 1 && phrase.length < 3) continue
        const norm = normalizeOperatorAlias(phrase)
        const keys = norm ? index.byAlias.get(norm) : undefined
        if (keys?.length === 1) {
          const op = index.byKey.get(keys[0]!)
          if (op?.active) return op
        }
      }
    }
  }
  return null
}

function sentAtFromText(text: string): string | null {
  const m = /^(?:date|sent)\s*:\s*(.+)$/im.exec(text)
  if (!m) return null
  const raw = m[1]!.trim()
  const formats = [
    "EEE, d LLL yyyy HH:mm:ss ZZZ",
    "EEE, d LLL yyyy HH:mm ZZZ",
    "EEE, LLL d, yyyy 'at' h:mm a",
    "EEEE, LLLL d, yyyy h:mm a",
    "LLL d, yyyy, h:mm a",
    "LLL d, yyyy h:mm a",
    "M/d/yyyy h:mm a",
    "M/d/yyyy HH:mm",
  ]
  const iso = DateTime.fromISO(raw, { setZone: true })
  if (iso.isValid) return iso.toUTC().toISO({ suppressMilliseconds: true })
  for (const f of formats) {
    const t = DateTime.fromFormat(raw, f, { zone: 'utc', setZone: true })
    if (t.isValid) return t.toUTC().toISO({ suppressMilliseconds: true })
  }
  return null
}

/**
 * Read a pasted availability email. One aircraft per line:
 *   "IAD  Baron 58  N36673  ready 0600L  900 lbs  door 44 x 36"
 * or per block of labelled lines:
 *   "Airport: IAD / Aircraft: Bonanza / Ready: now / Max weight: 600 lb / Door: 44 x 36 in"
 */
export function parseAvailabilityEmail(
  text: string,
  ctx: {
    index: FinderIndex
    lookup: PlaceLookup
    /** ISO now — used when the email does not say when it was sent. */
    now: string
    /** Airport code → IANA zone, to read "0600L". */
    zoneOf?: (place: Place) => string | null
  },
): ReadyEmailParse {
  const body = text.replace(/\r\n?/g, '\n')
  const sentAt = sentAtFromText(body)
  const saidAt = sentAt ?? ctx.now
  let operator = operatorFromText(body, ctx.index)
  let operatorText = ''
  const rows: ReadyDraft[] = []
  const unread: string[] = []

  const finish = (d: ReadyDraft, timeText: string) => {
    const zone = d.airport && ctx.zoneOf ? ctx.zoneOf(d.airport) : null
    const ready = readReadyTime(timeText, { saidAt, zone })
    d.readyText = ready.readyText
    d.readyAt = ready.readyAt
  }

  const fromLine = (line: string): ReadyDraft | null => {
    const d = emptyDraft(line.trim())
    const { place, token } = findPlace(line, ctx.lookup)
    d.airport = place
    d.tail = TAIL_RE.exec(line)?.[0] ?? ''
    d.aircraft = readAircraft(line)
    d.maxWeightLb = readWeight(line)
    d.door = readDoor(line)
    // Take the time from what is left once the other fields are out of the way.
    let rest = line
    for (const cut of [token, d.tail, DOOR_RE.exec(line)?.[0] ?? '', WEIGHT_RE.exec(line)?.[0] ?? '']) {
      if (cut) rest = rest.replace(cut, ' ')
    }
    const labelled = /(?:ready|avail(?:able)?|eta|etd)\s*(?:at|@|:|by|from|after)?\s*([^,;|]+)/i.exec(rest)
    const timeText = labelled ? labelled[1]! : (TIME_RE.exec(rest)?.[0] ?? (NOW_RE.test(rest) ? 'now' : ''))
    finish(d, timeText)
    // A row needs a place and something about a plane to be worth showing.
    if (!d.airport || !(d.aircraft || d.tail || d.maxWeightLb != null || d.door)) return null
    return d
  }

  for (const block of body.split(/\n\s*\n/)) {
    const lines = block.split('\n').map((l) => l.replace(/^[\s>*•\-–]+/, '').trimEnd()).filter((l) => l.trim())
    if (!lines.length) continue
    const labelled = lines.map((l) => splitLabel(l))
    const labelCount = labelled.filter(Boolean).length

    // A block of "Label: value" lines is one aircraft.
    if (labelCount >= 2 && labelled.some((l) => l?.kind === 'airport' || l?.kind === 'aircraft')) {
      const d = emptyDraft(lines.join(' / '))
      let timeText = ''
      for (let i = 0; i < lines.length; i++) {
        const l = labelled[i]
        if (!l) continue
        if (l.kind === 'airport') {
          const { place } = findPlace(l.value.toUpperCase() === l.value ? l.value : l.value, ctx.lookup)
          d.airport = place ?? ctx.lookup(l.value.trim().split(/[\s,(]/)[0] ?? '')
          if (!d.airport) d.airportText = l.value
        } else if (l.kind === 'aircraft') {
          d.aircraft = l.value.replace(TAIL_RE, '').replace(/[,;()]+\s*$/, '').trim()
          d.tail = d.tail || (TAIL_RE.exec(l.value)?.[0] ?? '')
        } else if (l.kind === 'ready') timeText = l.value
        else if (l.kind === 'weight') d.maxWeightLb = readWeight(`weight ${l.value}`) ?? toNumber(l.value.replace(/[^\d,]/g, ''))
        else if (l.kind === 'door') d.door = readDoor(l.value) || l.value
        else if (l.kind === 'tail') d.tail = TAIL_RE.exec(l.value.toUpperCase())?.[0] ?? l.value
        else if (l.kind === 'operator' && !operator) operatorText = l.value
      }
      finish(d, timeText)
      if (d.airport || d.airportText) {
        rows.push(d)
        continue
      }
    }

    // Otherwise each line stands alone.
    for (const line of lines) {
      const l = splitLabel(line)
      if (l?.kind === 'operator') {
        if (!operator) operatorText = l.value
        continue
      }
      const d = fromLine(line)
      if (d) rows.push(d)
      else if (/\d/.test(line) && (readAircraft(line) || TAIL_RE.test(line) || WEIGHT_RE.test(line))) unread.push(line.trim())
    }
  }

  if (!operator && operatorText) {
    const keys = ctx.index.byAlias.get(normalizeOperatorAlias(operatorText))
    operator = keys?.length === 1 ? (ctx.index.byKey.get(keys[0]!) ?? null) : null
  }
  return { operator, operatorText: operator ? '' : operatorText, sentAt, rows, unread }
}

/** Turn reviewed rows into ready-now lines. Rows without an airport are skipped. */
export function readyFromDrafts(
  rows: readonly ReadyDraft[],
  meta: { operator: FinderOperator | null; operatorName?: string; saidAt: string; source: ReadyAircraft['source'] },
): ReadyAircraft[] {
  const out: ReadyAircraft[] = []
  rows.forEach((d, i) => {
    if (!d.airport) return
    const operatorKey = meta.operator?.key ?? ''
    out.push({
      id: `ready|${operatorKey || (meta.operatorName ?? '')}|${d.airport.code}|${d.tail || d.aircraft}|${meta.saidAt}|${i}`.toLowerCase(),
      operatorKey,
      operatorName: meta.operator?.displayName ?? meta.operatorName ?? '',
      airport: d.airport.code,
      aircraft: d.aircraft,
      tail: d.tail,
      readyText: d.readyText,
      readyAt: d.readyAt,
      maxWeightLb: d.maxWeightLb,
      door: d.door,
      note: '',
      saidAt: meta.saidAt,
      source: meta.source,
    })
  })
  return out
}
