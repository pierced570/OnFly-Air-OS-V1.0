/**
 * The Lovable data move, end to end and without touching anything:
 * export files in → a plain-words dry-run report and SQL files out.
 *
 * Nothing here reads a disk or a database. The caller hands over file
 * text and, when it has one, a snapshot of the live database.
 */

import { matchOperators } from '../basePriority'
import { clientDirectoryNamesMatch, profilesFromClientExportCsv, type ClientImportDraft } from '../clientExportImport'
import {
  DEFAULT_OWN_CASH_LABELS,
  bundlesFromFinancialRecords,
  funderNamesFromBundles,
} from '../ledger/importLegacy'
import { normalizePo } from '../ledger/poKey'
import { detectExportKind, EXPORT_LABELS, type ExportKind } from './detect'
import { parseDispatchRecords, type DispatchParse } from './dispatch'
import { financialMatchKey, parseFinancialSheet, type FinancialsParse } from './financials'
import {
  mergeOperatorParses,
  parseApprovedOperators,
  parseBasePriority,
  type OperatorDraft,
  type OperatorParse,
} from './operators'
import { LEFTOVER_COLUMNS, LIVE_SNAPSHOT_QUERY, type LiveSnapshot } from './snapshot'
import { packSqlFiles, type SqlFile, type Statement } from './sql'
import {
  aircraftStatements,
  clientBaseNoteStatements,
  clientContactId,
  clientContactStatements,
  clientRowStatements,
  clientRuleStatements,
  contactIdentity,
  financialRecordStatements,
  ledgerItems,
  ledgerStatements,
  operatorContactStatements,
  operatorRowStatements,
  phoneKey,
  tripStatements,
  type LedgerItem,
  type LiveColumns,
} from './statements'
import { cellOf, nameKey, objectsFromRows, parseCsvRows } from './util'

export type ImportFile = { name: string; text: string }

export type ImportOptions = {
  /** Today's date in UTC, "YYYY-MM-DD". Decides which dispatch records have not flown yet. */
  today: string
  /** What the live database holds now. Without it every row counts as new. */
  snapshot?: LiveSnapshot | null
  /** "Funded by" values that mean the company's own money. */
  ownCashLabels?: string[]
  /** Largest SQL file to write, in bytes. */
  maxFileBytes?: number
}

export type Tally = {
  what: string
  table: string
  fresh: number
  change: number
  same: number
  skipped: number
  reasons: Record<string, number>
}

export type ImportPlan = {
  files: Array<{ name: string; kind: ExportKind | null; rows: number }>
  tallies: Tally[]
  /** Counts of the odd things found. */
  odd: Record<string, number>
  notMoved: string[]
  decisions: string[]
  /** The full report. Holds real names: keep it out of the repository. */
  report: string
  /** The same report with counts only. */
  summary: string
  sqlFiles: SqlFile[]
  snapshotQuery: string
  checkedAgainstLive: boolean
}

type Status = 'fresh' | 'change' | 'same'

/** The operator fields migration 0056 gives a home. On a draft each is null when the export left it blank. */
const OPERATOR_EXTRAS = LEFTOVER_COLUMNS.operators as Array<
  | 'insurance_amount_cents'
  | 'insurance_notes'
  | 'verified_address'
  | 'billing_address'
  | 'billing_email'
  | 'website'
  | 'faa_office'
  | 'best_use'
  | 'fleet_size'
>

function tally(what: string, table: string): Tally {
  return { what, table, fresh: 0, change: 0, same: 0, skipped: 0, reasons: {} }
}

function skip(t: Tally, reason: string, n = 1): void {
  if (n <= 0) return
  t.skipped += n
  t.reasons[reason] = (t.reasons[reason] ?? 0) + n
}

function tallyLine(t: Tally, checked: boolean): string {
  const parts = checked
    ? [`${t.fresh} new`, `${t.change} would change (blanks filled)`, `${t.same} already there`]
    : [`${t.fresh} to add (not checked against the live database)`]
  parts.push(`${t.skipped} skipped`)
  const why = Object.entries(t.reasons)
    .map(([reason, n]) => `${n} ${reason}`)
    .join('; ')
  return `  ${t.what} → ${t.table}: ${parts.join(', ')}${why ? ` (${why})` : ''}`
}

