import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { AirportSelect } from '@/components/AirportSelect'
import { VanOptions } from '@/components/ground/VanOptions'
import {
  AircraftTailFleetSelect,
  AircraftTypeFleetSelect,
} from '@/components/AircraftFleetSelects'
import { HrsMinsInput } from '@/components/HrsMinsInput'
import { JobKeepLine, useJobPrice } from '@/components/JobKeepLine'
import { NumericDraftInput } from '@/components/NumericDraftInput'
import { OperatorSelect } from '@/components/OperatorSelect'
import { PortalStopPicker } from '@/components/PortalStopPicker'
import {
  formatLooseDurationMinutes,
  parseLooseDurationMinutes,
} from '@/domain/quickDispatchChain'
import {
  emptyPortalStop,
  type PortalStopLocation,
} from '@/domain/portalStopLocation'
import {
  isAssignableAircraftTail,
  normalizeAircraftTail,
} from '@/domain/aircraftTail'
import { finderHref } from '@/domain/networkHub'
import {
  SERVICE_TYPES,
  SERVICE_TYPE_LABEL,
  SERVICE_VENDOR_LABEL,
  cargoPieceForFit,
  emptyCargoRow,
  newJobPrefillFromNotes,
  newJobPrefillFromRequest,
  notesWithCargoRow,
  type CargoRow,
  type NewJobPrefill,
  type ServiceType,
} from '@/domain/newJob'
import { FitStrip } from '@/components/aircraft/FitStrip'
import {
  addClient,
  addClientContact,
  getClient,
  listAlwaysInvoiceEmails,
  listClients,
  recordPoUsed,
  subscribeClients,
  type ClientProfile,
} from '@/lib/clientStore'
import { formatInvoicePoHint, tripRefLabel } from '@/domain/invoicePoHint'
import { unifyAircraftType } from '@/lib/aircraftTypeCatalog'
import { listFinancials, subscribeFinancials } from '@/lib/financialsStore'
import { clientLastPoHint } from '@/lib/resolveClientLastPo'
import {
  createInvoiceForTrip,
  createQuickDispatchTrip,
  flushPersistTrip,
} from '@/lib/tripStore'
import {
  getReferral,
  listActiveReferrals,
  subscribeReferrals,
} from '@/lib/referralStore'
import { centsToUsd, referralEarnedCents, referrerTerms } from '@/domain/referrals'
import { looksLikeEmail, type LogSource } from '@/domain/allTimeInfo'
import {
  ensureDeskOperatorsLoaded,
  type DeskOperatorHit,
} from '@/lib/deskOperatorSearch'
import { offerContactProblem, requestQuotesForNewJob } from '@/lib/newJobFlow'
import {
  attachRequestTripLink,
  getRequest,
  updateRequestStatus,
} from '@/lib/requestStore'
import { parseNotesToDeskDraft } from '@/lib/scratchDeskFlow'
import {
  clearScratchPad,
  getScratchPad,
  setScratchPadBody,
  subscribeScratchPad,
} from '@/lib/scratchPadStore'

type Leg = {
  id: string
  origin_icao: string
  dest_icao: string
  date: string
  pax: number
  /** HH:mm. Scheduled trips — replaces repo duration. */
  pickup_time: string
  repo_time: string
  live_leg_time: string
}

function newLeg(): Leg {
  return {
    id: crypto.randomUUID(),
    origin_icao: '',
    dest_icao: '',
    date: '',
    pax: 0,
    pickup_time: '',
    repo_time: '',
    live_leg_time: '',
  }
}

const input =
  'mt-1 w-full rounded-md border border-border bg-ink px-3 py-2.5 text-sm text-cream outline-none focus:border-gold placeholder:text-muted'
const label = 'block text-xs font-medium uppercase tracking-wider text-muted'
const seg = (on: boolean) =>
  [
    'flex-1 rounded-md px-3 py-2 text-sm font-medium',
    on ? 'bg-gold text-ink' : 'bg-surface-2 text-muted',
  ].join(' ')

type CoverMode = 'award' | 'quotes'

