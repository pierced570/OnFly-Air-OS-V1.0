import { existsSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import networkJson from '@/fixtures/network.json'
import packJson from '@/fixtures/operator_directory.json'
import { AIRCRAFT_CLASSES, type AircraftClass, type DirectoryPack } from '@/domain/operatorDirectory'
import {
  AIRCRAFT_PROFILES,
  ALL_PROFILES,
  CLASS_PROFILES,
  classRenderPath,
  doorSizeLine,
  emailPictureFor,
  emailTilePath,
  outlinePath,
  pictureCaption,
  profileById,
  profileForClass,
  profileForModel,
  profileForTypeCode,
  publicSiteOrigin,
} from '@/domain/aircraftProfiles'
import { CANONICAL_AIRCRAFT_TYPES } from '@/domain/typeAlias'

const pack = packJson as unknown as DirectoryPack

/** Distinct class + model strings among active aircraft, most common first. */
function directoryModels(): Array<{ cls: AircraftClass; model: string; count: number }> {
  const counts = new Map<string, { cls: AircraftClass; model: string; count: number }>()
  for (const row of pack.aircraft) {
    if (row[5] !== 1) continue
    const cls = AIRCRAFT_CLASSES[row[1]] ?? 'Other prop'
    const key = `${cls}|${row[2]}`
    const hit = counts.get(key)
    if (hit) hit.count += 1
    else counts.set(key, { cls, model: row[2], count: 1 })
  }
  return [...counts.values()].sort((a, b) => b.count - a.count)
}

const MODELS = directoryModels()
const publicDir = path.resolve(__dirname, '../../public')

describe('aircraft profiles — shape', () => {
  it('has unique ids and a class stand-in for every class', () => {
    const ids = ALL_PROFILES.map((p) => p.id)
    expect(new Set(ids).size).toBe(ids.length)
    for (const cls of AIRCRAFT_CLASSES) {
      const p = profileForClass(cls)
      expect(p.cls).toBe(cls)
      expect(p.classLevel).toBe(true)
    }
    expect(CLASS_PROFILES).toHaveLength(AIRCRAFT_CLASSES.length)
  })

  it('records a source and a confidence on every profile, with sane sizes', () => {
    for (const p of ALL_PROFILES) {
      expect(p.source.length, p.id).toBeGreaterThan(8)
      expect(['published', 'typical', 'estimate']).toContain(p.confidence)
      expect(['published', 'typical', 'estimate']).toContain(p.payloadConfidence)
      expect(p.door.widthIn, p.id).toBeGreaterThanOrEqual(20)
      expect(p.door.heightIn, p.id).toBeGreaterThanOrEqual(28)
      expect(p.door.widthIn, p.id).toBeLessThanOrEqual(150)
      expect(p.cabin.lengthIn, p.id).toBeGreaterThan(p.cabin.widthIn)
      expect(p.cabin.heightIn, p.id).toBeGreaterThanOrEqual(42)
      expect(p.payloadLb, p.id).toBeGreaterThanOrEqual(600)
      expect(Number.isInteger(p.door.widthIn) && Number.isInteger(p.door.heightIn), p.id).toBe(true)
    }
  })

  it('never claims more than an estimate for a class stand-in', () => {
    for (const p of CLASS_PROFILES) expect(p.confidence, p.id).toBe('estimate')
  })

  it('says so in the source whenever nothing was confirmed', () => {
    for (const p of ALL_PROFILES) {
      if (/not confirmed/i.test(p.source) && !/cabin (size|length|height) not confirmed/i.test(p.source)) {
        expect(p.confidence, p.id).toBe('estimate')
      }
    }
  })

  it('has a picture file on disk for every profile (outline + email tile)', () => {
    for (const p of ALL_PROFILES) {
      expect(existsSync(path.join(publicDir, outlinePath(p))), outlinePath(p)).toBe(true)
      expect(existsSync(path.join(publicDir, emailTilePath(p))), emailTilePath(p)).toBe(true)
    }
    for (const cls of AIRCRAFT_CLASSES) {
      for (const ext of ['webp', 'jpg'] as const) {
        const render = classRenderPath(cls, ext)
        if (render) expect(existsSync(path.join(publicDir, render)), render).toBe(true)
      }
    }
  })

  it('captions every picture as typical, never as the assigned aircraft', () => {
    const p = profileById('pa31')!
    expect(pictureCaption(p)).toBe('Typical Piper Navajo / Chieftain — the actual aircraft may differ')
    expect(doorSizeLine(p.door)).toBe('25 × 40 in')
  })
})

describe('aircraft profiles — directory coverage', () => {
  it('resolves every model string in the directory to a profile', () => {
    expect(MODELS.length).toBeGreaterThan(200)
    const wrong: string[] = []
    for (const m of MODELS) {
      const p = profileForModel(m.model, m.cls)
      if (!p) wrong.push(`${m.cls}|${m.model} → nothing`)
      else if (p.cls !== m.cls) wrong.push(`${m.cls}|${m.model} → ${p.id} (${p.cls})`)
    }
    // Three rows sit in a different class in the directory than the type usually
    // does. The sizes still come from the right type.
    expect(wrong).toEqual([
      'Twin turboprop|Partenavia Turbine → p68 (Twin piston)',
      'Midsize jet|AMD-50-900 → f900 (Heavy jet)',
      'Other prop|Fairchild SA227-DC → sw4 (Twin turboprop)',
    ])
  })

  it('gives the 40 most common models a type profile, not a class stand-in', () => {
    const top = MODELS.slice(0, 40)
    const standIns = top
      .map((m) => ({ m, p: profileForModel(m.model, m.cls)! }))
      .filter(({ p }) => p.classLevel)
      .map(({ m }) => m.model)
    // The directory's biggest row is the generic "Single piston" bucket: it has
    // no type, so the class stand-in is the honest answer.
    expect(standIns).toEqual(['Single piston'])
  })

  it('gives every piston twin and turboprop model a type profile', () => {
    const allowed = new Set(['Other piston twin', 'Duchess', 'Twin Comanche'])
    const misses = MODELS.filter(
      (m) => m.cls === 'Twin piston' || m.cls === 'Twin turboprop' || m.cls === 'Single-engine turboprop',
    )
      .filter((m) => profileForModel(m.model, m.cls)!.classLevel)
      .map((m) => m.model)
      .filter((model) => !allowed.has(model))
    expect(misses).toEqual([])
  })

  it('covers at least 95% of active aircraft with a type profile', () => {
    let typed = 0
    let total = 0
    for (const m of MODELS) {
      total += m.count
      if (m.cls === 'Single-engine piston') continue
      if (!profileForModel(m.model, m.cls)!.classLevel) typed += m.count
    }
    const nonSingles = total - MODELS.filter((m) => m.cls === 'Single-engine piston').reduce((n, m) => n + m.count, 0)
    expect(typed / nonSingles).toBeGreaterThan(0.95)
  })
})

describe('aircraft profiles — matching', () => {
  const cases: Array<[string, string]> = [
    ['Navajo / Chieftain', 'pa31'],
    ['Cessna 401/402', 'c402'],
    ['Cessna 414/421', 'c421'],
    ['Cessna 310', 'c310'],
    ['Cessna 340', 'c340'],
    ['Cessna 404 Titan', 'c404'],
    ['Cessna 337', 'c337'],
    ['Baron', 'be58'],
    ['Aerostar', 'aest'],
    ['Caravan', 'c208'],
    ['PC-12', 'pc12'],
    ['Turbine Otter/Beaver', 'dhc3t'],
    ['Twin Otter', 'dhc6'],
    ['Dehavilland DHC-6-300', 'dhc6'],
    ['King Air 200', 'be20'],
    ['King Air 90', 'be9l'],
    ['King Air 300/350', 'b350'],
    ['King Air 100', 'be10'],
    ['Beech 1900', 'b190'],
    ['Beech 99', 'be99'],
    ['Metro / Merlin', 'sw4'],
    ['Swearingen SA227-AC', 'sw4'],
    ['Conquest II', 'c441'],
    ['Conquest I', 'c425'],
    ['MU-2', 'mu2'],
    ['MU-300-300', 'be40'],
    ['Shorts 330/360', 'sh36'],
    ['Short Bros SD3-60', 'sh36'],
    ['Partenavia Turbine', 'p68'],
    ['Large/other twin turboprop', 'large-ttp'],
    ['Embraer EMB-120ER', 'e120'],
    ['BD-100-1A10', 'cl30'],
    ['EMB-505-505', 'e55p'],
    ['EMB-500-500', 'e50p'],
    ['EMB-545', 'e545'],
    ['EMB-550', 'e545'],
    ['EMB-145-LR', 'e135'],
    ['EMB-135-BJ', 'e135'],
    ['CE-680A', 'c68a'],
    ['CE-680-680A', 'c68a'],
    ['CE-680-680', 'c680'],
    ['CE-560-560XL', 'c56x'],
    ['CE-560-560XLS+', 'c56x'],
    ['CE-500-560XL', 'c56x'],
    ['CE-560-560XL Ascend', 'c56x'],
    ['CE-560-560', 'c560'],
    ['CE-500-560', 'c560'],
    ['CE-560-ENCORE+', 'c560'],
    ['CE-550-550', 'c550'],
    ['CE-500-550', 'c550'],
    ['CE-501-501', 'c550'],
    ['CE-500-S550', 'c550'],
    ['CE-525-525', 'cj-small'],
    ['CE-525-525A', 'cj-small'],
    ['CE-525A-525A', 'cj-small'],
    ['CE-525-525B', 'cj-large'],
    ['CE-525B-525B', 'cj-large'],
    ['CE-525-525C', 'cj-large'],
    ['CE-510-510', 'c510'],
    ['CE-650-CITATION VII', 'c650'],
    ['CE-750-750', 'c750'],
    ['CESSNA-700', 'c700'],
    ['BE-400-A', 'be40'],
    ['Learjet 35/36', 'lj35'],
    ['LR-31-A', 'lj35'],
    ['LR-45-45', 'lj45'],
    ['LR-45-75', 'lj45'],
    ['LR-40-40', 'lj45'],
    ['LR-60-60XR', 'lj60'],
    ['LR-55-C', 'lj55'],
    ['HAWKER-800XP-800XP', 'h25b'],
    ['HS-125-800XP', 'h25b'],
    ['BAE-125-800A', 'h25b'],
    ['BEECH-HAWKER-1000', 'h25b'],
    ['HAWKER-4000', 'class-midsize-jet'],
    ['G-200', 'galx'],
    ['GA-200-200', 'galx'],
    ['G280', 'galx'],
    ['G150', 'class-midsize-jet'],
    ['Falcon 20', 'fa20'],
    ['Dassault FAN JET FALCON', 'fa20'],
    ['Dassault MYSTERE FALCON 20-F5', 'fa20'],
    ['DASSAULT-FALCON-50', 'fa50'],
    ['AMD-50-50', 'fa50'],
    ['AMD-50-900', 'f900'],
    ['DASSAULT-FALCON-900EX EASy', 'f900'],
    ['DASSAULT-FALCON-2000EX EASy', 'f2th'],
    ['DASALT-FALCON-2000', 'f2th'],
    ['DASSAULT-FALCON-7X', 'fa7x'],
    ['DASSAULT FALCON 6X', 'fa7x'],
    ['Falcon 10', 'class-light-jet'],
    ['CL-600-2B16', 'cl60'],
    ['CL600 2B16-604', 'cl60'],
    ['CL-604-604', 'cl60'],
    ['CL-601-3A', 'cl60'],
    ['CL600 2A12-601', 'cl60'],
    ['CL-600-2B19', 'crj'],
    ['CL600 2B19-100', 'crj'],
    ['BD-700-1A10', 'glex'],
    ['BD-700-2A12', 'glex'],
    ['G-IV', 'glf4'],
    ['GA-IV-IV', 'glf4'],
    ['G-IV-X', 'glf4'],
    ['GIV-X', 'glf4'],
    ['G-IV-450', 'glf4'],
    ['G-400', 'glf4'],
    ['GA-1159-A', 'glf4'],
    ['G-V-SP', 'glf5'],
    ['GA-V-SP', 'glf5'],
    ['GV-SP (G550)', 'glf5'],
    ['G-550', 'glf5'],
    ['G-500', 'glf5'],
    ['GV', 'glf5'],
    ['G-VI-G650ER', 'glf6'],
    ['GA-VI-VI', 'glf6'],
    ['GVII-G500', 'glf6'],
    ['GVIII-G700', 'glf6'],
    ['Boeing 737-3Y0', 'b737'],
    ['B-737-2Q8', 'b737'],
    ['McDonnell Douglas Aircraft Co MD-88', 'b737'],
    ['McDonnell Douglas Aircraft Co MD 83', 'b737'],
    ['McDonnell Douglas DC-9-15F', 'b737'],
    ['DC-3 / BT-67', 'dc3'],
    ['Douglas DC-6B', 'dc6'],
    ['Douglas C-118A', 'dc6'],
    ['Curtiss Wright C-46F', 'class-other-prop'],
    ['PC-24', 'pc24'],
    ['CIRRUS-SF50', 'sf50'],
    ['HA-420', 'hdjt'],
    ['RA-390-390', 'prm1'],
    ['RAYTHN-390', 'prm1'],
    ['Single piston', 'class-single-piston'],
  ]

  it.each(cases)('%s → %s', (model, id) => {
    expect(profileForModel(model)?.id).toBe(id)
  })

  it('matches the names staff type on the job form', () => {
    expect(profileForModel('King Air 350')?.id).toBe('b350')
    expect(profileForModel('Pilatus PC-12')?.id).toBe('pc12')
    expect(profileForModel('Cessna 208B Grand Caravan')?.id).toBe('c208')
    expect(profileForModel('Piper Navajo')?.id).toBe('pa31')
    expect(profileForModel('Baron 58')?.id).toBe('be58')
    expect(profileForModel('Citation XLS')?.id).toBe('c56x')
    expect(profileForModel('Citation CJ3')?.id).toBe('cj-large')
    expect(profileForModel('Learjet 45')?.id).toBe('lj45')
    expect(profileForModel('Challenger 300')?.id).toBe('cl30')
    expect(profileForModel('Metroliner')?.id).toBe('sw4')
    expect(profileForModel('Phenom 300')?.id).toBe('e55p')
    expect(profileForModel('Gulfstream GIV')?.id).toBe('glf4')
    expect(profileForModel('SAAB 340')?.id).toBe('large-ttp')
    expect(profileForModel('Cessna 206')?.id).toBe('class-single-piston')
  })

  it('falls back to the class stand-in, or to nothing when the class is unknown', () => {
    expect(profileForModel('Something unheard of', 'Light jet')?.id).toBe('class-light-jet')
    expect(profileForModel('Something unheard of')).toBeNull()
    expect(profileForModel('', 'Twin turboprop')?.id).toBe('class-twin-turboprop')
    expect(profileForModel(null)).toBeNull()
  })

  it('finds a profile by ICAO type code', () => {
    const codes: Array<[string, string]> = [
      ['PA31', 'pa31'],
      ['C310', 'c310'],
      ['AEST', 'aest'],
      ['C208', 'c208'],
      ['PC12', 'pc12'],
      ['BE20', 'be20'],
      ['B350', 'b350'],
      ['LJ45', 'lj45'],
      ['C56X', 'c56x'],
      ['E55P', 'e55p'],
      ['CL35', 'cl30'],
      ['c402', 'c402'],
    ]
    for (const [code, id] of codes) expect(profileForTypeCode(code)?.id, code).toBe(id)
    expect(profileForTypeCode('ZZZZ')).toBeNull()
    expect(profileForTypeCode('')).toBeNull()
    // A bare code typed where a model is expected still resolves.
    expect(profileForModel('PA31')?.id).toBe('pa31')
  })

  it('never gives a type code to two profiles', () => {
    const seen = new Map<string, string>()
    for (const p of ALL_PROFILES) {
      for (const c of p.typeCodes) {
        expect(seen.get(c), `${c} on ${p.id}`).toBeUndefined()
        seen.set(c, p.id)
      }
    }
  })

  it('keeps the cargo-door variant wider than the standard door where one is listed', () => {
    for (const p of AIRCRAFT_PROFILES) {
      if (!p.altDoor || p.id === 'dc6') continue
      expect(p.altDoor.widthIn, p.id).toBeGreaterThan(p.door.widthIn)
    }
  })
})

describe('pictures a client is shown', () => {
  it('takes the public site from any https address on it', () => {
    expect(publicSiteOrigin('https://ofaops.onflyair.com/accept/abc?x=1')).toBe('https://ofaops.onflyair.com')
    expect(publicSiteOrigin(' https://ofaops.onflyair.com ')).toBe('https://ofaops.onflyair.com')
    for (const bad of ['', null, undefined, '/accept/abc', 'http://ofaops.onflyair.com', 'https://localhost:5173/x', 'http://127.0.0.1:5173', 'not a url']) {
      expect(publicSiteOrigin(bad), String(bad)).toBeNull()
    }
  })

  it('builds an absolute picture address with the "typical" caption', () => {
    expect(emailPictureFor('Pilatus PC-12', 'https://ofaops.onflyair.com/accept/abc')).toEqual({
      src: 'https://ofaops.onflyair.com/aircraft/email/pc12.png',
      alt: 'Side view of a typical Pilatus PC-12',
      caption: 'Typical Pilatus PC-12 — the actual aircraft may differ',
      width: 640,
      height: 300,
    })
    expect(emailPictureFor('Bonanza', 'https://ofaops.onflyair.com')?.caption).toBe(
      'Typical single-engine piston — the actual aircraft may differ',
    )
    expect(emailPictureFor('Pilatus PC-12', 'http://localhost:5173')).toBeNull()
    expect(emailPictureFor('Airship', 'https://ofaops.onflyair.com')).toBeNull()
    expect(emailPictureFor('', 'https://ofaops.onflyair.com')).toBeNull()
  })

  it('has a picture on disk for every type name a quote can carry', () => {
    const names = new Set<string>(CANONICAL_AIRCRAFT_TYPES)
    const net = networkJson as unknown as {
      type_specs?: Array<{ type_name?: string }>
      aircraft?: Array<{ type_name?: string }>
    }
    for (const t of net.type_specs ?? []) if (t.type_name) names.add(t.type_name)
    for (const a of net.aircraft ?? []) if (a.type_name) names.add(a.type_name)
    expect(names.size).toBeGreaterThan(60)
    for (const name of names) {
      const p = profileForModel(name)
      expect(p, name).not.toBeNull()
      const file = path.join(process.cwd(), 'public', emailTilePath(p!))
      expect(existsSync(file), `${name} → ${file}`).toBe(true)
    }
  })
})
