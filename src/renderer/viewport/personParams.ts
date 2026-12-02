/**
 * Person anatomy parameter resolver — shared by the viewport person builder
 * (builders.ts) and future surface work (hair/colour layer, T3).
 *
 * PURE TypeScript: no three.js, no DOM, no Electron. Deterministic given
 * (assetId, spec measures, params). All units meters / radians.
 *
 * Coordinate & sizing conventions (match builders.ts):
 *   - origin at ground, +Y up, forward is −Z.
 *   - "W" widths are FULL X measurements (not half), "Z" depths likewise.
 *   - X widths scale with the asset's spec width unit (wUnit = specW / 0.30);
 *     Z depths are absolute meters.
 *   - Standing stack (sole flush at ankle height, as in the legacy builder):
 *     legLen (= thigh + shin) + torsoLen + neckH + headH === targetH.
 */

// ---------------------------------------------------------------------------
// Public vocabulary (kept identical to the main-repo contract)
// ---------------------------------------------------------------------------

export const BODY_TYPES = ['slim', 'lean', 'average', 'athletic', 'stocky', 'heavy', 'obese'] as const
export type BodyType = (typeof BODY_TYPES)[number]

export const HAIR_STYLES = ['auto', 'short', 'bun', 'bob', 'bald', 'grey'] as const
export type HairStyle = (typeof HAIR_STYLES)[number]

export const HEIGHT_SCALE_MIN = 0.75
export const HEIGHT_SCALE_MAX = 1.3
export const HEIGHT_METERS_MIN = 0.75
export const HEIGHT_METERS_MAX = 2.3
export const BUILD_SCALE_MIN = 0.7
export const BUILD_SCALE_MAX = 1.55

/** "auto" hair mapping consumed by the surface layer (T3). */
const AUTO_HAIR: Record<string, HairStyle> = {
  'person.man': 'short',
  'person.woman': 'bun',
  'person.child': 'short',
  'person.elderly': 'grey'
}

// ---------------------------------------------------------------------------
// Body-type multiplier table
// ---------------------------------------------------------------------------

export interface BodyTypeVector {
  shoulderX: number
  chestZ: number
  waistX: number
  waistZ: number
  /** Absolute +Z belly offset in meters (fat accumulates front, spine stays). */
  bellyCenterZ: number
  hipX: number
  hipZ: number
  upperLimbR: number
  lowerLimbR: number
  neckLenScale: number
}

const BODY_TYPE_TABLE: Record<BodyType, BodyTypeVector> = {
  slim: { shoulderX: 0.9, chestZ: 0.8, waistX: 0.8, waistZ: 0.74, bellyCenterZ: -0.008, hipX: 0.86, hipZ: 0.82, upperLimbR: 0.8, lowerLimbR: 0.92, neckLenScale: 1.12 },
  lean: { shoulderX: 0.95, chestZ: 0.9, waistX: 0.89, waistZ: 0.86, bellyCenterZ: -0.003, hipX: 0.93, hipZ: 0.91, upperLimbR: 0.9, lowerLimbR: 0.96, neckLenScale: 1.06 },
  average: { shoulderX: 1.0, chestZ: 1.0, waistX: 1.0, waistZ: 1.0, bellyCenterZ: 0, hipX: 1.0, hipZ: 1.0, upperLimbR: 1.0, lowerLimbR: 1.0, neckLenScale: 1.0 },
  athletic: { shoulderX: 1.18, chestZ: 1.18, waistX: 0.92, waistZ: 0.94, bellyCenterZ: 0, hipX: 0.98, hipZ: 1.02, upperLimbR: 1.18, lowerLimbR: 1.04, neckLenScale: 0.95 },
  stocky: { shoulderX: 1.1, chestZ: 1.16, waistX: 1.16, waistZ: 1.22, bellyCenterZ: 0.014, hipX: 1.12, hipZ: 1.16, upperLimbR: 1.14, lowerLimbR: 1.04, neckLenScale: 0.86 },
  heavy: { shoulderX: 1.08, chestZ: 1.22, waistX: 1.32, waistZ: 1.44, bellyCenterZ: 0.03, hipX: 1.22, hipZ: 1.3, upperLimbR: 1.24, lowerLimbR: 1.05, neckLenScale: 0.78 },
  obese: { shoulderX: 1.12, chestZ: 1.34, waistX: 1.5, waistZ: 1.68, bellyCenterZ: 0.052, hipX: 1.34, hipZ: 1.46, upperLimbR: 1.36, lowerLimbR: 1.07, neckLenScale: 0.68 }
}

