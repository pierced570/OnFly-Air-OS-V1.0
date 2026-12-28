/**
 * The operator form: one short public page (/onboard) an air charter operator
 * fills in on a phone. Phone numbers, insurance, and their D085 (the page of
 * an operator's FAA operations specifications that lists the aircraft, by
 * tail number, they are approved to fly). No W-9 and no banking.
 *
 * What is sent is kept "on file" as a pending form. Staff look at it in
 * Operator records and put it on an operator's record. Nothing here approves
 * anyone: an operator made from a form is a lead, and the app's insurance and
 * certificate checks still stand before any booking.
 *
 * Everything read back (from the database or from this browser) is treated as
 * untrusted: known keys only, strict types, length caps, no markup.
 *
 * Pure TypeScript. No React, no I/O.
 */

/** The public page. Staff copy this link and send it themselves. */
export const OPERATOR_FORM_PATH = '/onboard'

/** Where staff look at what came in. */
export const OPERATOR_RECORDS_PATH = '/network?tab=operators&mode=records'

// ---------------------------------------------------------------------------
// Shape
// ---------------------------------------------------------------------------

export const OPERATOR_FORM_FILE_KINDS = ['insurance', 'd085'] as const
export type OperatorFormFileKind = (typeof OPERATOR_FORM_FILE_KINDS)[number]

export const OPERATOR_FORM_FILE_LABELS: Record<OperatorFormFileKind, string> = {
  insurance: 'Insurance certificate',
  d085: 'D085',
}

export const OPERATOR_FORM_LIMITS = {
  company: 120,
  contact: 80,
  phone: 32,
  emails: 240,
  emailCount: 4,
  certificate: 40,
  carrier: 120,
  liability: 40,
  tails: 600,
  bases: 160,
  notes: 1500,
  fileName: 120,
  /** Files per document: a D085 photographed page by page still fits. */
  filesPerKind: 4,
  /** 15 MB a file. The storage bucket enforces the same. */
  fileBytes: 15 * 1024 * 1024,
} as const

/** What the form holds while it is being typed. Every box is a string. */
export type OperatorFormDraft = {
  company: string
  contact: string
  phoneDispatch: string
  phoneOwner: string
  phoneAccounting: string
  emails: string
  certificate: string
  insuranceCarrier: string
  insuranceLiability: string
  insuranceExpiry: string
  tails: string
  bases: string
  notes: string
  /** Never shown to a person. Anything in it marks the sender as a robot. */
  website: string
}

export function emptyOperatorFormDraft(): OperatorFormDraft {
  return {
    company: '',
    contact: '',
    phoneDispatch: '',
    phoneOwner: '',
    phoneAccounting: '',
    emails: '',
    certificate: '',
    insuranceCarrier: '',
    insuranceLiability: '',
    insuranceExpiry: '',
    tails: '',
    bases: '',
    notes: '',
    website: '',
  }
}

/** The checked answers, as they are stored. */
export type OperatorFormAnswers = {
  company: string
  contact: string
  phoneDispatch: string
  phoneOwner: string
  phoneAccounting: string
  emails: string[]
  certificate: string
  insuranceCarrier: string
  /** Liability exactly as the operator typed it. */
  insuranceLiability: string
  /** The same in whole US cents when it could be read; null when it could not. */
  insuranceLiabilityCents: number | null
  /** YYYY-MM-DD (a UTC date), or null. */
  insuranceExpiry: string | null
  tails: string
  bases: string
  notes: string
}

export type OperatorFormFile = {
  kind: OperatorFormFileKind
  /** Path inside the private "operator-form" bucket. */
  path: string
  /** The file's own name, cleaned, for showing to staff. */
  name: string
  type: string
  size: number
  /** False when the upload did not arrive. The operator was asked to email it. */
  arrived: boolean
  /** The file itself, only when the form was kept in this browser (no database). */
  dataUrl?: string
}

export type OperatorFormStatus = 'pending' | 'filed' | 'dismissed'

export type OperatorFormSubmission = OperatorFormAnswers & {
  id: string
  /** When it was sent, ISO in UTC. */
  sentAt: string
  files: OperatorFormFile[]
  status: OperatorFormStatus
  /** The operator record it was put on, once staff have filed it. */
  operatorId: string | null
  reviewedByName: string
  reviewedAt: string | null
}

// ---------------------------------------------------------------------------
// Cleaning
// ---------------------------------------------------------------------------

/**
 * Plain text: control characters and angle brackets removed, whitespace
 * collapsed, cut to `max`. Keeps the text inert wherever it is shown.
 */
