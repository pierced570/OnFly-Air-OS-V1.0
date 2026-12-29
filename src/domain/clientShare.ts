/**
 * Putting the client list a computer has been keeping to itself onto the one
 * list everyone shares.
 *
 * Until a dispatcher signed in with a code, clients they added or changed
 * stayed in that browser. This decides, once per computer, what of that has
 * to be saved. Nothing is ever deleted and no contact is ever dropped.
 */

import { normalizeClientDirectoryName } from '@/domain/clientExportImport'

export type SharableContact = { name: string; email: string; cell: string; role: string }

export type SharableClient = {
  id: string
  supabase_id?: string | null
  name: string
  invoice_email: string
  pay_terms: string
  po_prefix: string | null
  notes: string
  contacts: SharableContact[]
  profile: {
    front_desk_phone?: string
    ops_callback_phone?: string
    allowed_email_domains?: string[]
    portal_people_only?: boolean
    bases?: unknown[]
  }
}

export type ClientSharePlan<T extends SharableClient> = {
  /** Records to write, each under the id it has on the shared list. */
  save: T[]
  /** Clients this computer knew by another id than the shared list does. */
  renamed: Array<{ from: string; to: string }>
}

const low = (s: string | null | undefined) => (s ?? '').trim().toLowerCase()
const sameName = (a: string, b: string) => {
  const na = normalizeClientDirectoryName(a)
  return Boolean(na) && na === normalizeClientDirectoryName(b)
}

/** The parts of a client a dispatcher edits, as one string to compare. */
function contents(c: SharableClient): string {
  return JSON.stringify([
    low(c.name),
    low(c.invoice_email),
    low(c.pay_terms),
    low(c.po_prefix),
    (c.notes ?? '').trim(),
    c.contacts
      .map((x) => [low(x.name), low(x.email), (x.cell ?? '').replace(/\D/g, ''), x.role].join('|'))
      .sort(),
    (c.profile.front_desk_phone ?? '').replace(/\D/g, ''),
    (c.profile.ops_callback_phone ?? '').replace(/\D/g, ''),
    [...(c.profile.allowed_email_domains ?? [])].sort(),
    c.profile.portal_people_only === true,
    c.profile.bases?.length ?? 0,
  ])
}

const contactKey = (c: SharableContact) => low(c.email) || `name:${low(c.name)}`

/** `base` plus the contacts of `other` it does not have, less any in `known`. */
function withContactsOf<T extends SharableClient>(base: T, other: SharableClient, known: ReadonlySet<string>): T {
  const have = new Set(base.contacts.map(contactKey))
  const extra = other.contacts.filter((c) => !have.has(contactKey(c)) && !known.has(contactKey(c)))
  return extra.length ? { ...base, contacts: [...base.contacts, ...extra] } : base
}

/**
 * @param stock  The list the app ships with. A record that still equals it was
 *               never touched by a person, so the other side's edits win.
 * @param unsaved Ids changed on this computer since it last saved.
 * @param firstTime This computer has never shared its list before.
 */
export function planClientShare<T extends SharableClient>(opts: {
  local: readonly T[]
  shared: readonly T[]
  stock: readonly SharableClient[]
  unsaved: ReadonlySet<string>
  firstTime: boolean
}): ClientSharePlan<T> {
  const plan: ClientSharePlan<T> = { save: [], renamed: [] }
  // Contacts the app ships with were never typed on this computer, whichever
  // client they sit on here. If the shared list lacks one, someone took it off.
  const shipped = new Set(opts.stock.flatMap((s) => s.contacts.map(contactKey)))
  const none = new Set<string>()

  for (const mine of opts.local) {
    const byId = opts.shared.find(
      (s) => s.id === mine.id || s.supabase_id === mine.id || (!!mine.supabase_id && s.supabase_id === mine.supabase_id),
    )
    const byName = opts.shared.find((s) => sameName(s.name, mine.name))
    // Two computers can have given different companies the same id before they
    // ever shared a list, so the first time the name decides.
    const theirs = opts.firstTime ? (byName ?? byId) : (byId ?? byName)
    const changedHere = opts.unsaved.has(mine.id)
    if (!opts.firstTime && !changedHere) continue

    if (!theirs) {
      plan.save.push(mine)
      continue
    }
    if (theirs.id !== mine.id) plan.renamed.push({ from: mine.id, to: theirs.id })
    if (contents(mine) === contents(theirs)) continue

    const stock = opts.stock.find((s) => sameName(s.name, mine.name))
    const mineWins = changedHere || (stock && contents(theirs) === contents(stock))
    const result: T = mineWins
      ? { ...withContactsOf(mine, theirs, changedHere ? none : shipped), id: theirs.id, supabase_id: theirs.supabase_id }
      : withContactsOf(theirs, mine, shipped)
    if (contents(result) !== contents(theirs)) plan.save.push(result)
  }
  return plan
}
