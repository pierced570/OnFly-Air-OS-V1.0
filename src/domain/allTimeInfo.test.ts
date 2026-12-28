import { describe, expect, it } from 'vitest'
import {
  CSV_HEADERS,
  LOG_COLUMNS,
  MOMENT_AIRBORNE,
  MOMENT_JOB_BOOKED,
  MOMENT_LANDED,
  MOMENT_QUOTE_SENT,
  MOMENT_REQUEST_LOGGED,
  buildLogRow,
  distinctValues,
  filterLogRows,
  localDay,
  localStamp,
  logRowsToCsv,
  looksLikeEmail,
  matchesOutcome,
  monthRange,
  outcomeWords,
  quotedNotBooked,
  quotesFromTrip,
  quotesSummary,
  routeEnds,
  sortLogRows,
  sourceLabel,
  utcStamp,
  type LogRow,
  type LogTripInput,
} from '@/domain/allTimeInfo'

// All names, tails and prices here are made up.
const CHICAGO = 'America/Chicago'

/** A job booked straight from New job. */
function bookedJob(patch: Partial<LogTripInput> = {}): LogTripInput {
  return {
    id: 'trip-booked',
    ref: 41,
    code: 'OF041',
    state: 'booked',
    lane: 'KCAK→KMDW',
    client_name: 'Acme MRO',
    quick: {
      client_name: 'Acme MRO',
      operator_name: 'Sample Air One',
      aircraft_type: 'King Air 350',
      tail: 'N100EX',
      vendor_cost: 8000,
      client_price: 11000,
      referred_by: 'Jordan Example',
      referral_id: 'ref-1',
      notes: '2 skids 48x40x36 @ 600ea',
      legs: [{ origin_icao: 'KCAK', dest_icao: 'KMDW', date: '2026-03-10', pax: 2 }],
    },
    referral: { id: 'ref-1', name: 'Jordan Example', share_amount: null, percent: 8 },
    events: [
      {
        at: '2026-03-09T19:05:10.000Z',
        kind: MOMENT_REQUEST_LOGGED,
        payload: { source: 'new_job', received_at: '2026-03-09T19:05:00.000Z', moment_id: 'm1' },
      },
      { at: '2026-03-09T19:05:10.000Z', kind: 'quick_dispatch' },
      {
        at: '2026-03-09T19:05:10.000Z',
        kind: MOMENT_JOB_BOOKED,
        payload: { client_price: 11000, moment_id: 'm2' },
      },
    ],
    ...patch,
  }
}

/** A portal request that was quoted and is still waiting. */
function quotedRequest(patch: Partial<LogTripInput> = {}): LogTripInput {
  return {
    id: 'trip-quoted',
    code: 'OF042',
    state: 'quoted_hard',
    lane: 'KDAL→KAUS · KAUS→KHOU',
    client_name: 'Northfield Parts',
    payload_summary: '1 crate 400 lb',
    hard_quote: { total: 17250, sent_at: '2026-03-12T16:00:00.000Z' },
    offers: [
      { state: 'selected', operator_name: 'Sample Air Two', tail: 'N200EX', type_name: 'PC-12', price_net: 14000 },
      { state: 'submitted', operator_name: 'Sample Air Three', tail: 'N300EX', type_name: 'Citation', price_net: 16000 },
    ],
    events: [
      {
        at: '2026-03-12T14:00:05.000Z',
        kind: MOMENT_REQUEST_LOGGED,
        payload: { source: 'portal', received_at: '2026-03-12T13:58:00.000Z', moment_id: 'r1' },
      },
      {
        at: '2026-03-12T15:00:00.000Z',
        kind: MOMENT_QUOTE_SENT,
        payload: {
          sent_at: '2026-03-12T15:00:00.000Z',
          total: 18500,
          to_client: true,
          moment_id: 'q1',
          options: [{ label: 'Option A', client_total: 18500, type_name: 'PC-12' }],
        },
      },
      {
        at: '2026-03-12T16:00:00.000Z',
        kind: MOMENT_QUOTE_SENT,
        payload: {
          sent_at: '2026-03-12T16:00:00.000Z',
          total: 17250,
          to_client: true,
          moment_id: 'q2',
          options: [
            { label: 'Option A', client_total: 17250, type_name: 'PC-12' },
            { label: 'Option B', client_total: 19900, type_name: 'Citation' },
          ],
        },
      },
    ],
    ...patch,
  }
}

