/**
 * LLM adapter — mock canned extract or Claude via edge `llm-extract`.
 * ANTHROPIC_API_KEY lives in Supabase secrets only (never VITE_*).
 */

import { adapterMode } from '@/adapters/types'
import { EMPTY_PARSED_INVOICE, type ParsedOperatorInvoice } from '@/domain/ledger/intake'
import {
  invoiceFileMaxBytes,
  invoiceFileType,
  parsedFromAssistant,
} from '@/domain/ledger/invoiceAssist'
import {
  applyOperatorScratchDefaults,
  extractFromScratchNotes,
} from '@/domain/scratchParse'
import { messageFromEdgeInvoke } from '@/lib/edgeFunctionError'
import { isSupabaseConfigured, supabase } from '@/lib/supabase'

export type ExtractedRequest = {
  pieces_text?: string
  origin_text?: string
  destination_text?: string
  /**
   * Ordered airport/place stops for multi-leg call notes
   * (e.g. GSP → CVG → MHT). When length ≥ 2, desk builds consecutive legs.
   */
  stop_texts?: string[]
  ready_local?: string
  deadline_local?: string
  hazmat?: boolean
  pax_count?: number
  payload_kind?: 'cargo' | 'pax' | 'both'
  /** Soft-parsed client / company name from scratch notes */
  client_name?: string
  /** Call sounded ASAP / AOG */
  asap?: boolean
  notes?: string
  raw: string
}

export type D085ExtractRow = {
  tail: string
  type_name: string
}

export interface LlmAdapter {
  extractTripRequest(rawText: string): Promise<ExtractedRequest>
  /** Plain-English NOTAM / briefing helper */
  plainEnglish(text: string, context?: string): Promise<string>
  /** Parse D085 / ops specs listing → aircraft rows for human verify */
  extractD085(rawText: string): Promise<D085ExtractRow[]>
  /**
   * Read the six fields of an operator invoice from its text. Fields that
   * are not printed come back null; nothing is ever made up.
   */
  extractOperatorInvoice(text: string): Promise<ParsedOperatorInvoice>
  /** The same, from the file itself: a photo, a scan, or a PDF. */
  extractOperatorInvoiceFile(file: Blob, fileName: string): Promise<ParsedOperatorInvoice>
}

/**
 * A file as base64, built a slice at a time so a large photo neither
 * overflows the call stack nor is held as one long binary string.
 */
export async function blobToBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer())
  // A multiple of three, so every slice but the last encodes without padding.
  const SLICE = 3 * 8192
  const parts: string[] = []
  for (let i = 0; i < bytes.length; i += SLICE) {
    parts.push(btoa(String.fromCharCode(...bytes.subarray(i, i + SLICE))))
  }
  return parts.join('')
}

/**
 * The six invoice fields out of an `extract_invoice` reply. The reply is
 * checked field by field; a reply with no invoice in it reads as all blank.
 */
export function operatorInvoiceFromResponse(data: unknown): ParsedOperatorInvoice {
  const body = (data && typeof data === 'object' ? data : {}) as {
    invoice?: unknown
    error?: unknown
  }
  if (typeof body.error === 'string' && body.error.trim()) throw new Error(body.error)
  return parsedFromAssistant(body.invoice)
}

