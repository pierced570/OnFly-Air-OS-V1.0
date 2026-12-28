/**
 * Plain words for the Connections list on Admin.
 *
 * The app knows each outside service by a vendor name and one of three
 * states. People read "Email: working" and "Texting: not set up".
 */

export type ConnectionState = 'live' | 'mock' | 'blocked'

/** What each connection is for, in the words staff use. */
export const CONNECTION_NAMES: Record<string, string> = {
  supabase: 'Shared team data',
  email: 'Email',
  maps: 'Maps and drive times',
  llm: 'Reading documents',
  wx: 'Airport weather',
  adsb: 'Aircraft tracking',
  comms: 'Texting and desk phone',
  qb: 'QuickBooks',
}

/**
 * live: the real service answers. mock: the app is using its stand-in, so
 * nothing real is sent or fetched. blocked: it was asked for, but a key or
 * setting is missing.
 */
export function connectionStateWords(state: ConnectionState): string {
  if (state === 'live') return 'working'
  if (state === 'mock') return 'practice mode'
  return 'not set up'
}

/** One more plain line under a connection that is not working yet. */
export function connectionStateNote(id: string, state: ConnectionState): string {
  if (state === 'live') return ''
  if (id === 'supabase') return 'Changes stay in this browser until the team database is connected.'
  if (id === 'email') return 'Nothing is sent. Sends are kept in a practice outbox.'
  if (id === 'comms') return 'No texts or calls go out.'
  if (id === 'qb') return 'Switched off on purpose. Nothing is sent to QuickBooks, and paid marks are set by hand in Financials.'
  if (id === 'adsb') return 'No live aircraft positions.'
  if (id === 'maps') return 'Drive times are estimates.'
  if (id === 'llm') return 'Documents are read with simple rules only.'
  if (id === 'wx') return 'Weather chips use sample data.'
  return ''
}

export function connectionName(id: string, fallback: string): string {
  return CONNECTION_NAMES[id] ?? fallback
}

/** "Email: working" */
export function connectionLine(id: string, fallback: string, state: ConnectionState): string {
  return `${connectionName(id, fallback)}: ${connectionStateWords(state)}`
}

/** "2 working · 6 not set up" for the folded heading. */
export function connectionSummary(states: ConnectionState[]): string {
  const working = states.filter((s) => s === 'live').length
  const rest = states.length - working
  const parts: string[] = []
  if (working) parts.push(`${working} working`)
  if (rest) parts.push(`${rest} not set up`)
  return parts.join(' · ')
}
