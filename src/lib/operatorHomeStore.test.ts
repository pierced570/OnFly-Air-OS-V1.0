import { beforeEach, describe, expect, it } from 'vitest'
import { buildOperatorHome } from '@/domain/operatorStatement'
import { lookupAirport } from '@/domain/airports'
import { podLegId } from '@/domain/proofOfDelivery'
import type { DeskOperatorHit } from '@/lib/deskOperatorSearch'
import {
  __resetOperatorLinksForTests,
  createOperatorHomeLink,
  isOperatorAppPath,
  loadOperatorHome,
  revokeLocalOperatorLink,
  submitOperatorInvoice,
} from '@/lib/operatorHomeStore'
import { prepareRateAsks } from '@/lib/rateAskFlow'
import { answerRateAsk } from '@/lib/rateAskOperator'
import { __resetRateAsksForTests } from '@/lib/rateAskStore'
import {
  __resetTripsForTests,
  completeLegCheckIn,
  createQuickDispatchTrip,
  createTripFromCandidates,
  getTrip,
} from '@/lib/tripStore'

const PHOTO = {
  kind: 'inline' as const,
  data_url: 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQ==',
}

const airports = (code: string) => {
  const a = lookupAirport(code)
  return a ? { lat: a.lat, lon: a.lon } : null
}

function quickTrip(operatorName: string, vendorCost: number, tail = 'N111AA') {
  return createQuickDispatchTrip({
    client_id: 'c1',
    client_name: 'Secret Client',
    po: '1001',
    timing: 'asap',
    roundtrip: false,
    cargo_only: true,
    operator_name: operatorName,
    aircraft_type: 'Caravan',
    tail,
    vendor_cost: vendorCost,
    client_price: 9999,
    pay_terms: 'Net 30',
    invoice_email: 'ap@client.test',
    cc_emails: [],
    send_invoice: false,
    referred_by: '',
    referral_id: null,
    referral_share_amount: null,
    notes: '',
    legs: [
      {
        origin_icao: 'KGSP',
        dest_icao: 'KCVG',
        date: '',
        pax: 0,
        repo_time: '2h',
        live_leg_time: '1h',
      },
    ],
  })
}

/** Walk every leg to done so the trip is delivered. */
function flyIt(tripId: string) {
  const deliveryId = podLegId(getTrip(tripId)!.legs)
  for (const leg of [...getTrip(tripId)!.legs].sort((a, b) => a.seq - b.seq)) {
    const r =
      leg.id === deliveryId
        ? completeLegCheckIn(leg.one_tap_token, 'field', {
            photo: PHOTO,
            recipient_name: 'Dana Okafor',
            recipient_phone: '(216) 555-0100',
          })
        : completeLegCheckIn(leg.one_tap_token, 'field')
    expect(r.ok).toBe(true)
  }
  expect(getTrip(tripId)!.state).toBe('delivered')
}

function pdf(name = 'inv77.pdf', size = 2048): File {
  return new File([new Uint8Array(size)], name, { type: 'application/pdf' })
}

