import { describe, expect, it } from 'vitest'
import {
  buildOperatorHome,
  defaultInvoiceDueDate,
  operatorInvoiceMeta,
  parseOperatorSafeTrips,
  toOperatorSafeTrips,
  validateOperatorInvoice,
  type StatementTripLike,
} from '@/domain/operatorStatement'
import type { RateAskRecord } from '@/domain/rateAsk'

const COORDS: Record<string, { lat: number; lon: number }> = {
  KCAK: { lat: 40.916, lon: -81.442 },
  KHPN: { lat: 41.067, lon: -73.708 },
}
const lookup = (code: string) => COORDS[code] ?? null

function leg(
  seq: number,
  type: string,
  patch: Partial<StatementTripLike['legs'][number]> = {},
): StatementTripLike['legs'][number] {
  return {
    id: `leg-${seq}`,
    seq,
    type,
    label: type,
    status: 'pending',
    origin: 'KCAK',
    dest: 'KHPN',
    est_start: null,
    est_end: null,
    actual_start: null,
    actual_end: null,
    one_tap_token: `tok-${seq}`,
    ...patch,
  }
}

/** A flown job for Alder Air, with Birch Aviation stood down on it. */
function flownTrip(): StatementTripLike {
  return {
    id: 'trip-flown',
    ref: 1042,
    state: 'delivered',
    lane: 'KCAK→KHPN',
    ready_label: 'ASAP',
    offers: [
      { id: 'o-a', operator_name: 'Alder Air', state: 'selected', magic_token: 'tok-a', price_net: 4800, tail: 'N111AA' },
      { id: 'o-b', operator_name: 'Birch Aviation', state: 'stood_down', magic_token: 'tok-b', price_net: 5200, tail: 'N222BB' },
    ],
    legs: [
      leg(1, 'truck_pickup', { status: 'done', actual_end: '2026-12-20T12:00:00Z' }),
      leg(2, 'position', {
        status: 'done',
        origin: 'KBKL',
        dest: 'KCAK',
        actual_start: '2026-12-20T12:30:00Z',
        actual_end: '2026-12-20T13:00:00Z',
      }),
      leg(3, 'air_leg', {
        status: 'done',
        est_start: '2026-12-20T13:10:00Z',
        est_end: '2026-12-20T14:40:00Z',
        // one-tap stamps start and end together
        actual_start: '2026-12-20T14:45:00Z',
        actual_end: '2026-12-20T14:45:00Z',
      }),
      leg(4, 'offload', { status: 'done', actual_end: '2026-12-20T15:05:00Z' }),
      leg(5, 'truck_delivery', { status: 'done', actual_end: '2026-12-20T16:00:00Z' }),
    ],
    quick: null,
    documents: [],
  }
}

function openTrip(): StatementTripLike {
  return {
    id: 'trip-open',
    ref: 1050,
    state: 'offers_out',
    lane: 'KCAK→KHPN',
    ready_label: 'ASAP',
    offers: [
      { id: 'o-ask', operator_name: 'Alder Air', state: 'pinged', magic_token: 'tok-ask', price_net: null },
      { id: 'o-other', operator_name: 'Birch Aviation', state: 'quoted', magic_token: 'tok-other', price_net: 3900 },
    ],
    legs: [leg(1, 'air_leg')],
    quick: null,
    documents: [],
  }
}

const ASK: RateAskRecord = {
  offer_id: 'o-ask',
  trip_id: 'trip-open',
  route: 'KCAK → KHPN',
  distance_nm: 350,
  flight_min: 95,
  aircraft_class: 'Twin turboprop',
  when_label: 'ASAP',
  rate: 4800,
  prepared_at: '2026-12-27T10:00:00Z',
  sent_at: '2026-12-27T10:01:00Z',
  sent_via: ['sms'],
  answer: null,
  answered_at: null,
  answer_tail: null,
  answer_position_min: null,
}

