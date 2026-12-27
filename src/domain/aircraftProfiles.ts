/**
 * Aircraft profiles — one per aircraft type OnFly meets, for pictures and the
 * "will it fit through the door" check. Pure TypeScript.
 *
 * Units: inches and pounds.
 *
 * How sure each profile is (`confidence`, about the DOOR and cabin sizes):
 *   published — taken from a manufacturer or operator spec sheet
 *   typical   — commonly quoted figure from an aircraft-data reference; varies by variant
 *   estimate  — not confirmed; the screens must say so
 *
 * `payloadLb` is a planning figure (what the aircraft typically carries with
 * fuel for about 300 NM) and has its own `payloadConfidence`. Nothing here
 * replaces the operator's own word on what their aircraft will take.
 */

import { classPictureName, generatedPicture } from '@/domain/generatedPictures'
import type { AircraftClass } from '@/domain/operatorDirectory'

export type Confidence = 'published' | 'typical' | 'estimate'

export interface DoorSpec {
  /** What the door is, e.g. "Cargo door", "Airstair door". */
  label: string
  widthIn: number
  heightIn: number
}

export interface AircraftProfile {
  id: string
  /** Display name, e.g. "Piper Navajo / Chieftain". */
  name: string
  cls: AircraftClass
  /** ICAO type designators. */
  typeCodes: readonly string[]
  /** Patterns tested against a lower-cased model or type name. */
  match: readonly RegExp[]
  /** Typical passenger seats. 0 = flown as a freighter. */
  seats: number
  /** The door freight normally goes through. */
  door: DoorSpec
  /** A wider door some aircraft of the type have. Ask the operator. */
  altDoor?: DoorSpec & { when: string }
  cabin: {
    lengthIn: number
    widthIn: number
    heightIn: number
    /** True when the length is measured from the instrument panel, so it includes the pilot seats. */
    includesCockpit?: boolean
  }
  /** Typical payload with fuel for about 300 NM. */
  payloadLb: number
  payloadConfidence: Confidence
  picture: {
    /** File stem under /aircraft/outlines (SVG) and /aircraft/email (PNG). */
    outline: string
    /** traced = JetGrade side profile of the real type; drawn = simplified class drawing. */
    kind: 'traced' | 'drawn'
  }
  /** One short extra line for staff, e.g. about a variant. */
  note?: string
  /** Where the door and cabin numbers came from. Staff screens only. */
  source: string
  confidence: Confidence
  /** True for the class-level stand-ins used when the exact type is unknown. */
  classLevel?: boolean
}

type Seed = Omit<AircraftProfile, 'cabin' | 'door' | 'picture' | 'altDoor'> & {
  /** [width, height, label] */
  door: [number, number, string]
  alt?: [number, number, string, string]
  /** [length, width, height] */
  cabin: [number, number, number]
  cockpitInLength?: boolean
  /** Outline stem; omitted = traced outline with the profile id. */
  drawn?: string
}

function build(s: Seed): AircraftProfile {
  const { door, alt, cabin, cockpitInLength, drawn, ...rest } = s
  return {
    ...rest,
    door: { widthIn: door[0], heightIn: door[1], label: door[2] },
    ...(alt
      ? { altDoor: { widthIn: alt[0], heightIn: alt[1], label: alt[2], when: alt[3] } }
      : {}),
    cabin: {
      lengthIn: cabin[0],
      widthIn: cabin[1],
      heightIn: cabin[2],
      ...(cockpitInLength ? { includesCockpit: true } : {}),
    },
    picture: drawn ? { outline: drawn, kind: 'drawn' } : { outline: s.id, kind: 'traced' },
  }
}

const TP: AircraftClass = 'Twin piston'
const SEP: AircraftClass = 'Single-engine piston'
const SETP: AircraftClass = 'Single-engine turboprop'
const TTP: AircraftClass = 'Twin turboprop'
const LJ: AircraftClass = 'Light jet'
const MJ: AircraftClass = 'Midsize jet'
const HJ: AircraftClass = 'Heavy jet'
const OP: AircraftClass = 'Other prop'

const LOW_TWIN = 'schematic-piston-twin'
const HIGH_TWIN = 'schematic-piston-twin-high'
const PROP_LINER = 'schematic-prop-liner'
const BOXY = 'schematic-boxy-twin'

/** Reference names used in `source`. */
const REF = {
  globalair: 'GlobalAir aircraft specifications',
  conklin: 'Conklin & de Decker aircraft data',
  textron: 'Textron Aviation specifications',
  acs: 'Air Charter Service aircraft guide',
}

const PAX_NOTE = 'Passenger door only — a tall or wide piece will not go in.'

/**
 * Order matters: the first profile whose pattern matches wins, so the more
 * specific codes sit above the looser ones (Excel before Citation V before
 * Citation II; G650 before G-IV before G-V).
 */
