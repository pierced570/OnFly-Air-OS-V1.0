/**
 * One-tap leg check-in (no login) — built for one hand on a phone.
 *
 * Every leg is a single tap except the two hand-overs. The pickup leg needs a
 * photo plus the name and phone of the person handing the load over; the
 * delivery leg needs the same from the person receiving it.
 */
import {
  useEffect,
  useId,
  useState,
  useSyncExternalStore,
  type ChangeEvent,
  type FormEvent,
} from 'react'
import { useParams } from 'react-router-dom'
import { PodPhoto } from '@/components/PodPhoto'
import { BRAND_PHONE, BRAND_PHONE_E164 } from '@/domain/brand'
import {
  formatPodTimeUtc,
  legRequiresPickupProof,
  legRequiresPod,
  listPickupProofs,
  listProofsOfDelivery,
  pickupFieldErrors,
  validatePodDraft,
  type PodFieldErrors,
} from '@/domain/proofOfDelivery'
import {
  recordPickupProof,
  resolveLegToken,
  storePodPhoto,
  type StoredPodPhoto,
} from '@/lib/podCapture'
import { OperatorShell } from '@/pages/operator/OperatorShell'
import {
  completeLegCheckIn,
  flushPersistTrip,
  getTripByLegToken,
  listTripsStable,
  subscribeTrips,
} from '@/lib/tripStore'

const SAVE_WAIT_MS = 8000

/** Words for the two hand-overs — same form, different ends of the trip. */
const PROOF_COPY = {
  delivery: {
    kicker: 'Delivery check-in',
    photo: 'Take a photo of the delivery',
    photoAlt: 'Delivery photo',
    nameLabel: 'Received by',
    namePlaceholder: 'Name of the person who took it',
    notePlaceholder: 'Dock 4, left with receiving…',
    submit: 'Confirm delivered',
    done: 'Delivery logged. Thank you.',
    failed: 'Could not log this delivery. Call dispatch.',
  },
  pickup: {
    kicker: 'Pickup check-in',
    photo: 'Take a photo of the load',
    photoAlt: 'Pickup photo',
    nameLabel: 'Handed over by',
    namePlaceholder: 'Name of the person handing it over',
    notePlaceholder: 'Hangar 2, two boxes…',
    submit: 'Confirm picked up',
    done: 'Pickup logged. Thank you.',
    failed: 'Could not log this pickup. Call dispatch.',
  },
} as const

function FieldError(props: { id: string; text?: string }) {
  if (!props.text) return null
  return (
    <p
      id={props.id}
      role="alert"
      style={{
        margin: '6px 2px 0',
        font: '500 12.5px/1.3 var(--ofa-font)',
        color: '#E8705E',
      }}
    >
      {props.text}
    </p>
  )
}