/** Numeric `build` → body-type vector interpolation nodes (clamped outside). */
const BUILD_NODES: Array<[number, BodyType]> = [
  [0.7, 'slim'],
  [0.85, 'lean'],
  [1.0, 'average'],
  [1.18, 'stocky'],
  [1.35, 'heavy'],
  [1.55, 'obese']
]

// ---------------------------------------------------------------------------
// Archetype base measures (per asset)
// ---------------------------------------------------------------------------

interface Archetype {
  baseH: number
  /** Fallback for the asset spec's second width measure (footprint). */
  specW: number
  baseHeadH: number
  /** Full X widths at wUnit = 1. */
  shoulderW: number
  waistW: number
  hipW: number
  /** Absolute Z depths in meters. */
  chestZ: number
  waistZ: number
  hipZ: number
  bustProtrudeZ: number
  /** Fraction of (height − head − neck) given to the leg column. */
  legShare: number
  limbRScale: number
}

const ARCHETYPES: Record<string, Archetype> = {
  'person.man': {
    baseH: 1.78, specW: 0.3, baseHeadH: 0.232,
    shoulderW: 0.39, waistW: 0.285, hipW: 0.31,
    chestZ: 0.215, waistZ: 0.195, hipZ: 0.205,
    bustProtrudeZ: 0.008, legShare: 0.56, limbRScale: 1.0
  },
  'person.woman': {
    baseH: 1.65, specW: 0.28, baseHeadH: 0.214,
    shoulderW: 0.343, waistW: 0.227, hipW: 0.359,
    chestZ: 0.185, waistZ: 0.16, hipZ: 0.205,
    bustProtrudeZ: 0.038, legShare: 0.56, limbRScale: 0.84
  },
  'person.child': {
    baseH: 1.2, specW: 0.22, baseHeadH: 0.214,
    shoulderW: 0.32, waistW: 0.266, hipW: 0.28,
    chestZ: 0.155, waistZ: 0.155, hipZ: 0.16,
    bustProtrudeZ: 0.004, legShare: 0.5, limbRScale: 0.72
  },
  'person.elderly': {
    baseH: 1.68, specW: 0.3, baseHeadH: 0.226,
    shoulderW: 0.355, waistW: 0.295, hipW: 0.315,
    chestZ: 0.205, waistZ: 0.205, hipZ: 0.205,
    bustProtrudeZ: 0.008, legShare: 0.55, limbRScale: 0.88
  }
}

// Allometry exponents (length ∝ hRatio^exp; smaller = body parts shrink less
// than total height). Head exponent is gate-driven: the total-height/head
// locks at height 0.80/1.20 require ≤ 0.146 (the 0.22 draft missed ≤ 6.9).
const HEAD_ALLO_EXP = 0.14
const NECK_ALLO_EXP = 0.35
const FOOT_ALLO_EXP = 0.4

/** Elderly compound stance (bone-angle layer, attenuated per pose — never baked into mesh vertices). */
export const ELDERLY_POSE = {
  thoracicPitch: 0.2,
  neckPitch: -0.18,
  kneeFlex: 0.08,
  shoulderDroop: 0.07,
  /** Vertical height the bent stack loses, pre-compensated into leg/torso (62/38). */
  heightComp: 0.028
} as const

/** Per-gait attenuation weights for the elderly compound stance. */
export function elderlyPoseWeight(gait: string): { thoracic: number; knee: number } {
  switch (gait) {
    case 'sit':
      return { thoracic: 0.55, knee: 0 }
    case 'crouch':
    case 'fall':
      return { thoracic: 0.4, knee: 0 }
    case 'lie':
      return { thoracic: 0, knee: 0 }
    default: // stand / gesture / walk / jog / run
      return { thoracic: 1.0, knee: 1.0 }
  }
}

// ---------------------------------------------------------------------------
// Resolution
// ---------------------------------------------------------------------------

export interface PersonParamsInput {
  height?: number | string
  build?: number | string
  bodyType?: number | string
  heightMeters?: number | string
  hair?: number | string
  color?: number | string
}

/** Measures read from the asset spec (second width = footprint). */
export interface PersonSpecMeasures {
  height: number
  footprint: number
}

