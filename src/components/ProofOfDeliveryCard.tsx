/**
 * Staff view of a trip's proof of delivery: photo, who received it, their
 * phone (tap to call), UTC time, leg and note. Legacy text-only stubs are
 * shown as such instead of being dressed up as a real POD.
 */

import { useState } from 'react'
import { Link } from 'react-router-dom'
import {
  formatPodPhone,
  formatPodTimeUtc,
  listProofsOfDelivery,
  podLegId,
  podTelHref,
  type ProofOfDelivery,
} from '@/domain/proofOfDelivery'
import { PodPhoto } from '@/components/PodPhoto'
import type { TripStoreRow } from '@/lib/tripStore'

const DELIVERED_STATES = new Set(['delivered', 'invoiced', 'closed'])

function legLabel(trip: TripStoreRow, pod: ProofOfDelivery): string | null {
  if (!pod.leg_id) return null
  const leg = trip.legs.find(
    (l) => l.id === pod.leg_id || (pod.legacy && l.id.startsWith(pod.leg_id)),
  )
  return leg?.label ?? null
}

function PodEntry(props: { trip: TripStoreRow; pod: ProofOfDelivery }) {
  const { trip, pod } = props
  const [zoom, setZoom] = useState(false)
  const when = formatPodTimeUtc(pod.delivered_at)
  const leg = legLabel(trip, pod)

  if (pod.legacy) {
    return (
      <li
        className="g-row"
        style={{ cursor: 'default', alignItems: 'flex-start' }}
        data-testid="pod-entry-legacy"
      >
        <div className="g-row-txt">
          <span className="g-chip g-chip--attn" style={{ alignSelf: 'flex-start' }}>
            Older record — note only
          </span>
          <span className="g-row-t">{pod.note || 'Delivery logged'}</span>
          <span className="g-row-s">
            {[when, leg].filter(Boolean).join(' · ')} · no photo or recipient
            was captured
          </span>
        </div>
      </li>
    )
  }

  return (
    <li
      className="g-row"
      style={{
        cursor: 'default',
        alignItems: 'flex-start',
        flexWrap: 'wrap',
      }}
      data-testid="pod-entry"
    >
      <button
        type="button"
        onClick={() => setZoom((z) => !z)}
        aria-label={zoom ? 'Shrink delivery photo' : 'Enlarge delivery photo'}
        style={{
          padding: 0,
          border: 0,
          background: 'transparent',
          cursor: pod.photo ? 'zoom-in' : 'default',
          flex: zoom ? '1 1 100%' : '0 0 auto',
        }}
      >
        <PodPhoto
          photo={pod.photo}
          alt={`Delivery photo — received by ${pod.recipient_name}`}
          style={{
            width: zoom ? '100%' : 112,
            height: zoom ? 'auto' : 112,
            maxHeight: zoom ? 560 : undefined,
            objectFit: zoom ? 'contain' : 'cover',
            borderRadius: 12,
          }}
          emptyLabel={
            pod.photo
              ? 'Photo is on the device that took it'
              : 'Photo was not kept'
          }
        />
      </button>
      <div className="g-row-txt" style={{ minWidth: 180 }}>
        <span className="g-label">Received by</span>
        <span className="g-row-t" data-testid="pod-recipient">
          {pod.recipient_name || 'Name not recorded'}
        </span>
        {pod.recipient_phone ? (
          <a
            href={podTelHref(pod.recipient_phone)}
            className="g-mono"
            style={{ color: 'var(--ofa-gold-2)', textDecoration: 'none' }}
            data-testid="pod-phone"
          >
            {formatPodPhone(pod.recipient_phone)}
          </a>
        ) : (
          <span className="g-row-s">No phone recorded</span>
        )}
        <span className="g-mono" style={{ color: 'var(--ofa-ink)' }}>
          {when}
        </span>
        <span className="g-row-s">
          {[leg, pod.captured_by ? `logged by ${pod.captured_by}` : null]
            .filter(Boolean)
            .join(' · ')}
        </span>
        {pod.note ? <span className="g-detail">“{pod.note}”</span> : null}
      </div>
    </li>
  )
}

export function ProofOfDeliveryCard(props: { trip: TripStoreRow }) {
  const { trip } = props
  const pods = listProofsOfDelivery(trip)
  const hasReal = pods.some((p) => !p.legacy)
  const delivered = DELIVERED_STATES.has(trip.state)
  const legId = podLegId(trip.legs)
  const podLeg = legId ? trip.legs.find((l) => l.id === legId) : null
  const canCapture =
    !hasReal &&
    podLeg != null &&
    podLeg.status !== 'done' &&
    Boolean(podLeg.one_tap_token) &&
    !podLeg.one_tap_token.startsWith('expired-')

  return (
    <section
      className="g-panel g-panel--dense"
      style={{ padding: 16 }}
      data-testid="pod-card"
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          flexWrap: 'wrap',
        }}
      >
        <h2 className="g-kicker">Proof of delivery</h2>
        {hasReal ? (
          <span className="g-chip g-chip--green">On file</span>
        ) : delivered ? (
          <span className="g-chip g-chip--red">Delivered without a POD</span>
        ) : (
          <span className="g-chip">Not delivered yet</span>
        )}
      </div>

      {pods.length ? (
        <ul
          style={{
            listStyle: 'none',
            margin: '12px 0 0',
            padding: 0,
            display: 'grid',
            gap: 8,
          }}
        >
          {pods.map((p) => (
            <PodEntry key={p.id} trip={trip} pod={p} />
          ))}
        </ul>
      ) : (
        <p className="g-body" style={{ marginTop: 10 }}>
          The driver adds a photo of the delivery and the receiver’s name and
          phone number when they close the delivery leg.
        </p>
      )}

      {canCapture && podLeg ? (
        <Link
          to={`/t/${podLeg.one_tap_token}`}
          className="g-ghost"
          style={{ marginTop: 12, textDecoration: 'none' }}
        >
          Open delivery check-in
        </Link>
      ) : null}
    </section>
  )
}
