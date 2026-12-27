import { describe, expect, it } from 'vitest'
import {
  askFactsFromTrip,
  canPrepareRateAsk,
  estimateFlightMin,
  formatFlightTime,
  formatNm,
  formatUsd,
  operatorNameKey,
  positionPhrase,
  rateAskDeskRows,
  rateAskEmail,
  rateAskLinkUrl,
  rateAskOfferPatch,
  rateAskOperatorView,
  rateAskSmsBody,
  rateAskStatus,
  suggestRate,
  validateRateAskAnswer,
  validateRateAskTerms,
  type RateAskRecord,
  type RateAskTerms,
} from '@/domain/rateAsk'

const TERMS: RateAskTerms = {
  route: 'KCAK → KHPN',
  distance_nm: 325,
  flight_min: 95,
  aircraft_class: 'Twin turboprop',
  when_label: 'ASAP',
  rate: 4800,
}

function record(patch: Partial<RateAskRecord> = {}): RateAskRecord {
  return {
    ...TERMS,
    offer_id: 'offer-1',
    trip_id: 'trip-1',
    prepared_at: '2026-12-27T10:00:00.000Z',
    sent_at: null,
    sent_via: [],
    answer: null,
    answered_at: null,
    answer_tail: null,
    answer_position_min: null,
    ...patch,
  }
}

const COORDS: Record<string, { lat: number; lon: number }> = {
  KCAK: { lat: 40.916, lon: -81.442 },
  KHPN: { lat: 41.067, lon: -73.708 },
}
const lookup = (code: string) => COORDS[code] ?? null

describe('rate ask wording', () => {
  it('says "trip offer" and never "bid" to operators', () => {
    const link = rateAskLinkUrl('abc123', 'https://app.example/')
    expect(link).toBe('https://app.example/ask/abc123')
    const sms = rateAskSmsBody(TERMS, link)
    const email = rateAskEmail(TERMS, link)
    for (const text of [sms, email.subject, email.text, email.html]) {
      expect(text.toLowerCase()).toContain('trip offer')
      expect(text.toLowerCase()).not.toContain('bid')
    }
  })

  it('puts every fact and the rate in the text message', () => {
    const sms = rateAskSmsBody(TERMS, 'https://app.example/ask/abc123')
    expect(sms).toContain('KCAK → KHPN')
    expect(sms).toContain('325 NM')
    expect(sms).toContain('1 h 35 min')
    expect(sms).toContain('Twin turboprop')
    expect(sms).toContain('ASAP')
    expect(sms).toContain('$4,800')
    expect(sms).toContain('https://app.example/ask/abc123')
  })

  it('escapes html in the email', () => {
    const email = rateAskEmail({ ...TERMS, when_label: '<b>now</b>' }, 'https://x.test/ask/t')
    expect(email.html).not.toContain('<b>now</b>')
    expect(email.html).toContain('&lt;b&gt;now&lt;/b&gt;')
  })
})

describe('formatting', () => {
  it('formats money, distance and time in plain words', () => {
    expect(formatUsd(4800)).toBe('$4,800')
    expect(formatUsd(4800.5)).toBe('$4,800.50')
    expect(formatUsd(null)).toBe('—')
    expect(formatNm(1325.4)).toBe('1,325 NM')
    expect(formatFlightTime(95)).toBe('1 h 35 min')
    expect(formatFlightTime(40)).toBe('40 min')
    expect(formatFlightTime(120)).toBe('2 h')
    expect(positionPhrase(0)).toBe('at pickup now')
    expect(positionPhrase(90)).toBe('at pickup in 1 h 30 min')
    expect(positionPhrase(null)).toBe('')
  })

  it('builds the same operator key the database does', () => {
    expect(operatorNameKey('  Northfield Air, LLC ')).toBe('northfield air llc')
    expect(operatorNameKey('NORTHFIELD-AIR llc')).toBe('northfield air llc')
    expect(operatorNameKey(null)).toBe('')
  })
})

