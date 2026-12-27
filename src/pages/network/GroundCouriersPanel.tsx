/**
 * Ground vendor directory inside the Network hub: couriers, hotshots and
 * trucking with their vehicles, home base, radius, rates, insurance and
 * vetting status — plus a "near airport" lookup that ranks who can take a
 * piece (can do it → approved first → closest) with tap-to-call, and the
 * FBOs on that field with a forklift.
 */

import { useSearchParams } from 'react-router-dom'
import {
  useMemo,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type ReactNode,
} from 'react'
import {
  GROUND_VEHICLE_KINDS,
  GROUND_VENDOR_FLAG_LABELS,
  GROUND_VENDOR_STATUSES,
  groundTelHref,
  groundVendorNeedsInfo,
  insuranceState,
  rateSummary,
  vehicleKindLabel,
  vehicleSummary,
  vendorStatusLabel,
  type GroundVehicleKind,
  type GroundVendorStatus,
  type RankedGroundVendor,
} from '@/domain/groundVendors'
import { listFbos, subscribeFbos } from '@/lib/fboStore'
import {
  listGroundCouriers,
  removeGroundCourier,
  resolveGroundHomeBase,
  subscribeGroundCouriers,
  upsertGroundCourier,
  type GroundCourier,
} from '@/lib/groundCourierStore'
import { findGroundSupport } from '@/lib/groundSupport'
import { CopySignupLink, GroundSignupReview } from '@/pages/network/GroundSignupReview'

type VehicleDraft = {
  id: string
  kind: GroundVehicleKind
  payload: string
  l: string
  w: string
  h: string
  liftgate: boolean
}

type Draft = {
  id: string | null
  name: string
  phone: string
  email: string
  status: GroundVendorStatus
  home: string
  radius: string
  is247: boolean
  ratePerMile: string
  rateMin: string
  insurance: string
  areas: string
  notes: string
  lastCall: string
  active: boolean
  vehicles: VehicleDraft[]
}

const num = (v: number | null) => (v == null ? '' : String(v))

function emptyDraft(): Draft {
  return {
    id: null,
    name: '',
    phone: '',
    email: '',
    status: 'new',
    home: '',
    radius: '',
    is247: false,
    ratePerMile: '',
    rateMin: '',
    insurance: '',
    areas: '',
    notes: '',
    lastCall: '',
    active: true,
    vehicles: [],
  }
}

function draftFrom(v: GroundCourier): Draft {
  return {
    id: v.id,
    name: v.name,
    phone: v.phone,
    email: v.email,
    status: v.status,
    home: v.home_icao || v.home_city,
    radius: num(v.service_radius_mi),
    is247: v.is_24_7,
    ratePerMile: num(v.rate_per_mile),
    rateMin: num(v.rate_minimum),
    insurance: v.insurance_expiry ?? '',
    areas: v.service_areas,
    notes: v.notes,
    lastCall: v.last_call_note,
    active: v.active,
    vehicles: v.vehicles.map((x) => ({
      id: x.id,
      kind: x.kind,
      payload: num(x.payload_lbs),
      l: num(x.cargo_l_in),
      w: num(x.cargo_w_in),
      h: num(x.cargo_h_in),
      liftgate: x.liftgate,
    })),
  }
}

const STATUS_CHIP: Record<GroundVendorStatus, string> = {
  approved: 'g-chip g-chip--green',
  want: 'g-chip g-chip--gold',
  new: 'g-chip',
  declined: 'g-chip g-chip--red',
}

const CAN_DO_CHIP = {
  yes: { cls: 'g-chip g-chip--green', label: 'Can do it' },
  maybe: { cls: 'g-chip g-chip--attn', label: 'Check — data missing' },
  no: { cls: 'g-chip g-chip--red', label: 'Cannot' },
} as const

const grid2: CSSProperties = {
  display: 'grid',
  gap: 10,
  gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))',
}

function Field(props: {
  label: string
  children: ReactNode
  hint?: ReactNode
  icao?: boolean
}) {
  return (
    <label style={{ display: 'block', minWidth: 0 }}>
      <span className="g-label">{props.label}</span>
      <span
        className={props.icao ? 'g-field g-field--icao' : 'g-field'}
        style={{ marginTop: 5 }}
      >
        {props.children}
      </span>
      {props.hint}
    </label>
  )
}

