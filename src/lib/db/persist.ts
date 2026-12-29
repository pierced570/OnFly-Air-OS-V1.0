/**
 * Write session mutations back to Supabase (best-effort).
 */

import { lookupAirport } from '@/domain/airports'
import type { Lead } from '@/domain/leads'
import { canPersist, db, safeQuery } from '@/lib/db/client'
import type { ClientProfile } from '@/lib/clientStore'
import type { FboRow } from '@/lib/fboStore'
import type { ShiftRow } from '@/lib/shiftStore'

async function ensureAirport(icao: string): Promise<void> {
  const code = icao.toUpperCase()
  const ap = lookupAirport(code)
  await safeQuery('airports.upsert', () =>
    db()
      .from('airports')
      .upsert(
        {
          icao: code,
          name: ap?.name ?? code,
          city: ap?.city ?? null,
          state: ap?.state ?? null,
          lat: ap?.lat ?? null,
          lon: ap?.lon ?? null,
          tz: ap?.tz ?? null,
        },
        { onConflict: 'icao' },
      ),
  )
}

function idOf(row: unknown): string | null {
  if (row && typeof row === 'object' && 'id' in row) {
    return String((row as { id: string }).id)
  }
  return null
}

/** Best-effort numeric for max_declared_value; free-text stays in other_rules. */
function parseDeclaredValueNumeric(raw: string): number | null {
  const s = raw.trim()
  if (!s) return null
  const m = s.replace(/,/g, '').match(/(\d+(?:\.\d+)?)\s*k\b/i)
  if (m) return Number(m[1]) * 1000
  const n = s.replace(/[^0-9.]/g, '')
  if (!n) return null
  const v = Number(n)
  return Number.isFinite(v) && v > 0 ? v : null
}

async function resolveClientDbId(client: ClientProfile): Promise<string | null> {
  const legacy = client.id
  const isUuid =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      legacy,
    )
  if (isUuid) {
    const found = await safeQuery<unknown>('clients.by_id', () =>
      db().from('clients').select('id').eq('id', legacy).maybeSingle(),
    )
    const id = idOf(found)
    if (id) return id
  }
  const byKey = await safeQuery<unknown>('clients.by_legacy', () =>
    db().from('clients').select('id').eq('legacy_key', legacy).maybeSingle(),
  )
  const byKeyId = idOf(byKey)
  if (byKeyId) return byKeyId

  const inserted = await safeQuery<unknown>('clients.insert', () =>
    db()
      .from('clients')
      .insert({
        ...(isUuid ? { id: legacy } : {}),
        legacy_key: isUuid ? null : legacy,
        name: client.name,
        billing_terms: client.pay_terms,
        qb_customer_id: client.qb_customer_id,
        notes: client.notes,
        invoice_email: client.invoice_email,
        last_po: client.last_po,
        po_prefix: client.po_prefix,
        profile: profileForDb(client),
      })
      .select('id')
      .maybeSingle(),
  )
  return idOf(inserted)
}

/** The primary address has no column of its own; it rides in the profile. */
function profileForDb(client: ClientProfile): Record<string, unknown> {
  return { ...(client.profile ?? {}), primary_email: client.email.trim() || undefined }
}

/**
 * Write one client: the record, its rules and its contacts.
 * Returns the database id, or null when any part of it did not save.
 */
