/**
 * Is this browser signed in to the database as staff right now?
 *
 * The desk also runs on a name chosen on the device. The database knows
 * nothing about that, so anything it keeps for staff (the client list) can
 * only be read or saved with a real session.
 */

import { staffIdFromAuthUser } from '@/domain/staffAuth'
import { isSupabaseConfigured, supabase } from '@/lib/supabase'

export async function hasStaffSession(): Promise<boolean> {
  if (!isSupabaseConfigured || !supabase) return false
  try {
    const { data } = await supabase.auth.getSession()
    return Boolean(staffIdFromAuthUser(data.session?.user))
  } catch {
    return false
  }
}