function row(patch: Partial<LogRow>): LogRow {
  return { ...buildLogRow({ id: 'x', state: 'draft', events: [] }), ...patch }
}

describe('routeEnds', () => {
  it('takes the first origin and the last destination', () => {
    expect(routeEnds('KDAL→KAUS · KAUS→KHOU')).toEqual({ from: 'KDAL', to: 'KHOU' })
    expect(routeEnds('KCAK -> KMDW')).toEqual({ from: 'KCAK', to: 'KMDW' })
    expect(routeEnds('')).toEqual({ from: '', to: '' })
  })
})

describe('buildLogRow', () => {
  it('fills a row for a job booked straight from New job', () => {
    const r = buildLogRow(bookedJob())
    expect(r.trip).toBe('OF041')
    expect(r.received_at).toBe('2026-03-09T19:05:00.000Z')
    expect(r.source).toBe('new_job')
    expect(sourceLabel(r.source)).toBe('Phone / New job')
    expect(r.client).toBe('Acme MRO')
    expect(r.from).toBe('KCAK')
    expect(r.to).toBe('KMDW')
    expect(r.people).toBe(2)
    expect(r.pieces).toBe(2)
    expect(r.weight_lb).toBe(1200)
    expect(r.outcome).toBe('booked')
    expect(r.booked_at).toBe('2026-03-09T19:05:10.000Z')
    expect(r.operator).toBe('Sample Air One')
    expect(r.aircraft_type).toBe('King Air 350')
    expect(r.tail).toBe('N100EX')
    expect(r.client_price).toBe(11000)
    expect(r.operator_cost).toBe(8000)
    expect(r.margin).toBe(3000)
    expect(r.referral).toBe('Jordan Example')
    expect(r.referral_id).toBe('ref-1')
    expect(r.referral_percent).toBe(8)
    expect(r.trip_date).toBe('2026-03-10')
    // Booked with no quote step: nothing went out, so no quote is invented.
    expect(r.quote_count).toBe(0)
    expect(r.quote_sent_at).toBe('')
  })

  it('shows a quoted request as quoted, not booked, with every quote kept', () => {
    const r = buildLogRow(quotedRequest())
    expect(r.source).toBe('portal')
    expect(r.received_at).toBe('2026-03-12T13:58:00.000Z')
    expect(r.outcome).toBe('quoted')
    expect(r.quote_count).toBe(2)
    expect(r.quote_sent_at).toBe('2026-03-12T16:00:00.000Z')
    expect(r.quote_price).toBe(17250)
    expect(r.quotes[0]).toEqual({
      at: '2026-03-12T15:00:00.000Z',
      price: 18500,
      options: [{ label: 'Option A', price: 18500, aircraft_type: 'PC-12' }],
    })
    expect(r.quotes[1]!.options).toHaveLength(2)
    expect(r.from).toBe('KDAL')
    expect(r.to).toBe('KHOU')
    expect(r.pieces).toBe(1)
    expect(r.weight_lb).toBe(400)
    // Not booked: no booked time and no prices claimed.
    expect(r.booked_at).toBe('')
    expect(r.client_price).toBeNull()
    expect(r.operator_cost).toBeNull()
    expect(r.margin).toBeNull()
    // The operator picked for the quote is still shown.
    expect(r.operator).toBe('Sample Air Two')
    expect(r.tail).toBe('N200EX')
  })

  it('counts a quote once when it is on the trip twice (device copy and database copy)', () => {
    const trip = quotedRequest()
    const second = trip.events![2]!
    trip.events!.push({ ...second, at: '2026-03-12T16:00:00+00:00' })
    expect(quotesFromTrip(trip)).toHaveLength(2)
  })

  it('does not count a price the desk locked in without sending it to the client', () => {
    const r = buildLogRow({
      id: 't',
      state: 'quoted_hard',
      hard_quote: { total: 9000, sent_at: '2026-04-01T10:00:00.000Z' },
      events: [
        {
          at: '2026-04-01T10:00:00.000Z',
          kind: MOMENT_QUOTE_SENT,
          payload: { sent_at: '2026-04-01T10:00:00.000Z', total: 9000, to_client: false, moment_id: 'x' },
        },
      ],
    })
    expect(r.quote_count).toBe(0)
    expect(r.outcome).toBe('no_quote')
  })

  it('reads quotes sent before quote moments were recorded, with the price only where it is known', () => {
    const quotes = quotesFromTrip({
      id: 't',
      state: 'quoted_hard',
      hard_quote: {
        total: 12500,
        sent_at: '2026-02-02T12:00:00.000Z',
        options: [{ label: 'Option A', client_total: 12500, type_name: 'PC-12' }],
      },
      events: [
        { at: '2026-02-01T09:00:00.000Z', kind: 'hard_quote_sent' },
        { at: '2026-02-02T12:00:01.000Z', kind: 'hard_quote_sent' },
      ],
    })
    expect(quotes).toHaveLength(2)
    expect(quotes[0]).toEqual({ at: '2026-02-01T09:00:00.000Z', price: null, options: [] })
    expect(quotes[1]!.price).toBe(12500)
    expect(quotes[1]!.options[0]!.aircraft_type).toBe('PC-12')
  })

  it('reads pieces and weight as they were written on the job', () => {
    const moved = (notes: string) => {
      const r = buildLogRow({ id: 't', state: 'draft', payload_summary: notes, events: [] })
      return [r.pieces, r.weight_lb]
    }
    // Sized pieces: the weight is per piece.
    expect(moved('2 skids 48x40x36 @ 600ea')).toEqual([2, 1200])
    expect(moved('48x40x36 @ 400ea')).toEqual([1, 400])
    // Plain words, no sizes.
    expect(moved('1 crate 400 lb')).toEqual([1, 400])
    expect(moved('3 pallets, 250 lbs each')).toEqual([3, 750])
    expect(moved('2 boxes 100 kg')).toEqual([2, 220])
    // Nothing written about cargo: blank, not zero.
    expect(moved('Call the hangar on arrival')).toEqual([null, null])
    // The same line saved in two places counts once.
    const twice = buildLogRow({
      id: 't',
      state: 'draft',
      payload_summary: '1 crate 400 lb',
      quick: { notes: '1 crate 400 lb' },
      events: [],
    })
    expect([twice.pieces, twice.weight_lb]).toEqual([1, 400])
    // The weight the client gave on the portal is the total.
    const portal = buildLogRow({
      id: 't',
      state: 'draft',
      portal_cargo: { dims: '2 skids 48x40x36', total_weight_lbs: 900 },
      events: [],
    })
    expect([portal.pieces, portal.weight_lb]).toEqual([2, 900])
  })

  it('says what moved in the words written on the job, not the short job label', () => {
    // Booked straight from New job: the summary is only a label, the load is in the notes.
    const award = buildLogRow({
      id: 't',
      state: 'booked',
      payload_summary: 'cargo · N100EX',
      quick: { notes: '48x40x36 @ 600ea\nEngine stand, keep dry' },
      events: [],
    })
    expect(award.cargo).toBe('48x40x36 @ 600ea')
    expect([award.pieces, award.weight_lb]).toEqual([1, 600])
    // A people job with nothing written about cargo stays blank.
    const people = buildLogRow({ id: 't', state: 'booked', payload_summary: '4 pax · N200EX', events: [] })
    expect(people.cargo).toBe('')
    // A summary in plain words is kept when nothing more exact was written.
    const plain = buildLogRow({ id: 't', state: 'draft', payload_summary: 'Engine cowling, fragile', events: [] })
    expect(plain.cargo).toBe('Engine cowling, fragile')
    // Two cargo lines are both shown.
    const two = buildLogRow({
      id: 't',
      state: 'draft',
      quick: { notes: '2 skids 48x40x36 @ 600ea\n1 crate 400 lb' },
      events: [],
    })
    expect(two.cargo).toBe('2 skids 48x40x36 @ 600ea; 1 crate 400 lb')
    expect([two.pieces, two.weight_lb]).toEqual([3, 1600])
  })

  it('uses the flight feed for airborne and landed times when it gave them', () => {
    const trip = bookedJob({ state: 'in_progress' })
    trip.events!.push(
      { at: '2026-03-10T13:00:00.000Z', kind: 'state_transition', payload: { from: 'booked', to: 'in_progress' } },
      {
        at: '2026-03-10T14:40:00.000Z',
        kind: MOMENT_AIRBORNE,
        payload: { at: '2026-03-10T13:22:00.000Z', source: 'feed', moment_id: 'a1' },
      },
      {
        at: '2026-03-10T15:10:00.000Z',
        kind: MOMENT_LANDED,
        payload: { at: '2026-03-10T15:02:00.000Z', source: 'feed', moment_id: 'l1' },
      },
    )
    const r = buildLogRow(trip)
    expect(r.outcome).toBe('flown')
    expect(r.airborne_at).toBe('2026-03-10T13:22:00.000Z')
    expect(r.airborne_from).toBe('feed')
    expect(r.landed_at).toBe('2026-03-10T15:02:00.000Z')
  })

  it('falls back to the time staff marked the job under way', () => {
    const trip = bookedJob({ state: 'in_progress' })
    trip.events!.push({
      at: '2026-03-10T13:00:00.000Z',
      kind: 'state_transition',
      payload: { from: 'booked', to: 'in_progress' },
    })
    const r = buildLogRow(trip)
    expect(r.airborne_at).toBe('2026-03-10T13:00:00.000Z')
    expect(r.airborne_from).toBe('staff')
    expect(r.landed_at).toBe('')
  })

  it('marks a delivered trip and keeps its delivered time', () => {
    const trip = bookedJob({ state: 'invoiced' })
    trip.events!.push({
      at: '2026-03-10T17:30:00.000Z',
      kind: 'state_transition',
      payload: { from: 'in_progress', to: 'delivered' },
    })
    const r = buildLogRow(trip)
    expect(r.outcome).toBe('delivered')
    expect(r.delivered_at).toBe('2026-03-10T17:30:00.000Z')
  })

  it('gives the reason for a lost or cancelled trip when one was recorded', () => {
    const lost = buildLogRow(
      quotedRequest({
        state: 'lost',
        events: [
          ...quotedRequest().events!,
          {
            at: '2026-03-13T09:00:00.000Z',
            kind: 'state_transition',
            payload: { from: 'quoted_hard', to: 'lost', reason: 'Went by truck' },
          },
        ],
      }),
    )
    expect(lost.outcome).toBe('lost')
    expect(outcomeWords(lost)).toBe('Lost: Went by truck')
    expect(lost.ended_at).toBe('2026-03-13T09:00:00.000Z')

    const noReason = buildLogRow(quotedRequest({ state: 'lost' }))
    expect(outcomeWords(noReason)).toBe('Lost')

    const cancelled = buildLogRow(
      bookedJob({
        state: 'cancelled',
        events: [
          ...bookedJob().events!,
          {
            at: '2026-03-10T08:00:00.000Z',
            kind: 'state_transition',
            payload: { from: 'booked', to: 'cancelled', reason: 'Part arrived another way' },
          },
        ],
      }),
    )
    expect(outcomeWords(cancelled)).toBe('Cancelled: Part arrived another way')
    // It was booked, so its prices stay on the row.
    expect(cancelled.client_price).toBe(11000)
  })

  it('marks a deleted trip as deleted whatever state it was in', () => {
    const r = buildLogRow(bookedJob(), { discarded_at: '2026-03-11T10:00:00.000Z' })
    expect(r.outcome).toBe('deleted')
    expect(r.ended_at).toBe('2026-03-11T10:00:00.000Z')
    expect(r.client).toBe('Acme MRO')
  })

  it('leaves a blank for every moment an old trip never recorded', () => {
    const r = buildLogRow({ id: 'old', code: 'OF001', state: 'delivered', lane: 'KTEB→KBOS', events: [] })
    expect(r.outcome).toBe('delivered')
    expect(r.received_at).toBe('')
    expect(r.source).toBe('')
    expect(r.quote_sent_at).toBe('')
    expect(r.booked_at).toBe('')
    expect(r.airborne_at).toBe('')
    expect(r.landed_at).toBe('')
    expect(r.delivered_at).toBe('')
    expect(r.client_price).toBeNull()
    expect(r.people).toBeNull()
    expect(r.from).toBe('KTEB')
    expect(r.to).toBe('KBOS')
  })

  it('uses the request and the saved date when the trip has no request moment', () => {
    const r = buildLogRow(
      { id: 't', state: 'routed', events: [{ at: '2026-05-01T12:00:00.000Z', kind: 'created_from_request' }] },
      {
        created_at: '2026-05-01T12:00:00.000Z',
        request: { source: 'portal', created_at: '2026-05-01T11:45:00.000Z' },
      },
    )
    expect(r.received_at).toBe('2026-05-01T11:45:00.000Z')
    expect(r.source).toBe('portal')
    expect(r.outcome).toBe('no_quote')
  })

  it('prefers the figures on the money sheet over the ones typed on the job', () => {
    const r = buildLogRow(bookedJob(), {
      financial: { client_price: 11500, operator_cost: 8200, referral_name: 'Jordan Example' },
    })
    expect(r.client_price).toBe(11500)
    expect(r.operator_cost).toBe(8200)
    expect(r.margin).toBe(3300)
  })
})

