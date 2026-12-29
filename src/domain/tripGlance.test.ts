import { describe, expect, it } from 'vitest'
import {
  clientMessagesWaiting,
  countWords,
  documentsLine,
  loadingLine,
  messagesLine,
  moneyWords,
  operatorsAskedLine,
  threadMessagesWaiting,
  tripCargoLine,
  tripCarrier,
  tripMoney,
  tripMovingLine,
  tripNextStep,
  tripPeopleCount,
  tripRoute,
  tripStanding,
  tripWhen,
  type GlanceTrip,
} from './tripGlance'

function trip(over: Partial<GlanceTrip> = {}): GlanceTrip {
  return { state: 'booked', lane: 'KCAK→KMDW', ...over }
}

describe('tripRoute', () => {
  it('reads a one-way lane', () => {
    expect(tripRoute('KCAK→KMDW')).toEqual({ from: 'KCAK', to: 'KMDW', note: null, raw: 'KCAK→KMDW' })
  })

  it('accepts the other arrow spellings', () => {
    expect(tripRoute('kcak->kmdw').to).toBe('KMDW')
    expect(tripRoute('KCAK – KMDW').from).toBe('KCAK')
  })

  it('calls an out-and-back a round trip and keeps the far end as the destination', () => {
    const r = tripRoute('KCAK→KHPN · KHPN→KCAK')
    expect(r.from).toBe('KCAK')
    expect(r.to).toBe('KHPN')
    expect(r.note).toBe('Round trip')
  })

  it('shows the last stop of a multi-leg lane and how many legs', () => {
    const r = tripRoute('KCAK→KHPN · KHPN→KBOS · KBOS→KPWM')
    expect(r.from).toBe('KCAK')
    expect(r.to).toBe('KPWM')
    expect(r.note).toBe('3 legs')
  })

  it('falls back to the flown job steps, skipping steps that stay on one field', () => {
    const r = tripRoute('Akron to Chicago', [
      { origin: 'KCAK', dest: 'KCAK' },
      { origin: 'KCAK', dest: 'KMDW' },
      { origin: 'KMDW', dest: 'KMDW' },
    ])
    expect(r.from).toBe('KCAK')
    expect(r.to).toBe('KMDW')
  })

  it('keeps the raw lane when nothing can be read', () => {
    expect(tripRoute('Akron to Chicago')).toEqual({ from: '', to: '', note: null, raw: 'Akron to Chicago' })
  })
})

describe('what is moving', () => {
  it('counts people from the legs, never on a cargo-only job', () => {
    expect(tripPeopleCount(trip({ quick: { legs: [{ pax: 2 }, { pax: 3 }] } }))).toBe(3)
    expect(tripPeopleCount(trip({ quick: { cargo_only: true, legs: [{ pax: 2 }] } }))).toBe(0)
  })

  it('counts named passengers and reads "2 pax" from the mission line', () => {
    expect(tripPeopleCount(trip({ passengers: [{}, {}] }))).toBe(2)
    expect(tripPeopleCount(trip({ payload_summary: '2 pax + standard tooling' }))).toBe(2)
  })

  it('reads pieces and total weight from the notes', () => {
    expect(tripCargoLine(trip({ quick: { notes: '2 skids 48x40x60 @ 800ea' } }))).toBe('2 pieces · 1,600 lb')
    expect(tripCargoLine(trip({ quick: { notes: '1 crate, 48x40x36 in, 400 lb. Dock on the north side.' } }))).toBe(
      '1 piece · 400 lb',
    )
  })

  it('does not count a piece twice when the notes and the portal both list it', () => {
    expect(
      tripCargoLine(
        trip({ quick: { notes: '48x40x36 @ 400ea' }, portal_cargo: { dims: '48x40x36 @ 400ea', total_weight_lbs: 400 } }),
      ),
    ).toBe('1 piece · 400 lb')
  })

  it('falls back to a bare weight, then to nothing', () => {
    expect(tripCargoLine(trip({ quick: { notes: 'Engine cowl, 400 lb' } }))).toBe('400 lb')
    expect(tripCargoLine(trip({ portal_cargo: { dims: '', total_weight_lbs: 250 } }))).toBe('250 lb')
    expect(tripCargoLine(trip({ payload_summary: 'cargo · N100ZZ' }))).toBeNull()
  })

  it('joins people and cargo, and never comes back blank', () => {
    expect(tripMovingLine(trip({ quick: { legs: [{ pax: 2 }], notes: '1 box 12x12x12 @ 30ea' } }))).toBe(
      '2 people + 1 piece · 30 lb',
    )
    expect(tripMovingLine(trip({ quick: { legs: [{ pax: 1 }] } }))).toBe('1 person')
    expect(tripMovingLine(trip({ quick: { cargo_only: true }, payload_summary: 'cargo · N100ZZ' }))).toBe('Cargo')
    expect(tripMovingLine(trip({ payload_summary: 'ground · Example Vans' }))).toBe('Cargo')
    expect(tripMovingLine(trip({ payload_summary: 'standard tooling · N100ZZ' }))).toBe('standard tooling')
    expect(tripMovingLine(trip())).toBe('Not written down yet')
  })
})

