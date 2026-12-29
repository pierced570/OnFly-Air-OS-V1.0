import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useMemo,
  useState,
  useSyncExternalStore,
  type FormEvent,
} from 'react'
import { AirportSelect } from '@/components/AirportSelect'
import { AIR_REQUEST, customerServiceModes } from '@/domain/brokerAuthority'
import { useGroundQuotesAllowed } from '@/lib/useBrokerAuthority'
import { DimUnitToggle } from '@/components/DimUnitToggle'
import { DimsTripleInput } from '@/components/DimsTripleInput'
import { NumericDraftInput } from '@/components/NumericDraftInput'
import PhoneInput from '@/components/PhoneInput'
import {
  ASAP_MAX_HOURS,
  applyLegPayload,
  cargoPiecesFromDraft,
  draftIncludesCargo,
  draftIncludesPax,
  draftNeedsPerLegPayload,
  emptyTripRequestDraft,
  foldPerLegPayloadIntoDraft,
  forkliftFromDraft,
  itineraryLegs,
  newLeg,
  patchItineraryLeg,
  payloadFromFlags,
  syncLegPayloadFromCargoOnly,
  syncReturnLegs,
  validateTripRequest,
  type CargoDimsStatus,
  type TripRequestDraft,
  type TripLegDraft,
  type PaxRow,
} from '@/domain/tripRequest'
import { TripRequestLegPayloadSection } from '@/components/TripRequestLegPayloadSection'
import { BRAND_PHONE } from '@/domain/brand'
import {
  STANDARD_TOOLING,
  composeStandardCargoDims,
  STANDARD_CARGO_DEFAULTS,
  isStandardToolingPieces,
} from '@/domain/standardTooling'
import { portalRequestAutofillFromEmail } from '@/domain/portalRequestAutofill'
import {
  addSessionClient,
  listSessionClients,
  subscribeClients,
} from '@/lib/requestStore'
import {
  listClients as listDirectoryClients,
  subscribeClients as subscribeDirectoryClients,
} from '@/lib/clientStore'

export type PortalSubmitIntent = 'estimate' | 'hard_quote'

type Variant = 'portal' | 'dispatch'

type Props = {
  variant: Variant
  initial?: Partial<TripRequestDraft>
  /** Dispatch / legacy single submit label. Ignored when portalDualActions. */
  submitLabel?: string
  /** Portal: ballpark vs quote-now dual CTAs. */
  portalDualActions?: boolean
  /**
   * Portal three-step wizard (Contact & service → Route & timing → Cargo & notes).
   * Implies portalDualActions on the last step.
   */
  portalWizard?: boolean
  /**
   * Landing entry: quote → soft estimate first; book → hard quote first.
   * Both still support soft → hard like existing portal tech.
   */
  portalEntryMode?: 'quote' | 'book'
  /** Live draft for guest hard-quote "What dispatch sees" rail. */
  onDraftChange?: (draft: TripRequestDraft) => void
  /** Hide notes + dual CTAs when the glass chrome owns those. */
  hidePortalActions?: boolean
  /** Busy state for an external CTA (guest hard-quote rail). */
  onBusyChange?: (busy: boolean) => void
  /** Guest hard-quote mobile sheet progress (1–3). */
  onWizardStepChange?: (step: 1 | 2 | 3) => void
  /**
   * Mobile book sheet: bar progress lives in layout; form uses g-btn CTAs
   * and a single hard-quote action on the last step.
   */
  compactWizard?: boolean
  onSubmit: (
    draft: TripRequestDraft,
    intent?: PortalSubmitIntent,
  ) => void | Promise<void>
}

export type TripRequestFormHandle = {
  submitIntent: (intent: PortalSubmitIntent) => void
  getDraft: () => TripRequestDraft
}

const DESK_INPUT =
  'mt-1 w-full rounded-md border border-border bg-surface-2 px-3 py-2 text-sm text-[var(--text)] outline-none focus:border-gold'
const PORTAL_INPUT =
  'portal-glass-input mt-1 w-full rounded-xl px-3 py-2.5 text-sm text-ink outline-none'
/** Dark glass hard-quote (book) — matches ofa-guest-hq panel, not cream portal. */
const DARK_BOOK_INPUT =
  'mt-1 w-full rounded-xl border border-white/15 bg-black/45 px-3 py-2.5 text-sm text-[#F4F2EC] outline-none placeholder:text-[#8A8A90] focus:border-gold'
const labelCls = 'block text-xs font-medium text-muted'
const deskSegBtn = (on: boolean) =>
  [
    'flex-1 rounded-md px-3 py-2 text-sm font-medium transition-colors',
    on ? 'bg-gold text-ink' : 'bg-surface-2 text-muted hover:text-[var(--text)]',
  ].join(' ')
const portalSegBtn = (on: boolean) =>
  [
    'flex-1 rounded-xl px-3 py-2 text-sm font-medium transition-colors',
    on
      ? 'bg-gold text-ink'
      : 'portal-glass-row text-muted hover:text-ink',
  ].join(' ')
const darkBookSegBtn = (on: boolean) =>
  [
    'flex-1 rounded-xl px-3 py-2 text-sm font-medium transition-colors border',
    on
      ? 'border-gold bg-gold/15 text-[#F4F2EC]'
      : 'border-white/12 bg-white/[0.04] text-[#A8A8AE] hover:border-gold/40 hover:text-[#F4F2EC]',
  ].join(' ')
const portalChoiceOff = 'portal-glass-row text-ink hover:border-gold/50'
const darkBookChoiceOff =
  'border-white/12 bg-white/[0.04] text-[#A8A8AE] hover:border-gold/40 hover:text-[#F4F2EC]'
const portalCard = 'portal-glass-strong rounded-2xl'
const darkBookCard =
  'rounded-2xl border border-white/12 bg-black/40 shadow-none'

function updateLeg(
  legs: TripLegDraft[],
  id: string,
  patch: Partial<TripLegDraft>,
): TripLegDraft[] {
  return legs.map((l) => (l.id === id ? { ...l, ...patch } : l))
}

/** Patch outbound legs and keep return routes mirrored when round trip. */
function withOutboundLegs(
  d: TripRequestDraft,
  legs: TripLegDraft[],
): TripRequestDraft {
  const next = { ...d, legs }
  if (d.direction === 'round_trip') {
    next.return_legs = syncReturnLegs(legs, d.return_legs)
  }
  return next
}

