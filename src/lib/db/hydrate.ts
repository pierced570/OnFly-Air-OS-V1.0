/**
 * Boot-time hydrate: pull real operating rows from Supabase into session stores.
 */

import type { Lead } from '@/domain/leads'
import { canPersist, db, safeQuery } from '@/lib/db/client'
import { loadSharedClients } from '@/lib/clientShare'
import { ensureClientsDirectorySeeded, listClients } from '@/lib/clientStore'
import { replaceFbosFromDb, type FboRow } from '@/lib/fboStore'
import { hydrateTrips } from '@/lib/db/hydrateTrips'
import { hydrateFinancialsFromDb } from '@/lib/db/hydrateFinancials'
import { replaceIntakeFromDb, type IntakeDraft } from '@/lib/intakeStore'
import { replaceLeadsFromDb } from '@/lib/leadStore'
import { replaceNeedsInfoFromDb, type NeedsInfoTask } from '@/lib/needsInfoStore'
import { loadPricingPriors } from '@/lib/pricingPriorsStore'
import { hydrateRecommendMatrixFromDb } from '@/lib/recommendMatrixStore'
import { hydrateShiftsFromDb } from '@/lib/shiftStore'
import { hydratePresenceFromDb } from '@/lib/presenceStore'
import { ensureStaffHydrated } from '@/lib/staffStore'
import { hydrateRadarTracks } from '@/lib/radarTrackingStore'
import { loadTaxRates } from '@/lib/taxRatesStore'