describe('prefill from the trip', () => {
  it('reads route, distance and time from the live legs', () => {
    const facts = askFactsFromTrip(
      {
        lane: 'KCAK→KHPN',
        ready_label: 'ASAP',
        legs: [
          { type: 'position', origin: 'KBKL', dest: 'KCAK' },
          { type: 'air_leg', origin: 'KCAK', dest: 'KHPN', est_start: '2026-12-27T14:00:00Z' },
          { type: 'offload', origin: 'KHPN', dest: 'KHPN' },
        ],
        eta_chain: [],
      },
      lookup,
      'Twin turboprop',
    )
    expect(facts.route).toBe('KCAK → KHPN')
    expect(facts.distance_nm).toBeGreaterThan(330)
    expect(facts.distance_nm).toBeLessThan(370)
    expect(facts.flight_min).toBe(estimateFlightMin(facts.distance_nm, 'Twin turboprop'))
    expect(facts.when_label).toBe('27 Dec · 14:00Z')
  })

  it('prefers the distance and time already on the ETA chain', () => {
    const facts = askFactsFromTrip(
      {
        lane: 'KCAK→KHPN',
        legs: [{ type: 'air_leg', origin: 'KCAK', dest: 'KHPN' }],
        eta_chain: [
          { type: 'position', distance_nm: 80, duration_min: 30 },
          { type: 'air_leg', distance_nm: 352, duration_min: 88 },
        ],
      },
      lookup,
    )
    expect(facts.distance_nm).toBe(352)
    expect(facts.flight_min).toBe(88)
    expect(facts.when_label).toBe('ASAP')
  })

  it('chains a round trip and falls back to the lane text', () => {
    const facts = askFactsFromTrip({ lane: 'KCAK→KHPN · KHPN→KCAK' }, lookup)
    expect(facts.route).toBe('KCAK → KHPN → KCAK')
    expect(facts.distance_nm).toBeGreaterThan(660)
  })

  it('leaves distance empty when an airport is unknown', () => {
    const facts = askFactsFromTrip({ lane: 'KCAK→KZZZ' }, lookup)
    expect(facts.route).toBe('KCAK → KZZZ')
    expect(facts.distance_nm).toBeNull()
    expect(facts.flight_min).toBeNull()
  })

  it('estimates flight time by class and suggests a rate from past $/NM', () => {
    expect(estimateFlightMin(260, 'Twin turboprop')).toBe(70)
    expect(estimateFlightMin(380, 'Light jet')).toBe(70)
    expect(estimateFlightMin(0, 'Light jet')).toBeNull()
    expect(suggestRate(325, 14.2)).toBe(4600)
    expect(suggestRate(325, null)).toBeNull()
    expect(suggestRate(null, 14.2)).toBeNull()
  })
})

describe('validation', () => {
  it('accepts complete terms and cleans the numbers', () => {
    const res = validateRateAskTerms({
      route: ' KCAK  → KHPN ',
      distance_nm: '325',
      flight_min: '95',
      aircraft_class: 'Twin turboprop',
      when_label: 'ASAP',
      rate: '$4,800',
    })
    expect(res.ok).toBe(true)
    expect(res.value).toEqual(TERMS)
  })

  it('names every missing fact', () => {
    const res = validateRateAskTerms({ rate: 0 })
    expect(res.ok).toBe(false)
    expect(Object.keys(res.errors).sort()).toEqual([
      'aircraft_class',
      'distance_nm',
      'flight_min',
      'rate',
      'route',
      'when_label',
    ])
  })

  it('treats tail and time to pickup as optional on a yes', () => {
    expect(validateRateAskAnswer({}).ok).toBe(true)
    expect(validateRateAskAnswer({}).value).toEqual({ tail: null, position_min: null })
    const full = validateRateAskAnswer({ tail: ' n123ab ', position_min: '90' })
    expect(full.ok).toBe(true)
    expect(full.value).toEqual({ tail: 'N123AB', position_min: 90 })
    expect(validateRateAskAnswer({ tail: 'TBD' }).errors.tail).toBeTruthy()
    expect(validateRateAskAnswer({ position_min: -5 }).errors.position_min).toBeTruthy()
  })
})

describe('status', () => {
  it('walks open → yes/no → won/covered', () => {
    const s = (offerState: string, tripState: string, answer: 'yes' | 'no' | null) =>
      rateAskStatus({ offerState, tripState, answer })
    expect(s('pinged', 'offers_out', null)).toBe('open')
    expect(s('quoted', 'offers_out', 'yes')).toBe('yes')
    expect(s('unavailable', 'offers_out', 'no')).toBe('no')
    expect(s('selected', 'booked', 'yes')).toBe('won')
    expect(s('stood_down', 'booked', 'yes')).toBe('covered')
    // Booked with someone else before this operator answered.
    expect(s('pinged', 'booked', null)).toBe('covered')
    expect(s('pinged', 'cancelled', null)).toBe('closed')
    expect(s('expired', 'offers_out', null)).toBe('closed')
  })

  it('only lets new asks go out before the trip is booked', () => {
    expect(canPrepareRateAsk('draft')).toBe(true)
    expect(canPrepareRateAsk('offers_out')).toBe(true)
    expect(canPrepareRateAsk('booked')).toBe(false)
    expect(canPrepareRateAsk('cancelled')).toBe(false)
  })
})