describe('tripCarrier', () => {
  it('uses the picked operator once booked', () => {
    const c = tripCarrier(
      trip({
        offers: [
          { id: 'a', state: 'stood_down', operator_name: 'Other Air', tail: 'N1AA', type_name: 'PC-12' },
          { id: 'b', state: 'selected', operator_name: 'Example Air', tail: 'N100ZZ', type_name: 'King Air 90' },
        ],
      }),
    )
    expect(c).toEqual({ operator: 'Example Air', aircraftType: 'King Air 90', tail: 'N100ZZ' })
  })

  it('does not name an operator while quotes are still open', () => {
    const c = tripCarrier(
      trip({
        state: 'offers_out',
        offers: [{ id: 'a', state: 'quoted', operator_name: 'Example Air', tail: 'N100ZZ', type_name: 'PC-12' }],
      }),
    )
    expect(c).toEqual({ operator: null, aircraftType: null, tail: null })
  })

  it('falls back to the award-now details and hides placeholder tails', () => {
    const c = tripCarrier(
      trip({ quick: { operator_name: 'Example Air', aircraft_type: 'TBM 700', tail: 'TBD-1' } }),
    )
    expect(c).toEqual({ operator: 'Example Air', aircraftType: 'TBM 700', tail: null })
  })
})

describe('tripWhen', () => {
  it('keeps ASAP and shows the due time in the delivery airport’s own time', () => {
    const w = tripWhen(
      trip({
        ready_label: 'ASAP',
        promised_delivery: '2026-12-28T07:28:00.000Z',
        eta_chain: [{ est_end: '2026-12-28T07:28:00.000Z', to: { icao: 'KMDW', tz: 'America/Chicago' } }],
      }),
    )
    expect(w.ready).toBe('ASAP')
    expect(w.due).toBe('Due Mon 1:28 AM CST')
  })

  it('turns a scheduled date and pickup time into plain words', () => {
    const w = tripWhen(trip({ ready_label: '2026-12-30', quick: { legs: [{ pickup_time: '14:30' }] } }))
    expect(w.ready).toBe('Wed, Dec 30 · 2:30 PM')
    expect(w.due).toBeNull()
  })

  it('says so when no ready time was written', () => {
    expect(tripWhen(trip({ ready_label: '' })).ready).toBe('Not set')
  })
})

describe('tripStanding', () => {
  it('puts every quoting state on the first step, named in plain words', () => {
    expect(tripStanding('offers_out')).toMatchObject({ index: 0, label: 'Waiting on operators', off: false })
    expect(tripStanding('quoted_hard').index).toBe(0)
  })

  it('walks booked through closed', () => {
    expect(tripStanding('booked').index).toBe(1)
    expect(tripStanding('in_progress').index).toBe(2)
    expect(tripStanding('delivered').index).toBe(3)
    expect(tripStanding('invoiced').index).toBe(4)
    expect(tripStanding('closed').index).toBe(5)
  })

  it('takes lost and cancelled trips off the line', () => {
    expect(tripStanding('lost')).toMatchObject({ index: -1, off: true, label: 'Lost' })
    expect(tripStanding('cancelled').off).toBe(true)
  })
})

