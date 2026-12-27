/**
 * What OnFly has paid an operator before — used to suggest the rate on a rate
 * ask. Reads the operator finder's price history; loaded on demand so the
 * directory is not pulled into pages that never ask for it.
 */

export type OperatorPastPrice = {
  /** Median paid per NM when at least three past trips have a route. */
  perNm: number | null
  trips: number
  lastAmount: number | null
  lastRoute: string
  lastDate: string
}

export async function operatorPastPrice(
  operatorName: string,
): Promise<OperatorPastPrice | null> {
  const name = operatorName.trim()
  if (!name) return null
  try {
    const [{ getFinderIndex, getPriceHistory }, { resolveOperatorByName }] =
      await Promise.all([
        import('@/lib/operatorFinderStore'),
        import('@/domain/operatorDirectory'),
      ])
    const op = resolveOperatorByName(getFinderIndex(), name)
    if (!op) return null
    const summary = getPriceHistory().get(op.key)
    if (!summary) return null
    return {
      perNm: summary.typicalPerNm,
      trips: summary.trips,
      lastAmount: summary.last?.amount ?? null,
      lastRoute: summary.last?.route ?? '',
      lastDate: summary.last?.date ?? '',
    }
  } catch (e) {
    console.warn('[rate-ask] price history unavailable', e)
    return null
  }
}
