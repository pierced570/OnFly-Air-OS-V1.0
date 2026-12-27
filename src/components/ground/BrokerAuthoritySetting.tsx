/**
 * Staff setting: "Freight broker authority confirmed". Off by default.
 *
 * While off, nothing about ground transport is shown to customers — not in
 * quotes, emails or the client portal. The Ground tab stays for staff.
 */

import { getSession } from '@/lib/staffStore'
import { setBrokerAuthorityConfirmed } from '@/lib/brokerAuthorityStore'
import { useBrokerAuthority } from '@/lib/useBrokerAuthority'

function utcStamp(iso: string): string {
  const t = Date.parse(iso)
  if (!Number.isFinite(t)) return ''
  return `${new Date(t).toISOString().slice(0, 16).replace('T', ' ')} UTC`
}

export function BrokerAuthoritySetting() {
  const authority = useBrokerAuthority()
  const on = authority.confirmed

  function toggle() {
    const by = getSession()?.name ?? 'Staff'
    if (!on) {
      const ok = window.confirm(
        'Turn this on only when OnFly’s freight broker authority is active.\n\nCustomers will start seeing ground options in quotes, emails and the portal. Turn it on?',
      )
      if (!ok) return
    }
    setBrokerAuthorityConfirmed(!on, by)
  }

  return (
    <section
      id="freight-broker-authority"
      className="rounded-lg border border-gold/30 bg-gold/5 p-4"
      data-testid="broker-authority-setting"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 basis-64">
          <h2 className="text-sm font-medium text-cream">Freight broker authority confirmed</h2>
          <p className="mt-1 text-xs text-muted">
            {on
              ? 'On: ground can be shown to customers in quotes, emails and the client portal.'
              : 'Off: nothing about ground transport shows in customer quotes, emails or the client portal. The Ground tab stays for staff.'}
          </p>
          {authority.at ? (
            <p className="mt-1 text-xs text-muted" data-testid="broker-authority-stamp">
              Last changed by {authority.by || 'Staff'} · {utcStamp(authority.at)}
            </p>
          ) : null}
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={on}
          aria-label="Freight broker authority confirmed"
          onClick={toggle}
          className="flex min-h-11 items-center gap-3 rounded-md border border-border px-3 py-2 text-sm font-semibold text-cream hover:border-gold/50"
          data-testid="broker-authority-toggle"
        >
          <span
            aria-hidden="true"
            className={[
              'relative inline-block h-6 w-11 rounded-full border transition-colors',
              on ? 'border-gold bg-gold' : 'border-border bg-ink',
            ].join(' ')}
          >
            <span
              className={[
                'absolute top-0.5 h-[18px] w-[18px] rounded-full transition-all',
                on ? 'left-[22px] bg-ink' : 'left-0.5 bg-muted',
              ].join(' ')}
            />
          </span>
          {on ? 'On' : 'Off'}
        </button>
      </div>
    </section>
  )
}

export default BrokerAuthoritySetting
