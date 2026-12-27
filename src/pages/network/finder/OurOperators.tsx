/**
 * OnFly's own operator list inside "Who to call": the chip and lines on an
 * FAA-list card, the Look up result for an operator that is not on the FAA
 * list, its record, and the block beside the ranked call list.
 *
 * Read only, except for one thing a person can do: say "yes, same operator",
 * which saves that name as an alias on the finder card. Nothing here changes
 * a finder status or an operator record. Internal only.
 */

import { Link, useSearchParams } from 'react-router-dom'
import type { PlaceLookup } from '@/domain/finderPlaces'
import type { FinderIndex, FinderOperator } from '@/domain/operatorDirectory'
import {
  MATCHED_BY_WORDS,
  MAYBE_WHY_WORDS,
  NO_TRACKED_AIRCRAFT,
  OUR_LIST_CHIP,
  OUR_LIST_IS_NOT_APPROVAL,
  OUR_LIST_ONLY,
  onboardingLine,
  type OurMatch,
  type OurNearby,
  type OurOperator,
} from '@/domain/ourOperators'

type Matched = Extract<OurMatch, { kind: 'matched' }>
type Maybe = Extract<OurMatch, { kind: 'maybe' }>

/** What our list says about one FAA-list operator. */
export type OurCardInfo = { matched: Matched[]; maybe: Maybe[] }

export type ConfirmSame = (ourId: string, operatorKey: string) => void

/**
 * Where an operator's record opens: Look up, with the record on top. The rest
 * of the address is kept, so the trip typed on the call list is still there.
 */
function useRecordHref(): (id: string) => string {
  const [params] = useSearchParams()
  return (id) => {
    const next = new URLSearchParams(params)
    next.set('tab', 'finder')
    next.set('view', 'lookup')
    next.set('op', id)
    return `/network?${next.toString()}`
  }
}

function baseText(our: OurOperator, places: PlaceLookup): string {
  if (!our.baseIcao) return 'Base not on file'
  return `Base: ${places(our.baseIcao)?.label ?? our.baseIcao}`
}

/** An FAA-list operator named so a person can tell which one is meant: the certificate name and the base. */
const faaName = (op: FinderOperator) => (op.base ? `${op.name}, ${op.base},` : op.name)

/** On an FAA-list card: that they are on our list, their onboarding state, and the record link. */
export function OurListLines({
  op,
  info,
  onConfirm,
}: {
  op: FinderOperator
  info: OurCardInfo
  onConfirm?: ConfirmSame
}) {
  const ourRecordHref = useRecordHref()
  if (!info.matched.length && !info.maybe.length) return null
  return (
    <div style={{ display: 'grid', gap: 4 }} data-testid="finder-our-lines">
      {info.matched.map((m) => (
        <p key={m.our.id} className="opf-sub" style={{ margin: 0 }} data-testid="finder-our-line">
          {OUR_LIST_CHIP}
          {m.our.name !== op.name ? ` as ${m.our.name}` : ''}. {onboardingLine(m.our)} {MATCHED_BY_WORDS[m.by]}{' '}
          <Link className="opf-link" to={ourRecordHref(m.our.id)}>
            Open their record
          </Link>
        </p>
      ))}
      {info.maybe.map((m) => (
        <p key={m.our.id} className="opf-sub" style={{ margin: 0 }} data-testid="finder-our-maybe">
          May be the same as {m.our.name} on OnFly's operator list. {MAYBE_WHY_WORDS[m.why]}{' '}
          {onConfirm && (
            <>
              <button type="button" className="opf-link" onClick={() => onConfirm(m.our.id, op.key)}>
                Yes, same operator
              </button>{' '}
            </>
          )}
          <Link className="opf-link" to={ourRecordHref(m.our.id)}>
            Open their record
          </Link>
        </p>
      ))}
    </div>
  )
}

/** The "may be the same as ..." lines for one of our operators, each with its yes button. */
function MaybeLines({
  match,
  index,
  onConfirm,
  onOpenCard,
}: {
  match: Maybe
  index: FinderIndex
  onConfirm: ConfirmSame
  onOpenCard?: (op: FinderOperator) => void
}) {
  return (
    <>
      {match.candidates.map((key) => {
        const op = index.byKey.get(key)
        if (!op) return null
        return (
          <span key={key} className="s" style={{ display: 'block' }} data-testid="finder-our-maybe">
            May be the same as {faaName(op)} on the FAA list. {MAYBE_WHY_WORDS[match.why]}{' '}
            <button type="button" className="opf-link" onClick={() => onConfirm(match.our.id, key)}>
              Yes, same operator
            </button>
            {onOpenCard && (
              <>
                {' '}
                <button type="button" className="opf-link" onClick={() => onOpenCard(op)}>
                  Open their finder card
                </button>
              </>
            )}
          </span>
        )
      })}
    </>
  )
}

/** Look up: an operator on our list with no sure match on the FAA list. */
export function OurHitRow({
  match,
  index,
  places,
  onConfirm,
}: {
  match: Exclude<OurMatch, { kind: 'matched' }>
  index: FinderIndex
  places: PlaceLookup
  onConfirm: ConfirmSame
}) {
  const ourRecordHref = useRecordHref()
  const { our } = match
  return (
    <div className="opf-glass opf-hit" style={{ cursor: 'default' }} data-testid="finder-our-hit">
      <span className="tail">Our list</span>
      <span className="body">
        <span className="t">{our.name}</span>
        <span className="s" style={{ display: 'block' }}>
          {OUR_LIST_ONLY} · {baseText(our, places)}
        </span>
        {match.kind === 'maybe' && <MaybeLines match={match} index={index} onConfirm={onConfirm} />}
        <span className="s" style={{ display: 'block' }}>
          <Link className="opf-link" to={ourRecordHref(our.id)}>
            Open record
          </Link>
        </span>
      </span>
    </div>
  )
}

