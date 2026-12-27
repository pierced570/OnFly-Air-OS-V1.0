/**
 * Best-effort text out of a PDF, with no library: inflate the page streams
 * and read the text-showing operators. Good enough to find a PO, an invoice
 * number and a total on an ordinary text invoice. A scanned page (a picture
 * of an invoice) has no text to find — the fields are then typed once.
 */

function latin1(bytes: Uint8Array): string {
  let out = ''
  const step = 0x8000
  for (let i = 0; i < bytes.length; i += step) {
    out += String.fromCharCode(...bytes.subarray(i, i + step))
  }
  return out
}

function toBytes(s: string): Uint8Array {
  const out = new Uint8Array(s.length)
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i) & 0xff
  return out
}

async function inflate(data: Uint8Array): Promise<Uint8Array | null> {
  if (typeof DecompressionStream === 'undefined') return null
  try {
    const stream = new Blob([data as BlobPart])
      .stream()
      .pipeThrough(new DecompressionStream('deflate'))
    return new Uint8Array(await new Response(stream).arrayBuffer())
  } catch {
    return null
  }
}

/** Every stream in the file, inflated when it is deflate-compressed. */
async function readStreams(raw: string): Promise<string[]> {
  const out: string[] = []
  const re = /stream\r?\n/g
  let m: RegExpExecArray | null
  while ((m = re.exec(raw))) {
    const start = m.index + m[0].length
    const end = raw.indexOf('endstream', start)
    if (end < 0) break
    // The dictionary sits just before the keyword.
    const dict = raw.slice(Math.max(0, m.index - 600), m.index)
    const body = raw.slice(start, end).replace(/\r?\n$/, '')
    if (/\/FlateDecode/.test(dict.slice(dict.lastIndexOf('<<')))) {
      const bytes = await inflate(toBytes(body))
      if (bytes) out.push(latin1(bytes))
    } else if (!/\/(DCTDecode|JPXDecode|CCITTFaxDecode|JBIG2Decode|LZWDecode)/.test(dict)) {
      out.push(body)
    }
    re.lastIndex = end + 'endstream'.length
  }
  return out
}

/** Glyph code → text, merged from every ToUnicode table in the file. */
function readUnicodeMaps(streams: string[]): Map<number, string> {
  const map = new Map<number, string>()
  const hexText = (hex: string) => {
    let s = ''
    for (let i = 0; i + 3 < hex.length; i += 4) {
      s += String.fromCharCode(parseInt(hex.slice(i, i + 4), 16))
    }
    return s
  }
  for (const s of streams) {
    if (!s.includes('beginbfchar') && !s.includes('beginbfrange')) continue
    for (const block of s.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
      for (const pair of block[1]!.matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g)) {
        const code = parseInt(pair[1]!, 16)
        if (!map.has(code)) map.set(code, hexText(pair[2]!))
      }
    }
    for (const block of s.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
      for (const r of block[1]!.matchAll(
        /<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g,
      )) {
        const from = parseInt(r[1]!, 16)
        const to = parseInt(r[2]!, 16)
        const first = parseInt(r[3]!, 16)
        for (let c = from; c <= to && c - from < 512; c++) {
          if (!map.has(c)) map.set(c, String.fromCharCode(first + (c - from)))
        }
      }
    }
  }
  return map
}

function literal(body: string): string {
  return body.replace(/\\([nrtbf()\\]|[0-7]{1,3}|\r?\n)/g, (_, e: string) => {
    if (e === 'n') return '\n'
    if (e === 'r' || e === 'f' || e === 'b') return ''
    if (e === 't') return ' '
    if (e === '(' || e === ')' || e === '\\') return e
    if (/^[0-7]/.test(e)) return String.fromCharCode(parseInt(e, 8))
    return ''
  })
}

function hexString(hex: string, glyphs: Map<number, string>): string {
  const h = hex.replace(/\s+/g, '')
  let out = ''
  // Two-byte glyph codes when the file has a table for them.
  if (glyphs.size > 0 && h.length % 4 === 0) {
    for (let i = 0; i < h.length; i += 4) {
      out += glyphs.get(parseInt(h.slice(i, i + 4), 16)) ?? ''
    }
    if (out) return out
  }
  for (let i = 0; i + 1 < h.length; i += 2) {
    const code = parseInt(h.slice(i, i + 2), 16)
    out += glyphs.get(code) ?? (code >= 32 && code < 127 ? String.fromCharCode(code) : '')
  }
  return out
}

/** Text shown by one content stream, one line per text line. */
function textOfStream(s: string, glyphs: Map<number, string>): string {
  if (!/\bBT\b/.test(s)) return ''
  const token =
    /\((?:\\[\s\S]|[^\\()])*\)|<[0-9A-Fa-f\s]*>|\[|\]|-?\d*\.?\d+|[A-Za-z'"*]+/g
  let out = ''
  let line = ''
  let inArray = false
  const flush = () => {
    if (line.trim()) out += `${line.replace(/\s+/g, ' ').trim()}\n`
    line = ''
  }
  for (const m of s.matchAll(token)) {
    const t = m[0]
    if (t[0] === '(') line += literal(t.slice(1, -1))
    else if (t[0] === '<') line += hexString(t.slice(1, -1), glyphs)
    else if (t === '[') inArray = true
    else if (t === ']') inArray = false
    else if (/^-?\d*\.?\d+$/.test(t)) {
      // A big backward shift inside a text array is a word gap.
      if (inArray && Number(t) < -180) line += ' '
    } else if (t === 'Td' || t === 'TD' || t === 'Tm' || t === 'T*' || t === 'ET' || t === "'" || t === '"') {
      flush()
    } else if (t === 'Tj' || t === 'TJ') {
      line += ' '
    }
  }
  flush()
  return out
}

/** Readable text from a PDF's bytes; empty when there is none to find. */
export async function pdfText(buf: ArrayBuffer): Promise<string> {
  const raw = latin1(new Uint8Array(buf))
  if (!raw.startsWith('%PDF')) return ''
  const streams = await readStreams(raw)
  const glyphs = readUnicodeMaps(streams)
  return streams
    .map((s) => textOfStream(s, glyphs))
    .filter(Boolean)
    .join('\n')
    .trim()
}