const SEEDS: Seed[] = [
  // ───────────── Twin piston ─────────────
  {
    id: 'pa31',
    name: 'Piper Navajo / Chieftain',
    cls: TP,
    typeCodes: ['PA31'],
    match: [/navajo|chieftain|\bpa-?31\b/],
    seats: 7,
    door: [25, 40, 'Rear cabin door'],
    alt: [43, 29, 'Cabin door + cargo door', 'Chieftains fitted with the optional cargo door'],
    cabin: [129, 48, 51],
    payloadLb: 1200,
    payloadConfidence: 'typical',
    drawn: LOW_TWIN,
    note: 'The cargo door sits beside the cabin door and is shorter, so the wide opening is only 29 in tall.',
    source: `Charter operator freight sheet (main door 65 cm, 111 cm with cargo door, cargo door 75 cm high); door height and cabin per ${REF.globalair} and charter guides.`,
    confidence: 'typical',
  },
  {
    id: 'c402',
    name: 'Cessna 401 / 402',
    cls: TP,
    typeCodes: ['C402', 'C401'],
    match: [/cessna 40[12]|\bc-?40[12][a-c]?\b/],
    seats: 7,
    door: [25, 51, 'Airstair door'],
    cabin: [136, 55, 51],
    payloadLb: 1400,
    payloadConfidence: 'typical',
    drawn: LOW_TWIN,
    note: 'Freight 402s often have a wider cargo door — ask the operator for its size.',
    source: `${REF.globalair} (402C door height 4 ft 3 in; width per the sister 414/421, 2 ft 1 in); cabin per ${REF.conklin}.`,
    confidence: 'typical',
  },
  {
    id: 'be58',
    name: 'Beechcraft Baron',
    cls: TP,
    typeCodes: ['BE58', 'BE55'],
    match: [/baron|barron|\bbe-?5[58]\b/],
    seats: 5,
    door: [36, 36, 'Rear double doors'],
    cabin: [151, 42, 50],
    cockpitInLength: true,
    payloadLb: 900,
    payloadConfidence: 'typical',
    drawn: LOW_TWIN,
    source: `${REF.globalair} (door 3 ft x 3 ft); cabin per ${REF.textron} (12 ft 7 in x 3 ft 6 in x 4 ft 2 in, forward to aft bulkhead).`,
    confidence: 'typical',
  },
  {
    id: 'bn2',
    name: 'Britten-Norman Islander',
    cls: TP,
    typeCodes: ['BN2P', 'BN2T'],
    match: [/islander|\bbn-?2/],
    seats: 9,
    door: [34, 43, 'Rear cabin door'],
    cabin: [182, 41, 50],
    payloadLb: 1500,
    payloadConfidence: 'typical',
    drawn: HIGH_TWIN,
    source: 'Cabin per the Britten-Norman specification (15 ft 2 in x 3 ft 5 in x 4 ft 2 in). Door size not confirmed.',
    confidence: 'estimate',
  },
  {
    id: 'p2012',
    name: 'Tecnam P2012 Traveller',
    cls: TP,
    typeCodes: ['P212'],
    match: [/tecnam|p-?2012/],
    seats: 9,
    door: [31, 46, 'Main cabin door'],
    alt: [50, 46, 'Cargo door', 'the cargo version'],
    cabin: [224, 57, 52],
    payloadLb: 1900,
    payloadConfidence: 'typical',
    drawn: HIGH_TWIN,
    note: 'The directory lists these as "Tecnam twin"; a smaller P2006T is possible.',
    source: 'Tecnam P2012 specifications (door 31.5 x 46.4 in; cargo version 50.7 x 46.4 in; cabin 18.7 ft x 4.82 ft). Cabin height not confirmed.',
    confidence: 'published',
  },
  {
    id: 'ac50',
    name: 'Aero Commander 500',
    cls: TP,
    typeCodes: ['AC50'],
    match: [/aero commander|shrike/],
    seats: 5,
    door: [23, 46, 'Cabin door'],
    cabin: [127, 52, 53],
    payloadLb: 1000,
    payloadConfidence: 'typical',
    drawn: HIGH_TWIN,
    source: 'Twin Commander specifications (cabin door 0.58 x 1.16 m; cabin 10.62 ft long, 4.41 ft high).',
    confidence: 'published',
  },
  {
    id: 'c421',
    name: 'Cessna 414 / 421',
    cls: TP,
    typeCodes: ['C414', 'C421'],
    match: [/cessna 4(14|21)|\bc-?4(14|21)[a-c]?\b|golden eagle|chancellor/],
    seats: 6,
    door: [25, 51, 'Airstair door'],
    cabin: [136, 55, 51],
    payloadLb: 1100,
    payloadConfidence: 'typical',
    drawn: LOW_TWIN,
    note: PAX_NOTE,
    source: `${REF.globalair} (door 2 ft 1 in x 4 ft 3 in; cabin 11 ft 4 in x 4 ft 7 in x 4 ft 3 in).`,
    confidence: 'typical',
  },
  {
    id: 'pa23',
    name: 'Piper Aztec / Apache',
    cls: TP,
    typeCodes: ['PA27', 'PA23'],
    match: [/aztec|apache/],
    seats: 5,
    door: [21, 34, 'Cabin door'],
    cabin: [129, 53, 53],
    cockpitInLength: true,
    payloadLb: 900,
    payloadConfidence: 'typical',
    drawn: LOW_TWIN,
    source: 'Owner-group specification list (cabin door 21 x 34 in; cabin 10 ft 9 in x 4 ft 5 in x 4 ft 5 in).',
    confidence: 'typical',
  },
  {
    id: 'be65',
    name: 'Beechcraft Queen Air',
    cls: TP,
    typeCodes: ['BE65', 'BE80'],
    match: [/queen air/],
    seats: 7,
    door: [27, 51, 'Airstair door'],
    cabin: [108, 54, 57],
    payloadLb: 1500,
    payloadConfidence: 'typical',
    drawn: LOW_TWIN,
    source: 'Queen Air 65-80 training reference (entrance door 27 x 51 3/4 in; cabin length 108 in).',
    confidence: 'typical',
  },
  {
    id: 'pa34',
    name: 'Piper Seneca',
    cls: TP,
    typeCodes: ['PA34'],
    match: [/seneca|\bpa-?34\b/],
    seats: 5,
    door: [28, 35, 'Rear cabin door'],
    cabin: [124, 49, 42],
    cockpitInLength: true,
    payloadLb: 900,
    payloadConfidence: 'typical',
    drawn: LOW_TWIN,
    note: 'A cargo door beside the rear door widens the opening on most Senecas.',
    source: 'Cabin per the Seneca handbook figures (124 x 49 x 42 in, panel to rear bulkhead). Door size not confirmed.',
    confidence: 'estimate',
  },
  {
    id: 'c310',
    name: 'Cessna 310',
    cls: TP,
    typeCodes: ['C310'],
    match: [/cessna 310|\bc-?310[a-r]?\b/],
    seats: 5,
    door: [39, 40, 'Cabin door'],
    cabin: [104, 48, 49],
    cockpitInLength: true,
    payloadLb: 900,
    payloadConfidence: 'typical',
    drawn: LOW_TWIN,
    source: `${REF.conklin} (door 3.25 x 3.3 ft; cabin 8.7 ft x 4 ft x 4.1 ft).`,
    confidence: 'typical',
  },
  {
    id: 'c404',
    name: 'Cessna 404 Titan',
    cls: TP,
    typeCodes: ['C404'],
    match: [/cessna 404|titan/],
    seats: 9,
    door: [25, 51, 'Airstair door'],
    cabin: [177, 53, 52],
    payloadLb: 2000,
    payloadConfidence: 'estimate',
    drawn: LOW_TWIN,
    note: 'Courier and freight Titans have a double cargo door — ask the operator for its size.',
    source: 'Cabin length per a charter spec sheet (14 ft 9 in). Door taken from the related Cessna 414/421; not confirmed for the Titan.',
    confidence: 'estimate',
  },
  {
    id: 'p68',
    name: 'Partenavia P.68',
    cls: TP,
    typeCodes: ['P68'],
    match: [/partenavia|\bp\.?68/],
    seats: 5,
    door: [32, 38, 'Cabin door'],
    cabin: [110, 45, 45],
    payloadLb: 1000,
    payloadConfidence: 'estimate',
    drawn: HIGH_TWIN,
    source: 'Vulcanair P.68 figures (entrance door 0.82 m wide; cabin about 1.2 m high and wide). Door height and cabin length not confirmed.',
    confidence: 'estimate',
  },
  {
    id: 'da42',
    name: 'Diamond DA42 / DA62',
    cls: TP,
    typeCodes: ['DA42', 'DA62'],
    match: [/diamond|\bda-?(42|62)\b/],
    seats: 4,
    door: [30, 30, 'Rear door'],
    cabin: [90, 50, 46],
    payloadLb: 700,
    payloadConfidence: 'estimate',
    drawn: LOW_TWIN,
    source: 'Not confirmed. Small composite twin: treat as hand-carry freight only.',
    confidence: 'estimate',
  },
  {
    id: 'be18',
    name: 'Beech 18',
    cls: TP,
    typeCodes: ['BE18'],
    match: [/beech 18|twin beech/],
    seats: 7,
    door: [26, 49, 'Cabin door'],
    cabin: [150, 52, 60],
    payloadLb: 2000,
    payloadConfidence: 'estimate',
    drawn: LOW_TWIN,
    note: 'Freight Beech 18s have a large cargo door — ask the operator for its size.',
    source: 'Not confirmed.',
    confidence: 'estimate',
  },
  {
    id: 'c340',
    name: 'Cessna 340',
    cls: TP,
    typeCodes: ['C340'],
    match: [/cessna 340|\bc-?340a?\b/],
    seats: 5,
    door: [21, 49, 'Airstair door'],
    cabin: [112, 46, 49],
    payloadLb: 900,
    payloadConfidence: 'typical',
    drawn: LOW_TWIN,
    note: PAX_NOTE,
    source: `${REF.conklin} (door 1.75 x 4.08 ft; cabin 9.3 ft x 4.6 ft x 4.25 ft).`,
    confidence: 'typical',
  },
  {
    id: 'aest',
    name: 'Piper Aerostar',
    cls: TP,
    typeCodes: ['AEST'],
    match: [/aerostar/],
    seats: 5,
    door: [28, 45, 'Cabin door'],
    cabin: [150, 46, 48],
    cockpitInLength: true,
    payloadLb: 900,
    payloadConfidence: 'typical',
    drawn: LOW_TWIN,
    source: 'Aerostar Aircraft specifications (cabin door 28 x 45 in; cabin 12 ft 6 in x 3 ft 10 in x 4 ft).',
    confidence: 'published',
  },
  {
    id: 'c337',
    name: 'Cessna 337 Skymaster',
    cls: TP,
    typeCodes: ['C337'],
    match: [/cessna 337|skymaster/],
    seats: 4,
    door: [36, 40, 'Cabin door'],
    cabin: [100, 44, 48],
    cockpitInLength: true,
    payloadLb: 700,
    payloadConfidence: 'estimate',
    drawn: HIGH_TWIN,
    source: 'Not confirmed.',
    confidence: 'estimate',
  },

  // ───────────── Single-engine turboprop ─────────────
  {
    id: 'c208',
    name: 'Cessna Caravan / Grand Caravan',
    cls: SETP,
    typeCodes: ['C208'],
    match: [/caravan|\bc-?208b?\b|cessna 208/],
    seats: 9,
    door: [49, 50, 'Cargo door'],
    cabin: [179, 62, 51],
    payloadLb: 2800,
    payloadConfidence: 'typical',
    source: 'Cessna 208B spec sheet and a Caravan operator page (cargo door 49 in wide x 50 in high; flat floor 4.55 m; cabin 62 in wide, 51 in high).',
    confidence: 'published',
  },
  {
    id: 'pc12',
    name: 'Pilatus PC-12',
    cls: SETP,
    typeCodes: ['PC12'],
    match: [/pc-?12|pilatus pc 12/],
    seats: 8,
    door: [53, 52, 'Cargo door'],
    cabin: [203, 60, 58],
    payloadLb: 2200,
    payloadConfidence: 'published',
    source: 'Pilatus technical data and a PC-12 cargo operator sheet (cargo door 53 in wide x 52 in high; max payload about 2,236 lb); cabin 16 ft 11 in x 5 ft x 4 ft 10 in.',
    confidence: 'published',
  },
  {
    id: 'dhc3t',
    name: 'DHC-3 Turbine Otter / Beaver',
    cls: SETP,
    typeCodes: ['DH3T', 'DHC3', 'DH2T', 'DHC2'],
    match: [/turbine otter|turbo otter|otter\/beaver|\bdhc-?[23]\b|beaver/],
    seats: 9,
    door: [46, 45, 'Cargo doors'],
    cabin: [197, 62, 59],
    payloadLb: 2000,
    payloadConfidence: 'estimate',
    note: 'The Beaver is much smaller than the Otter — confirm which one before sending freight.',
    source: 'Otter cabin per published specifications (16 ft 5 in x 5 ft 2 in x 4 ft 11 in). Door size not confirmed.',
    confidence: 'estimate',
  },
  {
    id: 'kodiak',
    name: 'Daher Kodiak 100',
    cls: SETP,
    typeCodes: ['KODI'],
    match: [/kodiak/],
    seats: 8,
    door: [49, 49, 'Cargo door'],
    cabin: [190, 54, 57],
    payloadLb: 2400,
    payloadConfidence: 'typical',
    source: 'Kodiak specifications (cargo door 49.25 x 49.25 in; cabin 15 ft 10 in x 4 ft 6 in x 4 ft 9 in; useful load 3,530 lb).',
    confidence: 'published',
  },
  {
    id: 'e1000',
    name: 'Epic E1000',
    cls: SETP,
    typeCodes: ['EPIC'],
    match: [/epic/],
    seats: 5,
    door: [24, 48, 'Cabin door'],
    cabin: [180, 54, 54],
    cockpitInLength: true,
    payloadLb: 1100,
    payloadConfidence: 'typical',
    note: PAX_NOTE,
    source: 'Cabin per Epic Aircraft specifications (15 ft x 54.4 in x 54 in). Door size not confirmed.',
    confidence: 'estimate',
  },
  {
    id: 'tbm',
    name: 'Daher TBM',
    cls: SETP,
    typeCodes: ['TBM7', 'TBM8', 'TBM9'],
    match: [/\btbm/],
    seats: 5,
    door: [42, 42, 'Cabin door'],
    cabin: [159, 48, 49],
    cockpitInLength: true,
    payloadLb: 1200,
    payloadConfidence: 'estimate',
    source: `${REF.globalair} and a TBM dealer page (door about 3.5 ft square; cabin 13 ft 3 in x 4 ft x 4 ft 1 in).`,
    confidence: 'typical',
  },
  {
    id: 'p46t',
    name: 'Piper Meridian / M600 / M700',
    cls: SETP,
    typeCodes: ['P46T', 'M600', 'M700'],
    match: [/meridian|\bm[567]00\b|jetprop/],
    seats: 5,
    door: [24, 46, 'Cabin door'],
    cabin: [148, 50, 47],
    cockpitInLength: true,
    payloadLb: 800,
    payloadConfidence: 'estimate',
    note: PAX_NOTE,
    source: 'Aircraft listing data (door 3.8 ft high; cabin 12.3 ft x 4.2 ft x 3.9 ft). Door width not confirmed.',
    confidence: 'estimate',
  },

  // ───────────── Twin turboprop ─────────────
  {
    id: 'be20',
    name: 'Beechcraft King Air 200 / 250',
    cls: TTP,
    typeCodes: ['BE20'],
    match: [/king ?air (b?200|2[56]0)|\bbe-?20\b|\bka-?200\b|\bb-?200\b/],
    seats: 8,
    door: [27, 51, 'Airstair door'],
    alt: [52, 52, 'Cargo door', 'the cargo-door version (200C / B200C)'],
    cabin: [200, 54, 57],
    payloadLb: 2300,
    payloadConfidence: 'typical',
    source: `${REF.globalair} (door 2 ft 3 in x 4 ft 3 in; cabin 16 ft 8 in); cargo door per Textron special-missions sheet (52 x 52 in); cabin section per ${REF.textron}.`,
    confidence: 'typical',
  },
  {
    id: 'be9l',
    name: 'Beechcraft King Air 90',
    cls: TTP,
    typeCodes: ['BE9L', 'BE9T'],
    match: [/king ?air [a-f]?90|\bbe-?9[lt]\b|\bka-?90\b|\bc-?90[a-z]*\b/],
    seats: 6,
    door: [27, 51, 'Airstair door'],
    cabin: [149, 54, 57],
    payloadLb: 1500,
    payloadConfidence: 'typical',
    note: PAX_NOTE,
    source: `${REF.globalair} (door 2 ft 3 in x 4 ft 3 in; cabin 12 ft 5 in x 4 ft 6 in x 4 ft 10 in).`,
    confidence: 'typical',
  },
  {
    id: 'b350',
    name: 'Beechcraft King Air 300 / 350',
    cls: TTP,
    typeCodes: ['B350', 'BE30'],
    match: [/king ?air (b?300|3[56]0)|300\/350|\bka-?3[05]0\b|\bb-?3[05]0\b/],
    seats: 9,
    door: [27, 51, 'Airstair door'],
    alt: [52, 52, 'Cargo door', 'the cargo-door version (350C)'],
    cabin: [234, 54, 57],
    payloadLb: 2500,
    payloadConfidence: 'typical',
    source: `${REF.globalair} (door 2 ft 3 in x 4 ft 3 in); cabin per ${REF.textron} (19 ft 6 in x 54 in x 57 in); cargo door per Textron special-missions sheet (52 x 52 in).`,
    confidence: 'typical',
  },
  {
    id: 'be10',
    name: 'Beechcraft King Air 100',
    cls: TTP,
    typeCodes: ['BE10'],
    match: [/king ?air [ab]?100/],
    seats: 8,
    door: [27, 51, 'Airstair door'],
    cabin: [200, 54, 57],
    payloadLb: 2000,
    payloadConfidence: 'typical',
    note: PAX_NOTE,
    source: `${REF.globalair} (door 2 ft 3 in x 4 ft 3 in; cabin 16 ft 8 in x 4 ft 6 in x 4 ft 10 in).`,
    confidence: 'typical',
  },
  {
    id: 'b190',
    name: 'Beechcraft 1900',
    cls: TTP,
    typeCodes: ['B190'],
    match: [/\b1900[cd]?\b/],
    seats: 19,
    door: [52, 49, 'Cargo door'],
    cabin: [303, 54, 57],
    payloadLb: 5500,
    payloadConfidence: 'published',
    note: 'Takes 6 skids of 48 x 48 x 48 in per the operator sheet.',
    source: 'Cargo operator fleet sheet (payload 5,500 lb, 800 cu ft, door 49 x 52 in) and a second operator sheet (door 1.32 x 1.32 m); cabin 25 ft 3 in.',
    confidence: 'published',
  },
  {
    id: 'be99',
    name: 'Beechcraft 99',
    cls: TTP,
    typeCodes: ['BE99'],
    match: [/beech 99|\bbe-?99\b/],
    seats: 15,
    door: [48, 50, 'Cargo door'],
    cabin: [240, 54, 57],
    payloadLb: 3000,
    payloadConfidence: 'published',
    note: 'Takes 3 skids of 48 x 45 x 36 in per the operator sheet.',
    source: 'Two cargo operator fleet sheets (door 54 x 48 in and 50 x 50 in — the smaller of each is used; payload 3,000 to 3,600 lb; 450 cu ft). Cabin length not confirmed.',
    confidence: 'published',
  },
  {
    id: 'sw4',
    name: 'Fairchild Metro / Merlin',
    cls: TTP,
    typeCodes: ['SW4', 'SW3'],
    match: [/metro|merlin|\bsa-?22[67]/],
    seats: 19,
    door: [53, 51, 'Cargo door'],
    cabin: [305, 62, 57],
    payloadLb: 4500,
    payloadConfidence: 'published',
    note: 'Takes 6 skids of 48 x 45 x 36 in per the operator sheet. Merlins are the shorter executive version.',
    source: `Cargo operator fleet sheet (payload 4,500 lb, 630 cu ft, door 52 x 53 in) and ${REF.acs} (door 53 x 51 in).`,
    confidence: 'published',
  },
  {
    id: 'ac90',
    name: 'Turbo Commander',
    cls: TTP,
    typeCodes: ['AC90', 'AC95', 'AC6T'],
    match: [/turbo commander|commander (690|840|900|980|1000)/],
    seats: 7,
    door: [26, 47, 'Cabin door'],
    cabin: [171, 48, 53],
    payloadLb: 1800,
    payloadConfidence: 'typical',
    note: PAX_NOTE,
    source: 'Twin Commander specifications (cabin entry door 0.67 x 1.19 m; cabin 14.25 ft x 4.01 ft x 4.47 ft).',
    confidence: 'published',
  },
  {
    id: 'c408',
    name: 'Cessna SkyCourier',
    cls: TTP,
    typeCodes: ['C408'],
    match: [/skycourier|\bc-?408\b|cessna 408/],
    seats: 19,
    door: [87, 69, 'Cargo door'],
    cabin: [280, 77, 71],
    payloadLb: 6000,
    payloadConfidence: 'published',
    source: `${REF.textron} (cargo door 87 x 69 in; cabin 23 ft 4 in x 77 in x 71 in) and a cargo operator sheet (average payload 6,000 lb).`,
    confidence: 'published',
  },
  {
    id: 'sh36',
    name: 'Shorts 330 / 360',
    cls: TTP,
    typeCodes: ['SH36', 'SH33'],
    match: [/shorts|\bsd3|short bros/],
    seats: 30,
    door: [56, 66, 'Cargo door'],
    cabin: [320, 73, 73],
    payloadLb: 7000,
    payloadConfidence: 'typical',
    drawn: BOXY,
    source: `${REF.acs} (door 142 x 168 cm; hold 320 x 73 x 73 in; payload 7,496 lb).`,
    confidence: 'typical',
  },
  {
    id: 'c441',
    name: 'Cessna Conquest II',
    cls: TTP,
    typeCodes: ['C441'],
    match: [/conquest ii\b|\bc-?441\b|cessna 441/],
    seats: 8,
    door: [25, 51, 'Airstair door'],
    cabin: [155, 55, 52],
    payloadLb: 1800,
    payloadConfidence: 'estimate',
    note: PAX_NOTE,
    source: 'Cabin per aircraft listing data (12.9 ft x 4.6 ft x 4.3 ft). Door taken from the related Cessna 414/421; not confirmed.',
    confidence: 'estimate',
  },
  {
    id: 'c425',
    name: 'Cessna Conquest I',
    cls: TTP,
    typeCodes: ['C425'],
    match: [/conquest i\b|\bc-?425\b|cessna 425/],
    seats: 6,
    door: [23, 47, 'Airstair door'],
    cabin: [127, 55, 51],
    payloadLb: 1100,
    payloadConfidence: 'typical',
    note: PAX_NOTE,
    source: 'Charter operator sheet (cabin door 120 x 59 cm; payload about 500 kg); cabin 10.6 ft x 4.6 ft x 4.3 ft.',
    confidence: 'published',
  },
  {
    id: 'dhc6',
    name: 'DHC-6 Twin Otter',
    cls: TTP,
    typeCodes: ['DHC6'],
    match: [/twin otter|\bdhc-?6/],
    seats: 19,
    door: [56, 50, 'Cargo doors'],
    cabin: [222, 52, 59],
    payloadLb: 3000,
    payloadConfidence: 'typical',
    source: 'Viking / De Havilland Twin Otter specifications (left cabin doors 56 in wide x 50 in high; cabin 18 ft 6 in, 52.5 in wide at the floor, 59 in high).',
    confidence: 'published',
  },
  {
    id: 'dc3',
    name: 'Douglas DC-3 / Basler BT-67',
    cls: TTP,
    typeCodes: ['DC3', 'DC3T'],
    match: [/\bdc-?3\b|bt-?67/],
    seats: 19,
    door: [78, 70, 'Cargo door'],
    cabin: [506, 84, 78],
    payloadLb: 8000,
    payloadConfidence: 'typical',
    source: 'BT-67 operator sheet (max payload 10,000 lb; cargo door quoted as 78 x 92 in; cabin 42 ft 2 in long, 7 ft wide at the floor). Door height not confirmed.',
    confidence: 'estimate',
  },
  {
    id: 'mu2',
    name: 'Mitsubishi MU-2',
    cls: TTP,
    typeCodes: ['MU2'],
    match: [/\bmu-?2\b/],
    seats: 7,
    door: [27, 44, 'Cabin door'],
    cabin: [193, 56, 51],
    payloadLb: 1800,
    payloadConfidence: 'estimate',
    source: `${REF.globalair} (door 2 ft 3 in x 3 ft 8 in; long-body cabin 16 ft 1 in x 4 ft 8 in x 4 ft 3 in).`,
    confidence: 'typical',
  },
  {
    id: 'pa31t',
    name: 'Piper Cheyenne',
    cls: TTP,
    typeCodes: ['PAY1', 'PAY2', 'PAY3', 'PAY4'],
    match: [/cheyenne/],
    seats: 6,
    door: [28, 46, 'Cabin door'],
    cabin: [101, 50, 51],
    payloadLb: 1400,
    payloadConfidence: 'estimate',
    note: PAX_NOTE,
    source: 'Air-ambulance operator sheet (passenger door 28 x 46 in; Cheyenne II cabin 101 x 50 x 51.5 in).',
    confidence: 'published',
  },
  {
    id: 'p180',
    name: 'Piaggio P.180 Avanti',
    cls: TTP,
    typeCodes: ['P180'],
    match: [/piaggio|\bp\.?180/],
    seats: 7,
    door: [24, 53, 'Cabin door'],
    cabin: [177, 73, 69],
    payloadLb: 1800,
    payloadConfidence: 'estimate',
    note: PAX_NOTE,
    source: `Piaggio specification via a dealer sheet (cabin door 53 in high x 24 in wide); cabin per ${REF.globalair}.`,
    confidence: 'published',
  },
  {
    id: 'sc7',
    name: 'Short Skyvan',
    cls: TTP,
    typeCodes: ['SC7'],
    match: [/skyvan/],
    seats: 19,
    door: [77, 75, 'Rear ramp door'],
    cabin: [240, 75, 63],
    payloadLb: 4500,
    payloadConfidence: 'typical',
    drawn: BOXY,
    source: 'Charter spec sheet (rear door 195 x 190 cm; deck 6.1 m x 1.9 m x 1.6 m) and an operator page (payload 4,500 lb).',
    confidence: 'typical',
  },
  {
    id: 'cv',
    name: 'Convair 340 / 440 / 580',
    cls: TTP,
    typeCodes: ['CVLP', 'CVLT'],
    match: [/convair/],
    seats: 0,
    door: [118, 71, 'Cargo door'],
    cabin: [498, 93, 75],
    payloadLb: 14000,
    payloadConfidence: 'published',
    drawn: PROP_LINER,
    source: `Convair freighter operator sheet (cargo door 118 in wide x 71 in high; cargo bay 498 x 93 in; payload 14,500 lb) and ${REF.acs}.`,
    confidence: 'published',
  },
  {
    id: 'e120',
    name: 'Embraer EMB-120 Brasilia',
    cls: TTP,
    typeCodes: ['E120'],
    match: [/emb-?120|brasilia/],
    seats: 30,
    door: [54, 51, 'Cargo door'],
    cabin: [360, 83, 69],
    payloadLb: 7500,
    payloadConfidence: 'published',
    drawn: PROP_LINER,
    note: 'Takes 8 skids of 48 x 48 x 50 in per the operator sheet.',
    source: 'Cargo operator fleet sheet (payload 7,500 lb, 1,300 cu ft, door 51 x 54 in). Cabin size not confirmed.',
    confidence: 'published',
  },
  {
    id: 'large-ttp',
    name: 'Large twin turboprop (Saab 340 class)',
    cls: TTP,
    typeCodes: ['SF34'],
    match: [/large\/other twin turboprop|saab|\bsf-?340/],
    seats: 30,
    door: [53, 51, 'Cargo door'],
    cabin: [360, 85, 72],
    payloadLb: 7500,
    payloadConfidence: 'typical',
    note: 'The directory does not say which type this is — ask the operator.',
    source: 'Saab 340 freighter figures from a cargo operator fleet sheet (payload 7,500 lb, 1,200 cu ft, door 51 x 53 in) used as a stand-in for the class.',
    confidence: 'estimate',
  },

  // ───────────── Other prop ─────────────
  {
    id: 'dc6',
    name: 'Douglas DC-6 / C-118',
    cls: OP,
    typeCodes: ['DC6'],
    match: [/\bdc-?6|c-118/],
    seats: 0,
    door: [124, 70, 'Aft cargo door'],
    alt: [91, 67, 'Forward cargo door', 'loading through the forward door'],
    cabin: [780, 118, 78],
    payloadLb: 28000,
    payloadConfidence: 'published',
    drawn: PROP_LINER,
    source: 'DC-6 cargo operator sheet (aft main door 124 x 70 in; forward main 91 x 67 in; payload 28,000 lb). Cabin size not confirmed.',
    confidence: 'published',
  },

  // ───────────── Light jets ─────────────
  {
    id: 'e55p',
    name: 'Embraer Phenom 300',
    cls: LJ,
    typeCodes: ['E55P'],
    match: [/emb-?505|phenom 300/],
    seats: 7,
    door: [29, 56, 'Airstair door'],
    cabin: [206, 61, 59],
    payloadLb: 2400,
    payloadConfidence: 'estimate',
    source: `${REF.globalair} (door 2 ft 5 in x 4 ft 8 in; cabin 17 ft 2 in x 5 ft 1 in x 4 ft 11 in).`,
    confidence: 'typical',
  },
  {
    id: 'be40',
    name: 'Beechjet 400A / Hawker 400XP',
    cls: LJ,
    typeCodes: ['BE40'],
    match: [/be-?400|beechjet|hawker 400|mu-?300|nextant/],
    seats: 7,
    door: [29, 50, 'Airstair door'],
    cabin: [187, 59, 58],
    payloadLb: 1900,
    payloadConfidence: 'estimate',
    source: `${REF.globalair} (door 2 ft 5 in x 4 ft 2 in; cabin 15 ft 7 in x 4 ft 11 in x 4 ft 10 in).`,
    confidence: 'typical',
  },
  {
    id: 'lj35',
    name: 'Learjet 31 / 35 / 36',
    cls: LJ,
    typeCodes: ['LJ35', 'LJ36', 'LJ31'],
    match: [/learjet 3[156]|\blr-?3[156]\b|lear ?3[156]/],
    seats: 7,
    door: [36, 50, 'Cabin door'],
    cabin: [155, 59, 52],
    payloadLb: 2900,
    payloadConfidence: 'published',
    source: `${REF.globalair} and ${REF.conklin} (door 3 ft wide x 4 ft 2 in; cabin 12 ft 11 in x 4 ft 11 in x 4 ft 4 in); max payload 2,981 lb per a Learjet 35A broker sheet.`,
    confidence: 'typical',
  },
  {
    id: 'lj45',
    name: 'Learjet 40 / 45 / 75',
    cls: LJ,
    typeCodes: ['LJ45', 'LJ40', 'LJ75', 'LJ70'],
    match: [/\blr-?4[05]\b|learjet (4[05]|7[05])|lear ?(4[05]|7[05])/],
    seats: 8,
    door: [30, 56, 'Airstair door'],
    cabin: [237, 61, 59],
    payloadLb: 2100,
    payloadConfidence: 'estimate',
    source: `${REF.globalair} (door 2 ft 6 in x 4 ft 8 in; cabin 19 ft 9 in x 5 ft 1 in x 4 ft 11 in).`,
    confidence: 'typical',
  },
  {
    id: 'cj-large',
    name: 'Citation CJ3 / CJ4',
    cls: LJ,
    typeCodes: ['C25B', 'C25C'],
    match: [/525[bc]|\bcj-?[34]\b/],
    seats: 7,
    door: [24, 52, 'Airstair door'],
    cabin: [188, 58, 57],
    payloadLb: 1900,
    payloadConfidence: 'estimate',
    source: `${REF.globalair} (CJ3 door 2 ft x 4 ft 4 in; cabin 15 ft 8 in x 4 ft 10 in x 4 ft 9 in).`,
    confidence: 'typical',
  },
  {
    id: 'cj-small',
    name: 'Citation CJ1 / CJ2 / M2',
    cls: LJ,
    typeCodes: ['C525', 'C25A', 'C25M'],
    match: [/ce-?525|\bcj-?[12]?\b|citationjet|citation m2|citation 525/],
    seats: 5,
    door: [24, 52, 'Airstair door'],
    cabin: [132, 57, 56],
    payloadLb: 1400,
    payloadConfidence: 'estimate',
    source: `${REF.globalair} (door 2 ft x 4 ft 4 in; CJ1 cabin 11 ft x 4 ft 9 in x 4 ft 8 in).`,
    confidence: 'typical',
  },
  {
    id: 'pc24',
    name: 'Pilatus PC-24',
    cls: LJ,
    typeCodes: ['PC24'],
    match: [/pc-?24/],
    seats: 8,
    door: [49, 51, 'Cargo door'],
    cabin: [276, 67, 61],
    payloadLb: 2500,
    payloadConfidence: 'typical',
    source: 'Pilatus PC-24 technical data (cargo door 4 ft 1 in wide x 4 ft 3 in high; cabin 23 ft x 5 ft 7 in).',
    confidence: 'published',
  },
  {
    id: 'sf50',
    name: 'Cirrus Vision Jet',
    cls: LJ,
    typeCodes: ['SF50'],
    match: [/sf-?50|vision jet|cirrus vision/],
    seats: 5,
    door: [34, 42, 'Cabin door'],
    cabin: [138, 61, 49],
    cockpitInLength: true,
    payloadLb: 1000,
    payloadConfidence: 'estimate',
    source: 'Not confirmed.',
    confidence: 'estimate',
  },
  // A midsize jet, listed here so its pattern is tested before the looser
  // Citation V and Citation II patterns below.
  {
    id: 'c56x',
    name: 'Citation Excel / XLS',
    cls: MJ,
    typeCodes: ['C56X'],
    match: [/560xl|citation (xl|excel)|\bxls?\b/],
    seats: 8,
    door: [24, 54, 'Airstair door'],
    cabin: [210, 66, 68],
    payloadLb: 2400,
    payloadConfidence: 'estimate',
    source: 'Citation Excel operator spec sheets (cabin door 54 in high, 24 in wide; cabin 17.5 ft long, 5.7 ft high).',
    confidence: 'published',
  },
  {
    id: 'c560',
    name: 'Citation V / Ultra / Encore',
    cls: LJ,
    typeCodes: ['C560'],
    match: [/ce-?560|ce-?500-560|citation (v\b|ultra|encore)/],
    seats: 7,
    door: [24, 51, 'Airstair door'],
    cabin: [208, 58, 57],
    payloadLb: 2200,
    payloadConfidence: 'estimate',
    source: `${REF.globalair} (door 2 ft x 4 ft 3 in, shared with the Citation II; cabin 17 ft 4 in x 4 ft 10 in x 4 ft 10 in).`,
    confidence: 'typical',
  },
  {
    id: 'c550',
    name: 'Citation I / II / Bravo',
    cls: LJ,
    typeCodes: ['C550', 'C551', 'C500', 'C501', 'C55B', 'S550'],
    match: [/ce-?55[01]|ce-?50[01]|s550|citation (550|bravo|ii\b|i\b|s\/?ii)/],
    seats: 7,
    door: [24, 51, 'Airstair door'],
    cabin: [189, 56, 55],
    payloadLb: 2000,
    payloadConfidence: 'estimate',
    source: `${REF.globalair} (door 2 ft x 4 ft 3 in; cabin 15 ft 9 in x 4 ft 8 in x 4 ft 7 in).`,
    confidence: 'typical',
  },
  {
    id: 'e50p',
    name: 'Embraer Phenom 100',
    cls: LJ,
    typeCodes: ['E50P'],
    match: [/emb-?500|phenom 100/],
    seats: 4,
    door: [29, 58, 'Airstair door'],
    cabin: [132, 61, 59],
    payloadLb: 1400,
    payloadConfidence: 'estimate',
    source: 'Published Phenom 100 description (door 1.47 m high x 0.74 m wide; cabin 11 ft long).',
    confidence: 'typical',
  },
  {
    id: 'hdjt',
    name: 'HondaJet',
    cls: LJ,
    typeCodes: ['HDJT'],
    match: [/ha-?420|hondajet|honda jet/],
    seats: 5,
    door: [24, 48, 'Airstair door'],
    cabin: [147, 60, 58],
    payloadLb: 1200,
    payloadConfidence: 'estimate',
    source: 'Not confirmed.',
    confidence: 'estimate',
  },
  {
    id: 'prm1',
    name: 'Beechcraft Premier I',
    cls: LJ,
    typeCodes: ['PRM1'],
    match: [/\bra-?390|raythn-390|premier/],
    seats: 6,
    door: [24, 50, 'Airstair door'],
    cabin: [162, 66, 65],
    payloadLb: 1300,
    payloadConfidence: 'estimate',
    source: 'Not confirmed.',
    confidence: 'estimate',
  },
  {
    id: 'c510',
    name: 'Citation Mustang',
    cls: LJ,
    typeCodes: ['C510'],
    match: [/ce-?510|mustang/],
    seats: 4,
    door: [24, 47, 'Airstair door'],
    cabin: [117, 55, 54],
    payloadLb: 1100,
    payloadConfidence: 'estimate',
    source: 'Not confirmed.',
    confidence: 'estimate',
  },

  // ───────────── Midsize jets ─────────────
  {
    id: 'cl30',
    name: 'Challenger 300 / 350',
    cls: MJ,
    typeCodes: ['CL30', 'CL35'],
    match: [/bd-?100|challenger 3[05]0/],
    seats: 9,
    door: [30, 74, 'Airstair door'],
    cabin: [302, 86, 73],
    payloadLb: 3000,
    payloadConfidence: 'estimate',
    source: `${REF.globalair} and ${REF.conklin} (door 2 ft 6 in x 6 ft 2 in; cabin 25 ft 2 in x 7 ft 2 in x 6 ft 1 in).`,
    confidence: 'typical',
  },
  {
    id: 'c68a',
    name: 'Citation Latitude',
    cls: MJ,
    typeCodes: ['C68A'],
    match: [/680a|latitude/],
    seats: 8,
    door: [24, 60, 'Airstair door'],
    cabin: [262, 77, 72],
    payloadLb: 2500,
    payloadConfidence: 'estimate',
    source: 'Not confirmed.',
    confidence: 'estimate',
  },
  {
    id: 'c680',
    name: 'Citation Sovereign',
    cls: MJ,
    typeCodes: ['C680'],
    match: [/ce-?680|sovereign/],
    seats: 9,
    door: [24, 60, 'Airstair door'],
    cabin: [303, 66, 68],
    payloadLb: 2500,
    payloadConfidence: 'estimate',
    source: `Cabin per ${REF.conklin} (25.25 ft x 5.5 ft x 5.7 ft). Door size not confirmed.`,
    confidence: 'estimate',
  },
  {
    id: 'e545',
    name: 'Embraer Praetor 500 / 600 (Legacy 450 / 500)',
    cls: MJ,
    typeCodes: ['E545', 'E550'],
    match: [/emb-?(545|550)|praetor|legacy (450|500)/],
    seats: 8,
    door: [29, 60, 'Airstair door'],
    cabin: [288, 82, 72],
    payloadLb: 2800,
    payloadConfidence: 'estimate',
    source: `${REF.conklin} (door 2.4 ft x 5 ft). Cabin size not confirmed.`,
    confidence: 'typical',
  },
  {
    id: 'c700',
    name: 'Citation Longitude',
    cls: MJ,
    typeCodes: ['C700'],
    match: [/cessna-?700\b|longitude/],
    seats: 9,
    door: [24, 60, 'Airstair door'],
    cabin: [300, 77, 72],
    payloadLb: 2800,
    payloadConfidence: 'estimate',
    source: 'Not confirmed.',
    confidence: 'estimate',
  },
  {
    id: 'lj60',
    name: 'Learjet 60',
    cls: MJ,
    typeCodes: ['LJ60'],
    match: [/\blr-?60|learjet 60|lear ?60/],
    seats: 7,
    door: [24, 63, 'Airstair door'],
    cabin: [212, 71, 69],
    payloadLb: 2200,
    payloadConfidence: 'estimate',
    source: `${REF.globalair} (door 2 ft x 5 ft 3 in; cabin 17 ft 8 in x 5 ft 11 in x 5 ft 9 in).`,
    confidence: 'typical',
  },
  {
    id: 'c750',
    name: 'Citation X',
    cls: MJ,
    typeCodes: ['C750'],
    match: [/ce-?750|citation x\b/],
    seats: 8,
    door: [24, 60, 'Airstair door'],
    cabin: [282, 66, 68],
    payloadLb: 2300,
    payloadConfidence: 'estimate',
    source: 'Not confirmed.',
    confidence: 'estimate',
  },
  {
    id: 'h25b',
    name: 'Hawker 700 / 800 / 900',
    cls: MJ,
    typeCodes: ['H25B', 'H25A', 'H25C'],
    match: [/hawker[- ]?(7|8|9|1000)|hs-?125|bae-?125|^hawker$/],
    seats: 8,
    door: [27, 51, 'Airstair door'],
    cabin: [256, 72, 68],
    payloadLb: 2200,
    payloadConfidence: 'estimate',
    source: `${REF.globalair} (Hawker 800XP door 2 ft 3 in x 4 ft 3 in; cabin 21 ft 4 in x 6 ft x 5 ft 8 in).`,
    confidence: 'typical',
  },
  {
    id: 'galx',
    name: 'Gulfstream G200 / G280',
    cls: MJ,
    typeCodes: ['GALX', 'G280'],
    match: [/\bg-?200\b|ga-?200|\bg-?280\b/],
    seats: 9,
    door: [33, 72, 'Airstair door'],
    cabin: [310, 86, 73],
    payloadLb: 4000,
    payloadConfidence: 'estimate',
    source: `${REF.globalair} (door 2 ft 9 in x 6 ft; cabin 25 ft 10 in x 7 ft 2 in x 6 ft 1 in).`,
    confidence: 'typical',
  },
  {
    id: 'fa20',
    name: 'Dassault Falcon 20',
    cls: MJ,
    typeCodes: ['FA20'],
    match: [/falcon[- ]20\b|fan jet falcon|falcon 20-/],
    seats: 9,
    door: [74, 55, 'Cargo door (freighter)'],
    cabin: [240, 60, 56],
    payloadLb: 4500,
    payloadConfidence: 'published',
    note: 'Sizes are for the cargo version. A passenger Falcon 20 has only a narrow airstair door.',
    source: `Falcon 20 freighter operator sheet (main cargo door 74 x 55 in; cargo bay 240 x 60 x 56 in; max payload 5,800 lb) and ${REF.acs} (payload 4,499 lb).`,
    confidence: 'published',
  },
  {
    id: 'f900',
    name: 'Dassault Falcon 900',
    cls: HJ,
    typeCodes: ['F900'],
    match: [/falcon[- ]?900|amd-?50-900/],
    seats: 12,
    door: [31, 67, 'Airstair door'],
    cabin: [398, 92, 74],
    payloadLb: 4500,
    payloadConfidence: 'estimate',
    source: `${REF.conklin} (door 2.58 ft x 5.58 ft; cabin 33.2 ft x 7.66 ft x 6.16 ft).`,
    confidence: 'typical',
  },
  {
    id: 'fa50',
    name: 'Dassault Falcon 50',
    cls: MJ,
    typeCodes: ['FA50'],
    match: [/falcon[- ]?50|amd-?50/],
    seats: 9,
    door: [36, 60, 'Airstair door'],
    cabin: [281, 73, 68],
    payloadLb: 3000,
    payloadConfidence: 'estimate',
    source: 'Charter operator sheet (door 3 ft x 5 ft; cabin 23 ft 5 in x 6 ft 1 in x 5 ft 8 in).',
    confidence: 'typical',
  },
  {
    id: 'c650',
    name: 'Citation III / VI / VII',
    cls: MJ,
    typeCodes: ['C650'],
    match: [/ce-?650|citation (iii|vii?)\b/],
    seats: 8,
    door: [24, 54, 'Airstair door'],
    cabin: [220, 66, 68],
    payloadLb: 2000,
    payloadConfidence: 'estimate',
    source: 'Not confirmed.',
    confidence: 'estimate',
  },
  {
    id: 'lj55',
    name: 'Learjet 55',
    cls: MJ,
    typeCodes: ['LJ55'],
    match: [/\blr-?55|learjet 55|lear ?55/],
    seats: 7,
    door: [24, 63, 'Airstair door'],
    cabin: [163, 69, 67],
    payloadLb: 2000,
    payloadConfidence: 'estimate',
    source: `${REF.globalair} (door 2 ft x 5 ft 3 in; cabin 13 ft 7 in x 5 ft 9 in x 5 ft 7 in).`,
    confidence: 'typical',
  },

  // ───────────── Heavy jets ─────────────
  {
    id: 'glex',
    name: 'Bombardier Global',
    cls: HJ,
    typeCodes: ['GLEX', 'GL5T', 'GL6T', 'GL7T'],
    match: [/bd-?700|global (express|[5-8]\d00)/],
    seats: 13,
    door: [36, 74, 'Airstair door'],
    cabin: [580, 98, 75],
    payloadLb: 5500,
    payloadConfidence: 'estimate',
    source: `${REF.globalair} (door 3 ft x 6 ft 2 in; cabin 48 ft 4 in x 8 ft 2 in x 6 ft 3 in).`,
    confidence: 'typical',
  },
  {
    id: 'crj',
    name: 'Bombardier CRJ / Challenger 850',
    cls: HJ,
    typeCodes: ['CRJ2'],
    match: [/2b19|\bcrj|challenger 8[05]0/],
    seats: 50,
    door: [37, 68, 'Airstair door'],
    cabin: [581, 98, 73],
    payloadLb: 10000,
    payloadConfidence: 'estimate',
    source: `${REF.globalair} (door 3 ft 1 in x 5 ft 8 in; cabin 48 ft 5 in x 8 ft 2 in x 6 ft 1 in).`,
    confidence: 'typical',
  },
  {
    id: 'cl60',
    name: 'Challenger 600 / 604 / 605 / 650',
    cls: HJ,
    typeCodes: ['CL60'],
    match: [/2b16|2a12|\bcl-?60[145]|challenger 6/],
    seats: 10,
    door: [37, 70, 'Airstair door'],
    cabin: [341, 98, 73],
    payloadLb: 4500,
    payloadConfidence: 'estimate',
    source: `${REF.globalair} (door 3 ft 1 in x 5 ft 10 in; cabin 28 ft 5 in x 8 ft 2 in x 6 ft 1 in).`,
    confidence: 'typical',
  },
  {
    id: 'glf6',
    name: 'Gulfstream G650 / G500 / G600 / G700',
    cls: HJ,
    typeCodes: ['GLF6', 'GA5C', 'GA6C', 'GA7C', 'GA8C'],
    match: [/\bg-?vi\b|ga-?vi\b|gviii?\b|\bg-?650|\bg-?[78]00\b/],
    seats: 14,
    door: [36, 75, 'Airstair door'],
    cabin: [562, 102, 77],
    payloadLb: 6500,
    payloadConfidence: 'estimate',
    source: `${REF.globalair} (G650 door 3 ft x 6 ft 3 in; cabin 46 ft 10 in x 8 ft 6 in x 6 ft 5 in).`,
    confidence: 'typical',
  },
  {
    id: 'glf4',
    name: 'Gulfstream IV / G450',
    cls: HJ,
    typeCodes: ['GLF4', 'GLF3'],
    match: [/\bg-?iv\b|ga-?iv\b|\bgiv\b|giv-|\bg-?4[05]0\b|ga-?1159|gulfstream (iv|iii)\b/],
    seats: 13,
    door: [36, 60, 'Airstair door'],
    cabin: [484, 88, 74],
    payloadLb: 4000,
    payloadConfidence: 'estimate',
    source: `${REF.globalair} (door 3 ft x 5 ft; cabin 40 ft 4 in x 7 ft 4 in x 6 ft 2 in).`,
    confidence: 'typical',
  },
  {
    id: 'glf5',
    name: 'Gulfstream V / G550',
    cls: HJ,
    typeCodes: ['GLF5'],
    match: [/\bg-?v\b|ga-?v\b|\bgv\b|gv-|\bg-?5[05]0\b|gulfstream v\b/],
    seats: 14,
    door: [36, 60, 'Airstair door'],
    cabin: [527, 88, 74],
    payloadLb: 6000,
    payloadConfidence: 'estimate',
    source: `${REF.globalair} (door 3 ft x 5 ft; cabin 43 ft 11 in x 7 ft 4 in x 6 ft 2 in).`,
    confidence: 'typical',
  },
  {
    id: 'f2th',
    name: 'Dassault Falcon 2000',
    cls: HJ,
    typeCodes: ['F2TH'],
    match: [/falcon[- ]?2000/],
    seats: 10,
    door: [31, 67, 'Airstair door'],
    cabin: [314, 92, 74],
    payloadLb: 4500,
    payloadConfidence: 'estimate',
    source: 'Door taken from the Falcon 900, which shares the fuselage section; not confirmed for the 2000.',
    confidence: 'estimate',
  },
  {
    id: 'fa7x',
    name: 'Dassault Falcon 7X / 6X / 8X',
    cls: HJ,
    typeCodes: ['FA7X', 'FA8X', 'FA6X'],
    match: [/falcon[- ]?[678]x/],
    seats: 12,
    door: [31, 67, 'Airstair door'],
    cabin: [468, 92, 74],
    payloadLb: 5000,
    payloadConfidence: 'estimate',
    source: 'Not confirmed.',
    confidence: 'estimate',
  },
  {
    id: 'e135',
    name: 'Embraer ERJ-135 / 145 / Legacy 600',
    cls: HJ,
    typeCodes: ['E135', 'E145', 'E35L'],
    match: [/emb-?1[34]5|legacy (6\d0|shuttle)|embr\w+ legacy|\berj-?1[34]5/],
    seats: 37,
    door: [30, 68, 'Airstair door'],
    cabin: [504, 83, 72],
    payloadLb: 5000,
    payloadConfidence: 'estimate',
    source: `${REF.globalair} (Legacy 600 door 2 ft 6 in x 5 ft 8 in; cabin 42 ft x 6 ft 11 in x 6 ft).`,
    confidence: 'typical',
  },
  {
    id: 'b737',
    name: 'Narrow-body freighter (737 / 727 / MD-80 class)',
    cls: HJ,
    typeCodes: ['B733', 'B734', 'B735', 'B732', 'B722', 'B752', 'MD83', 'MD88', 'DC91'],
    match: [/boeing 7[2-5]7|\bb-?7[2-5]7|\bmd[- ]?8\d|\bdc-?9/],
    seats: 0,
    door: [140, 86, 'Main-deck cargo door (freighter)'],
    cabin: [960, 139, 84],
    payloadLb: 40000,
    payloadConfidence: 'typical',
    note: 'Sizes are for a freighter. A passenger airliner loads through belly holds only.',
    source: '737-400 freighter lessor and operator sheets (main-deck cargo door 140 x 86 in; payload about 45,000 lb). Other types in this group differ.',
    confidence: 'estimate',
  },
]

