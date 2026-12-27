/**
 * Client-facing proof of delivery on the tracking portal: the photo, who
 * received it and when. The receiver's phone number is staff-only and is not
 * part of `ClientPodView`.
 */

import { useState } from 'react'
import { formatPodTimeUtc, type ClientPodView } from '@/domain/proofOfDelivery'
import { PodPhoto } from '@/components/PodPhoto'

export function PortalPodCard(props: { pod: ClientPodView; kind?: 'delivery' | 'pickup' }) {
  const { pod } = props
  const pickup = props.kind === 'pickup'
  const what = pickup ? 'pickup' : 'delivery'
  const [zoom, setZoom] = useState(false)
  const when = formatPodTimeUtc(pod.deliveredAt)

  return (
    <div
      data-testid={pickup ? 'portal-pickup' : 'portal-pod'}
      style={{
        display: 'flex',
        flexWrap: 'wrap',
        gap: 12,
        alignItems: 'center',
        padding: 12,
        borderRadius: 14,
        border: '1px solid rgba(95,163,111,.35)',
        background: 'rgba(63,125,81,.1)',
      }}
    >
      {pod.photo ? (
        <button
          type="button"
          onClick={() => setZoom((z) => !z)}
          aria-label={zoom ? `Shrink ${what} photo` : `Enlarge ${what} photo`}
          style={{
            padding: 0,
            border: 0,
            background: 'transparent',
            cursor: 'zoom-in',
            flex: zoom ? '1 1 100%' : '0 0 auto',
          }}
        >
          <PodPhoto
            photo={pod.photo}
            alt={`Photo of the ${what}`}
            style={{
              width: zoom ? '100%' : 72,
              height: zoom ? 'auto' : 72,
              maxHeight: zoom ? 420 : undefined,
              objectFit: zoom ? 'contain' : 'cover',
              borderRadius: 10,
            }}
            emptyLabel="Photo on file with dispatch"
          />
        </button>
      ) : null}
      <div style={{ minWidth: 0, flex: '1 1 140px' }}>
        <div
          style={{
            font: '500 11px/1 var(--ofa-font)',
            color: 'var(--ofa-green-2)',
            letterSpacing: '.02em',
          }}
        >
          {pickup ? 'Picked up' : 'Proof of delivery'}
        </div>
        <div
          style={{
            font: '500 14px/1.25 var(--ofa-font)',
            color: 'var(--ofa-ink)',
            marginTop: 5,
          }}
        >
          {pickup
            ? pod.recipientName
              ? `Handed over by ${pod.recipientName}`
              : 'Pickup confirmed'
            : pod.recipientName
              ? `Received by ${pod.recipientName}`
              : 'Delivery confirmed'}
        </div>
        {when ? (
          <div
            className="g-mono"
            style={{ fontSize: 11.5, color: 'var(--ofa-mute)', marginTop: 4 }}
          >
            {when}
          </div>
        ) : null}
      </div>
    </div>
  )
}
