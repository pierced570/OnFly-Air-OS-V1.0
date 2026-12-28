/**
 * "Copy operator form link": copies the address of the public operator form
 * (/onboard) so a person can text or email it to an operator themselves.
 * The app never sends it on its own.
 */

import { useState } from 'react'
import { OPERATOR_FORM_PATH } from '@/domain/operatorForm'
import { absoluteAppUrl } from '@/lib/appUrl'

export function CopyOperatorFormLink(props: {
  /** 'main' is the big gold button; 'quiet' is the small outlined one. */
  look?: 'main' | 'quiet'
  className?: string
}) {
  const [state, setState] = useState<'idle' | 'copied' | 'manual'>('idle')
  const url = absoluteAppUrl(OPERATOR_FORM_PATH)

  async function copy() {
    try {
      await navigator.clipboard.writeText(url)
      setState('copied')
    } catch {
      // Clipboard blocked (no permission, or not a secure page): show the link to copy by hand.
      setState('manual')
    }
  }

  const button =
    props.look === 'quiet'
      ? 'min-h-11 rounded-md border border-gold/50 px-3 py-2 text-sm font-medium text-gold hover:border-gold'
      : 'min-h-12 rounded-md bg-gold px-5 py-3 text-base font-semibold text-ink hover:bg-gold-lt'

  return (
    <div className={`min-w-0 ${props.className ?? ''}`}>
      <button type="button" className={button} onClick={() => void copy()} data-testid="copy-operator-form-link">
        {state === 'copied' ? 'Link copied' : 'Copy operator form link'}
      </button>
      {state !== 'idle' ? (
        <p className="mt-2 text-xs text-muted" role="status" data-testid="operator-form-link">
          {state === 'copied'
            ? 'Copied. Text or email it to the operator: '
            : 'Could not copy from here. Select this link and send it to the operator: '}
          <span className="select-all break-all font-mono text-cream">{url}</span>
        </p>
      ) : null}
    </div>
  )
}