describe('operator home links', () => {
  beforeEach(() => {
    __resetTripsForTests()
    __resetRateAsksForTests()
    __resetOperatorLinksForTests()
  })

  it('makes one private link per operator and reuses it', async () => {
    const a = await createOperatorHomeLink('Alder Air')
    expect(a.ok).toBe(true)
    if (!a.ok) return
    expect(a.token).toMatch(/^[0-9a-f]{32}$/)
    expect(a.url.endsWith(`/op/${a.token}`)).toBe(true)
    expect(Date.parse(a.expires_at)).toBeGreaterThan(Date.now())

    const again = await createOperatorHomeLink('  alder   AIR ')
    expect(again).toMatchObject({ ok: true, token: a.token })

    const other = await createOperatorHomeLink('Birch Aviation')
    expect(other.ok && other.token !== a.token).toBe(true)
    expect(await createOperatorHomeLink('  ')).toMatchObject({ ok: false })
  })

  it('opens nothing for an unknown or revoked link', async () => {
    expect(await loadOperatorHome('nope')).toEqual({ ok: false, reason: 'not_found' })
    const link = await createOperatorHomeLink('Alder Air')
    if (!link.ok) throw new Error('link')
    expect((await loadOperatorHome(link.token)).ok).toBe(true)
    revokeLocalOperatorLink(link.token)
    expect(await loadOperatorHome(link.token)).toEqual({ ok: false, reason: 'not_found' })
  })

  it('only marks the token-checked pages as operator-private', () => {
    expect(isOperatorAppPath('/op/abc')).toBe(true)
    expect(isOperatorAppPath('/ask/abc')).toBe(true)
    expect(isOperatorAppPath('/t/abc')).toBe(false)
    expect(isOperatorAppPath('/trips/abc/ask')).toBe(false)
    expect(isOperatorAppPath('/dispatch')).toBe(false)
  })
})

describe('operator home view', () => {
  beforeEach(() => {
    __resetTripsForTests()
    __resetRateAsksForTests()
    __resetOperatorLinksForTests()
  })

  it('shows an operator only their own trips, never anyone else or the client', async () => {
    const mine = quickTrip('Alder Air', 4100)
    const theirs = quickTrip('Birch Aviation', 7777, 'N222BB')
    const link = await createOperatorHomeLink('Alder Air')
    if (!link.ok) throw new Error('link')

    const home = await loadOperatorHome(link.token)
    expect(home.ok).toBe(true)
    if (!home.ok) return
    expect(home.operator_name).toBe('Alder Air')
    expect(home.trips.map((t) => t.id)).toEqual([mine.id])

    const json = JSON.stringify(home)
    expect(json).not.toContain(theirs.id)
    expect(json).not.toContain('Birch')
    expect(json).not.toContain('7777')
    expect(json).not.toContain('N222BB')
    expect(json).not.toContain('Secret Client')
    expect(json).not.toContain('9999')
    expect(json).not.toContain('ap@client.test')
  })

  it('lists an open rate ask, then the job, then the flown flight on the statement', async () => {
    const hit: DeskOperatorHit = {
      operator_id: '00000000-0000-4000-8000-000000000001',
      name: 'Alder Air',
      base_icao: 'KCAK',
      contact_email: 'ops@operator.test',
      contact_cell: '+13305550101',
      quote_link_channel: 'sms',
      aircraft_id: null,
      tail: null,
      type_name: null,
    }
    const asked = createTripFromCandidates({
      lane: 'KCAK→KHPN',
      payload_summary: 'cargo',
      ready_label: 'ASAP',
      candidates: [],
      payload_kind: 'cargo',
    })
    await prepareRateAsks(asked.id, [hit], {
      route: 'KCAK → KHPN',
      distance_nm: 350,
      flight_min: 95,
      aircraft_class: 'Twin turboprop',
      when_label: 'ASAP',
      rate: 4800,
    })
    const job = quickTrip('Alder Air', 4100)
    const link = await createOperatorHomeLink('Alder Air')
    if (!link.ok) throw new Error('link')

    const load = async () => {
      const home = await loadOperatorHome(link.token)
      if (!home.ok) throw new Error('home')
      return buildOperatorHome(home.trips, airports)
    }

    let view = await load()
    expect(view.asks).toHaveLength(1)
    expect(view.asks[0]).toMatchObject({ rate: 4800, status: 'open' })
    expect(view.jobs.map((j) => j.trip_id)).toEqual([job.id])
    expect(view.jobs[0]!.tail).toBe('N111AA')
    expect(view.jobs[0]!.steps.length).toBeGreaterThan(0)
    expect(view.jobs[0]!.steps.every((s) => s.token)).toBe(true)
    expect(view.statement).toEqual([])

    // The operator answers; the ask leaves the "answer needed" list.
    const token = getTrip(asked.id)!.offers[0]!.magic_token
    await answerRateAsk(token, { available: true })
    view = await load()
    expect(view.asks[0]?.status).toBe('yes')

    flyIt(job.id)
    view = await load()
    expect(view.jobs).toEqual([])
    expect(view.statement).toHaveLength(1)
    const row = view.statement[0]!.rows[0]!
    expect(row).toMatchObject({
      trip_id: job.id,
      route: 'KGSP → KCVG',
      tail: 'N111AA',
      amount: 4100,
      invoice_in: false,
    })
    expect(row.distance_nm).toBeGreaterThan(200)
    expect(view.statement[0]!.invoices_missing).toBe(1)
  })
})