function Check(props: {
  on: boolean
  onChange: (v: boolean) => void
  children: ReactNode
}) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={props.on}
      className={props.on ? 'g-check is-on' : 'g-check'}
      onClick={() => props.onChange(!props.on)}
      style={{ width: '100%', textAlign: 'left' }}
    >
      <span className="g-check-box" />
      {props.children}
    </button>
  )
}

function CallLink(props: { phone: string; small?: boolean }) {
  const href = groundTelHref(props.phone)
  if (!href) return <span className="g-chip g-chip--attn">No phone</span>
  return (
    <a
      href={href}
      className="g-btn g-btn--sm"
      style={{ textDecoration: 'none', whiteSpace: 'nowrap' }}
      data-testid="ground-call"
    >
      Call {props.phone}
    </a>
  )
}

function NearAirport(props: { vendorCount: number; initialCode?: string | null }) {
  // A link from the operator finder arrives as ?tab=couriers&at=KCAK&lb=150.
  const [params] = useSearchParams()
  const [code, setCode] = useState(() =>
    (props.initialCode ?? params.get('at') ?? '').toUpperCase(),
  )
  const [weight, setWeight] = useState(() => params.get('lb') ?? '')
  const [l, setL] = useState('')
  const [w, setW] = useState('')
  const [h, setH] = useState('')
  // Re-run when either directory changes.
  const vendors = useSyncExternalStore(
    subscribeGroundCouriers,
    listGroundCouriers,
    listGroundCouriers,
  )
  const fbos = useSyncExternalStore(subscribeFbos, listFbos, listFbos)

  const stop = useMemo(() => {
    void vendors
    void fbos
    if (code.trim().length < 3) return null
    const dims =
      Number(l) > 0 && Number(w) > 0 && Number(h) > 0
        ? { l: Number(l), w: Number(w), h: Number(h) }
        : null
    return findGroundSupport({
      pickupIcao: code,
      weightLbs: Number(weight) > 0 ? Number(weight) : null,
      dims,
    }).pickup
  }, [code, weight, l, w, h, vendors, fbos])

  const ap = stop?.airport ?? null

  return (
    <section className="g-panel g-panel--dense" style={{ padding: 16 }}>
      <h3 className="g-kicker">Near an airport</h3>
      <p className="g-body" style={{ marginTop: 4 }}>
        Type the pickup or drop-off airport and the piece. Vendors are ranked:
        can do it, then approved, then closest.
      </p>
      <div style={{ ...grid2, marginTop: 12 }}>
        <Field
          label="Airport (ICAO or IATA)"
          icao
          hint={
            code.trim().length >= 3 ? (
              <span
                className={ap ? 'g-field-hint' : 'g-field-hint is-pending'}
                style={{ display: 'block' }}
                data-testid="ground-near-airport"
              >
                {ap
                  ? `${ap.icao} — ${ap.city}${ap.state ? `, ${ap.state}` : ''}`
                  : 'Airport not found — distances unavailable'}
              </span>
            ) : undefined
          }
        >
          <input
            value={code}
            onChange={(e) => setCode(e.target.value)}
            placeholder="KCAK"
            maxLength={4}
            data-testid="ground-near-code"
          />
        </Field>
        <Field label="Piece weight (lb)">
          <input
            value={weight}
            onChange={(e) => setWeight(e.target.value)}
            inputMode="decimal"
            placeholder="optional"
            data-testid="ground-near-weight"
          />
        </Field>
        <Field label="Piece L × W × H (in)">
          <input
            value={l}
            onChange={(e) => setL(e.target.value)}
            inputMode="decimal"
            placeholder="L"
            aria-label="Piece length in inches"
          />
          <input
            value={w}
            onChange={(e) => setW(e.target.value)}
            inputMode="decimal"
            placeholder="W"
            aria-label="Piece width in inches"
          />
          <input
            value={h}
            onChange={(e) => setH(e.target.value)}
            inputMode="decimal"
            placeholder="H"
            aria-label="Piece height in inches"
          />
        </Field>
      </div>

      {stop ? (
        <div style={{ marginTop: 14, display: 'grid', gap: 14 }}>
          <div>
            <div className="g-label">
              FBOs on the field · forklift and hours
            </div>
            {stop.fbos.length === 0 ? (
              <p className="g-body" style={{ marginTop: 6 }}>
                No FBO on file at {ap?.icao ?? stop.query}. Add it on the FBO
                tab.
              </p>
            ) : (
              <ul style={listStyle} data-testid="ground-near-fbos">
                {stop.fbos.map((f) => (
                  <li key={f.id} className="g-row" style={rowStyle}>
                    <div className="g-row-txt">
                      <span className="g-row-t">{f.name}</span>
                      <span className="g-row-s">
                        {f.forklift_note} · {f.hours_label}
                      </span>
                    </div>
                    <span
                      className={
                        f.forklift_ok === 'yes'
                          ? 'g-chip g-chip--green'
                          : f.forklift_ok === 'unknown'
                            ? 'g-chip g-chip--attn'
                            : 'g-chip g-chip--red'
                      }
                    >
                      {f.forklift_ok === 'yes'
                        ? 'Forklift OK'
                        : f.forklift_ok === 'unknown'
                          ? 'Forklift — check'
                          : 'No forklift for it'}
                    </span>
                    <CallLink phone={f.phone} />
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div>
            <div className="g-label">Ground vendors, ranked</div>
            {props.vendorCount === 0 ? (
              <p className="g-body" style={{ marginTop: 6 }}>
                No ground vendors yet — add the first one below.
              </p>
            ) : (
              <ul style={listStyle} data-testid="ground-near-results">
                {stop.vendors.map((r, i) => (
                  <RankedRow key={r.vendor.id} rank={i + 1} row={r} />
                ))}
              </ul>
            )}
          </div>
        </div>
      ) : null}
    </section>
  )
}

const listStyle: CSSProperties = {
  listStyle: 'none',
  margin: '8px 0 0',
  padding: 0,
  display: 'grid',
  gap: 8,
}
const rowStyle: CSSProperties = {
  cursor: 'default',
  flexWrap: 'wrap',
  alignItems: 'center',
}

function RankedRow(props: { rank: number; row: RankedGroundVendor }) {
  const { row } = props
  const v = row.vendor
  const can = CAN_DO_CHIP[row.can_do]
  const where =
    row.distance_mi != null
      ? `${Math.round(row.distance_mi)} mi away (straight line)${
          v.home_icao ? ` · base ${v.home_icao}` : v.home_city ? ` · ${v.home_city}` : ''
        }`
      : row.listed_area
        ? 'Distance unknown · service area lists this airport'
        : 'Distance unknown'
  const detail = [
    row.best_vehicle ? vehicleSummary(row.best_vehicle) : null,
    rateSummary(v) || null,
    v.is_24_7 ? '24/7' : null,
  ]
    .filter(Boolean)
    .join(' · ')
  return (
    <li className="g-row" style={rowStyle} data-testid="ground-ranked-row">
      <span
        className="g-mono"
        style={{ color: 'var(--ofa-mute)', width: 18, flexShrink: 0 }}
      >
        {props.rank}
      </span>
      <div className="g-row-txt" style={{ minWidth: 200 }}>
        <span className="g-row-t">{v.name}</span>
        <span className="g-row-s">{where}</span>
        {detail ? <span className="g-row-s">{detail}</span> : null}
        {row.reasons.length ? (
          <span className="g-row-s" style={{ color: 'var(--ofa-gold-2)' }}>
            {row.reasons.join(' · ')}
          </span>
        ) : null}
        {v.last_call_note ? (
          <span className="g-row-s">Last call: {v.last_call_note}</span>
        ) : null}
      </div>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
        <span className={can.cls}>{can.label}</span>
        <span className={STATUS_CHIP[v.status]}>{vendorStatusLabel(v.status)}</span>
        {row.flags
          .filter((f) => f !== 'declined' && f !== 'no_phone')
          .map((f) => (
            <span
              key={f}
              className={
                f === 'insurance_expired' || f === 'outside_radius' || f === 'inactive'
                  ? 'g-chip g-chip--red'
                  : 'g-chip g-chip--attn'
              }
            >
              {GROUND_VENDOR_FLAG_LABELS[f]}
            </span>
          ))}
      </div>
      <CallLink phone={v.phone} />
    </li>
  )
}

function VendorForm(props: {
  draft: Draft
  onChange: (d: Draft) => void
  onSave: () => void
  onCancel: () => void
  error: string | null
}) {
  const d = props.draft
  const set = (patch: Partial<Draft>) => props.onChange({ ...d, ...patch })
  const base = d.home.trim() ? resolveGroundHomeBase(d.home) : null
  const setVehicle = (id: string, patch: Partial<VehicleDraft>) =>
    set({
      vehicles: d.vehicles.map((x) => (x.id === id ? { ...x, ...patch } : x)),
    })

  return (
    <section
      className="g-panel g-panel--dense"
      style={{ padding: 16 }}
      data-testid="ground-vendor-form"
    >
      <h3 className="g-kicker">{d.id ? 'Edit vendor' : 'Add vendor'}</h3>

      <div style={{ ...grid2, marginTop: 12 }}>
        <Field label="Company / driver name">
          <input
            value={d.name}
            onChange={(e) => set({ name: e.target.value })}
            placeholder="Required"
            data-testid="ground-name"
          />
        </Field>
        <Field label="Phone">
          <input
            value={d.phone}
            onChange={(e) => set({ phone: e.target.value })}
            inputMode="tel"
            placeholder="Dispatch line"
            data-testid="ground-phone"
          />
        </Field>
        <Field label="Email">
          <input
            value={d.email}
            onChange={(e) => set({ email: e.target.value })}
            inputMode="email"
            placeholder="optional"
          />
        </Field>
        <Field
          label="Home base — airport code or city"
          hint={
            d.home.trim() ? (
              <span
                className={base ? 'g-field-hint' : 'g-field-hint is-pending'}
                style={{ display: 'block' }}
                data-testid="ground-home-hint"
              >
                {base
                  ? `${base.home_icao || 'City'} — ${base.home_city} (${base.home_lat.toFixed(2)}, ${base.home_lon.toFixed(2)})`
                  : 'Not in the airports catalogue — saved without a location'}
              </span>
            ) : undefined
          }
        >
          <input
            value={d.home}
            onChange={(e) => set({ home: e.target.value })}
            placeholder="KCAK or Akron, OH"
            data-testid="ground-home"
          />
        </Field>
        <Field label="Service radius (miles)">
          <input
            value={d.radius}
            onChange={(e) => set({ radius: e.target.value })}
            inputMode="decimal"
            placeholder="e.g. 250"
            data-testid="ground-radius"
          />
        </Field>
        <Field label="Insurance expires">
          <input
            type="date"
            value={d.insurance}
            onChange={(e) => set({ insurance: e.target.value })}
            style={{ colorScheme: 'dark' }}
            data-testid="ground-insurance"
          />
        </Field>
        <Field label="Rate per mile ($)">
          <input
            value={d.ratePerMile}
            onChange={(e) => set({ ratePerMile: e.target.value })}
            inputMode="decimal"
            placeholder="e.g. 2.75"
            data-testid="ground-rate"
          />
        </Field>
        <Field label="Minimum charge ($)">
          <input
            value={d.rateMin}
            onChange={(e) => set({ rateMin: e.target.value })}
            inputMode="decimal"
            placeholder="e.g. 350"
            data-testid="ground-min"
          />
        </Field>
      </div>

      <div style={{ marginTop: 12 }}>
        <span className="g-label">Status</span>
        <div className="g-seg" role="radiogroup" style={{ marginTop: 5 }}>
          {GROUND_VENDOR_STATUSES.map((s) => (
            <button
              key={s.status}
              type="button"
              role="radio"
              aria-checked={d.status === s.status}
              className={d.status === s.status ? 'is-on' : undefined}
              onClick={() => set({ status: s.status })}
              style={{ border: 0, background: 'transparent' }}
              data-testid={`ground-status-${s.status}`}
            >
              {s.label}
            </button>
          ))}
        </div>
      </div>

      <div style={{ ...grid2, marginTop: 12 }}>
        <Check on={d.is247} onChange={(v) => set({ is247: v })}>
          Available 24/7
        </Check>
        <Check on={d.active} onChange={(v) => set({ active: v })}>
          Active — offer on trips
        </Check>
      </div>

      <div style={{ marginTop: 14 }}>
        <span className="g-label">Vehicles</span>
        {d.vehicles.length === 0 ? (
          <p className="g-body" style={{ marginTop: 5 }}>
            None yet. Without a vehicle the “can carry it” check stays unknown.
          </p>
        ) : null}
        <div style={{ display: 'grid', gap: 8, marginTop: 6 }}>
          {d.vehicles.map((x) => {
            const typical = GROUND_VEHICLE_KINDS.find((k) => k.kind === x.kind)?.typical
            return (
              <div
                key={x.id}
                className="g-row"
                style={{ ...rowStyle, alignItems: 'flex-end' }}
                data-testid="ground-vehicle-row"
              >
                <div style={{ flex: '1 1 100%' }}>
                  <span className="g-row-t">{vehicleKindLabel(x.kind)}</span>
                </div>
                <div style={{ flex: '1 1 120px' }}>
                  <Field label="Payload (lb)">
                    <input
                      value={x.payload}
                      onChange={(e) => setVehicle(x.id, { payload: e.target.value })}
                      inputMode="decimal"
                      data-testid="ground-vehicle-payload"
                    />
                  </Field>
                </div>
                <div style={{ flex: '2 1 200px' }}>
                  <Field label="Cargo L × W × H (in)">
                    <input
                      value={x.l}
                      onChange={(e) => setVehicle(x.id, { l: e.target.value })}
                      inputMode="decimal"
                      placeholder="L"
                      aria-label="Cargo length in inches"
                      data-testid="ground-vehicle-l"
                    />
                    <input
                      value={x.w}
                      onChange={(e) => setVehicle(x.id, { w: e.target.value })}
                      inputMode="decimal"
                      placeholder="W"
                      aria-label="Cargo width in inches"
                      data-testid="ground-vehicle-w"
                    />
                    <input
                      value={x.h}
                      onChange={(e) => setVehicle(x.id, { h: e.target.value })}
                      inputMode="decimal"
                      placeholder={x.kind === 'flatbed' ? 'open' : 'H'}
                      aria-label="Cargo height in inches"
                      data-testid="ground-vehicle-h"
                    />
                  </Field>
                </div>
                <div style={{ flex: '1 1 130px' }}>
                  <Check
                    on={x.liftgate}
                    onChange={(v) => setVehicle(x.id, { liftgate: v })}
                  >
                    Liftgate
                  </Check>
                </div>
                <div style={{ display: 'flex', gap: 6 }}>
                  {typical ? (
                    <button
                      type="button"
                      className="g-pill"
                      title="Fill typical figures for this vehicle type — edit to match the vendor"
                      onClick={() =>
                        setVehicle(x.id, {
                          payload: String(typical.payload_lbs),
                          l: String(typical.cargo_l_in),
                          w: String(typical.cargo_w_in),
                          h: typical.cargo_h_in == null ? '' : String(typical.cargo_h_in),
                        })
                      }
                    >
                      Use typical
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="g-pill"
                    onClick={() =>
                      set({ vehicles: d.vehicles.filter((y) => y.id !== x.id) })
                    }
                  >
                    Remove
                  </button>
                </div>
              </div>
            )
          })}
        </div>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 8 }}>
          {GROUND_VEHICLE_KINDS.map((k) => (
            <button
              key={k.kind}
              type="button"
              className="g-pill g-pill--gold"
              onClick={() =>
                set({
                  vehicles: [
                    ...d.vehicles,
                    {
                      id: crypto.randomUUID(),
                      kind: k.kind,
                      payload: '',
                      l: '',
                      w: '',
                      h: '',
                      liftgate: false,
                    },
                  ],
                })
              }
              data-testid={`ground-add-${k.kind}`}
            >
              + {k.label}
            </button>
          ))}
        </div>
      </div>

      <div style={{ ...grid2, marginTop: 14 }}>
        <Field label="Last call note">
          <input
            value={d.lastCall}
            onChange={(e) => set({ lastCall: e.target.value })}
            placeholder="Who you spoke to, what they said"
            data-testid="ground-last-call"
          />
        </Field>
        <Field label="Service areas (free text)">
          <input
            value={d.areas}
            onChange={(e) => set({ areas: e.target.value })}
            placeholder="CLE · CAK · NE Ohio"
          />
        </Field>
        <Field label="Notes">
          <input
            value={d.notes}
            onChange={(e) => set({ notes: e.target.value })}
            placeholder="optional"
          />
        </Field>
      </div>

      {props.error ? (
        <p
          role="alert"
          style={{ marginTop: 10, font: '500 12.5px/1.3 var(--ofa-font)', color: '#E8705E' }}
        >
          {props.error}
        </p>
      ) : null}
      <div style={{ display: 'flex', gap: 8, marginTop: 14, flexWrap: 'wrap' }}>
        <button
          type="button"
          className="g-btn g-btn--sm"
          onClick={props.onSave}
          data-testid="ground-save"
        >
          {d.id ? 'Save changes' : 'Save vendor'}
        </button>
        <button type="button" className="g-ghost" onClick={props.onCancel}>
          Cancel
        </button>
      </div>
    </section>
  )
}

export function GroundCouriersPanel() {
  const rows = useSyncExternalStore(
    subscribeGroundCouriers,
    listGroundCouriers,
    listGroundCouriers,
  )
  const [q, setQ] = useState('')
  const [draft, setDraft] = useState<Draft | null>(null)
  const [error, setError] = useState<string | null>(null)
  // Set when a dispatcher asks to see a newly added carrier ranked at its home field.
  const [nearCode, setNearCode] = useState<string | null>(null)
  const today = new Date().toISOString()

  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase()
    if (!needle) return rows
    return rows.filter((r) =>
      [
        r.name,
        r.phone,
        r.email,
        r.service_areas,
        r.notes,
        r.home_icao,
        r.home_city,
        r.status,
        r.last_call_note,
        ...r.vehicles.map((v) => vehicleKindLabel(v.kind)),
      ]
        .join(' ')
        .toLowerCase()
        .includes(needle),
    )
  }, [rows, q])

  function save() {
    if (!draft) return
    const base = draft.home.trim() ? resolveGroundHomeBase(draft.home) : null
    try {
      upsertGroundCourier({
        id: draft.id ?? undefined,
        name: draft.name,
        phone: draft.phone,
        email: draft.email,
        status: draft.status,
        home_icao: base?.via === 'airport' ? base.home_icao : '',
        home_city: base ? base.home_city : draft.home.trim(),
        home_lat: base?.home_lat ?? null,
        home_lon: base?.home_lon ?? null,
        service_radius_mi: Number(draft.radius) || null,
        is_24_7: draft.is247,
        rate_per_mile: Number(draft.ratePerMile) || null,
        rate_minimum: Number(draft.rateMin) || null,
        insurance_expiry: draft.insurance || null,
        service_areas: draft.areas,
        notes: draft.notes,
        last_call_note: draft.lastCall,
        active: draft.active,
        vehicles: draft.vehicles.map((x) => ({
          id: x.id,
          kind: x.kind,
          payload_lbs: Number(x.payload) || null,
          cargo_l_in: Number(x.l) || null,
          cargo_w_in: Number(x.w) || null,
          cargo_h_in: Number(x.h) || null,
          liftgate: x.liftgate,
          notes: '',
        })),
      })
      setDraft(null)
      setError(null)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  return (
    <div style={{ display: 'grid', gap: 16, maxWidth: 1040 }}>
      <header>
        <h2 className="g-title">Ground vendors</h2>
        <p className="g-body" style={{ marginTop: 4 }}>
          Cargo vans, sprinters, box trucks and hotshots for pickup and
          delivery legs. Incomplete rows stay listed and are flagged — fill
          them in when you have the vendor on the phone.
        </p>
      </header>

      <GroundSignupReview vendors={rows} onShowNear={setNearCode} />

      <NearAirport
        key={nearCode ?? 'from-link'}
        vendorCount={rows.length}
        initialCode={nearCode}
      />

      {draft ? (
        <VendorForm
          draft={draft}
          onChange={setDraft}
          onSave={save}
          onCancel={() => {
            setDraft(null)
            setError(null)
          }}
          error={error}
        />
      ) : null}

      <section className="g-panel g-panel--dense" style={{ padding: 16 }}>
        <div
          style={{
            display: 'flex',
            gap: 10,
            alignItems: 'center',
            flexWrap: 'wrap',
          }}
        >
          <h3 className="g-kicker" style={{ marginRight: 'auto' }}>
            Directory · {rows.length}
          </h3>
          <span className="g-field" style={{ height: 38, flex: '1 1 220px', maxWidth: 320 }}>
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Search name, base, vehicle…"
              aria-label="Search ground vendors"
            />
          </span>
          <button
            type="button"
            className="g-btn g-btn--sm"
            onClick={() => {
              setDraft(emptyDraft())
              setError(null)
            }}
            data-testid="ground-add"
          >
            Add vendor
          </button>
          <CopySignupLink />
        </div>

        {filtered.length === 0 ? (
          <p className="g-body" style={{ marginTop: 12 }}>
            {rows.length === 0
              ? 'No ground vendors yet.'
              : 'No vendor matches that search.'}
          </p>
        ) : (
          <ul style={{ ...listStyle, marginTop: 12 }} data-testid="ground-directory">
            {filtered.map((r) => {
              const needs = groundVendorNeedsInfo(r)
              const ins = insuranceState(r.insurance_expiry, today)
              return (
                <li key={r.id} className="g-row" style={rowStyle} data-testid="ground-vendor-row">
                  <div className="g-row-txt" style={{ minWidth: 220 }}>
                    <span className="g-row-t">{r.name}</span>
                    <span className="g-row-s">
                      {[
                        r.home_icao || r.home_city || 'Home base unknown',
                        r.service_radius_mi != null
                          ? `${Math.round(r.service_radius_mi)} mi radius`
                          : null,
                        r.is_24_7 ? '24/7' : null,
                        rateSummary(r) || null,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </span>
                    {r.vehicles.length ? (
                      <span className="g-row-s">
                        {r.vehicles.map(vehicleSummary).join('  |  ')}
                      </span>
                    ) : null}
                    {r.service_areas ? (
                      <span className="g-row-s">Areas: {r.service_areas}</span>
                    ) : null}
                    {r.last_call_note ? (
                      <span className="g-row-s">
                        Last call
                        {r.last_call_at ? ` ${r.last_call_at.slice(0, 10)}` : ''}:{' '}
                        {r.last_call_note}
                      </span>
                    ) : null}
                    {r.notes ? (
                      <span className="g-row-s" style={{ whiteSpace: 'pre-line' }}>
                        {r.notes}
                      </span>
                    ) : null}
                  </div>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                    <span className={STATUS_CHIP[r.status]}>
                      {vendorStatusLabel(r.status)}
                    </span>
                    {!r.active ? <span className="g-chip g-chip--red">Inactive</span> : null}
                    {ins === 'expired' ? (
                      <span className="g-chip g-chip--red">Insurance expired</span>
                    ) : ins === 'expiring' ? (
                      <span className="g-chip g-chip--attn">Insurance expiring</span>
                    ) : null}
                    {needs.length ? (
                      <span className="g-chip g-chip--attn" title={needs.join(', ')}>
                        Needs: {needs.slice(0, 3).join(', ')}
                        {needs.length > 3 ? ` +${needs.length - 3}` : ''}
                      </span>
                    ) : null}
                  </div>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                    <CallLink phone={r.phone} />
                    <button
                      type="button"
                      className="g-pill"
                      onClick={() => {
                        setDraft(draftFrom(r))
                        setError(null)
                        window.scrollTo?.({ top: 0, behavior: 'smooth' })
                      }}
                      data-testid="ground-edit"
                    >
                      Edit
                    </button>
                    <button
                      type="button"
                      className="g-pill"
                      onClick={() => {
                        if (window.confirm(`Remove ${r.name} from the directory?`)) {
                          removeGroundCourier(r.id)
                        }
                      }}
                    >
                      Remove
                    </button>
                  </div>
                </li>
              )
            })}
          </ul>
        )}
      </section>
    </div>
  )
}
