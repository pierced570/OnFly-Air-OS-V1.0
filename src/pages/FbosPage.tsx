/**
 * FBO directory — add / edit / delete inline on Network → FBOs.
 */

import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { AirportSelect } from '@/components/AirportSelect'
import { AirportLoadingPanel } from '@/components/ground/AirportLoadingPanel'
import { TeamNotesFold, TeamNotesPinned } from '@/components/notes/TeamNotes'
import { lookupAirport } from '@/domain/airports'
import { telHref } from '@/domain/operatorForm'
import {
  addFbo,
  confirmFbo,
  deleteFbo,
  fboNeedsInfoFrom,
  listFbos,
  rankFbosForCargo,
  subscribeFbos,
  updateFbo,
  type FboRow,
} from '@/lib/fboStore'
import { getSession } from '@/lib/staffStore'

const input =
  'mt-1 w-full rounded-md border border-border bg-ink px-3 py-2 text-sm text-cream outline-none focus:border-gold placeholder:text-muted'
const label = 'block text-xs font-medium uppercase tracking-wider text-muted'

type FboFormState = {
  airport_icao: string
  name: string
  phone: string
  after_hours_phone: string
  street: string
  city: string
  state: string
  zip: string
  is_24hr: boolean
  forklift: boolean
  forklift_capacity_lbs: string
  gl_insurance: boolean
  gl_coverage: string
  fee_handling: string
  fee_ramp: string
  fee_overnight: string
  fee_callout: string
  fees_waived_with_fuel: boolean
  notes: string
  hours: string
  cargo_handling: boolean
  website: string
}

function emptyForm(icao = ''): FboFormState {
  return {
    airport_icao: icao,
    name: '',
    phone: '',
    after_hours_phone: '',
    street: '',
    city: '',
    state: '',
    zip: '',
    is_24hr: false,
    forklift: false,
    forklift_capacity_lbs: '',
    gl_insurance: false,
    gl_coverage: '',
    fee_handling: '',
    fee_ramp: '',
    fee_overnight: '',
    fee_callout: '',
    fees_waived_with_fuel: false,
    notes: '',
    hours: '',
    cargo_handling: false,
    website: '',
  }
}

function formFromRow(f: FboRow): FboFormState {
  return {
    airport_icao: f.airport_icao,
    name: f.name,
    phone: f.phone,
    after_hours_phone: f.after_hours_phone,
    street: f.street,
    city: f.city,
    state: f.state,
    zip: f.zip,
    is_24hr: f.is_24hr,
    forklift: f.forklift,
    forklift_capacity_lbs:
      f.forklift_capacity_lbs != null ? String(f.forklift_capacity_lbs) : '',
    gl_insurance: f.gl_insurance,
    gl_coverage: f.gl_coverage != null ? String(f.gl_coverage) : '',
    fee_handling: f.fee_handling != null ? String(f.fee_handling) : '',
    fee_ramp: f.fee_ramp != null ? String(f.fee_ramp) : '',
    fee_overnight: f.fee_overnight != null ? String(f.fee_overnight) : '',
    fee_callout: f.fee_callout != null ? String(f.fee_callout) : '',
    fees_waived_with_fuel: f.fees_waived_with_fuel,
    notes: f.notes,
    hours: f.hours ?? '',
    cargo_handling: f.cargo_handling === true,
    website: f.website ?? '',
  }
}

function parseMoney(raw: string): number | null {
  const t = raw.trim()
  if (!t) return null
  const n = Number(t.replace(/[,$]/g, ''))
  return Number.isFinite(n) ? n : null
}

function toRowFields(form: FboFormState) {
  const airport_icao = form.airport_icao.trim().toUpperCase()
  const ap = lookupAirport(airport_icao)
  const fields = {
    name: form.name.trim(),
    airport_icao,
    phone: form.phone.trim(),
    after_hours_phone: form.after_hours_phone.trim(),
    is_24hr: form.is_24hr,
    forklift: form.forklift,
    forklift_capacity_lbs: form.forklift
      ? parseMoney(form.forklift_capacity_lbs)
      : null,
    gl_insurance: form.gl_insurance,
    gl_coverage: form.gl_insurance ? parseMoney(form.gl_coverage) : null,
    fee_handling: parseMoney(form.fee_handling),
    fee_ramp: parseMoney(form.fee_ramp),
    fee_overnight: parseMoney(form.fee_overnight),
    fee_callout: parseMoney(form.fee_callout),
    fees_waived_with_fuel: form.fees_waived_with_fuel,
    street: form.street.trim(),
    city: form.city.trim() || ap?.city || '',
    state: form.state.trim().toUpperCase() || ap?.state || '',
    zip: form.zip.trim(),
    lat: ap?.lat ?? null,
    lon: ap?.lon ?? null,
    notes: form.notes.trim(),
    hours: form.hours.trim(),
    // Unticked means nobody has said, not that they refuse cargo.
    cargo_handling: form.cargo_handling ? true : null,
    website: form.website.trim(),
  }
  return {
    ...fields,
    needs_info: fboNeedsInfoFrom(fields),
    last_verified: new Date().toISOString().slice(0, 10),
  }
}

