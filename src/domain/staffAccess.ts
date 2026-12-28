/**
 * Staff section ACL — which dispatcher UI areas a person may open.
 * Pure TypeScript (no React / Supabase).
 */

export const STAFF_SECTIONS = [
  { id: 'board', label: 'Dispatch center', pathPrefix: '/dispatch' },
  { id: 'chat', label: 'Trip contacts', pathPrefix: '/chat' },
  { id: 'quick_dispatch', label: 'New job', pathPrefix: '/quick-dispatch' },
  { id: 'financials', label: 'Financials', pathPrefix: '/financials' },
  { id: 'all_time', label: 'All Time Info', pathPrefix: '/all-time' },
  { id: 'referrals', label: 'Referrals', pathPrefix: '/referrals' },
  { id: 'clients', label: 'Clients', pathPrefix: '/clients' },
  { id: 'leads', label: 'Leads', pathPrefix: '/leads' },
  { id: 'fbos', label: 'FBOs (Network hub)', pathPrefix: '/network' },
  { id: 'trips', label: 'Trips', pathPrefix: '/trips' },
  { id: 'quotes', label: 'Quotes', pathPrefix: '/quotes' },
  { id: 'network', label: 'Network', pathPrefix: '/network' },
  { id: 'radar', label: 'Radar (Network hub)', pathPrefix: '/network' },
  { id: 'admin', label: 'Admin', pathPrefix: '/admin' },
  { id: 'vault_keys', label: 'Logins & keys', pathPrefix: '/admin/keys' },
  { id: 'staff_access', label: 'Staff access', pathPrefix: '/admin/staff' },
] as const

export type StaffSectionId = (typeof STAFF_SECTIONS)[number]['id']

export type StaffMember = {
  id: string
  name: string
  phone: string
  /**
   * Sole owner flag. Only Pierce (`OWNER_STAFF_ID`) may be admin —
   * full access + Staff access grants for everyone else.
   */
  is_admin: boolean
  sections: StaffSectionId[]
  active: boolean
  /** ISO timestamptz — used to rescue local edits over stale DB seed. */
  updated_at?: string
}

/** Hard-coded sole owner — only this account manages staff ACL. */
export const OWNER_STAFF_ID = 'staff-pierce'

export const ALL_SECTION_IDS: StaffSectionId[] = STAFF_SECTIONS.map((s) => s.id)

/**
 * Tools that open from inside another section, and one retired page. They have
 * no box of their own on Staff access: each follows the box of the section it
 * lives in, so every box the owner can tick or untick changes what a person
 * can open.
 *   Trip contacts and New job open from Dispatch center.
 *   FBOs is a tab inside Network (Radar was one, and is retired).
 *   Quotes was a page of its own; quotes now live on the trip.
 */
export const SECTION_FOLLOWS: Partial<Record<StaffSectionId, StaffSectionId>> = {
  chat: 'board',
  quick_dispatch: 'board',
  fbos: 'network',
  radar: 'network',
  quotes: 'trips',
}

/** The box that decides a section: its own, or the one it follows. */
export function gateSection(section: StaffSectionId): StaffSectionId {
  return SECTION_FOLLOWS[section] ?? section
}

/**
 * Sections the owner may grant to others: one box each. Staff access stays
 * owner-only, and a section that follows another has no box.
 */
export const GRANTABLE_SECTIONS = STAFF_SECTIONS.filter(
  (s) => s.id !== 'staff_access' && !(s.id in SECTION_FOLLOWS),
)

export const GRANTABLE_SECTION_IDS: StaffSectionId[] = GRANTABLE_SECTIONS.map(
  (s) => s.id,
)

/** Enforce sole-owner rules on a staff row. */
export function enforceOwnerRules(member: StaffMember): StaffMember {
  if (member.id === OWNER_STAFF_ID) {
    return {
      ...member,
      is_admin: true,
      active: true,
      sections: [...ALL_SECTION_IDS],
    }
  }
  return {
    ...member,
    is_admin: false,
    sections: [
      ...new Set(member.sections.filter((id) => id !== 'staff_access')),
    ],
  }
}

/** Digits-only US phone (last 10). */
export function normalizePhone(phone: string): string {
  const d = phone.replace(/\D/g, '')
  if (d.length === 11 && d.startsWith('1')) return d.slice(1)
  return d.slice(0, 10)
}

/**
 * Digits the user may type into a phone field (US, max 10).
 * Strips spaces, dashes, parens, and a leading country code 1.
 */
export function phoneDigitsInput(raw: string): string {
  return normalizePhone(raw)
}

/** Display / type-as-you-go format: (XXX) XXX-XXXX */
export function formatPhoneDisplay(phone: string): string {
  const d = phoneDigitsInput(phone)
  if (!d) return ''
  if (d.length <= 3) return `(${d}`
  if (d.length <= 6) return `(${d.slice(0, 3)}) ${d.slice(3)}`
  return `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}`
}

export function phonesMatch(a: string, b: string): boolean {
  const na = normalizePhone(a)
  const nb = normalizePhone(b)
  if (!na || !nb) return false
  return na === nb || na.endsWith(nb) || nb.endsWith(na)
}

