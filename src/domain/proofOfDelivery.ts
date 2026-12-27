/**
 * Proof of delivery (POD) — pure validation / normalisation. No I/O.
 *
 * A POD is a photo of the delivery plus the name and phone number of the
 * person it was handed to, stamped in UTC against the delivery leg.
 * Older trips only carry a `documents` stub (`#pod-xxxxxxxx` + free text);
 * those are still readable through `podFromLegacyDocument`.
 */

export type PodPhotoRef =
  | { kind: 'storage'; bucket: string; path: string }
  | { kind: 'inline'; data_url: string }

export type ProofOfDelivery = {
  id: string
  /** Trip leg the hand-off closed (prefix only on legacy stubs). */
  leg_id: string
  /** Null on legacy stubs, or when a local photo had to be dropped. */
  photo: PodPhotoRef | null
  recipient_name: string
  /** E.164 (`+12165550100`). Staff only — never rendered to clients. */
  recipient_phone: string
  note: string
  /** UTC ISO-8601 instant the delivery was logged. */
  delivered_at: string
  captured_by: string
  /** Rebuilt from the old `#pod-` document stub. */
  legacy?: boolean
  /**
   * Set on a hand-over logged at pickup. Absent means a delivery. Pickup
   * records share this shape (`recipient_*` holds the person handing over,
   * `delivered_at` the pickup time) but never count as a proof of delivery.
   */
  kind?: 'pickup'
}

/** What the client tracking page may show — no phone, no driver note. */
export type ClientPodView = {
  id: string
  photo: PodPhotoRef | null
  recipientName: string
  deliveredAt: string
  legacy: boolean
}

export type PodDraft = {
  hasPhoto: boolean
  recipientName: string
  recipientPhone: string
  note?: string
}

export type PodField = 'photo' | 'recipient_name' | 'recipient_phone'
export type PodFieldErrors = Partial<Record<PodField, string>>

export type PodDraftResult = {
  ok: boolean
  errors: PodFieldErrors
  value: { recipient_name: string; recipient_phone: string; note: string }
}

export const POD_NAME_MAX = 80
export const POD_NOTE_MAX = 280
export const POD_PHOTO_MAX_EDGE_PX = 1280

const DELIVERY_LEG_TYPES = new Set(['offload', 'truck_delivery'])

export function normalizePodName(raw: string): string {
  return String(raw ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, POD_NAME_MAX)
}

/**
 * Phone → E.164. Bare 10-digit numbers are read as US/Canada.
 * Returns null when it cannot be a dialable number.
 */
export function normalizePodPhone(raw: string): string | null {
  const s = String(raw ?? '').trim()
  if (!s) return null
  // Drop a trailing extension ("x12", "ext. 12") before counting digits.
  const main = s.replace(/\s*(?:x|ext\.?)\s*\d+\s*$/i, '')
  const digits = main.replace(/\D/g, '')
  if (main.startsWith('+')) {
    return digits.length >= 8 && digits.length <= 15 ? `+${digits}` : null
  }
  if (digits.length === 10) return `+1${digits}`
  if (digits.length === 11 && digits.startsWith('1')) return `+${digits}`
  return null
}

/** `+12165550100` → `(216) 555-0100`; other countries stay E.164. */
export function formatPodPhone(e164: string): string {
  const m = /^\+1(\d{3})(\d{3})(\d{4})$/.exec(String(e164 ?? '').trim())
  return m ? `(${m[1]}) ${m[2]}-${m[3]}` : String(e164 ?? '').trim()
}

export function podTelHref(phone: string): string {
  const cleaned = String(phone ?? '').replace(/[^\d+]/g, '')
  return cleaned ? `tel:${cleaned}` : ''
}

/** Photo, recipient name and recipient phone are all required. */
export function validatePodDraft(draft: PodDraft): PodDraftResult {
  const errors: PodFieldErrors = {}
  const name = normalizePodName(draft.recipientName)
  const phone = normalizePodPhone(draft.recipientPhone)
  const note = String(draft.note ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, POD_NOTE_MAX)

  if (!draft.hasPhoto) errors.photo = 'Take a photo of the delivery.'
  if (name.length < 2 || !/\p{L}/u.test(name)) {
    errors.recipient_name = 'Enter the name of the person who received it.'
  }
  if (!String(draft.recipientPhone ?? '').trim()) {
    errors.recipient_phone = 'Enter the receiver’s phone number.'
  } else if (!phone) {
    errors.recipient_phone = 'That phone number looks incomplete.'
  }

  return {
    ok: Object.keys(errors).length === 0,
    errors,
    value: { recipient_name: name, recipient_phone: phone ?? '', note },
  }
}