export async function persistClient(client: ClientProfile): Promise<string | null> {
  if (!canPersist()) return null
  const dbId = await resolveClientDbId(client)
  if (!dbId) return null

  const updated = await insertOk('clients.update', () =>
    db()
      .from('clients')
      .update({
        name: client.name,
        billing_terms: client.pay_terms,
        qb_customer_id: client.qb_customer_id,
        notes: client.notes,
        invoice_email: client.invoice_email,
        last_po: client.last_po,
        po_prefix: client.po_prefix,
        profile: profileForDb(client),
      })
      .eq('id', dbId),
  )

  await safeQuery('client_rules.delete', () =>
    db().from('client_rules').delete().eq('client_id', dbId),
  )
  await safeQuery('client_rules.insert', () =>
    db().from('client_rules').insert({
      client_id: dbId,
      dual_pilot_required: client.rules.dual_pilot_required,
      freight_only: client.rules.freight_only,
      multi_engine_only: client.rules.multi_engine_only,
      single_engine_turboprop_only: client.rules.single_engine_turboprop_only,
      no_single_engine_night: client.rules.no_single_engine_night,
      hazmat_allowed: client.rules.hazmat_allowed,
      max_declared_value: parseDeclaredValueNumeric(client.rules.declared_value_norm),
      other_rules: {
        list: client.rules.other_rules,
        hazmat_notes: client.rules.hazmat_notes || '',
        declared_value_norm: client.rules.declared_value_norm || '',
        exceptions_with_permission: client.rules.exceptions_with_permission,
      },
    }),
  )

  await safeQuery('client_contacts.delete', () =>
    db().from('client_contacts').delete().eq('client_id', dbId),
  )
  if (client.contacts.length) {
    // The staff note has its own column (database update 0056). Where the
    // database does not have it yet, an insert that names it is refused
    // whole. The contacts were just deleted, so they go in again without
    // the note rather than not at all. With no note to save the column is
    // not named, and the insert is the one it always was.
    const noted =
      client.contacts.some((c) => c.notes?.trim()) &&
      (await insertOk('client_contacts.insert_with_notes', () =>
        db()
          .from('client_contacts')
          .insert(clientContactRows(dbId, client.contacts, true)),
      ))
    if (
      !noted &&
      !(await insertOk('client_contacts.insert', () =>
        db()
          .from('client_contacts')
          .insert(clientContactRows(dbId, client.contacts)),
      ))
    ) {
      return null
    }
  }
  return updated ? dbId : null
}

/** A client's contacts as rows to insert; with `notes`, each row carries the staff note. */
export function clientContactRows(
  dbId: string,
  contacts: ClientProfile['contacts'],
  notes = false,
): Array<Record<string, unknown>> {
  return contacts.map((c) => ({
    client_id: dbId,
    name: c.name,
    role: c.role,
    email: c.email || null,
    cell: c.cell || null,
    kind: c.kind === 'dl' ? 'dl' : 'person',
    title: c.title?.trim() || null,
    eta_icaos: c.eta_icaos ?? [],
    notify_prefs: c.notify_prefs,
    ...(notes ? { notes: c.notes?.trim() || null } : {}),
  }))
}

/** Like safeQuery for a write with no answer: true when the database took it. */
async function insertOk(
  label: string,
  fn: () => PromiseLike<{ error: { message: string } | null }>,
): Promise<boolean> {
  try {
    const { error } = await fn()
    if (error) {
      console.warn(`[db] ${label}:`, error.message)
      return false
    }
    return true
  } catch (e) {
    console.warn(`[db] ${label}:`, e)
    return false
  }
}

export async function persistFbo(fbo: FboRow): Promise<void> {
  if (!canPersist()) return
  await ensureAirport(fbo.airport_icao)
  const existing = await safeQuery('fbos.by_id', () =>
    db().from('fbos').select('id').eq('id', fbo.id).maybeSingle(),
  )
  const payload = {
    icao: fbo.airport_icao.toUpperCase(),
    name: fbo.name,
    phone: fbo.phone || null,
    after_hours_phone: fbo.after_hours_phone || null,
    is_24hr: fbo.is_24hr,
    forklift: fbo.forklift,
    forklift_capacity_lbs: fbo.forklift_capacity_lbs,
    gl_insurance: fbo.gl_insurance,
    gl_coverage: fbo.gl_coverage,
    handling_fee: fbo.fee_handling,
    ramp_fee: fbo.fee_ramp,
    overnight_fee: fbo.fee_overnight,
    callout_fee: fbo.fee_callout,
    fees_waived_with_fuel: fbo.fees_waived_with_fuel,
    last_verified: fbo.last_verified,
    needs_info: fbo.needs_info,
    street: fbo.street || null,
    city: fbo.city || null,
    state: fbo.state || null,
    zip: fbo.zip || null,
    lat: fbo.lat,
    lon: fbo.lon,
    notes: fbo.notes || null,
    hours: fbo.hours || null,
    cargo_handling: fbo.cargo_handling ?? null,
    website: fbo.website || null,
    confirmed_on: fbo.confirmed_on ?? null,
    confirmed_by: fbo.confirmed_by || null,
    web_checked_on: fbo.web_checked_on ?? null,
    sources: fbo.sources ?? [],
    closed_on: fbo.closed_on ?? null,
  }
  if (existing && typeof existing === 'object' && 'id' in existing) {
    await safeQuery('fbos.update', () =>
      db().from('fbos').update(payload).eq('id', fbo.id),
    )
  } else {
    await safeQuery('fbos.insert', () =>
      db().from('fbos').insert({ id: fbo.id, ...payload }),
    )
  }
}

