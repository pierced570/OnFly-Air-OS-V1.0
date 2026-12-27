/**
 * Network → Operators — three simple modes.
 * Pure TypeScript.
 */

export const OPERATORS_HUB_MODES = [
  {
    id: 'worked_with',
    label: 'Operators we work with',
    blurb: 'Priority call order by airport',
  },
  {
    id: 'find_new',
    label: 'Find new operators',
    blurb: 'FlightList PRO login + link',
  },
  {
    id: 'records',
    label: 'Operator records',
    blurb: 'Insurance, addresses, billing, fleet',
  },
] as const

export type OperatorsHubModeId = (typeof OPERATORS_HUB_MODES)[number]['id']

export const FLIGHTLISTPRO_LOGIN_URL = 'https://flightlistpro.com/user-login'
export const FLIGHTLISTPRO_HOME_URL = 'https://flightlistpro.com/'
export const FLIGHTLISTPRO_VAULT_LABEL = 'FlightList PRO'

export function parseOperatorsHubMode(
  raw: string | null | undefined,
): OperatorsHubModeId {
  const id = (raw ?? '').trim().toLowerCase()
  if (id === 'find' || id === 'find_new' || id === 'flightlist') return 'find_new'
  if (id === 'records' || id === 'record' || id === 'on_file') return 'records'
  if (id === 'worked' || id === 'worked_with' || id === 'priority') {
    return 'worked_with'
  }
  return 'worked_with'
}

/** Match vault rows that look like the FlightList PRO login. */
export function isFlightListProVaultLabel(label: string): boolean {
  const n = label.trim().toLowerCase().replace(/[^a-z0-9]+/g, '')
  return (
    n.includes('flightlist') ||
    n === 'flp' ||
    n.includes('flightlistpro')
  )
}
