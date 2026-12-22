import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { AirportSelect } from '@/components/AirportSelect'
import {
  AircraftTailFleetSelect,
  AircraftTypeFleetSelect,
} from '@/components/AircraftFleetSelects'
import { HrsMinsInput } from '@/components/HrsMinsInput'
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
import {
  listBaseGeneratedEmails,
} from '@/domain/clientBaseEmails'
import {
  addClient,
  addClientContact,
  getClient,
  listAlwaysInvoiceEmails,
  listClients,
  listEtaTrackingContacts,
  rememberEmailsOnClient,
  recordPoUsed,
  subscribeClients,
  type ClientProfile,
} from '@/lib/clientStore'
import {
  invoiceSometimesBubbleContacts,
} from '@/domain/clientInvoiceRecipients'
import { formatInvoicePoHint, tripRefLabel } from '@/domain/invoicePoHint'
import { unifyAircraftType } from '@/lib/aircraftTypeCatalog'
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
import { computeReferralShareAmount } from '@/domain/referrals'
import { ensureDeskOperatorsLoaded } from '@/lib/deskOperatorSearch'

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

function parseCc(raw: string): string[] {
  return raw
    .split(/[,;\s]+/)
    .map((s) => s.trim())
    .filter((s) => s.includes('@'))
}