export default function OneTapPage() {
  const { legToken = '' } = useParams()
  // Live view of the store — a trip that hydrates after first paint shows up.
  useSyncExternalStore(subscribeTrips, listTripsStable, listTripsStable)
  const hit = legToken ? getTripByLegToken(legToken) : null

  // Not on this device → ask Supabase (driver's own phone).
  const [lookedUp, setLookedUp] = useState<string | null>(null)
  useEffect(() => {
    if (!legToken) return
    let off = false
    void resolveLegToken(legToken).finally(() => {
      if (!off) setLookedUp(legToken)
    })
    return () => {
      off = true
    }
  }, [legToken])

  const ids = useId()
  const [photo, setPhoto] = useState<StoredPodPhoto | null>(null)
  const [photoBusy, setPhotoBusy] = useState(false)
  const [photoError, setPhotoError] = useState<string | null>(null)
  const [name, setName] = useState('')
  const [phone, setPhone] = useState('')
  const [note, setNote] = useState('')
  const [errors, setErrors] = useState<PodFieldErrors>({})
  const [submitError, setSubmitError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  if (!legToken || !hit) {
    const looking = Boolean(legToken) && lookedUp !== legToken
    return (
      <OperatorShell kicker="Check-in" callBar={false}>
        <div className="g-panel g-panel--dense" style={{ padding: 20 }}>
          {looking ? (
            <p className="g-detail" data-testid="one-tap-loading">
              Finding your check-in…
            </p>
          ) : (
            <>
              <p className="g-title" data-testid="one-tap-invalid">
                This check-in link is invalid or has expired.
              </p>
              <p className="g-body" style={{ marginTop: 8 }}>
                Call dispatch and we will log it for you.
              </p>
              <a
                href={`tel:${BRAND_PHONE_E164}`}
                className="g-ghost"
                style={{
                  marginTop: 14,
                  height: 48,
                  width: '100%',
                  textDecoration: 'none',
                }}
              >
                Call {BRAND_PHONE}
              </a>
            </>
          )}
        </div>
      </OperatorShell>
    )
  }

  const { trip, leg } = hit
  const needsPod = legRequiresPod(trip.legs, leg.id)
  const needsPickup = !needsPod && legRequiresPickupProof(trip.legs, leg.id)
  const proofKind = needsPod ? 'delivery' : needsPickup ? 'pickup' : null
  const copy = PROOF_COPY[proofKind ?? 'delivery']
  const isDone = leg.status === 'done'
  const pod = (needsPickup ? listPickupProofs(trip) : listProofsOfDelivery(trip))
    .filter((p) => !p.legacy && p.leg_id === leg.id)
    .at(-1)
  const tripLabel = `T-${trip.ref}`

  async function waitForSave(tripId: string) {
    setSaving(true)
    try {
      await Promise.race([
        flushPersistTrip(tripId),
        new Promise((r) => setTimeout(r, SAVE_WAIT_MS)),
      ])
    } finally {
      setSaving(false)
    }
  }

  async function onPhotoPicked(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    e.target.value = '' // same file can be re-picked after "Retake"
    if (!file) return
    setPhotoBusy(true)
    setPhotoError(null)
    try {
      const stored = await storePodPhoto({ tripId: trip.id, file })
      setPhoto(stored)
      setErrors((prev) => ({ ...prev, photo: undefined }))
    } catch (err) {
      setPhotoError(
        err instanceof Error ? err.message : 'Could not use that photo.',
      )
    } finally {
      setPhotoBusy(false)
    }
  }

  function onSubmitPod(e: FormEvent) {
    e.preventDefault()
    if (photoBusy || saving) return
    setSubmitError(null)
    const checked = validatePodDraft({
      hasPhoto: photo != null,
      recipientName: name,
      recipientPhone: phone,
      note,
    })
    setErrors(needsPickup ? pickupFieldErrors(checked.errors) : checked.errors)
    if (!checked.ok || !photo) return
    if (needsPickup) {
      // Hand-over first, then the leg — the proof is kept even if the tap fails.
      const saved = recordPickupProof(legToken, {
        photo: photo.photo,
        giver_name: checked.value.recipient_name,
        giver_phone: checked.value.recipient_phone,
        note: checked.value.note,
      })
      if (!saved.ok) {
        if (saved.reason === 'invalid') {
          setErrors(pickupFieldErrors(saved.errors ?? {}))
        } else setSubmitError(copy.failed)
        return
      }
      const tapped = completeLegCheckIn(legToken, 'field')
      if (!tapped.ok) {
        setSubmitError(copy.failed)
        return
      }
      void waitForSave(trip.id)
      return
    }
    const result = completeLegCheckIn(legToken, 'field', {
      photo: photo.photo,
      recipient_name: checked.value.recipient_name,
      recipient_phone: checked.value.recipient_phone,
      note: checked.value.note,
    })
    if (!result.ok) {
      if (result.reason === 'pod_required') setErrors(result.errors ?? {})
      else setSubmitError(copy.failed)
      return
    }
    void waitForSave(trip.id)
  }

  function onTap() {
    if (saving) return
    setSubmitError(null)
    const result = completeLegCheckIn(legToken, 'field')
    if (!result.ok) {
      setSubmitError('Check-in failed. Call dispatch.')
      return
    }
    void waitForSave(trip.id)
  }

  if (isDone) {
    return (
      <OperatorShell kicker="Check-in" title={leg.label} sub={tripLabel}>
        <div
          className="g-panel g-panel--dense"
          style={{ padding: 20 }}
          data-testid="one-tap-done"
        >
          <span className="g-chip g-chip--green">
            {saving ? 'Saving…' : 'Logged'}
          </span>
          <p className="g-title" style={{ marginTop: 12 }}>
            {proofKind ? copy.done : 'Checked in. Thank you.'}
          </p>
          {pod ? (
            <div style={{ marginTop: 14, display: 'flex', gap: 12 }}>
              <PodPhoto
                photo={pod.photo}
                alt={copy.photoAlt}
                style={{ width: 84, height: 84, borderRadius: 12, flexShrink: 0 }}
              />
              <div style={{ minWidth: 0 }}>
                <div className="g-label">{copy.nameLabel}</div>
                <div className="g-detail" style={{ marginTop: 3 }}>
                  {pod.recipient_name}
                </div>
                <div
                  className="g-mono"
                  style={{ color: 'var(--ofa-mute)', marginTop: 4 }}
                >
                  {formatPodTimeUtc(pod.delivered_at)}
                </div>
              </div>
            </div>
          ) : null}
          <p className="g-body" style={{ marginTop: 14 }}>
            {saving
              ? 'Keep this page open for a moment.'
              : 'Dispatch has it. You can close this page.'}
          </p>
        </div>
      </OperatorShell>
    )
  }

  if (!proofKind) {
    const label =
      leg.type === 'position' ? 'Arrived / in position' : leg.label
    return (
      <OperatorShell kicker="Check-in" title={leg.label} sub={tripLabel}>
        <div className="g-panel g-panel--dense" style={{ padding: 20 }}>
          <p className="g-body">One tap logs the time for dispatch.</p>
          <button
            type="button"
            className="g-btn"
            style={{ width: '100%', height: 64, marginTop: 14, fontSize: 16 }}
            onClick={onTap}
            data-testid="one-tap-button"
          >
            {label}
          </button>
          {submitError ? (
            <FieldError id={`${ids}-err`} text={submitError} />
          ) : null}
        </div>
      </OperatorShell>
    )
  }

  const photoId = `${ids}-photo`
  return (
    <OperatorShell
      kicker={copy.kicker}
      title={leg.label}
      sub={tripLabel}
      callBar={false}
    >
      <form
        onSubmit={onSubmitPod}
        noValidate
        className="g-panel g-panel--dense"
        style={{ padding: 16, display: 'grid', gap: 14 }}
        data-testid="pod-form"
        data-proof-kind={proofKind}
      >
        <div>
          <input
            id={photoId}
            type="file"
            accept="image/*"
            capture="environment"
            onChange={onPhotoPicked}
            aria-describedby={errors.photo ? `${ids}-e-photo` : undefined}
            data-testid="pod-photo-input"
            style={{
              position: 'absolute',
              width: 1,
              height: 1,
              opacity: 0,
              pointerEvents: 'none',
            }}
          />
          {photo ? (
            <div>
              <img
                src={photo.previewUrl}
                alt={`${copy.photoAlt} preview`}
                data-testid="pod-photo-preview"
                style={{
                  width: '100%',
                  maxHeight: 240,
                  objectFit: 'cover',
                  borderRadius: 14,
                  display: 'block',
                }}
              />
              <label
                htmlFor={photoId}
                className="g-ghost"
                style={{ marginTop: 8, height: 48, width: '100%' }}
              >
                {photoBusy ? 'Processing…' : 'Retake photo'}
              </label>
              {photo.uploadFailed ? (
                <p className="g-body" style={{ marginTop: 6 }}>
                  No signal for the upload — the photo is saved on this phone.
                </p>
              ) : null}
            </div>
          ) : (
            <label
              htmlFor={photoId}
              data-testid="pod-photo-button"
              style={{
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 8,
                minHeight: 132,
                borderRadius: 14,
                cursor: 'pointer',
                border: `1px dashed ${errors.photo ? '#E8705E' : 'rgba(227,179,65,.55)'}`,
                background: 'rgba(201,162,39,.08)',
                font: '500 16px/1.2 var(--ofa-font)',
                color: 'var(--ofa-ink)',
              }}
            >
              <svg
                width="30"
                height="30"
                viewBox="0 0 24 24"
                fill="none"
                stroke="#E3B341"
                strokeWidth="1.6"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M4 8h3l1.5-2h7L17 8h3v11H4z" />
                <circle cx="12" cy="13" r="3.4" />
              </svg>
              {photoBusy ? 'Processing photo…' : copy.photo}
              <span className="g-label">Required</span>
            </label>
          )}
          <FieldError id={`${ids}-e-photo`} text={photoError ?? errors.photo} />
        </div>

        <div>
          <label className="g-label" htmlFor={`${ids}-name`}>
            {copy.nameLabel}
          </label>
          <div
            className="g-field"
            style={{
              marginTop: 6,
              height: 54,
              borderColor: errors.recipient_name ? '#E8705E' : undefined,
            }}
          >
            <input
              id={`${ids}-name`}
              value={name}
              onChange={(e) => {
                setName(e.target.value)
                // Typing clears that field's error; it is re-checked on submit.
                if (errors.recipient_name) {
                  setErrors((prev) => ({ ...prev, recipient_name: undefined }))
                }
              }}
              placeholder={copy.namePlaceholder}
              autoComplete="off"
              autoCapitalize="words"
              enterKeyHint="next"
              aria-invalid={Boolean(errors.recipient_name)}
              aria-describedby={
                errors.recipient_name ? `${ids}-e-name` : undefined
              }
              data-testid="pod-name"
              style={{ fontSize: 16 }}
            />
          </div>
          <FieldError id={`${ids}-e-name`} text={errors.recipient_name} />
        </div>

        <div>
          <label className="g-label" htmlFor={`${ids}-phone`}>
            Their phone number
          </label>
          <div
            className="g-field"
            style={{
              marginTop: 6,
              height: 54,
              borderColor: errors.recipient_phone ? '#E8705E' : undefined,
            }}
          >
            <input
              id={`${ids}-phone`}
              type="tel"
              inputMode="tel"
              value={phone}
              onChange={(e) => {
                setPhone(e.target.value)
                if (errors.recipient_phone) {
                  setErrors((prev) => ({ ...prev, recipient_phone: undefined }))
                }
              }}
              placeholder="(555) 555-5555"
              autoComplete="off"
              enterKeyHint="done"
              aria-invalid={Boolean(errors.recipient_phone)}
              aria-describedby={
                errors.recipient_phone ? `${ids}-e-phone` : undefined
              }
              data-testid="pod-phone-input"
              style={{ fontSize: 16 }}
            />
          </div>
          <FieldError id={`${ids}-e-phone`} text={errors.recipient_phone} />
        </div>

        <div>
          <label className="g-label" htmlFor={`${ids}-note`}>
            Note (optional)
          </label>
          <div className="g-field" style={{ marginTop: 6, height: 54 }}>
            <input
              id={`${ids}-note`}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder={copy.notePlaceholder}
              autoComplete="off"
              data-testid="pod-note"
              style={{ fontSize: 16 }}
            />
          </div>
        </div>

        <div
          style={{
            position: 'sticky',
            bottom: 'calc(8px + env(safe-area-inset-bottom))',
          }}
        >
          <button
            type="submit"
            className="g-btn"
            disabled={photoBusy}
            style={{
              width: '100%',
              height: 60,
              fontSize: 16,
              opacity: photoBusy ? 0.6 : 1,
              backgroundColor: 'rgba(10,10,12,.92)',
            }}
            data-testid="pod-submit"
          >
            {copy.submit}
          </button>
          <FieldError id={`${ids}-e-submit`} text={submitError ?? undefined} />
        </div>
      </form>
    </OperatorShell>
  )
}