describe('looksLikeEmail', () => {
  it('spots a pasted email by its header lines', () => {
    expect(looksLikeEmail('From: buyer@example.com\nSubject: AOG part to Chicago\n\nNeed it tonight')).toBe(true)
    expect(looksLikeEmail('From: buyer@example.com\nSent: Monday\nNeed it tonight')).toBe(true)
  })

  it('does not call ordinary call notes an email', () => {
    expect(looksLikeEmail('Acme MRO\nKCAK to KMDW\n2 skids ASAP')).toBe(false)
    expect(looksLikeEmail('Pick up from: dock 4')).toBe(false)
    expect(looksLikeEmail('')).toBe(false)
  })
})

describe('times', () => {
  it('writes UTC and local stamps for the same moment', () => {
    expect(utcStamp('2026-03-10T04:30:00.000Z')).toBe('2026-03-10 04:30')
    // Chicago is five hours behind UTC in March after the clocks change.
    expect(localStamp('2026-03-10T04:30:00.000Z', CHICAGO)).toBe('2026-03-09 23:30')
    expect(localDay('2026-03-10T04:30:00.000Z', CHICAGO)).toBe('2026-03-09')
    expect(utcStamp('')).toBe('')
    expect(localStamp('not a time', CHICAGO)).toBe('')
  })

  it('gives the first and last day of a month', () => {
    expect(monthRange('2026-02-14')).toEqual({ from: '2026-02-01', to: '2026-02-28' })
    expect(monthRange('2028-02-14')).toEqual({ from: '2028-02-01', to: '2028-02-29' })
    expect(monthRange('2026-12-31')).toEqual({ from: '2026-12-01', to: '2026-12-31' })
    expect(monthRange('')).toEqual({ from: '', to: '' })
  })
})

