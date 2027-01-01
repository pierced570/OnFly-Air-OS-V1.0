/**
 * The sound an open desk makes while a request waits: two rising notes, like a
 * phone, every few seconds. Made here, so there is no sound file to load. A
 * browser stays silent until the page has been touched once; that is its rule.
 */

const MUTE_KEY = 'onfly.desk.chime.off.v1'
const EVERY_MS = 4000

let ctx: AudioContext | null = null
let timer: number | null = null

export function chimeMuted(): boolean {
  try {
    return localStorage.getItem(MUTE_KEY) === '1'
  } catch {
    return false
  }
}

export function setChimeMuted(off: boolean): void {
  try {
    if (off) localStorage.setItem(MUTE_KEY, '1')
    else localStorage.removeItem(MUTE_KEY)
  } catch {
    /* no storage: it lasts until the page is closed */
  }
}

function play(): void {
  try {
    ctx ??= new AudioContext()
    if (ctx.state === 'suspended') void ctx.resume()
    const t = ctx.currentTime
    for (const [at, hz] of [[0, 880], [0.18, 1175], [0.5, 880], [0.68, 1175]] as const) {
      const osc = ctx.createOscillator()
      const gain = ctx.createGain()
      osc.type = 'triangle'
      osc.frequency.value = hz
      gain.gain.setValueAtTime(0.0001, t + at)
      gain.gain.exponentialRampToValueAtTime(0.35, t + at + 0.02)
      gain.gain.exponentialRampToValueAtTime(0.0001, t + at + 0.17)
      osc.connect(gain).connect(ctx.destination)
      osc.start(t + at)
      osc.stop(t + at + 0.18)
    }
  } catch {
    /* no sound here */
  }
}

export function startChime(): void {
  if (timer !== null) return
  play()
  timer = window.setInterval(play, EVERY_MS)
}

export function stopChime(): void {
  if (timer !== null) window.clearInterval(timer)
  timer = null
}