export function cleanFormText(value: unknown, max: number, multiline = false): string {
  if (typeof value !== 'string') return ''
  let s = value.normalize('NFC')
  s = multiline
    ? s.replace(/\r\n?/g, '\n').replace(/[^\S\n]+/g, ' ').replace(/\n{3,}/g, '\n\n')
    : s.replace(/\s+/g, ' ')
  let out = ''
  for (const ch of s) {
    const code = ch.codePointAt(0)!
    if (ch === '<' || ch === '>') continue
    if (code === 0x7f || (code < 0x20 && !(multiline && ch === '\n'))) continue
    // Zero-width and direction-override characters can disguise text.
    if ((code >= 0x200b && code <= 0x200f) || (code >= 0x202a && code <= 0x202e)) continue
    if (code >= 0x2066 && code <= 0x2069) continue
    out += ch
  }
  return out.trim().slice(0, max).trim()
}

export function phoneDigits(phone: string): string {
  return String(phone ?? '').replace(/\D/g, '')
}

/** A phone number a person could dial: 10 to 15 digits and nothing odd. */
export function isDialablePhone(phone: string): boolean {
  const digits = phoneDigits(phone)
  return digits.length >= 10 && digits.length <= 15 && !/[^\d\s().+\-x]/i.test(phone)
}