describe('toOperatorSafeTrips', () => {
  it('returns only trips this operator is on', () => {
    const stranger: StatementTripLike = {
      ...flownTrip(),
      id: 'trip-else',
      offers: [{ id: 'o-z', operator_name: 'Birch Aviation', state: 'selected', magic_token: 'tok-z', price_net: 9000 }],
    }
    const safe = toOperatorSafeTrips([flownTrip(), stranger, openTrip()], 'alder air')
    expect(safe.map((t) => t.id)).toEqual(['trip-flown', 'trip-open'])
  })

  it('never carries another operator, a client, or a client price', () => {
    const trips = [
      { ...flownTrip(), client_name: 'Secret Client', hard_quote: { total: 9999 } },
      openTrip(),
    ] as StatementTripLike[]
    const json = JSON.stringify(toOperatorSafeTrips(trips, 'Alder Air', [ASK]))
    expect(json).not.toContain('Birch')
    expect(json).not.toContain('tok-b')
    expect(json).not.toContain('tok-other')
    expect(json).not.toContain('5200')
    expect(json).not.toContain('3900')
    expect(json).not.toContain('Secret Client')
    expect(json).not.toContain('9999')
  })

  it('shows air legs only on an air job, with step links while it is live', () => {
    const live = { ...flownTrip(), state: 'in_progress' }
    const [t] = toOperatorSafeTrips([live], 'Alder Air')
    expect(t!.booked).toBe(true)
    expect(t!.legs.map((l) => l.type)).toEqual(['position', 'air_leg', 'offload'])
    expect(t!.legs.every((l) => l.step_token)).toBe(true)
    expect(t!.agreed_amount).toBe(4800)
    expect(t!.tail).toBe('N111AA')

    const [done] = toOperatorSafeTrips([flownTrip()], 'Alder Air')
    expect(done!.legs.every((l) => l.step_token === null)).toBe(true)
  })

  it('gives a stood-down operator no legs, amount or tail', () => {
    const [t] = toOperatorSafeTrips([flownTrip()], 'Birch Aviation')
    expect(t!.booked).toBe(false)
    expect(t!.legs).toEqual([])
    expect(t!.agreed_amount).toBeNull()
    expect(t!.tail).toBeNull()
    expect(t!.offer?.price_net).toBeNull()
  })

  it('finds quick-dispatch jobs by operator name, including a second operator', () => {
    const quick: StatementTripLike = {
      ...flownTrip(),
      id: 'trip-quick',
      offers: [],
      quick: {
        operator_name: 'Alder Air',
        tail: 'N111AA',
        vendor_cost: 4100,
        operator2: { operator_name: 'Cedar Charter', tail: 'N333CC', cost: 1900 },
      },
    }
    const [main] = toOperatorSafeTrips([quick], 'Alder Air')
    expect(main!.agreed_amount).toBe(4100)
    expect(main!.tail).toBe('N111AA')
    const [second] = toOperatorSafeTrips([quick], 'Cedar Charter')
    expect(second!.booked).toBe(true)
    expect(second!.agreed_amount).toBe(1900)
    expect(second!.tail).toBe('N333CC')
  })
})

