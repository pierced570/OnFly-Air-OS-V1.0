import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, Navigate, useSearchParams } from 'react-router-dom'
import { useMediaQuery } from '@/hooks/useMediaQuery'
import {
  clearFastQuoteDraft,
  readFastQuoteDraft,
} from '@/components/PortalFastQuote'
import { PortalGlassGuestShell } from '@/components/PortalGlassGuestShell'
import { PortalGuestHardQuoteLayout } from '@/components/PortalGuestHardQuoteLayout'
import { PortalOneClickLogin } from '@/components/PortalOneClickLogin'
import { SoftPricingPackageView } from '@/components/SoftPricingPackageView'
import { usePortalSession } from '@/hooks/usePortalSession'
import {
  TripRequestForm,
  type PortalSubmitIntent,
  type TripRequestFormHandle,
} from '@/components/TripRequestForm'
import { buildPortalDispatchSees } from '@/domain/portalGuestHardQuote'
import {
  emptyTripRequestDraft,
  syncLegPayloadFromCargoOnly,
  type TripRequestDraft,
  type TripRequestRecord,
} from '@/domain/tripRequest'
import { BRAND_PHONE, BRAND_PHONE_E164 } from '@/domain/brand'
import {
  getPortalClient,
  setPortalClientId,
} from '@/lib/clientOnboardStore'
import { getClient, type ClientProfile } from '@/lib/clientStore'
import { getPortalAuthSession } from '@/lib/portalAuth'
import {
  connectPortalRequestToSpine,
  getRequestSoftPackage,
  portalNextHrefAfterQuote,
  saveRequestSoftPackage,
} from '@/lib/portalRequestConnect'
import {
  buildSoftPricingForRequest,
  type SoftPricingPackageResult,
} from '@/lib/softPricingPackage'
import {
  getRequest,
  requestHardQuote,
  submitTripRequest,
} from '@/lib/requestStore'
import { portalRequestHelloLabel } from '@/domain/portalClientApp'

function draftFromRecord(row: TripRequestRecord): TripRequestDraft {
  return {
    email: row.email,
    client_id: row.client_id,
    client_name: row.client_name,
    timing: row.timing,
    direction: row.direction,
    hours_on_ground: row.hours_on_ground,
    service_mode: row.service_mode,
    legs: row.legs.map((l) => ({ ...l })),
    return_legs: row.return_legs.map((l) => ({ ...l })),
    cargo_only: row.cargo_only,
    pax: row.pax.map((p) => ({ ...p })),
    pax_details_deferred: row.pax_details_deferred,
    hazmat: row.hazmat,
    cargo_notes: row.cargo_notes,
    cargo_weight_lbs: row.cargo_weight_lbs,
    dim_unit: row.dim_unit,
    notes: row.notes,
    po_number: row.po_number,
    declared_value_usd: row.declared_value_usd,
    hard_deadline_at: row.hard_deadline_at,
    forklift_recommended: row.forklift_recommended,
    forklift_required: row.forklift_required,
    cargo_dims_status: row.cargo_dims_status,
    urgent_phone: row.urgent_phone,
  }
}

export default function PortalRequestPage() {
  const { signedIn, loading: authLoading } = usePortalSession()
  const [searchParams] = useSearchParams()
  const entryMode: 'quote' | 'book' =
    searchParams.get('mode') === 'book' ? 'book' : 'quote'
  const restoreId = searchParams.get('requestId')?.trim() || null
  const fromFastQuote = searchParams.get('from') === 'fast-quote'
  // "Full booking form →" inside the glass portal asks for this page on purpose.
  const wantsFullForm = searchParams.get('full') === '1'

  // Signed-in clients stay inside the glass portal (Request / Quote tabs).
  // The redirect lives in this wrapper so the form below never renders
  // with a different number of hooks between passes.
  if (
    !authLoading &&
    signedIn &&
    !restoreId &&
    !fromFastQuote &&
    !wantsFullForm
  ) {
    return (
      <Navigate
        to={entryMode === 'book' ? '/?panel=book' : '/?panel=quote'}
        replace
      />
    )
  }
  return <PortalRequestForm />
}

