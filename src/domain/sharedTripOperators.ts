/**
 * Shared-trip (two aircraft operators) helpers.
 * One trip · one Financials line · up to two operators · one client invoice.
 * Pure TypeScript.
 */

export type SharedTripOperatorSlot = {
  operator_name: string
  aircraft_type: string
  tail: string
  cost: number
}

/** 1-based leg index where operator 2 takes over (that leg onward). */
export function normalizeFliesFromLeg(
  fliesFromLeg: number | null | undefined,
  legCount: number,
): number | null {
  const n = Math.floor(Number(fliesFromLeg))
  if (!Number.isFinite(n) || legCount < 2) return null
  if (n < 2 || n > legCount) return null
  return n
}

export function sumOperatorCosts(
  op1Cost: number,
  op2Cost: number | null | undefined,
): number {
  const a = Number(op1Cost) || 0
  const b = Number(op2Cost) || 0
  return Math.round((a + b) * 100) / 100
}

export function sharedTripMargin(
  clientPrice: number,
  op1Cost: number,
  op2Cost: number | null | undefined,
): number {
  return Math.round((Number(clientPrice) - sumOperatorCosts(op1Cost, op2Cost)) * 100) / 100
}

function normTail(raw: string | null | undefined): string {
  return (raw ?? '').trim().toUpperCase()
}

/**
 * Client-facing tail lines for Quick Dispatch / invoice memo.
 * Examples:
 *   Tail Number Leg 1: N123AB
 *   Tail Number Leg 2: N456CD
 * Longer trips with fliesFromLeg=3:
 *   Tail Number Legs 1-2: N123AB
 *   Tail Number Legs 3-4: N456CD
 */
export function formatClientTailLines(opts: {
  op1Tail: string | null | undefined
  op2Tail?: string | null | undefined
  legCount: number
  fliesFromLeg?: number | null
}): string[] {
  const t1 = normTail(opts.op1Tail) || 'TBD'
  const t2 = normTail(opts.op2Tail)
  const legs = Math.max(1, Math.floor(opts.legCount) || 1)
  const handoff = normalizeFliesFromLeg(opts.fliesFromLeg, legs)

  if (!t2) {
    if (legs <= 1) return [`Tail Number: ${t1}`]
    return [`Tail Number Legs 1-${legs}: ${t1}`]
  }

  const start2 = handoff ?? (legs >= 2 ? 2 : 1)
  const end1 = start2 - 1
  const lines: string[] = []

  if (end1 <= 1) {
    lines.push(`Tail Number Leg 1: ${t1}`)
  } else {
    lines.push(`Tail Number Legs 1-${end1}: ${t1}`)
  }

  if (start2 >= legs) {
    lines.push(`Tail Number Leg ${legs}: ${t2}`)
  } else {
    lines.push(`Tail Number Legs ${start2}-${legs}: ${t2}`)
  }
  return lines
}

/** Single string for QBO customer memo (newline-joined). */
export function formatClientTailMemo(opts: {
  op1Tail: string | null | undefined
  op2Tail?: string | null | undefined
  legCount: number
  fliesFromLeg?: number | null
}): string {
  return formatClientTailLines(opts).join('\n')
}

export function aircraftOperatorLabel(
  slotIndex: number,
  aircraftCount: number,
): string {
  if (aircraftCount <= 1) return 'Operator'
  return `Operator ${slotIndex}`
}
