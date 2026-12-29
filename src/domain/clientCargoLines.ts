/**
 * What a client may read out of a job's Notes box: the size and weight of each
 * piece, written out fresh. Nothing a person typed is passed on, because that
 * box is where the desk keeps operator prices and reminders.
 */

import { parseDims } from '@/domain/dimsParser'

const n = (v: number) => String(Math.round(v * 10) / 10)

export function clientCargoLines(notes: string | null | undefined): string[] {
  if (!notes?.trim()) return []
  return parseDims(notes)
    .pieces.filter((p) => p.l_in > 0 && p.w_in > 0 && p.h_in > 0)
    .map((p) => {
      const size = `${n(p.l_in)} x ${n(p.w_in)} x ${n(p.h_in)} in`
      const weight = p.weight_lbs > 0 ? `, ${n(p.weight_lbs)} lb${p.count > 1 ? ' each' : ''}` : ''
      return `${p.count > 1 ? `${p.count} pieces, ` : ''}${size}${weight}`
    })
}