/** The same checks, worded for the hand-over at pickup. */
export function pickupFieldErrors(errors: PodFieldErrors): PodFieldErrors {
  const out: PodFieldErrors = {}
  if (errors.photo) out.photo = 'Take a photo of the load.'
  if (errors.recipient_name) {
    out.recipient_name = 'Enter the name of the person handing it over.'
  }
  if (errors.recipient_phone) {
    out.recipient_phone = /incomplete/i.test(errors.recipient_phone)
      ? errors.recipient_phone
      : 'Enter their phone number.'
  }
  return out
}

export function isDeliveryLegType(type: string | null | undefined): boolean {
  return DELIVERY_LEG_TYPES.has(String(type ?? ''))
}

type LegLike = {
  id: string
  seq?: number
  type?: string
  one_tap_token?: string
}

/**
 * The leg that needs a POD: the last delivery-type leg of the trip
 * (door hand-off when there is a truck delivery, otherwise the offload).
 * Trips without typed legs fall back to the old `del-` token prefix.
 */
export function podLegId(legs: LegLike[]): string | null {
  const ordered = [...legs].sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0))
  for (let i = ordered.length - 1; i >= 0; i--) {
    if (isDeliveryLegType(ordered[i].type)) return ordered[i].id
  }
  for (let i = ordered.length - 1; i >= 0; i--) {
    if (/^del(ivery)?-/.test(ordered[i].one_tap_token ?? '')) return ordered[i].id
  }
  return null
}

export function legRequiresPod(legs: LegLike[], legId: string): boolean {
  return podLegId(legs) === legId
}

/**
 * The leg where the load changes hands at pickup: the truck pickup when there
 * is one, otherwise the aircraft's positioning leg (it ends at the pickup
 * airport, where the crew takes the load). Never the delivery leg.
 */
export function pickupLegId(legs: LegLike[]): string | null {
  const ordered = [...legs].sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0))
  const delivery = podLegId(legs)
  const hit =
    ordered.find((l) => l.type === 'truck_pickup') ??
    ordered.find((l) => l.type === 'position') ??
    ordered.find((l) => (l.one_tap_token ?? '').startsWith('pu-'))
  return hit && hit.id !== delivery ? hit.id : null
}

export function legRequiresPickupProof(legs: LegLike[], legId: string): boolean {
  return pickupLegId(legs) === legId
}

export function isInlineImageDataUrl(v: unknown): v is string {
  return typeof v === 'string' && /^data:image\/[a-z0-9.+-]+;base64,/i.test(v)
}

function parsePhotoRef(raw: unknown): PodPhotoRef | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  if (r.kind === 'storage' && typeof r.path === 'string' && r.path.trim()) {
    return {
      kind: 'storage',
      bucket: typeof r.bucket === 'string' && r.bucket ? r.bucket : 'trip-docs',
      path: r.path,
    }
  }
  if (r.kind === 'inline' && isInlineImageDataUrl(r.data_url)) {
    return { kind: 'inline', data_url: r.data_url }
  }
  return null
}

function toUtcIso(raw: unknown): string | null {
  if (typeof raw !== 'string' || !raw.trim()) return null
  const ms = Date.parse(raw)
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null
}

/** Defensive parse of stored PODs (localStorage / session_meta jsonb). */
export function normalizeProofsOfDelivery(raw: unknown): ProofOfDelivery[] {
  if (!Array.isArray(raw)) return []
  const out: ProofOfDelivery[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const r = item as Record<string, unknown>
    const id = typeof r.id === 'string' ? r.id.trim() : ''
    const at = toUtcIso(r.delivered_at)
    if (!id || !at || seen.has(id)) continue
    seen.add(id)
    out.push({
      id,
      leg_id: typeof r.leg_id === 'string' ? r.leg_id : '',
      photo: parsePhotoRef(r.photo),
      recipient_name: normalizePodName(String(r.recipient_name ?? '')),
      recipient_phone: String(r.recipient_phone ?? '').trim(),
      note: String(r.note ?? '').trim().slice(0, POD_NOTE_MAX),
      delivered_at: at,
      captured_by: String(r.captured_by ?? 'field'),
      ...(r.legacy === true ? { legacy: true } : {}),
      ...(r.kind === 'pickup' ? { kind: 'pickup' as const } : {}),
    })
  }
  return out.sort((a, b) => a.delivered_at.localeCompare(b.delivered_at))
}