export function namesMatch(entered: string, stored: string): boolean {
  const a = entered.trim().toLowerCase().replace(/\s+/g, ' ')
  const b = stored.trim().toLowerCase().replace(/\s+/g, ' ')
  if (!a || !b) return false
  if (a === b) return true
  // Allow first name if unique match is checked by caller; here: first-token match
  const af = a.split(' ')[0]
  const bf = b.split(' ')[0]
  return af.length >= 2 && af === bf && (a === af || b.startsWith(af))
}

export function findStaffByLogin(
  staff: StaffMember[],
  name: string,
  phone: string,
): StaffMember | null {
  const phoneHits = staff.filter(
    (s) => s.active && s.phone.trim() && phonesMatch(phone, s.phone),
  )
  if (!phoneHits.length) return null
  const exact = phoneHits.find(
    (s) =>
      s.name.trim().toLowerCase() === name.trim().toLowerCase().replace(/\s+/g, ' '),
  )
  if (exact) return exact
  const loose = phoneHits.filter((s) => namesMatch(name, s.name))
  if (loose.length === 1) return loose[0]
  return null
}

export function hasSection(
  member: StaffMember | null | undefined,
  section: StaffSectionId,
): boolean {
  if (!member || !member.active) return false
  // Staff access page: owner/admin only — never via a granted section toggle.
  if (section === 'staff_access') return member.is_admin
  if (member.is_admin) return true
  return member.sections.includes(gateSection(section))
}

/** Map a pathname to the ACL section that gates it. */
export function sectionForPath(pathname: string): StaffSectionId | null {
  if (pathname.startsWith('/admin/keys')) return 'vault_keys'
  if (pathname.startsWith('/admin/staff')) return 'staff_access'
  if (pathname.startsWith('/admin')) return 'admin'
  if (pathname.startsWith('/quick-dispatch')) return 'quick_dispatch'
  if (pathname.startsWith('/financials')) return 'financials'
  if (pathname.startsWith('/all-time')) return 'all_time'
  if (pathname.startsWith('/referrals')) return 'referrals'
  if (pathname.startsWith('/clients')) return 'clients'
  if (pathname.startsWith('/leads')) return 'leads'
  // Legacy /fbos + /radar redirect into Network hub — gate as network.
  if (pathname.startsWith('/fbos')) return 'network'
  if (pathname.startsWith('/trips')) return 'trips'
  if (pathname.startsWith('/quotes')) return 'quotes'
  if (pathname.startsWith('/network')) return 'network'
  if (pathname.startsWith('/radar')) return 'network'
  // Aircraft guide sits under Network in the menu; airport pages open from Who to call.
  if (pathname === '/aircraft' || pathname.startsWith('/aircraft/')) return 'network'
  if (pathname.startsWith('/airports/')) return 'network'
  if (pathname.startsWith('/briefing')) return 'board'
  if (pathname.startsWith('/chat')) return 'chat'
  if (pathname.startsWith('/desk')) return 'board'
  if (
    pathname === '/dispatch' ||
    pathname.startsWith('/dispatch/') ||
    pathname === '/board' ||
    pathname.startsWith('/board/') ||
    pathname.startsWith('/intake')
  ) {
    return 'board'
  }
  return null
}

/** "Financials", "Network": the name a person sees for a section. */
export function sectionLabel(section: StaffSectionId): string {
  const row = STAFF_SECTIONS.find((s) => s.id === section)
  return (row?.label ?? section).replace(/\s*\(.*\)\s*$/, '')
}

/** Menu order: the first of these a person may open is where "back" takes them. */
const HOME_PATHS: { section: StaffSectionId; path: string }[] = [
  { section: 'board', path: '/dispatch' },
  { section: 'financials', path: '/financials' },
  { section: 'all_time', path: '/all-time' },
  { section: 'referrals', path: '/referrals' },
  { section: 'clients', path: '/clients' },
  { section: 'leads', path: '/leads' },
  { section: 'network', path: '/network' },
  { section: 'admin', path: '/admin' },
  { section: 'vault_keys', path: '/admin/keys' },
]

/**
 * Where to send someone who landed on a page they may not open: the first
 * menu page they do have. Null when they have none, so the screen can say so
 * instead of bouncing them around.
 */
export function firstOpenPath(
  member: StaffMember | null | undefined,
): { section: StaffSectionId; path: string; label: string } | null {
  for (const row of HOME_PATHS) {
    if (hasSection(member, row.section)) {
      return { ...row, label: sectionLabel(row.section) }
    }
  }
  return null
}

/**
 * What the route guard does with a page: let the person in, or block it and
 * say which section it needs and where they can go instead.
 */
export function accessForPath(
  member: StaffMember | null | undefined,
  pathname: string,
):
  | { allowed: true }
  | {
      allowed: false
      section: StaffSectionId
      label: string
      back: { path: string; label: string } | null
    } {
  const section = sectionForPath(pathname)
  if (!section || hasSection(member, section)) return { allowed: true }
  const home = firstOpenPath(member)
  return {
    allowed: false,
    section,
    label: sectionLabel(section),
    back: home ? { path: home.path, label: home.label } : null,
  }
}

export const DISPATCH_DEFAULT_SECTIONS: StaffSectionId[] = [
  'board',
  'chat',
  'quick_dispatch',
  'financials',
  'all_time',
  'referrals',
  'clients',
  'leads',
  'fbos',
  'trips',
  'quotes',
  'network',
  'radar',
]