/** Class-level stand-ins, used when the exact type is unknown. */
const CLASS_SEEDS: Seed[] = [
  {
    id: 'class-single-piston',
    name: 'Single-engine piston',
    cls: SEP,
    typeCodes: ['C206', 'C172', 'C182', 'PA32', 'BE36', 'SR22'],
    match: [/single piston|single-engine piston|bonanza|cessna (172|182|206|207|210)|saratoga|cherokee|\bsr-?2[02]\b|\bc-?(172|182|206)\b/],
    seats: 4,
    door: [37, 41, 'Cabin / cargo door'],
    cabin: [100, 43, 49],
    payloadLb: 700,
    payloadConfidence: 'estimate',
    drawn: 'schematic-single-piston',
    note: 'Sized like a Cessna 206 with its double cargo door. Smaller singles take hand-carry freight only.',
    source: `Cessna 206 figures (${REF.conklin}: door 3.08 x 3.42 ft; ${REF.textron}: cabin 43 in wide, 50 in high) used as a stand-in for the class.`,
    confidence: 'estimate',
    classLevel: true,
  },
  {
    id: 'class-twin-piston',
    name: 'Twin piston',
    cls: TP,
    typeCodes: [],
    match: [/other piston twin|duchess|twin comanche/],
    seats: 5,
    door: [24, 36, 'Cabin door'],
    cabin: [100, 44, 45],
    payloadLb: 800,
    payloadConfidence: 'estimate',
    drawn: LOW_TWIN,
    source: 'A small light twin, sized conservatively. Not a specific type.',
    confidence: 'estimate',
    classLevel: true,
  },
  {
    id: 'class-single-turboprop',
    name: 'Single-engine turboprop',
    cls: SETP,
    typeCodes: [],
    match: [],
    seats: 6,
    door: [24, 46, 'Cabin door'],
    cabin: [150, 50, 50],
    payloadLb: 1000,
    payloadConfidence: 'estimate',
    source: 'Sized like the smaller pressurised singles, not a Caravan or PC-12. Not a specific type.',
    confidence: 'estimate',
    classLevel: true,
  },
  {
    id: 'class-twin-turboprop',
    name: 'Twin turboprop',
    cls: TTP,
    typeCodes: [],
    match: [/bandit|bandeirante|emb-?110/],
    seats: 7,
    door: [27, 51, 'Airstair door'],
    cabin: [150, 54, 57],
    payloadLb: 1500,
    payloadConfidence: 'estimate',
    source: 'Sized like a King Air 90. Not a specific type.',
    confidence: 'estimate',
    classLevel: true,
  },
  {
    id: 'class-light-jet',
    name: 'Light jet',
    cls: LJ,
    typeCodes: ['EA50', 'FA10'],
    match: [/\bea-?500|eclipse|falcon[- ]10\b|falcon 100|^(cessna )?citation$/],
    seats: 5,
    door: [24, 47, 'Airstair door'],
    cabin: [110, 55, 54],
    payloadLb: 1100,
    payloadConfidence: 'estimate',
    source: 'A small light jet, sized conservatively. Not a specific type.',
    confidence: 'estimate',
    classLevel: true,
  },
  {
    id: 'class-midsize-jet',
    name: 'Midsize jet',
    cls: MJ,
    typeCodes: ['H4T', 'G150', 'ASTR'],
    match: [/hawker[- ]?4000|\bg-?1[05]0\b|ga-?1[05]0|astra|\bia-?112/],
    seats: 8,
    door: [24, 54, 'Airstair door'],
    cabin: [200, 66, 68],
    payloadLb: 2000,
    payloadConfidence: 'estimate',
    source: 'Sized like a Citation Excel. Not a specific type.',
    confidence: 'estimate',
    classLevel: true,
  },
  {
    id: 'class-heavy-jet',
    name: 'Heavy jet',
    cls: HJ,
    typeCodes: ['J328', 'E170'],
    match: [/\bdo-?328|\berj-?170/],
    seats: 12,
    door: [30, 60, 'Airstair door'],
    cabin: [400, 85, 72],
    payloadLb: 4000,
    payloadConfidence: 'estimate',
    source: 'Sized like a large-cabin business jet. Not a specific type.',
    confidence: 'estimate',
    classLevel: true,
  },
  {
    id: 'class-other-prop',
    name: 'Large prop freighter',
    cls: OP,
    typeCodes: ['C46', 'C123', 'C119'],
    match: [/c-46|c-123|c-119/],
    seats: 0,
    door: [90, 67, 'Cargo door'],
    cabin: [480, 100, 78],
    payloadLb: 12000,
    payloadConfidence: 'estimate',
    drawn: PROP_LINER,
    source: 'A large piston freighter, sized conservatively. Not a specific type.',
    confidence: 'estimate',
    classLevel: true,
  },
]

