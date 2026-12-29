/**
 * Post-approve desk actions:
 * 1) QuickBooks native payment-request email (PO, ACH View & pay, QBO PDF)
 * 2) ETA sheet (tail + ETAs + tracking portal — no payment)
 */

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import {
  AircraftTypeSelect,
  initialAircraftTypeSelectValue,
} from '@/components/AircraftTypeSelect'
import {
  ClientEmailRecipientsBubble,
  defaultInvoiceEmailSelection,
  defaultTrackerEmailSelection,
  emptyClientEmailSelection,
  type ClientEmailSelection,
} from '@/components/ClientEmailRecipientsBubble'
import {
  bookedInvoiceSelection,
  bookedTrackerSelection,
  bookedTripClientKey,
} from '@/domain/bookedSendRecipients'
import { DeskPortalSharePanel } from '@/components/DeskPortalSharePanel'
import { LoadingPlanCard } from '@/components/ground/LoadingPlanCard'
import { GROUND_HELD_SEND_REASON, customerSendsHeld } from '@/domain/brokerAuthority'
import { isLoadingPlanRequiredError } from '@/domain/loadingPlan'
import { serviceTypeOfTrip } from '@/domain/newJob'
import { useGroundQuotesAllowed } from '@/lib/useBrokerAuthority'
import { InvoicePoVendorFields } from '@/components/InvoicePoVendorFields'
import { computeEtaSheetFromBookedTrip } from '@/lib/etaSheet'
import {
  buildEtaSheetPreviewHtml,
  portalTrackingUrlForTrip,
  sendBookedEtaSheetToTrackers,
} from '@/lib/etaSheetSender'
import {
  flushPersistTrip,
  getTrip,
  listTripsStable,
  mutateTrip,
  safeTransitionTrip,
  sendTripInvoiceEmail,
  subscribeTrips,
  tripLoadingGate,
} from '@/lib/tripStore'
import { tripRefLabel } from '@/domain/invoicePoHint'
import { resolveTripPoNumber } from '@/domain/tripPo'
import { tripRouteIcaos } from '@/domain/tripRouteIcaos'
import {
  findClientByExactName,
  getClient,
  recordPoUsed,
  recordVendorNumber,
  subscribeClients,
  listClients,
  type ClientContact,
} from '@/lib/clientStore'
import { listFinancials, subscribeFinancials } from '@/lib/financialsStore'
import { charterContractUrlFromEnv } from '@/lib/invoiceTripFacts'
import { useWireFile } from '@/lib/invoiceWireFile'
import { previewInvoicePdf } from '@/lib/ownInvoicePdf'
import { clientLastPoHint } from '@/lib/resolveClientLastPo'

type Props = {
  tripId: string
  /**
   * `all` (default) is the whole panel. `send` is the invoice and ETA sheet
   * lanes only — the caller shows the loading plan and "Start live tracking"
   * itself.
   */
  parts?: 'all' | 'send'
  /** `inset` (default) hangs under a card behind a gold rule; `plain` has no rule and no top gap. */
  frame?: 'inset' | 'plain'
}