describe('what an answer does to the trip offer', () => {
  it('turns a yes into a quote at the stated rate', () => {
    const patch = rateAskOfferPatch({
      record: record(),
      answer: 'yes',
      at: '2026-12-27T10:05:00.000Z',
      tail: 'N123AB',
      position_min: 60,
      currentTypeName: null,
    })
    expect(patch).toEqual({
      state: 'quoted',
      replied_at: '2026-12-27T10:05:00.000Z',
      price_net: 4800,
      type_name: 'Twin turboprop',
      tail: 'N123AB',
      time_to_position_min: 60,
    })
  })

  it('keeps the aircraft type already on the offer and skips empty fields', () => {
    const patch = rateAskOfferPatch({
      record: record(),
      answer: 'yes',
      at: '2026-12-27T10:05:00.000Z',
      tail: null,
      position_min: null,
      currentTypeName: 'King Air 200',
    })
    expect(patch.type_name).toBeUndefined()
    expect(patch.tail).toBeUndefined()
    expect(patch.time_to_position_min).toBeUndefined()
    expect(patch.price_net).toBe(4800)
  })

  it('turns a no into unavailable with no price', () => {
    const patch = rateAskOfferPatch({
      record: record(),
      answer: 'no',
      at: '2026-12-27T10:05:00.000Z',
      tail: 'N123AB',
      position_min: 60,
    })
    expect(patch).toEqual({ state: 'unavailable', replied_at: '2026-12-27T10:05:00.000Z' })
  })
})

describe('views', () => {
  it('gives the operator only their own ask', () => {
    const view = rateAskOperatorView({
      token: 'tok',
      tripLabel: 'T-1042',
      tripState: 'offers_out',
      offerState: 'pinged',
      record: record(),
    })
    expect(Object.keys(view).sort()).toEqual([
      'aircraft_class',
      'answer_position_min',
      'answer_tail',
      'answered_at',
      'distance_nm',
      'flight_min',
      'rate',
      'route',
      'status',
      'token',
      'trip_label',
      'when_label',
    ])
    expect(view.status).toBe('open')
  })

  it('lists asked operators for the desk, yes first, and marks who can be awarded', () => {
    const rows = rateAskDeskRows(
      {
        id: 'trip-1',
        state: 'offers_out',
        offers: [
          { id: 'o1', operator_name: 'Alder Air', state: 'pinged', magic_token: 't1' },
          { id: 'o2', operator_name: 'Birch Aviation', state: 'quoted', magic_token: 't2', tail: 'N222BB' },
          { id: 'o3', operator_name: 'Cedar Charter', state: 'unavailable', magic_token: 't3' },
          { id: 'o4', operator_name: 'No Ask Co', state: 'pinged', magic_token: 't4' },
        ],
      },
      [
        record({ offer_id: 'o1' }),
        record({ offer_id: 'o2', answer: 'yes', answer_position_min: 45 }),
        record({ offer_id: 'o3', answer: 'no' }),
      ],
    )
    expect(rows.map((r) => [r.operator_name, r.status])).toEqual([
      ['Birch Aviation', 'yes'],
      ['Alder Air', 'open'],
      ['Cedar Charter', 'no'],
    ])
    expect(rows[0]!.can_award).toBe(true)
    expect(rows[0]!.tail).toBe('N222BB')
    expect(rows[0]!.position_min).toBe(45)
    expect(rows[1]!.can_send).toBe(true)
    expect(rows[1]!.can_award).toBe(false)
  })

  it('stops awards once the trip is booked', () => {
    const rows = rateAskDeskRows(
      {
        id: 'trip-1',
        state: 'booked',
        offers: [
          { id: 'o1', operator_name: 'Alder Air', state: 'selected', magic_token: 't1' },
          { id: 'o2', operator_name: 'Birch Aviation', state: 'stood_down', magic_token: 't2' },
        ],
      },
      [record({ offer_id: 'o1', answer: 'yes' }), record({ offer_id: 'o2', answer: 'yes' })],
    )
    expect(rows.map((r) => r.status)).toEqual(['won', 'covered'])
    expect(rows.some((r) => r.can_award || r.can_send)).toBe(false)
  })
})