export default function QuickDispatchPage({
  embedded = false,
}: {
  /** When true (Dispatch center tool chrome), keep CTA in-flow instead of viewport-fixed. */
  embedded?: boolean
} = {}) {
  const nav = useNavigate()
  const [params] = useSearchParams()
  const clients = useSyncExternalStore(subscribeClients, listClients, listClients)
  const pad = useSyncExternalStore(subscribeScratchPad, getScratchPad, getScratchPad)
  /** Trip request this job answers (`?request=`), if it is still in the queue. */
  const requestId = params.get('request')
  const request = requestId ? getRequest(requestId) : undefined
  const referrers = useSyncExternalStore(
    subscribeReferrals,
    listActiveReferrals,
    listActiveReferrals,
  )

  const [clientId, setClientId] = useState('')
  const [showNew, setShowNew] = useState(false)
  const [newName, setNewName] = useState('')
  const [newInvoice, setNewInvoice] = useState('')
  const [newContactName, setNewContactName] = useState('')
  const [newContactEmail, setNewContactEmail] = useState('')

  const [po, setPo] = useState('')
  const [timing, setTiming] = useState<'asap' | 'scheduled'>('asap')
  const [roundtrip, setRoundtrip] = useState(false)
  const [serviceType, setServiceType] = useState<ServiceType>('air_cargo')
  const ground = serviceType === 'ground'
  const cargoOnly = serviceType !== 'air_pax'
  /** The fork: award to an operator now, or send trip offers and wait for quotes. */
  const [coverMode, setCoverMode] = useState<CoverMode>('award')
  const mode: CoverMode = ground ? 'award' : coverMode
  const [askOperators, setAskOperators] = useState<DeskOperatorHit[]>([])
  const [askDraft, setAskDraft] = useState('')
  /** Operators whose email is being typed — keep the box while it fills in. */
  const [askEditing, setAskEditing] = useState<string[]>([])
  const [parsing, setParsing] = useState(false)
  const [notesUsed, setNotesUsed] = useState(false)
  const [legs, setLegs] = useState<Leg[]>([newLeg()])

  const [operator, setOperator] = useState('')
  const [operatorId, setOperatorId] = useState<string | null>(null)
  const [aircraftType, setAircraftType] = useState('')
  const [tail, setTail] = useState('')
  const [vendorCost, setVendorCost] = useState('')

  const [addSecondOp, setAddSecondOp] = useState(false)
  const [operator2, setOperator2] = useState('')
  const [operator2Id, setOperator2Id] = useState<string | null>(null)
  const [aircraftType2, setAircraftType2] = useState('')
  const [tail2, setTail2] = useState('')
  const [vendorCost2, setVendorCost2] = useState('')
  const [fliesFromLeg, setFliesFromLeg] = useState(2)

  useEffect(() => {
    void ensureDeskOperatorsLoaded()
  }, [])

  const [clientPrice, setClientPrice] = useState('')
  const [sendInvoice, setSendInvoice] = useState(true)
  const [referredById, setReferredById] = useState('')
  const [notes, setNotes] = useState('')
  /** Optional "What are we moving?" row — saved as the first line of the notes. */
  const [cargoRow, setCargoRow] = useState<CargoRow>(emptyCargoRow)
  const [pickupStop, setPickupStop] = useState<PortalStopLocation>(() =>
    emptyPortalStop(),
  )
  const [dropoffStop, setDropoffStop] = useState<PortalStopLocation>(() =>
    emptyPortalStop(),
  )
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const client: ClientProfile | undefined = clientId
    ? getClient(clientId)
    : undefined

  // The old sheet can arrive after the client was picked: the next PO follows it.
  const sheetRows = useSyncExternalStore(subscribeFinancials, listFinancials)
  const poHint = useMemo(
    () => (clientId ? clientLastPoHint(clientId) : null),
    // Recompute when the client, the directory or the old sheet changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- read through the stores
    [clientId, clients, sheetRows, client?.last_po, client?.profile.last_po_trip_ref],
  )
  const lastPoHint = poHint?.lastPo ?? null
  const suggestedPo = poHint?.suggestedPo ?? '00001'

  const combinedVendorCost = useMemo(() => {
    const a = Number(vendorCost) || 0
    const b = addSecondOp ? Number(vendorCost2) || 0 : 0
    return Math.round((a + b) * 100) / 100
  }, [vendorCost, vendorCost2, addSecondOp])

  const job = useJobPrice({
    price: clientPrice,
    cost: combinedVendorCost,
    aircraft: [
      { type: aircraftType, tail },
      ...(addSecondOp ? [{ type: aircraftType2, tail: tail2 }] : []),
    ],
    payload: serviceType === 'air_pax' ? 'pax' : 'cargo',
    route: legs.flatMap((l) => [l.origin_icao, l.dest_icao]).filter(Boolean).join(' → ') || null,
    ground,
  })

  const selectedReferrer = referredById ? getReferral(referredById) : undefined
  /** About what this job would earn the referrer (Award now). The investor's fee is not known yet. */
  const previewShareCents =
    selectedReferrer && mode === 'award' && job != null
      ? referralEarnedCents({
          share_mode: selectedReferrer.share_mode,
          share_value: selectedReferrer.share_value,
          margin_cents: job.keep_cents,
        })
      : null

  /**
   * Where this job came from, for All Time Info: a portal request, an email
   * pasted into the notes box, or the phone / typed straight in.
   */
  const requestSource: Exclude<LogSource, ''> =
    request?.source === 'portal'
      ? 'portal'
      : notesUsed && looksLikeEmail(pad.body)
        ? 'email'
        : 'new_job'
  /** When the request was first written down, when it came in before this form. */
  const requestReceivedAt = request?.created_at ?? null

  function selectClient(id: string) {
    setClientId(id)
    const c = getClient(id)
    if (!c) return
    // Sync prior-PO history for the placeholder / "Use ####" chip, but do not
    // auto-fill the input — that +1's past what the desk typed.
    clientLastPoHint(id, { sync: true })
    setPo('')
  }

  /** Fill the form from a trip request or parsed call notes. */
  function applyPrefill(pre: NewJobPrefill, contactEmail?: string) {
    setServiceType(pre.service_type)
    setTiming(pre.timing)
    setRoundtrip(pre.roundtrip)
    if (pre.legs.length) {
      setLegs(
        pre.legs.map((l) => ({
          ...newLeg(),
          origin_icao: l.origin_icao,
          dest_icao: l.dest_icao,
          date: l.date,
          pax: l.pax,
          pickup_time: l.pickup_time,
        })),
      )
    }
    if (pre.notes) setNotes(pre.notes)
    const wanted = pre.client_name.toLowerCase()
    const match =
      (pre.client_id ? getClient(pre.client_id) : undefined) ??
      (wanted
        ? listClients().find((c) => c.name.trim().toLowerCase() === wanted)
        : undefined)
    if (match) {
      selectClient(match.id)
    } else if (pre.client_name) {
      // Not in the directory yet — one tap to save it.
      setShowNew(true)
      setNewName(pre.client_name)
      if (contactEmail) setNewContactEmail(contactEmail)
    }
    if (pre.po) setPo(pre.po)
  }

  useEffect(() => {
    if (request) applyPrefill(newJobPrefillFromRequest(request), request.email)
    // Refill only when a different request is opened.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on request id
  }, [request?.id])

  async function fillFromNotes() {
    const body = pad.body.trim()
    if (!body) return
    setError(null)
    setParsing(true)
    try {
      const { draft } = await parseNotesToDeskDraft(body)
      applyPrefill(newJobPrefillFromNotes(draft))
      setNotesUsed(true)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not read the notes')
    } finally {
      setParsing(false)
    }
  }

  /** Common checks for both ways forward. */
  function tripInfoError(): string | null {
    if (!client) return 'Select or create a client'
    for (const [i, leg] of legs.entries()) {
      if (!leg.origin_icao.trim() || !leg.dest_icao.trim()) {
        return `Leg ${i + 1}: origin and destination required`
      }
      if (timing === 'scheduled' && !leg.date) {
        return `Leg ${i + 1}: date required for scheduled`
      }
    }
    return null
  }

  /** The job is on a trip now — take its request off the queue. */
  function closeRequest(tripId: string) {
    if (request) {
      attachRequestTripLink(request.id, { tripId })
      updateRequestStatus(request.id, 'quoted')
    }
    if (notesUsed) clearScratchPad()
  }

  /** Request quotes — create the trip, send trip offers, land on Trip offers. */
  async function requestQuotes() {
    setError(null)
    setBusy(true)
    try {
      const bad = tripInfoError()
      if (bad || !client) {
        setError(bad ?? 'Select or create a client')
        return
      }
      if (!askOperators.length) {
        setError('Pick at least one operator to ask')
        return
      }
      const unreachable = askOperators
        .map((o) => offerContactProblem(o))
        .find(Boolean)
      if (unreachable) {
        setError(unreachable)
        return
      }
      const trip = await requestQuotesForNewJob({
        client_id: client.id,
        client_name: client.name,
        service_type: serviceType,
        timing,
        roundtrip,
        legs: legs.map((l) => ({
          origin_icao: l.origin_icao,
          dest_icao: l.dest_icao,
          date: l.date,
          pax: cargoOnly ? 0 : l.pax,
          pickup_time: l.pickup_time.trim(),
        })),
        notes: ground ? notes : notesWithCargoRow(notes, cargoRow),
        po: po.trim(),
        request_id: request?.id ?? null,
        operators: askOperators,
        referral: selectedReferrer
          ? {
              id: selectedReferrer.id,
              name: selectedReferrer.name,
              percent:
                selectedReferrer.share_mode === 'percent_margin'
                  ? selectedReferrer.share_value
                  : null,
            }
          : null,
        request_source: requestSource,
        request_received_at: requestReceivedAt,
      })
      if (po.trim()) recordPoUsed(client.id, po.trim(), { tripRef: tripRefLabel(trip) })
      closeRequest(trip.id)
      await flushPersistTrip(trip.id)
      nav(`/dispatch?drawer=offers&focus=${encodeURIComponent(trip.id)}`)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not send the trip offers')
    } finally {
      setBusy(false)
    }
  }

  async function dispatchNow() {
    setError(null)
    setBusy(true)
    try {
      const bad = tripInfoError()
      if (bad || !client) {
        setError(bad ?? 'Select or create a client')
        return
      }
      if (!operator.trim()) {
        setError(`${SERVICE_VENDOR_LABEL[serviceType]} required`)
        return
      }
      if (!ground && !isAssignableAircraftTail(tail)) {
        setError('Real tail number required (not TBD) — needed for live tracking')
        return
      }
      if (addSecondOp && !ground) {
        if (!operator2.trim()) {
          setError('Second operator name required')
          return
        }
        if (!isAssignableAircraftTail(tail2)) {
          setError('Second operator needs a real tail number (not TBD)')
          return
        }
      }

      const poTyped = po.trim()
      const poFinal = poTyped || suggestedPo
      // Recipients are picked on Approved, right before anything sends.
      const invoiceEmail =
        listAlwaysInvoiceEmails(client.id)[0] ||
        client.invoice_email ||
        client.email ||
        ''

      if (sendInvoice) {
        if (!(Number(clientPrice) > 0)) {
          setError('Client price required to prepare the invoice draft')
          return
        }
        if (!poTyped) {
          setError(
            `Enter the PO # exactly as it should appear on the invoice (suggestion ${suggestedPo} is only a placeholder).`,
          )
          return
        }
      }

      const trip = createQuickDispatchTrip({
        client_id: client.id,
        client_name: client.name,
        service_type: serviceType,
        request_id: request?.id ?? null,
        po: poFinal,
        timing,
        roundtrip,
        cargo_only: cargoOnly,
        operator_name: operator.trim(),
        aircraft_type: ground
          ? ''
          : unifyAircraftType(aircraftType) || aircraftType.trim(),
        tail: ground ? '' : normalizeAircraftTail(tail),
        vendor_cost: combinedVendorCost,
        client_price: Number(clientPrice) || 0,
        pay_terms: client.pay_terms || 'Net 30',
        invoice_email: invoiceEmail.trim(),
        cc_emails: [],
        eta_emails: [],
        send_invoice: sendInvoice,
        referred_by: selectedReferrer?.name ?? '',
        referral_id: selectedReferrer?.id ?? null,
        referral_share_amount: null,
        request_source: requestSource,
        request_received_at: requestReceivedAt,
        notes: ground ? notes.trim() : notesWithCargoRow(notes, cargoRow),
        operator2: addSecondOp && !ground
          ? {
              operator_name: operator2.trim(),
              aircraft_type:
                unifyAircraftType(aircraftType2) || aircraftType2.trim(),
              tail: normalizeAircraftTail(tail2),
              cost: Number(vendorCost2) || 0,
            }
          : null,
        flies_from_leg: addSecondOp && !ground
          ? Math.min(Math.max(fliesFromLeg, 2), Math.max(legs.length, 2))
          : null,
        pickup_stop: {
          ...pickupStop,
          icao: legs[0]?.origin_icao.trim().toUpperCase() || pickupStop.icao,
        },
        dropoff_stop: {
          ...dropoffStop,
          icao:
            legs[legs.length - 1]?.dest_icao.trim().toUpperCase() ||
            dropoffStop.icao,
        },
        legs: legs.map((l) => ({
          origin_icao: l.origin_icao.trim().toUpperCase(),
          dest_icao: l.dest_icao.trim().toUpperCase(),
          date: l.date,
          pax: cargoOnly ? 0 : l.pax,
          pickup_time: timing === 'scheduled' ? l.pickup_time.trim() : '',
          repo_time: timing === 'scheduled' || ground ? '' : l.repo_time.trim(),
          live_leg_time: ground ? '' : l.live_leg_time.trim(),
        })),
      })

      recordPoUsed(client.id, poFinal, { tripRef: tripRefLabel(trip) })
      closeRequest(trip.id)

      // Persist quick.tail + synthetic selected offer BEFORE any portal magic
      // link / ETA email — otherwise guest hydrate shows Tail Pending.
      await flushPersistTrip(trip.id)

      const { listInvoiceEmails } = await import('@/lib/clientStore')
      const invoiceToList = invoiceEmail.trim()
        ? [invoiceEmail.trim()]
        : listInvoiceEmails(client.id)

      // Draft invoice only — never email AP from QD submit. Desk reviews
      // recipients on Approved and sends explicitly.
      let invoiceDraftFailed = false
      if (sendInvoice && Number(clientPrice) > 0) {
        try {
          const drafted = await createInvoiceForTrip(trip.id, {
            skipEmail: true,
            to: invoiceToList,
            cc: [],
            poNumber: poFinal,
          })
          invoiceDraftFailed = !drafted
        } catch (e) {
          invoiceDraftFailed = true
          console.warn('[quick-dispatch] invoice draft failed', e)
        }
      }

      // Manifest + checkpoints only — ETA sheet never auto-blasts.
      const { runOnBookedAutomations } = await import('@/lib/onBooked')
      await runOnBookedAutomations(trip.id)

      await flushPersistTrip(trip.id)

      // Hold on Approved so desk reviews invoice + ETA recipients before send
      // / live tracking. Do not auto-transition to in_progress.
      const { setDeskFlash } = await import('@/lib/deskFlash')
      if (invoiceDraftFailed) {
        setDeskFlash({
          kind: 'invoice_failed',
          tripId: trip.id,
          po: poFinal,
          message:
            'Trip is booked, but the QuickBooks invoice draft did not create. Send from Approved to retry.',
        })
      } else {
        setDeskFlash({
          kind: 'dispatch_complete',
          tripId: trip.id,
          po: poFinal,
          invoicePending: false,
        })
      }

      nav(
        `/dispatch?drawer=approved&focus=${encodeURIComponent(trip.id)}&notice=dispatch_complete`,
      )
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Dispatch failed')
    } finally {
      setBusy(false)
    }
  }

  // "Who to call" — the finder, filled with this job's lane.
  const firstFrom = legs[0]?.origin_icao.trim().toUpperCase() || ''
  const lastTo = legs[legs.length - 1]?.dest_icao.trim().toUpperCase() || ''
  const whoToCall = finderHref({
    from: firstFrom || undefined,
    to: lastTo || undefined,
    people: cargoOnly
      ? undefined
      : Math.max(0, ...legs.map((l) => l.pax)) || undefined,
  })
  const vendorLabel = SERVICE_VENDOR_LABEL[serviceType]
  // Will it fit? The typed row first, else the biggest piece the notes describe.
  const cargoCheck = cargoPieceForFit(cargoRow, notes)
  const peopleOnBoard = cargoOnly ? 0 : Math.max(0, ...legs.map((l) => l.pax))
  const setCargo = (patch: Partial<CargoRow>) => setCargoRow((r) => ({ ...r, ...patch }))

  return (
    <div
      className={[
        'mx-auto flex w-full max-w-lg flex-col gap-5 p-4 sm:p-6',
        embedded ? 'pb-6' : 'pb-28',
      ].join(' ')}
    >
      <header className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-xl font-semibold text-cream">New job</h1>
          <p className="mt-1 text-sm text-muted">
            One form for every job. Award it now if you already have the
            operator, or send trip offers and pick from the quotes.
          </p>
        </div>
        <Link
          to="/dispatch"
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-md border border-border text-muted hover:text-cream"
          aria-label="Close"
        >
          ✕
        </Link>
      </header>

      {request ? (
        <p
          className="rounded-md border border-gold/40 bg-gold/10 px-3 py-2 text-sm text-cream"
          data-testid="new-job-request"
        >
          Filled from request R-{request.ref} · {request.lane}
          <span className="block text-xs text-muted">{request.summary}</span>
        </p>
      ) : null}

      {/* Always open: the owner pastes call notes first, so no click to reveal it. */}
      <section className="rounded-lg border border-border bg-surface p-3">
        <label
          htmlFor="new-job-notes"
          className="block text-sm font-medium text-gold"
        >
          Paste call notes to fill the form
        </label>
        <textarea
          id="new-job-notes"
          className={input}
          rows={4}
          value={pad.body}
          onChange={(e) => setScratchPadBody(e.target.value)}
          placeholder={'Acme MRO\nKCAK to KMDW\n2 skids ASAP'}
          data-testid="new-job-notes"
        />
        <button
          type="button"
          onClick={() => void fillFromNotes()}
          disabled={parsing || !pad.body.trim()}
          className="mt-2 rounded-md border border-gold/50 px-3 py-2 text-sm font-medium text-gold disabled:opacity-50"
        >
          {parsing ? 'Reading…' : 'Fill form from notes'}
        </button>
      </section>

      {/* Client */}
      <section className="space-y-2">
        <div className="text-xs font-medium uppercase tracking-wider text-muted">
          Trip info
        </div>
        <div
          className="flex rounded-lg border border-border bg-surface-2 p-0.5"
          role="group"
          aria-label="Service type"
        >
          {SERVICE_TYPES.map((st) => (
            <button
              key={st}
              type="button"
              className={seg(serviceType === st)}
              aria-pressed={serviceType === st}
              onClick={() => setServiceType(st)}
            >
              {SERVICE_TYPE_LABEL[st]}
            </button>
          ))}
        </div>
        <div className="flex items-end gap-2">
          <label className={`${label} flex-1`}>
            Client *
            <select
              value={clientId}
              onChange={(e) => selectClient(e.target.value)}
              className={input}
            >
              <option value="">Select client…</option>
              {clients.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            onClick={() => setShowNew((v) => !v)}
            className="rounded-md border border-border px-3 py-2.5 text-sm text-gold"
          >
            + New
          </button>
        </div>
        {showNew && (
          <div className="space-y-2 rounded-lg border border-border bg-surface p-3">
            <input
              className={input}
              placeholder="Client name"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
            />
            <input
              className={input}
              type="email"
              placeholder="Invoice email"
              value={newInvoice}
              onChange={(e) => setNewInvoice(e.target.value)}
            />
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <input
                className={input}
                placeholder="Contact name (optional)"
                value={newContactName}
                onChange={(e) => setNewContactName(e.target.value)}
              />
              <input
                className={input}
                type="email"
                placeholder="Contact email"
                value={newContactEmail}
                onChange={(e) => setNewContactEmail(e.target.value)}
              />
            </div>
            <button
              type="button"
              className="w-full rounded-md bg-gold py-2 text-sm font-medium text-ink"
              onClick={() => {
                if (!newName.trim()) return
                const c = addClient({
                  name: newName,
                  email: newInvoice,
                  invoice_email: newInvoice,
                })
                const contactEmail = newContactEmail.trim()
                const invEmail = newInvoice.trim()
                if (contactEmail) {
                  addClientContact(
                    c.id,
                    newContactName || contactEmail.split('@')[0] || 'Contact',
                    contactEmail,
                    'requester',
                  )
                }
                if (
                  invEmail &&
                  invEmail.toLowerCase() !== contactEmail.toLowerCase()
                ) {
                  addClientContact(
                    c.id,
                    invEmail.split('@')[0] || 'AP',
                    invEmail,
                    'ap',
                  )
                }
                selectClient(c.id)
                setShowNew(false)
                setNewName('')
                setNewInvoice('')
                setNewContactName('')
                setNewContactEmail('')
              }}
            >
              Save client
            </button>
          </div>
        )}

        <label className={label}>
          PO / Trip #
          <div className="mt-1 flex overflow-hidden rounded-md border border-border">
            <span className="flex items-center bg-surface-2 px-3 text-xs text-muted">
              PO #
            </span>
            <input
              value={po}
              onChange={(e) => setPo(e.target.value)}
              placeholder={suggestedPo}
              className="min-w-0 flex-1 bg-ink px-3 py-2.5 text-sm text-cream outline-none focus:border-gold"
            />
            <button
              type="button"
              className="shrink-0 border-l border-border bg-surface-2 px-2.5 text-[11px] text-gold hover:bg-ink"
              onClick={() => setPo(suggestedPo)}
              title={`Fill suggested ${suggestedPo}`}
            >
              Use {suggestedPo}
            </button>
          </div>
          {client && (
            <span className="mt-1 block text-[11px] text-muted">
              {formatInvoicePoHint({
                lastPo: lastPoHint,
                lastPoTripRef:
                  poHint?.lastPoTripRef ?? client.profile.last_po_trip_ref,
                suggestedPo,
              })}{' '}
              What you type is what goes on the invoice — never auto-+1.
            </span>
          )}
        </label>

        <div className="flex rounded-lg border border-border bg-surface-2 p-0.5">
          <button
            type="button"
            className={seg(timing === 'asap')}
            onClick={() => setTiming('asap')}
          >
            ASAP
          </button>
          <button
            type="button"
            className={seg(timing === 'scheduled')}
            onClick={() => setTiming('scheduled')}
          >
            Scheduled
          </button>
        </div>

        <div className="flex flex-wrap gap-4 text-sm text-cream">
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={roundtrip}
              onChange={(e) => setRoundtrip(e.target.checked)}
            />
            Roundtrip
          </label>
        </div>
      </section>

      {/* Legs */}
      <section className="space-y-3">
        {legs.map((leg, idx) => (
          <div
            key={leg.id}
            className="rounded-lg border border-border bg-surface p-3"
          >
            <div className="mb-2 flex items-center justify-between">
              <div className="text-sm font-semibold text-cream">Leg {idx + 1}</div>
              {legs.length > 1 && (
                <button
                  type="button"
                  className="text-xs text-muted hover:text-late"
                  onClick={() =>
                    setLegs((xs) => xs.filter((l) => l.id !== leg.id))
                  }
                >
                  Remove
                </button>
              )}
            </div>
            <div className="grid grid-cols-2 gap-2">
              <AirportSelect
                label={ground ? 'From (nearest airport)' : 'Origin'}
                value={leg.origin_icao}
                required
                onChange={(icao) =>
                  setLegs((xs) =>
                    xs.map((l) =>
                      l.id === leg.id ? { ...l, origin_icao: icao } : l,
                    ),
                  )
                }
              />
              <AirportSelect
                label={ground ? 'To (nearest airport)' : 'Destination'}
                value={leg.dest_icao}
                required
                onChange={(icao) =>
                  setLegs((xs) =>
                    xs.map((l) =>
                      l.id === leg.id ? { ...l, dest_icao: icao } : l,
                    ),
                  )
                }
              />
              {timing === 'scheduled' && (
                <label className={label}>
                  Date
                  <input
                    type="date"
                    className={input}
                    value={leg.date}
                    onChange={(e) =>
                      setLegs((xs) =>
                        xs.map((l) =>
                          l.id === leg.id ? { ...l, date: e.target.value } : l,
                        ),
                      )
                    }
                  />
                </label>
              )}
              {!cargoOnly && (
                <label className={label}>
                  PAX
                  <NumericDraftInput
                    integer
                    blankZero
                    min={0}
                    className={input}
                    value={leg.pax}
                    onValueChange={(n) =>
                      setLegs((xs) =>
                        xs.map((l) =>
                          l.id === leg.id
                            ? { ...l, pax: n == null ? 0 : Math.max(0, n) }
                            : l,
                        ),
                      )
                    }
                  />
                </label>
              )}
            </div>
            <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
              {timing === 'scheduled' ? (
                <label className={label}>
                  Pickup time
                  <input
                    type="time"
                    className={input}
                    value={leg.pickup_time}
                    onChange={(e) =>
                      setLegs((xs) =>
                        xs.map((l) =>
                          l.id === leg.id
                            ? { ...l, pickup_time: e.target.value }
                            : l,
                        ),
                      )
                    }
                  />
                </label>
              ) : ground || mode === 'quotes' ? null : (
                <HrsMinsInput
                  label="Repo time"
                  labelClassName={label}
                  inputClassName={input}
                  totalMinutes={parseLooseDurationMinutes(leg.repo_time) ?? 0}
                  onChange={(min) =>
                    setLegs((xs) =>
                      xs.map((l) =>
                        l.id === leg.id
                          ? { ...l, repo_time: formatLooseDurationMinutes(min) }
                          : l,
                      ),
                    )
                  }
                />
              )}
              {ground || mode === 'quotes' ? null : (
              <HrsMinsInput
                label="Live leg time"
                labelClassName={label}
                inputClassName={input}
                totalMinutes={
                  parseLooseDurationMinutes(leg.live_leg_time) ?? 0
                }
                onChange={(min) =>
                  setLegs((xs) =>
                    xs.map((l) =>
                      l.id === leg.id
                        ? {
                            ...l,
                            live_leg_time: formatLooseDurationMinutes(min),
                          }
                        : l,
                    ),
                  )
                }
              />
              )}
            </div>
          </div>
        ))}
        <button
          type="button"
          className="text-sm font-medium text-gold"
          onClick={() =>
            setLegs((xs) => [
              ...xs,
              {
                ...newLeg(),
                origin_icao: xs[xs.length - 1]?.dest_icao ?? '',
              },
            ])
          }
        >
          + Add Leg
        </button>
      </section>

      {/* What are we moving? — optional; shows which aircraft will take it */}
      {!ground ? (
        <section className="space-y-2" data-testid="new-job-cargo">
          <div className="text-xs font-medium uppercase tracking-wider text-muted">
            What are we moving?{' '}
            <span className="normal-case tracking-normal">(optional)</span>
          </div>
          <div className="grid grid-cols-4 gap-2">
            {(
              [
                ['length', 'Length in', '48'],
                ['width', 'Width in', '40'],
                ['height', 'Height in', '36'],
                ['weight', 'Weight lb', '400'],
              ] as const
            ).map(([key, text, hint]) => (
              <label key={key} className={label}>
                <span className="whitespace-nowrap">{text}</span>
                <input
                  className={`${input} min-h-11 px-2.5`}
                  inputMode="decimal"
                  value={cargoRow[key]}
                  onChange={(e) => setCargo({ [key]: e.target.value })}
                  placeholder={hint}
                  data-testid={`new-job-cargo-${key}`}
                />
              </label>
            ))}
          </div>
          <label className="flex min-h-11 cursor-pointer items-center gap-2.5 text-sm text-cream">
            <input
              type="checkbox"
              className="h-5 w-5 shrink-0 accent-[#C9A227]"
              checked={cargoRow.keepUpright}
              onChange={(e) => setCargo({ keepUpright: e.target.checked })}
            />
            Keep upright
          </label>
          {cargoCheck.from === 'notes' ? (
            <p className="text-xs text-muted">
              Using the size in the notes: {cargoCheck.summary}.
            </p>
          ) : null}
          {cargoCheck.piece ? (
            <FitStrip piece={cargoCheck.piece} people={peopleOnBoard} />
          ) : (
            <p className="text-xs text-muted">
              Add length, width and height to see which aircraft will take it.
            </p>
          )}
        </section>
      ) : null}

      {/* Pickup / drop-off for tracking portal — award only, optional */}
      {mode === 'award' ? (
      <details className="space-y-3" open={ground}>
        <summary className="cursor-pointer text-xs font-medium uppercase tracking-wider text-muted">
          Pickup &amp; drop-off (optional)
        </summary>
        <p className="text-xs text-muted">
          Shown on the client tracking page. Leave it and fill it in later.
        </p>
        <div className="grid gap-4 lg:grid-cols-2">
          <div className="rounded-lg border border-border bg-surface p-3">
            <PortalStopPicker
              label="Pickup"
              icao={legs[0]?.origin_icao.trim().toUpperCase() || ''}
              value={pickupStop}
              onChange={setPickupStop}
              tone="dark"
            />
          </div>
          <div className="rounded-lg border border-border bg-surface p-3">
            <PortalStopPicker
              label="Drop-off"
              icao={
                legs[legs.length - 1]?.dest_icao.trim().toUpperCase() || ''
              }
              value={dropoffStop}
              onChange={setDropoffStop}
              tone="dark"
            />
          </div>
        </div>
      </details>
      ) : null}

      {/* The fork */}
      {ground ? (
        <>
          <p className="text-xs text-muted">
            Ground jobs are awarded directly — call the vendor, then award.
          </p>
          {/* Vans near the pickup, with a rough drive time. Staff only. */}
          <VanOptions
            pickupCode={firstFrom}
            dropoffCode={lastTo}
            always
          />
        </>
      ) : (
        <div
          className="flex rounded-lg border border-border bg-surface-2 p-0.5"
          role="group"
          aria-label="How to cover this job"
        >
          <button
            type="button"
            className={seg(mode === 'award')}
            aria-pressed={mode === 'award'}
            onClick={() => setCoverMode('award')}
          >
            Award now
          </button>
          <button
            type="button"
            className={seg(mode === 'quotes')}
            aria-pressed={mode === 'quotes'}
            onClick={() => setCoverMode('quotes')}
          >
            Request quotes
          </button>
        </div>
      )}

      {mode === 'quotes' ? (
        <section className="space-y-2" data-testid="new-job-ask">
          <div className="flex items-center justify-between gap-2">
            <div className="text-xs font-medium uppercase tracking-wider text-muted">
              Operators to ask
            </div>
            <Link to={whoToCall} className="text-xs font-medium text-gold hover:text-gold-lt">
              Who to call →
            </Link>
          </div>
          <OperatorSelect
            value={askDraft}
            label="Add an operator"
            onChange={(name, hit) => {
              if (!hit) {
                setAskDraft(name)
                return
              }
              setAskOperators((xs) =>
                xs.some((x) => x.operator_id === hit.operator_id)
                  ? xs
                  : [...xs, hit],
              )
              setAskDraft('')
            }}
          />
          {askOperators.length ? (
            <ul className="space-y-1.5">
              {askOperators.map((o) => {
                // No email on file → ask for it here, before anything is sent.
                const needsEmail = !o.contact_email.includes('@')
                return (
                  <li
                    key={o.operator_id}
                    className="rounded-lg border border-gold/40 bg-gold/10 px-3 py-2"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="min-w-0 truncate text-sm font-medium text-cream">
                        {o.name}
                      </span>
                      <button
                        type="button"
                        aria-label={`Remove ${o.name}`}
                        className="shrink-0 text-xs text-muted hover:text-late"
                        onClick={() =>
                          setAskOperators((xs) =>
                            xs.filter((x) => x.operator_id !== o.operator_id),
                          )
                        }
                      >
                        Remove
                      </button>
                    </div>
                    {needsEmail || askEditing.includes(o.operator_id) ? (
                      <input
                        type="email"
                        className={input}
                        aria-label={`Email for ${o.name}`}
                        placeholder="Email for the trip offer link"
                        value={o.contact_email}
                        onFocus={() =>
                          setAskEditing((xs) =>
                            xs.includes(o.operator_id) ? xs : [...xs, o.operator_id],
                          )
                        }
                        onChange={(e) =>
                          setAskOperators((xs) =>
                            xs.map((x) =>
                              x.operator_id === o.operator_id
                                ? { ...x, contact_email: e.target.value.trim() }
                                : x,
                            ),
                          )
                        }
                      />
                    ) : (
                      <div className="truncate text-xs text-muted">
                        {o.contact_email}
                      </div>
                    )}
                  </li>
                )
              })}
            </ul>
          ) : null}
          <p className="text-[11px] text-muted">
            Each one gets a trip offer link by email or text. Their quotes come
            back on Dispatch, where you pick one and send the client a price.
          </p>
        </section>
      ) : null}

      {mode === 'award' ? (
      <>
      {/* Operator 1 */}
      <section className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <div className="text-xs font-medium uppercase tracking-wider text-muted">
            {ground
              ? vendorLabel
              : addSecondOp
                ? 'Operator 1 & aircraft'
                : 'Operator & aircraft'}
          </div>
          <Link to={whoToCall} className="text-xs font-medium text-gold hover:text-gold-lt">
            Who to call →
          </Link>
        </div>
        <OperatorSelect
          value={operator}
          label={ground ? 'Ground vendor' : undefined}
          required
          onChange={(name, hit) => {
            setOperator(name)
            setOperatorId(hit?.operator_id ?? null)
            if (hit?.type_name && !aircraftType.trim()) {
              setAircraftType(unifyAircraftType(hit.type_name) || hit.type_name)
            }
            if (
              hit?.tail &&
              isAssignableAircraftTail(hit.tail) &&
              !tail.trim()
            ) {
              setTail(normalizeAircraftTail(hit.tail))
            }
          }}
        />
        {ground ? null : (
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <AircraftTypeFleetSelect
            value={aircraftType}
            operatorName={operator}
            operatorId={operatorId}
            onChange={setAircraftType}
          />
          <AircraftTailFleetSelect
            value={tail}
            required
            operatorName={operator}
            operatorId={operatorId}
            typeName={aircraftType}
            onChange={(next) => setTail(normalizeAircraftTail(next))}
            onPickAircraft={(hit) => {
              setTail(hit.tail)
              if (hit.type_name) {
                setAircraftType(
                  unifyAircraftType(hit.type_name) || hit.type_name,
                )
              }
              if (hit.operator_name && !operator.trim()) {
                setOperator(hit.operator_name)
                setOperatorId(hit.operator_id)
              }
            }}
          />
        </div>
        )}
        <label className={label}>
          {ground
            ? 'Vendor cost ($)'
            : addSecondOp
              ? 'First operator cost ($)'
              : 'Operator cost ($)'}
          <input
            type="text"
            inputMode="decimal"
            className={input}
            value={vendorCost}
            onChange={(e) => {
              const v = e.target.value.replace(/,/g, '')
              if (v === '' || /^\d*\.?\d*$/.test(v)) setVendorCost(v)
            }}
            placeholder="0.00"
          />
        </label>
        {!addSecondOp && !ground ? (
          <button
            type="button"
            className="text-xs font-medium text-gold hover:text-gold-lt"
            onClick={() => {
              setAddSecondOp(true)
              setFliesFromLeg(Math.min(2, Math.max(legs.length, 2)))
            }}
          >
            + Add second operator
          </button>
        ) : null}
      </section>

      {addSecondOp && !ground ? (
        <section className="space-y-2 rounded-lg border border-gold/30 bg-gold/5 p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-xs font-medium uppercase tracking-wider text-gold">
              Operator 2 &amp; aircraft
            </div>
            <button
              type="button"
              className="text-[11px] text-late hover:underline"
              onClick={() => {
                setAddSecondOp(false)
                setOperator2('')
                setOperator2Id(null)
                setAircraftType2('')
                setTail2('')
                setVendorCost2('')
              }}
            >
              Remove operator 2
            </button>
          </div>
          <OperatorSelect
            value={operator2}
            required
            onChange={(name, hit) => {
              setOperator2(name)
              setOperator2Id(hit?.operator_id ?? null)
              if (hit?.type_name && !aircraftType2.trim()) {
                setAircraftType2(
                  unifyAircraftType(hit.type_name) || hit.type_name,
                )
              }
              if (
                hit?.tail &&
                isAssignableAircraftTail(hit.tail) &&
                !tail2.trim()
              ) {
                setTail2(normalizeAircraftTail(hit.tail))
              }
            }}
          />
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <AircraftTypeFleetSelect
              value={aircraftType2}
              operatorName={operator2}
              operatorId={operator2Id}
              onChange={setAircraftType2}
            />
            <AircraftTailFleetSelect
              value={tail2}
              required
              operatorName={operator2}
              operatorId={operator2Id}
              typeName={aircraftType2}
              onChange={(next) => setTail2(normalizeAircraftTail(next))}
              onPickAircraft={(hit) => {
                setTail2(hit.tail)
                if (hit.type_name) {
                  setAircraftType2(
                    unifyAircraftType(hit.type_name) || hit.type_name,
                  )
                }
                if (hit.operator_name && !operator2.trim()) {
                  setOperator2(hit.operator_name)
                  setOperator2Id(hit.operator_id)
                }
              }}
            />
          </div>
          <label className={label}>
            Second operator cost ($)
            <input
              type="text"
              inputMode="decimal"
              className={input}
              value={vendorCost2}
              onChange={(e) => {
                const v = e.target.value.replace(/,/g, '')
                if (v === '' || /^\d*\.?\d*$/.test(v)) setVendorCost2(v)
              }}
              placeholder="0.00"
            />
          </label>
          {legs.length > 2 ? (
            <label className={label}>
              Flies from (Op2 takes over)
              <select
                className={input}
                value={fliesFromLeg}
                onChange={(e) => setFliesFromLeg(Number(e.target.value))}
              >
                {legs.slice(1).map((_, idx) => {
                  const legNum = idx + 2
                  return (
                    <option key={legNum} value={legNum}>
                      Leg {legNum} onward
                    </option>
                  )
                })}
              </select>
            </label>
          ) : (
            <p className="text-[11px] text-muted">
              Op1 flies Leg 1 · Op2 flies Leg 2
            </p>
          )}
        </section>
      ) : null}

      {/* Pricing */}
      <section className="space-y-2">
        <div className="text-xs font-medium uppercase tracking-wider text-muted">
          Pricing &amp; invoice
        </div>
        <div className="grid grid-cols-1 items-start gap-2 sm:grid-cols-2">
          <label className={label}>
            Client price ($)
            <input
              type="text"
              inputMode="decimal"
              className={input}
              value={clientPrice}
              onChange={(e) => {
                const v = e.target.value.replace(/,/g, '')
                if (v === '' || /^\d*\.?\d*$/.test(v)) setClientPrice(v)
              }}
              placeholder="0.00"
            />
          </label>
          <JobKeepLine job={job} price={clientPrice} onPrice={setClientPrice} />
        </div>
        <label className="flex items-center gap-2 text-sm text-cream">
          <input
            type="checkbox"
            checked={sendInvoice}
            onChange={(e) => setSendInvoice(e.target.checked)}
          />
          Prepare invoice draft (send later)
        </label>
        <p className="text-[11px] text-muted">
          Nothing emails from here. Invoice and ETA recipients are picked on
          Approved, right before you send.
        </p>
      </section>

      </>
      ) : null}

      <label className={label}>
        Notes
        <textarea
          className={input}
          rows={3}
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          placeholder="Cargo, pieces, anything the operator should know…"
        />
        <span className="mt-1 block text-[11px] text-muted">
          For your team and the operator. Clients see only the piece sizes, never what you type here.
        </span>
      </label>

      <label className={label}>
        Referred by (optional)
        <select
          className={input}
          value={referredById}
          onChange={(e) => setReferredById(e.target.value)}
          data-testid="new-job-referred-by"
        >
          <option value="">No referral</option>
          {referrers.map((r) => (
            <option key={r.id} value={r.id}>
              {r.name}
            </option>
          ))}
        </select>
        <span className="mt-1 block text-[11px] font-normal normal-case tracking-normal text-muted">
          {selectedReferrer ? (
            <>
              {selectedReferrer.name} earns {referrerTerms(selectedReferrer)}.
              {previewShareCents != null
                ? ` On this job that is about ${centsToUsd(previewShareCents)}.`
                : ''}
            </>
          ) : referrers.length === 0 ? (
            <>
              No referrers yet. Add one on{' '}
              <Link to="/referrals" className="text-gold">
                Referrals
              </Link>
              .
            </>
          ) : (
            <>
              Add or change referrers on{' '}
              <Link to="/referrals" className="text-gold">
                Referrals
              </Link>
              .
            </>
          )}
        </span>
      </label>

      {error && (
        <p className="rounded-md border border-late/40 bg-late/10 px-3 py-2 text-sm text-late">
          {error}
        </p>
      )}

      <div
        className={
          embedded
            ? undefined
            : 'fixed inset-x-0 bottom-0 z-10 border-t border-border bg-ink/95 px-4 pt-3 safe-bottom backdrop-blur sm:static sm:border-0 sm:bg-transparent sm:p-0 sm:backdrop-blur-none'
        }
      >
        <button
          type="button"
          onClick={() => void (mode === 'quotes' ? requestQuotes() : dispatchNow())}
          disabled={busy}
          data-testid="new-job-submit"
          className="mx-auto flex w-full max-w-lg min-h-12 items-center justify-center gap-2 rounded-md bg-gold py-3.5 text-sm font-semibold text-ink hover:bg-gold-lt disabled:opacity-60"
        >
          {mode === 'quotes'
            ? busy
              ? 'Sending…'
              : askOperators.length
                ? `Send ${askOperators.length} trip offer${askOperators.length === 1 ? '' : 's'}`
                : 'Send trip offers'
            : busy
              ? 'Awarding…'
              : 'Award now → Approved'}
        </button>
      </div>
    </div>
  )
}