/** Every type profile, in match order. */
export const AIRCRAFT_PROFILES: readonly AircraftProfile[] = SEEDS.map(build)

/** One stand-in per class. */
export const CLASS_PROFILES: readonly AircraftProfile[] = CLASS_SEEDS.map(build)

/** Type profiles followed by the class stand-ins. */
export const ALL_PROFILES: readonly AircraftProfile[] = [
  ...AIRCRAFT_PROFILES,
  ...CLASS_PROFILES,
]

const BY_ID = new Map(ALL_PROFILES.map((p) => [p.id, p]))
const BY_CODE = new Map<string, AircraftProfile>()
for (const p of ALL_PROFILES) {
  for (const c of p.typeCodes) if (!BY_CODE.has(c)) BY_CODE.set(c, p)
}
const BY_CLASS = new Map(CLASS_PROFILES.map((p) => [p.cls, p]))

export function profileById(id: string): AircraftProfile | null {
  return BY_ID.get(id) ?? null
}

/** The stand-in profile for a class. Every class has one. */
export function profileForClass(cls: AircraftClass): AircraftProfile {
  const p = BY_CLASS.get(cls)
  if (!p) throw new Error(`No class profile for ${cls}`)
  return p
}

/** Profile for an ICAO type designator such as "PA31" or "C208". */
export function profileForTypeCode(code: string | null | undefined): AircraftProfile | null {
  const key = String(code ?? '').trim().toUpperCase()
  if (!key) return null
  return BY_CODE.get(key) ?? null
}

