/**
 * Watched aircraft — the useful part of the old Radar tab. Type any tail, even
 * one no charter company holds, and it stays on the map at every zoom with its
 * last-seen position. A position never means the aircraft is available.
 */

import { useCallback, useEffect, useMemo, useState, useSyncExternalStore, type FormEvent } from 'react'
import type { FleetStatus } from '@/domain/fleetStatus'
import { agoShort, type LiveAircraft } from '@/domain/liveFleet'
import type { MapDot } from '@/domain/operatorFinder'
import { hasPositionFix } from '@/domain/radarTracking'
import { parseTailGroup } from '@/domain/radarTailGroup'
import { loadFleetStatuses } from '@/lib/fleetRadar'
import { addTailToTracking, normalizeLookupTail, setRadarMovementAlert } from '@/lib/radarSeedFlow'
import { listRadarTracks, subscribeRadarTracks } from '@/lib/radarTrackingStore'

export type WatchedSpot = {
  tail: string
  what: string
  /** Null when nobody has a position for it. */
  at: { lat: number; lon: number; seenAt: string; airborne: boolean } | null
}

/** Every watched tail with the newest position known, from the live picture or the tracker. */
export function useWatchedAircraft(dots: readonly MapDot[], live: readonly LiveAircraft[]) {
  const tracks = useSyncExternalStore(subscribeRadarTracks, listRadarTracks, listRadarTracks)
  const [statuses, setStatuses] = useState<FleetStatus[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const tails = tracks.filter((t) => t.alertEnabled).map((t) => t.tail)
  const tailKey = tails.join(' ')

  useEffect(() => {
    let off = false
    void loadFleetStatuses(500, { scope: 'tracked' })
      .then((rows) => {
        if (!off) setStatuses(rows)
      })
      .catch(() => {
        if (!off) setError('Could not read the watched aircraft.')
      })
    return () => {
      off = true
    }
  }, [tailKey])

  const spots = useMemo((): WatchedSpot[] => {
    const byTail = new Map(statuses.map((s) => [s.tail.toUpperCase(), s]))
    const list = tailKey ? tailKey.split(' ') : []
    const wanted = new Set(list)
    const dotByTail = new Map(dots.filter((d) => wanted.has(d.tail)).map((d) => [d.tail, d]))
    // The whole live picture, so a watched aircraft of a hidden company still shows.
    const liveByTail = new Map(live.filter((a) => wanted.has(a.tail)).map((a) => [a.tail, a]))
    return list.map((tail) => {
      const s = byTail.get(tail)
      const seen = liveByTail.get(tail)
      const d = seen ?? dotByTail.get(tail)
      const operator = d?.operatorName ?? (s?.operator_name && s.operator_name !== '—' ? s.operator_name : '')
      const what = [d?.model || s?.type_name || '', operator].filter(Boolean).join(' · ')
      const fix = s && hasPositionFix(s) ? s : null
      if (seen && (!fix || Date.parse(seen.seenAt) >= Date.parse(fix.seenAt))) {
        return { tail, what, at: { lat: seen.lat, lon: seen.lon, seenAt: seen.seenAt, airborne: seen.phase === 'airborne' } }
      }
      return {
        tail,
        what,
        at: fix ? { lat: fix.lat, lon: fix.lon, seenAt: fix.seenAt, airborne: fix.phase === 'airborne' } : null,
      }
    })
  }, [statuses, dots, live, tailKey])

  const watch = useCallback(async (rows: { tail: string; model?: string; operatorName?: string }[]) => {
    setBusy(true)
    setError(null)
    try {
      for (const r of rows) {
        const res = await addTailToTracking({
          tail: normalizeLookupTail(r.tail),
          type_name: r.model || null,
          ...(r.operatorName ? { operator_name: r.operatorName } : {}),
        })
        if (!res.ok) {
          setError(res.error ?? `Could not watch ${r.tail}.`)
          return false
        }
      }
      return true
    } catch {
      setError('Could not add that aircraft. Try again.')
      return false
    } finally {
      setBusy(false)
    }
  }, [])

  const unwatch = useCallback(async (tail: string) => {
    setError(null)
    try {
      const res = await setRadarMovementAlert(tail, false)
      if (!res.ok) setError(res.error ?? `Could not stop watching ${tail}.`)
    } catch {
      setError(`Could not stop watching ${tail}. Try again.`)
    }
  }, [])

  return { spots, busy, error, watch, unwatch }
}

export function WatchedAircraft({
  watched,
  dots,
  nowMs,
  onGoTo,
}: {
  watched: ReturnType<typeof useWatchedAircraft>
  dots: readonly MapDot[]
  nowMs: number
  onGoTo: (lat: number, lon: number) => void
}) {
  const [text, setText] = useState('')
  const { spots, busy, error, watch, unwatch } = watched

  async function add(e: FormEvent) {
    e.preventDefault()
    const tails = parseTailGroup(text)
    if (!tails.length) return
    const rows = tails.map((raw) => {
      const tail = normalizeLookupTail(raw)
      const d = dots.find((x) => x.tail === tail)
      return { tail, model: d?.model, operatorName: d?.operatorName }
    })
    if (await watch(rows)) setText('')
  }

  return (
    <details className="opf-glass opf-watch" data-testid="map-watched">
      <summary>
        Watched aircraft <span className="opf-mute">{spots.length || 'none yet'}</span>
      </summary>
      <form onSubmit={(e) => void add(e)}>
        <input
          className="opf-input"
          value={text}
          onChange={(e) => setText(e.target.value.toUpperCase())}
          placeholder="Tail number, or several"
          aria-label="Tail numbers to watch"
          autoCapitalize="characters"
          autoComplete="off"
          spellCheck={false}
        />
        <button type="submit" className="opf-btn" disabled={busy || !text.trim()}>
          {busy ? 'Adding…' : 'Watch'}
        </button>
      </form>
      {error && (
        <p className="opf-watch-error" role="alert">
          {error}
        </p>
      )}
      {spots.length > 0 && (
        <ul>
          {spots.map((s) => (
            <li key={s.tail}>
              <span className="body">
                <b className="opf-mono">{s.tail}</b>
                {s.what ? ` ${s.what}` : ''}
                <span className="opf-sub">
                  {s.at ? `Last seen ${s.at.airborne ? 'in the air' : 'on the ground'}, ${agoShort(s.at.seenAt, nowMs)}` : 'No position yet'}
                </span>
              </span>
              {s.at && (
                <button type="button" className="opf-btn" onClick={() => onGoTo(s.at!.lat, s.at!.lon)}>
                  Show
                </button>
              )}
              <button type="button" className="opf-btn" aria-label={`Stop watching ${s.tail}`} onClick={() => void unwatch(s.tail)}>
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}
      <p className="opf-sub">Watched aircraft stay on the map at every zoom, with their tail number.</p>
    </details>
  )
}
