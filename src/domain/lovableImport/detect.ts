/**
 * Which Lovable export a file is, told by its header row — never by its name.
 */

export type ExportKind =
  | 'clients'
  | 'financials'
  | 'approved_operators'
  | 'base_priority'
  | 'dispatch'
  /** The "missing bills" list that rides along in the financials zip. Read, never loaded. */
  | 'missing_bills'

export const EXPORT_LABELS: Record<ExportKind, string> = {
  clients: 'Clients export',
  financials: 'Financials sheet',
  approved_operators: 'Approved operators',
  base_priority: 'Common bases and call order',
  dispatch: 'Dispatch records',
  missing_bills: 'Missing bills list',
}

export function detectExportKind(header: string[]): ExportKind | null {
  const cells = new Set(header.map((h) => h.trim().toLowerCase()).filter(Boolean))
  const has = (...names: string[]) => names.every((n) => cells.has(n.toLowerCase()))
  if (has('record_type', 'client_name', 'contact_email')) return 'clients'
  if (has('Issue', 'Operator (company that flew it)')) return 'missing_bills'
  if (has('Client Invoiced', 'Operator Paid', 'PO')) return 'financials'
  if (has('Base ICAO', 'Call Order', 'Company')) return 'base_priority'
  if (has('Company', 'Certificate #', 'Onboarding Status')) return 'approved_operators'
  if (has('PO #', 'Vendor', 'Departure', 'Arrival')) return 'dispatch'
  return null
}