/** What the database holds about one operator on our list. Read only. */
export function OurOperatorRecord({
  match,
  missingLine,
  index,
  places,
  onConfirm,
  onOpenCard,
  onClose,
}: {
  /** Null when the record cannot be shown: still reading, not signed in, or no longer on the list. */
  match: OurMatch | null
  /** The plain line to show when there is no record. */
  missingLine: string
  index: FinderIndex
  places: PlaceLookup
  onConfirm: ConfirmSame
  onOpenCard: (op: FinderOperator) => void
  onClose: () => void
}) {
  if (!match) {
    return (
      <section className="opf-glass opf-box" aria-label="Operator record" data-testid="finder-our-record">
        <div className="opf-kicker">OnFly's operator list</div>
        <p className="opf-sub" style={{ margin: 0 }} data-testid="finder-our-record-missing">
          {missingLine}
        </p>
        <button type="button" className="opf-link opf-more" onClick={onClose}>
          Close
        </button>
      </section>
    )
  }
  const { our } = match
  const faa = match.kind === 'matched' ? index.byKey.get(match.operatorKey) : null
  return (
    <section className="opf-glass opf-box" aria-label="Operator record" data-testid="finder-our-record">
      <div className="opf-kicker">OnFly's operator list</div>
      <div style={{ font: '600 18px/1.25 var(--ofa-font)', overflowWrap: 'anywhere' }}>{our.name}</div>
      <p className="opf-sub" style={{ margin: 0 }}>
        {baseText(our, places)} · {our.certificate ? `Certificate number on our record: ${our.certificate}` : 'No certificate number on our record'}
      </p>
      <p className="opf-sub" style={{ margin: 0 }} data-testid="finder-our-onboarding">
        {onboardingLine(our)}
      </p>
      {match.kind === 'matched' && faa && (
        <p className="opf-sub" style={{ margin: 0 }}>
          On the FAA list as {faa.name}
          {faa.certificate ? ` (${faa.certificate})` : ''}. {MATCHED_BY_WORDS[match.by]}{' '}
          <button type="button" className="opf-link" onClick={() => onOpenCard(faa)}>
            Open their finder card
          </button>
        </p>
      )}
      {match.kind === 'maybe' && (
        <div className="opf-hit" style={{ padding: 0, cursor: 'default' }}>
          <span className="body">
            <span className="s" style={{ display: 'block', marginTop: 0 }}>
              {OUR_LIST_ONLY}.
            </span>
            <MaybeLines match={match} index={index} onConfirm={onConfirm} onOpenCard={onOpenCard} />
          </span>
        </div>
      )}
      {match.kind === 'none' && (
        <p className="opf-sub" style={{ margin: 0 }}>
          {OUR_LIST_ONLY}. {NO_TRACKED_AIRCRAFT}.
        </p>
      )}
      <p className="opf-sub" style={{ margin: 0 }}>
        {OUR_LIST_IS_NOT_APPROVAL}
      </p>
      <button type="button" className="opf-link opf-more" onClick={onClose}>
        Close
      </button>
    </section>
  )
}

const NEAR_SHOWN = 8

/**
 * Beside the ranked call list: our operators that are not on the FAA list,
 * by distance from their base. A block of its own, so nobody's place on the
 * ranked list moves.
 */
export function OurOperatorsNear({
  near,
  index,
  pickupCode,
  within,
}: {
  near: OurNearby[]
  index: FinderIndex
  pickupCode: string
  within: number
}) {
  const ourRecordHref = useRecordHref()
  if (!near.length) return null
  return (
    <section className="opf-glass opf-box" aria-label="Also on OnFly's operator list" data-testid="finder-our-near">
      <div className="opf-kicker">
        Also on OnFly's operator list · {near.length} based within {within} NM of {pickupCode}
      </div>
      <p className="opf-sub" style={{ margin: 0 }}>
        No sure match on the FAA list, so they are not ranked above. Closest base first.
      </p>
      {near.slice(0, NEAR_SHOWN).map((x) => (
        <div key={x.match.our.id} className="opf-boxrow" data-testid="finder-our-near-row">
          <span style={{ font: '600 14px/1.3 var(--ofa-font)', overflowWrap: 'anywhere' }}>{x.match.our.name}</span>
          <span className="opf-sub">
            {x.base.label} · {Math.round(x.nm)} NM
          </span>
          <span className="opf-chip opf-chip--attn" style={{ whiteSpace: 'normal' }}>
            {NO_TRACKED_AIRCRAFT}
          </span>
          {x.match.kind === 'maybe' && (
            <span className="opf-sub" data-testid="finder-our-near-maybe">
              May be the same as{' '}
              {x.match.candidates
                .map((key) => index.byKey.get(key)?.name)
                .filter(Boolean)
                .join(' or ')}{' '}
              on the FAA list. Open the record to say so.
            </span>
          )}
          <Link className="opf-link" to={ourRecordHref(x.match.our.id)}>
            Open record
          </Link>
        </div>
      ))}
      {near.length > NEAR_SHOWN && (
        <p className="opf-sub" style={{ margin: 0 }}>
          {near.length - NEAR_SHOWN} more. Find them by name in Look up.
        </p>
      )}
    </section>
  )
}
