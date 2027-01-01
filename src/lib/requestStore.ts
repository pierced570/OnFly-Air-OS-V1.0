/**
 * In-memory trip requests from portal + dispatcher intake.
 */

import {
  deriveReadyAt,
  forkliftFromDraft,
  laneFromDraft,
  summaryFromDraft,
  type TripRequestDraft,
  type TripRequestRecord,
  type TripRequestSource,
} from '@/domain/tripRequest'
import {
  addClient,
  listClients,
  subscribeClients,
  type ClientProfile,
} from '@/lib/clientStore'
import {
  notifyCostInquiry,
  notifyHardQuoteRequest,
  notifyPortalRequest,
  portalRequestReviewPath,
} from '@/lib/dispatchNotify'
import { raiseException } from '@/lib/exceptionStore'
import { addNeedsInfoTask } from '@/lib/needsInfoStore'
import { closeDeskRequest, sendRequestToDesk } from '@/lib/requestInbox'

const requests = new Map<string, TripRequestRecord>()
let refSeq = 9000
const listeners = new Set<() => void>()

/** Cached snapshot for useSyncExternalStore (must be referentially stable). */
let cachedList: TripRequestRecord[] = []

function rebuildCache() {
  cachedList = [...requests.values()].sort((a, b) =>
    b.created_at.localeCompare(a.created_at),
  )
}

function bump() {
  rebuildCache()
  for (const l of listeners) l()
}

export function subscribeRequests(fn: () => void): () => void {
  listeners.add(fn)
  return () => {
    listeners.delete(fn)
  }
}

export function listRequests(): TripRequestRecord[] {
  return cachedList
}

export function getRequest(id: string): TripRequestRecord | undefined {
  return requests.get(id)
}

function flagForkliftForDispatchers(
  row: TripRequestRecord,
): void {
  if (row.forklift.level === 'none' || !row.forklift.label) return
  const href = portalRequestReviewPath(row.id)
  const severity = row.forklift.level === 'required' ? 'late' : 'attn'
  raiseException({
    trip_id: null,
    trip_ref: row.ref,
    title:
      row.forklift.level === 'required'
        ? 'Forklift required'
        : 'Forklift recommended',
    detail: `R-${row.ref} · ${row.lane} · ${row.forklift.label}`,
    severity,
    href,
  })
  addNeedsInfoTask({
    entity_type: 'trip',
    entity_id: row.id,
    entity_label: `R-${row.ref} ${row.lane}`,
    field:
      row.forklift.level === 'required'
        ? 'forklift_required'
        : 'forklift_recommended',
    note: row.forklift.label,
    wizard: null,
  })
}

/** How long an email waits for the desk's own number before it goes without. */
const REF_WAIT_MS = 2500

/** To the shared list first, so the email carries the number the desk sees. */
async function reachDesk(row: TripRequestRecord, kind: 'estimate' | 'firm'): Promise<void> {
  const sent = sendRequestToDesk(row, kind).then((ref) => {
    if (ref == null) return
    row.ref = ref
    bump()
  })
  await Promise.race([sent, new Promise((r) => setTimeout(r, REF_WAIT_MS))])
}

/**
 * The desk's list, from the database. A request that is no longer open there
 * (quoted or dismissed on another desk) leaves this one too.
 */
const fromDesk = new Set<string>()
export function adoptDeskRequests(rows: TripRequestRecord[]): void {
  const open = new Set(rows.map((r) => r.id))
  for (const id of fromDesk) {
    if (!open.has(id)) {
      requests.delete(id)
      fromDesk.delete(id)
    }
  }
  for (const row of rows) {
    requests.set(row.id, row)
    fromDesk.add(row.id)
  }
  bump()
}

