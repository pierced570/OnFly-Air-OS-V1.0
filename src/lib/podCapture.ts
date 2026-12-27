/**
 * Proof-of-delivery photo handling + leg-token lookup for the one-tap page.
 *
 * Photos are always downscaled on the device first (long edge ≤ 1280px, JPEG)
 * so they upload quickly on a cellular connection. With Supabase configured
 * the JPEG goes to the `trip-docs` bucket; in mock / offline mode (or when the
 * upload fails) it is kept as a data URL on the trip so the page still works.
 */

import {
  POD_PHOTO_MAX_EDGE_PX,
  buildProofOfDelivery,
  fitWithin,
  isInlineImageDataUrl,
  podDocumentFor,
  validatePodDraft,
  type PodFieldErrors,
  type PodPhotoRef,
  type ProofOfDelivery,
} from '@/domain/proofOfDelivery'
import { isSupabaseConfigured } from '@/lib/supabase'
import {
  canUseStorage,
  createSignedUrl,
  uploadTripDocToStorage,
} from '@/lib/storage'
import {
  getTripByLegToken,
  mutateTrip,
  type TripDocument,
  type TripLegRow,
  type TripStoreRow,
} from '@/lib/tripStore'

/** Largest data URL we keep for one photo (~300 KB of JPEG). */
const MAX_DATA_URL_CHARS = 420_000

/** Size / quality ladder — stop at the first result under the cap. */
const ENCODE_STEPS: Array<{ edge: number; quality: number }> = [
  { edge: POD_PHOTO_MAX_EDGE_PX, quality: 0.72 },
  { edge: POD_PHOTO_MAX_EDGE_PX, quality: 0.55 },
  { edge: 960, quality: 0.55 },
  { edge: 720, quality: 0.5 },
]

export type ScaledPhoto = { dataUrl: string; width: number; height: number }

type Drawable = {
  source: CanvasImageSource
  width: number
  height: number
  close: () => void
}

async function decodeImage(file: Blob): Promise<Drawable> {
  if (typeof createImageBitmap === 'function') {
    try {
      const bmp = await createImageBitmap(file, {
        imageOrientation: 'from-image',
      })
      return {
        source: bmp,
        width: bmp.width,
        height: bmp.height,
        close: () => bmp.close(),
      }
    } catch {
      /* fall through to <img> decode */
    }
  }
  const url = URL.createObjectURL(file)
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image()
      el.onload = () => resolve(el)
      el.onerror = () => reject(new Error('decode failed'))
      el.src = url
    })
    return {
      source: img,
      width: img.naturalWidth,
      height: img.naturalHeight,
      close: () => URL.revokeObjectURL(url),
    }
  } catch (e) {
    URL.revokeObjectURL(url)
    throw e
  }
}

/** Browser-only: decode → canvas → JPEG data URL (long edge ≤ 1280px). */
export async function downscalePodPhoto(file: Blob): Promise<ScaledPhoto> {
  if (typeof document === 'undefined') {
    throw new Error('Photo capture needs a browser.')
  }
  let img: Drawable
  try {
    img = await decodeImage(file)
  } catch {
    throw new Error('Could not read that photo. Please take it again.')
  }
  try {
    let last: ScaledPhoto | null = null
    for (const step of ENCODE_STEPS) {
      const { width, height } = fitWithin(img.width, img.height, step.edge)
      const canvas = document.createElement('canvas')
      canvas.width = width
      canvas.height = height
      const ctx = canvas.getContext('2d')
      if (!ctx) throw new Error('Could not process that photo.')
      // JPEG has no alpha — flatten onto black so PNG screenshots stay legible.
      ctx.fillStyle = '#000'
      ctx.fillRect(0, 0, width, height)
      ctx.drawImage(img.source, 0, 0, width, height)
      const dataUrl = canvas.toDataURL('image/jpeg', step.quality)
      last = { dataUrl, width, height }
      if (dataUrl.length <= MAX_DATA_URL_CHARS) break
    }
    if (!last || !isInlineImageDataUrl(last.dataUrl)) {
      throw new Error('Could not process that photo.')
    }
    return last
  } finally {
    img.close()
  }
}

export function dataUrlToBlob(dataUrl: string): Blob {
  const comma = dataUrl.indexOf(',')
  const mime = /^data:([^;,]+)/.exec(dataUrl)?.[1] ?? 'image/jpeg'
  const bin = atob(dataUrl.slice(comma + 1))
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  return new Blob([bytes], { type: mime })
}

export type PodPhotoDeps = {
  downscale: (file: Blob) => Promise<ScaledPhoto>
  canUpload: () => boolean
  upload: (input: {
    tripId: string
    file: File
  }) => Promise<{ bucket: string; path: string }>
}

const liveDeps: PodPhotoDeps = {
  downscale: downscalePodPhoto,
  canUpload: canUseStorage,
  upload: ({ tripId, file }) =>
    uploadTripDocToStorage({ tripId, kind: 'pod', file }),
}

export type StoredPodPhoto = {
  photo: PodPhotoRef
  /** Always available for an instant on-device preview. */
  previewUrl: string
  /** True when Supabase was configured but the upload failed. */
  uploadFailed: boolean
}