export default function QuickDispatchPage({
  embedded = false,
}: {
  /** When true (Dispatch center tool chrome), keep CTA in-flow instead of viewport-fixed. */
  embedded?: boolean
} = {}) {
  const nav = useNavigate()
  const clients = useSyncExternalStore(subscribeClients, listClients, listClients)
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
  const [cargoOnly, setCargoOnly] = useState(true)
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
  const [payTerms, setPayTerms] = useState('Net 30')

  const [sendInvoice, setSendInvoice] = useState(true)
  const [invoiceEmail, setInvoiceEmail] = useState('')
  const [invoiceCc, setInvoiceCc] = useState('')
  const [etaEmails, setEtaEmails] = useState('')
  const [referredById, setReferredById] = useState('')
  const [referralShareOverride, setReferralShareOverride] = useState('')
  const [notes, setNotes] = useState('')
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

  const poHint = useMemo(
    () => (clientId ? clientLastPoHint(clientId) : null),
    // Recompute when directory or client selection changes (trips/financials
    // feed last_po via resolveClientLastPo → recordPoUsed → subscribeClients).
    // eslint-disable-next-line react-hooks/exhaustive-deps -- clients snapshot
    [clientId, clients, client?.last_po, client?.profile.last_po_trip_ref],
  )
  const lastPoHint = poHint?.lastPo ?? null
  const suggestedPo = poHint?.suggestedPo ?? '00001'

  const combinedVendorCost = useMemo(() => {
    const a = Number(vendorCost) || 0
    const b = addSecondOp ? Number(vendorCost2) || 0 : 0
    return Math.round((a + b) * 100) / 100
  }, [vendorCost, vendorCost2, addSecondOp])

  const margin = useMemo(() => {
    const p = Number(clientPrice)
    if (!Number.isFinite(p)) return null
    return Math.round((p - combinedVendorCost) * 100) / 100
  }, [clientPrice, combinedVendorCost])

  const selectedReferrer = referredById ? getReferral(referredById) : undefined
  const previewShare =
    selectedReferrer && margin != null
      ? computeReferralShareAmount({
          share_mode: selectedReferrer.share_mode,
          share_value: selectedReferrer.share_value,
          margin,
          override_amount:
            referralShareOverride === ''
              ? null
              : Number(referralShareOverride),
        })
      : null

  const legIcaos = useMemo(() => {
    const out: string[] = []
    for (const l of legs) {
      if (l.origin_icao.trim()) out.push(l.origin_icao.trim().toUpperCase())
      if (l.dest_icao.trim()) out.push(l.dest_icao.trim().toUpperCase())
    }
    return out
  }, [legs])

  const baseEmailSuggestions = useMemo(() => {
    if (!client) return []
    return listBaseGeneratedEmails(
      {
        email: client.email,
        invoice_email: client.invoice_email,
        website: client.profile.website,
        contactEmails: client.contacts.map((c) => c.email),
        bases: client.profile.bases,
        frequent_lanes: client.profile.frequent_lanes,
      },
      { legIcaos },
    )
  }, [client, legIcaos])

  // When client changes, clear ETA To — do not auto-select every tracker /
  // base mailbox. Desk taps chips to add who should get the sheet.
  useEffect(() => {
    if (!clientId) {
      setEtaEmails('')
      return
    }
    setEtaEmails('')
  }, [clientId])

  function selectClient(id: string) {
    setClientId(id)
    const c = getClient(id)
    if (!c) return
    // Sync prior-PO history for the placeholder / "Use ####" chip, but do not
    // auto-fill the input — that +1's past what the desk typed.
    clientLastPoHint(id, { sync: true })
    setPo('')
    setPayTerms(c.pay_terms || 'Net 30')
    // Single primary invoice To hint only — never dump every AP / sometimes
    // contact into CC. Desk adds CC from directory chips.
    const invoiceTargets = listAlwaysInvoiceEmails(id)
    setInvoiceEmail(invoiceTargets[0] || c.invoice_email || c.email || '')
    setInvoiceCc('')
    // ETA To cleared by effect when clientId updates
  }

  function toggleEmailList(
    raw: string,
    setRaw: (next: string) => void,
    email: string,
  ) {
    const key = email.trim().toLowerCase()
    const current = parseCc(raw)
    const has = current.some((e) => e.toLowerCase() === key)
    setRaw(
      (has
        ? current.filter((e) => e.toLowerCase() !== key)
        : [...current, email.trim()]
      ).join(', '),
    )
  }

  async function dispatchNow() {
    setError(null)
    setBusy(true)
    try {
      if (!client) {
        setError('Select or create a client')
        return
      }
      for (const [i, leg] of legs.entries()) {
        if (!leg.origin_icao.trim() || !leg.dest_icao.trim()) {
          setError(`Leg ${i + 1}: origin and destination ICAO required`)
          return
        }
        if (timing === 'scheduled' && !leg.date) {
          setError(`Leg ${i + 1}: date required for scheduled`)
          return
        }
      }
      if (!operator.trim()) {
        setError('Operator required')
        return
      }
      if (!isAssignableAircraftTail(tail)) {
        setError('Real tail number required (not TBD) — needed for live tracking')
        return
      }
      if (addSecondOp) {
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
      const invoiceCcList = parseCc(invoiceCc)
      const etaList = parseCc(etaEmails)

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
        const { listInvoiceEmails } = await import('@/lib/clientStore')
        const toProbe = invoiceEmail.trim()
          ? [invoiceEmail.trim()]
          : listInvoiceEmails(client.id)
        if (!toProbe.length) {
          setError(
            'Invoice To email required — add an AP address before preparing the draft',
          )
          return
        }
      }

      rememberEmailsOnClient(
        client.id,
        invoiceEmail,
        invoiceCcList,
        etaList,
      )

      const trip = createQuickDispatchTrip({
        client_id: client.id,
        client_name: client.name,
        po: poFinal,
        timing,
        roundtrip,
        cargo_only: cargoOnly,
        operator_name: operator.trim(),
        aircraft_type: unifyAircraftType(aircraftType) || aircraftType.trim(),
        tail: normalizeAircraftTail(tail),
        vendor_cost: combinedVendorCost,
        client_price: Number(clientPrice) || 0,
        pay_terms: payTerms,
        invoice_email: invoiceEmail.trim(),
        cc_emails: invoiceCcList,
        eta_emails: etaList,
        send_invoice: sendInvoice,
        referred_by: selectedReferrer?.name ?? '',
        referral_id: selectedReferrer?.id ?? null,
        referral_share_amount:
          referralShareOverride === ''
            ? null
            : Number(referralShareOverride) || 0,
        notes: notes.trim(),
        operator2: addSecondOp
          ? {
              operator_name: operator2.trim(),
              aircraft_type:
                unifyAircraftType(aircraftType2) || aircraftType2.trim(),
              tail: normalizeAircraftTail(tail2),
              cost: Number(vendorCost2) || 0,
            }
          : null,
        flies_from_leg: addSecondOp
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
          repo_time: timing === 'scheduled' ? '' : l.repo_time.trim(),
          live_leg_time: l.live_leg_time.trim(),
        })),
      })

      recordPoUsed(client.id, poFinal, { tripRef: tripRefLabel(trip) })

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
            cc: invoiceCcList,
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

  const selectedInvoiceCc = new Set(
    parseCc(invoiceCc).map((e) => e.toLowerCase()),
  )
  const selectedEta = new Set(parseCc(etaEmails).map((e) => e.toLowerCase()))
  const etaContacts = clientId
    ? listEtaTrackingContacts(clientId, { legIcaos })
    : []

  return (
    <div
      className={[
        'mx-auto flex w-full max-w-lg flex-col gap-5 p-4 sm:p-6',
        embedded ? 'pb-6' : 'pb-28',
      ].join(' ')}
    >
      <header className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-xl font-semibold text-cream">Quick Dispatch</h1>
          <p className="mt-1 text-sm text-muted">
            Skip offers &amp; quotes. Trip lands on Approved — review invoice +
            ETA recipients, then send and start live tracking.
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

      {/* Client */}
      <section className="space-y-2">
        <div className="text-xs font-medium uppercase tracking-wider text-muted">
          Trip info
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
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={cargoOnly}
              onChange={(e) => setCargoOnly(e.target.checked)}
            />
            Cargo Only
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
                label="Origin"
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
                label="Destination"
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
              ) : (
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

      {/* Pickup / drop-off for tracking portal */}
      <section className="space-y-3">
        <div className="text-xs font-medium uppercase tracking-wider text-muted">
          Pickup &amp; drop-off
        </div>
        <p className="text-xs text-muted">
          Shown on the client tracking portal. Choose client hangar, a field FBO
          from the directory, or TBD (blank until desk fills it later).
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
      </section>

      {/* Operator 1 */}
      <section className="space-y-2">
        <div className="text-xs font-medium uppercase tracking-wider text-muted">
          {addSecondOp ? 'Operator 1 & aircraft' : 'Operator & aircraft'}
        </div>
        <OperatorSelect
          value={operator}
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
        <label className={label}>
          {addSecondOp ? 'First operator cost ($)' : 'Operator cost ($)'}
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
        {!addSecondOp ? (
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

      {addSecondOp ? (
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
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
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
          <label className={label}>
            Margin
            <div className="mt-1 rounded-md border border-border bg-surface-2 px-3 py-2.5 avionic text-sm text-cream">
              {margin == null
                ? '—'
                : `$${margin.toLocaleString(undefined, {
                    maximumFractionDigits: 0,
                  })}`}
              {addSecondOp ? (
                <span className="ml-2 text-[11px] font-sans text-muted">
                  after both operator costs
                </span>
              ) : null}
            </div>
          </label>
        </div>
        <label className={label}>
          Pay terms
          <input
            className={input}
            value={payTerms}
            onChange={(e) => setPayTerms(e.target.value)}
          />
        </label>
      </section>

      {/* Invoice email — AP only */}
      <section className="space-y-2">
        <div className="text-xs font-medium uppercase tracking-wider text-muted">
          Invoice email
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
          Creates a QuickBooks draft (DocNumber = PO #) and saves AP recipients.
          Nothing emails until you send from Approved after reviewing To/CC.
        </p>
        <label className={label}>
          Invoice To (email)
          <input
            type="email"
            className={input}
            value={invoiceEmail}
            onChange={(e) => setInvoiceEmail(e.target.value)}
            placeholder="ap@company.com"
          />
          {client && (
            <span className="mt-1 block text-[11px] text-muted">
              Primary invoice To only — tap directory chips to add CC. Edits
              save on dispatch.
            </span>
          )}
        </label>

        {client &&
          (() => {
            const bubbles = invoiceSometimesBubbleContacts(
              client.contacts,
              listAlwaysInvoiceEmails(client.id),
            )
            if (!bubbles.length) return null
            return (
              <div>
                <div className="mb-2 text-xs text-muted">
                  Directory — click to drop into Invoice CC
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {bubbles.map((c) => {
                    const on = selectedInvoiceCc.has(c.email.toLowerCase())
                    return (
                      <button
                        key={c.id}
                        type="button"
                        onClick={() =>
                          toggleEmailList(invoiceCc, setInvoiceCc, c.email)
                        }
                        className={[
                          'rounded-full border px-2.5 py-1 text-left text-[11px] transition-colors',
                          on
                            ? 'border-gold bg-gold/20 text-cream'
                            : 'border-border bg-surface-2 text-muted hover:text-cream',
                        ].join(' ')}
                      >
                        <span className="font-medium">{on ? 'CC' : '·'}</span>{' '}
                        {c.name} &lt;{c.email}&gt;
                      </button>
                    )
                  })}
                </div>
              </div>
            )
          })()}

        <label className={label}>
          Invoice CC (comma-separated)
          <input
            className={input}
            value={invoiceCc}
            onChange={(e) => setInvoiceCc(e.target.value)}
            placeholder="ap2@company.com"
          />
        </label>
      </section>

      {/* ETA sheet — separate from invoice / AP */}
      <section className="space-y-2">
        <div className="text-xs font-medium uppercase tracking-wider text-muted">
          ETA sheet email
        </div>
        <p className="text-[11px] text-muted">
          Separate from invoice. Prefill supply-chain / base recipients — desk
          reviews and sends from Approved (nothing auto-emails on dispatch).
        </p>

        <label className={label}>
          ETA sheet To (emails)
          <input
            className={input}
            value={etaEmails}
            onChange={(e) => setEtaEmails(e.target.value)}
            placeholder="cak@company.com, ops@company.com"
            autoComplete="off"
            data-1p-ignore
            data-lpignore="true"
          />
          <span className="mt-1 block text-[11px] text-muted">
            Type who should receive the ETA sheet. Comma-separate multiple
            addresses. Saved for Approved — nothing sends until you confirm
            there.
          </span>
        </label>

        {baseEmailSuggestions.length > 0 && (
          <div>
            <div className="mb-2 text-xs text-muted">
              Base mailboxes — click to add / remove from ETA sheet To
            </div>
            <div className="flex flex-wrap gap-1.5">
              {baseEmailSuggestions.map((b) => {
                const on = selectedEta.has(b.email.toLowerCase())
                return (
                  <button
                    key={`${b.icao}-${b.email}`}
                    type="button"
                    onClick={() =>
                      toggleEmailList(etaEmails, setEtaEmails, b.email)
                    }
                    className={[
                      'rounded-full border px-2.5 py-1 text-left text-[11px] transition-colors',
                      on
                        ? 'border-gold bg-gold/20 text-cream'
                        : 'border-border bg-surface-2 text-muted hover:text-cream',
                    ].join(' ')}
                  >
                    <span className="avionic font-semibold text-gold">
                      {b.icao}
                    </span>{' '}
                    {b.email}
                    {b.source === 'auto' ? (
                      <span className="ml-1 text-[10px] uppercase text-muted">
                        auto
                      </span>
                    ) : null}
                  </button>
                )
              })}
            </div>
          </div>
        )}

        {etaContacts.length > 0 && (
          <div>
            <div className="mb-2 text-xs text-muted">
              Supply-chain contacts — click to add / remove from ETA sheet To
            </div>
            <div className="flex flex-wrap gap-1.5">
              {etaContacts.map((c) => {
                const on = selectedEta.has(c.email.toLowerCase())
                return (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() =>
                      toggleEmailList(etaEmails, setEtaEmails, c.email)
                    }
                    className={[
                      'rounded-full border px-2.5 py-1 text-left text-[11px] transition-colors',
                      on
                        ? 'border-gold bg-gold/20 text-cream'
                        : 'border-border bg-surface-2 text-muted hover:text-cream',
                    ].join(' ')}
                  >
                    {c.name} &lt;{c.email}&gt;
                  </button>
                )
              })}
            </div>
          </div>
        )}

        {(baseEmailSuggestions.length > 0 || etaContacts.length > 0) && (
          <p className="text-[11px] text-muted">
            New addresses typed above save as supply-chain on the client.
            Manage bases on{' '}
            <Link to="/clients" className="text-gold">
              Clients
            </Link>
            .
          </p>
        )}
      </section>

      <section className="space-y-2">
        <div className="text-xs font-medium uppercase tracking-wider text-muted">
          Referral / profit share
        </div>
        <label className={label}>
          Referred by
          <select
            className={input}
            value={referredById}
            onChange={(e) => {
              setReferredById(e.target.value)
              setReferralShareOverride('')
            }}
          >
            <option value="">None — no referral</option>
            {referrers.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
                {r.share_mode === 'percent_margin'
                  ? ` (${r.share_value}% margin)`
                  : r.share_value
                    ? ` ($${r.share_value})`
                    : ''}
              </option>
            ))}
          </select>
          <span className="mt-1 block text-[11px] text-muted">
            Manage partners on{' '}
            <Link to="/referrals" className="text-gold">
              Referrals
            </Link>
            .
          </span>
        </label>
        {selectedReferrer && (
          <label className={label}>
            Share amount ($)
            <input
              type="text"
              inputMode="decimal"
              className={`${input} avionic`}
              value={referralShareOverride}
              onChange={(e) => {
                const v = e.target.value.replace(/,/g, '')
                if (v === '' || /^\d*\.?\d*$/.test(v))
                  setReferralShareOverride(v)
              }}
              placeholder={
                previewShare != null
                  ? `Default ${previewShare.toFixed(0)}`
                  : 'Optional override'
              }
            />
            {previewShare != null && referralShareOverride === '' && (
              <span className="mt-1 block text-[11px] text-gold">
                Will record {previewShare.toLocaleString(undefined, {
                  style: 'currency',
                  currency: 'USD',
                  maximumFractionDigits: 0,
                })}{' '}
                on Financials
              </span>
            )}
          </label>
        )}
        <label className={label}>
          Notes
          <textarea
            className={input}
            rows={3}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Any additional info…"
          />
        </label>
      </section>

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
          onClick={() => void dispatchNow()}
          disabled={busy}
          className="mx-auto flex w-full max-w-lg min-h-12 items-center justify-center gap-2 rounded-md bg-gold py-3.5 text-sm font-semibold text-ink hover:bg-gold-lt disabled:opacity-60"
        >
          {busy ? 'Dispatching…' : 'Dispatch → Live tracking'}
        </button>
      </div>
    </div>
  )
}