function PortalRequestForm() {
  const { signedIn, setSession, session, loading: authLoading } =
    usePortalSession()
  const [searchParams] = useSearchParams()
  const entryMode: 'quote' | 'book' =
    searchParams.get('mode') === 'book' ? 'book' : 'quote'
  const restoreId = searchParams.get('requestId')?.trim() || null
  const fromFastQuote = searchParams.get('from') === 'fast-quote'
  const isNarrow = useMediaQuery('(max-width: 960px)')
  const bookSheet = entryMode === 'book' && isNarrow

  const [done, setDone] = useState<TripRequestRecord | null>(null)
  const [intent, setIntent] = useState<PortalSubmitIntent | null>(null)
  const [softPackage, setSoftPackage] =
    useState<SoftPricingPackageResult | null>(null)
  const [estimating, setEstimating] = useState(false)
  const [hardQuoteDone, setHardQuoteDone] = useState(false)
  /** Desk RingOut outcome from the last hard-quote notify. */
  const [ringStatus, setRingStatus] = useState<{
    live: boolean
    error: string | null
    id: string | null
  } | null>(null)
  /** Spine trip + track after soft/hard connect. */
  const [tripHref, setTripHref] = useState<string | null>(null)
  const [trackHref, setTrackHref] = useState<string | null>(null)
  /** When returning from soft quote, re-seed the form with that submit. */
  const [editDraft, setEditDraft] = useState<TripRequestDraft | null>(null)
  const [formKey, setFormKey] = useState(0)
  const [sessionClient, setSessionClient] = useState<ClientProfile | undefined>()
  const [liveDraft, setLiveDraft] = useState<TripRequestDraft>(() =>
    emptyTripRequestDraft(),
  )
  const [panelNotes, setPanelNotes] = useState('')
  const [formBusy, setFormBusy] = useState(false)
  const [wizardStep, setWizardStep] = useState<1 | 2 | 3>(1)
  const formRef = useRef<TripRequestFormHandle>(null)
  const onboardClient = getPortalClient()
  const client = onboardClient ?? sessionClient
  const companyHello = portalRequestHelloLabel(client?.name)
  const loginNext = encodeURIComponent(
    entryMode === 'book' ? '/portal/request?mode=book' : '/quote',
  )
  const dispatchSees = useMemo(
    () => buildPortalDispatchSees(liveDraft),
    [liveDraft],
  )

  useEffect(() => {
    let cancelled = false
    void (async () => {
      const s = await getPortalAuthSession()
      if (cancelled || !s?.clientId) return
      setPortalClientId(s.clientId)
      const c = getClient(s.clientId)
      if (!cancelled && c) setSessionClient(c)
    })()
    return () => {
      cancelled = true
    }
  }, [])

  // Restore prior soft quote / hard-quote request from home or history.
  useEffect(() => {
    if (!restoreId) return
    const row = getRequest(restoreId)
    if (!row) return
    setDone(row)
    setIntent(row.hard_quote_requested_at ? 'hard_quote' : 'estimate')
    setHardQuoteDone(Boolean(row.hard_quote_requested_at))
    if (row.linked_trip_id) setTripHref(`/portal/trips/${row.linked_trip_id}`)
    if (row.track_token) setTrackHref(`/portal/track/${row.track_token}`)
    const pkg = getRequestSoftPackage(restoreId)
    if (pkg) setSoftPackage(pkg)
  }, [restoreId])

  const initial = useMemo(() => {
    if (editDraft) return editDraft
    const fast = fromFastQuote ? readFastQuoteDraft() : null
    if (fast) {
      clearFastQuoteDraft()
      if (client) {
        return {
          ...fast,
          email:
            fast.email ||
            client.email ||
            client.contacts.find((c) => c.role === 'requester')?.email ||
            '',
          client_id: client.id,
          client_name: client.name,
          urgent_phone:
            fast.urgent_phone || client.profile.front_desk_phone || '',
        }
      }
      return fast
    }
    const base = emptyTripRequestDraft()
    if (!client) return base
    const lane = client.profile.frequent_lanes?.[0]
    return {
      ...base,
      email:
        client.email ||
        client.contacts.find((c) => c.role === 'requester')?.email ||
        '',
      client_id: client.id,
      client_name: client.name,
      urgent_phone: client.profile.front_desk_phone || '',
      legs: lane
        ? [
            {
              ...base.legs[0],
              origin_icao: lane.origin,
              dest_icao: lane.destination,
            },
          ]
        : base.legs,
      hazmat: Boolean(
        client.rules.hazmat_allowed &&
          (client.profile.shipping_flags?.hazmat_sometimes ||
            client.rules.hazmat_notes),
      ),
    }
  }, [client, editDraft, fromFastQuote])

  useEffect(() => {
    setPanelNotes(initial.notes ?? '')
  }, [formKey, initial.notes])

  /** Fresh rough estimates live on /quote — history restore stays here. */
  if (entryMode === 'quote' && !restoreId && !done && !estimating && !softPackage) {
    return <Navigate to="/quote" replace />
  }

  function editTripRequest() {
    if (done) {
      setEditDraft(draftFromRecord(done))
      setFormKey((k) => k + 1)
    }
    setDone(null)
    setIntent(null)
    setSoftPackage(null)
    setEstimating(false)
    setHardQuoteDone(false)
    setTripHref(null)
    setTrackHref(null)
  }

  async function linkSpine(row: TripRequestRecord) {
    const linked = await connectPortalRequestToSpine(row)
    if (!linked) return
    setTripHref(linked.tripHref)
    setTrackHref(linked.trackHref)
    const refreshed = getRequest(row.id)
    if (refreshed) setDone({ ...refreshed })
  }

  async function onSubmit(
    draft: TripRequestDraft,
    submitIntent?: PortalSubmitIntent,
  ) {
    const mode: PortalSubmitIntent = submitIntent ?? 'estimate'
    const row = submitTripRequest(
      {
        ...draft,
        email: draft.email || client?.email || '',
        client_id: draft.client_id || client?.id || '',
        client_name: draft.client_name || client?.name || draft.client_name,
        po_number: '',
        declared_value_usd: '',
      },
      'portal',
      {
        // Soft quotes: email-only cost inquiry — no desk SMS.
        // Hard quote path notifies once via requestHardQuote.
        alert: mode === 'hard_quote' ? 'none' : 'cost_inquiry',
      },
    )
    setDone(row)
    setIntent(mode)
    setHardQuoteDone(false)
    setRingStatus(null)
    setSoftPackage(null)
    setTripHref(null)
    setTrackHref(null)

    if (mode === 'hard_quote') {
      // Await RingOut (ring-desk) + desk email — do not open tel: on the client.
      const result = await requestHardQuote(row.id)
      if (result) {
        setDone({ ...result.row })
        setHardQuoteDone(true)
        setRingStatus({
          live: result.ring_live,
          error: result.ring_error,
          id: result.ring_id,
        })
      }
      await linkSpine(result?.row ?? row)
      return
    }

    setEstimating(true)
    try {
      await linkSpine(row)
      const pkg = await buildSoftPricingForRequest(row)
      setSoftPackage(pkg)
      if (!pkg.error) saveRequestSoftPackage(row.id, pkg)
    } finally {
      setEstimating(false)
    }
  }

  const afterQuoteHref = portalNextHrefAfterQuote({
    signedIn,
    tripHref,
    trackHref,
  })

  if (done && intent === 'hard_quote') {
    const accountHref = signedIn
      ? '/portal'
      : `/portal/login?next=${encodeURIComponent('/portal')}`
    return (
      <WizardShell appNav>
        <div className="portal-glass-strong overflow-hidden rounded-2xl">
          <header className="portal-glass-ink rounded-none border-0 px-5 py-5 text-cream sm:px-6">
            <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-gold">
              Hard quote
            </p>
            <h1 className="mt-2 text-2xl font-semibold tracking-tight">
              Your submission has been submitted
            </h1>
            <p className="mt-1 text-sm text-cream/60">
              Desk has the details and will follow up shortly.
            </p>
          </header>

          <div className="space-y-4 px-5 py-5 sm:px-6">
            <dl className="grid gap-3 text-sm sm:grid-cols-2">
              <div>
                <dt className="text-[11px] font-semibold uppercase tracking-[0.14em] text-muted">
                  Reference
                </dt>
                <dd className="avionic mt-1 font-semibold text-ink">
                  R-{done.ref}
                </dd>
              </div>
              <div>
                <dt className="text-[11px] font-semibold uppercase tracking-[0.14em] text-muted">
                  Route
                </dt>
                <dd className="mt-1 font-medium text-ink">{done.lane}</dd>
              </div>
              <div className="sm:col-span-2">
                <dt className="text-[11px] font-semibold uppercase tracking-[0.14em] text-muted">
                  Follow-up
                </dt>
                <dd className="mt-1 text-ink">
                  We&apos;ll reply at{' '}
                  <span className="font-medium">
                    {done.email || 'your email'}
                  </span>
                  . Typical quote time is 10–15 minutes. Desk alert:{' '}
                  <span className="avionic font-medium">{BRAND_PHONE}</span>.
                </dd>
              </div>
              {done.summary ? (
                <div className="sm:col-span-2">
                  <dt className="text-[11px] font-semibold uppercase tracking-[0.14em] text-muted">
                    Summary
                  </dt>
                  <dd className="mt-1 text-ink/80">{done.summary}</dd>
                </div>
              ) : null}
              <div className="sm:col-span-2">
                <dt className="text-[11px] font-semibold uppercase tracking-[0.14em] text-muted">
                  Desk ring
                </dt>
                <dd className="mt-1 text-sm">
                  {ringStatus?.live ? (
                    <span className="font-medium text-[#2E7D32]">
                      RingOut sent to {BRAND_PHONE}
                      {ringStatus.id ? (
                        <span className="avionic text-muted">
                          {' '}
                          · id {ringStatus.id}
                        </span>
                      ) : null}
                    </span>
                  ) : ringStatus?.error ? (
                    <span className="font-medium text-[#C0392B]">
                      {ringStatus.error}
                    </span>
                  ) : (
                    <span className="text-muted">
                      Desk ring status unavailable for this submit.
                    </span>
                  )}
                </dd>
              </div>
            </dl>

            <div className="grid gap-3 border-t border-border/60 pt-4 sm:grid-cols-2">
              <Link
                to={accountHref}
                className="inline-flex min-h-12 items-center justify-center rounded-lg bg-gold px-4 text-sm font-semibold text-ink hover:bg-gold-lt"
              >
                {signedIn ? 'Go to my account' : 'Sign into your account'}
              </Link>
              <button
                type="button"
                onClick={editTripRequest}
                className="portal-glass-row inline-flex min-h-12 items-center justify-center rounded-xl px-4 text-sm font-semibold text-ink"
              >
                Back to request page
              </button>
            </div>

            <p className="text-center text-xs text-muted">
              Need us now?{' '}
              <a
                href={`tel:${BRAND_PHONE_E164}`}
                className="font-semibold text-gold hover:text-gold-lt"
              >
                Call {BRAND_PHONE}
              </a>
            </p>
          </div>
        </div>
      </WizardShell>
    )
  }

  if (done) {
    return (
      <WizardShell wide flushTop appNav>
        {estimating && (
          <div className="portal-glass-strong mt-6 rounded-2xl px-5 py-8 text-sm text-muted">
            Building soft pricing across aircraft classes…
          </div>
        )}
        {!estimating && softPackage?.error && (
          <div className="portal-glass-strong mt-6 space-y-3 rounded-2xl p-5 text-ink sm:p-6">
            <h1 className="text-2xl font-semibold">Soft estimate</h1>
            <p className="text-sm text-late">{softPackage.error}</p>
            <p className="text-xs text-muted">
              Ref <span className="avionic text-ink">R-{done.ref}</span> ·{' '}
              {done.lane}
            </p>
            <button
              type="button"
              onClick={editTripRequest}
              className="text-sm font-semibold text-gold"
            >
              ← Edit trip request
            </button>
          </div>
        )}
        {!estimating &&
          softPackage &&
          !softPackage.error &&
          softPackage.classes.length > 0 && (
            <SoftPricingPackageView
              pkg={softPackage}
              requestRef={done.ref}
              lane={done.lane}
              onEditTrip={editTripRequest}
              hardQuoteDone={hardQuoteDone || Boolean(done.hard_quote_requested_at)}
              hardQuoteEmail={done.email || undefined}
              onHardQuote={() => {
                void (async () => {
                  const result = await requestHardQuote(done.id)
                  if (result) {
                    setDone({ ...result.row })
                    setHardQuoteDone(true)
                    setRingStatus({
                      live: result.ring_live,
                      error: result.ring_error,
                      id: result.ring_id,
                    })
                  }
                })()
              }}
            />
          )}
        {!estimating &&
        softPackage &&
        !softPackage.error &&
        (tripHref || trackHref) ? (
          <div className="mt-4 px-1 sm:px-0">
            <Link
              to={afterQuoteHref}
              className="portal-glass-row flex w-full items-center justify-center rounded-xl px-4 py-3 text-sm font-semibold text-ink"
            >
              Open on My trips / tracking →
            </Link>
          </div>
        ) : null}
        {!signedIn &&
        done.email?.includes('@') &&
        !estimating &&
        softPackage &&
        !softPackage.error ? (
          <div className="mt-6 px-1 sm:px-0">
            <PortalOneClickLogin
              email={done.email}
              onSignedIn={setSession}
              nextHref={afterQuoteHref}
              title="Keep this quote on your trips list"
              hint="Verified desk email — one tap opens your company trips and this quote."
            />
          </div>
        ) : null}
      </WizardShell>
    )
  }

  const form = (
    <TripRequestForm
      key={`${client?.id ?? 'anon'}-${formKey}-${entryMode}-${bookSheet ? 'sheet' : 'desk'}`}
      ref={formRef}
      variant="portal"
      initial={initial}
      portalWizard={entryMode !== 'book' || bookSheet}
      portalEntryMode={entryMode}
      hidePortalActions={entryMode === 'book' && !bookSheet}
      compactWizard={bookSheet}
      onDraftChange={setLiveDraft}
      onBusyChange={setFormBusy}
      onWizardStepChange={setWizardStep}
      onSubmit={(draft, submitIntent) => {
        void onSubmit(
          {
            ...draft,
            notes:
              entryMode === 'book' && !bookSheet
                ? panelNotes.trim() || draft.notes
                : draft.notes,
          },
          submitIntent,
        )
      }}
    />
  )

  if (entryMode === 'book') {
    return (
      <PortalGuestHardQuoteLayout
        signedIn={signedIn}
        loginHref={`/portal/login?next=${loginNext}`}
        sheet={bookSheet}
        wizardStep={wizardStep}
        cargoOnly={liveDraft.cargo_only}
        onCargoOnly={(cargoOnly) => {
          const cur = formRef.current?.getDraft() ?? liveDraft
          const next = syncLegPayloadFromCargoOnly({
            ...cur,
            cargo_only: cargoOnly,
            pax_details_deferred: cargoOnly
              ? false
              : cur.pax_details_deferred,
            pax: cargoOnly ? [] : cur.pax,
          })
          setLiveDraft(next)
          setEditDraft(next)
          setFormKey((k) => k + 1)
        }}
        dispatch={dispatchSees}
        notes={panelNotes}
        onNotes={setPanelNotes}
        busy={formBusy}
        onRequestNow={() => formRef.current?.submitIntent('hard_quote')}
      >
        {form}
      </PortalGuestHardQuoteLayout>
    )
  }

  return (
    <WizardShell appNav>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2 text-sm">
        <Link to="/portal" className="font-semibold text-gold">
          ← Portal
        </Link>
        {authLoading ? (
          <p className="text-ink/50">Checking session…</p>
        ) : signedIn ? (
          <p className="text-ink">
            <span className="font-semibold">{companyHello}</span>
            <span className="text-ink/50"> · </span>
            <Link
              to="/portal"
              className="font-semibold text-ink underline decoration-gold/60 underline-offset-2"
            >
              My trips
            </Link>
          </p>
        ) : (
          <p className="text-ink/70">
            Already moving?{' '}
            <Link
              to={`/portal/login?next=${loginNext}`}
              className="font-semibold text-ink underline"
            >
              Sign in
            </Link>
          </p>
        )}
      </div>

      <div className="portal-glass-strong overflow-hidden rounded-2xl">
        <header className="portal-glass-ink flex flex-wrap items-start justify-between gap-3 rounded-none border-0 px-5 py-5 text-cream sm:px-6">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight">
              {signedIn && client?.name?.trim()
                ? `Request for ${client.name.trim()}`
                : 'Get a rough quote'}
            </h1>
            <p className="mt-1 text-sm text-cream/60">
              {signedIn
                ? 'Three quick steps. Our team quotes in 10–15 minutes.'
                : 'Three quick steps. Soft pricing first, then push to a hard quote if it fits.'}
            </p>
            {signedIn && session?.email ? (
              <p className="mt-2 text-[11px] text-cream/45">
                Signed in as{' '}
                <span className="avionic text-cream/70">{session.email}</span>
              </p>
            ) : null}
          </div>
          <a
            href={`tel:${BRAND_PHONE_E164}`}
            className="inline-flex items-center gap-2 rounded-full border border-cream/15 bg-cream/5 px-3 py-1.5 text-[11px] text-cream/85 backdrop-blur"
          >
            <span
              className="h-1.5 w-1.5 rounded-full bg-[#2E7D32]"
              aria-hidden
            />
            Dispatch online ·{' '}
            <span className="font-semibold text-gold">{BRAND_PHONE}</span>
          </a>
        </header>
        <div className="px-4 py-5 sm:px-6">{form}</div>
      </div>
    </WizardShell>
  )
}

function WizardShell(props: {
  children: React.ReactNode
  wide?: boolean
  /** Soft-quote sticky banner sits flush to the viewport top. */
  flushTop?: boolean
  /** Signed-in client app bottom tabs (mobile). */
  appNav?: boolean
}) {
  return (
    <PortalGlassGuestShell
      kicker={props.wide ? 'Soft estimate' : 'Book a trip'}
      title={
        props.wide
          ? 'Your rough numbers'
          : "Let's get your freight moving"
      }
      subtitle={
        props.wide
          ? 'Same glass portal as login — send to the desk when you’re ready.'
          : 'Full form · hard quote in 10–15 min. Matches the signed-in Request tab.'
      }
    >
      <div
        className={[
          props.flushTop ? 'pt-0' : '',
          props.wide ? 'max-w-none' : '',
        ]
          .filter(Boolean)
          .join(' ')}
      >
        {props.children}
      </div>
    </PortalGlassGuestShell>
  )
}