export interface PersonAnatomy {
  assetId: string
  targetH: number
  headH: number
  headW: number
  neckH: number
  footH: number
  /** Hip-pivot height above the sole (thigh + shin; foot rides flush). */
  legLen: number
  thighLen: number
  shinLen: number
  torsoLen: number
  shoulderW: number
  waistW: number
  hipW: number
  chestZ: number
  waistZ: number
  hipZ: number
  bustZ: number
  /** +Z belly center offset in meters. */
  bellyZ: number
  upperArmR: number
  lowerArmR: number
  thighR: number
  calfR: number
  isWoman: boolean
  isChild: boolean
  isElderly: boolean
  bodyType: BodyType
  resolvedHair: HairStyle
  rawColor?: string
}

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v))

function numParam(params: PersonParamsInput | undefined, key: keyof PersonParamsInput): number | undefined {
  const v = params?.[key]
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined
}

function strParam(params: PersonParamsInput | undefined, key: keyof PersonParamsInput): string | undefined {
  const v = params?.[key]
  return typeof v === 'string' ? v : undefined
}

function isBodyType(v: string): v is BodyType {
  return (BODY_TYPES as readonly string[]).includes(v)
}

/** Piecewise-linear interpolation between body-type vectors on the build axis. */
function vectorForBuild(build: number): BodyTypeVector {
  const b = clamp(build, BUILD_SCALE_MIN, BUILD_SCALE_MAX)
  const keys = Object.keys(BODY_TYPE_TABLE.average) as Array<keyof BodyTypeVector>
  const out = {} as BodyTypeVector
  for (let i = 0; i < BUILD_NODES.length - 1; i++) {
    const [b0, t0] = BUILD_NODES[i]!
    const [b1, t1] = BUILD_NODES[i + 1]!
    if (b >= b0 && b <= b1) {
      const f = (b - b0) / (b1 - b0)
      const v0 = BODY_TYPE_TABLE[t0]
      const v1 = BODY_TYPE_TABLE[t1]
      for (const k of keys) out[k] = v0[k] + (v1[k] - v0[k]) * f
      return out
    }
  }
  // Unreachable: BUILD_NODES spans [BUILD_SCALE_MIN, BUILD_SCALE_MAX] fully.
  return { ...BODY_TYPE_TABLE.average }
}

/** bodyType × optional numeric build fine-tune (+ child damping). */
function resolveVector(assetId: string, params: PersonParamsInput | undefined): BodyTypeVector {
  const buildRaw = numParam(params, 'build')
  const bodyRaw = strParam(params, 'bodyType')
  let vec: BodyTypeVector
  if (bodyRaw !== undefined && isBodyType(bodyRaw)) {
    const base = { ...BODY_TYPE_TABLE[bodyRaw] }
    if (buildRaw !== undefined) {
      // Fine tune around the chosen vector; lower limbs barely respond.
      const fine = 1 + (clamp(buildRaw, BUILD_SCALE_MIN, BUILD_SCALE_MAX) - 1) * 0.55
      const keys: Array<keyof BodyTypeVector> = ['shoulderX', 'chestZ', 'waistX', 'waistZ', 'hipX', 'hipZ', 'upperLimbR']
      for (const k of keys) base[k] *= fine
      base.lowerLimbR *= 1 + (fine - 1) * 0.25
    }
    vec = base
  } else if (buildRaw !== undefined) {
    vec = vectorForBuild(buildRaw)
  } else {
    vec = { ...BODY_TYPE_TABLE.average }
  }
  if (assetId === 'person.child') {
    vec.bellyCenterZ *= 0.55
    vec.shoulderX = 1 + (vec.shoulderX - 1) * 0.5
  }
  return vec
}

/**
 * Resolve the full anatomy for a person asset.
 * @param assetId e.g. 'person.man' (unknown person.* ids fall back to spec measures)
 * @param spec    asset catalog measures (height + footprint as the width unit)
 * @param params  entity params (height, heightMeters, build, bodyType, hair, color)
 */