const EMAIL_RE = /^[^\s@<>"',;:()[\]\\]+@[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?\.[A-Za-z]{2,}$/

export function isEmailAddress(email: string): boolean {
  return EMAIL_RE.test(email)
}

/** Emails as typed ("a@x.com, b@x.com") split into a list, lower case, no repeats. */
export function splitEmails(raw: string): string[] {
  const out: string[] = []
  for (const part of String(raw ?? '').split(/[\s,;]+/)) {
    const email = part.trim().toLowerCase()
    if (email && !out.includes(email)) out.push(email)
  }
  return out
}

/** YYYY-MM-DD for a real calendar date, else null. */
export function isoDay(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(value.trim())
  if (!m) return null
  const ms = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
  if (!Number.isFinite(ms)) return null
  const day = `${m[1]}-${m[2]}-${m[3]}`
  return new Date(ms).toISOString().slice(0, 10) === day ? day : null
}

/**
 * A liability amount as people type it ("$5,000,000", "5M", "5 million",
 * "$1.5 mil") in whole US cents. Null when it cannot be read as one amount:
 * the words are still kept as typed, so nothing is lost.
 */
export function liabilityCentsFromText(raw: string): number | null {
  const text = String(raw ?? '').trim().toLowerCase()
  if (!text) return null
  const m = /^\$?\s*(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?\s*(k|thousand|m|mm|mil|mill|million|b|billion)?\b/.exec(text)
  if (!m) return null
  // Anything left over other than a currency word means it was not one plain amount.
  const rest = text.slice(m[0].length).replace(/\b(usd|dollars?|csl|combined single limit|per occurrence|each occurrence)\b/g, '').trim()
  if (rest.replace(/[.,]/g, '')) return null
  const base = Number(`${m[1]!.replace(/,/g, '')}${m[2] ?? ''}`)
  const unit = m[3] ?? ''
  const times =
    unit === 'k' || unit === 'thousand'
      ? 1e3
      : unit === 'b' || unit === 'billion'
        ? 1e9
        : unit
          ? 1e6
          : 1
  const cents = Math.round(base * times * 100)
  if (!Number.isSafeInteger(cents) || cents <= 0 || cents > 100_000_000_000_00) return null
  return cents
}

/** Whole cents as "$5,000,000". Empty when there is none. */
export function formatLiabilityCents(cents: number | null | undefined): string {
  if (cents == null || !Number.isFinite(cents) || cents <= 0) return ''
  const whole = Math.floor(cents / 100)
  const rest = Math.round(cents - whole * 100)
  const text = whole.toLocaleString('en-US')
  return rest ? `$${text}.${String(rest).padStart(2, '0')}` : `$${text}`
}

/** Tail numbers out of a typed list ("N123AB, n456cd / N789EF"), upper case, no repeats. */
export function tailsFromText(raw: string): string[] {
  const out: string[] = []
  for (const part of String(raw ?? '').toUpperCase().split(/[^A-Z0-9-]+/)) {
    const tail = part.replace(/-/g, '')
    if (tail.length < 2 || tail.length > 7 || !/\d/.test(tail) || !/^[A-Z]/.test(tail)) continue
    if (!out.includes(tail)) out.push(tail)
  }
  return out
}

/** Airport codes out of a typed list ("KCAK, CLE and KPIT"): 3 or 4 letters or digits. */
export function airportCodesFromText(raw: string): string[] {
  const out: string[] = []
  for (const part of String(raw ?? '').split(/[^A-Za-z0-9]+/)) {
    // Only what was typed in capitals or is four characters long reads as a
    // code: "and", "the" and city names stay words.
    if (!/^[A-Z0-9]{3,4}$/.test(part) && !/^[A-Za-z][A-Za-z0-9]{3}$/.test(part)) continue
    const code = part.toUpperCase()
    if (!/[A-Z]/.test(code)) continue
    if (!out.includes(code)) out.push(code)
  }
  return out
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

export type OperatorFormErrorKey = keyof OperatorFormDraft | 'phones'
export type OperatorFormErrors = Partial<Record<OperatorFormErrorKey, string>>

export type OperatorFormResult =
  | { ok: true; value: OperatorFormAnswers }
  | { ok: false; errors: OperatorFormErrors }

/** True when the hidden box was filled in: a person never sees it, a robot fills it. */
export function isBotTrapSprung(input: unknown): boolean {
  const r = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>
  return typeof r.website === 'string' && r.website.trim() !== ''
}

const PHONE_FIELDS = ['phoneDispatch', 'phoneOwner', 'phoneAccounting'] as const
export type OperatorFormPhoneKey = (typeof PHONE_FIELDS)[number]

export const OPERATOR_FORM_PHONE_LABELS: Record<OperatorFormPhoneKey, string> = {
  phoneDispatch: '24-hour dispatch',
  phoneOwner: 'Owner or director of operations',
  phoneAccounting: 'Accounting',
}

/**
 * Check a draft and return the clean answers. Only two things are required:
 * the company name and one phone number. Everything else may be left blank.
 */
export function validateOperatorForm(input: unknown): OperatorFormResult {
  const r = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>
  const L = OPERATOR_FORM_LIMITS
  const errors: OperatorFormErrors = {}

  const company = cleanFormText(r.company, L.company)
  if (company.length < 2) errors.company = 'Enter your company name.'

  const phones = {} as Record<OperatorFormPhoneKey, string>
  for (const key of PHONE_FIELDS) {
    const phone = cleanFormText(r[key], L.phone)
    phones[key] = phone
    if (phone && !isDialablePhone(phone)) errors[key] = 'Enter this number with its area code.'
  }
  if (!PHONE_FIELDS.some((k) => phones[k])) {
    errors.phones = 'Enter at least one phone number.'
  }

  const emails = splitEmails(cleanFormText(r.emails, L.emails))
  if (emails.length > L.emailCount) {
    errors.emails = `Enter up to ${L.emailCount} email addresses.`
  } else if (emails.some((e) => !EMAIL_RE.test(e))) {
    errors.emails = 'One of these does not look like an email address.'
  }

  let insuranceExpiry: string | null = null
  if (typeof r.insuranceExpiry === 'string' && r.insuranceExpiry.trim()) {
    insuranceExpiry = isoDay(r.insuranceExpiry)
    if (!insuranceExpiry) errors.insuranceExpiry = 'Enter the expiry as a date.'
  }

  if (Object.keys(errors).length) return { ok: false, errors }

  const insuranceLiability = cleanFormText(r.insuranceLiability, L.liability)
  return {
    ok: true,
    value: {
      company,
      contact: cleanFormText(r.contact, L.contact),
      ...phones,
      emails,
      certificate: cleanFormText(r.certificate, L.certificate),
      insuranceCarrier: cleanFormText(r.insuranceCarrier, L.carrier),
      insuranceLiability,
      insuranceLiabilityCents: liabilityCentsFromText(insuranceLiability),
      insuranceExpiry,
      tails: cleanFormText(r.tails, L.tails, true),
      bases: cleanFormText(r.bases, L.bases),
      notes: cleanFormText(r.notes, L.notes, true),
    },
  }
}

// ---------------------------------------------------------------------------
// Files
// ---------------------------------------------------------------------------

/** The kinds of file the form takes, and the ending each is stored under. */
export const OPERATOR_FORM_FILE_TYPES: Record<string, string> = {
  'application/pdf': 'pdf',
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/heic': 'heic',
  'image/heif': 'heif',
}

const TYPE_BY_ENDING: Record<string, string> = {
  pdf: 'application/pdf',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  heic: 'image/heic',
  heif: 'image/heif',
}

/** What to put in a file picker's "accept". */
export const OPERATOR_FORM_FILE_ACCEPT =
  'application/pdf,image/jpeg,image/png,image/heic,image/heif,.pdf,.jpg,.jpeg,.png,.heic,.heif'

/**
 * The type a file is stored as: its own type when that is one we take,
 * otherwise read from the end of its name (some phones give a HEIC photo no
 * type at all). Null for anything else.
 */
export function operatorFormFileType(file: { name: string; type: string }): string | null {
  const type = String(file.type ?? '').trim().toLowerCase()
  if (type) return OPERATOR_FORM_FILE_TYPES[type] ? type : null
  const ending = /\.([a-z0-9]+)$/i.exec(String(file.name ?? '').trim())?.[1]?.toLowerCase() ?? ''
  return TYPE_BY_ENDING[ending] ?? null
}

/** Why a picked file cannot be sent, in plain words. Null when it can. */
export function operatorFormFileProblem(file: { name: string; type: string; size: number }): string | null {
  if (!operatorFormFileType(file)) return 'That file is not a PDF or a photo. Send a PDF, JPG, PNG or HEIC.'
  if (!Number.isFinite(file.size) || file.size <= 0) return 'That file is empty. Pick it again.'
  if (file.size > OPERATOR_FORM_LIMITS.fileBytes) return 'That file is over 15 MB. Send a smaller copy, or a photo of it.'
  return null
}

/** A file's own name, safe to show and to keep. */
export function cleanFileName(name: string): string {
  const cleaned = cleanFormText(String(name ?? '').replace(/[\\/]+/g, ' '), OPERATOR_FORM_LIMITS.fileName)
  return cleaned || 'file'
}

const ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const PATH_RE = /^([0-9a-f-]{36})\/(insurance|d085)-([1-4])\.(pdf|jpg|png|heic|heif)$/

export function isOperatorFormId(id: unknown): id is string {
  return typeof id === 'string' && ID_RE.test(id)
}

/**
 * Where one file of a form is stored: "<form id>/<kind>-<n>.<ending>". The
 * storage rules only accept names of exactly this shape.
 */
export function operatorFormFilePath(
  formId: string,
  kind: OperatorFormFileKind,
  n: number,
  type: string,
): string | null {
  const ending = OPERATOR_FORM_FILE_TYPES[type]
  if (!isOperatorFormId(formId) || !ending) return null
  if (!Number.isInteger(n) || n < 1 || n > OPERATOR_FORM_LIMITS.filesPerKind) return null
  return `${formId}/${kind}-${n}.${ending}`
}

// ---------------------------------------------------------------------------
// Insurance expiry flag
// ---------------------------------------------------------------------------

export type InsuranceExpiryState = 'none' | 'ok' | 'soon' | 'expired'

export type InsuranceExpiryFlag = {
  state: InsuranceExpiryState
  /** Whole days from today to the expiry; negative once it has passed. Null when there is no date. */
  days: number | null
  /** What to show. */
  label: string
  /** True when a person should look at this before booking. */
  flagged: boolean
}

/** How many days ahead an expiry starts to be flagged. */
export const INSURANCE_SOON_DAYS = 30

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** "2027-03-14" as "14 Mar 2027". Empty when it is not a date. */
export function formatDay(day: string | null | undefined): string {
  const iso = isoDay(day ?? null)
  if (!iso) return ''
  const [y, m, d] = iso.split('-').map(Number) as [number, number, number]
  return `${d} ${MONTHS[m - 1]} ${y}`
}

/**
 * Where an insurance expiry stands today. Flagged when it has passed or is
 * within 30 days. The operator is never hidden because of it: "flag, don't
 * exclude".
 */
export function insuranceExpiryFlag(
  expiry: string | null | undefined,
  todayIso: string,
): InsuranceExpiryFlag {
  const exp = isoDay(expiry ?? null)
  const today = isoDay(todayIso)
  if (!exp || !today) {
    return { state: 'none', days: null, label: 'No insurance expiry on file', flagged: true }
  }
  const days = Math.round((Date.parse(`${exp}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000)
  const on = formatDay(exp)
  if (days < 0) {
    return { state: 'expired', days, label: `Insurance expired ${on}`, flagged: true }
  }
  if (days <= INSURANCE_SOON_DAYS) {
    const when = days === 0 ? 'today' : days === 1 ? 'tomorrow' : `in ${days} days`
    return { state: 'soon', days, label: `Insurance expires ${when} (${on})`, flagged: true }
  }
  return { state: 'ok', days, label: `Insurance good to ${on}`, flagged: false }
}

// ---------------------------------------------------------------------------
// Stored rows
// ---------------------------------------------------------------------------

/** The row sent to the database. Only what the operator filled in: no status, no reviewer. */
export function operatorFormInsertRow(
  id: string,
  answers: OperatorFormAnswers,
  files: OperatorFormFile[],
): Record<string, unknown> {
  const orNull = (s: string) => s || null
  return {
    id,
    company_name: answers.company,
    contact_name: orNull(answers.contact),
    phone_dispatch: orNull(answers.phoneDispatch),
    phone_owner: orNull(answers.phoneOwner),
    phone_accounting: orNull(answers.phoneAccounting),
    emails: orNull(answers.emails.join(', ')),
    certificate_no: orNull(answers.certificate),
    insurance_carrier: orNull(answers.insuranceCarrier),
    insurance_liability: orNull(answers.insuranceLiability),
    insurance_liability_cents: answers.insuranceLiabilityCents,
    insurance_expires_on: answers.insuranceExpiry,
    d085_tails: orNull(answers.tails),
    home_bases: orNull(answers.bases),
    notes: orNull(answers.notes),
    files: files.map((f) => ({
      kind: f.kind,
      path: f.path,
      name: f.name,
      type: f.type,
      size: f.size,
      arrived: f.arrived,
    })),
  }
}

function record(v: unknown): Record<string, unknown> | null {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null
}

function isoInstant(v: unknown): string | null {
  if (typeof v !== 'string' || !v.trim()) return null
  const ms = Date.parse(v)
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null
}

/** One stored file entry, or null when it is not one. */
export function normalizeOperatorFormFile(raw: unknown): OperatorFormFile | null {
  const r = record(raw)
  if (!r) return null
  const path = typeof r.path === 'string' ? r.path : ''
  const m = PATH_RE.exec(path)
  if (!m) return null
  const kind = m[2] as OperatorFormFileKind
  if (r.kind !== kind) return null
  const type = typeof r.type === 'string' && OPERATOR_FORM_FILE_TYPES[r.type] ? r.type : ''
  if (!type) return null
  const size = Number(r.size)
  const dataUrl =
    typeof r.dataUrl === 'string' && r.dataUrl.startsWith(`data:${type};base64,`) ? r.dataUrl : undefined
  return {
    kind,
    path,
    name: cleanFileName(typeof r.name === 'string' ? r.name : ''),
    type,
    size: Number.isFinite(size) && size > 0 ? Math.round(size) : 0,
    arrived: r.arrived !== false,
    ...(dataUrl ? { dataUrl } : {}),
  }
}

/**
 * A stored form (a database row, or the copy kept in this browser) as the
 * app uses it. Null for anything that is not one.
 */
export function normalizeOperatorFormRow(raw: unknown): OperatorFormSubmission | null {
  const r = record(raw)
  if (!r) return null
  if (!isOperatorFormId(r.id)) return null
  const L = OPERATOR_FORM_LIMITS
  const company = cleanFormText(r.company_name, L.company)
  if (!company) return null
  const sentAt = isoInstant(r.created_at)
  if (!sentAt) return null
  const liability = cleanFormText(r.insurance_liability, L.liability)
  const centsRaw = r.insurance_liability_cents == null ? NaN : Number(r.insurance_liability_cents)
  const status: OperatorFormStatus =
    r.status === 'filed' || r.status === 'dismissed' ? r.status : 'pending'
  const files: OperatorFormFile[] = []
  if (Array.isArray(r.files)) {
    for (const item of r.files.slice(0, OPERATOR_FORM_FILE_KINDS.length * L.filesPerKind)) {
      const file = normalizeOperatorFormFile(item)
      // A file belongs to its own form: the folder in its path is the form's id.
      if (file && file.path.startsWith(`${r.id}/`)) files.push(file)
    }
  }
  return {
    id: r.id,
    sentAt,
    company,
    contact: cleanFormText(r.contact_name, L.contact),
    phoneDispatch: cleanFormText(r.phone_dispatch, L.phone),
    phoneOwner: cleanFormText(r.phone_owner, L.phone),
    phoneAccounting: cleanFormText(r.phone_accounting, L.phone),
    emails: splitEmails(cleanFormText(r.emails, L.emails)).slice(0, L.emailCount),
    certificate: cleanFormText(r.certificate_no, L.certificate),
    insuranceCarrier: cleanFormText(r.insurance_carrier, L.carrier),
    insuranceLiability: liability,
    insuranceLiabilityCents:
      Number.isSafeInteger(centsRaw) && centsRaw > 0 ? centsRaw : liabilityCentsFromText(liability),
    insuranceExpiry: isoDay(r.insurance_expires_on),
    tails: cleanFormText(r.d085_tails, L.tails, true),
    bases: cleanFormText(r.home_bases, L.bases),
    notes: cleanFormText(r.notes, L.notes, true),
    files,
    status,
    operatorId: typeof r.operator_id === 'string' && r.operator_id.trim() ? r.operator_id.trim() : null,
    reviewedByName: cleanFormText(r.reviewed_by_name, 120),
    reviewedAt: isoInstant(r.reviewed_at),
  }
}

/** Newest first. */
export function sortOperatorForms(forms: readonly OperatorFormSubmission[]): OperatorFormSubmission[] {
  return [...forms].sort((a, b) => b.sentAt.localeCompare(a.sentAt) || a.id.localeCompare(b.id))
}

export function pendingOperatorForms(forms: readonly OperatorFormSubmission[]): OperatorFormSubmission[] {
  return sortOperatorForms(forms.filter((f) => f.status === 'pending'))
}

/** The forms already put on one operator's record, newest first. */
export function operatorFormsFor(
  forms: readonly OperatorFormSubmission[],
  operatorId: string,
): OperatorFormSubmission[] {
  return sortOperatorForms(forms.filter((f) => f.status === 'filed' && f.operatorId === operatorId))
}

/** The phone numbers a form gave, with what each is for, in the form's order. */
export function operatorFormPhones(
  form: Pick<OperatorFormAnswers, OperatorFormPhoneKey>,
): Array<{ key: OperatorFormPhoneKey; label: string; phone: string }> {
  return PHONE_FIELDS.filter((k) => form[k]).map((key) => ({
    key,
    label: OPERATOR_FORM_PHONE_LABELS[key],
    phone: form[key],
  }))
}

/** A link that dials the number, or '' when it is not dialable. */
export function telHref(phone: string): string {
  const s = String(phone ?? '').trim()
  const digits = phoneDigits(s)
  if (digits.length < 7) return ''
  return `tel:${s.startsWith('+') ? '+' : ''}${digits}`
}

/** Insurance as one line: "Acme Mutual · $5,000,000 · expires 14 Mar 2027". Empty when nothing was given. */
export function operatorFormInsuranceLine(form: OperatorFormAnswers): string {
  const amount = formatLiabilityCents(form.insuranceLiabilityCents) || form.insuranceLiability
  const parts = [
    form.insuranceCarrier,
    amount,
    form.insuranceExpiry ? `expires ${formatDay(form.insuranceExpiry)}` : '',
  ].filter(Boolean)
  const line = parts.join(' · ')
  // When the expiry is all they gave, it leads the line.
  return line.startsWith('expires ') ? 'Expires ' + line.slice(8) : line
}

// ---------------------------------------------------------------------------
// Putting a form on an operator's record
// ---------------------------------------------------------------------------

export type NeedsInfo = { field: string; note: string }

/** As much of an operator record as filing needs. */
export type OperatorOnRecord = {
  id: string
  name: string
  base_icao?: string | null
  ops_email?: string | null
  certificate_no?: string | null
  contact_name?: string | null
  contact_cell?: string | null
  contact_email?: string | null
  insurance_amount_cents?: number | null
  insurance_notes?: string | null
  insurance_carrier?: string | null
  insurance_expires_on?: string | null
  needs_info?: NeedsInfo[] | null
}

export type OperatorFormContact = {
  role: 'dispatch' | 'owner' | 'accounting'
  name: string
  cell: string
  email: string | null
}

/** The step written on an operator made from a form. It is not an approval. */
export const FORM_RECEIVED_STATUS = 'form_received'

export const FORM_IS_NOT_APPROVAL =
  'This does not approve the operator. Insurance and certificate are still checked before any booking.'

export type OperatorFiling = {
  /** True when a new operator record is made; false when an existing one is filled in. */
  isNew: boolean
  /** Columns to write on the operator. Only what changes. */
  fields: {
    name?: string
    base_icao?: string
    ops_email?: string
    certificate_no?: string
    onboarding_status?: string
    insurance_carrier?: string
    insurance_expires_on?: string
    insurance_amount_cents?: number
    insurance_notes?: string
  }
  /** Phone numbers to add as contacts. Ones already on the record are left out. */
  contacts: OperatorFormContact[]
  /** The record's "check this" flags after filing: what was there plus what the form adds. */
  needsInfo: NeedsInfo[]
  /** What will be written, one plain line each, for the person to read before pressing the button. */
  changes: string[]
  /** What the form says that differs from the record and is left alone. */
  leftAlone: string[]
}

const CONTACT_ROLES: Record<OperatorFormPhoneKey, OperatorFormContact['role']> = {
  phoneDispatch: 'dispatch',
  phoneOwner: 'owner',
  phoneAccounting: 'accounting',
}

function sameText(a: string | null | undefined, b: string | null | undefined): boolean {
  return (a ?? '').trim().toLowerCase() === (b ?? '').trim().toLowerCase()
}

/**
 * What putting a form on an operator's record writes.
 *
 * A new record takes the company name, base, certificate number and email
 * from the form. An existing record keeps what staff already hold: blanks
 * are filled in, and a difference is listed under `leftAlone` instead of
 * being overwritten. Insurance is the exception, because a form is the
 * operator's newest word on it: carrier, amount and expiry are replaced, and
 * a line saying where they came from is added to the insurance notes.
 *
 * It never approves anyone. A new record is marked "form received", an
 * existing record's own step is not touched, and "check this" flags are added
 * for insurance and the D085.
 */
export function planOperatorFiling(
  form: OperatorFormSubmission,
  existing: OperatorOnRecord | null,
  opts: {
    /** Phone numbers (any format) already on the record, so they are not added twice. */
    knownPhones?: readonly string[]
    /** Turns a typed airport code into the code the app uses, or null when unknown. */
    resolveAirport?: (code: string) => string | null
  } = {},
): OperatorFiling {
  const fields: OperatorFiling['fields'] = {}
  const changes: string[] = []
  const leftAlone: string[] = []
  const isNew = !existing

  if (isNew) {
    fields.name = form.company
    fields.onboarding_status = FORM_RECEIVED_STATUS
    changes.push(`New operator record: ${form.company}`)
  } else if (!sameText(existing.name, form.company)) {
    leftAlone.push(`Name on file is ${existing.name}. The form says ${form.company}.`)
  }

  // Home base: the first airport typed that the app knows.
  const codes = airportCodesFromText(form.bases)
  const resolve = opts.resolveAirport ?? ((code: string) => (code.length === 4 ? code : null))
  const base = codes.map(resolve).find((c): c is string => Boolean(c)) ?? null
  if (base) {
    if (!existing?.base_icao) {
      fields.base_icao = base
      changes.push(`Home base: ${base}`)
    } else if (!sameText(existing.base_icao, base)) {
      leftAlone.push(`Home base on file is ${existing.base_icao}. The form says ${form.bases}.`)
    }
  }

  if (form.certificate) {
    if (!existing?.certificate_no) {
      fields.certificate_no = form.certificate
      changes.push(`Air carrier certificate number: ${form.certificate}`)
    } else if (!sameText(existing.certificate_no, form.certificate)) {
      leftAlone.push(
        `Certificate number on file is ${existing.certificate_no}. The form says ${form.certificate}.`,
      )
    }
  }

  const email = form.emails[0] ?? ''
  if (email) {
    if (!existing?.ops_email) {
      fields.ops_email = email
      changes.push(`Email: ${email}`)
    } else if (!form.emails.some((e) => sameText(e, existing.ops_email))) {
      leftAlone.push(`Email on file is ${existing.ops_email}. The form says ${form.emails.join(', ')}.`)
    }
  }

  // Insurance: the form replaces what is on file, and says so in the notes.
  const insuranceLine = operatorFormInsuranceLine(form)
  if (form.insuranceCarrier && !sameText(existing?.insurance_carrier, form.insuranceCarrier)) {
    fields.insurance_carrier = form.insuranceCarrier
    changes.push(
      `Insurance carrier: ${form.insuranceCarrier}` +
        (existing?.insurance_carrier ? ` (was ${existing.insurance_carrier})` : ''),
    )
  }
  if (form.insuranceLiabilityCents != null && existing?.insurance_amount_cents !== form.insuranceLiabilityCents) {
    fields.insurance_amount_cents = form.insuranceLiabilityCents
    const was = formatLiabilityCents(existing?.insurance_amount_cents)
    changes.push(`Insured up to: ${formatLiabilityCents(form.insuranceLiabilityCents)}` + (was ? ` (was ${was})` : ''))
  }
  if (form.insuranceExpiry && isoDay(existing?.insurance_expires_on ?? null) !== form.insuranceExpiry) {
    fields.insurance_expires_on = form.insuranceExpiry
    const was = formatDay(existing?.insurance_expires_on)
    changes.push(`Insurance expires: ${formatDay(form.insuranceExpiry)}` + (was ? ` (was ${was})` : ''))
  }
  if (insuranceLine) {
    const line = `From their form of ${formatDay(form.sentAt.slice(0, 10))}: ${insuranceLine}. As the operator typed it, not yet checked against the certificate.`
    const before = (existing?.insurance_notes ?? '').trim()
    if (!before.includes(line)) {
      fields.insurance_notes = (before ? `${before}\n${line}` : line).slice(0, 4000)
      changes.push('Insurance notes: a line saying this came from their form')
    }
  }

  // Contacts: one per phone number given, unless the record already has it.
  const known = new Set(
    [existing?.contact_cell ?? '', ...(opts.knownPhones ?? [])].map(phoneDigits).filter(Boolean),
  )
  const contacts: OperatorFormContact[] = []
  for (const { key, label, phone } of operatorFormPhones(form)) {
    const digits = phoneDigits(phone)
    if (known.has(digits)) continue
    known.add(digits)
    const first = contacts.length === 0
    contacts.push({
      role: CONTACT_ROLES[key],
      name: first && form.contact ? `${form.contact} (${label})` : label,
      cell: phone,
      email: first && email ? email : null,
    })
    changes.push(`Phone, ${label}: ${phone}`)
  }

  // "Check this" flags. Never removed here: only a person clears a flag.
  const needsInfo: NeedsInfo[] = [...(existing?.needs_info ?? [])]
  const flag = (field: string, note: string) => {
    if (!needsInfo.some((n) => n.field === field)) needsInfo.push({ field, note })
  }
  const arrived = (kind: OperatorFormFileKind) => form.files.some((f) => f.kind === kind && f.arrived)
  if (arrived('insurance')) {
    flag('insurance_check', 'Check the insurance certificate they sent against what they typed.')
  } else {
    flag('insurance_certificate', 'No insurance certificate came with their form. Ask for it.')
  }
  if (arrived('d085')) {
    flag('d085_check', 'Check the D085 they sent, and its tail numbers.')
  } else {
    flag('d085', 'No D085 came with their form. Ask for it.')
  }

  return { isNew, fields, contacts, needsInfo, changes, leftAlone }
}

// ---------------------------------------------------------------------------
// Which record does a form belong on?
// ---------------------------------------------------------------------------

const NAME_NOISE = new Set(['llc', 'inc', 'corp', 'corporation', 'co', 'company', 'ltd', 'lp', 'the', 'dba'])

/** A company name cut down to the words that tell companies apart. */
export function companyKey(name: string): string {
  return String(name ?? '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .split(' ')
    .filter((w) => w && !NAME_NOISE.has(w))
    .join(' ')
}

export type OperatorSuggestion<T> = { operator: T; why: string }

/**
 * Operator records a form may belong on, best first. A suggestion only: a
 * person picks the record, or makes a new one.
 */
export function suggestOperatorsForForm<T extends OperatorOnRecord>(
  form: OperatorFormAnswers,
  operators: readonly T[],
  limit = 3,
): Array<OperatorSuggestion<T>> {
  const key = companyKey(form.company)
  const phones = new Set(operatorFormPhones(form).map((p) => phoneDigits(p.phone)))
  const scored: Array<{ operator: T; why: string; score: number }> = []
  for (const operator of operators) {
    const theirs = companyKey(operator.name)
    let score = 0
    let why = ''
    if (key && theirs === key) {
      score = 4
      why = 'Same name'
    } else if (operator.certificate_no && form.certificate && sameText(operator.certificate_no, form.certificate)) {
      score = 4
      why = 'Same certificate number'
    } else if (operator.contact_cell && phones.has(phoneDigits(operator.contact_cell))) {
      score = 3
      why = 'Same phone number'
    } else if (
      form.emails.some((e) => sameText(e, operator.ops_email) || sameText(e, operator.contact_email))
    ) {
      score = 3
      why = 'Same email'
    } else if (key.length >= 4 && theirs.length >= 4 && (theirs.includes(key) || key.includes(theirs))) {
      score = 2
      why = 'Similar name'
    }
    if (score) scored.push({ operator, why, score })
  }
  return scored
    .sort((a, b) => b.score - a.score || a.operator.name.localeCompare(b.operator.name))
    .slice(0, limit)
    .map(({ operator, why }) => ({ operator, why }))
}

/** Tail numbers the form typed that are not among the aircraft already on the record. */
export function tailsNotOnFile(form: Pick<OperatorFormAnswers, 'tails'>, onFile: readonly string[]): string[] {
  const have = new Set(onFile.map((t) => t.toUpperCase().replace(/[^A-Z0-9]/g, '')))
  return tailsFromText(form.tails).filter((t) => !have.has(t))
}