describe('filterLogRows', () => {
  const rows: LogRow[] = [
    row({ trip_id: 'a', trip: 'OF1', client: 'Acme MRO', operator: 'Sample Air One', outcome: 'booked', received_at: '2026-03-09T19:05:00.000Z', booked_at: '2026-03-09T19:05:10.000Z', tail: 'N100EX' }),
    row({ trip_id: 'b', trip: 'OF2', client: 'Northfield Parts', operator: 'Sample Air Two / Sample Air Three', outcome: 'quoted', quote_count: 1, received_at: '2026-03-12T13:58:00.000Z' }),
    row({ trip_id: 'c', trip: 'OF3', client: 'Acme MRO', operator: '', outcome: 'lost', quote_count: 2, outcome_reason: 'Went by truck', received_at: '2026-04-01T04:30:00.000Z' }),
    row({ trip_id: 'd', trip: 'OF4', client: 'Acme MRO', operator: '', outcome: 'lost', quote_count: 0, received_at: '2026-03-20T10:00:00.000Z' }),
    row({ trip_id: 'e', trip: 'OF5', client: '', operator: '', outcome: 'delivered', received_at: '' }),
  ]
  const ids = (list: LogRow[]) => list.map((r) => r.trip_id)

  it('keeps everything when no filter is set', () => {
    expect(ids(filterLogRows(rows, { timeZone: CHICAGO }))).toEqual(['a', 'b', 'c', 'd', 'e'])
  })

  it('reads the date range in local days, and never hides a row that has no time', () => {
    // Row c came in at 04:30 UTC on April 1, which is still March 31 in Chicago.
    expect(ids(filterLogRows(rows, { from: '2026-03-01', to: '2026-03-31', timeZone: CHICAGO }))).toEqual([
      'a', 'b', 'c', 'd', 'e',
    ])
    expect(ids(filterLogRows(rows, { from: '2026-03-01', to: '2026-03-31', timeZone: 'UTC' }))).toEqual([
      'a', 'b', 'd', 'e',
    ])
    expect(ids(filterLogRows(rows, { from: '2026-03-10', timeZone: 'UTC' }))).toEqual(['b', 'c', 'd', 'e'])
  })

  it('finds every quote that went out and did not book', () => {
    // b is still waiting; c was quoted then lost; d was lost before any quote.
    expect(ids(filterLogRows(rows, { outcome: 'quoted', timeZone: CHICAGO }))).toEqual(['b', 'c'])
    expect(quotedNotBooked({ outcome: 'deleted', quote_count: 1, booked_at: '' })).toBe(true)
    expect(quotedNotBooked({ outcome: 'deleted', quote_count: 1, booked_at: '2026-03-01T00:00:00.000Z' })).toBe(false)
    expect(quotedNotBooked({ outcome: 'booked', quote_count: 1, booked_at: '2026-03-01T00:00:00.000Z' })).toBe(false)
  })

  it('filters by outcome, client and operator', () => {
    expect(ids(filterLogRows(rows, { outcome: 'lost_cancelled', timeZone: CHICAGO }))).toEqual(['c', 'd'])
    expect(ids(filterLogRows(rows, { outcome: 'booked', timeZone: CHICAGO }))).toEqual(['a'])
    expect(ids(filterLogRows(rows, { client: 'acme mro', timeZone: CHICAGO }))).toEqual(['a', 'c', 'd'])
    // A trip flown by two operators is found under either name.
    expect(ids(filterLogRows(rows, { operator: 'Sample Air Three', timeZone: CHICAGO }))).toEqual(['b'])
    expect(matchesOutcome({ outcome: 'cancelled', quote_count: 0, booked_at: '' }, 'lost_cancelled')).toBe(true)
  })

  it('searches every word across the row', () => {
    expect(ids(filterLogRows(rows, { search: 'acme n100ex', timeZone: CHICAGO }))).toEqual(['a'])
    expect(ids(filterLogRows(rows, { search: 'truck', timeZone: CHICAGO }))).toEqual(['c'])
    expect(ids(filterLogRows(rows, { search: 'nothing here', timeZone: CHICAGO }))).toEqual([])
  })

  it('lists the names for the client and operator pickers', () => {
    expect(distinctValues(rows, 'client')).toEqual(['Acme MRO', 'Northfield Parts'])
    expect(distinctValues(rows, 'operator')).toEqual(['Sample Air One', 'Sample Air Three', 'Sample Air Two'])
  })
})