export async function hydrateOperatingData(): Promise<{
  ok: boolean
  clients: number
  fbos: number
  tasks: number
  leads: number
  trips: number
}> {
  if (!canPersist()) {
    const seeded = await ensureClientsDirectorySeeded()
    return {
      ok: false,
      clients: seeded || listClients().length,
      fbos: 0,
      tasks: 0,
      leads: 0,
      trips: 0,
    }
  }

  // Staff phones/ACL first — login must not race empty localStorage seed.
  await ensureStaffHydrated()

  await Promise.all([
    loadTaxRates(),
    loadPricingPriors(),
    hydrateRecommendMatrixFromDb(),
    hydrateRadarTracks(),
  ])

  // The shared client list, for a dispatcher who is signed in with a code.
  // A computer that still has clients of its own to add is left alone here:
  // src/lib/clientShare.ts saves those first, then loads the list.
  let clients = await loadSharedClients()

  if (clients === 0) {
    const seeded = await ensureClientsDirectorySeeded()
    clients = seeded || listClients().length
  }

  const fboRows = await safeQuery('fbos', () =>
    db().from('fbos').select('*').order('icao'),
  )
  let fbos = 0
  if (fboRows && Array.isArray(fboRows) && fboRows.length) {
    const mapped: FboRow[] = fboRows.map((r: Record<string, unknown>) => ({
      id: String(r.id),
      name: String(r.name ?? ''),
      airport_icao: String(r.icao ?? ''),
      phone: String(r.phone ?? ''),
      after_hours_phone: String(r.after_hours_phone ?? ''),
      is_24hr: Boolean(r.is_24hr),
      forklift: Boolean(r.forklift),
      forklift_capacity_lbs:
        r.forklift_capacity_lbs == null ? null : Number(r.forklift_capacity_lbs),
      gl_insurance: Boolean(r.gl_insurance),
      gl_coverage: r.gl_coverage == null ? null : Number(r.gl_coverage),
      fee_handling: r.handling_fee == null ? null : Number(r.handling_fee),
      fee_ramp: r.ramp_fee == null ? null : Number(r.ramp_fee),
      fee_overnight: r.overnight_fee == null ? null : Number(r.overnight_fee),
      fee_callout: r.callout_fee == null ? null : Number(r.callout_fee),
      fees_waived_with_fuel: Boolean(r.fees_waived_with_fuel),
      street: String(r.street ?? ''),
      city: String(r.city ?? ''),
      state: String(r.state ?? ''),
      zip: String(r.zip ?? ''),
      lat: r.lat == null ? null : Number(r.lat),
      lon: r.lon == null ? null : Number(r.lon),
      notes: String(r.notes ?? ''),
      last_verified: r.last_verified
        ? String(r.last_verified).slice(0, 10)
        : new Date().toISOString().slice(0, 10),
      needs_info: Array.isArray(r.needs_info) ? (r.needs_info as string[]) : [],
      hours: String(r.hours ?? ''),
      cargo_handling: typeof r.cargo_handling === 'boolean' ? r.cargo_handling : null,
      website: String(r.website ?? ''),
      web_checked_on: r.web_checked_on ? String(r.web_checked_on).slice(0, 10) : null,
      sources: Array.isArray(r.sources) ? (r.sources as FboRow['sources']) : [],
      confirmed_on: r.confirmed_on ? String(r.confirmed_on).slice(0, 10) : null,
      confirmed_by: String(r.confirmed_by ?? ''),
      closed_on: r.closed_on ? String(r.closed_on).slice(0, 10) : null,
    }))
    replaceFbosFromDb(mapped)
    fbos = mapped.length
  }

  const taskRows = await safeQuery('needs_info_tasks', () =>
    db().from('needs_info_tasks').select('*').is('resolved_at', null).limit(500),
  )
  let tasks = 0
  if (taskRows && Array.isArray(taskRows) && taskRows.length) {
    const mapped: NeedsInfoTask[] = taskRows.map((r: Record<string, unknown>) => ({
      id: String(r.id),
      entity_type: (String(r.entity ?? 'operator') as NeedsInfoTask['entity_type']),
      entity_id: String(r.entity_id ?? ''),
      entity_label: String(r.note ?? r.field ?? r.entity_id ?? ''),
      field: String(r.field ?? ''),
      note: String(r.note ?? ''),
      status: r.resolved_at ? 'resolved' : 'open',
      wizard: null,
      created_at: String(r.created_at ?? new Date().toISOString()),
      resolved_at: r.resolved_at ? String(r.resolved_at) : null,
    }))
    replaceNeedsInfoFromDb(mapped)
    tasks = mapped.length
  }

  const shiftRows = await safeQuery('shifts', () =>
    db()
      .from('shifts')
      .select('*')
      .eq('active', true)
      .order('starts_at', { ascending: false })
      .limit(20),
  )
  if (shiftRows && Array.isArray(shiftRows) && shiftRows.length) {
    hydrateShiftsFromDb(
      shiftRows.map((s: Record<string, unknown>) => ({
        id: String(s.id),
        person_name: String(s.person ?? 'Dispatcher'),
        phone: String(s.phone ?? ''),
        started_at: String(s.starts_at ?? new Date().toISOString()),
        ended_at: null,
        notes: String(s.notes ?? ''),
      })),
    )
  }

  const presenceRows = await safeQuery('staff_presence', () =>
    db()
      .from('staff_presence')
      .select('staff_id,name,phone,last_seen_at')
      .order('last_seen_at', { ascending: false })
      .limit(50),
  )
  if (presenceRows && Array.isArray(presenceRows) && presenceRows.length) {
    hydratePresenceFromDb(
      presenceRows.map((r: Record<string, unknown>) => ({
        staff_id: String(r.staff_id),
        name: String(r.name ?? ''),
        phone: String(r.phone ?? ''),
        last_seen_at: String(r.last_seen_at ?? new Date().toISOString()),
      })),
    )
  }

  const leadRows = await safeQuery('leads', () =>
    db().from('leads').select('*').order('next_follow_up_at', { ascending: true }).limit(1000),
  )
  let leads = 0
  if (leadRows && Array.isArray(leadRows) && leadRows.length) {
    const mapped: Lead[] = leadRows.map((r: Record<string, unknown>) => ({
      id: String(r.id),
      company: String(r.company ?? ''),
      contact_name: String(r.contact_name ?? ''),
      title: String(r.title ?? ''),
      email: String(r.email ?? ''),
      phone: String(r.phone ?? ''),
      kind: (String(r.kind ?? 'other') as Lead['kind']),
      status: (String(r.status ?? 'open') as Lead['status']),
      last_contacted_at: r.last_contacted_at ? String(r.last_contacted_at) : null,
      next_follow_up_at: r.next_follow_up_at ? String(r.next_follow_up_at) : null,
      notes: String(r.notes ?? ''),
      last_touch_note: String(r.last_touch_note ?? ''),
      owner: String(r.owner ?? ''),
      created_at: String(r.created_at ?? new Date().toISOString()),
      updated_at: String(r.updated_at ?? new Date().toISOString()),
    }))
    replaceLeadsFromDb(mapped)
    leads = mapped.length
  }

  const trips = await hydrateTrips()
  await hydrateFinancialsFromDb()

  const intakeRows = await safeQuery('intake_drafts', () =>
    db()
      .from('intake_drafts')
      .select('*')
      .eq('status', 'pending_review')
      .order('created_at', { ascending: false })
      .limit(100),
  )
  if (Array.isArray(intakeRows) && intakeRows.length) {
    const mapped: IntakeDraft[] = intakeRows.map((r: Record<string, unknown>) => ({
      id: String(r.id),
      channel: (String(r.channel) as IntakeDraft['channel']) || 'email',
      from: String(r.from_addr ?? ''),
      subject: String(r.subject ?? ''),
      body: String(r.body ?? ''),
      created_at: String(r.created_at ?? new Date().toISOString()),
      status: (String(r.status) as IntakeDraft['status']) || 'pending_review',
      extracted: (r.extracted as IntakeDraft['extracted']) ?? null,
      ignore_reason: r.ignore_reason ? String(r.ignore_reason) : undefined,
      notified_phone: r.notified_phone ? String(r.notified_phone) : undefined,
    }))
    replaceIntakeFromDb(mapped)
  }

  await import('@/lib/checkpointStore').then((m) =>
    m.fireDueCheckpointsOnServer(),
  )

  return { ok: true, clients, fbos, tasks, leads, trips }
}

