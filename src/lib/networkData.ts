import type { AircraftRow, NetworkFixture, OperatorRow } from '@/lib/types'
import { supabase, isSupabaseConfigured } from '@/lib/supabase'
import { syncWatchedFromFleet } from '@/lib/watchedTailsStore'
import { typeSpecMap } from '@/domain/networkSheet'
import { OPERATOR_FORM_COLUMNS, OPERATOR_ON_FILE_COLUMNS } from '@/domain/operatorOnFile'
import { unifyAircraftType } from '@/lib/aircraftTypeCatalog'

export type { OperatorRow, AircraftRow }

export type NetworkLoadSource = 'live' | 'fixture'

export type LoadedNetwork = NetworkFixture & {
  source: NetworkLoadSource
  /**
   * Whether the live database has the columns of database update 0056:
   * the operator details on file, and the class of each aircraft. Unset
   * when the list is the bundled one.
   */
  on_file_live?: { operators: boolean; aircraft: boolean }
  /**
   * Whether the live database has the operator columns of database update
   * 0059: insurance carrier and insurance expiry. Unset when the list is the
   * bundled one.
   */
  form_fields_live?: boolean
}

let cached: LoadedNetwork | null = null
const listeners = new Set<() => void>()

function bump() {
  for (const l of listeners) l()
}

export function subscribeNetworkCache(fn: () => void): () => void {
  listeners.add(fn)
  return () => {
    listeners.delete(fn)
  }
}

export function getCachedNetwork(): LoadedNetwork | null {
  return cached
}

export function invalidateNetworkCache(): void {
  cached = null
  bump()
}

/** Patch in-memory fleet after sheet edits (keeps one spine for routing). */
export function patchCachedAircraft(
  aircraftId: string,
  patch: Partial<AircraftRow>,
): void {
  if (!cached) return
  const i = cached.aircraft.findIndex((a) => a.id === aircraftId)
  if (i < 0) return
  cached.aircraft[i] = { ...cached.aircraft[i], ...patch }
  bump()
}

export function patchCachedOperator(
  operatorId: string,
  patch: Partial<OperatorRow>,
): void {
  if (!cached) return
  const i = cached.operators.findIndex((o) => o.id === operatorId)
  if (i < 0) return
  cached.operators[i] = { ...cached.operators[i], ...patch }
  for (const a of cached.aircraft) {
    if (a.operator_id !== operatorId) continue
    if (patch.name !== undefined) a.operator_name = patch.name ?? a.operator_name
  }
  bump()
}

/** Insert or replace an operator in the in-memory fleet (desk quick-add). */
export function upsertCachedOperator(op: OperatorRow): void {
  if (!cached) return
  const i = cached.operators.findIndex((o) => o.id === op.id)
  if (i >= 0) cached.operators[i] = { ...cached.operators[i], ...op }
  else cached.operators = [op, ...cached.operators]
  bump()
}

/**
 * Insert or update an aircraft row in the in-memory Network cache
 * (D085 accept for new / reassigned tails). Returns null if network not loaded.
 */