function FboEditorForm({
  title,
  initial,
  onCancel,
  onSave,
}: {
  title: string
  initial: FboFormState
  onCancel: () => void
  onSave: (form: FboFormState) => string | null
}) {
  const [form, setForm] = useState(initial)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    setForm(initial)
    setError(null)
  }, [initial])

  function patch(p: Partial<FboFormState>) {
    setForm((f) => ({ ...f, ...p }))
  }

  // Prefill city/state from airport catalog when ICAO changes and fields empty.
  useEffect(() => {
    const ap = lookupAirport(form.airport_icao)
    if (!ap) return
    setForm((f) => ({
      ...f,
      city: f.city.trim() ? f.city : ap.city,
      state: f.state.trim() ? f.state : ap.state,
    }))
  }, [form.airport_icao])

  return (
    <div className="space-y-3 rounded-lg border border-gold/40 bg-gold/5 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold text-gold">{title}</h2>
        <button
          type="button"
          className="text-xs text-muted hover:text-cream"
          onClick={onCancel}
        >
          Cancel
        </button>
      </div>
      {error ? <p className="text-sm text-late">{error}</p> : null}

      <div className="grid gap-3 sm:grid-cols-2">
        <AirportSelect
          label="Airport"
          value={form.airport_icao}
          required
          onChange={(icao) => patch({ airport_icao: icao })}
        />
        <label className={label}>
          FBO name *
          <input
            className={input}
            value={form.name}
            onChange={(e) => patch({ name: e.target.value })}
            placeholder="Wilson Air Center"
          />
        </label>
        <label className={label}>
          Phone
          <input
            className={input}
            value={form.phone}
            onChange={(e) => patch({ phone: e.target.value })}
            placeholder="+1…"
          />
        </label>
        <label className={label}>
          After-hours phone
          <input
            className={input}
            value={form.after_hours_phone}
            onChange={(e) => patch({ after_hours_phone: e.target.value })}
            placeholder="+1…"
          />
        </label>
        <label className={`${label} sm:col-span-2`}>
          Street address
          <input
            className={input}
            value={form.street}
            onChange={(e) => patch({ street: e.target.value })}
            placeholder="Ramp / FBO street"
          />
        </label>
        <label className={label}>
          City
          <input
            className={input}
            value={form.city}
            onChange={(e) => patch({ city: e.target.value })}
          />
        </label>
        <label className={label}>
          State
          <input
            className={input}
            value={form.state}
            onChange={(e) => patch({ state: e.target.value.toUpperCase() })}
            placeholder="TN"
          />
        </label>
        <label className={label}>
          ZIP
          <input
            className={input}
            value={form.zip}
            onChange={(e) => patch({ zip: e.target.value })}
          />
        </label>
      </div>

      <div className="flex flex-wrap gap-4 text-sm text-cream">
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={form.is_24hr}
            onChange={(e) => patch({ is_24hr: e.target.checked })}
          />
          24-hour operations
        </label>
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={form.forklift}
            onChange={(e) => patch({ forklift: e.target.checked })}
          />
          Forklift
        </label>
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={form.cargo_handling}
            onChange={(e) => patch({ cargo_handling: e.target.checked })}
          />
          Handles cargo
        </label>
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={form.gl_insurance}
            onChange={(e) => patch({ gl_insurance: e.target.checked })}
          />
          GL insurance
        </label>
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={form.fees_waived_with_fuel}
            onChange={(e) => patch({ fees_waived_with_fuel: e.target.checked })}
          />
          Fees waived with fuel
        </label>
      </div>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <label className={label}>
          Forklift capacity (lb)
          <input
            className={input}
            inputMode="numeric"
            disabled={!form.forklift}
            value={form.forklift_capacity_lbs}
            onChange={(e) => patch({ forklift_capacity_lbs: e.target.value })}
            placeholder="8000"
          />
        </label>
        <label className={label}>
          GL coverage $
          <input
            className={input}
            inputMode="numeric"
            disabled={!form.gl_insurance}
            value={form.gl_coverage}
            onChange={(e) => patch({ gl_coverage: e.target.value })}
            placeholder="5000000"
          />
        </label>
        <label className={label}>
          Handling fee $
          <input
            className={input}
            inputMode="decimal"
            value={form.fee_handling}
            onChange={(e) => patch({ fee_handling: e.target.value })}
            placeholder="70"
          />
        </label>
        <label className={label}>
          Ramp fee $
          <input
            className={input}
            inputMode="decimal"
            value={form.fee_ramp}
            onChange={(e) => patch({ fee_ramp: e.target.value })}
          />
        </label>
        <label className={label}>
          Overnight fee $
          <input
            className={input}
            inputMode="decimal"
            value={form.fee_overnight}
            onChange={(e) => patch({ fee_overnight: e.target.value })}
          />
        </label>
        <label className={label}>
          Callout fee $
          <input
            className={input}
            inputMode="decimal"
            value={form.fee_callout}
            onChange={(e) => patch({ fee_callout: e.target.value })}
          />
        </label>
        <label className={`${label} sm:col-span-2`}>
          Hours
          <input
            className={input}
            value={form.hours}
            onChange={(e) => patch({ hours: e.target.value })}
            placeholder="Mon-Fri 0600-2200"
          />
        </label>
        <label className={`${label} sm:col-span-2`}>
          Website
          <input
            className={input}
            value={form.website}
            onChange={(e) => patch({ website: e.target.value })}
          />
        </label>
        <label className={`${label} sm:col-span-2`}>
          Notes
          <input
            className={input}
            value={form.notes}
            onChange={(e) => patch({ notes: e.target.value })}
            placeholder="Cargo desk, gate codes, …"
          />
        </label>
      </div>

      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className="rounded-md bg-gold px-4 py-2 text-sm font-semibold text-ink hover:bg-gold-lt"
          onClick={() => {
            const err = onSave(form)
            if (err) setError(err)
          }}
        >
          Save FBO
        </button>
        <button
          type="button"
          className="rounded-md border border-border px-4 py-2 text-sm text-cream hover:border-gold/40"
          onClick={onCancel}
        >
          Cancel
        </button>
      </div>
    </div>
  )
}