describe('sortLogRows', () => {
  const rows: LogRow[] = [
    row({ trip_id: 'a', client: 'Northfield Parts', margin: 3000, received_at: '2026-03-09T19:05:00.000Z' }),
    row({ trip_id: 'b', client: 'acme MRO', margin: null, received_at: '' }),
    row({ trip_id: 'c', client: 'Bright Tooling', margin: 450.5, received_at: '2026-03-12T13:58:00.000Z' }),
  ]
  const ids = (list: LogRow[]) => list.map((r) => r.trip_id)

  it('sorts text, money and time columns either way', () => {
    expect(ids(sortLogRows(rows, 'client', 'asc'))).toEqual(['b', 'c', 'a'])
    expect(ids(sortLogRows(rows, 'client', 'desc'))).toEqual(['a', 'c', 'b'])
    expect(ids(sortLogRows(rows, 'margin', 'desc'))).toEqual(['a', 'c', 'b'])
    expect(ids(sortLogRows(rows, 'received_at', 'desc'))).toEqual(['c', 'a', 'b'])
  })

  it('keeps blanks at the bottom whichever way the sort runs', () => {
    expect(ids(sortLogRows(rows, 'margin', 'asc'))).toEqual(['c', 'a', 'b'])
    expect(ids(sortLogRows(rows, 'received_at', 'asc'))).toEqual(['a', 'c', 'b'])
  })

  it('has a sortable column for every table heading', () => {
    for (const col of LOG_COLUMNS) {
      expect(() => sortLogRows(rows, col.key, 'asc')).not.toThrow()
    }
  })
})

