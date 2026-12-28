/**
 * Ground carrier sign-ups kept in this browser.
 *
 * Only used where there is no database to take them: a developer's machine,
 * or a build with no database set up. Kept apart so the public sign-up page
 * and the staff list can both reach it without pulling in each other.
 */

export const LOCAL_GROUND_SIGNUPS_KEY = 'onfly.groundSignups.local.v1'

export function readLocalGroundSignups(): unknown[] {
  try {
    if (typeof localStorage === 'undefined') return []
    const parsed: unknown = JSON.parse(localStorage.getItem(LOCAL_GROUND_SIGNUPS_KEY) ?? '[]')
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

export function writeLocalGroundSignups(rows: unknown[]): boolean {
  try {
    if (typeof localStorage === 'undefined') return false
    localStorage.setItem(LOCAL_GROUND_SIGNUPS_KEY, JSON.stringify(rows))
    return true
  } catch {
    return false
  }
}
