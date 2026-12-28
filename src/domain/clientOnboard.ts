/**
 * Aircraft restrictions a client can have on file, and the hard filters they
 * become. Set by the desk on the client's record; the public client form
 * (clientForm.ts) does not ask for them.
 * No React / Supabase.
 */

/**
 * Opt-out aircraft restrictions (everything allowed unless checked).
 * Maps into client_rules hard filters unless exceptions are allowed.
 */
export type MissionAircraftPolicy = {
  /** No single-engine aircraft → multi_engine_only */
  no_single_engine: boolean
  /** No single-engine pistons; SE turboprops OK → single_engine_turboprop_only */
  no_single_engine_pistons: boolean
  dual_pilot_required: boolean
  other_restriction: boolean
  other_notes: string
}

export function emptyMissionAircraftPolicy(): MissionAircraftPolicy {
  return {
    no_single_engine: false,
    no_single_engine_pistons: false,
    dual_pilot_required: false,
    other_restriction: false,
    other_notes: '',
  }
}

/**
 * Normalize stored / legacy policy shapes into the restriction model.
 * Legacy used opt-in flags (single_engine_ok, multi_engine_only, …).
 */
export function normalizeMissionPolicy(
  raw: Partial<MissionAircraftPolicy> & {
    dual_pilot_only?: boolean
    multi_engine_only?: boolean
    single_engine_ok?: boolean
    single_engine_turboprop_ok?: boolean
    exceptions_with_permission?: boolean
  } | null | undefined,
): MissionAircraftPolicy {
  const empty = emptyMissionAircraftPolicy()
  if (!raw) return empty
  if (
    'no_single_engine' in raw ||
    'no_single_engine_pistons' in raw ||
    'dual_pilot_required' in raw ||
    'other_restriction' in raw
  ) {
    return {
      no_single_engine: Boolean(raw.no_single_engine),
      no_single_engine_pistons: Boolean(raw.no_single_engine_pistons),
      dual_pilot_required: Boolean(raw.dual_pilot_required),
      other_restriction: Boolean(raw.other_restriction),
      other_notes: String(raw.other_notes ?? '').trim(),
    }
  }
  // Legacy opt-in → restriction opt-out
  const multi = Boolean(raw.multi_engine_only)
  const seOk = Boolean(raw.single_engine_ok)
  const seTurboOk = Boolean(raw.single_engine_turboprop_ok)
  return {
    no_single_engine: multi,
    no_single_engine_pistons: !multi && seTurboOk && !seOk,
    dual_pilot_required: Boolean(raw.dual_pilot_only ?? raw.dual_pilot_required),
    other_restriction: false,
    other_notes: '',
  }
}

/**
 * Hard filters from a restriction column.
 * "No single-engine" wins over "no SE pistons".
 */
export function hardFiltersFromPolicy(p: MissionAircraftPolicy): {
  dual_pilot_required: boolean
  multi_engine_only: boolean
  single_engine_turboprop_only: boolean
} {
  const policy = normalizeMissionPolicy(p)
  const multi = policy.no_single_engine
  return {
    dual_pilot_required: policy.dual_pilot_required,
    multi_engine_only: multi,
    single_engine_turboprop_only: !multi && policy.no_single_engine_pistons,
  }
}