export function upsertCachedAircraft(input: {
  operator_id: string
  operator_name: string
  tail: string
  type_name: string | null
  base_icao?: string | null
  id?: string
}): AircraftRow | null {
  if (!cached) return null
  const tail = String(input.tail ?? '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
  if (!tail) return null

  const existingIdx = cached.aircraft.findIndex(
    (a) =>
      a.tail.trim().toUpperCase().replace(/[^A-Z0-9]/g, '') === tail &&
      a.operator_id === input.operator_id,
  )
  const typeName =
    unifyAircraftType(input.type_name) ||
    (input.type_name || '').trim() ||
    null
  const nowNeeds: AircraftRow['needs_info'] = []
  if (!typeName || typeName === 'Unknown') {
    nowNeeds.push({ field: 'type_name', note: 'Verify type from D085' })
  }

  if (existingIdx >= 0) {
    const prev = cached.aircraft[existingIdx]!
    const next: AircraftRow = {
      ...prev,
      type_name: typeName || prev.type_name,
      base_icao: input.base_icao ?? prev.base_icao,
      operator_name: input.operator_name || prev.operator_name,
      active: true,
    }
    cached.aircraft[existingIdx] = next
    bump()
    return next
  }

  const row: AircraftRow = {
    id: input.id ?? crypto.randomUUID(),
    operator_id: input.operator_id,
    operator_name: input.operator_name,
    tail,
    type_name: typeName,
    category: null,
    engines: null,
    cargo_pax: null,
    crew: null,
    base_icao: input.base_icao ?? null,
    cruise_kts: null,
    range_nm: null,
    mtow_lbs: null,
    max_payload_lbs: null,
    seats: null,
    fet_applies: null,
    needs_info: nowNeeds,
    active: true,
  }
  cached.aircraft = [row, ...cached.aircraft]
  const op = cached.operators.find((o) => o.id === input.operator_id)
  if (op) {
    op.aircraft_count = (op.aircraft_count ?? 0) + 1
  }
  bump()
  return row
}

function enrichAircraftFromSpecs(
  aircraft: AircraftRow[],
  type_specs: Array<Record<string, unknown>>,
): AircraftRow[] {
  const specs = typeSpecMap(type_specs)
  return aircraft.map((a) => {
    const spec = a.type_name ? specs.get(a.type_name) : undefined
    if (!spec) return a
    // Do not copy door/cabin onto the row — sheet merge keeps type-library
    // provenance (gold defaults). Routing joins type_specs separately.
    return {
      ...a,
      range_nm: a.range_nm ?? spec.range_nm ?? null,
      cruise_kts: a.cruise_kts ?? spec.cruise_kts ?? null,
      mtow_lbs: a.mtow_lbs ?? spec.mtow_lbs ?? null,
      max_payload_lbs: a.max_payload_lbs ?? spec.max_payload_lbs ?? null,
      seats: a.seats ?? spec.seats ?? null,
    }
  })
}

function buildRateByKey(
  rates: Array<Record<string, unknown>> | null,
): Map<string, number> {
  const rateByKey = new Map<string, number>()
  if (!rates) return rateByKey
  const today = new Date().toISOString().slice(0, 10)
  for (const row of rates) {
    const from = row.effective_from ? String(row.effective_from) : null
    const to = row.effective_to ? String(row.effective_to) : null
    if (from && from > today) continue
    if (to && to < today) continue
    const rpm = row.rate_per_nm == null ? null : Number(row.rate_per_nm)
    if (rpm == null || !Number.isFinite(rpm)) continue
    const key = `${row.operator_id}::${String(row.type_name ?? '').trim()}`
    if (!rateByKey.has(key)) rateByKey.set(key, rpm)
  }
  return rateByKey
}

async function loadFixtureNetwork(): Promise<NetworkFixture> {
  const mod = await import('@/fixtures/network.json')
  return mod.default as NetworkFixture
}

/**
 * Live `aircraft` has no history $/NM columns — overlay CSV fixture rates
 * (and missing door/range/cargo_pax) by tail. Never clobbers rates_block.
 */
function mergeFixtureFleetFields(
  live: AircraftRow[],
  fixture: NetworkFixture,
): AircraftRow[] {
  const byTail = new Map(
    fixture.aircraft.map((a) => [a.tail.trim().toUpperCase(), a] as const),
  )
  return live.map((a) => {
    const f = byTail.get(a.tail.trim().toUpperCase())
    if (!f) return a
    const hasBlock =
      a.rate_per_nm != null && Number.isFinite(Number(a.rate_per_nm))
    return {
      ...a,
      cargo_pax: a.cargo_pax ?? f.cargo_pax,
      range_nm: a.range_nm ?? f.range_nm,
      door_w_in: a.door_w_in ?? f.door_w_in,
      door_h_in: a.door_h_in ?? f.door_h_in,
      avg_op_per_nm_circuit:
        f.avg_op_per_nm_circuit ?? a.avg_op_per_nm_circuit ?? null,
      med_assumed_op_per_nm:
        f.med_assumed_op_per_nm ?? a.med_assumed_op_per_nm ?? null,
      rate_source: hasBlock
        ? 'block_rate'
        : (f.rate_source ?? a.rate_source ?? null),
      fet_applies: a.fet_applies ?? f.fet_applies,
    }
  })
}

function textOrNull(v: unknown): string | null {
  const s = v == null ? '' : String(v).trim()
  return s || null
}

function wholeOrNull(v: unknown): number | null {
  const n = v == null || v === '' ? NaN : Number(v)
  return Number.isFinite(n) && n > 0 ? Math.round(n) : null
}

/** The operator details on file (database update 0056) off one database row. */
function onFileFromRow(row: Record<string, unknown>): Partial<OperatorRow> {
  return {
    insurance_amount_cents: wholeOrNull(row.insurance_amount_cents),
    insurance_notes: textOrNull(row.insurance_notes),
    verified_address: textOrNull(row.verified_address),
    billing_address: textOrNull(row.billing_address),
    billing_email: textOrNull(row.billing_email),
    website: textOrNull(row.website),
    faa_office: textOrNull(row.faa_office),
    best_use: textOrNull(row.best_use),
    fleet_size: wholeOrNull(row.fleet_size),
  }
}

export async function loadNetwork(): Promise<LoadedNetwork> {
  if (cached) return cached

  if (isSupabaseConfigured && supabase) {
    const [
      { data: operators, error: oErr },
      { data: aircraft, error: aErr },
      { data: specs, error: sErr },
      { data: contacts, error: cErr },
      { data: rates, error: rErr },
      { data: opOnFile, error: oxErr },
      { data: acClass, error: axErr },
      { data: opForm, error: ofErr },
    ] = await Promise.all([
      supabase
        .from('operators')
        .select(
          'id,name,base_icao,needs_info,ops_email,notes,quote_link_channel,certificate_no',
        ),
      supabase
        .from('aircraft')
        .select(
          'id,operator_id,tail,type_name,category,engines,cargo_pax,crew,base_icao,cruise_kts,range_nm,mtow_lbs,max_payload_lbs,seats,door_type,door_w_in,door_h_in,cabin_l_ft,cabin_w_ft,cabin_h_ft,cabin_vol_cuft,insurance_expiry,needs_info,active,operators(name)',
        ),
      supabase.from('type_specs').select('*'),
      supabase
        .from('operator_contacts')
        .select('operator_id,name,role,cell,email')
        .order('created_at', { ascending: true }),
      supabase
        .from('rates_block')
        .select('operator_id,type_name,rate_per_nm,effective_from,effective_to'),
      // The columns of database update 0056 are asked for on their own, so
      // a database that does not have them yet still loads the rest as before.
      supabase.from('operators').select(`id,${OPERATOR_ON_FILE_COLUMNS.join(',')}`),
      supabase.from('aircraft').select('id,aircraft_class'),
      // The same for database update 0059: insurance carrier and expiry.
      supabase.from('operators').select(`id,${OPERATOR_FORM_COLUMNS.join(',')}`),
    ])
    // Only use live DB when it actually has fleet rows — empty project
    // must fall through to the bundled fixture or intake/quote recommend nothing.
    if (!oErr && !aErr && operators && aircraft && aircraft.length > 0) {
      const fixture = await loadFixtureNetwork()

      const contactByOp = new Map<
        string,
        { name: string | null; cell: string | null; email: string | null }
      >()
      if (!cErr && contacts) {
        for (const c of contacts) {
          const oid = c.operator_id as string
          if (contactByOp.has(oid)) continue
          contactByOp.set(oid, {
            name: (c.name as string | null) ?? null,
            cell: (c.cell as string | null) ?? null,
            email: (c.email as string | null) ?? null,
          })
        }
      }

      const rateByKey = !rErr
        ? buildRateByKey(rates as Array<Record<string, unknown>> | null)
        : new Map<string, number>()

      const onFileByOp = new Map<string, Partial<OperatorRow>>()
      if (!oxErr && opOnFile) {
        for (const row of opOnFile as unknown as Array<Record<string, unknown>>) {
          onFileByOp.set(String(row.id), onFileFromRow(row))
        }
      }
      if (!ofErr && opForm) {
        for (const row of opForm as unknown as Array<Record<string, unknown>>) {
          const id = String(row.id)
          onFileByOp.set(id, {
            ...onFileByOp.get(id),
            insurance_carrier: textOrNull(row.insurance_carrier),
            insurance_expires_on: textOrNull(row.insurance_expires_on)?.slice(0, 10) ?? null,
          })
        }
      }
      const classByAircraft = new Map<string, string | null>()
      if (!axErr && acClass) {
        for (const row of acClass as unknown as Array<Record<string, unknown>>) {
          classByAircraft.set(String(row.id), textOrNull(row.aircraft_class))
        }
      }

      const ops: OperatorRow[] = operators.map((o) => {
        const ct = contactByOp.get(o.id as string)
        const ch = o.quote_link_channel as string | null | undefined
        return {
          id: o.id as string,
          name: o.name as string,
          base_icao: (o.base_icao as string | null) ?? null,
          needs_info: (o.needs_info as OperatorRow['needs_info']) ?? [],
          aircraft_count: aircraft.filter((a) => a.operator_id === o.id).length,
          contact_name: ct?.name ?? null,
          contact_cell: ct?.cell ?? null,
          contact_email: ct?.email ?? null,
          ops_email: (o.ops_email as string | null) ?? null,
          notes: (o.notes as string | null) ?? null,
          certificate_no: (o.certificate_no as string | null) ?? null,
          quote_link_channel:
            ch === 'sms' || ch === 'email' || ch === 'both' ? ch : 'both',
          ...onFileByOp.get(o.id as string),
        }
      })

      let acs: AircraftRow[] = mergeFixtureFleetFields(
        aircraft.map((a) => {
          const opRel = a.operators as unknown as { name: string } | null
          const typeName = (a.type_name as string | null) ?? null
          const rateKey = `${a.operator_id}::${(typeName ?? '').trim()}`
          const blockRate = rateByKey.get(rateKey) ?? null
          return {
            id: a.id as string,
            operator_id: a.operator_id as string,
            operator_name: opRel?.name ?? '',
            tail: a.tail as string,
            type_name: typeName,
            category: (a.category as string | null) ?? null,
            engines: (a.engines as string | null) ?? null,
            cargo_pax: (a.cargo_pax as string | null) ?? null,
            crew: (a.crew as string | null) ?? null,
            base_icao: (a.base_icao as string | null) ?? null,
            cruise_kts: (a.cruise_kts as number | null) ?? null,
            range_nm: (a.range_nm as number | null) ?? null,
            mtow_lbs: (a.mtow_lbs as number | null) ?? null,
            max_payload_lbs: (a.max_payload_lbs as number | null) ?? null,
            seats: (a.seats as number | null) ?? null,
            door_type: (a.door_type as string | null) ?? null,
            door_w_in: a.door_w_in == null ? null : Number(a.door_w_in),
            door_h_in: a.door_h_in == null ? null : Number(a.door_h_in),
            cabin_l_ft: (a.cabin_l_ft as number | null) ?? null,
            cabin_w_ft: (a.cabin_w_ft as number | null) ?? null,
            cabin_h_ft: (a.cabin_h_ft as number | null) ?? null,
            cabin_vol_cuft: (a.cabin_vol_cuft as number | null) ?? null,
            insurance_expiry: a.insurance_expiry
              ? String(a.insurance_expiry)
              : null,
            rate_per_nm: blockRate,
            rate_source: blockRate != null ? ('block_rate' as const) : null,
            avg_op_per_nm_circuit: null,
            med_assumed_op_per_nm: null,
            fet_applies: null,
            needs_info: (a.needs_info as AircraftRow['needs_info']) ?? [],
            active: Boolean(a.active),
            ...(classByAircraft.has(a.id as string)
              ? { aircraft_class: classByAircraft.get(a.id as string) ?? null }
              : {}),
          }
        }),
        fixture,
      )

      let typeSpecs = (!sErr && specs ? specs : []) as Array<
        Record<string, unknown>
      >
      if (typeSpecs.length === 0) {
        typeSpecs = fixture.type_specs ?? []
      }
      acs = enrichAircraftFromSpecs(acs, typeSpecs)

      cached = {
        importedAt: new Date().toISOString(),
        operators: ops,
        aircraft: acs,
        airports: [],
        type_specs: typeSpecs,
        counts: {
          operators: ops.length,
          aircraft: acs.length,
          airports: 0,
          needs_info_tasks: acs.reduce((n, a) => n + a.needs_info.length, 0),
        },
        source: 'live',
        on_file_live: { operators: !oxErr, aircraft: !axErr },
        form_fields_live: !ofErr,
      }
      syncWatchedFromFleet(acs)
      bump()
      return cached
    }
  }

  // Lazy-load fixture only when DB is empty / unavailable (~400KB)
  const fixture = await loadFixtureNetwork()
  const enriched = enrichAircraftFromSpecs(
    fixture.aircraft,
    fixture.type_specs ?? [],
  )
  cached = {
    ...fixture,
    aircraft: enriched,
    source: 'fixture',
  }
  syncWatchedFromFleet(enriched)
  bump()
  return cached
}

export function __resetNetworkCacheForTests(): void {
  cached = null
}
