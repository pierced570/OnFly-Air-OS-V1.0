/**
 * Types whose every version sits on the same side of the 6,000 lb tax line,
 * for when the aircraft and type tables have no weight. The figure is the
 * lightest version's maximum takeoff weight, so it is only ever used to answer
 * "over the line or not".
 *
 * A type with versions on both sides, or a name that could mean two aircraft
 * ("DA-20" is a Falcon or a trainer), is left out on purpose: the sheet then
 * asks a person.
 */

const FAMILIES: Array<[RegExp, number]> = [
  // Over 6,000 lb
  [/\bKING AIR B?3[05]0\b|\bBE?3[05]0\b|\bBE30\b/, 14_000],
  [/\bKING AIR (?:A|B)?100\b|\bBE10\b/, 10_600],
  [/\bMU ?2\b/, 8_900],
  [/\bCH(?:E|)Y(?:E|A)NN?E\b|\bPAY[1-4]\b|\bPA ?31T/, 8_700],
  [/\bTBM\b/, 6_500],
  [/\bCITATION\b|\bC(?:25[A-CM]|5[0125]0|525|56[0X]|650|680|700|750)\b/, 8_600],
  [/\bBEECH ?JET\b|\bBE40\b|\bHAWKER\b/, 15_700],
  [/\bCESSNA (?:404|414|421|425|441)A?\b|\bC(?:404|414|421|425|441)\b/, 6_350],
  [/\bFA(?:10|20|50)\b|\bFALCON\b/, 18_300],
  [/\bDC ?9\b/, 90_000],
  // 6,000 lb or under
  [/\bBONAN?ZA\b|\bBE3[3-6]\b/, 4_000],
  [/\bSENN?ECA\b|\bPA ?34\b/, 4_750],
  [/\bCESSNA (?:335|340)A?\b|\bC3(?:35|40)\b/, 5_990],
]

/** A weight good enough to answer "over 6,000 lb?", or null when the type is not one listed. */
export function commonTypeWeightLbs(type: string | null | undefined): number | null {
  const name = String(type ?? '')
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, ' ')
    .trim()
  if (!name) return null
  return FAMILIES.find(([re]) => re.test(name))?.[1] ?? null
}