/** Fill blank LLM fields from local scratch heuristics (IATA lanes, ASAP, client). */
export function mergeScratchExtract(
  primary: ExtractedRequest,
  fallback: ExtractedRequest,
): ExtractedRequest {
  const primaryStops = normalizeStops(primary.stop_texts)
  const fallbackStops = normalizeStops(fallback.stop_texts)
  // Prefer the longer stop chain — LLM often returns endpoints only.
  const stop_texts =
    fallbackStops.length > primaryStops.length
      ? fallbackStops
      : primaryStops.length
        ? primaryStops
        : fallbackStops.length
          ? fallbackStops
          : undefined

  const origin_text =
    stop_texts?.[0] ||
    primary.origin_text?.trim() ||
    fallback.origin_text
  const destination_text =
    (stop_texts && stop_texts.length >= 2
      ? stop_texts[stop_texts.length - 1]
      : undefined) ||
    primary.destination_text?.trim() ||
    fallback.destination_text

  const merged: ExtractedRequest = {
    raw: primary.raw || fallback.raw,
    origin_text,
    destination_text,
    stop_texts,
    pieces_text: primary.pieces_text?.trim() || fallback.pieces_text,
    client_name: primary.client_name?.trim() || fallback.client_name,
    ready_local: primary.ready_local?.trim() || fallback.ready_local,
    deadline_local: primary.deadline_local?.trim() || fallback.deadline_local,
    asap: primary.asap ?? fallback.asap,
    hazmat: primary.hazmat ?? fallback.hazmat,
    pax_count: primary.pax_count ?? fallback.pax_count,
    payload_kind: primary.payload_kind ?? fallback.payload_kind ?? 'cargo',
    notes:
      [fallback.notes, primary.notes].filter(Boolean).join('; ') || undefined,
  }
  return applyOperatorScratchDefaults(merged)
}

function normalizeStops(stops: string[] | undefined): string[] {
  if (!Array.isArray(stops)) return []
  const out: string[] = []
  for (const s of stops) {
    const t = String(s ?? '').trim()
    if (!t) continue
    if (out.some((x) => x.toLowerCase() === t.toLowerCase())) continue
    out.push(t)
  }
  return out
}

export class MockLlmAdapter implements LlmAdapter {
  async extractTripRequest(rawText: string): Promise<ExtractedRequest> {
    if (!rawText.trim()) {
      return {
        client_name: 'Demo MRO',
        pieces_text: '1 skid 48x40x60 @ 800ea',
        origin_text: 'KCAK',
        destination_text: 'KMDW',
        asap: true,
        payload_kind: 'cargo',
        hazmat: false,
        notes: 'empty scratch — demo seed',
        raw: rawText,
      }
    }
    const parsed = extractFromScratchNotes(rawText)
    return {
      ...parsed,
      payload_kind: parsed.payload_kind ?? 'cargo',
      hazmat: parsed.hazmat ?? /hazmat/i.test(rawText),
      notes: parsed.notes || 'mock extraction',
      raw: rawText,
    }
  }

  async plainEnglish(text: string, _context?: string): Promise<string> {
    const clipped = text.trim().slice(0, 280)
    return clipped
      ? `Mock plain English: ${clipped}`
      : 'Mock plain English: (empty)'
  }

  async extractD085(rawText: string): Promise<D085ExtractRow[]> {
    const tails =
      rawText.match(/\bN[0-9]{1,5}[A-Z]{0,2}\b/gi) ??
      ['N123AB', 'N456CD', 'N789EF']
    const uniq = [...new Set(tails.map((t) => t.toUpperCase()))]
    return uniq.slice(0, 12).map((tail, i) => ({
      tail,
      type_name:
        i === 0 ? 'King Air 200' : i === 1 ? 'Cessna 208' : 'Unknown Type',
    }))
  }

  /** The mock reads nothing: the local reader and the person fill the fields. */
  async extractOperatorInvoice(_text: string): Promise<ParsedOperatorInvoice> {
    return { ...EMPTY_PARSED_INVOICE }
  }

  async extractOperatorInvoiceFile(
    _file: Blob,
    _fileName: string,
  ): Promise<ParsedOperatorInvoice> {
    return { ...EMPTY_PARSED_INVOICE }
  }
}