export function buildProofOfDelivery(input: {
  id: string
  legId: string
  photo: PodPhotoRef | null
  recipientName: string
  recipientPhone: string
  note?: string
  deliveredAt: string
  capturedBy?: string
  /** 'pickup' for a hand-over at pickup; delivery when left out. */
  kind?: 'pickup' | 'delivery'
}): ProofOfDelivery {
  return {
    id: input.id,
    leg_id: input.legId,
    photo: input.photo,
    recipient_name: normalizePodName(input.recipientName),
    recipient_phone:
      normalizePodPhone(input.recipientPhone) ?? input.recipientPhone.trim(),
    note: String(input.note ?? '').replace(/\s+/g, ' ').trim().slice(0, POD_NOTE_MAX),
    delivered_at: toUtcIso(input.deliveredAt) ?? input.deliveredAt,
    captured_by: input.capturedBy?.trim() || 'field',
    ...(input.kind === 'pickup' ? { kind: 'pickup' as const } : {}),
  }
}

type DocLike = { id: string; kind: string; title: string; at: string; url: string }

const LEGACY_URL_RE = /^#pod-([0-9a-z-]*)$/i
const DEFAULT_TITLE_RE = /^POD\s*·\s*T-\d+$/i

/**
 * Old stub: `{ kind: 'pod', url: '#pod-<leg id prefix>', title: note | 'POD · T-123' }`.
 * The single free-text box held "POD note / receiver name", so it is kept as
 * the note — it is never promoted to a recipient name.
 */
export function podFromLegacyDocument(doc: DocLike): ProofOfDelivery | null {
  if (!doc || doc.kind !== 'pod') return null
  const m = LEGACY_URL_RE.exec(String(doc.url ?? ''))
  if (!m) return null
  const title = String(doc.title ?? '').trim()
  return {
    id: doc.id,
    leg_id: m[1],
    photo: null,
    recipient_name: '',
    recipient_phone: '',
    note: DEFAULT_TITLE_RE.test(title) ? '' : title.slice(0, POD_NOTE_MAX),
    delivered_at: toUtcIso(doc.at) ?? String(doc.at ?? ''),
    captured_by: 'field',
    legacy: true,
  }
}

/** Typed PODs plus any legacy document stubs, oldest first. */
export function listProofsOfDelivery(trip: {
  proofs_of_delivery?: unknown
  documents?: DocLike[] | null
}): ProofOfDelivery[] {
  const all = normalizeProofsOfDelivery(trip.proofs_of_delivery)
  const ids = new Set(all.map((p) => p.id))
  // Pickup hand-overs live in the same list but are not proofs of delivery.
  const typed = all.filter((p) => p.kind !== 'pickup')
  const legacy: ProofOfDelivery[] = []
  for (const d of trip.documents ?? []) {
    if (ids.has(d.id)) continue
    const pod = podFromLegacyDocument(d)
    if (pod) legacy.push(pod)
  }
  return [...typed, ...legacy].sort((a, b) =>
    a.delivered_at.localeCompare(b.delivered_at),
  )
}

export function latestProofOfDelivery(trip: {
  proofs_of_delivery?: unknown
  documents?: DocLike[] | null
}): ProofOfDelivery | null {
  const all = listProofsOfDelivery(trip)
  return all.length ? all[all.length - 1] : null
}

export function toClientPodView(pod: ProofOfDelivery): ClientPodView {
  return {
    id: pod.id,
    photo: pod.photo,
    recipientName: pod.recipient_name,
    deliveredAt: pod.delivered_at,
    legacy: pod.legacy === true,
  }
}

export function clientPodViewForTrip(trip: {
  proofs_of_delivery?: unknown
  documents?: DocLike[] | null
}): ClientPodView | null {
  const pod = latestProofOfDelivery(trip)
  return pod ? toClientPodView(pod) : null
}

/** Hand-overs logged at pickup, oldest first. Staff view — includes phone. */
export function listPickupProofs(trip: {
  proofs_of_delivery?: unknown
}): ProofOfDelivery[] {
  return normalizeProofsOfDelivery(trip.proofs_of_delivery).filter(
    (p) => p.kind === 'pickup',
  )
}