describe('buildOperatorHome', () => {
  it('lists open rate asks and plain trip offers separately', () => {
    const plain: StatementTripLike = {
      ...openTrip(),
      id: 'trip-plain',
      ref: 1051,
      offers: [{ id: 'o-p', operator_name: 'Alder Air', state: 'pinged', magic_token: 'tok-plain', price_net: null }],
    }
    const home = buildOperatorHome(
      toOperatorSafeTrips([openTrip(), plain], 'Alder Air', [ASK]),
      lookup,
    )
    expect(home.asks).toHaveLength(1)
    expect(home.asks[0]).toMatchObject({ token: 'tok-ask', rate: 4800, status: 'open', trip_label: 'T-1050' })
    expect(home.offers).toEqual([
      { token: 'tok-plain', trip_label: 'T-1051', lane: 'KCAK→KHPN', when_label: 'ASAP', status_label: 'Answer needed' },
    ])
    expect(home.jobs).toEqual([])
    expect(home.statement).toEqual([])
  })

  it('drops an ask once the trip went to someone else', () => {
    const covered = {
      ...openTrip(),
      state: 'booked',
      offers: [{ id: 'o-ask', operator_name: 'Alder Air', state: 'stood_down', magic_token: 'tok-ask', price_net: 4800 }],
    }
    const home = buildOperatorHome(toOperatorSafeTrips([covered], 'Alder Air', [ASK]), lookup)
    expect(home.asks).toEqual([])
    expect(home.jobs).toEqual([])
  })

  it('shows a live job with its steps and the next one to tap', () => {
    const live: StatementTripLike = {
      ...flownTrip(),
      state: 'in_progress',
      legs: [
        leg(1, 'position', { status: 'done', label: 'Position to KCAK' }),
        leg(2, 'air_leg', { status: 'active', label: 'Fly KCAK → KHPN' }),
        leg(3, 'offload', { status: 'pending', label: 'Offload at KHPN' }),
      ],
    }
    const home = buildOperatorHome(toOperatorSafeTrips([live], 'Alder Air'), lookup)
    expect(home.jobs).toHaveLength(1)
    const job = home.jobs[0]!
    expect(job.status).toBe('in_progress')
    expect(job.tail).toBe('N111AA')
    expect(job.steps.map((s) => s.status)).toEqual(['done', 'active', 'pending'])
    expect(job.next_step?.token).toBe('tok-2')
  })

  it('builds the statement: date, route, tail, NM, est and actual time, amount', () => {
    const home = buildOperatorHome(toOperatorSafeTrips([flownTrip()], 'Alder Air'), lookup)
    expect(home.statement).toHaveLength(1)
    const month = home.statement[0]!
    expect(month.key).toBe('2026-12')
    expect(month.label).toBe('December 2026')
    expect(month.flights).toBe(1)
    expect(month.total_amount).toBe(4800)
    expect(month.invoices_missing).toBe(1)
    const row = month.rows[0]!
    expect(row).toMatchObject({
      trip_label: 'T-1042',
      date: '2026-12-20',
      route: 'KCAK → KHPN',
      tail: 'N111AA',
      est_min: 90,
      // 13:00 position logged → 14:45 landing logged
      actual_min: 105,
      amount: 4800,
      invoice_in: false,
    })
    expect(row.distance_nm).toBeGreaterThan(330)
    expect(row.distance_nm).toBeLessThan(370)
  })

  it('keeps an estimate after check-ins have re-timed the plan', () => {
    // What the app really stores once every step is checked in: each plan
    // now ends when its step was logged.
    const retimed: StatementTripLike = {
      ...flownTrip(),
      legs: flownTrip().legs.map((l) =>
        l.type === 'air_leg'
          ? { ...l, est_start: '2026-12-20T13:00:00Z', est_end: l.actual_end }
          : l,
      ),
    }
    const row = buildOperatorHome(toOperatorSafeTrips([retimed], 'Alder Air'), lookup)
      .statement[0]!.rows[0]!
    // No trip offer terms on this job: worked out from the distance.
    expect(row.est_min).toBe(95)
    expect(row.actual_min).toBe(105)

    // With a trip offer at a set rate, the time stated in it is the estimate.
    const asked = toOperatorSafeTrips([retimed], 'Alder Air', [
      { ...ASK, offer_id: 'o-a', trip_id: 'trip-flown', flight_min: 110, distance_nm: 360, answer: 'yes' },
    ])
    const askedRow = buildOperatorHome(asked, lookup).statement[0]!.rows[0]!
    expect(askedRow.est_min).toBe(110)
    // Airports known: the measured distance wins over the stated one.
    expect(askedRow.distance_nm).not.toBe(360)

    // Airport list not loaded yet: the trip offer's distance stands in.
    const early = buildOperatorHome(asked, () => null).statement[0]!.rows[0]!
    expect(early.distance_nm).toBe(360)
    expect(early.est_min).toBe(110)
  })

  it('marks the invoice as in once this operator uploaded one', () => {
    const trip: StatementTripLike = {
      ...flownTrip(),
      documents: [
        { kind: 'pod', at: '2026-12-20T16:00:00Z', meta: null },
        {
          kind: 'operator_invoice',
          at: '2026-12-21T09:00:00Z',
          meta: { operator_name: 'Alder Air', invoice_number: 'INV-77', amount: 4800, due_date: '2027-01-20' },
        },
        {
          kind: 'operator_invoice',
          at: '2026-12-21T10:00:00Z',
          meta: { operator_name: 'Birch Aviation', invoice_number: 'B-1', amount: 100, due_date: '2027-01-20' },
        },
      ],
    }
    const safe = toOperatorSafeTrips([trip], 'Alder Air')
    expect(safe[0]!.invoices).toEqual([
      { invoice_number: 'INV-77', amount: 4800, due_date: '2027-01-20', at: '2026-12-21T09:00:00Z' },
    ])
    const row = buildOperatorHome(safe, lookup).statement[0]!.rows[0]!
    expect(row.invoice_in).toBe(true)
    expect(row.invoice_number).toBe('INV-77')
  })

  it('groups flights by month, newest first', () => {
    const older: StatementTripLike = {
      ...flownTrip(),
      id: 'trip-older',
      ref: 990,
      legs: flownTrip().legs.map((l) => ({
        ...l,
        est_start: l.est_start?.replace('2026-12', '2026-11') ?? null,
        est_end: l.est_end?.replace('2026-12', '2026-11') ?? null,
        actual_start: l.actual_start?.replace('2026-12', '2026-11') ?? null,
        actual_end: l.actual_end?.replace('2026-12', '2026-11') ?? null,
      })),
    }
    const home = buildOperatorHome(toOperatorSafeTrips([older, flownTrip()], 'Alder Air'), lookup)
    expect(home.statement.map((m) => m.label)).toEqual(['December 2026', 'November 2026'])
  })
})

