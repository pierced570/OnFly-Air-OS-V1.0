/**
 * One plain line that says whether what a person saves is on this device only
 * or shared with the team. Used by the screens whose data moved from one
 * browser to the team: operator marks and call lists.
 *
 * Pure TypeScript.
 */

import { deviceOnlyLine } from '@/domain/teamNotes'

export type TeamShareMode = 'checking' | 'shared' | 'signed_out' | 'off' | 'unreachable'

export type TeamShareStatus = {
  mode: TeamShareMode
  /** True when what is saved here reaches the rest of the team. */
  shared: boolean
  /** The line to show; null while the app is still finding out. */
  line: string | null
}

export const SHARED_LINE = 'Shared with the team. Everyone on the desk sees the same.'

export function teamShareLine(mode: TeamShareMode): string | null {
  if (mode === 'checking') return null
  if (mode === 'shared') return SHARED_LINE
  return deviceOnlyLine(mode)
}

export function teamShareStatus(mode: TeamShareMode): TeamShareStatus {
  return { mode, shared: mode === 'shared', line: teamShareLine(mode) }
}
