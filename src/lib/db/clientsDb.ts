/**
 * The shared client list, read from the database. Staff only: the table is
 * closed to the public key, so this returns nothing for anyone who has not
 * signed in with a code.
 */

import { DEFAULT_CLIENT_RULES, type ClientProfile, type ContactRole } from '@/lib/clientStore'
import { db, safeQuery } from '@/lib/db/client'

/** The made-up client an early database update put in (0002_demo_client.sql). */
function isSampleClient(r: Record<string, unknown>): boolean {
  return r.name === 'Demo Freight Co' && !r.legacy_key
}

/** Every client on the shared list. Null when it could not be read. */
export async function fetchSharedClients(): Promise<ClientProfile[] | null> {
  // Every column a contact has, whatever the database is up to: the staff
  // note (database update 0056) loads where it exists and is simply absent
  // where it does not.
  const clientSelect =
    'id,name,billing_terms,qb_customer_id,notes,invoice_email,last_po,po_prefix,legacy_key,profile,client_contacts(*),client_rules(*)'
  // Prod can lag 0035 (kind / title / eta_icaos). A 400 on those columns
  // used to drop the whole directory, so Approved lost every recipient.
  const clientSelectLegacy =
    'id,name,billing_terms,qb_customer_id,notes,invoice_email,last_po,po_prefix,legacy_key,profile,client_contacts(id,name,role,email,cell,notify_prefs),client_rules(*)'
  let clientRows: Array<Record<string, unknown>> | null = await safeQuery(
    'clients',
    () => db().from('clients').select(clientSelect).order('name'),
  )
  if (!clientRows) {
    clientRows = await safeQuery('clients.legacy_contacts', () =>
      db().from('clients').select(clientSelectLegacy).order('name'),
    )
  }
  if (!Array.isArray(clientRows)) return null
  return clientRows
    .filter((r) => !isSampleClient(r))
    .map((r: Record<string, unknown>) => {
      const contactsRaw = (r.client_contacts as Array<Record<string, unknown>>) ?? []
      const rulesRaw = (r.client_rules as Array<Record<string, unknown>>)?.[0]
      const profile = r.profile && typeof r.profile === 'object' ? (r.profile as Record<string, unknown>) : {}
      return {
        id: String(r.legacy_key || r.id),
        supabase_id: String(r.id),
        name: String(r.name ?? ''),
        // No column of its own: see profileForDb in persist.ts.
        email: typeof profile.primary_email === 'string' ? profile.primary_email : '',
        invoice_email: String(r.invoice_email ?? ''),
        contacts: contactsRaw.map((c) => {
          const p = (c.notify_prefs as Record<string, unknown>) ?? {}
          const etaRaw = c.eta_icaos
          const eta_icaos = Array.isArray(etaRaw)
            ? etaRaw.map((x) => String(x).trim().toUpperCase()).filter(Boolean)
            : undefined
          const kindRaw = String(c.kind ?? 'person').toLowerCase()
          const invoiceAlways = p.invoice_always
          return {
            id: String(c.id),
            name: String(c.name ?? ''),
            email: String(c.email ?? ''),
            cell: String(c.cell ?? ''),
            role: (c.role as ContactRole) || 'requester',
            kind: kindRaw === 'dl' ? ('dl' as const) : ('person' as const),
            title: c.title ? String(c.title) : undefined,
            eta_icaos: eta_icaos?.length ? eta_icaos : undefined,
            ...(c.notes ? { notes: String(c.notes) } : {}),
            notify_prefs: {
              request_alert: Boolean(p.request_alert),
              invoice: Boolean(p.invoice),
              tracker: Boolean(p.tracker),
              ...(invoiceAlways === true || invoiceAlways === false
                ? { invoice_always: Boolean(invoiceAlways) }
                : {}),
            },
          }
        }),
        last_po: r.last_po ? String(r.last_po) : null,
        po_prefix: r.po_prefix
          ? String(r.po_prefix)
          : r.last_po
            ? String(r.last_po).match(/^([A-Za-z]+)/)?.[1]?.toUpperCase() ?? null
            : null,
        pay_terms: String(r.billing_terms ?? 'Net 30'),
        notes: String(r.notes ?? ''),
        rules: {
          ...DEFAULT_CLIENT_RULES,
          dual_pilot_required: Boolean(rulesRaw?.dual_pilot_required),
          freight_only: Boolean(rulesRaw?.freight_only),
          multi_engine_only: Boolean(rulesRaw?.multi_engine_only),
          single_engine_turboprop_only: Boolean(
            rulesRaw?.single_engine_turboprop_only,
          ),
          no_single_engine_night: Boolean(rulesRaw?.no_single_engine_night),
          hazmat_allowed:
            rulesRaw?.hazmat_allowed == null
              ? true
              : Boolean(rulesRaw.hazmat_allowed),
          hazmat_notes: (() => {
            const raw = rulesRaw?.other_rules
            if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
              const notes = (raw as { hazmat_notes?: unknown }).hazmat_notes
              if (typeof notes === 'string') return notes
            }
            return ''
          })(),
          declared_value_norm: (() => {
            const raw = rulesRaw?.other_rules
            if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
              const norm = (raw as { declared_value_norm?: unknown })
                .declared_value_norm
              if (typeof norm === 'string' && norm.trim()) return norm
            }
            return rulesRaw?.max_declared_value
              ? String(rulesRaw.max_declared_value)
              : ''
          })(),
          exceptions_with_permission: (() => {
            const raw = rulesRaw?.other_rules
            if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
              return Boolean(
                (raw as { exceptions_with_permission?: unknown })
                  .exceptions_with_permission,
              )
            }
            return false
          })(),
          other_rules: (() => {
            const raw = rulesRaw?.other_rules
            if (Array.isArray(raw)) return raw.map(String)
            if (raw && typeof raw === 'object' && Array.isArray((raw as { list?: unknown }).list)) {
              return ((raw as { list: unknown[] }).list).map(String)
            }
            return []
          })(),
        },
        qb_customer_id: r.qb_customer_id ? String(r.qb_customer_id) : null,
        profile:
          r.profile && typeof r.profile === 'object'
            ? (r.profile as ClientProfile['profile'])
            : {},
      }
    })
}

/** Trips this computer filed under an id only it knew now point at the shared client. */
export async function pointTripsAtClient(oldId: string, clientDbId: string): Promise<void> {
  await safeQuery('trips.client', () =>
    db()
      .from('trips')
      .update({ client_id: clientDbId })
      .is('client_id', null)
      .eq('session_meta->>client_key', oldId),
  )
}