describe('logRowsToCsv', () => {
  it('writes one line per row, in the order given, with UTC and local times', () => {
    const rows = [buildLogRow(quotedRequest()), buildLogRow(bookedJob())]
    const csv = logRowsToCsv(rows, CHICAGO)
    const lines = csv.trimEnd().split('\r\n')
    expect(lines).toHaveLength(3)
    expect(lines[0]).toBe(CSV_HEADERS.join(','))
    expect(lines[1]!.startsWith('OF042,')).toBe(true)
    expect(lines[2]!.startsWith('OF041,')).toBe(true)

    const cells = lines[2]!.split(',')
    expect(cells).toHaveLength(CSV_HEADERS.length)
    const cell = (header: string) => cells[CSV_HEADERS.indexOf(header)]
    expect(cell('Request received (UTC)')).toBe('2026-03-09 19:05')
    expect(cell('Request received (local time)')).toBe('2026-03-09 14:05')
    expect(cell('Came from')).toBe('Phone / New job')
    expect(cell('Outcome')).toBe('Booked')
    expect(cell('Operator')).toBe('Sample Air One')
    expect(cell('Tail')).toBe('N100EX')
    expect(cell('Client price (USD)')).toBe('11000.00')
    expect(cell('Operator cost (USD)')).toBe('8000.00')
    expect(cell('Margin (USD)')).toBe('3000.00')
    expect(cell('Referral')).toBe('Jordan Example')
    expect(cell('Local time zone')).toBe(CHICAGO)
    // Never recorded: blank, not zero.
    expect(cell('Airborne (UTC)')).toBe('')
    expect(cell('Latest quote price (USD)')).toBe('')
  })

  it('puts every quote of a row in the "All quotes" cell', () => {
    const summary = quotesSummary(buildLogRow(quotedRequest()).quotes)
    expect(summary).toBe(
      '2026-03-12 15:00 UTC $18,500 (Option A PC-12 $18,500) | ' +
        '2026-03-12 16:00 UTC $17,250 (Option A PC-12 $17,250; Option B Citation $19,900)',
    )
    expect(logRowsToCsv([buildLogRow(quotedRequest())], CHICAGO)).toContain(`"${summary}"`)
  })

  it('quotes commas and quotation marks, and stops a cell running as a formula', () => {
    const csv = logRowsToCsv(
      [row({ trip: 'OF9', client: 'Bright, "Best" Tooling', cargo: '=SUM(A1:A9)', outcome_reason: '-2 pallets short' })],
      'UTC',
    )
    expect(csv).toContain('"Bright, ""Best"" Tooling"')
    expect(csv).toContain("'=SUM(A1:A9)")
    expect(csv).toContain("'-2 pallets short")
  })

  it('gives just the heading line when there are no rows', () => {
    expect(logRowsToCsv([], 'UTC')).toBe(CSV_HEADERS.join(',') + '\r\n')
  })
})