/** Real path → edge `llm-extract` (Claude when ANTHROPIC_API_KEY is set). */
export class ClaudeLlmAdapter implements LlmAdapter {
  async extractTripRequest(rawText: string): Promise<ExtractedRequest> {
    const heuristic = extractFromScratchNotes(rawText)
    if (!supabase || !isSupabaseConfigured) {
      throw new Error(
        'LLM real mode needs VITE_SUPABASE_URL + VITE_SUPABASE_ANON_KEY',
      )
    }
    try {
      const { data, error } = await supabase.functions.invoke('llm-extract', {
        body: { mode: 'extract_trip', text: rawText },
      })
      if (error) throw new Error(error.message || 'llm-extract failed')
      const body = data as ExtractedRequest & { error?: string }
      if (body?.error) throw new Error(body.error)
      // Edge prompt may omit client/asap or miss IATA dash lanes — fill gaps locally.
      return mergeScratchExtract({ ...body, raw: rawText }, heuristic)
    } catch (e) {
      console.warn('[llm] extract_trip failed — using scratch heuristics', e)
      return {
        ...heuristic,
        payload_kind: heuristic.payload_kind ?? 'cargo',
        notes: [heuristic.notes, 'llm_fallback'].filter(Boolean).join('; '),
        raw: rawText,
      }
    }
  }

  async plainEnglish(text: string, context?: string): Promise<string> {
    if (!supabase || !isSupabaseConfigured) {
      return new MockLlmAdapter().plainEnglish(text, context)
    }
    const { data, error } = await supabase.functions.invoke('llm-extract', {
      body: { mode: 'plain_english', text, context },
    })
    if (error) throw new Error(error.message || 'llm-extract failed')
    const body = data as { text?: string; error?: string }
    if (body?.error) throw new Error(body.error)
    return body.text ?? ''
  }

  async extractD085(rawText: string): Promise<D085ExtractRow[]> {
    if (!supabase || !isSupabaseConfigured) {
      throw new Error(
        'LLM real mode needs VITE_SUPABASE_URL + VITE_SUPABASE_ANON_KEY',
      )
    }
    const { data, error } = await supabase.functions.invoke('llm-extract', {
      body: { mode: 'extract_d085', text: rawText },
    })
    if (error) throw new Error(error.message || 'llm-extract failed')
    const body = data as {
      aircraft?: D085ExtractRow[]
      error?: string
    }
    if (body?.error) throw new Error(body.error)
    return Array.isArray(body?.aircraft) ? body.aircraft : []
  }

  async extractOperatorInvoice(text: string): Promise<ParsedOperatorInvoice> {
    return this.readInvoice({ text })
  }

  async extractOperatorInvoiceFile(
    file: Blob,
    fileName: string,
  ): Promise<ParsedOperatorInvoice> {
    const type = invoiceFileType(file.type, fileName)
    if (!type) throw new Error('Only a PDF or a JPEG, PNG, WebP or GIF picture can be read.')
    if (file.size > invoiceFileMaxBytes(type.kind)) {
      throw new Error('This file is too big to be read.')
    }
    return this.readInvoice({
      file: { content_type: type.content_type, data: await blobToBase64(file) },
    })
  }

  private async readInvoice(
    body:
      | { text: string }
      | { file: { content_type: string; data: string } },
  ): Promise<ParsedOperatorInvoice> {
    if (!supabase || !isSupabaseConfigured) {
      throw new Error(
        'LLM real mode needs VITE_SUPABASE_URL + VITE_SUPABASE_ANON_KEY',
      )
    }
    const { data, error } = await supabase.functions.invoke('llm-extract', {
      body: { mode: 'extract_invoice', ...body },
    })
    if (error) {
      throw new Error(
        await messageFromEdgeInvoke({ data, error, fallback: 'llm-extract failed' }),
      )
    }
    return operatorInvoiceFromResponse(data)
  }
}

/** @deprecated alias — real LLM is Claude via llm-extract */
export const OpenAiLlmAdapter = ClaudeLlmAdapter

export function createLlmAdapter(): LlmAdapter {
  const mode = adapterMode('VITE_LLM_ADAPTER', 'real')
  if (mode === 'real' && isSupabaseConfigured) return new ClaudeLlmAdapter()
  if (mode === 'real' && !isSupabaseConfigured) {
    console.warn('[llm] real mode needs Supabase — using mock extract')
  }
  return new MockLlmAdapter()
}

export function isRealLlmEnabled(): boolean {
  return adapterMode('VITE_LLM_ADAPTER', 'real') === 'real'
}