describe('operator invoice upload', () => {
  beforeEach(() => {
    __resetTripsForTests()
    __resetRateAsksForTests()
    __resetOperatorLinksForTests()
  })

  it('files the invoice as a trip document the finance inbox can read', async () => {
    const job = quickTrip('Alder Air', 4100)
    flyIt(job.id)
    const link = await createOperatorHomeLink('Alder Air')
    if (!link.ok) throw new Error('link')

    const r = await submitOperatorInvoice(link.token, {
      trip_id: job.id,
      file: pdf(),
      invoice_number: ' INV-77 ',
      amount: '$4,100.00',
      due_date: '2027-01-26',
    })
    expect(r).toEqual({ ok: true })

    const doc = getTrip(job.id)!.documents.find(
      (d) => (d.kind as string) === 'operator_invoice',
    ) as unknown as { kind: string; title: string; url: string; meta: Record<string, unknown> }
    expect(doc).toBeTruthy()
    expect(doc.title).toBe('Invoice INV-77 · Alder Air')
    expect(doc.meta).toMatchObject({
      operator_name: 'Alder Air',
      invoice_number: 'INV-77',
      amount: 4100,
      due_date: '2027-01-26',
    })
    expect(JSON.stringify(getTrip(job.id)!.events)).toContain('operator_invoice_received')

    const home = await loadOperatorHome(link.token)
    if (!home.ok) throw new Error('home')
    const row = buildOperatorHome(home.trips, airports).statement[0]!.rows[0]!
    expect(row.invoice_in).toBe(true)
    expect(row.invoice_number).toBe('INV-77')
  })

  it('names what is missing and stores nothing', async () => {
    const job = quickTrip('Alder Air', 4100)
    flyIt(job.id)
    const link = await createOperatorHomeLink('Alder Air')
    if (!link.ok) throw new Error('link')
    const r = await submitOperatorInvoice(link.token, {
      trip_id: job.id,
      file: null,
      invoice_number: '',
      amount: '',
      due_date: '',
    })
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(Object.keys(r.errors ?? {}).sort()).toEqual([
        'amount',
        'due_date',
        'file',
        'invoice_number',
      ])
    }
    expect(getTrip(job.id)!.documents.some((d) => (d.kind as string) === 'operator_invoice')).toBe(false)
  })

  it('refuses an invoice for a job that is not theirs, or a dead link', async () => {
    const theirs = quickTrip('Birch Aviation', 7777, 'N222BB')
    flyIt(theirs.id)
    const link = await createOperatorHomeLink('Alder Air')
    if (!link.ok) throw new Error('link')
    const input = {
      trip_id: theirs.id,
      file: pdf(),
      invoice_number: 'INV-1',
      amount: 100,
      due_date: '2027-01-26',
    }
    expect(await submitOperatorInvoice(link.token, input)).toMatchObject({
      ok: false,
      reason: 'That job is not on your list.',
    })
    expect(await submitOperatorInvoice('nope', input)).toMatchObject({
      ok: false,
      reason: 'This link is not valid.',
    })
    expect(getTrip(theirs.id)!.documents.some((d) => (d.kind as string) === 'operator_invoice')).toBe(false)
  })
})
