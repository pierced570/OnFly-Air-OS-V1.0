/**
 * Staff setting: "Freight broker authority confirmed". Off by default.
 *
 * While off, a ground-only job is hidden from customers: not in quotes,
 * emails or the client portal. A van that is part of an air shipment still
 * shows. The Ground tab stays for staff either way.
 */

import { BROKER_SWITCH_OFF_WORDS, BROKER_SWITCH_ON_WORDS } from '@/domain/brokerAuthority'
import { formatLocalStamp } from '@/domain/timeFmt'
import { getSession } from '@/lib/staffStore'
import { setBrokerAuthorityConfirmed } from '@/lib/brokerAuthorityStore'
import { useBrokerAuthority } from '@/lib/useBrokerAuthority'

export function BrokerAuthoritySetting() {
  const authority = useBrokerAuthority()
  const on = authority.confirmed

  function toggle() {
    const by = getSession()?.name ?? 'Staff'
    if (!on) {
      const ok = window.confirm(
        'Turn this on only when OnFly’s freight broker authority is active.\n\nCustomers will start seeing ground-only jobs in quotes, emails and the portal. Turn it on?',
      )
      if (!ok) return
    }
    setBrokerAuthorityConfirmed(!on, by)
  }

  return (
    <section
      id="freight-broker-authority"
      className="rounded-lg border border-border bg-surface/60 p-4 sm:p-5"
      data-testid="broker-authority-setting"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 basis-64">
          <h3 className="text-base font-medium text-cream">Freight broker authority confirmed</h3>
          <p className="mt-1 text-sm text-muted" data-testid="broker-authority-words">
            {on ? BROKER_SWITCH_ON_WORDS : BROKER_SWITCH_OFF_WORDS}
          </p>
          {authority.at ? (
            <p className="mt-1 text-xs text-muted" data-testid="broker-authority-stamp">
              Last changed by {authority.by || 'Staff'} · {formatLocalStamp(authority.at)}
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