type SignInState = { ready: boolean; state: string; staff: { id: string } | null }

/**
 * Load again what only signed-in staff may read, when someone signs in on a
 * page that was already open. The first load ran before they had a session
 * (a new phone, or after signing out), and was refused those rows.
 */
export function reloadOnSignIn(
  auth: { get(): SignInState; subscribe(fn: () => void): unknown },
  reload: () => unknown = async () => {
    await hydrateTrips()
    await hydrateFinancialsFromDb()
  },
): void {
  // Null until the page knows whether it opened with a session: one that did
  // has everything from the first load.
  let was: string | null = null
  const check = () => {
    const snap = auth.get()
    if (!snap.ready) return
    const now = snap.state === 'signed_in' ? (snap.staff?.id ?? '') : ''
    if (was !== null && now && now !== was) void reload()
    was = now
  }
  auth.subscribe(check)
  check()
}

/** Lightweight Board poll — active shifts + logged-in presence only. */
export async function refreshDeskPresence(): Promise<void> {
  if (!canPersist()) return

  const [shiftRows, presenceRows] = await Promise.all([
    safeQuery('shifts.active', () =>
      db()
        .from('shifts')
        .select('*')
        .eq('active', true)
        .order('starts_at', { ascending: false })
        .limit(20),
    ),
    safeQuery('staff_presence', () =>
      db()
        .from('staff_presence')
        .select('staff_id,name,phone,last_seen_at')
        .order('last_seen_at', { ascending: false })
        .limit(50),
    ),
  ])

  if (shiftRows && Array.isArray(shiftRows)) {
    hydrateShiftsFromDb(
      shiftRows.map((s: Record<string, unknown>) => ({
        id: String(s.id),
        person_name: String(s.person ?? 'Dispatcher'),
        phone: String(s.phone ?? ''),
        started_at: String(s.starts_at ?? new Date().toISOString()),
        ended_at: null,
        notes: String(s.notes ?? ''),
      })),
    )
  }

  if (presenceRows && Array.isArray(presenceRows)) {
    hydratePresenceFromDb(
      presenceRows.map((r: Record<string, unknown>) => ({
        staff_id: String(r.staff_id),
        name: String(r.name ?? ''),
        phone: String(r.phone ?? ''),
        last_seen_at: String(r.last_seen_at ?? new Date().toISOString()),
      })),
    )
  }
}