describe('parseOperatorSafeTrips', () => {
  it('round-trips the safe shape and survives junk', () => {
    const safe = toOperatorSafeTrips([flownTrip(), openTrip()], 'Alder Air', [ASK])
    const parsed = parseOperatorSafeTrips(JSON.parse(JSON.stringify(safe)))
    expect(parsed).toEqual(safe)
    expect(parseOperatorSafeTrips(null)).toEqual([])
    expect(parseOperatorSafeTrips([null, 5, { nope: true }])).toEqual([])
  })

  it('reads numbers the database sends as text', () => {
    const [t] = parseOperatorSafeTrips([
      {
        id: 'x',
        label: 'T-7',
        state: 'offers_out',
        lane: 'KCAK→KHPN',
        booked: false,
        offer: {
          token: 'tok',
          state: 'pinged',
          price_net: null,
          ask: { route: 'KCAK → KHPN', rate: '4800', distance_nm: '350', flight_min: 95, aircraft_class: 'Light jet', when_label: 'ASAP' },
        },
        legs: [],
        invoices: [],
      },
    ])
    expect(t!.offer?.ask?.rate).toBe(4800)
    expect(t!.offer?.ask?.distance_nm).toBe(350)
    expect(t!.offer?.ask?.answer).toBeNull()
  })
})

describe('invoice upload', () => {
  const good = {
    hasFile: true,
    fileType: 'application/pdf',
    fileSize: 120000,
    invoice_number: ' INV-77 ',
    amount: '$4,800.00',
    due_date: '2027-01-20',
  }

  it('accepts a PDF or photo with number, amount and due date', () => {
    const res = validateOperatorInvoice(good)
    expect(res.ok).toBe(true)
    expect(res.value).toEqual({ invoice_number: 'INV-77', amount: 4800, due_date: '2027-01-20' })
    expect(validateOperatorInvoice({ ...good, fileType: 'image/jpeg' }).ok).toBe(true)
  })

  it('names what is missing', () => {
    const res = validateOperatorInvoice({
      hasFile: false,
      invoice_number: '',
      amount: '',
      due_date: '',
    })
    expect(Object.keys(res.errors).sort()).toEqual(['amount', 'due_date', 'file', 'invoice_number'])
    expect(validateOperatorInvoice({ ...good, fileType: 'text/plain' }).errors.file).toBeTruthy()
    // The file store takes PDF, JPG, PNG, WEBP and HEIC only.
    expect(validateOperatorInvoice({ ...good, fileType: 'image/gif' }).errors.file).toBeTruthy()
    expect(validateOperatorInvoice({ ...good, fileType: '' }).errors.file).toBeTruthy()
    expect(validateOperatorInvoice({ ...good, fileType: 'image/heic' }).ok).toBe(true)
    expect(validateOperatorInvoice({ ...good, fileSize: 11 * 1024 * 1024 }).errors.file).toBeTruthy()
  })

  it('builds the document meta the finance inbox reads', () => {
    const meta = operatorInvoiceMeta({
      operatorName: 'Alder Air',
      value: { invoice_number: 'INV-77', amount: 4800, due_date: '2027-01-20' },
      fileName: 'inv77.pdf',
    })
    expect(meta).toMatchObject({
      operator_name: 'Alder Air',
      invoice_number: 'INV-77',
      amount: 4800,
      due_date: '2027-01-20',
    })
  })

  it('defaults the due date to thirty days out', () => {
    expect(defaultInvoiceDueDate(new Date('2026-12-27T08:00:00Z'))).toBe('2027-01-26')
  })
})
