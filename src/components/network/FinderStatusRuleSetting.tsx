/**
 * Staff setting: who may change an operator status in "Who to call".
 * Off (the default): everyone on staff. On: admins only.
 *
 * The status is a lead label for the call list. It is not the booking
 * approval, and this switch has nothing to do with that approval.
 */

import { useSyncExternalStore } from 'react'
import { STATUS_IS_A_LEAD_LINE, STATUS_RULE_TITLE, STATUS_RULE_WORDS } from '@/domain/operatorMarks'
import {
  getStatusRule,
  operatorMarksStatus,
  setStatusRule,
  subscribeOperatorMarks,
} from '@/lib/operatorMarksStore'
import { getSession } from '@/lib/staffStore'

function utcStamp(iso: string): string {
  const t = Date.parse(iso)
  if (!Number.isFinite(t)) return ''
  return `${new Date(t).toISOString().slice(0, 16).replace('T', ' ')} UTC`
}

export function FinderStatusRuleSetting() {
  const setting = useSyncExternalStore(subscribeOperatorMarks, getStatusRule, getStatusRule)
  const share = useSyncExternalStore(subscribeOperatorMarks, operatorMarksStatus, operatorMarksStatus)
  const on = setting.rule === 'admins'
  const isAdmin = getSession()?.is_admin === true

  return (
    <section
      id="finder-status-rule"
      className="rounded-lg border border-gold/30 bg-gold/5 p-4"
      data-testid="finder-status-rule-setting"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 basis-64">
          <h2 className="text-sm font-medium text-cream">{STATUS_RULE_TITLE}</h2>
          <p className="mt-1 text-xs text-muted" data-testid="finder-status-rule-words">
            {STATUS_RULE_WORDS[setting.rule]}
          </p>
          <p className="mt-1 text-xs text-muted">{STATUS_IS_A_LEAD_LINE}</p>
          {setting.at ? (
            <p className="mt-1 text-xs text-muted" data-testid="finder-status-rule-stamp">
              Last changed by {setting.by || 'Staff'} · {utcStamp(setting.at)}
            </p>
          ) : null}
          {share.line ? (
            <p className="mt-1 text-xs text-muted" role="note" data-testid="finder-status-rule-share">
              {share.line}
            </p>
          ) : null}
          {!isAdmin ? (
            <p className="mt-1 text-xs text-muted" data-testid="finder-status-rule-locked">
              Only an admin can change this.
            </p>
          ) : null}
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={on}
          aria-label={STATUS_RULE_TITLE}
          disabled={!isAdmin}
          onClick={() => setStatusRule(on ? 'everyone' : 'admins')}
          className="flex min-h-11 items-center gap-3 rounded-md border border-border px-3 py-2 text-sm font-semibold text-cream hover:border-gold/50 disabled:cursor-not-allowed disabled:opacity-50"
          data-testid="finder-status-rule-toggle"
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

export default FinderStatusRuleSetting