describe('tripMoney', () => {
  it('reads an awarded job', () => {
    expect(tripMoney(trip({ quick: { client_price: 6100, vendor_cost: 4200 } }))).toEqual({
      client: 6100,
      operator: 4200,
      margin: 1900,
    })
  })

  it('reads a quoted job from the picked operator and the firm quote', () => {
    const m = tripMoney(
      trip({
        offers: [
          { id: 'a', state: 'stood_down', price_net: 3000 },
          { id: 'b', state: 'selected', price_net: 5000 },
        ],
        hard_quote: { total: 9999, options: [{ offer_id: 'a', client_total: 4000 }, { offer_id: 'b', client_total: 6500 }] },
      }),
    )
    expect(m).toEqual({ client: 6500, operator: 5000, margin: 1500 })
  })

  it('leaves blanks instead of guessing', () => {
    expect(tripMoney(trip({ quick: { client_price: 0, vendor_cost: 0 } }))).toEqual({
      client: null,
      operator: null,
      margin: null,
    })
    expect(moneyWords(null)).toBe('—')
    expect(moneyWords(6100)).toBe('$6,100')
    expect(moneyWords(-250)).toBe('-$250')
  })
})

describe('tripNextStep', () => {
  it('new work: find an operator', () => {
    expect(tripNextStep({ state: 'quoted_estimated' }).primary?.kind).toBe('find_operator')
    expect(tripNextStep({ state: 'draft' }).secondary).toBeNull()
  })

  it('offers out: send first, then add a quote with send-to-more beside it', () => {
    expect(tripNextStep({ state: 'offers_out', offers: [] }).primary).toEqual({
      kind: 'send_offers',
      label: 'Send to operators',
    })
    const waiting = tripNextStep({ state: 'offers_out', offers: [{ state: 'pinged' }] })
    expect(waiting.primary).toEqual({ kind: 'add_quote', label: 'Add a quote' })
    expect(waiting.secondary).toEqual({ kind: 'send_offers', label: 'Send to more operators' })
  })

  it('a quote is in: price it for the client', () => {
    const s = tripNextStep({ state: 'offers_out', offers: [{ state: 'pinged' }, { state: 'quoted', price_net: 4000 }] })
    expect(s.primary?.kind).toBe('price_quotes')
    expect(s.secondary).toBeNull()
  })

  it('firm quote out: approve, with the price beside it', () => {
    const s = tripNextStep({ state: 'quoted_hard', offers: [{ state: 'selected', price_net: 4000 }] })
    expect(s.primary?.kind).toBe('approve')
    expect(s.secondary?.kind).toBe('price_quotes')
    expect(tripNextStep({ state: 'quoted_hard', offers: [{ state: 'quoted', price_net: null }] }).primary?.kind).toBe(
      'price_quotes',
    )
  })

  it('booked: send the paperwork first, then start tracking', () => {
    const fresh = tripNextStep({ state: 'booked', events: [], loadingOk: true })
    expect(fresh.primary).toEqual({ kind: 'send_paperwork', label: 'Send invoice and ETA sheet' })
    expect(fresh.secondary?.kind).toBe('start_tracking')

    const half = tripNextStep({ state: 'booked', events: [{ kind: 'invoice_emailed' }], loadingOk: true })
    expect(half.primary?.kind).toBe('start_tracking')
    expect(half.secondary).toEqual({ kind: 'send_paperwork', label: 'Send ETA sheet' })

    const done = tripNextStep({
      state: 'booked',
      events: [{ kind: 'invoice_emailed' }, { kind: 'eta_sheet_sent' }],
      loadingOk: true,
    })
    expect(done.primary?.kind).toBe('start_tracking')
    expect(done.secondary).toBeNull()
  })

  it('booked with a heavy piece and no plan: plan the loading before anything else', () => {
    const s = tripNextStep({ state: 'booked', events: [], loadingOk: false })
    expect(s.primary?.kind).toBe('plan_loading')
    expect(s.secondary?.kind).toBe('send_paperwork')
  })

  it('booked ground job on hold: never offers to send', () => {
    const s = tripNextStep({ state: 'booked', events: [], loadingOk: true, sendsHeld: true })
    expect(s.primary?.kind).toBe('start_tracking')
    expect(s.secondary).toBeNull()
    expect(tripNextStep({ state: 'booked', loadingOk: false, sendsHeld: true }).secondary).toBeNull()
  })

  it('in the air: mark delivered, with live tracking beside it', () => {
    const s = tripNextStep({ state: 'in_progress' })
    expect(s.primary?.kind).toBe('mark_delivered')
    expect(s.secondary?.kind).toBe('open_tracking')
  })

  it('after it lands: invoice, then close', () => {
    // A draft on the trip is not a sent invoice: sending is still the next step.
    for (const invoice of [null, { id: 'x' }]) {
      const next = tripNextStep({ state: 'delivered', invoice })
      expect(next.primary).toEqual({ kind: 'send_paperwork', label: 'Send invoice' })
      expect(next.secondary?.kind).toBe('mark_invoiced')
    }
    expect(tripNextStep({ state: 'delivered', events: [{ kind: 'invoice_emailed' }] }).primary?.kind).toBe('mark_invoiced')
    expect(tripNextStep({ state: 'invoiced' }).primary?.kind).toBe('close')
  })

  it('finished trips have no next step', () => {
    for (const state of ['closed', 'cancelled', 'lost'] as const) {
      expect(tripNextStep({ state })).toEqual({ primary: null, secondary: null })
    }
  })
})

