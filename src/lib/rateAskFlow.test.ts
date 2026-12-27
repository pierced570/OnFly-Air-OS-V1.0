import { beforeEach, describe, expect, it } from 'vitest'
import { clearMockCommsLog, getMockCommsLog } from '@/adapters/comms'
import { getMockSentEmails } from '@/adapters/email'
import { rateAskDeskRows } from '@/domain/rateAsk'
import type { DeskOperatorHit } from '@/lib/deskOperatorSearch'
import {
  RateAskTermsError,
  awardRateAsk,
  markRateAskCopied,
  prepareRateAsks,
  rateAskMessage,
  sendRateAsk,
  setRateAskContact,
} from '@/lib/rateAskFlow'
import { answerRateAsk, loadRateAskView } from '@/lib/rateAskOperator'
import {
  __resetRateAsksForTests,
  getRateAsk,
  listRateAsksForTrip,
} from '@/lib/rateAskStore'
import {
  __resetTripsForTests,
  createTripFromCandidates,
  getTrip,
} from '@/lib/tripStore'

const TERMS = {
  route: 'KCAK → KHPN',
  distance_nm: 350,
  flight_min: 95,
  aircraft_class: 'Twin turboprop',
  when_label: 'ASAP',
  rate: 4800,
}

function operator(name: string, n: number, patch: Partial<DeskOperatorHit> = {}): DeskOperatorHit {
  return {
    operator_id: `00000000-0000-4000-8000-00000000000${n}`,
    name,
    base_icao: 'KCAK',
    contact_email: `ops${n}@operator.test`,
    contact_cell: `+1330555010${n}`,
    quote_link_channel: 'sms',
    aircraft_id: null,
    tail: null,
    type_name: null,
    ...patch,
  }
}

const ALDER = operator('Alder Air', 1)
const BIRCH = operator('Birch Aviation', 2)
const CEDAR = operator('Cedar Charter', 3)

/** A trip that has not gone out to any operator yet. */
function draftTrip() {
  return createTripFromCandidates({
    lane: 'KCAK→KHPN',
    payload_summary: 'cargo',
    ready_label: 'ASAP',
    candidates: [],
    payload_kind: 'cargo',
    client_name: 'Secret Client',
  })
}

function tokenFor(tripId: string, name: string): string {
  return getTrip(tripId)!.offers.find((o) => o.operator_name === name)!.magic_token
}
function offerFor(tripId: string, name: string) {
  return getTrip(tripId)!.offers.find((o) => o.operator_name === name)!
}

