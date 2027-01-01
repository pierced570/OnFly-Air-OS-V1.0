/** The team app's own settings: alerts and Face ID on this phone. */

import { chooseAlerts, isTeamApp, setFaceId, turnAlertsOn, usePhone } from '@/lib/teamApp'

function Row(props: { title: string; sub: string; on: boolean; disabled?: boolean; onChange: (on: boolean) => void; id: string }) {
  return (
    <label className="flex min-h-16 items-center justify-between gap-4 px-4 py-3">
      <span className="min-w-0">
        <span className="block text-base font-medium text-cream">{props.title}</span>
        <span className="block text-sm text-muted">{props.sub}</span>
      </span>
      <input type="checkbox" role="switch" className="h-6 w-6 shrink-0 accent-gold" checked={props.on} disabled={props.disabled} data-testid={props.id} onChange={(e) => props.onChange(e.target.checked)} />
    </label>
  )
}

export default function ThisPhonePage() {
  const p = usePhone()
  const on = p.permission === 'granted'
  return (
    <div className="mx-auto w-full max-w-xl space-y-5 p-4 sm:p-6">
      <h1 className="text-2xl font-semibold text-cream">This phone</h1>
      {!isTeamApp ? <p className="text-sm text-muted">Alerts and Face ID are in the OnFly Dispatch iPhone app.</p> : null}
      {p.error ? <p className="rounded-md border border-late/40 bg-late/10 px-3 py-2 text-sm text-late">{p.error}</p> : null}

      <section className="divide-y divide-border rounded-lg border border-border bg-surface">
        {on ? (
          <>
            <Row id="alert-requests" title="New requests ring" sub="Rings every 30 seconds until someone takes it, for up to 10 minutes." on={p.requests} disabled={!p.token} onChange={(requests) => void chooseAlerts({ requests, estimates: p.estimates })} />
            <Row id="alert-estimates" title="Estimates" sub="One short alert when a client only wants a rough price." on={p.estimates} disabled={!p.token} onChange={(estimates) => void chooseAlerts({ requests: p.requests, estimates })} />
          </>
        ) : (
          <div className="space-y-3 p-4">
            <p className="text-base font-medium text-cream">Ring this phone when a request comes in</p>
            {p.permission === 'denied' ? (
              <p className="text-sm text-muted">Alerts are switched off for OnFly Dispatch. On this iPhone, open Settings, Apps, OnFly Dispatch, Notifications, and turn them on.</p>
            ) : (
              <button type="button" disabled={!isTeamApp} data-testid="alerts-on" className="min-h-12 w-full rounded-md bg-gold text-base font-semibold text-ink disabled:opacity-40" onClick={() => void turnAlertsOn()}>
                Turn on alerts
              </button>
            )}
          </div>
        )}
      </section>

      <section className="rounded-lg border border-border bg-surface">
        <Row id="face-id" title="Face ID" sub={p.faceIdReady || !isTeamApp ? 'Asked when you open the app, and after two minutes away.' : 'Set up Face ID or a passcode on this iPhone first.'} on={p.faceIdOn} disabled={!p.faceIdReady} onChange={(v) => void setFaceId(v)} />
      </section>
    </div>
  )
}