type Need = 'open24' | 'forklift' | 'cargo'

const NEEDS: { id: Need; label: string; has: (f: FboRow) => boolean }[] = [
  { id: 'open24', label: '24 hours', has: (f) => f.is_24hr },
  { id: 'forklift', label: 'Forklift', has: (f) => f.forklift },
  { id: 'cargo', label: 'Handles cargo', has: (f) => f.cargo_handling === true },
]

function whoChecked(f: FboRow): string {
  if (f.confirmed_on) return `Confirmed by ${f.confirmed_by || 'a dispatcher'} on ${f.confirmed_on}`
  if (f.web_checked_on) return 'From public web pages. Nobody has called yet.'
  return `Added by a dispatcher on ${f.last_verified}`
}

function FboCard({
  fbo: f,
  open,
  onToggle,
  onEdit,
  onDelete,
}: {
  fbo: FboRow
  open: boolean
  onToggle: () => void
  onEdit: () => void
  onDelete: () => void
}) {
  const tel = telHref(f.phone)
  const chips = NEEDS.filter((n) => n.has(f))
  return (
    <li className="rounded-lg border border-border bg-surface" data-testid="fbo-card">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2">
        <button
          type="button"
          className="flex min-h-11 min-w-0 flex-1 basis-52 flex-wrap items-center gap-x-2 gap-y-1 text-left"
          aria-expanded={open}
          onClick={onToggle}
        >
          <span className="break-words text-sm font-medium text-cream">{f.name}</span>
          {chips.map((c) => (
            <span
              key={c.id}
              className="rounded-full border border-onplan/50 px-2 py-0.5 text-[11px] text-onplan"
            >
              {c.label}
            </span>
          ))}
          {f.confirmed_on ? (
            <span className="rounded-full border border-gold/50 px-2 py-0.5 text-[11px] text-gold">Confirmed</span>
          ) : null}
        </button>
        {tel ? (
          <a
            href={tel}
            className="inline-flex min-h-11 items-center rounded-md border border-border px-3 text-sm text-cream hover:border-gold/40"
            aria-label={`Call ${f.name} at ${f.phone}`}
          >
            <span className="avionic">{f.phone}</span>
          </a>
        ) : (
          <span className="text-xs text-late">No phone</span>
        )}
      </div>
      {open ? (
        <div className="space-y-3 border-t border-border px-3 py-3 text-sm text-cream">
          <dl className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <Fact label="Address">
              {[f.street, [f.city, f.state].filter(Boolean).join(', '), f.zip].filter(Boolean).join(', ')}
            </Fact>
            <Fact label="Hours">{f.hours || (f.is_24hr ? '24 hours' : '')}</Fact>
            <Fact label="After hours">{f.after_hours_phone}</Fact>
            <Fact label="Forklift" none="Ask">
              {f.forklift
                ? f.forklift_capacity_lbs
                  ? `Yes, ${f.forklift_capacity_lbs.toLocaleString()} lb`
                  : 'Yes. Ask what it lifts'
                : ''}
            </Fact>
            <Fact label="Handles cargo" none="Ask">
              {f.cargo_handling === true ? 'Yes' : f.cargo_handling === false ? 'No' : ''}
            </Fact>
            <Fact label="Handling fee" none="Ask">
              {f.fee_handling != null ? `$${f.fee_handling}` : ''}
            </Fact>
          </dl>
          {f.notes ? <p className="whitespace-pre-line break-words text-muted">{f.notes}</p> : null}
          <p className="text-xs text-muted">
            {whoChecked(f)}
            {(f.sources ?? []).filter((x) => /^https:\/\//.test(x.url)).slice(0, 3).map((x, i) => (
              <span key={x.url}>
                {i ? ', ' : ' Read from '}
                <a href={x.url} target="_blank" rel="noreferrer noopener" className="text-gold underline underline-offset-2">
                  {new URL(x.url).hostname.replace(/^www\./, '')}
                </a>
              </span>
            ))}
          </p>
          <div className="flex flex-wrap gap-2">
            {f.confirmed_on ? null : (
              <button
                type="button"
                className="min-h-11 rounded-md border border-gold/50 px-3 text-sm font-medium text-gold hover:border-gold"
                onClick={() => confirmFbo(f.id, getSession()?.name ?? '')}
                data-testid="fbo-confirm"
              >
                I called, this is right
              </button>
            )}
            <button
              type="button"
              className="min-h-11 rounded-md border border-border px-3 text-sm text-cream hover:border-gold/40"
              onClick={onEdit}
            >
              Edit
            </button>
            <button type="button" className="min-h-11 px-3 text-sm text-late hover:underline" onClick={onDelete}>
              Delete
            </button>
          </div>
          <TeamNotesPinned kind="fbo" subjectKey={f.id} />
          <TeamNotesFold kind="fbo" subjectKey={f.id} about={f.name} />
        </div>
      ) : null}
    </li>
  )
}