/**
 * Downscale, then upload to `trip-docs` when storage is available; otherwise
 * (mock mode, offline, upload error) keep the JPEG inline on the trip.
 */
export async function storePodPhoto(
  input: { tripId: string; file: Blob },
  deps: PodPhotoDeps = liveDeps,
): Promise<StoredPodPhoto> {
  const scaled = await deps.downscale(input.file)
  let uploadFailed = false
  if (deps.canUpload()) {
    try {
      const file = new File(
        [dataUrlToBlob(scaled.dataUrl)],
        `pod_${Date.now()}.jpg`,
        { type: 'image/jpeg' },
      )
      const up = await deps.upload({ tripId: input.tripId, file })
      return {
        photo: { kind: 'storage', bucket: up.bucket, path: up.path },
        previewUrl: scaled.dataUrl,
        uploadFailed: false,
      }
    } catch (e) {
      uploadFailed = true
      console.warn('[pod] photo upload failed — keeping it on this device', e)
    }
  }
  return {
    photo: { kind: 'inline', data_url: scaled.dataUrl },
    previewUrl: scaled.dataUrl,
    uploadFailed,
  }
}

const signedUrlCache = new Map<string, { url: string; expires: number }>()
const SIGNED_URL_TTL_SEC = 60 * 60

/** Displayable URL for a POD photo; null when it cannot be shown here. */
export async function resolvePodPhotoUrl(
  photo: PodPhotoRef | null,
): Promise<string | null> {
  if (!photo) return null
  if (photo.kind === 'inline') return photo.data_url
  if (!canUseStorage()) return null
  const key = `${photo.bucket}/${photo.path}`
  const hit = signedUrlCache.get(key)
  if (hit && hit.expires > Date.now()) return hit.url
  try {
    const url = await createSignedUrl(photo.bucket, photo.path, SIGNED_URL_TTL_SEC)
    if (!url) return null
    signedUrlCache.set(key, {
      url,
      expires: Date.now() + (SIGNED_URL_TTL_SEC - 300) * 1000,
    })
    return url
  } catch (e) {
    console.warn('[pod] signed url failed', e)
    return null
  }
}

export type LegTokenHit = { trip: TripStoreRow; leg: TripLegRow }

/**
 * Resolve a one-tap leg token. This device first; then, when Supabase is
 * configured, the database — so the link works on a driver's own phone.
 * Mock mode (no .env) has no remote, so a local miss is a miss.
 */
export async function resolveLegToken(
  token: string,
  remote?: (token: string) => Promise<LegTokenHit | null>,
): Promise<LegTokenHit | null> {
  const trimmed = token.trim()
  if (!trimmed) return null
  const local = getTripByLegToken(trimmed)
  if (local) return local
  const load =
    remote ??
    (isSupabaseConfigured
      ? async (t: string) =>
          (await import('@/lib/db/hydrateTrips')).resolveTripByLegToken(t)
      : null)
  if (!load) return null
  try {
    return await load(trimmed)
  } catch (e) {
    console.warn('[one-tap] leg token lookup failed', e)
    return null
  }
}

// ---------------------------------------------------------------------------
// Pickup hand-over — the same proof as delivery, logged at the pickup step
// ---------------------------------------------------------------------------

export type PickupProofInput = {
  photo: PodPhotoRef
  /** The person handing the load over. */
  giver_name: string
  giver_phone: string
  note?: string
}

export type PickupProofResult =
  | { ok: true; proof: ProofOfDelivery }
  | { ok: false; reason: 'not_found' | 'invalid'; errors?: PodFieldErrors }

/**
 * Store who handed the load over at pickup: photo, name and phone. Call it
 * before the leg's check-in. The phone number and note stay internal — they
 * are kept off the event log and out of every client view.
 */
export function recordPickupProof(
  legToken: string,
  input: PickupProofInput,
  actor = 'field',
): PickupProofResult {
  const hit = getTripByLegToken(legToken)
  if (!hit) return { ok: false, reason: 'not_found' }
  const checked = validatePodDraft({
    hasPhoto: Boolean(input.photo),
    recipientName: input.giver_name,
    recipientPhone: input.giver_phone,
    note: input.note,
  })
  if (!checked.ok) return { ok: false, reason: 'invalid', errors: checked.errors }
  const now = new Date().toISOString()
  const proof = buildProofOfDelivery({
    id: crypto.randomUUID(),
    legId: hit.leg.id,
    photo: input.photo,
    recipientName: checked.value.recipient_name,
    recipientPhone: checked.value.recipient_phone,
    note: checked.value.note,
    deliveredAt: now,
    capturedBy: actor,
    kind: 'pickup',
  })
  mutateTrip(hit.trip.id, (t) => {
    t.proofs_of_delivery = [...(t.proofs_of_delivery ?? []), proof]
    t.documents.push(podDocumentFor(proof, t.ref) as TripDocument)
    t.events.push({
      at: now,
      actor,
      kind: 'pickup_proof',
      payload: {
        proof_id: proof.id,
        leg_id: hit.leg.id,
        handed_over_by: proof.recipient_name,
        photo: proof.photo?.kind ?? 'none',
      },
    })
  })
  return { ok: true, proof }
}