describe('operatorsAskedLine', () => {
  it('says who has been asked and who answered', () => {
    expect(operatorsAskedLine([])).toBe('Nobody asked yet')
    expect(operatorsAskedLine([{ state: 'pinged' }, { state: 'pinged' }])).toBe('2 asked')
    expect(
      operatorsAskedLine([{ state: 'pinged' }, { state: 'quoted' }, { state: 'available' }, { state: 'unavailable' }]),
    ).toBe('4 asked · 1 quoted · 1 said yes · 1 unavailable')
  })
})

describe('folded section lines', () => {
  it('counts client messages nobody has answered', () => {
    expect(clientMessagesWaiting([{ role: 'onfly' }, { role: 'client' }, { role: 'client' }])).toBe(2)
    expect(clientMessagesWaiting([{ role: 'client' }, { role: 'onfly' }])).toBe(0)
    expect(clientMessagesWaiting(undefined)).toBe(0)
  })

  it('counts crew texts since dispatch last wrote', () => {
    expect(
      threadMessagesWaiting([
        { from: 'OnFly Dispatch', channel: 'sms' },
        { from: 'Sam (pilot)', channel: 'sms' },
      ]),
    ).toBe(1)
    expect(threadMessagesWaiting([{ from: 'Sam (pilot)', channel: 'sms' }, { from: 'Jo', channel: 'web' }])).toBe(0)
  })

  it('flags new messages and stays quiet otherwise', () => {
    expect(messagesLine({ chat: [{ role: 'client' }], thread: [] })).toEqual({ summary: '1 new', flag: '1 new' })
    expect(messagesLine({ chat: [{ role: 'client' }, { role: 'onfly' }] })).toEqual({ summary: '2 messages', flag: null })
    expect(messagesLine({})).toEqual({ summary: 'No messages yet', flag: null })
  })

  it('flags a delivered trip with no proof of delivery', () => {
    expect(documentsLine({ state: 'delivered', documents: 2, proofs: 0 })).toEqual({
      summary: '2 files · no proof of delivery',
      flag: 'Proof of delivery missing',
    })
    expect(documentsLine({ state: 'delivered', documents: 3, proofs: 1 }).flag).toBeNull()
    expect(documentsLine({ state: 'booked', documents: 1, proofs: 0 })).toEqual({ summary: '1 file', flag: null })
  })

  it('flags a heavy piece that still needs a plan', () => {
    expect(loadingLine({ required: false, ok: true, heaviest: { lb: 90 }, missing: [] }).flag).toBeNull()
    expect(loadingLine({ required: true, ok: false, heaviest: { lb: 400 }, missing: ['pickup', 'drop'] })).toEqual({
      summary: '400 lb piece · both ends still to plan',
      flag: 'Needed before it goes out',
    })
    expect(loadingLine({ required: true, ok: false, heaviest: { lb: 400 }, missing: ['drop'] }).summary).toBe(
      '400 lb piece · drop-off still to plan',
    )
    expect(loadingLine({ required: true, ok: true, heaviest: { lb: 400 }, missing: [] }).summary).toBe(
      '400 lb piece · both ends planned',
    )
  })

  it('writes counts in words', () => {
    expect(countWords(0, 'note', 'notes', 'None yet')).toBe('None yet')
    expect(countWords(1, 'note', 'notes', 'None yet')).toBe('1 note')
    expect(countWords(3, 'note', 'notes', 'None yet')).toBe('3 notes')
  })
})