function norm(model: string): string {
  return model.toLowerCase().replace(/\s+/g, ' ').trim()
}

/**
 * Profile for a directory model string ("Navajo / Chieftain", "BD-100-1A10")
 * or a type name ("King Air 350", "PC-12"). When nothing matches and the class
 * is known, the class stand-in is returned; otherwise null.
 */
export function profileForModel(
  model: string | null | undefined,
  cls?: AircraftClass | null,
): AircraftProfile | null {
  const text = norm(String(model ?? ''))
  if (text) {
    for (const p of ALL_PROFILES) {
      if (p.match.some((re) => re.test(text))) return p
    }
    const byCode = profileForTypeCode(text)
    if (byCode) return byCode
  }
  return cls ? profileForClass(cls) : null
}

/** Site paths of a profile's pictures. */
export function outlinePath(p: AircraftProfile): string {
  return `/aircraft/outlines/${p.picture.outline}.svg`
}

/** PNG tile of the same outline, for emails (mail clients do not draw SVG). */
export function emailTilePath(p: AircraftProfile): string {
  return `/aircraft/email/${p.picture.outline}.png`
}

const CLASS_RENDER: Partial<Record<AircraftClass, string>> = {
  'Twin turboprop': 'twin-turboprop',
  'Light jet': 'light-jet',
  'Midsize jet': 'midsize-jet',
  'Heavy jet': 'heavy-jet',
}