export function buildImportPlan(files: ImportFile[], options: ImportOptions): ImportPlan {
  const live = options.snapshot ?? null
  const checked = Boolean(live)
  const tallies: Tally[] = []
  const odd: Record<string, number> = {}
  const details: string[] = []
  const notMoved: string[] = []
  const decisions: string[] = []
  const bump = (key: string, n = 1) => {
    if (n > 0) odd[key] = (odd[key] ?? 0) + n
  }

  // --- Read every file and tell what it is by its header row.
  const read = files.map((f) => {
    const rows = parseCsvRows(f.text)
    return { name: f.name, text: f.text, rows, kind: detectExportKind(rows[0] ?? []) }
  })
  const of = (kind: ExportKind) => read.filter((f) => f.kind === kind)
  for (const f of read) {
    if (!f.kind) details.push(`${f.name}: not one of the five exports (header row not recognised) — ignored.`)
  }
  for (const kind of ['clients', 'financials', 'approved_operators', 'base_priority', 'dispatch'] as ExportKind[]) {
    if (of(kind).length > 1) {
      details.push(`${EXPORT_LABELS[kind]}: ${of(kind).length} files given. All were read; rows found in more than one count once.`)
    }
  }

  // --- What the live tables can take. Without a snapshot nobody knows, so the newer columns are left out.
  const cols: LiveColumns = {
    contact_extras: Boolean(live?.contact_extras),
    contact_notes: Boolean(live?.contact_notes),
    operator_extras: Boolean(live?.operator_extras),
    aircraft_class: Boolean(live?.aircraft_class),
  }
  const noEmailOk = Boolean(live?.contact_email_optional)
  const baseCode = (icao: string) => icao.toUpperCase().replace(/[^A-Z0-9]/g, '')
  const hasNote = (v: { notes?: string }) => Boolean((v.notes ?? '').trim())

  // --- Clients
  const noEmailReason = 'contacts with no email address'
  const nothingReason = 'contacts with no name, email or phone'
  const clientDrafts: ClientImportDraft[] = []
  const clientT = tally('clients', 'clients')
  const contactT = tally('contacts', 'client_contacts')
  const rulesT = tally('flight rules', 'client_rules')
  for (const f of of('clients')) {
    const raw = objectsFromRows(f.rows[0]!, f.rows.slice(1))
    const names = new Map<string, number>()
    for (const r of raw) {
      const type = cellOf(r, 'record_type').toUpperCase()
      const name = cellOf(r, 'client_name', 'company_name')
      if (!name) {
        skip(clientT, 'rows with no client name')
        continue
      }
      if (type === 'CLIENT') names.set(name.toLowerCase(), (names.get(name.toLowerCase()) ?? 0) + 1)
      if (type === 'CONTACT' && !cellOf(r, 'contact_email').includes('@')) {
        if (!cellOf(r, 'contact_name') && !cellOf(r, 'contact_phone')) skip(contactT, nothingReason)
        else if (!noEmailOk) skip(contactT, noEmailReason)
      }
    }
    for (const [name, n] of names) {
      if (n > 1) {
        bump('duplicate clients')
        details.push(`Client listed ${n} times: ${name}. The rows were folded into one client.`)
      }
    }
    for (const d of profilesFromClientExportCsv(f.text, { contactsWithNoEmail: noEmailOk })) {
      if (clientDrafts.some((x) => x.legacy_key === d.legacy_key)) continue
      // One contact per email address on a client, or per name where there is no email: the first one listed is kept.
      const seen = new Set<string>()
      const contacts = d.contacts.filter((c) => {
        const who = contactIdentity(c)
        if (seen.has(who)) {
          skip(contactT, 'contacts listed twice on the same client')
          return false
        }
        seen.add(who)
        return true
      })
      clientDrafts.push({ ...d, contacts })
    }
  }
  for (let i = 0; i < clientDrafts.length; i++) {
    for (let j = i + 1; j < clientDrafts.length; j++) {
      if (clientDirectoryNamesMatch(clientDrafts[i]!.name, clientDrafts[j]!.name)) {
        bump('duplicate clients')
        details.push(
          `Two clients look like the same company: ${clientDrafts[i]!.name} / ${clientDrafts[j]!.name}. Both are kept — merge them by hand if they are one.`,
        )
      }
    }
  }
  const liveClientOf = (d: ClientImportDraft) =>
    live?.clients.find((c) => c.legacy_key === d.legacy_key) ??
    live?.clients.find((c) => nameKey(c.name) === nameKey(d.name)) ??
    null
  const clientRows: ClientImportDraft[] = []
  const clientRules: ClientImportDraft[] = []
  const clientContacts: ClientImportDraft[] = []
  // Clients whose bases may need a note filled in where the client is already there.
  const clientBaseNotes: ClientImportDraft[] = []
  // Base notes that have no base to sit on: the new app's own base list for that client does not hold the base.
  let baseNotesNoBase = 0
  for (const d of clientDrafts) {
    const hit = liveClientOf(d)
    const notedBases = (d.profile.bases ?? []).filter(hasNote)
    if (!hit) {
      clientT.fresh += 1
      contactT.fresh += d.contacts.length
      rulesT.fresh += 1
      clientRows.push(d)
      clientRules.push(d)
      if (d.contacts.length) clientContacts.push(d)
      // Not checked against live: the client may be there with its own base list, so let the SQL look.
      if (!live && notedBases.length) clientBaseNotes.push(d)
      const soft = live?.clients.find((c) => clientDirectoryNamesMatch(c.name, d.name))
      if (soft) {
        bump('duplicate clients')
        details.push(`${d.name} may already be in the new app as ${soft.name}. It would be added as a second client.`)
      }
      continue
    }
    // The new app's own base list for a client is kept whole. A note can only land on a base already in it.
    let fillsBaseNote = false
    if (notedBases.length && hit.profile_keys.includes('bases')) {
      const liveBases = hit.bases
      if (!liveBases) {
        // An older snapshot does not list the bases: let the SQL look.
        clientBaseNotes.push(d)
      } else {
        const takes = notedBases.filter((b) => liveBases.some((x) => x.icao === baseCode(b.icao) && x.blank_note))
        baseNotesNoBase += notedBases.filter((b) => !liveBases.some((x) => x.icao === baseCode(b.icao))).length
        if (takes.length) {
          fillsBaseNote = true
          clientBaseNotes.push({ ...d, profile: { ...d.profile, bases: takes } })
        }
      }
    }
    const fills =
      (d.pay_terms && hit.blank.includes('billing_terms')) ||
      (d.notes && hit.blank.includes('notes')) ||
      (d.invoice_email && hit.blank.includes('invoice_email')) ||
      (d.po_prefix && hit.blank.includes('po_prefix')) ||
      Object.entries(d.profile).some(([k, v]) => v !== undefined && !hit.profile_keys.includes(k))
    clientT[fills || fillsBaseNote ? 'change' : 'same'] += 1
    if (fills) clientRows.push(d)
    if (live!.client_rules.includes(hit.id)) rulesT.same += 1
    else {
      rulesT.fresh += 1
      clientRules.push(d)
    }
    const theirs = live!.client_contacts.filter((cc) => cc.client_id === hit.id)
    const keep = d.contacts.filter((c) => {
      const id8 = clientContactId(d.legacy_key, contactIdentity(c)).slice(0, 8)
      const email = c.email.trim().toLowerCase()
      // The same person: the contact this import made, the same email, or, with no email, the same name.
      const there =
        theirs.find((cc) => cc.id8 === id8) ??
        (email
          ? theirs.find((cc) => cc.email === email)
          : theirs.find((cc) => cc.name_key !== '' && cc.name_key === nameKey(c.name)))
      const ours = there?.id8 === id8
      const fillsOwn = ours && ((c.name && there!.blank.includes('name')) || (c.cell && there!.blank.includes('cell')))
      const fillsNote = cols.contact_notes && hasNote(c) && there?.blank.includes('notes')
      const status: Status = !there ? 'fresh' : fillsOwn || fillsNote ? 'change' : 'same'
      contactT[status] += 1
      return status !== 'same'
    })
    if (keep.length) clientContacts.push({ ...d, contacts: keep })
  }
  if (of('clients').length) tallies.push(clientT, contactT, rulesT)
  const contactNotesLeft = cols.contact_notes ? 0 : clientDrafts.reduce((n, d) => n + d.contacts.filter(hasNote).length, 0)
  const noEmailCarried = clientDrafts.reduce((n, d) => n + d.contacts.filter((c) => !c.email.trim()).length, 0)

  // --- Operators (approved list first, so its values win)
  const operatorParses: OperatorParse[] = [
    ...of('approved_operators').map((f) => parseApprovedOperators(f.rows)),
    ...of('base_priority').map((f) => parseBasePriority(f.rows)),
  ]
  const operators: OperatorDraft[] = mergeOperatorParses(operatorParses)
  for (const p of operatorParses) details.push(...p.flags)
  const opT = tally('operators', 'operators')
  const opContactT = tally('operator phone lines and people', 'operator_contacts')
  const aircraftT = tally('aircraft', 'aircraft')
  const operatorRows: OperatorDraft[] = []
  const operatorContacts: OperatorDraft[] = []
  const operatorAircraft: OperatorDraft[] = []
  // A tail belongs to one operator: the first one in the export to list it.
  const tailOwner = new Map<string, string>()
  for (const d of operators) {
    const hit = live?.operators.find((o) => nameKey(o.name) === d.key) ?? null
    if (!hit) {
      opT.fresh += 1
      operatorRows.push(d)
      const soft = live ? matchOperators(d.name, live.operators, 1)[0] : undefined
      if (soft && soft.score >= 85) {
        bump('operators that may already be in the app under another spelling')
        details.push(`${d.name} may already be in the new app as ${soft.name}. It would be added as a second operator.`)
      }
    } else {
      const fills =
        (d.base_icao && hit.blank.includes('base_icao')) ||
        (d.region && hit.blank.includes('region')) ||
        (d.certificate_no && hit.blank.includes('certificate_no')) ||
        (d.notes && hit.blank.includes('notes')) ||
        (d.ops_email && hit.blank.includes('ops_email')) ||
        (d.usefulness != null && hit.blank.includes('usefulness')) ||
        (cols.operator_extras && OPERATOR_EXTRAS.some((c) => d[c] != null && hit.blank.includes(c))) ||
        Object.entries(d.capabilities).some(([k, v]) => v !== undefined && !hit.cap_keys.includes(k))
      opT[fills ? 'change' : 'same'] += 1
      if (fills) operatorRows.push(d)
    }
    const contacts = d.contacts.filter((c) => {
      const cell = phoneKey(c.cell)
      const there = Boolean(
        hit &&
          live!.operator_contacts.some(
            (oc) =>
              oc.operator_id === hit.id &&
              ((cell && oc.cell === cell) || (c.email && oc.email === c.email.toLowerCase())),
          ),
      )
      opContactT[there ? 'same' : 'fresh'] += 1
      return !there
    })
    if (contacts.length) operatorContacts.push({ ...d, contacts })
    const aircraft = d.aircraft.filter((a) => {
      const owner = tailOwner.get(a.tail)
      if (owner === d.key) return false
      if (owner) {
        skip(aircraftT, 'tails listed under two operators in the export (kept under the first)')
        details.push(`Tail ${a.tail} is listed under two operators. It is kept under the first; ${d.name} does not get it.`)
        return false
      }
      tailOwner.set(a.tail, d.key)
      if (live?.aircraft.some((x) => x.tail === a.tail && x.operator_id !== hit?.id)) {
        skip(aircraftT, 'tails already listed under another operator')
        return false
      }
      const there = hit ? live!.aircraft.find((x) => x.tail === a.tail && x.operator_id === hit.id) : undefined
      const status: Status = !there
        ? 'fresh'
        : (a.type_name && there.blank.includes('type_name')) ||
            (a.category && there.blank.includes('category')) ||
            (a.base_icao && there.blank.includes('base_icao')) ||
            (cols.aircraft_class && a.aircraft_class && there.blank.includes('aircraft_class')) ||
            (a.seats != null && there.blank.includes('seats')) ||
            (a.range_nm != null && there.blank.includes('range_nm')) ||
            (a.max_payload_lbs != null && there.blank.includes('max_payload_lbs'))
          ? 'change'
          : 'same'
      aircraftT[status] += 1
      return status !== 'same'
    })
    if (aircraft.length) operatorAircraft.push({ ...d, aircraft })
  }
  if (operatorParses.length) tallies.push(opT, opContactT, aircraftT)
  const operatorExtrasLeft = cols.operator_extras ? 0 : operators.filter((d) => OPERATOR_EXTRAS.some((c) => d[c] != null)).length
  const aircraftClassLeft = cols.aircraft_class
    ? 0
    : operators.reduce((n, d) => n + d.aircraft.filter((a) => a.aircraft_class).length, 0)

  // --- Dispatch records → trips
  const dispatch: DispatchParse[] = of('dispatch').map((f) =>
    parseDispatchRecords(objectsFromRows(f.rows[0]!, f.rows.slice(1)), options.today),
  )
  const trips = dispatch.flatMap((d) => d.trips).filter((t, i, all) => all.findIndex((x) => x.id === t.id) === i)
  const tripT = tally('dispatch records', 'trips')
  for (const d of dispatch) {
    details.push(...d.flags)
    skip(tripT, 'empty rows', d.skipped.length)
    skip(tripT, 'rows that repeat a trip already in the file', d.counts.same_po_twice)
    bump('dispatch rows with no PO', d.counts.no_po)
    bump('dispatch dates that do not parse', d.counts.bad_dates)
  }
  bump('trips with two operators', trips.filter((t) => t.operator_names.length > 1).length)
  const knownOperator = (name: string) =>
    operators.some((o) => o.key === nameKey(name)) ||
    Boolean(live?.operators.some((o) => nameKey(o.name) === nameKey(name)))
  const tripRows = trips.filter((t) => {
    bump(
      'trip operators that cannot be linked (not in the operators list)',
      t.operator_names.slice(0, 2).filter((n) => !knownOperator(n)).length,
    )
    const po = (t.po_number ?? '').trim().toUpperCase()
    if (live?.trips.lovable_keys.includes(t.key)) {
      tripT.same += 1
      return false
    }
    if (po && live?.trips.pos.includes(po)) {
      skip(tripT, 'trips already in the new app under the same PO')
      return false
    }
    tripT.fresh += 1
    return true
  })
  if (dispatch.length) {
    tallies.push(tripT)
    const states = Object.entries(
      trips.reduce<Record<string, number>>((acc, t) => ({ ...acc, [t.state]: (acc[t.state] ?? 0) + 1 }), {}),
    )
      .map(([s, n]) => `${n} ${s}`)
      .join(', ')
    details.push(`Dispatch records by the state they land in: ${states || 'none'}.`)
  }
  const clientKeyFor = (clientName: string): string | null =>
    clientDrafts.find((d) => clientDirectoryNamesMatch(d.name, clientName))?.legacy_key ?? null

  // --- Financials sheet → financial records and the trip ledger
  const sheets: FinancialsParse[] = of('financials').map((f) =>
    parseFinancialSheet(objectsFromRows(f.rows[0]!, f.rows.slice(1))),
  )
  const sheetRecords = sheets
    .flatMap((s) => s.records)
    .filter((r, i, all) => all.findIndex((x) => x.record.id === r.record.id) === i)
  const finT = tally('sheet rows', 'financial_records')
  const ledgerT = tally('sheet rows', 'ledger_trips (+ assignments, invoices, funding, events, referrals)')
  let financialRows = sheetRecords
  let ledgerRows: LedgerItem[] = []
  let funderNames: string[] = []
  for (const s of sheets) {
    details.push(...s.flags)
    skip(finT, 'empty rows', s.skipped.length)
    bump('sheet rows with no PO', s.counts.no_po)
    bump('sheet dates that do not parse', s.counts.bad_dates)
    bump('sheet rows that repeat another row (same PO and date)', s.counts.repeated_rows)
  }
  if (sheets.length) {
    bump('trips with two operators', sheetRecords.filter((r) => r.two_operators).length)
    const bundles = bundlesFromFinancialRecords(
      sheetRecords.map((r) => r.record),
      { own_cash_labels: options.ownCashLabels?.length ? options.ownCashLabels : DEFAULT_OWN_CASH_LABELS },
    )
    funderNames = funderNamesFromBundles(bundles)
    bump('POs used by more than one trip', bundles.filter((b) => b.trip.po_collision).length)

    // A PO stored under another date is the same row with its date corrected, not a new trip.
    const otherDate = 'sheet rows already here under the same PO but another flight date (left as they are)'
    financialRows = sheetRecords.filter((r) => {
      const exact = (live?.financial_keys[financialMatchKey(r.match)] ?? 0) >= r.occurrence
      const moved = !exact && r.po_once && (live?.financial_pos[r.match.po] ?? 0) > 0
      if (moved) bump(otherDate)
      finT[exact || moved ? 'same' : 'fresh'] += 1
      return !exact && !moved
    })

    // POs the ledger already holds once, which a new trip may not reuse.
    const livePos = new Map<string, number>()
    for (const [written, n] of Object.entries(live?.ledger_pos ?? {})) {
      const po = normalizePo(written).key
      if (po) livePos.set(po, (livePos.get(po) ?? 0) + n)
    }
    ledgerRows = ledgerItems(bundles).filter(({ bundle, key, occurrence, po, po_once }) => {
      if ((live?.ledger_keys[key] ?? 0) >= occurrence || (po_once && (live?.ledger_pos[po] ?? 0) > 0)) {
        ledgerT.same += 1
        return false
      }
      if (bundle.trip.po_key && !bundle.trip.po_collision && livePos.get(bundle.trip.po_key) === 1) {
        skip(ledgerT, 'POs already in the ledger under another trip')
        return false
      }
      ledgerT.fresh += 1
      return true
    })
    tallies.push(finT, ledgerT)
  }

  // --- SQL files, in the order they must run. With a snapshot they carry only what is new or would change.
  const maxFileBytes = options.maxFileBytes && options.maxFileBytes > 0 ? options.maxFileBytes : 900_000
  const size = Math.max(4_000, Math.floor((maxFileBytes - 1_000) / 2))
  const groups: Array<{ label: string; statements: Statement[] }> = [
    {
      label: 'clients',
      statements: [
        ...clientRowStatements(clientRows, size),
        ...clientBaseNoteStatements(clientBaseNotes, size),
        ...clientRuleStatements(clientRules, size),
        ...clientContactStatements(clientContacts, cols, size),
      ],
    },
    {
      label: 'operators',
      statements: [
        ...operatorRowStatements(operatorRows, cols, size),
        ...operatorContactStatements(operatorContacts, size),
        ...aircraftStatements(operatorAircraft, cols, size),
      ],
    },
    { label: 'trips', statements: tripStatements(tripRows, clientKeyFor, size) },
    { label: 'financial records', statements: financialRecordStatements(financialRows, size) },
    { label: 'ledger', statements: ledgerStatements(ledgerRows, funderNames, size) },
  ]
  const sqlFiles = packSqlFiles(groups, maxFileBytes)

  // --- Not moved, and why
  // Why something the import can carry is not being carried this time.
  const UPDATE_0056 = 'database update 0056 (supabase/migrations/0056_lovable_leftovers.sql)'
  const OLD_QUERY = 'Run 00-live-snapshot-query.sql again and pass the new answer with --live.'
  const noHome = (table: string, home: 'a column' | 'columns', what: 'it' | 'them'): string =>
    !checked
      ? `Written only when a snapshot shows the live ${table} table has ${home} for ${what}.`
      : !live!.columns_checked
        ? `The snapshot was saved with an older query that does not say whether the live ${table} table has ${home} for ${what}. ${OLD_QUERY}`
        : `The live ${table} table has no ${home.replace('a ', '')} for ${what} yet: ${UPDATE_0056} has not been applied there.`
  const inFiles = (n: number) => (n ? ` (${n} in these files)` : '')
  if (of('clients').length) {
    notMoved.push(
      'Clients: the base diagram pictures themselves (only their links are kept, and those links point at Lovable).',
    )
    if (!cols.contact_notes) {
      notMoved.push(`Clients: the notes typed on a contact${inFiles(contactNotesLeft)}. ${noHome('contacts', 'a column', 'them')}`)
    }
    if (!noEmailOk) {
      notMoved.push(
        `Clients: contacts with no email address${inFiles(contactT.reasons[noEmailReason] ?? 0)}. ` +
          (!checked
            ? 'Carried only when a snapshot shows the live contacts table takes a contact with no email.'
            : !live!.columns_checked
              ? `The snapshot was saved with an older query that does not say whether the live contacts table takes a contact with no email. ${OLD_QUERY}`
              : 'The live contacts table does not take a contact with no email address.'),
      )
    }
    if (contactT.reasons[nothingReason]) {
      notMoved.push(
        `Clients: ${contactT.reasons[nothingReason]} contacts with no name, email or phone. There is nothing to tell them by.`,
      )
    }
    if (baseNotesNoBase) {
      notMoved.push(
        `Clients: ${baseNotesNoBase} base notes for a base the new app does not list on that client. The client's base list in the new app is kept as it is, so the note has no base to sit on.`,
      )
    }
    if (!cols.contact_extras) {
      notMoved.push(
        'Clients: whether a contact is a person or a shared mailbox, the contact\'s job title, and which bases a mailbox gets ETA emails for. ' +
          (checked
            ? 'The live contacts table has no columns for them (migration 0035 is not applied there).'
            : 'They are written only when a snapshot shows the live contacts table has columns for them.'),
      )
    }
  }
  if (operatorParses.length) {
    if (!cols.operator_extras) {
      notMoved.push(
        `Operators: insurance amount and notes, addresses, billing email, website, FAA office, "best use" and fleet size${operatorExtrasLeft ? ` (${operatorExtrasLeft} operators in these files have some of them)` : ''}. ${noHome('operators', 'columns', 'them')}`,
      )
    }
    if (!cols.aircraft_class) {
      notMoved.push(`Operators: the class of each aircraft${inFiles(aircraftClassLeft)}. ${noHome('aircraft', 'a column', 'it')}`)
    }
    notMoved.push(
      'Operators: Lovable\'s approval tier and status are kept as a note on the operator, not copied into the new app\'s own approval step — a name on this list still needs insurance and certificate checked here before a booking.',
    )
    const bases = operatorParses.reduce((s, p) => s + p.bases, 0)
    const calls = operatorParses.reduce((s, p) => s + p.callOrderRows, 0)
    if (bases) {
      notMoved.push(
        `Call order: ${bases} base lists with ${calls} "who to call first" rows. The operators in them are moved; the order is not, because the new app keeps call lists in a bundled file and in each browser, not in the database.`,
      )
    }
    notMoved.push(
      'Finder marks: the operator finder\'s "we call them" status, notes and phones live in a bundled file and in each browser, not in the database, so this import neither changes them nor can it set them.',
    )
  }
  if (dispatch.length) {
    notMoved.push(
      'Dispatch records: invoice amount, payment amount, margin, vendor payment, payment type and due date. Money stays off the trip row; it reaches the ledger with the financials sheet.',
      'Dispatch records: operator names are not written on the trip. Operators are linked by id, and one that is not in the operators list cannot be linked.',
    )
  }
  if (sheets.length || of('missing_bills').length) {
    notMoved.push(
      'Financials sheet: the worked-out columns (total operator cost, return on money put in, sent to the funder\'s bank, owed to OnFly, profit per trip and to date, profit paid out) — the ledger works these out itself — and the referral type.',
      'Financials zip: the operator bill files and the missing-bills list. Bills are attached in the ledger one trip at a time.',
    )
  }

  // --- Decisions for the owner
  if (clientDrafts.length || operators.length) {
    decisions.push(
      'Where the new app and Lovable both hold a value (a client\'s terms, an operator\'s notes), the new app\'s value is kept. Say so if Lovable should win for clients.',
    )
  }
  if (noEmailCarried) {
    decisions.push(
      `${noEmailCarried} contacts have no email address. Each is told apart by its name: one per name on a client, and none is added where the client already has a contact of that name. Say so if two people on one client share a name.`,
    )
  }
  if (dispatch.length) {
    decisions.push(
      'Dispatch states: "Payment Amt" is read as what the client has paid. Not flown yet → booked; flown, no invoice → delivered; invoiced → invoiced; invoiced, client paid in full and operator paid → closed. Closed trips do not show on the active desk.',
      'Open dispatch records carry no ledger row from this import. Say so if each should get one now rather than when it shows up on the financials sheet.',
    )
  }
  if (sheets.length) {
    decisions.push(
      'Sheet rows the new app already holds are left as they are, in the old Financials table and in the ledger, even where Lovable\'s copy changed since (a trip marked paid later, say). Say so if Lovable should win for money rows.',
    )
  }

  // --- The report
  const head = [
    'Lovable data move — dry run. Nothing was written anywhere but this folder.',
    checked
      ? `Checked against the live database as it stood at ${live!.taken_at ?? 'the time of the snapshot'}. The SQL carries only what is new or would change.`
      : 'Not checked against the live database, so the SQL carries every row (the database still skips what it already holds). Run 00-live-snapshot-query.sql, save the answer, and pass it with --live to see what is already there and to get much smaller SQL.',
    '',
    'Files',
    ...read.map((f) => `  ${f.name}: ${f.kind ? EXPORT_LABELS[f.kind] : 'not recognised'}, ${Math.max(0, f.rows.length - 1)} rows`),
    '',
    'What would happen',
    ...(tallies.length ? tallies.map((t) => tallyLine(t, checked)) : ['  Nothing to load.']),
    '',
    'Odd things found',
    ...(Object.keys(odd).length ? Object.entries(odd).map(([k, n]) => `  ${n} ${k}`) : ['  None.']),
  ]
  const tail = [
    '',
    'Not moved, and why',
    ...(notMoved.length ? notMoved.map((l) => `  - ${l}`) : ['  Nothing left behind.']),
    '',
    'For the owner to decide',
    ...(decisions.length ? decisions.map((l) => `  - ${l}`) : ['  Nothing.']),
    '',
    'SQL files (run in name order; each statement also stands on its own)',
    ...(sqlFiles.length
      ? sqlFiles.map((f) => `  ${f.name}: ${f.statements} statements, ${Math.ceil(f.bytes / 1024)} KB`)
      : ['  None: there is nothing to write.']),
    '',
  ]
  const summary = [...head, ...tail].join('\n')
  const report = [...head, '', 'Details', ...(details.length ? details.map((l) => `  - ${l}`) : ['  None.']), ...tail].join('\n')

  return {
    files: read.map((f) => ({ name: f.name, kind: f.kind, rows: Math.max(0, f.rows.length - 1) })),
    tallies,
    odd,
    notMoved,
    decisions,
    report,
    summary,
    sqlFiles,
    snapshotQuery: LIVE_SNAPSHOT_QUERY,
    checkedAgainstLive: checked,
  }
}