describe('rate ask flow', () => {
  beforeEach(() => {
    __resetTripsForTests()
    __resetRateAsksForTests()
    clearMockCommsLog()
  })

  it('prepares a trip offer per operator and sends nothing', async () => {
    const trip = draftTrip()
    const emailsBefore = getMockSentEmails().length
    const made = await prepareRateAsks(trip.id, [ALDER, BIRCH], TERMS)

    expect(made).toHaveLength(2)
    const after = getTrip(trip.id)!
    expect(after.state).toBe('offers_out')
    expect(after.offers.map((o) => o.operator_name).sort()).toEqual(['Alder Air', 'Birch Aviation'])
    expect(after.offers.every((o) => o.state === 'pinged')).toBe(true)
    expect(after.offers.every((o) => !o.notified_at)).toBe(true)
    expect(listRateAsksForTrip(trip.id).every((r) => r.rate === 4800 && r.sent_at === null)).toBe(true)

    // Nothing left the building.
    expect(getMockCommsLog()).toHaveLength(0)
    expect(getMockSentEmails()).toHaveLength(emailsBefore)
  })

  it('rejects incomplete terms and names the fields', async () => {
    const trip = draftTrip()
    const stateBefore = getTrip(trip.id)!.state
    await expect(prepareRateAsks(trip.id, [ALDER], { ...TERMS, rate: 0 })).rejects.toBeInstanceOf(
      RateAskTermsError,
    )
    await expect(prepareRateAsks(trip.id, [], TERMS)).rejects.toThrow('Pick at least one operator')
    expect(getTrip(trip.id)!.offers).toHaveLength(0)
    // A refused ask leaves the trip exactly where it was.
    expect(getTrip(trip.id)!.state).toBe(stateBefore)
  })

  it('does not ask the same operator twice', async () => {
    const trip = draftTrip()
    await prepareRateAsks(trip.id, [ALDER, { ...ALDER, name: 'ALDER  AIR' }], TERMS)
    expect(getTrip(trip.id)!.offers).toHaveLength(1)
    // Preparing again re-prices the open ask instead of adding a second offer.
    await prepareRateAsks(trip.id, [ALDER], { ...TERMS, rate: 5000 })
    expect(getTrip(trip.id)!.offers).toHaveLength(1)
    expect(getRateAsk(offerFor(trip.id, 'Alder Air').id)?.rate).toBe(5000)
  })

  it('sends only when the dispatcher taps send, through the adapters', async () => {
    const trip = draftTrip()
    await prepareRateAsks(trip.id, [ALDER, BIRCH], TERMS)
    const alder = offerFor(trip.id, 'Alder Air')
    const emailsBefore = getMockSentEmails().length

    const sms = await sendRateAsk(trip.id, alder.id, 'sms')
    expect(sms).toEqual({ ok: true })
    const log = getMockCommsLog()
    expect(log).toHaveLength(1)
    expect(log[0]).toMatchObject({ channel: 'sms', to: ALDER.contact_cell })
    expect(log[0]!.body).toContain(`/ask/${alder.magic_token}`)
    expect(log[0]!.body).toContain('$4,800')
    expect(log[0]!.body.toLowerCase()).toContain('trip offer')
    expect(log[0]!.body.toLowerCase()).not.toContain('bid')

    const mail = await sendRateAsk(trip.id, alder.id, 'email')
    expect(mail).toEqual({ ok: true })
    const sent = getMockSentEmails().slice(emailsBefore)
    expect(sent).toHaveLength(1)
    expect(sent[0]).toMatchObject({ to: ALDER.contact_email })
    expect(`${sent[0]!.subject} ${sent[0]!.text}`.toLowerCase()).not.toContain('bid')

    const record = getRateAsk(alder.id)!
    expect(record.sent_via).toEqual(['sms', 'email'])
    expect(record.sent_at).toBeTruthy()
    expect(offerFor(trip.id, 'Alder Air').notified_at).toBeTruthy()

    // The other operator was not contacted.
    expect(getRateAsk(offerFor(trip.id, 'Birch Aviation').id)?.sent_at).toBeNull()
    expect(JSON.stringify(log)).not.toContain(BIRCH.contact_cell)
  })

  it('will not send without somewhere to send it, and records a copy', async () => {
    const trip = draftTrip()
    await prepareRateAsks(trip.id, [operator('Cedar Charter', 3, { contact_cell: '', contact_email: '' })], TERMS)
    const cedar = offerFor(trip.id, 'Cedar Charter')
    expect(await sendRateAsk(trip.id, cedar.id, 'sms')).toMatchObject({ ok: false })
    expect(await sendRateAsk(trip.id, cedar.id, 'email')).toMatchObject({ ok: false })
    expect(getMockCommsLog()).toHaveLength(0)

    await markRateAskCopied(trip.id, cedar.id)
    expect(getRateAsk(cedar.id)?.sent_via).toEqual(['copied'])
    // Copying is not the app notifying anyone.
    expect(offerFor(trip.id, 'Cedar Charter').notified_at).toBeFalsy()

    setRateAskContact(trip.id, cedar.id, { contact_cell: ' +13305550199 ' })
    expect(await sendRateAsk(trip.id, cedar.id, 'sms')).toEqual({ ok: true })
    expect(getMockCommsLog()[0]).toMatchObject({ to: '+13305550199' })
  })

  it('shows the operator one screen of facts and nothing about anyone else', async () => {
    const trip = draftTrip()
    await prepareRateAsks(trip.id, [ALDER], TERMS)
    await prepareRateAsks(trip.id, [BIRCH], { ...TERMS, rate: 5300 })
    const view = await loadRateAskView(tokenFor(trip.id, 'Alder Air'))
    expect(view).toMatchObject({
      status: 'open',
      route: 'KCAK → KHPN',
      distance_nm: 350,
      flight_min: 95,
      aircraft_class: 'Twin turboprop',
      when_label: 'ASAP',
      rate: 4800,
    })
    const json = JSON.stringify(view)
    expect(json).not.toContain('Birch')
    expect(json).not.toContain('5300')
    expect(json).not.toContain('Secret Client')
    expect(json).not.toContain(tokenFor(trip.id, 'Birch Aviation'))

    expect(await loadRateAskView('not-a-token')).toBeNull()
    const message = rateAskMessage(getRateAsk(offerFor(trip.id, 'Alder Air').id)!, 'tok')
    expect(`${message.sms} ${message.email.text}`).not.toContain('Birch')
  })

  it('takes a yes with tail and time to pickup, and a no', async () => {
    const trip = draftTrip()
    await prepareRateAsks(trip.id, [ALDER, BIRCH], TERMS)

    const yes = await answerRateAsk(tokenFor(trip.id, 'Alder Air'), {
      available: true,
      tail: ' n123ab ',
      position_min: 60,
    })
    expect(yes.ok).toBe(true)
    if (yes.ok) {
      expect(yes.view).toMatchObject({ status: 'yes', answer_tail: 'N123AB', answer_position_min: 60 })
    }
    expect(offerFor(trip.id, 'Alder Air')).toMatchObject({
      state: 'quoted',
      price_net: 4800,
      tail: 'N123AB',
      time_to_position_min: 60,
      type_name: 'Twin turboprop',
    })

    const no = await answerRateAsk(tokenFor(trip.id, 'Birch Aviation'), { available: false })
    expect(no.ok).toBe(true)
    expect(offerFor(trip.id, 'Birch Aviation')).toMatchObject({ state: 'unavailable', price_net: null })

    // One answer per link.
    const again = await answerRateAsk(tokenFor(trip.id, 'Alder Air'), { available: false })
    expect(again.ok).toBe(false)
    expect(offerFor(trip.id, 'Alder Air').state).toBe('quoted')

    const rows = rateAskDeskRows(getTrip(trip.id)!, listRateAsksForTrip(trip.id))
    expect(rows.map((r) => [r.operator_name, r.status, r.can_award])).toEqual([
      ['Alder Air', 'yes', true],
      ['Birch Aviation', 'no', false],
    ])
  })

  it('accepts a yes with neither optional field and rejects a bad tail', async () => {
    const trip = draftTrip()
    await prepareRateAsks(trip.id, [ALDER, BIRCH], TERMS)
    const bad = await answerRateAsk(tokenFor(trip.id, 'Alder Air'), { available: true, tail: '!!' })
    expect(bad.ok).toBe(false)
    if (!bad.ok) expect(bad.errors?.tail).toBeTruthy()
    expect(offerFor(trip.id, 'Alder Air').state).toBe('pinged')

    const ok = await answerRateAsk(tokenFor(trip.id, 'Alder Air'), { available: true })
    expect(ok.ok).toBe(true)
    expect(offerFor(trip.id, 'Alder Air')).toMatchObject({ state: 'quoted', price_net: 4800 })
  })

  it('awards a yes with the normal accept flow and covers everyone else', async () => {
    const trip = draftTrip()
    await prepareRateAsks(trip.id, [ALDER, BIRCH, CEDAR], TERMS)
    await answerRateAsk(tokenFor(trip.id, 'Alder Air'), { available: true, tail: 'N123AB', position_min: 60 })
    await answerRateAsk(tokenFor(trip.id, 'Birch Aviation'), { available: true })
    // Cedar never answers.

    // Only a yes can be awarded.
    await expect(awardRateAsk(trip.id, offerFor(trip.id, 'Cedar Charter').id)).rejects.toThrow(
      'Only an operator who said yes can be awarded',
    )

    const booked = await awardRateAsk(trip.id, offerFor(trip.id, 'Alder Air').id)
    expect(booked.state).toBe('booked')
    expect(offerFor(trip.id, 'Alder Air').state).toBe('selected')
    expect(offerFor(trip.id, 'Birch Aviation').state).toBe('stood_down')
    expect(offerFor(trip.id, 'Cedar Charter').state).toBe('stood_down')

    expect((await loadRateAskView(tokenFor(trip.id, 'Alder Air')))?.status).toBe('won')
    expect((await loadRateAskView(tokenFor(trip.id, 'Birch Aviation')))?.status).toBe('covered')
    expect((await loadRateAskView(tokenFor(trip.id, 'Cedar Charter')))?.status).toBe('covered')

    // A covered link can no longer be answered, and the trip cannot be awarded twice.
    expect((await answerRateAsk(tokenFor(trip.id, 'Cedar Charter'), { available: true })).ok).toBe(false)
    await expect(awardRateAsk(trip.id, offerFor(trip.id, 'Birch Aviation').id)).rejects.toThrow()
    await expect(prepareRateAsks(trip.id, [operator('Dogwood Air', 4)], TERMS)).rejects.toThrow(
      'This trip is already booked or closed',
    )
  })
})