/**
 * The class picture (a picture, not a drawing) when the class has one: a
 * JetGrade render for four classes, a generated picture for the piston and
 * single-turboprop classes once it has been pulled into the app.
 */
export function classRenderPath(cls: AircraftClass, ext: 'webp' | 'jpg' = 'webp'): string | null {
  const stem = CLASS_RENDER[cls]
  if (stem) return `/aircraft/class/${stem}.${ext}`
  const made = generatedPicture(classPictureName(cls))
  return made ? (ext === 'jpg' ? made.email : made.src) : null
}

/** The line shown under any picture that is not a photo of the assigned aircraft. */
export function pictureCaption(p: AircraftProfile): string {
  const name = p.classLevel ? p.name.toLowerCase() : p.name
  return `Typical ${name} — the actual aircraft may differ`
}

export const CONFIDENCE_LABEL: Record<Confidence, string> = {
  published: 'Published sizes',
  typical: 'Typical sizes',
  estimate: 'Estimate — confirm with the operator',
}

/** "49 × 50 in" */
export function doorSizeLine(d: DoorSpec): string {
  return `${d.widthIn} × ${d.heightIn} in`
}

// ───────── Pictures a client is shown ─────────

/** A picture of a quoted type for a client email. */
export interface ClientAircraftPicture {
  /** Absolute address — a mail client cannot load a path on our site. */
  src: string
  alt: string
  /** "Typical <type> — the actual aircraft may differ". */
  caption: string
  width: number
  height: number
}