function Fact({ label: name, none = 'Not found', children }: { label: string; none?: string; children: string }) {
  return (
    <div className="min-w-0">
      <dt className={label}>{name}</dt>
      <dd className={children ? 'mt-0.5 break-words' : 'mt-0.5 text-muted'}>{children || none}</dd>
    </div>
  )
}

export default function FbosPage({
  embedded = false,
}: {
  embedded?: boolean
}) {
  const fbos = useSyncExternalStore(subscribeFbos, listFbos, listFbos)
  const [q, setQ] = useState('')
  const [needs, setNeeds] = useState<Need[]>([])
  const [mode, setMode] = useState<'list' | 'add' | 'edit'>('list')
  const [openId, setOpenId] = useState<string | null>(null)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [formSeed, setFormSeed] = useState<FboFormState>(() => emptyForm())
  const [flash, setFlash] = useState<string | null>(null)

  /** Airports with the FBOs that match, best for cargo first within each. */
  const airports = useMemo(() => {
    const words = q.trim().toLowerCase().split(/[\s,]+/).filter(Boolean)
    const byIcao = new Map<string, FboRow[]>()
    for (const f of fbos) {
      if (!needs.every((id) => NEEDS.find((n) => n.id === id)!.has(f))) continue
      const ap = lookupAirport(f.airport_icao)
      const text = [f.name, f.airport_icao, ap?.iata, ap?.name, ap?.city, ap?.state, f.city].join(' ').toLowerCase()
      if (!words.every((w) => text.includes(w))) continue
      byIcao.set(f.airport_icao, [...(byIcao.get(f.airport_icao) ?? []), f])
    }
    return [...byIcao]
      .map(([icao, rows]) => {
        const order = rankFbosForCargo(icao).map((f) => f.id)
        const ap = lookupAirport(icao)
        return {
          icao,
          where: ap ? [ap.city, ap.state].filter(Boolean).join(', ') : '',
          rows: rows.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id)),
        }
      })
      .sort((a, b) => a.icao.localeCompare(b.icao))
  }, [fbos, q, needs])
  const count = airports.reduce((n, a) => n + a.rows.length, 0)
  /** One airport in view, by search: also show who can lift a heavy piece there. */
  const typedAirport = q.trim() ? lookupAirport(q) : null
  const editing = editingId ? fbos.find((f) => f.id === editingId) : null

  function openAdd() {
    setMode('add')
    setEditingId(null)
    setFormSeed(emptyForm(typedAirport?.icao ?? ''))
    setFlash(null)
  }

  function openEdit(f: FboRow) {
    setMode('edit')
    setEditingId(f.id)
    setFormSeed(formFromRow(f))
    setFlash(null)
  }

  function closeForm() {
    setMode('list')
    setEditingId(null)
    setFormSeed(emptyForm())
  }

  function saveForm(form: FboFormState): string | null {
    if (form.airport_icao.trim().length < 3) return 'Pick an airport'
    if (!form.name.trim()) return 'FBO name is required'
    const fields = toRowFields(form)
    if (mode === 'edit' && editingId) {
      updateFbo(editingId, fields)
      setFlash(`Updated ${fields.name}`)
    } else {
      addFbo(fields)
      setFlash(`Added ${fields.name}`)
    }
    closeForm()
    return null
  }

  function onDelete(f: FboRow) {
    if (!window.confirm(`Delete ${f.name} at ${f.airport_icao}? This cannot be undone.`)) return
    deleteFbo(f.id)
    if (editingId === f.id) closeForm()
    setFlash(`Deleted ${f.name}`)
  }

  return (
    <div
      className={
        embedded
          ? 'flex flex-col gap-4'
          : 'flex flex-col gap-4 p-4 sm:gap-6 sm:p-6 lg:p-8'
      }
    >
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h1 className={embedded ? 'text-lg font-semibold text-cream' : 'text-2xl font-semibold text-cream'}>
          FBOs
        </h1>
        {mode === 'list' ? (
          <button
            type="button"
            onClick={openAdd}
            className="min-h-11 rounded-md bg-gold px-4 text-sm font-medium text-ink hover:bg-gold-lt"
          >
            Add FBO
          </button>
        ) : null}
      </header>

      {flash ? (
        <p className="text-sm text-onplan" role="status">
          {flash}
        </p>
      ) : null}

      {mode !== 'list' ? (
        <FboEditorForm
          title={mode === 'edit' ? `Edit ${editing?.name ?? 'FBO'}` : 'Add FBO'}
          initial={formSeed}
          onCancel={closeForm}
          onSave={saveForm}
        />
      ) : null}

      <div className="flex flex-wrap items-center gap-2">
        <input
          type="search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Airport, city or FBO"
          aria-label="Search FBOs by airport, city or name"
          className="min-h-11 min-w-0 flex-1 basis-60 rounded-md border border-border bg-ink px-3 text-base text-cream outline-none focus:border-gold"
          data-testid="fbo-search"
        />
        {NEEDS.map((n) => {
          const on = needs.includes(n.id)
          return (
            <button
              key={n.id}
              type="button"
              aria-pressed={on}
              onClick={() => setNeeds((cur) => (on ? cur.filter((x) => x !== n.id) : [...cur, n.id]))}
              className={`min-h-11 rounded-md border px-3 text-sm ${
                on ? 'border-gold bg-gold/15 text-gold' : 'border-border text-cream hover:border-gold/40'
              }`}
              data-testid={`fbo-need-${n.id}`}
            >
              {n.label}
            </button>
          )
        })}
      </div>

      {typedAirport ? <AirportLoadingPanel airportCode={typedAirport.icao} /> : null}

      <p className="text-xs text-muted" data-testid="fbo-count">
        {count} {count === 1 ? 'FBO' : 'FBOs'} at {airports.length} {airports.length === 1 ? 'airport' : 'airports'}
      </p>

      {airports.map((a) => (
        <section key={a.icao} className="space-y-1.5">
          <h2 className="flex items-baseline gap-2 text-sm">
            <span className="avionic text-gold">{a.icao}</span>
            <span className="text-muted">{a.where}</span>
          </h2>
          <ul className="space-y-1.5">
            {a.rows.map((f) => (
              <FboCard
                key={f.id}
                fbo={f}
                open={openId === f.id}
                onToggle={() => setOpenId(openId === f.id ? null : f.id)}
                onEdit={() => openEdit(f)}
                onDelete={() => onDelete(f)}
              />
            ))}
          </ul>
        </section>
      ))}
      {!count ? (
        <p className="rounded-lg border border-border bg-surface px-4 py-6 text-center text-sm text-muted">
          {fbos.length ? 'No FBO matches. Clear a filter, or add it.' : 'No FBOs on file yet.'}
        </p>
      ) : null}
    </div>
  )
}
