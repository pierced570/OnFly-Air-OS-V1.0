/**
 * Proof-of-delivery photo — inline data URLs render directly; storage refs
 * resolve to a short-lived signed URL.
 */

import { useEffect, useState, type CSSProperties } from 'react'
import type { PodPhotoRef } from '@/domain/proofOfDelivery'
import { resolvePodPhotoUrl } from '@/lib/podCapture'

export function usePodPhotoUrl(photo: PodPhotoRef | null): {
  url: string | null
  pending: boolean
} {
  const inline = photo?.kind === 'inline' ? photo.data_url : null
  const bucket = photo?.kind === 'storage' ? photo.bucket : null
  const path = photo?.kind === 'storage' ? photo.path : null
  const key = bucket && path ? `${bucket}/${path}` : null
  const [signed, setSigned] = useState<{
    key: string
    url: string | null
  } | null>(null)

  useEffect(() => {
    if (!bucket || !path) return
    let off = false
    const k = `${bucket}/${path}`
    void resolvePodPhotoUrl({ kind: 'storage', bucket, path }).then((url) => {
      if (!off) setSigned({ key: k, url })
    })
    return () => {
      off = true
    }
  }, [bucket, path])

  if (inline) return { url: inline, pending: false }
  if (!key) return { url: null, pending: false }
  if (signed?.key === key) return { url: signed.url, pending: false }
  return { url: null, pending: true }
}

export function PodPhoto(props: {
  photo: PodPhotoRef | null
  alt: string
  className?: string
  style?: CSSProperties
  /** Shown when there is no photo to display. */
  emptyLabel?: string
}) {
  const { url, pending } = usePodPhotoUrl(props.photo)
  if (url) {
    return (
      <img
        src={url}
        alt={props.alt}
        className={props.className}
        style={{ objectFit: 'cover', display: 'block', ...props.style }}
        data-testid="pod-photo"
      />
    )
  }
  return (
    <div
      className={props.className}
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        textAlign: 'center',
        padding: 8,
        font: '400 11.5px/1.3 var(--ofa-font)',
        color: 'var(--ofa-mute)',
        background: 'rgba(255,255,255,.04)',
        border: '1px dashed rgba(255,255,255,.14)',
        boxSizing: 'border-box',
        ...props.style,
      }}
    >
      {pending
        ? 'Loading photo…'
        : (props.emptyLabel ??
          (props.photo ? 'Photo not available here' : 'No photo'))}
    </div>
  )
}