export async function deleteFboFromDb(id: string): Promise<void> {
  if (!canPersist()) return
  await safeQuery('fbos.delete', () => db().from('fbos').delete().eq('id', id))
}

export async function persistShiftStart(shift: ShiftRow): Promise<void> {
  if (!canPersist()) return
  // Multi-dispatcher: do not deactivate other active shifts
  await safeQuery('shifts.upsert', () =>
    db().from('shifts').upsert(
      {
        id: shift.id,
        person: shift.person_name,
        phone: shift.phone,
        starts_at: shift.started_at,
        ends_at: null,
        active: true,
        notes: shift.notes,
      },
      { onConflict: 'id' },
    ),
  )
}

export async function persistShiftEnd(shiftId: string): Promise<void> {
  if (!canPersist()) return
  await safeQuery('shifts.end', () =>
    db()
      .from('shifts')
      .update({ active: false, ends_at: new Date().toISOString() })
      .eq('id', shiftId),
  )
}

export async function persistStaffPresence(row: {
  staff_id: string
  name: string
  phone: string
  last_seen_at: string
}): Promise<void> {
  if (!canPersist()) return
  await safeQuery('staff_presence.upsert', () =>
    db().from('staff_presence').upsert(
      {
        staff_id: row.staff_id,
        name: row.name,
        phone: row.phone,
        last_seen_at: row.last_seen_at,
      },
      { onConflict: 'staff_id' },
    ),
  )
}

export async function clearStaffPresence(staffId: string): Promise<void> {
  if (!canPersist()) return
  await safeQuery('staff_presence.delete', () =>
    db().from('staff_presence').delete().eq('staff_id', staffId),
  )
}

export async function persistCommsMessage(opts: {
  channel: 'sms' | 'email' | 'voice' | 'web'
  to_addr: string
  body: string
  trip_id?: string | null
  direction?: 'out' | 'in'
}): Promise<void> {
  if (!canPersist()) return
  await safeQuery('comms_messages.insert', () =>
    db().from('comms_messages').insert({
      channel: opts.channel,
      direction: opts.direction ?? 'out',
      to_ref: opts.to_addr,
      body: opts.body,
      trip_id: opts.trip_id ?? null,
      delivery_status: 'sent',
    }),
  )
}

export async function persistLead(lead: Lead): Promise<void> {
  if (!canPersist()) return
  await safeQuery('leads.upsert', () =>
    db().from('leads').upsert(
      {
        id: lead.id,
        company: lead.company,
        contact_name: lead.contact_name,
        title: lead.title,
        email: lead.email,
        phone: lead.phone,
        kind: lead.kind,
        status: lead.status,
        last_contacted_at: lead.last_contacted_at,
        next_follow_up_at: lead.next_follow_up_at,
        notes: lead.notes,
        last_touch_note: lead.last_touch_note,
        owner: lead.owner,
        created_at: lead.created_at,
        updated_at: lead.updated_at,
      },
      { onConflict: 'id' },
    ),
  )
}

export async function deleteLead(id: string): Promise<void> {
  if (!canPersist()) return
  await safeQuery('leads.delete', () => db().from('leads').delete().eq('id', id))
}