export function submitTripRequest(
  draft: TripRequestDraft,
  source: TripRequestSource,
  opts?: {
    /**
     * Portal soft quotes: email-only cost inquiry (no SMS / no desk ring).
     * Hard quote from soft page uses requestHardQuote → notifyHardQuoteRequest
     * (email + RingOut 858). Default `desk` keeps SMS + email + ring.
     * `app`: urgent, rings in the team's app, no email or phone ring (the
     * client is being put through on the phone at the same moment).
     */
    alert?: 'desk' | 'cost_inquiry' | 'none' | 'app'
  },
): TripRequestRecord {
  const id = crypto.randomUUID()
  const forklift = forkliftFromDraft(draft)
  const row: TripRequestRecord = {
    ...structuredClone(draft),
    id,
    ref: ++refSeq,
    source,
    status: 'submitted',
    created_at: new Date().toISOString(),
    ready_at: deriveReadyAt(draft),
    lane: laneFromDraft(draft),
    summary: summaryFromDraft(draft),
    hard_quote_requested_at: null,
    forklift,
  }
  requests.set(id, row)
  bump()
  flagForkliftForDispatchers(row)
  // Soft portal estimates use alert: 'cost_inquiry' (email only) or 'none' —
  // never notifyPortalRequest / desk SMS / ring. Hard quote → requestHardQuote.
  if (source === 'portal') {
    const alert = opts?.alert ?? 'desk'
    void reachDesk(row, alert === 'desk' || alert === 'app' ? 'firm' : 'estimate').then(() => {
      if (alert === 'cost_inquiry') void notifyCostInquiry(row)
      else if (alert === 'desk') void notifyPortalRequest(row)
    })
  }
  return row
}

export type HardQuoteNotifyResult = {
  row: TripRequestRecord
  ring_id: string | null
  ring_live: boolean
  ring_error: string | null
}

/** Client portal: escalate from estimated to hard quote (operator-confirmed numbers). */
export async function requestHardQuote(
  id: string,
): Promise<HardQuoteNotifyResult | undefined> {
  const row = requests.get(id)
  if (!row) return undefined
  if (!row.hard_quote_requested_at) {
    row.hard_quote_requested_at = new Date().toISOString()
    row.status = row.status === 'submitted' ? 'in_review' : row.status
    bump()
    // Await desk RingOut + email so the edge call finishes in this submit.
    await reachDesk(row, 'firm')
    const notify = await notifyHardQuoteRequest(row)
    return {
      row,
      ring_id: notify.ring_id,
      ring_live: notify.ring_live,
      ring_error: notify.ring_error,
    }
  }
  return {
    row,
    ring_id: null,
    ring_live: false,
    ring_error: 'Hard quote already requested — desk ring not sent again.',
  }
}

/** Attach spine trip + track token after portal soft/hard quote connect. */
export function attachRequestTripLink(
  id: string,
  link: { tripId: string; trackToken?: string | null },
): TripRequestRecord | undefined {
  const row = requests.get(id)
  if (!row) return undefined
  row.linked_trip_id = link.tripId
  if (link.trackToken) row.track_token = link.trackToken
  bump()
  return row
}

/** Bind portal requester to a client profile (one-click login + home filter). */
export function attachRequestClient(
  id: string,
  client: { clientId: string; clientName?: string | null },
): TripRequestRecord | undefined {
  const row = requests.get(id)
  if (!row) return undefined
  row.client_id = client.clientId
  if (client.clientName != null) row.client_name = client.clientName
  bump()
  return row
}

export function updateRequestStatus(
  id: string,
  status: TripRequestRecord['status'],
): void {
  const row = requests.get(id)
  if (!row) return
  row.status = status
  bump()
  if (status === 'quoted') closeDeskRequest(id, 'done')
  if (status === 'withdrawn') closeDeskRequest(id, 'dismissed')
}

/** Remove an incoming / board request entirely. */
export function deleteRequest(id: string): boolean {
  closeDeskRequest(id, 'dismissed')
  const ok = requests.delete(id)
  if (ok) bump()
  return ok
}

/** Re-export client helpers used by TripRequestForm. */
export { subscribeClients, listClients as listSessionClients }

export type SessionClient = Pick<ClientProfile, 'id' | 'name' | 'email'>

export function addSessionClient(name: string, email = ''): SessionClient {
  const trimmed = email.trim()
  return addClient({
    name,
    email: trimmed,
    invoice_email: trimmed,
    contacts: trimmed
      ? [{ name: trimmed.split('@')[0] || name, email: trimmed, role: 'requester' }]
      : [],
  })
}