export function BookedTripActionsPanel({ tripId, parts = 'all', frame = 'inset' }: Props) {
  useSyncExternalStore(subscribeClients, listClients, listClients)
  const trips = useSyncExternalStore(subscribeTrips, listTripsStable, listTripsStable)
  const trip = trips.find((t) => t.id === tripId) ?? getTrip(tripId)
  const [invoiceSel, setInvoiceSel] = useState<ClientEmailSelection>(
    emptyClientEmailSelection,
  )
  const [etaSel, setEtaSel] = useState<ClientEmailSelection>(
    emptyClientEmailSelection,
  )
  const [busy, setBusy] = useState<'invoice' | 'eta' | 'both' | 'start' | null>(
    null,
  )
  const [msg, setMsg] = useState<string | null>(null)
  const [err, setErr] = useState<string | null>(null)
  // Bumped to open the loading plan card on the end that still needs one.
  const [planOpen, setPlanOpen] = useState(0)
  const groundOk = useGroundQuotesAllowed()
  const draftType =
    trip?.quick?.aircraft_type ||
    trip?.offers.find((o) => o.state === 'selected')?.type_name ||
    trip?.hard_quote?.options?.[0]?.type_name ||
    ''
  const [confirmedType, setConfirmedType] = useState(() =>
    initialAircraftTypeSelectValue(draftType),
  )
  const [poDraft, setPoDraft] = useState(
    () => trip?.po_number?.trim() || trip?.quick?.po?.trim() || '',
  )
  const [vendorDraft, setVendorDraft] = useState(
    () => trip?.vendor_number?.trim() || '',
  )

  const routeIcaos = useMemo(
    () => (trip ? tripRouteIcaos(trip) : []),
    [trip],
  )
  const clientKey = trip ? bookedTripClientKey(trip) : undefined
  const client =
    (clientKey ? getClient(clientKey) : undefined) ??
    findClientByExactName(trip?.client_name || trip?.quick?.client_name)

  useEffect(() => {
    const directoryId = client?.id ?? clientKey
    const invoiceDefaults = defaultInvoiceEmailSelection(directoryId)
    const trackerDefaults = defaultTrackerEmailSelection(directoryId, {
      legIcaos: routeIcaos,
    })
    setInvoiceSel(
      bookedInvoiceSelection({
        directoryTo: invoiceDefaults.to,
        invoiceEmail: trip?.quick?.invoice_email,
        ccEmails: trip?.quick?.cc_emails,
        bcc: invoiceDefaults.bcc,
      }),
    )
    setEtaSel(
      bookedTrackerSelection({
        directoryTo: trackerDefaults.to,
        etaEmails: trip?.quick?.eta_emails,
      }),
    )
  }, [
    client?.id,
    clientKey,
    trip?.quick?.invoice_email,
    trip?.quick?.cc_emails,
    trip?.quick?.eta_emails,
    tripId,
    routeIcaos.join('|'),
  ])

  useEffect(() => {
    setConfirmedType((prev) => prev || initialAircraftTypeSelectValue(draftType))
  }, [draftType])

  useEffect(() => {
    setPoDraft(trip?.po_number?.trim() || trip?.quick?.po?.trim() || '')
  }, [trip?.po_number, trip?.quick?.po, tripId])

  useEffect(() => {
    setVendorDraft(
      trip?.vendor_number?.trim() ||
        client?.profile.vendor_number?.trim() ||
        '',
    )
  }, [trip?.vendor_number, client?.id, client?.profile.vendor_number, tripId])

  // The old sheet can arrive after the panel opened: the next PO follows it.
  const sheetRows = useSyncExternalStore(subscribeFinancials, listFinancials)
  const poHint = useMemo(
    () => (client?.id ? clientLastPoHint(client.id) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- read through the stores
    [client?.id, sheetRows, client?.last_po, client?.profile.last_po_trip_ref],
  )
  const lastPo = poHint?.lastPo ?? null
  const lastPoTripRef =
    poHint?.lastPoTripRef ?? client?.profile.last_po_trip_ref ?? null
  const suggestedPo = poHint?.suggestedPo ?? '00001'

  // Prefill empty PO with +1 suggestion once client is known. A suggestion
  // nobody touched is swapped for the newer one; typed text stays.
  const offeredPo = useRef('')
  useEffect(() => {
    const existing =
      trip?.po_number?.trim() || trip?.quick?.po?.trim() || ''
    if (existing) return
    const before = offeredPo.current
    offeredPo.current = suggestedPo
    setPoDraft((prev) => (prev.trim() && prev !== before ? prev : suggestedPo))
    // Only when the trip / client context changes — not on every keystroke.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [trip?.id, client?.id, suggestedPo])

  // One tracking link per opened panel. Making the link stores it, so it is
  // made once here rather than on every redraw.
  const hasTrip = Boolean(trip)
  const trackUrl = useMemo(
    () => (hasTrip ? portalTrackingUrlForTrip(tripId) : ''),
    [hasTrip, tripId],
  )

  if (!trip) return null

  const sheet = computeEtaSheetFromBookedTrip(trip, new Date(), {
    clientFacing: true,
  })
  const po = resolveTripPoNumber(trip)
  const thisTripRef = tripRefLabel(trip)
  const clientId = client?.id ?? clientKey
  const tail =
    trip.quick?.tail ||
    trip.offers.find((o) => o.state === 'selected')?.tail ||
    'TBD'
  const vendorRecommended = client?.profile.needs_vendor_number === true
  // Customer emails for a ground-only job wait for freight broker authority.
  const sendsHeld = customerSendsHeld(serviceTypeOfTrip(trip), groundOk)
  // A heavy piece needs a loading plan at both ends before the job goes out.
  const loadGate = tripLoadingGate(trip)

  function saveBillingIds() {
    const cleanedPo = poDraft.trim()
    const cleanedVendor = vendorDraft.trim()
    mutateTrip(tripId, (t) => {
      t.po_number = cleanedPo || null
      t.vendor_number = cleanedVendor || null
      if (t.quick) t.quick.po = cleanedPo
    })
    if (clientId && cleanedPo) {
      recordPoUsed(clientId, cleanedPo, { tripRef: thisTripRef })
    }
    if (clientId) {
      recordVendorNumber(clientId, cleanedVendor || null)
    }
  }

  return (
    <div
      className={frame === 'plain' ? 'min-w-0 space-y-3' : 'mt-3 space-y-3 border-t border-gold/30 pt-3'}
      data-testid="booked-actions"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div>
          <div className="text-[11px] uppercase tracking-wider text-gold">
            Invoice &amp; ETA sheet
          </div>
          <p className="mt-0.5 text-xs text-muted">
            Two lanes. Itinerary and the tracking portal go to ops. The invoice
            goes to AP. The same person can be on both. Review, then send —
            nothing leaves until you hit a send button.
          </p>
        </div>
        <div className="font-mono text-xs text-cream/85">
          {po ? `PO ${po}` : 'PO pending'} · Tail {tail}
          {confirmedType.trim() ? ` · ${confirmedType.trim()}` : ''}
        </div>
      </div>

      {err ? <p className="text-xs text-late">{err}</p> : null}
      {sendsHeld ? (
        <p
          className="rounded-md border border-gold/40 bg-gold/10 px-3 py-2 text-xs text-cream"
          role="status"
          data-testid="ground-sends-held"
        >
          {GROUND_HELD_SEND_REASON}
        </p>
      ) : null}
      {msg ? <p className="text-xs text-onplan">{msg}</p> : null}

      {client ? (
        <ClientDirectory
          contacts={client.contacts}
          phones={[
            client.profile.front_desk_phone
              ? `Desk ${client.profile.front_desk_phone}`
              : '',
            client.profile.ops_callback_phone
              ? `Ops ${client.profile.ops_callback_phone}`
              : '',
            client.profile.emergency?.phone
              ? `Emergency ${client.profile.emergency.phone}`
              : '',
          ].filter(Boolean)}
        />
      ) : (
        <p className="text-xs text-muted">
          No client on this trip — type invoice and itinerary addresses below.
        </p>
      )}

      <div className="space-y-2 rounded-md border border-border/50 bg-ink/40 p-2.5">
        <div className="text-sm font-medium text-cream">1. Send invoice</div>
        <p className="text-[11px] text-muted">
          Emails your OnFly Air invoice as a PDF, for the approved client total
          {trip.hard_quote?.total != null
            ? ` ($${Math.round(trip.hard_quote.total).toLocaleString('en-US')})`
            : ''}
          . To starts with AP on file. Tap anyone else for CC, or type more
          addresses.
        </p>

        <InvoiceExtras />

        <InvoicePoVendorFields
          poValue={poDraft}
          onPoChange={setPoDraft}
          onPoCommit={saveBillingIds}
          suggestedPo={suggestedPo}
          lastPo={lastPo}
          lastPoTripRef={lastPoTripRef}
          vendorValue={vendorDraft}
          onVendorChange={setVendorDraft}
          onVendorCommit={saveBillingIds}
          vendorRecommended={vendorRecommended}
          onUseSuggestedPo={() => {
            setPoDraft(suggestedPo)
            mutateTrip(tripId, (t) => {
              t.po_number = suggestedPo
              if (t.quick) t.quick.po = suggestedPo
            })
            if (clientId) {
              recordPoUsed(clientId, suggestedPo, {
                tripRef: thisTripRef,
              })
            }
          }}
        />

        <AircraftTypeSelect
          draft={draftType}
          value={confirmedType}
          onChange={setConfirmedType}
          label="Confirm aircraft type on invoice"
        />
        <ClientEmailRecipientsBubble
          clientId={clientId}
          value={invoiceSel}
          onChange={setInvoiceSel}
          title="Invoice recipients"
        />
        <div className="flex flex-wrap gap-2">
        <button
          type="button"
          disabled={
            sendsHeld ||
            busy !== null ||
            invoiceSel.to.length === 0 ||
            !confirmedType.trim() ||
            !poDraft.trim()
          }
          className="min-h-11 rounded-md bg-gold px-3 py-2 text-sm font-semibold text-ink hover:bg-gold-lt disabled:opacity-40"
          onClick={() => {
            saveBillingIds()
            if (!poDraft.trim()) {
              setErr('Enter PO # before sending the invoice')
              return
            }
            setBusy('invoice')
            setErr(null)
            setMsg(null)
            void sendTripInvoiceEmail(trip.id, {
              to: invoiceSel.to,
              cc: invoiceSel.cc,
              bcc: invoiceSel.bcc,
              aircraftType: confirmedType.trim(),
            })
              .then((r) => {
                if (clientId) {
                  recordPoUsed(clientId, r.poNumber, {
                    tripRef: thisTripRef,
                  })
                }
                setMsg(
                  `Invoice emailed · PO ${r.poNumber}${
                    vendorDraft.trim() ? ` · Vendor #${vendorDraft.trim()}` : ''
                  }`,
                )
              })
              .catch((e) =>
                setErr(e instanceof Error ? e.message : String(e)),
              )
              .finally(() => setBusy(null))
          }}
        >
          {busy === 'invoice' ? 'Sending invoice…' : 'Send invoice'}
        </button>
        <button
          type="button"
          disabled={busy !== null || !poDraft.trim()}
          className="min-h-11 rounded-md border border-border px-3 py-2 text-xs text-cream hover:border-gold/40 disabled:opacity-40"
          onClick={() => {
            // Opened on the tap, filled when the file is ready, so no browser blocks it.
            const tab = window.open('', '_blank')
            setErr(null)
            void previewInvoicePdf({ tripId: trip.id, poNumber: poDraft.trim(), to: invoiceSel.to[0] ?? '' })
              .then((url) => {
                if (tab) tab.location.href = url
                else window.location.assign(url)
              })
              .catch((e) => {
                tab?.close()
                setErr(e instanceof Error ? e.message : String(e))
              })
          }}
        >
          See the invoice first
        </button>
        </div>
      </div>

      <div className="space-y-2 rounded-md border border-border/50 bg-ink/40 p-2.5">
        <div className="text-sm font-medium text-cream">2. Send ETA sheet</div>
        <p className="text-[11px] text-muted">
          Timing + tracking link from the approved trip — no payment details.
          To starts with tracker contacts and bases on this route. CC anyone
          else from the company list.
        </p>
        {sheet ? (
          <div className="min-w-0 break-words font-mono text-[11px] text-cream/80 space-y-0.5">
            <div>
              Tail {sheet.tail || 'TBD'}
              {sheet.aircraft_type ? ` · ${sheet.aircraft_type}` : ''}
              {sheet.operator_name ? ` · ${sheet.operator_name}` : ''}
            </div>
            {sheet.lines.slice(0, 4).map((l) => (
              <div key={l.seq}>
                {l.leg_label}: {l.pickup_location} {l.pickup_time_zulu} →{' '}
                {l.where_going} {l.arrive_time_zulu}
              </div>
            ))}
            {sheet.lines.length > 4 ? (
              <div>+{sheet.lines.length - 4} more legs</div>
            ) : null}
            <a
              className="block text-gold hover:text-gold-lt"
              href={trackUrl}
              target="_blank"
              rel="noreferrer"
            >
              Open tracking portal →
            </a>
          </div>
        ) : (
          <p className="text-xs text-muted">ETA chain not ready yet.</p>
        )}
        {clientId ? (
          <DeskPortalSharePanel
            clientId={clientId}
            tripId={trip.id}
            includeTrackToken
          />
        ) : null}
        <ClientEmailRecipientsBubble
          clientId={clientId}
          value={etaSel}
          onChange={setEtaSel}
          title="ETA / tracker recipients"
        />
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            disabled={sendsHeld || busy !== null || etaSel.to.length === 0}
            className="min-h-11 rounded-md bg-gold px-3 py-2 text-sm font-semibold text-ink hover:bg-gold-lt disabled:opacity-40"
            onClick={() => {
              setBusy('eta')
              setErr(null)
              setMsg(null)
              void sendBookedEtaSheetToTrackers({
                trip,
                recipients: etaSel.to,
                cc: etaSel.cc,
              })
                .then((r) => {
                  setMsg(
                    r.sentTo.length
                      ? `ETA sheet sent to ${r.sentTo.length}`
                      : 'No ETA recipients',
                  )
                })
                .catch((e) =>
                  setErr(e instanceof Error ? e.message : String(e)),
                )
                .finally(() => setBusy(null))
            }}
          >
            {busy === 'eta' ? 'Sending ETA…' : 'Send ETA sheet'}
          </button>
          <button
            type="button"
            className="min-h-11 rounded-md border border-border px-3 py-2 text-xs text-cream hover:border-gold/40"
            onClick={() => {
              const html = buildEtaSheetPreviewHtml(trip)
              if (!html) {
                setErr('No ETA sheet to preview')
                return
              }
              const blob = new Blob([html], {
                type: 'text/html;charset=utf-8',
              })
              const url = URL.createObjectURL(blob)
              window.open(url, '_blank', 'noopener,noreferrer')
            }}
          >
            Preview ETA sheet
          </button>
        </div>
      </div>

      <button
        type="button"
        disabled={
          sendsHeld ||
          busy !== null ||
          invoiceSel.to.length === 0 ||
          etaSel.to.length === 0 ||
          !confirmedType.trim() ||
          !poDraft.trim() ||
          !sheet
        }
        className="min-h-11 w-full rounded-md border border-gold bg-gold/15 px-3 py-2 text-sm font-semibold text-gold hover:bg-gold/25 disabled:opacity-40"
        onClick={() => {
          saveBillingIds()
          if (!poDraft.trim()) {
            setErr('Enter PO # before sending')
            return
          }
          setBusy('both')
          setErr(null)
          setMsg(null)
          void (async () => {
            const inv = await sendTripInvoiceEmail(trip.id, {
              to: invoiceSel.to,
              cc: invoiceSel.cc,
              bcc: invoiceSel.bcc,
              aircraftType: confirmedType.trim(),
            })
            if (clientId) {
              recordPoUsed(clientId, inv.poNumber, {
                tripRef: thisTripRef,
              })
            }
            const eta = await sendBookedEtaSheetToTrackers({
              trip,
              recipients: etaSel.to,
              cc: etaSel.cc,
            })
            setMsg(
              `Invoice PO ${inv.poNumber} → ${invoiceSel.to.length} · itinerary → ${eta.sentTo.length}`,
            )
          })()
            .catch((e) => setErr(e instanceof Error ? e.message : String(e)))
            .finally(() => setBusy(null))
        }}
      >
        {busy === 'both' ? 'Sending both…' : 'Send invoice and itinerary'}
      </button>

      {parts === 'all' && (trip.state === 'booked' || trip.state === 'in_progress') ? (
        <LoadingPlanCard trip={trip} openRequest={planOpen} />
      ) : null}

      {parts === 'all' && trip.state === 'booked' ? (
        <div className="space-y-2 rounded-md border border-gold/40 bg-gold/5 p-2.5">
          <div className="text-sm font-medium text-cream">
            3. Start live tracking
          </div>
          {!loadGate.ok ? (
            <div
              className="space-y-2 rounded-md border border-late/50 bg-late/10 px-3 py-2"
              role="status"
              data-testid="loading-block"
            >
              <p className="text-sm text-cream">{loadGate.reason}</p>
              <button
                type="button"
                className="min-h-11 rounded-md bg-gold px-3 py-2 text-sm font-semibold text-ink hover:bg-gold-lt"
                onClick={() => setPlanOpen((n) => n + 1)}
                data-testid="loading-block-open"
              >
                Open the loading plan
              </button>
            </div>
          ) : null}
          <p className="text-[11px] text-muted">
            Moves this trip to Live tracking — portal link + trip contacts for the
            ops group.
          </p>
          <button
            type="button"
            disabled={busy !== null || !loadGate.ok}
            data-testid="start-live-tracking"
            className="min-h-11 rounded-md border border-gold/50 bg-gold/15 px-3 py-2 text-sm font-semibold text-gold hover:bg-gold/25 disabled:opacity-40"
            onClick={() => {
              setBusy('start')
              setErr(null)
              setMsg(null)
              try {
                safeTransitionTrip(trip.id, 'in_progress', 'dispatcher', {
                  reason: 'desk_start_live_tracking',
                })
                // Flush ETA nodes so magic-link portal can hydrate immediately.
                void flushPersistTrip(trip.id)
                setMsg('Moved to Live tracking')
              } catch (e) {
                setErr(e instanceof Error ? e.message : String(e))
                // The trip store refused: a heavy piece still has no plan.
                if (isLoadingPlanRequiredError(e)) setPlanOpen((n) => n + 1)
              } finally {
                setBusy(null)
              }
            }}
          >
            {busy === 'start' ? 'Starting…' : 'Start live tracking'}
          </button>
        </div>
      ) : null}
    </div>
  )
}

const ROLE_LABEL: Record<ClientContact['role'], string> = {
  requester: 'Requester',
  ap: 'AP',
  supply_chain: 'Ops / track',
}

function ClientDirectory({
  contacts,
  phones,
}: {
  contacts: ClientContact[]
  phones: string[]
}) {
  return (
    <div className="rounded-md border border-border/60 bg-ink/25 p-2.5">
      <div className="text-[11px] font-medium uppercase tracking-wider text-muted">
        Company contacts on file
      </div>
      {phones.length ? (
        <p className="mt-1 font-mono text-[11px] text-cream/80">
          {phones.join(' · ')}
        </p>
      ) : null}
      {contacts.length ? (
        <ul className="mt-2 space-y-1">
          {contacts.map((c) => (
            <li
              key={c.id}
              className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-[11px]"
            >
              <span className="font-medium text-cream">
                {c.name?.trim() || c.email || 'Contact'}
              </span>
              <span className="text-gold">{ROLE_LABEL[c.role]}</span>
              {c.title?.trim() ? (
                <span className="text-muted">{c.title.trim()}</span>
              ) : null}
              {c.email ? (
                <span className="font-mono text-cream/80">{c.email}</span>
              ) : null}
              {c.cell?.trim() ? (
                <span className="font-mono text-cream/70">{c.cell.trim()}</span>
              ) : null}
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-1 text-[11px] text-muted">
          No people saved yet — add them on the client, or type addresses in
          each lane.
        </p>
      )}
    </div>
  )
}

/** What goes out with the invoice, so the desk knows before it sends. */
function InvoiceExtras() {
  const wire = useWireFile()
  const contract = charterContractUrlFromEnv()
  return (
    <p className="text-[11px] text-muted" data-testid="invoice-extras">
      Goes with it: {wire ? 'wire instructions (PDF)' : wire === null ? 'no wire instructions yet, add them in Financials, Settings' : '…'}
      {contract ? ' · charter contract link' : ''}
    </p>
  )
}
