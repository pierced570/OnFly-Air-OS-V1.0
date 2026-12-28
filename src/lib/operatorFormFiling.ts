/**
 * Putting an operator form on an operator's record: a new record, or an
 * existing one. What gets written is decided by planOperatorFiling() in
 * src/domain/operatorForm.ts; this file only carries it out.
 *
 * It never approves anyone. A new record is marked "form received", "check
 * this" flags are added for the insurance certificate and the D085, and no
 * aircraft are added: the app's own checks still stand before any booking.
 *
 * A form in the shared list is filed in the database, or not at all, so the
 * team never sees a form marked filed on a record only one browser holds. A
 * form kept in this browser (no database on this build) is filed in this
 * browser.
 */

import {
  planOperatorFiling,
  type OperatorFiling,
  type OperatorFormSubmission,
} from '@/domain/operatorForm'
import { lookupAirport } from '@/domain/airports'
import { saveLocalOperator, saveLocalOperatorPatch } from '@/lib/localOperators'
import { getCachedNetwork, patchCachedOperator, upsertCachedOperator } from '@/lib/networkData'
import { getOperatorForms, setOperatorFormStatus } from '@/lib/operatorFormStore'
import type { OperatorRow } from '@/lib/types'

export type FilingTarget = { kind: 'new' } | { kind: 'existing'; operatorId: string }

export type FilingResult =
  | {
      ok: true
      operatorId: string
      operatorName: string
      where: 'database' | 'browser'
      /** Something that did not go through and needs a person to finish. */
      note?: string
    }
  | { ok: false; message: string }

function resolveAirport(code: string): string | null {
  return lookupAirport(code)?.icao ?? null
}

function newId(): string {
  return crypto.randomUUID()
}

/** What filing this form on this record would write. For showing before the button is pressed. */
export function previewOperatorFiling(form: OperatorFormSubmission, target: FilingTarget): OperatorFiling {
  const existing =
    target.kind === 'existing'
      ? (getCachedNetwork()?.operators.find((o) => o.id === target.operatorId) ?? null)
      : null
  return planOperatorFiling(form, existing, { resolveAirport })
}

/** The fields of a plan as they sit on an operator row in the app. */
function rowPatch(plan: OperatorFiling): Partial<OperatorRow> {
  const { onboarding_status: _step, name: _name, ...rest } = plan.fields
  const first = plan.contacts[0]
  return {
    ...rest,
    needs_info: plan.needsInfo,
    ...(first ? { contact_name: first.name, contact_cell: first.cell, contact_email: first.email } : {}),
  }
}

export async function fileOperatorForm(
  form: OperatorFormSubmission,
  target: FilingTarget,
): Promise<FilingResult> {
  const net = getCachedNetwork()
  const existing =
    target.kind === 'existing' ? (net?.operators.find((o) => o.id === target.operatorId) ?? null) : null
  if (target.kind === 'existing' && !existing) {
    return { ok: false, message: 'That operator record could not be found. Reload and try again.' }
  }
  const local = getOperatorForms().localIds.has(form.id)

  if (local) {
    const plan = planOperatorFiling(form, existing, { resolveAirport })
    let operatorId: string
    let operatorName: string
    if (existing) {
      operatorId = existing.id
      operatorName = existing.name
      const patch = rowPatch(plan)
      // An existing record keeps its own first contact.
      if (existing.contact_cell) {
        delete patch.contact_name
        delete patch.contact_cell
        delete patch.contact_email
      }
      saveLocalOperatorPatch(operatorId, patch)
      patchCachedOperator(operatorId, patch)
    } else {
      const taken = net?.operators.find((o) => o.name.trim().toLowerCase() === form.company.trim().toLowerCase())
      if (taken) {
        return {
          ok: false,
          message: `${taken.name} is already on file. Add the form to that record instead.`,
        }
      }
      operatorId = newId()
      operatorName = form.company
      const op: OperatorRow = {
        id: operatorId,
        name: form.company,
        base_icao: null,
        aircraft_count: 0,
        needs_info: [],
        ...rowPatch(plan),
      }
      saveLocalOperator(op)
      upsertCachedOperator(op)
    }
    const marked = await setOperatorFormStatus(form.id, 'filed', operatorId)
    if (!marked) return { ok: false, message: 'The form could not be marked as filed in this browser.' }
    return { ok: true, operatorId, operatorName, where: 'browser' }
  }

  // A form from the shared list: the record is written in the database.
  const db = await import('@/lib/db/operatorFormDb')
  const knownPhones = existing ? await db.fetchOperatorContactPhones(existing.id) : []
  const plan = planOperatorFiling(form, existing, { resolveAirport, knownPhones })
  let operatorId: string
  let operatorName: string

  if (existing) {
    operatorId = existing.id
    operatorName = existing.name
    const saved = await db.updateOperatorRecord(operatorId, { ...plan.fields, needs_info: plan.needsInfo })
    if (!saved) {
      return { ok: false, message: 'The operator record could not be saved. Nothing was changed. Try again.' }
    }
  } else {
    operatorId = newId()
    operatorName = form.company
    const made = await db.insertOperatorRecord({ id: operatorId, ...plan.fields, needs_info: plan.needsInfo })
    if (made === 'name_taken') {
      return {
        ok: false,
        message: `An operator called ${form.company} is already on file. Add the form to that record instead.`,
      }
    }
    if (made !== 'ok') {
      return { ok: false, message: 'The new operator record could not be saved. Nothing was changed. Try again.' }
    }
  }

  const contactsSaved = await db.insertOperatorContacts(
    plan.contacts.map((c) => ({ operator_id: operatorId, name: c.name, role: c.role, cell: c.cell, email: c.email })),
  )

  // Show it straight away, without waiting for the next full load.
  const patch = rowPatch(plan)
  if (existing) {
    if (existing.contact_cell || !contactsSaved) {
      delete patch.contact_name
      delete patch.contact_cell
      delete patch.contact_email
    }
    patchCachedOperator(operatorId, patch)
  } else {
    if (!contactsSaved) {
      delete patch.contact_name
      delete patch.contact_cell
      delete patch.contact_email
    }
    upsertCachedOperator({
      id: operatorId,
      name: form.company,
      base_icao: null,
      aircraft_count: 0,
      needs_info: [],
      ...patch,
    })
  }

  const marked = await setOperatorFormStatus(form.id, 'filed', operatorId)
  if (!marked) {
    return {
      ok: false,
      message: `${operatorName} was saved, but the form could not be marked as filed. Press the button again.`,
    }
  }
  return {
    ok: true,
    operatorId,
    operatorName,
    where: 'database',
    ...(contactsSaved ? {} : { note: 'The phone numbers did not save. Add them on the record.' }),
  }
}