/** Size of the email tiles in public/aircraft/email. */
export const EMAIL_TILE_SIZE = { width: 640, height: 300 } as const

/**
 * "https://ofaops.onflyair.com" from any address on the public site. Null for
 * anything a client's mail app could not load: not https, or this computer.
 */
export function publicSiteOrigin(url: string | null | undefined): string | null {
  const raw = (url ?? '').trim()
  if (!raw) return null
  try {
    const u = new URL(raw)
    if (u.protocol !== 'https:') return null
    if (u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '[::1]') return null
    return u.origin
  } catch {
    return null
  }
}

/**
 * The picture for a quoted aircraft type in a client email, or null when we
 * have no profile for the type or no public address to load the picture from.
 * `siteUrl` is any https address on the app (the accept link, the tracking
 * link, the app address) — only its site is used.
 */
export function emailPictureFor(
  typeName: string | null | undefined,
  siteUrl: string | null | undefined,
): ClientAircraftPicture | null {
  const origin = publicSiteOrigin(siteUrl)
  if (!origin) return null
  const profile = profileForModel(typeName)
  if (!profile) return null
  const name = profile.classLevel ? profile.name.toLowerCase() : profile.name
  return {
    src: `${origin}${emailTilePath(profile)}`,
    alt: `Side view of a typical ${name}`,
    caption: pictureCaption(profile),
    ...EMAIL_TILE_SIZE,
  }
}
