/**
 * New client sign-ups kept in this browser.
 *
 * Only used where there is no database to take them: a developer's machine,
 * or a build with no database set up. Kept apart so the public form and the
 * staff list can both reach it without pulling in each other.
 */

export const LOCAL_CLIENT_SIGNUPS_KEY = 'onfly.clientSignups.local.v1'

export function readLocalClientSignups(): unknown[] {
  try {
    if (typeof localStorage === 'undefined') return []
    const parsed: unknown = JSON.parse(localStorage.getItem(LOCAL_CLIENT_SIGNUPS_KEY) ?? '[]')
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

export function writeLocalClientSignups(rows: unknown[]): boolean {
  try {
    if (typeof localStorage === 'undefined') return false
    localStorage.setItem(LOCAL_CLIENT_SIGNUPS_KEY, JSON.stringify(rows))
    return true
  } catch {
    return false
  }
}