export function latestPickupProof(trip: {
  proofs_of_delivery?: unknown
}): ProofOfDelivery | null {
  const all = listPickupProofs(trip)
  return all.length ? all[all.length - 1] : null
}

/**
 * What a client may see of the pickup: photo, name and time — the same cut
 * as the delivery view. `deliveredAt` holds the pickup time.
 */
export function clientPickupViewForTrip(trip: {
  proofs_of_delivery?: unknown
}): ClientPodView | null {
  const proof = latestPickupProof(trip)
  return proof ? toClientPodView(proof) : null
}

function photoRank(p: PodPhotoRef | null): number {
  if (!p) return 0
  return p.kind === 'storage' ? 2 : 1
}

/**
 * Union by id. For the same POD keep the copy with the better photo
 * (storage > inline > none) so a DB hydrate cannot drop a local photo.
 */
export function mergeProofsOfDelivery(
  remote: unknown,
  local: unknown,
): ProofOfDelivery[] {
  const byId = new Map<string, ProofOfDelivery>()
  for (const p of normalizeProofsOfDelivery(local)) byId.set(p.id, p)
  for (const p of normalizeProofsOfDelivery(remote)) {
    const cur = byId.get(p.id)
    if (!cur) {
      byId.set(p.id, p)
      continue
    }
    byId.set(p.id, {
      ...p,
      photo: photoRank(cur.photo) > photoRank(p.photo) ? cur.photo : p.photo,
    })
  }
  return [...byId.values()].sort((a, b) =>
    a.delivered_at.localeCompare(b.delivered_at),
  )
}

/** Inline photos never go into shared jsonb / quota-limited fallbacks. */
export function stripInlinePodPhotos(pods: unknown): ProofOfDelivery[] {
  return normalizeProofsOfDelivery(pods).map((p) =>
    p.photo?.kind === 'inline' ? { ...p, photo: null } : p,
  )
}

/** Document row kept alongside the typed POD (document lists / badges). */
export function podDocumentFor(pod: ProofOfDelivery, tripRef: number): DocLike {
  return {
    id: pod.id,
    kind: 'pod',
    title:
      pod.kind === 'pickup'
        ? pod.recipient_name
          ? `Pickup proof · ${pod.recipient_name}`
          : `Pickup proof · T-${tripRef}`
        : pod.recipient_name
          ? `POD · ${pod.recipient_name}`
          : `POD · T-${tripRef}`,
    at: pod.delivered_at,
    url: pod.photo?.kind === 'storage' ? pod.photo.path : `pod:${pod.id}`,
  }
}

/** Scale to fit `maxEdge` on the long side; never upscales. */
export function fitWithin(
  width: number,
  height: number,
  maxEdge: number = POD_PHOTO_MAX_EDGE_PX,
): { width: number; height: number } {
  const w = Math.max(1, Math.round(Number(width) || 1))
  const h = Math.max(1, Math.round(Number(height) || 1))
  const long = Math.max(w, h)
  if (!(maxEdge > 0) || long <= maxEdge) return { width: w, height: h }
  const k = maxEdge / long
  return {
    width: Math.max(1, Math.round(w * k)),
    height: Math.max(1, Math.round(h * k)),
  }
}

const MONTHS = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
]

/** `27 Dec 2026 · 14:32Z` — always UTC. */
export function formatPodTimeUtc(iso: string): string {
  const ms = Date.parse(iso)
  if (!Number.isFinite(ms)) return ''
  const d = new Date(ms)
  const hh = String(d.getUTCHours()).padStart(2, '0')
  const mm = String(d.getUTCMinutes()).padStart(2, '0')
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()} · ${hh}:${mm}Z`
}

/** One-line staff summary for lists of delivered trips. */
export function podSummaryLine(pod: ProofOfDelivery | null): string {
  if (!pod) return 'No POD on file'
  const when = formatPodTimeUtc(pod.delivered_at)
  if (pod.legacy) {
    return ['Legacy POD note', pod.note || null, when || null]
      .filter(Boolean)
      .join(' · ')
  }
  return [
    `Received by ${pod.recipient_name || 'unknown'}`,
    when || null,
    pod.photo ? 'photo on file' : 'no photo',
  ]
    .filter(Boolean)
    .join(' · ')
}