export const TripRequestForm = forwardRef<TripRequestFormHandle, Props>(
  function TripRequestForm(
  {
  variant,
  initial,
  submitLabel,
  portalDualActions = false,
  portalWizard = false,
  portalEntryMode = 'quote',
  onDraftChange,
  hidePortalActions = false,
  onBusyChange,
  onWizardStepChange,
  compactWizard = false,
  onSubmit,
},
  ref,
) {
  const [draft, setDraft] = useState<TripRequestDraft>(() => {
    const base = emptyTripRequestDraft()
    const cargoOnly = initial?.cargo_only ?? base.cargo_only
    const normalizeLegs = (legs: TripLegDraft[]) =>
      legs.map((l) => ({
        ...newLeg(),
        ...l,
        payload:
          l.payload ??
          (cargoOnly ? ('cargo' as const) : ('pax' as const)),
        pax: l.pax ?? [],
        cargo_notes: l.cargo_notes ?? '',
        cargo_weight_lbs: l.cargo_weight_lbs ?? '',
        cargo_dims_status: l.cargo_dims_status ?? 'known',
      }))
    const merged: TripRequestDraft = {
      ...base,
      ...initial,
      legs: normalizeLegs(
        initial?.legs?.length ? initial.legs : base.legs,
      ),
      return_legs: normalizeLegs(initial?.return_legs ?? base.return_legs),
      cargo_dims_status: initial?.cargo_dims_status ?? base.cargo_dims_status,
      urgent_phone: initial?.urgent_phone ?? base.urgent_phone,
    }
    if (
      merged.direction === 'round_trip' &&
      merged.return_legs.length === 0 &&
      merged.legs.length > 0
    ) {
      merged.return_legs = syncReturnLegs(merged.legs, [])
    }
    return merged
  })
  const [showNewClient, setShowNewClient] = useState(false)
  const [newClientName, setNewClientName] = useState('')
  const [newClientEmail, setNewClientEmail] = useState('')
  const [busy, setBusy] = useState(false)
  const [issues, setIssues] = useState<string[]>([])
  const [pendingIntent, setPendingIntent] = useState<PortalSubmitIntent | null>(
    null,
  )
  const wizard = portalWizard && variant === 'portal'
  const dualActions = portalDualActions || wizard
  const [wizardStep, setWizardStep] = useState<1 | 2 | 3>(1)
  const showStep = (s: 1 | 2 | 3) => !wizard || wizardStep === s
  const isPortal = variant === 'portal'
  /** Guest hard-quote book mode sits on dark glass — never cream cards. */
  const darkBook = isPortal && portalEntryMode === 'book'
  const inputCls = darkBook
    ? DARK_BOOK_INPUT
    : isPortal
      ? PORTAL_INPUT
      : DESK_INPUT
  const segBtn = darkBook
    ? darkBookSegBtn
    : isPortal
      ? portalSegBtn
      : deskSegBtn
  const choiceOff = darkBook ? darkBookChoiceOff : portalChoiceOff
  const cardCls = darkBook ? darkBookCard : portalCard
  const calloutCls = darkBook
    ? 'hq-callout mt-2 rounded-md px-3 py-2 text-xs'
    : 'mt-2 rounded-md border border-gold/30 bg-gold/10 px-3 py-2 text-xs text-[var(--text)]'
  const inkCls = darkBook ? 'text-[#F4F2EC]' : 'text-ink'

  useEffect(() => {
    onDraftChange?.(draft)
  }, [draft, onDraftChange])

  useEffect(() => {
    onBusyChange?.(busy)
  }, [busy, onBusyChange])

  useEffect(() => {
    if (wizard) onWizardStepChange?.(wizardStep)
  }, [wizard, wizardStep, onWizardStepChange])

  useImperativeHandle(
    ref,
    () => ({
      submitIntent: (intent) => {
        void handleSubmit(
          { preventDefault() {} } as FormEvent,
          intent,
        )
      },
      getDraft: () => draft,
    }),
    // handleSubmit closes over latest draft via the function declaration below
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [draft],
  )

  const groundOk = useGroundQuotesAllowed()
  // A request here is for a flight, so door service is a van paired with an
  // air shipment: offered to customers with the broker switch on or off.
  const serviceModes = customerServiceModes(variant !== 'portal' || groundOk, AIR_REQUEST)
  const serviceModeAllowed = serviceModes.includes(draft.service_mode)
  useEffect(() => {
    // A draft that arrived asking for door service drops back to airport-to-airport.
    if (!serviceModeAllowed) setDraft((d) => ({ ...d, service_mode: 'a2a' }))
  }, [serviceModeAllowed])

  const needsAddresses =
    draft.service_mode === 'd2d' || draft.service_mode === 'mixed'

  const paxCount = draft.pax.length

  const forkliftPreview = useMemo(() => forkliftFromDraft(draft), [draft])

  const clientOptions = useSyncExternalStore(
    subscribeClients,
    listSessionClients,
    listSessionClients,
  )
  /** Full directory (phones + domains) for portal email autofill. */
  const directoryClients = useSyncExternalStore(
    subscribeDirectoryClients,
    listDirectoryClients,
    listDirectoryClients,
  )

  function applyPortalEmailAutofill(emailRaw: string) {
    if (variant !== 'portal') return
    const hit = portalRequestAutofillFromEmail(
      emailRaw,
      directoryClients.map((c) => ({
        id: c.id,
        name: c.name,
        email: c.email,
        invoice_email: c.invoice_email,
        contacts: c.contacts.map((x) => ({
          email: x.email,
          cell: x.cell,
          name: x.name,
          role: x.role,
        })),
        profile: {
          allowed_email_domains: c.profile.allowed_email_domains ?? null,
          portal_people_only: c.profile.portal_people_only ?? null,
          website: c.profile.website ?? null,
          front_desk_phone: c.profile.front_desk_phone ?? null,
          ops_callback_phone: c.profile.ops_callback_phone ?? null,
        },
      })),
    )
    if (!hit) return
    setDraft((d) => ({
      ...d,
      email: emailRaw.trim().toLowerCase(),
      client_id: hit.client_id,
      client_name: hit.client_name || d.client_name,
      urgent_phone: hit.urgent_phone || d.urgent_phone,
    }))
  }

  function setPaxCount(n: number) {
    const count = Math.max(0, Math.min(20, n))
    setDraft((d) => {
      const next: PaxRow[] = []
      for (let i = 0; i < count; i++) {
        next.push(d.pax[i] ?? { name: '', weight_lbs: '', dob: '' })
      }
      const cargo_only = count === 0 ? d.cargo_only : false
      return syncLegPayloadFromCargoOnly({
        ...d,
        cargo_only,
        pax: next,
      })
    })
  }

  function applyCargoDimsStatus(status: CargoDimsStatus) {
    setDraft((d) => {
      if (status === 'standard') {
        return {
          ...d,
          cargo_dims_status: status,
          cargo_only: true,
          cargo_notes: composeStandardCargoDims(STANDARD_CARGO_DEFAULTS),
          cargo_weight_lbs: Number(STANDARD_CARGO_DEFAULTS.weight),
          dim_unit: 'in',
        }
      }
      if (status === 'not_yet') {
        return {
          ...d,
          cargo_dims_status: status,
          cargo_notes: '',
          cargo_weight_lbs: '',
        }
      }
      return { ...d, cargo_dims_status: status }
    })
  }

  async function handleSubmit(
    e: FormEvent,
    intent: PortalSubmitIntent = 'estimate',
  ) {
    e.preventDefault()
    let next = foldPerLegPayloadIntoDraft({ ...draft })
    // Only a service choice this form offers may be sent.
    if (!serviceModes.includes(next.service_mode)) {
      next = { ...next, service_mode: 'a2a' }
    }
    if (variant === 'dispatch' && !next.email.trim() && next.client_id) {
      const hit = clientOptions.find((c) => c.id === next.client_id)
      if (hit) next = { ...next, email: hit.email }
    }
    if (next.cargo_dims_status === 'standard' && !next.cargo_notes.trim()) {
      next = {
        ...next,
        cargo_notes: composeStandardCargoDims(STANDARD_CARGO_DEFAULTS),
        cargo_weight_lbs: Number(STANDARD_CARGO_DEFAULTS.weight),
      }
    }
    const errs = validateTripRequest(next, {
      requireEmail: variant === 'portal',
      requireClient: variant === 'dispatch',
      // Soft estimate may defer pax identity; hard quote / desk need full details.
      requirePaxDetails:
        intent === 'hard_quote' ||
        variant === 'dispatch' ||
        !next.pax_details_deferred,
    })
    if (variant === 'portal' && !next.client_name?.trim()) {
      errs.push({ field: 'client_name', message: 'Enter your company name' })
    }
    if (errs.length) {
      setIssues(errs.map((i) => i.message))
      return
    }
    setIssues([])
    setBusy(true)
    setPendingIntent(intent)
    try {
      await onSubmit(next, intent)
    } finally {
      setBusy(false)
      setPendingIntent(null)
    }
  }

  function goNextWizard() {
    setIssues([])
    if (wizardStep === 1) {
      if (!draft.email.trim().includes('@')) {
        setIssues(['Enter a work email'])
        return
      }
      if (!draft.client_name?.trim()) {
        setIssues(['Enter your company name'])
        return
      }
      setWizardStep(2)
      return
    }
    if (wizardStep === 2) {
      const hasRoute = draft.legs.some(
        (l) =>
          l.origin_icao.trim() ||
          l.dest_icao.trim() ||
          l.pickup_address.trim() ||
          l.dropoff_address.trim(),
      )
      if (!hasRoute) {
        setIssues(['Add at least an origin / destination or addresses'])
        return
      }
      setWizardStep(3)
    }
  }

  return (
    <form
      onSubmit={(e) =>
        void handleSubmit(e, dualActions ? 'estimate' : 'estimate')
      }
      className="space-y-6"
    >
      {wizard && !compactWizard ? (
        <nav className="flex flex-wrap gap-0 border-b border-border pb-3">
          {(
            [
              [1, 'Contact & service'],
              [2, 'Route & timing'],
              [3, 'Cargo & notes'],
            ] as const
          ).map(([n, label]) => {
            const on = wizardStep === n
            const done = wizardStep > n
            return (
              <button
                key={n}
                type="button"
                onClick={() => {
                  if (done || on) setWizardStep(n)
                }}
                className={[
                  'flex flex-1 items-center gap-2 border-b-2 px-1 pb-2 text-left text-sm',
                  on
                    ? 'border-gold font-semibold text-ink'
                    : done
                      ? 'border-transparent text-ink/70'
                      : 'border-transparent text-muted',
                ].join(' ')}
              >
                <span
                  className={[
                    'flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-semibold',
                    on
                      ? 'bg-ink text-cream'
                      : done
                        ? 'bg-gold/30 text-ink'
                        : 'bg-[#efe9d8] text-muted',
                  ].join(' ')}
                >
                  {n}
                </span>
                <span className="hidden sm:inline">{label}</span>
              </button>
            )
          })}
        </nav>
      ) : null}

      {wizard && compactWizard && wizardStep === 2 ? (
        <button
          type="button"
          onClick={() => setWizardStep(1)}
          className="mb-1 text-left text-sm font-medium text-gold"
        >
          ← Contact &amp; service
        </button>
      ) : null}

      {wizard && compactWizard && wizardStep === 3 ? (
        <button
          type="button"
          onClick={() => setWizardStep(2)}
          className="mb-1 text-left text-sm font-medium text-gold"
        >
          ← Route &amp; timing
        </button>
      ) : null}

      {/* Client / email */}
      {variant === 'portal' && showStep(1) ? (
        <section className="space-y-3">
          {wizard ? (
            <h2 className={`text-base font-semibold ${inkCls}`}>
              Who should we talk to?
            </h2>
          ) : null}
          <div className="grid gap-3 sm:grid-cols-2">
            <label className={labelCls}>
              Your email
              <input
                type="email"
                required={!wizard}
                value={draft.email}
                onChange={(e) => {
                  const value = e.target.value
                  setDraft((d) => ({ ...d, email: value }))
                  applyPortalEmailAutofill(value)
                }}
                onBlur={(e) => applyPortalEmailAutofill(e.target.value)}
                placeholder="you@company.com"
                className={inputCls}
                autoComplete="email"
              />
            </label>
            <label className={labelCls}>
              Company
              <input
                type="text"
                required={!wizard}
                value={draft.client_name ?? ''}
                onChange={(e) =>
                  setDraft((d) => ({ ...d, client_name: e.target.value }))
                }
                placeholder="Your company name"
                className={inputCls}
              />
            </label>
          </div>
          {draft.client_id && draft.client_name?.trim() ? (
            <p className="text-[11px] text-muted">
              Matched{' '}
              <span className="font-medium text-ink">{draft.client_name}</span>{' '}
              from your email — edit anything that looks off.
            </p>
          ) : null}
          <div className="grid gap-3 sm:grid-cols-2">
            <label className={labelCls}>
              Best number for urgent matters
              <PhoneInput
                international
                value={draft.urgent_phone}
                onChange={(e164) =>
                  setDraft((d) => ({ ...d, urgent_phone: e164 }))
                }
                placeholder="(555) 555-5555"
                className={`min-w-0 flex-1 border-0 bg-transparent px-3 py-2.5 font-mono text-sm outline-none ${darkBook ? 'text-[#F4F2EC]' : 'text-[var(--text)]'}`}
                rowClassName={
                  darkBook
                    ? 'mt-1 flex min-w-0 overflow-hidden rounded-xl border border-white/15 bg-black/45 focus-within:border-gold'
                    : isPortal
                      ? 'portal-glass-input mt-1 flex min-w-0 overflow-hidden rounded-xl focus-within:border-gold'
                      : 'mt-1 flex min-w-0 overflow-hidden rounded-md border border-border bg-surface-2 focus-within:border-gold'
                }
                selectClassName={`shrink-0 border-0 border-r border-border bg-transparent px-2 py-2.5 text-sm outline-none ${darkBook ? 'text-[#F4F2EC]' : 'text-[var(--text)]'}`}
                autoComplete="tel"
              />
            </label>
            <div className={`${darkBook ? 'hq-callout' : 'border border-gold/35 bg-gold/10 text-ink/80'} rounded-lg px-3 py-2 text-xs sm:mt-5`}>
              Status updates go to your email. We use the phone only for
              time-critical reach-backs.
            </div>
          </div>
        </section>
      ) : null}
      {variant === 'dispatch' ? (
        <section>
          <div className="flex items-end gap-2">
            <label className={`${labelCls} flex-1`}>
              Client
              <select
                value={draft.client_id ?? ''}
                onChange={(e) => {
                  const id = e.target.value
                  const hit = clientOptions.find((c) => c.id === id)
                  setDraft((d) => ({
                    ...d,
                    client_id: id || null,
                    client_name: hit?.name ?? d.client_name,
                    email: hit?.email ?? d.email,
                  }))
                  setShowNewClient(false)
                }}
                className={inputCls}
              >
                <option value="">Select a client…</option>
                {clientOptions.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
                {draft.client_id?.startsWith('new-') && draft.client_name && (
                  <option value={draft.client_id}>{draft.client_name}</option>
                )}
              </select>
            </label>
            <button
              type="button"
              onClick={() => setShowNewClient((v) => !v)}
              className={
                isPortal
                  ? 'portal-glass-row rounded-xl px-3 py-2 text-sm text-gold'
                  : 'rounded-md border border-border bg-surface-2 px-3 py-2 text-sm text-gold hover:border-gold'
              }
            >
              + New
            </button>
          </div>
          {showNewClient && (
            <div className="mt-2 grid gap-2 sm:grid-cols-[1fr_1fr_auto]">
              <input
                value={newClientName}
                onChange={(e) => setNewClientName(e.target.value)}
                placeholder="Client name"
                className={inputCls}
              />
              <input
                type="email"
                value={newClientEmail}
                onChange={(e) => setNewClientEmail(e.target.value)}
                placeholder="Requester email (optional)"
                className={inputCls}
              />
              <button
                type="button"
                className="rounded-md bg-gold px-3 py-2 text-sm font-medium text-ink"
                onClick={() => {
                  const name = newClientName.trim()
                  if (!name) return
                  const row = addSessionClient(name, newClientEmail)
                  setDraft((d) => ({
                    ...d,
                    client_id: row.id,
                    client_name: row.name,
                    email: row.email || d.email,
                  }))
                  setShowNewClient(false)
                  setNewClientName('')
                  setNewClientEmail('')
                }}
              >
                Add
              </button>
            </div>
          )}
          {clientOptions.length === 0 && !showNewClient && (
            <p className="mt-2 text-xs text-muted">
              No clients yet — use + New to add one.
            </p>
          )}
          <label className={`${labelCls} mt-3`}>
            Requester email
            <input
              type="email"
              value={draft.email}
              onChange={(e) => setDraft((d) => ({ ...d, email: e.target.value }))}
              placeholder="requester@client.com"
              className={inputCls}
            />
          </label>
        </section>
      ) : null}

      {/* Service mode — step 1 */}
      {showStep(1) ? (
      <section>
        {wizard ? (
          <h2 className={`mb-2 text-base font-semibold ${inkCls}`}>
            What kind of move is it?
          </h2>
        ) : (
          <div className="text-xs font-medium uppercase tracking-wider text-muted">
            Service type
          </div>
        )}
        <div className="mt-2 grid gap-2 sm:grid-cols-3">
          {(
            [
              [
                'a2a',
                'Airport → Airport',
                'You handle both ends. Pick by ICAO or city/state; FBO selection happens with dispatch.',
              ],
              [
                'd2d',
                'Door → Door',
                'Give us two addresses. We arrange ground pickup and final delivery.',
              ],
              [
                'mixed',
                'Combination',
                'Ground on one end, your team or an FBO handoff on the other.',
              ],
            ] as const
          )
            .filter(([id]) => serviceModes.includes(id))
            .map(([id, label, blurb]) => (
            <button
              key={id}
              type="button"
              onClick={() => setDraft((d) => ({ ...d, service_mode: id }))}
              className={[
                'rounded-xl border px-3 py-3 text-left transition-colors',
                draft.service_mode === id
                  ? `border-gold bg-gold/15 ${inkCls}`
                  : isPortal
                    ? choiceOff
                    : 'border-border bg-white text-ink hover:border-gold/50',
              ].join(' ')}
            >
              <div className="text-sm font-semibold">{label}</div>
              {wizard ? (
                <p className="mt-1 text-xs text-muted">{blurb}</p>
              ) : null}
            </button>
          ))}
        </div>
        {!wizard && draft.service_mode === 'a2a' ? (
          <p className={calloutCls}>
            Airport-to-airport: pick by ICAO or city/state. FBO selection
            happens in step two with dispatch.
          </p>
        ) : null}
        {!wizard && draft.service_mode === 'd2d' ? (
          <p className={calloutCls}>
            Door-to-door: pickup address → optional departure airport → optional
            destination airport → delivery address. Airports are preferred only —
            dispatch can assign nearer fields from the addresses.
          </p>
        ) : null}
        {draft.service_mode === 'mixed' && !wizard && (
          <p className={calloutCls}>
            Combination: provide ICAOs for the air segment plus pickup and
            delivery addresses for ground legs so we can assign airports and
            routing.
          </p>
        )}
      </section>
      ) : null}

      {/* Legs — step 2 */}
      {showStep(2) ? (
      <>
      {wizard ? (
        <section>
          <h2 className={`mb-2 text-base font-semibold ${inkCls}`}>
            How long until it&apos;s ready?
          </h2>
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              className={[
                'rounded-full border px-5 py-2.5 text-sm font-semibold',
                draft.timing === 'asap'
                  ? `border-gold bg-gold/15 ${inkCls}`
                  : choiceOff,
              ].join(' ')}
              onClick={() => setDraft((d) => ({ ...d, timing: 'asap' }))}
            >
              Within 4 hours
            </button>
            <button
              type="button"
              className={[
                'rounded-full border px-5 py-2.5 text-sm font-semibold',
                draft.timing === 'scheduled'
                  ? `border-gold bg-gold/15 ${inkCls}`
                  : choiceOff,
              ].join(' ')}
              onClick={() => setDraft((d) => ({ ...d, timing: 'scheduled' }))}
            >
              Pick date &amp; time
            </button>
            {draft.timing === 'asap' ? (
              <p className="text-xs text-muted sm:max-w-xs">
                ASAP means ready within {ASAP_MAX_HOURS} hours — we target the
                next available aircraft.
              </p>
            ) : null}
          </div>
        </section>
      ) : null}

      <section>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div>
            {variant !== 'portal' ? (
              <div className="flex rounded-lg border border-border bg-surface-2 p-0.5">
                <button
                  type="button"
                  className={segBtn(draft.timing === 'asap')}
                  onClick={() => setDraft((d) => ({ ...d, timing: 'asap' }))}
                >
                  ASAP
                </button>
                <button
                  type="button"
                  className={segBtn(draft.timing === 'scheduled')}
                  onClick={() =>
                    setDraft((d) => ({ ...d, timing: 'scheduled' }))
                  }
                >
                  Scheduled
                </button>
              </div>
            ) : wizard ? (
              <h2 className={`text-base font-semibold ${inkCls}`}>
                Outbound route
              </h2>
            ) : null}
          </div>
          <button
            type="button"
            onClick={() =>
              setDraft((d) => {
                const prev = d.legs[d.legs.length - 1]
                return withOutboundLegs(d, [
                  ...d.legs,
                  newLeg({
                    origin_icao: prev?.dest_icao ?? '',
                    payload: prev?.payload ?? (d.cargo_only ? 'cargo' : 'pax'),
                  }),
                ])
              })
            }
            className={
              wizard
                ? 'rounded-md bg-gold/15 px-2.5 py-1 text-sm font-semibold text-gold hover:bg-gold/25'
                : 'text-sm font-medium text-gold hover:text-gold-lt'
            }
          >
            {wizard ? '+ Add stop' : '+ Add Stop'}
          </button>
        </div>

        {!wizard ? (
          <div className="mb-2 text-xs font-medium uppercase tracking-wider text-muted">
            Outbound
          </div>
        ) : null}
        <div className="space-y-4">
          {draft.legs.map((leg, idx) => (
            <div
              key={leg.id}
              className={[
                'relative rounded-xl border p-4',
                darkBook || wizard
                  ? cardCls
                  : 'border-border bg-surface-2',
              ].join(' ')}
            >
              <div className="mb-3 flex items-center justify-between">
                <div
                  className={
                    darkBook || wizard
                      ? 'text-[11px] font-semibold uppercase tracking-[0.14em] text-gold'
                      : 'text-sm font-semibold text-[var(--text)]'
                  }
                >
                  {darkBook || wizard ? `LEG ${idx + 1}` : `Leg ${idx + 1}`}
                </div>
                {draft.legs.length > 1 && (
                  <button
                    type="button"
                    aria-label={`Remove leg ${idx + 1}`}
                    className="text-muted hover:text-late"
                    onClick={() =>
                      setDraft((d) =>
                        withOutboundLegs(
                          d,
                          d.legs.filter((l) => l.id !== leg.id),
                        ),
                      )
                    }
                  >
                    ✕
                  </button>
                )}
              </div>
              {needsAddresses && draft.service_mode === 'd2d' ? (
                <div className="mb-3 space-y-3">
                  <div
                    className={[
                      'flex flex-wrap items-center gap-1.5 rounded-md border border-dashed border-border px-3 py-2 text-[10px] uppercase tracking-wider text-muted',
                      darkBook ? 'bg-white/[0.04]' : 'bg-cream/40',
                    ].join(' ')}
                  >
                    <span className={darkBook ? 'text-[#F4F2EC]' : 'text-[var(--text)]'}>
                      Pickup
                    </span>
                    <span className="text-gold" aria-hidden>
                      →
                    </span>
                    <span>Optional departure airport</span>
                    <span className="text-gold" aria-hidden>
                      →
                    </span>
                    <span>Optional destination airport</span>
                    <span className="text-gold" aria-hidden>
                      →
                    </span>
                    <span className={darkBook ? 'text-[#F4F2EC]' : 'text-[var(--text)]'}>
                      Delivery
                    </span>
                  </div>
                  <label className={labelCls}>
                    Pickup address
                    <input
                      value={leg.pickup_address}
                      onChange={(e) =>
                        setDraft((d) =>
                          withOutboundLegs(
                            d,
                            updateLeg(d.legs, leg.id, {
                              pickup_address: e.target.value,
                              pickup_tbd: false,
                            }),
                          ),
                        )
                      }
                      placeholder="Street, city, state, ZIP"
                      required
                      className={inputCls}
                    />
                  </label>
                  <div className="flex justify-center text-gold" aria-hidden>
                    ↓
                  </div>
                  <div
                    className={
                      isPortal
                        ? (darkBook ? 'rounded-xl border border-white/12 bg-black/35 p-3' : 'portal-glass rounded-xl p-3')
                        : 'rounded-lg border border-border bg-ink/5 p-3'
                    }
                  >
                    <AirportSelect
                      label="Preferred departure airport (optional)"
                      optional
                      value={leg.origin_icao}
                      inputClassName={
                        isPortal
                          ? (darkBook ? DARK_BOOK_INPUT.replace('mt-1 w-full ', '') : 'portal-glass-input text-ink')
                          : 'bg-surface-2 text-[var(--text)]'
                      }
                      onChange={(icao) =>
                        setDraft((d) =>
                          withOutboundLegs(
                            d,
                            updateLeg(d.legs, leg.id, { origin_icao: icao }),
                          ),
                        )
                      }
                    />
                  </div>
                  <div className="flex justify-center text-gold" aria-hidden>
                    ↓
                  </div>
                  <div
                    className={
                      isPortal
                        ? (darkBook ? 'rounded-xl border border-white/12 bg-black/35 p-3' : 'portal-glass rounded-xl p-3')
                        : 'rounded-lg border border-border bg-ink/5 p-3'
                    }
                  >
                    <AirportSelect
                      label="Preferred destination airport (optional)"
                      optional
                      value={leg.dest_icao}
                      inputClassName={
                        isPortal
                          ? (darkBook ? DARK_BOOK_INPUT.replace('mt-1 w-full ', '') : 'portal-glass-input text-ink')
                          : 'bg-surface-2 text-[var(--text)]'
                      }
                      onChange={(icao) =>
                        setDraft((d) =>
                          withOutboundLegs(
                            d,
                            updateLeg(d.legs, leg.id, { dest_icao: icao }),
                          ),
                        )
                      }
                    />
                  </div>
                  <div className="flex justify-center text-gold" aria-hidden>
                    ↓
                  </div>
                  <label className={labelCls}>
                    Delivery address
                    <input
                      value={leg.dropoff_address}
                      onChange={(e) =>
                        setDraft((d) =>
                          withOutboundLegs(
                            d,
                            updateLeg(d.legs, leg.id, {
                              dropoff_address: e.target.value,
                              dropoff_tbd: false,
                            }),
                          ),
                        )
                      }
                      placeholder="Street, city, state, ZIP"
                      required
                      className={inputCls}
                    />
                  </label>
                </div>
              ) : needsAddresses ? (
                <div className="mb-3 grid gap-3 sm:grid-cols-2">
                  <label className={labelCls}>
                    Pickup address
                    <input
                      value={leg.pickup_address}
                      onChange={(e) =>
                        setDraft((d) =>
                          withOutboundLegs(
                            d,
                            updateLeg(d.legs, leg.id, {
                              pickup_address: e.target.value,
                              pickup_tbd: false,
                            }),
                          ),
                        )
                      }
                      placeholder="Street, city, state, ZIP"
                      required
                      className={inputCls}
                    />
                    <span className="mt-1 block text-[11px] text-muted">
                      Used to assign origin airport
                    </span>
                  </label>
                  <label className={labelCls}>
                    Delivery address
                    <input
                      value={leg.dropoff_address}
                      onChange={(e) =>
                        setDraft((d) =>
                          withOutboundLegs(
                            d,
                            updateLeg(d.legs, leg.id, {
                              dropoff_address: e.target.value,
                              dropoff_tbd: false,
                            }),
                          ),
                        )
                      }
                      placeholder="Street, city, state, ZIP"
                      required
                      className={inputCls}
                    />
                    <span className="mt-1 block text-[11px] text-muted">
                      Used to assign destination airport
                    </span>
                  </label>
                </div>
              ) : null}

              <div className="grid gap-3 sm:grid-cols-2">
                {(draft.service_mode === 'a2a' ||
                  draft.service_mode === 'mixed') && (
                  <>
                    <AirportSelect
                      label="Origin"
                      value={leg.origin_icao}
                      required
                      inputClassName={
                        isPortal
                          ? (darkBook ? DARK_BOOK_INPUT.replace('mt-1 w-full ', '') : 'portal-glass-input text-ink')
                          : 'bg-surface-2 text-[var(--text)]'
                      }
                      onChange={(icao) =>
                        setDraft((d) =>
                          withOutboundLegs(
                            d,
                            updateLeg(d.legs, leg.id, { origin_icao: icao }),
                          ),
                        )
                      }
                    />
                    <AirportSelect
                      label="Destination"
                      value={leg.dest_icao}
                      required
                      inputClassName={
                        isPortal
                          ? (darkBook ? DARK_BOOK_INPUT.replace('mt-1 w-full ', '') : 'portal-glass-input text-ink')
                          : 'bg-surface-2 text-[var(--text)]'
                      }
                      onChange={(icao) =>
                        setDraft((d) =>
                          withOutboundLegs(
                            d,
                            updateLeg(d.legs, leg.id, { dest_icao: icao }),
                          ),
                        )
                      }
                    />
                  </>
                )}
                {draft.timing === 'scheduled' && (
                  <>
                    <label className={labelCls}>
                      Date
                      <input
                        type="date"
                        value={leg.date}
                        onChange={(e) =>
                          setDraft((d) =>
                            withOutboundLegs(
                              d,
                              updateLeg(d.legs, leg.id, {
                                date: e.target.value,
                              }),
                            ),
                          )
                        }
                        className={inputCls}
                      />
                    </label>
                    <label className={labelCls}>
                      Pickup time
                      <input
                        type="time"
                        value={leg.pickup_time}
                        onChange={(e) =>
                          setDraft((d) =>
                            withOutboundLegs(
                              d,
                              updateLeg(d.legs, leg.id, {
                                pickup_time: e.target.value,
                              }),
                            ),
                          )
                        }
                        className={inputCls}
                      />
                    </label>
                  </>
                )}
              </div>
            </div>
          ))}
        </div>

        <div className="mt-4 flex flex-wrap items-end justify-between gap-4">
          <label
            className={[
              'flex h-11 items-center gap-3 text-sm leading-none',
              darkBook ? 'text-[#F4F2EC]' : 'text-[var(--text)]',
            ].join(' ')}
          >
            <span className="leading-none">Roundtrip</span>
            <button
              type="button"
              role="switch"
              aria-checked={draft.direction === 'round_trip'}
              onClick={() =>
                setDraft((d) => {
                  const on = d.direction !== 'round_trip'
                  return {
                    ...d,
                    direction: on ? 'round_trip' : 'one_way',
                    return_legs: on ? syncReturnLegs(d.legs, d.return_legs) : [],
                    hours_on_ground: on ? d.hours_on_ground : '',
                  }
                })
              }
              className={[
                'relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border-0 p-0 transition-colors',
                draft.direction === 'round_trip'
                  ? 'bg-gold'
                  : darkBook
                    ? 'bg-white/20'
                    : 'bg-border',
              ].join(' ')}
            >
              <span
                className={[
                  'pointer-events-none absolute left-0.5 top-0.5 h-5 w-5 rounded-full shadow transition-transform',
                  darkBook ? 'bg-[#F4F2EC]' : 'bg-surface-2',
                  draft.direction === 'round_trip'
                    ? 'translate-x-5'
                    : 'translate-x-0',
                ].join(' ')}
              />
            </button>
          </label>
          {draft.direction === 'round_trip' && (
            <label className={`${labelCls} min-w-[11rem] flex-1 sm:max-w-xs`}>
              Est. Hours Needed on Ground
              <NumericDraftInput
                min={1}
                className={inputCls}
                value={
                  draft.hours_on_ground === '' ? null : Number(draft.hours_on_ground)
                }
                onValueChange={(n) =>
                  setDraft((d) => ({
                    ...d,
                    hours_on_ground: n == null ? '' : n,
                  }))
                }
              />
            </label>
          )}
        </div>

        {draft.direction === 'round_trip' && (
          <div className="mt-4 space-y-4">
            <div>
              <div className="text-xs font-medium uppercase tracking-wider text-muted">
                Return
              </div>
              <p className="mt-1 text-[11px] text-muted">
                Mirrors outbound in reverse (A→B becomes B→A). Routes update
                when you edit outbound
                {draft.timing === 'scheduled'
                  ? '; set return date and pickup time below.'
                  : '.'}
              </p>
            </div>
            {draft.return_legs.map((leg, idx) => {
              const o =
                leg.origin_icao.trim().toUpperCase() ||
                (leg.pickup_address.trim()
                  ? leg.pickup_address.trim()
                  : '—')
              const dest =
                leg.dest_icao.trim().toUpperCase() ||
                (leg.dropoff_address.trim()
                  ? leg.dropoff_address.trim()
                  : '—')
              return (
                <div
                  key={leg.id}
                  className={
                    darkBook
                      ? 'rounded-xl border border-dashed border-white/20 bg-black/30 p-4'
                      : 'rounded-lg border border-border/80 border-dashed bg-ink/30 p-4'
                  }
                >
                  <div
                    className={`mb-3 text-sm font-semibold ${darkBook ? 'text-[#F4F2EC]' : 'text-[var(--text)]'}`}
                  >
                    Return leg {idx + 1}
                  </div>
                  <div
                    className={`mb-3 flex flex-wrap items-center gap-2 avionic text-sm ${darkBook ? 'text-[#F4F2EC]' : 'text-cream'}`}
                  >
                    <span>{o}</span>
                    <span className="text-gold" aria-hidden>
                      →
                    </span>
                    <span>{dest}</span>
                  </div>
                  {needsAddresses &&
                    (leg.pickup_address.trim() ||
                      leg.dropoff_address.trim()) && (
                      <div className="mb-3 grid gap-2 text-[11px] text-muted sm:grid-cols-2">
                        <div>
                          <span className="uppercase tracking-wider">
                            Pickup
                          </span>
                          <div className="text-[var(--text)]">
                            {leg.pickup_address.trim() || '—'}
                          </div>
                        </div>
                        <div>
                          <span className="uppercase tracking-wider">
                            Delivery
                          </span>
                          <div className="text-[var(--text)]">
                            {leg.dropoff_address.trim() || '—'}
                          </div>
                        </div>
                      </div>
                    )}
                  {draft.timing === 'scheduled' && (
                    <div className="grid gap-3 sm:grid-cols-2">
                      <label className={labelCls}>
                        Date
                        <input
                          type="date"
                          value={leg.date}
                          onChange={(e) =>
                            setDraft((d) => ({
                              ...d,
                              return_legs: updateLeg(d.return_legs, leg.id, {
                                date: e.target.value,
                              }),
                            }))
                          }
                          className={inputCls}
                        />
                      </label>
                      <label className={labelCls}>
                        Pickup time
                        <input
                          type="time"
                          value={leg.pickup_time}
                          onChange={(e) =>
                            setDraft((d) => ({
                              ...d,
                              return_legs: updateLeg(d.return_legs, leg.id, {
                                pickup_time: e.target.value,
                              }),
                            }))
                          }
                          className={inputCls}
                        />
                      </label>
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        )}
      </section>

      {/* Special flags */}
      <section>
        {wizard ? (
          <div className="grid gap-6 sm:grid-cols-2">
            <div>
              <div className="text-xs font-medium uppercase tracking-wider text-muted">
                Special flags
              </div>
              <div className={`mt-2 flex flex-col gap-3 text-sm ${inkCls}`}>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={draft.hazmat}
                    onChange={(e) =>
                      setDraft((d) => ({ ...d, hazmat: e.target.checked }))
                    }
                  />
                  Hazmat
                </label>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={draft.forklift_required}
                    onChange={(e) =>
                      setDraft((d) => ({
                        ...d,
                        forklift_required: e.target.checked,
                        forklift_recommended: e.target.checked,
                      }))
                    }
                  />
                  Forklift required
                </label>
              </div>
            </div>
            <div>
              <div className="flex items-baseline justify-between gap-2">
                <div className="text-xs font-medium uppercase tracking-wider text-muted">
                  Hard deadline
                </div>
                <span className="text-[11px] text-muted">Optional</span>
              </div>
              <label className={`${labelCls} mt-2`}>
                <span className="sr-only">Hard deadline (optional)</span>
                <input
                  type="datetime-local"
                  value={draft.hard_deadline_at}
                  onChange={(e) =>
                    setDraft((d) => ({
                      ...d,
                      hard_deadline_at: e.target.value,
                    }))
                  }
                  className={`${inputCls} avionic`}
                />
              </label>
              {draft.hard_deadline_at ? (
                <button
                  type="button"
                  className="mt-1.5 text-[11px] text-muted underline hover:text-gold"
                  onClick={() =>
                    setDraft((d) => ({ ...d, hard_deadline_at: '' }))
                  }
                >
                  Clear deadline
                </button>
              ) : (
                <p className="mt-1.5 text-[11px] text-muted">
                  Leave blank if there is no hard delivery time.
                </p>
              )}
              {draftNeedsPerLegPayload(draft) ? (
                <p className="mt-3 text-xs text-muted">
                  Round trip / multi-leg: enter passengers and cargo for each
                  leg on the next step.
                </p>
              ) : (
                <>
                  <label
                    className={[
                      'mt-3 flex items-center gap-2 rounded-lg border px-3 py-2.5 text-sm',
                      draft.cargo_only
                        ? `border-gold bg-gold/15 ${inkCls}`
                        : isPortal
                          ? choiceOff
                          : 'border-border bg-white text-[var(--text)]',
                    ].join(' ')}
                  >
                    <input
                      type="checkbox"
                      checked={draft.cargo_only}
                      onChange={(e) => {
                        const cargo_only = e.target.checked
                        setDraft((d) =>
                          syncLegPayloadFromCargoOnly({
                            ...d,
                            cargo_only,
                            pax_details_deferred: cargo_only
                              ? false
                              : d.pax_details_deferred,
                            pax: cargo_only
                              ? []
                              : d.pax.length
                                ? d.pax
                                : [{ name: '', weight_lbs: '', dob: '' }],
                          }),
                        )
                      }}
                    />
                    Cargo only (no passengers)
                  </label>
                  {!draft.cargo_only ? (
                    <label className={`${labelCls} mt-3 max-w-[10rem]`}>
                      Number of passengers
                      <NumericDraftInput
                        integer
                        min={1}
                        max={20}
                        className={inputCls}
                        value={paxCount > 0 ? paxCount : 1}
                        onValueChange={(n) => {
                          if (n == null) return
                          setPaxCount(Math.max(1, n))
                        }}
                      />
                    </label>
                  ) : null}
                </>
              )}
            </div>
          </div>
        ) : (
          <>
            <div className="text-xs font-medium uppercase tracking-wider text-muted">
              Special flags
            </div>
            <div className={`mt-2 flex flex-wrap gap-4 text-sm ${inkCls}`}>
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={draft.hazmat}
                  onChange={(e) =>
                    setDraft((d) => ({ ...d, hazmat: e.target.checked }))
                  }
                />
                Hazmat
              </label>
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={draft.forklift_required}
                  onChange={(e) =>
                    setDraft((d) => ({
                      ...d,
                      forklift_required: e.target.checked,
                      forklift_recommended: e.target.checked,
                    }))
                  }
                />
                Forklift required
              </label>
            </div>
            <div
              className={[
                'mt-3 grid gap-3',
                variant === 'portal' ? 'sm:grid-cols-1' : 'sm:grid-cols-3',
              ].join(' ')}
            >
              {variant !== 'portal' && (
                <>
                  <label className={labelCls}>
                    PO number
                    <input
                      value={draft.po_number}
                      onChange={(e) =>
                        setDraft((d) => ({ ...d, po_number: e.target.value }))
                      }
                      className={inputCls}
                      placeholder="Optional"
                    />
                  </label>
                  <label className={labelCls}>
                    Declared value (USD)
                    <NumericDraftInput
                      min={0}
                      className={`${inputCls} avionic`}
                      value={
                        draft.declared_value_usd === ''
                          ? null
                          : Number(draft.declared_value_usd)
                      }
                      onValueChange={(n) =>
                        setDraft((d) => ({
                          ...d,
                          declared_value_usd: n == null ? '' : n,
                        }))
                      }
                      placeholder="Optional"
                    />
                  </label>
                </>
              )}
              <label className={labelCls}>
                Hard deadline{' '}
                <span className="font-normal normal-case text-muted">
                  (optional)
                </span>
                <input
                  type="datetime-local"
                  value={draft.hard_deadline_at}
                  onChange={(e) =>
                    setDraft((d) => ({
                      ...d,
                      hard_deadline_at: e.target.value,
                    }))
                  }
                  className={`${inputCls} avionic`}
                />
                {draft.hard_deadline_at ? (
                  <button
                    type="button"
                    className="mt-1.5 text-[11px] text-muted underline hover:text-gold"
                    onClick={() =>
                      setDraft((d) => ({ ...d, hard_deadline_at: '' }))
                    }
                  >
                    Clear deadline
                  </button>
                ) : null}
              </label>
            </div>
          </>
        )}
        {draft.hazmat && (
          <p className="mt-2 text-xs text-late">
            Hazmat flagged — dangerous-goods note will be attached for dispatch
            review.
          </p>
        )}
        {forkliftPreview.level !== 'none' && forkliftPreview.label && (
          <p
            className={[
              'mt-2 text-xs',
              forkliftPreview.level === 'required' ? 'text-late' : 'text-gold',
            ].join(' ')}
          >
            {forkliftPreview.label}
          </p>
        )}
      </section>
      </>
      ) : null}

      {/* Cargo / pax — step 3 */}
      {showStep(3) ? (
      <>
      <section className="space-y-3">
        {draftNeedsPerLegPayload(draft) ? (
          <div className="space-y-4">
            <p className="text-xs text-muted">
              Enter passengers and/or cargo for each leg of this trip.
            </p>
            {itineraryLegs(draft).map((leg, idx) => (
              <TripRequestLegPayloadSection
                key={leg.id}
                leg={leg}
                index={idx}
                dimUnit={draft.dim_unit ?? 'in'}
                wizard={wizard}
                variant={variant}
                onPayloadFlags={(hasPax, hasCargo) => {
                  let paxOn = hasPax
                  let cargoOn = hasCargo
                  if (!paxOn && !cargoOn) cargoOn = true
                  const payload = payloadFromFlags(paxOn, cargoOn)
                  if (!payload) return
                  setDraft((d) => applyLegPayload(d, leg.id, payload))
                }}
                onPatch={(patch) =>
                  setDraft((d) => patchItineraryLeg(d, leg.id, patch))
                }
                onDimUnit={(dim_unit) =>
                  setDraft((d) => ({ ...d, dim_unit }))
                }
              />
            ))}
          </div>
        ) : (
          <>
        {!wizard ? (
        <label className="flex items-center gap-2 text-sm text-[var(--text)]">
          <input
            type="checkbox"
            checked={draft.cargo_only}
            onChange={(e) => {
              const cargo_only = e.target.checked
              setDraft((d) =>
                syncLegPayloadFromCargoOnly({
                  ...d,
                  cargo_only,
                  pax_details_deferred: cargo_only
                    ? false
                    : d.pax_details_deferred,
                  pax: cargo_only
                    ? []
                    : d.pax.length
                      ? d.pax
                      : [{ name: '', weight_lbs: '', dob: '' }],
                }),
              )
            }}
          />
          Cargo only (no passengers)
        </label>
        ) : null}

        {draftIncludesPax(draft) && (
          <div
            className={
              isPortal
                ? `space-y-3 rounded-2xl p-4 ${cardCls}`
                : 'space-y-3 rounded-lg border border-border bg-surface-2 p-4'
            }
          >
            <label className={`${labelCls} max-w-[8rem]`}>
              Pax count
              <NumericDraftInput
                integer
                min={1}
                max={20}
                className={inputCls}
                value={paxCount > 0 ? paxCount : null}
                onValueChange={(n) => {
                  if (n == null) return
                  setPaxCount(n)
                }}
              />
            </label>
            <label
              className={[
                'flex items-start gap-2.5 rounded-lg border px-3 py-2.5 text-sm',
                draft.pax_details_deferred
                  ? 'border-gold bg-gold/10 text-ink'
                  : isPortal
                    ? choiceOff
                    : 'border-border bg-white text-[var(--text)]',
              ].join(' ')}
            >
              <input
                type="checkbox"
                className="mt-0.5"
                checked={draft.pax_details_deferred}
                onChange={(e) =>
                  setDraft((d) => ({
                    ...d,
                    pax_details_deferred: e.target.checked,
                  }))
                }
              />
              <span>
                <span className="font-medium">
                  Pax unverified right now — I&apos;ll tell OnFly Air prior to
                  booking
                </span>
                <span className="mt-1 block text-xs text-muted">
                  Soft estimate only needs headcount. Names, estimated weights,
                  and DOBs are required before we can book.
                </span>
              </span>
            </label>
            {draft.pax_details_deferred ? (
              <p className="rounded-md border border-gold/40 bg-gold/5 px-3 py-2 text-xs text-[var(--text)]">
                Holding {paxCount || 1} passenger
                {(paxCount || 1) === 1 ? '' : 's'} without identity details.
                Dispatch will collect name / weight / DOB before booking.
              </p>
            ) : (
              draft.pax.map((p, i) => (
                <div
                  key={i}
                  className="grid gap-2 border-t border-border pt-3 sm:grid-cols-3"
                >
                  <label className={labelCls}>
                    Name
                    <input
                      value={p.name}
                      onChange={(e) =>
                        setDraft((d) => {
                          const pax = [...d.pax]
                          pax[i] = { ...pax[i]!, name: e.target.value }
                          return { ...d, pax }
                        })
                      }
                      className={inputCls}
                    />
                  </label>
                  <label className={labelCls}>
                    Est. weight (lb)
                    <NumericDraftInput
                      integer
                      min={1}
                      className={inputCls}
                      value={p.weight_lbs === '' ? null : Number(p.weight_lbs)}
                      onValueChange={(n) =>
                        setDraft((d) => {
                          const pax = [...d.pax]
                          pax[i] = {
                            ...pax[i]!,
                            weight_lbs: n == null ? '' : n,
                          }
                          return { ...d, pax }
                        })
                      }
                    />
                  </label>
                  <label className={labelCls}>
                    DOB
                    <input
                      type="date"
                      value={p.dob}
                      onChange={(e) =>
                        setDraft((d) => {
                          const pax = [...d.pax]
                          pax[i] = { ...pax[i]!, dob: e.target.value }
                          return { ...d, pax }
                        })
                      }
                      className={inputCls}
                    />
                  </label>
                </div>
              ))
            )}
          </div>
        )}

        {/* Accompanying cargo — tools / equipment that ride with pax */}
        {!draft.cargo_only && (
          <div
            className={
              isPortal
                ? `space-y-3 rounded-2xl p-4 ${cardCls}`
                : 'space-y-3 rounded-lg border border-border bg-surface-2 p-4'
            }
          >
            <div>
              <h2
                className={
                  wizard
                    ? `text-base font-semibold ${inkCls}`
                    : 'text-xs font-medium uppercase tracking-wider text-muted'
                }
              >
                Accompanying cargo
              </h2>
              <p className="mt-1 text-xs text-muted">
                Toolboxes or equipment riding with the team — optional if none.
              </p>
            </div>
            <label
              className={[
                'flex items-start gap-2.5 rounded-lg border px-3 py-2.5 text-sm',
                isStandardToolingPieces(draft.cargo_notes)
                  ? 'border-gold bg-gold/10 text-ink'
                  : isPortal
                    ? choiceOff
                    : 'border-border bg-white text-[var(--text)]',
              ].join(' ')}
            >
              <input
                type="checkbox"
                className="mt-0.5"
                checked={isStandardToolingPieces(draft.cargo_notes)}
                onChange={(e) => {
                  const on = e.target.checked
                  setDraft((d) => {
                    if (on) {
                      return {
                        ...d,
                        cargo_dims_status: 'standard',
                        cargo_notes: composeStandardCargoDims(
                          STANDARD_CARGO_DEFAULTS,
                        ),
                        cargo_weight_lbs: Number(STANDARD_CARGO_DEFAULTS.weight),
                        dim_unit: 'in',
                      }
                    }
                    if (!isStandardToolingPieces(d.cargo_notes)) return d
                    return {
                      ...d,
                      cargo_dims_status: 'known',
                      cargo_notes: '',
                      cargo_weight_lbs: '',
                    }
                  })
                }}
              />
              <span>
                <span className="font-medium">
                  Assume standard box and tooling (12&quot;×12&quot;×12&quot;){' '}
                  {STANDARD_CARGO_DEFAULTS.weight}&nbsp;lbs
                </span>
                <span className="mt-1 block text-xs text-muted">
                  Uncheck to enter custom dims and weight for equipment going
                  with the passengers.
                </span>
              </span>
            </label>
            {!isStandardToolingPieces(draft.cargo_notes) ? (
              <div className="space-y-3">
                <DimUnitToggle
                  value={draft.dim_unit ?? 'in'}
                  onChange={(dim_unit) =>
                    setDraft((d) => ({ ...d, dim_unit }))
                  }
                  hideLabel={wizard}
                  light={wizard}
                />
                <DimsTripleInput
                    tone={isPortal ? 'portal' : 'desk'}
                  value={draft.cargo_notes}
                  unit={draft.dim_unit ?? 'in'}
                  onChange={(cargo_notes) =>
                    setDraft((d) => {
                      const pieces = cargoPiecesFromDraft({
                        ...d,
                        cargo_notes,
                      })
                      const weighted = pieces.filter((p) => p.weight_lbs > 0)
                      const cargo_weight_lbs =
                        weighted.length === pieces.length &&
                        weighted.length > 0
                          ? weighted[0]!.weight_lbs
                          : d.cargo_weight_lbs
                      return {
                        ...d,
                        cargo_notes,
                        cargo_weight_lbs,
                        cargo_dims_status: cargo_notes.trim()
                          ? 'known'
                          : d.cargo_dims_status,
                      }
                    })
                  }
                />
                <label className={`${labelCls} max-w-[10rem]`}>
                  Weight each (lb)
                  <NumericDraftInput
                    min={0}
                    className={`${inputCls} avionic`}
                    value={
                      draft.cargo_weight_lbs === ''
                        ? null
                        : Number(draft.cargo_weight_lbs)
                    }
                    onValueChange={(n) =>
                      setDraft((d) => ({
                        ...d,
                        cargo_weight_lbs: n == null ? '' : n,
                      }))
                    }
                    placeholder="Optional"
                  />
                </label>
              </div>
            ) : (
              <p className="text-xs text-muted">
                Using {STANDARD_TOOLING.summary}. Uncheck above to enter custom
                sizes.
              </p>
            )}
          </div>
        )}

        {draftIncludesCargo(draft) && (



          <div className="space-y-3">
            {variant === 'portal' && (
              <div>
                <h2
                  className={
                    wizard
                      ? `text-base font-semibold ${inkCls}`
                      : 'text-xs font-medium uppercase tracking-wider text-muted'
                  }
                >
                  Cargo dims &amp; weight
                </h2>
                <div
                  className={[
                    'mt-2 grid gap-1 p-1 sm:grid-cols-3',
                    wizard
                      ? (darkBook ? 'rounded-xl border border-white/12 bg-black/35' : 'portal-glass rounded-xl')
                      : 'gap-2 rounded-lg border border-border bg-surface-2',
                  ].join(' ')}
                >
                  {(
                    [
                      ['known', 'I have dims'],
                      ['not_yet', 'Not yet'],
                      ['standard', 'Autofill standard cargo'],
                    ] as const
                  ).map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      onClick={() => applyCargoDimsStatus(id)}
                      className={
                        wizard
                          ? [
                              'rounded-xl px-3 py-2.5 text-sm font-medium transition-colors',
                              draft.cargo_dims_status === id
                                ? 'bg-gold/20 font-semibold text-ink'
                                : 'text-muted hover:text-ink',
                            ].join(' ')
                          : segBtn(draft.cargo_dims_status === id)
                      }
                    >
                      {label}
                    </button>
                  ))}
                </div>
                {draft.cargo_dims_status === 'standard' && (
                  <p className="mt-2 text-xs text-muted">
                    Using {STANDARD_TOOLING.ui_label}:{' '}
                    <span className="avionic text-[var(--text)]">
                      {STANDARD_TOOLING.summary}
                    </span>
                    . Change to “I have dims” to enter custom sizes.
                  </p>
                )}
                {draft.cargo_dims_status === 'not_yet' && (
                  <p className="mt-2 text-xs text-muted">
                    Soft estimate runs now assuming the cargo is small enough to
                    fit every aircraft class. Send real dims later and we&apos;ll
                    refine.
                  </p>
                )}
              </div>
            )}
            {(variant === 'dispatch' ||
              draft.cargo_dims_status === 'known' ||
              draft.cargo_dims_status === 'standard') && (
              <>
                <div
                  className={
                    wizard
                      ? `space-y-3 rounded-2xl p-4 ${cardCls}`
                      : 'space-y-3'
                  }
                >
                  <DimUnitToggle
                    value={draft.dim_unit ?? 'in'}
                    onChange={(dim_unit) =>
                      setDraft((d) => ({ ...d, dim_unit }))
                    }
                    hideLabel={wizard}
                    light={wizard}
                  />
                  <DimsTripleInput
                    tone={isPortal ? 'portal' : 'desk'}
                    value={draft.cargo_notes}
                    unit={draft.dim_unit ?? 'in'}
                    onChange={(cargo_notes) =>
                      setDraft((d) => {
                        const pieces = cargoPiecesFromDraft({
                          ...d,
                          cargo_notes,
                        })
                        const weighted = pieces.filter((p) => p.weight_lbs > 0)
                        const cargo_weight_lbs =
                          weighted.length === pieces.length &&
                          weighted.length > 0
                            ? weighted[0]!.weight_lbs
                            : d.cargo_weight_lbs
                        return {
                          ...d,
                          cargo_notes,
                          cargo_weight_lbs,
                          cargo_dims_status:
                            d.cargo_dims_status === 'not_yet'
                              ? 'known'
                              : d.cargo_dims_status,
                        }
                      })
                    }
                  />
                  {wizard ? (
                    <div className="grid gap-3 sm:grid-cols-2">
                      <div className={calloutCls}>
                        Enter L × W × H per piece. Use{' '}
                        <span className="font-semibold">+ Add cargo</span> when
                        sizes differ.
                      </div>
                      <div className={calloutCls}>
                        Weight (Lb ea) is required. Pieces 100–200 lb → forklift
                        recommended; over 200 lb → forklift required for
                        dispatch.
                      </div>
                    </div>
                  ) : (
                    <p className="text-[11px] text-muted">
                      Weight (Lb ea) is required on every cargo piece. Pieces
                      100–200 lb → forklift recommended; over 200 lb → forklift
                      required for dispatch.
                    </p>
                  )}
                </div>
              </>
            )}
          </div>
        )}
          </>
        )}
      </section>

      {/* Notes — guest hard-quote chrome owns the notes field */}
      {!hidePortalActions ? (
      <section>
        <label className={labelCls}>
          Notes
          <textarea
            value={draft.notes}
            onChange={(e) => setDraft((d) => ({ ...d, notes: e.target.value }))}
            rows={3}
            placeholder="Special handling, access notes, contacts on site…"
            className={inputCls}
          />
        </label>
      </section>
      ) : null}

      {!hidePortalActions && dualActions ? (
        <div className="space-y-5">
          {portalEntryMode === 'quote' ? (
            <>
              <div>
                <button
                  type="button"
                  disabled={busy}
                  onClick={(e) => void handleSubmit(e, 'estimate')}
                  className="w-full rounded-xl bg-gold px-4 py-4 text-sm font-semibold text-ink hover:bg-gold-lt disabled:opacity-50"
                >
                  {busy && pendingIntent === 'estimate'
                    ? 'Estimating…'
                    : 'Get my rough quote'}
                </button>
                <p className="mt-2 text-xs text-muted">
                  Soft pricing from our history — then you can push to a hard
                  quote if it fits.
                </p>
              </div>
              <div>
                <button
                  type="button"
                  disabled={busy}
                  onClick={(e) => {
                    void handleSubmit(e, 'hard_quote')
                  }}
                  className="portal-glass-row w-full rounded-xl border-2 border-ink/30 px-4 py-4 text-sm font-semibold text-ink hover:border-gold/50 disabled:opacity-50"
                >
                  {busy && pendingIntent === 'hard_quote'
                    ? 'Submitting…'
                    : 'Skip — have OnFly quote this NOW'}
                </button>
                <p className="mt-2 text-xs text-muted">
                  Emails the desk and rings{' '}
                  <span className="avionic font-medium text-ink">
                    {BRAND_PHONE}
                  </span>
                  . Typical hard quote 10–15 minutes.
                </p>
              </div>
            </>
          ) : compactWizard ? (
            <div>
              <button
                type="button"
                disabled={busy}
                onClick={(e) => {
                  void handleSubmit(e, 'hard_quote')
                }}
                className="g-btn w-full disabled:opacity-50"
              >
                {busy && pendingIntent === 'hard_quote'
                  ? 'Submitting…'
                  : 'Request this flight NOW'}
              </button>
              <p className="mt-2 text-center text-xs text-muted">
                Our phones ring the moment you send
              </p>
            </div>
          ) : (
            <>
              <div>
                <button
                  type="button"
                  disabled={busy}
                  onClick={(e) => {
                    void handleSubmit(e, 'hard_quote')
                  }}
                  className="w-full rounded-xl bg-ink px-4 py-4 text-sm font-semibold text-gold hover:bg-[#1a1a1a] disabled:opacity-50"
                >
                  {busy && pendingIntent === 'hard_quote'
                    ? 'Submitting…'
                    : 'Request this flight / delivery NOW'}
                </button>
                <p className="mt-2 text-xs text-muted">
                  Submits your details and rings 24-hr ops at{' '}
                  <span className="avionic font-medium text-ink">
                    {BRAND_PHONE}
                  </span>
                  . Typical quote time 10–15 minutes.
                </p>
              </div>
              <div>
                <button
                  type="button"
                  disabled={busy}
                  onClick={(e) => void handleSubmit(e, 'estimate')}
                  className="portal-glass-row w-full rounded-xl border-2 border-gold/50 px-4 py-4 text-sm font-semibold text-ink hover:border-gold disabled:opacity-50"
                >
                  {busy && pendingIntent === 'estimate'
                    ? 'Estimating…'
                    : 'Get a rough quote first'}
                </button>
                <p className="mt-2 text-xs text-muted">
                  Soft pricing first — push to a hard quote from the next
                  screen when you&apos;re ready.
                </p>
              </div>
            </>
          )}
        </div>
      ) : !hidePortalActions ? (
        <button
          type="submit"
          disabled={busy}
          className="w-full rounded-md bg-gold px-4 py-3 text-sm font-semibold text-ink hover:bg-gold-lt disabled:opacity-50"
        >
          {busy ? 'Submitting…' : (submitLabel ?? 'Submit trip request')}
        </button>
      ) : null}
      </>
      ) : null}

      {issues.length > 0 ? (
        <ul className="rounded-md border border-late/40 bg-late/10 px-3 py-2 text-sm text-late">
          {issues.map((m) => (
            <li key={m}>· {m}</li>
          ))}
        </ul>
      ) : null}

      {wizard && wizardStep < 3 ? (
        compactWizard ? (
          <div className="pt-2">
            <button
              type="button"
              className="g-btn w-full"
              onClick={goNextWizard}
            >
              Continue
            </button>
          </div>
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
            <button
              type="button"
              className="portal-glass-row rounded-xl px-5 py-2.5 text-sm disabled:opacity-40"
              disabled={wizardStep === 1}
              onClick={() =>
                setWizardStep((s) => (s === 3 ? 2 : 1) as 1 | 2 | 3)
              }
            >
              Back
            </button>
            <button
              type="button"
              className="rounded-full bg-ink px-8 py-2.5 text-sm font-semibold text-gold hover:bg-[#1a1a1a]"
              onClick={goNextWizard}
            >
              Continue
            </button>
          </div>
        )
      ) : null}

      {wizard && wizardStep === 3 && !compactWizard ? (
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-2">
          <button
            type="button"
            className="portal-glass-row rounded-xl px-5 py-2.5 text-sm"
            onClick={() => setWizardStep(2)}
          >
            Back
          </button>
          <span className="text-xs text-muted">
            Review above, then send it to dispatch.
          </span>
        </div>
      ) : null}
    </form>
  )
},
)

TripRequestForm.displayName = 'TripRequestForm'