export function resolvePersonSpec(
  assetId: string,
  spec: PersonSpecMeasures,
  params?: PersonParamsInput
): PersonAnatomy {
  const arch = ARCHETYPES[assetId] ?? { ...ARCHETYPES['person.man']! }
  const baseH = spec.height > 0 ? spec.height : arch.baseH
  const specW = spec.footprint > 0 ? spec.footprint : arch.specW
  const wUnit = specW / 0.3
  const isWoman = assetId === 'person.woman'
  const isChild = assetId === 'person.child'
  const isElderly = assetId === 'person.elderly'

  const vec = resolveVector(assetId, params)

  // --- total height (heightMeters wins over the height multiplier) --------
  const hMulRaw = numParam(params, 'height') ?? 1
  const metersRaw = numParam(params, 'heightMeters')
  const targetH =
    metersRaw !== undefined
      ? clamp(metersRaw, HEIGHT_METERS_MIN, HEIGHT_METERS_MAX)
      : baseH * clamp(hMulRaw, HEIGHT_SCALE_MIN, HEIGHT_SCALE_MAX)
  const hRatio = targetH / baseH

  // --- allometric segments -------------------------------------------------
  const baseNeckH = baseH * 0.045
  const baseFootH = baseH * 0.042
  const headH = arch.baseHeadH * Math.pow(hRatio, HEAD_ALLO_EXP)
  const headW = headH * (isChild ? 0.785 : 0.74)
  const neckH = baseNeckH * Math.pow(hRatio, NECK_ALLO_EXP) * vec.neckLenScale
  const footH = baseFootH * Math.pow(hRatio, FOOT_ALLO_EXP)

  // --- leg / torso split ----------------------------------------------------
  // The foot rides flush at ankle height inside the leg column (legacy
  // builder convention), so the stack is legLen + torsoLen + neckH + headH
  // === targetH (+ elderly bend compensation absorbed by the bent pose).
  const remainingH = targetH - headH - neckH
  const baseRem = baseH - arch.baseHeadH - baseNeckH
  const baseLeg = baseRem * arch.legShare
  const deltaRem = remainingH + (isElderly ? ELDERLY_POSE.heightComp : 0) - baseRem
  const legLen = clamp(baseLeg + deltaRem * 0.62, remainingH * 0.42, remainingH * 0.64)
  const torsoLen = remainingH + (isElderly ? ELDERLY_POSE.heightComp : 0) - legLen
  const thighLen = legLen * 0.53
  const shinLen = legLen * 0.47

  // --- widths & depths ------------------------------------------------------
  const shoulderW = arch.shoulderW * wUnit * vec.shoulderX
  const waistW = arch.waistW * wUnit * vec.waistX
  const hipW = arch.hipW * wUnit * vec.hipX
  const chestZ = arch.chestZ * vec.chestZ
  const waistZ = arch.waistZ * vec.waistZ
  const hipZ = arch.hipZ * vec.hipZ

  // --- limbs (upper follows upperLimbR; wrist/ankle follow lowerLimbR) -----
  const upperArmR = 0.055 * hRatio * arch.limbRScale * vec.upperLimbR
  const lowerArmR = upperArmR * 0.62 * (vec.lowerLimbR / vec.upperLimbR)
  const thighR = 0.075 * hRatio * arch.limbRScale * vec.upperLimbR
  const calfR = thighR * 0.52 * (vec.lowerLimbR / vec.upperLimbR)

  const hairRaw = strParam(params, 'hair')
  const resolvedHair: HairStyle =
    hairRaw !== undefined && (HAIR_STYLES as readonly string[]).includes(hairRaw) && hairRaw !== 'auto'
      ? (hairRaw as HairStyle)
      : AUTO_HAIR[assetId] ?? 'short'
  const colorRaw = strParam(params, 'color')

  return {
    assetId,
    targetH,
    headH,
    headW,
    neckH,
    footH,
    legLen,
    thighLen,
    shinLen,
    torsoLen,
    shoulderW,
    waistW,
    hipW,
    chestZ,
    waistZ,
    hipZ,
    bustZ: arch.bustProtrudeZ,
    bellyZ: vec.bellyCenterZ,
    upperArmR,
    lowerArmR,
    thighR,
    calfR,
    isWoman,
    isChild,
    isElderly,
    bodyType: resolveVectorKey(params) ?? 'average',
    resolvedHair,
    rawColor: colorRaw
  }
}

/** Best-effort body-type echo (undefined when resolved from a numeric build). */
function resolveVectorKey(params: PersonParamsInput | undefined): BodyType | undefined {
  const raw = strParam(params, 'bodyType')
  return raw !== undefined && isBodyType(raw) ? raw : undefined
}
