/**
 * Geometric invariants for the procedural person rig across gaits.
 *
 * Coordinate convention (matches builders.ts): +Y up, FORWARD IS -Z.
 * These tests pin the crouch/squat depth, forward torso lean, knee placement,
 * foot grounding, and animation determinism so a shallow or backward-leaning
 * crouch (the December 2026 regression) cannot ship again.
 */
import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import { buildAsset } from '../builders'
import { ShotEvaluator } from '@engine/evaluate'
import { createEntity, createProject } from '@engine/schema'
import type { GaitId } from '@engine/types'

const PEOPLE = ['person.man', 'person.woman', 'person.child', 'person.elderly'] as const

const STAND = { gait: 'stand' as GaitId, phase: 0, speed: 0, distance: 0, time: 0 }
const SIT = { gait: 'sit' as GaitId, phase: 0, speed: 0, distance: 0, time: 0 }
const CROUCH = { gait: 'crouch' as GaitId, phase: 0, speed: 0, distance: 0, time: 0 }

interface PersonRig {
  root: THREE.Group
  pelvis: THREE.Group
  torso: THREE.Group
  head: THREE.Group
  hipL: THREE.Group
  hipR: THREE.Group
  kneeL: THREE.Group
  kneeR: THREE.Group
}

function isGroup(o: THREE.Object3D): o is THREE.Group {
  return (o as THREE.Group).isGroup === true
}

/** Navigate the rig built by buildPerson: group → root → pelvis → joints. */
function personRig(group: THREE.Group): PersonRig {
  const root = group.children[0] as THREE.Group
  const pelvis = root.children[0] as THREE.Group
  const pelvisGroups = pelvis.children.filter(isGroup)
  const torso = pelvisGroups.find((g) => g.position.x === 0)!
  const hips = pelvisGroups.filter((g) => g !== torso)
  const hipL = hips.find((g) => g.position.x < 0)!
  const hipR = hips.find((g) => g.position.x > 0)!
  const kneeL = hipL.children.filter(isGroup)[0]!
  const kneeR = hipR.children.filter(isGroup)[0]!
  const head = torso.children.filter(isGroup)[0]!
  return { root, pelvis, torso, head, hipL, hipR, kneeL, kneeR }
}

interface PoseMeasure {
  minY: number
  maxY: number
  pelvisY: number
  headZ: number
  kneeLZ: number
  kneeRZ: number
}

/** World-space measurements of the posed figure (group not scene-mounted). */
function measure(group: THREE.Group, rig: PersonRig): PoseMeasure {
  group.updateMatrixWorld(true)
  const box = new THREE.Box3().setFromObject(group)
  const pelvis = rig.pelvis.getWorldPosition(new THREE.Vector3())
  const head = rig.head.getWorldPosition(new THREE.Vector3())
  const kneeL = rig.kneeL.getWorldPosition(new THREE.Vector3())
  const kneeR = rig.kneeR.getWorldPosition(new THREE.Vector3())
  return {
    minY: box.min.y,
    maxY: box.max.y,
    pelvisY: pelvis.y,
    headZ: head.z,
    kneeLZ: kneeL.z,
    kneeRZ: kneeR.z
  }
}

function posedMeasure(assetId: string, input: typeof STAND): { m: PoseMeasure; scale: number } {
  const asset = buildAsset(assetId)
  asset.animate!(input)
  const scale = asset.height / 1.78
  return { m: measure(asset.group, personRig(asset.group)), scale }
}

/** Local matrices in deterministic traversal order, for element-wise compare. */
function collectMatrices(group: THREE.Group): number[][] {
  group.updateMatrixWorld(true)
  const out: number[][] = []
  group.traverse((o) => out.push(Array.from(o.matrix.elements)))
  return out
}

describe('person crouch pose geometry', () => {
  for (const assetId of PEOPLE) {
    it(`${assetId}: crouch sinks, leans forward, knees ahead, feet grounded`, () => {
      const stand = posedMeasure(assetId, STAND)
      const crouch = posedMeasure(assetId, CROUCH)
      const sit = posedMeasure(assetId, SIT)
      const { scale } = stand

      // Head top must drop at least 28% versus standing.
      expect(crouch.m.maxY).toBeLessThanOrEqual(stand.m.maxY * 0.72)

      // Pelvis sinks to under half its standing height, and lower than sitting.
      expect(crouch.m.pelvisY).toBeLessThanOrEqual(stand.m.pelvisY * 0.48)
      expect(crouch.m.pelvisY).toBeLessThan(sit.m.pelvisY)

      // Both knees ahead of the body (-Z forward).
      expect(crouch.m.kneeLZ).toBeLessThan(-0.25 * scale)
      expect(crouch.m.kneeRZ).toBeLessThan(-0.25 * scale)

      // Torso leans FORWARD: head center clearly ahead of origin (-Z).
      expect(crouch.m.headZ).toBeLessThan(-0.2 * scale)

      // Feet grounded within tolerance (no floating, no sinking below ground).
      expect(crouch.m.minY).toBeGreaterThanOrEqual(-0.03 * scale)
      expect(crouch.m.minY).toBeLessThanOrEqual(0.03 * scale)
    })
  }

  it('all-zero joint overrides produce matrices identical to no overrides', () => {
    for (const assetId of PEOPLE) {
      const a = buildAsset(assetId)
      a.animate!({ ...CROUCH, overrides: undefined })
      const b = buildAsset(assetId)
      b.animate!({
        ...CROUCH,
        overrides: { hipLX: 0, hipRX: 0, kneeL: 0, kneeR: 0, torsoX: 0 }
      })
      const ma = collectMatrices(a.group)
      const mb = collectMatrices(b.group)
      expect(mb.length).toBe(ma.length)
      for (let i = 0; i < ma.length; i++) {
        for (let e = 0; e < 16; e++) {
          expect(Math.abs(mb[i]![e]! - ma[i]![e]!)).toBeLessThan(1e-12)
        }
      }
    }
  })

  it('ShotEvaluator: static entity with pose crouch and zero joint params → gait crouch, joints undefined', () => {
    const doc = createProject('CrouchJointTest')
    const scene = doc.scenes[0]!
    const shot = scene.shots[0]!
    const entity = createEntity('person.man', 'Man', { x: 0, y: 0, z: 0 })
    entity.params = {
      color: '#3a5a40',
      pose: 'crouch',
      joint_hipLX: 0,
      joint_hipRX: 0,
      joint_kneeL: 0,
      joint_kneeR: 0,
      joint_torsoX: 0
    }
    scene.entities.push(entity)
    const ev = new ShotEvaluator(scene, shot)
    const st = ev.evaluate(0.5).entities.find((e) => e.entityId === entity.id)!
    expect(st.gait).toBe('crouch')
    expect(st.joints).toBeUndefined()
  })

  it('crouch walking (speed>0) swings hips symmetrically: phase 0.25 mirrors 0.75', () => {
    for (const assetId of PEOPLE) {
      const a = buildAsset(assetId)
      a.animate!({ gait: 'crouch', phase: 0.25, speed: 0.5, distance: 0, time: 0 })
      const rigA = personRig(a.group)
      const hipLA = rigA.hipL.rotation.x
      const hipRA = rigA.hipR.rotation.x
      const b = buildAsset(assetId)
      b.animate!({ gait: 'crouch', phase: 0.75, speed: 0.5, distance: 0, time: 0 })
      const rigB = personRig(b.group)
      const hipLB = rigB.hipL.rotation.x
      const hipRB = rigB.hipR.rotation.x
      expect(hipLA).toBeCloseTo(hipRB, 10)
      expect(hipRA).toBeCloseTo(hipLB, 10)
      // Swing amplitude around the static crouch angles is 0.25 rad.
      expect((hipLA - hipLB) / 2).toBeCloseTo(0.25, 6)
    }
  })
})

// ---------------------------------------------------------------------------
// T1 anatomy gates (person-anatomy-v2) — pure geometry invariants.
// Mesh-name contract with builders.ts buildPerson: torso meshes are named
// pPelvis*/pLumbar*/pWaist*/pRib*/pBust*, arms pArmU*/pArmL*, legs
// pThigh*/pShin*/pFoot*, head pHead*, neck pNeck*.
// ---------------------------------------------------------------------------

import { Box3, Vector3 } from 'three'

const NOMINAL_H: Record<string, number> = {
  'person.man': 1.78,
  'person.woman': 1.65,
  'person.child': 1.2,
  'person.elderly': 1.68
}

/** Step 0 baseline: buildPerson('person.man') stand Box3 total X width at 428f75b. */
const MAN_X_BASELINE = 0.484

const TORSO_RE = /^p(Pelvis|Lumbar|Waist|Rib|Bust)/
const HEAD_RE = /^pHead/
const BUST_RE = /^pBust/

function meshesUnder(root: THREE.Object3D, re: RegExp): THREE.Mesh[] {
  const out: THREE.Mesh[] = []
  root.traverse((o) => {
    const mesh = o as THREE.Mesh
    if ((mesh.isMesh ?? false) && re.test(mesh.name)) out.push(mesh)
  })
  return out
}

interface Box2 {
  minX: number
  maxX: number
  minZ: number
  maxZ: number
  minY: number
  maxY: number
}

/** Union of mesh world boxes clipped to the world-y band [y0, y1]. */
function bandBox(group: THREE.Group, meshes: THREE.Mesh[], y0: number, y1: number): Box2 {
  group.updateMatrixWorld(true)
  const out = { minX: Infinity, maxX: -Infinity, minZ: Infinity, maxZ: -Infinity, minY: Infinity, maxY: -Infinity }
  const tmp = new Box3()
  const v = new Vector3()
  let any = false
  for (const mesh of meshes) {
    tmp.setFromObject(mesh)
    if (tmp.max.y < y0 || tmp.min.y > y1) continue
    any = true
    out.minX = Math.min(out.minX, tmp.min.x)
    out.maxX = Math.max(out.maxX, tmp.max.x)
    out.minZ = Math.min(out.minZ, tmp.min.z)
    out.maxZ = Math.max(out.maxZ, tmp.max.z)
    out.minY = Math.min(out.minY, Math.max(tmp.min.y, y0))
    out.maxY = Math.max(out.maxY, Math.min(tmp.max.y, y1))
    void v
  }
  expect(any).toBe(true)
  return out
}

function wholeBox(group: THREE.Group): Box3 {
  group.updateMatrixWorld(true)
  return new Box3().setFromObject(group)
}

/**
 * Max radial distance (sqrt(x²+z²)) of geometry vertices whose local y lies
 * in the normalized fraction range [f0, f1] of the mesh's local box. Used for
 * wrist/ankle radii on tapered limbs, where Box3 only reports the widest end.
 */
function sliceRadius(mesh: THREE.Mesh, f0: number, f1: number): number {
  mesh.updateWorldMatrix(true, false)
  const pos = mesh.geometry.getAttribute('position')
  let minY = Infinity
  let maxY = -Infinity
  for (let i = 0; i < pos.count; i++) {
    const y = pos.getY(i)
    if (y < minY) minY = y
    if (y > maxY) maxY = y
  }
  const y0 = minY + (maxY - minY) * f0
  const y1 = minY + (maxY - minY) * f1
  let max = 0
  for (let i = 0; i < pos.count; i++) {
    const y = pos.getY(i)
    if (y < y0 || y > y1) continue
    const r = Math.hypot(pos.getX(i), pos.getZ(i))
    if (r > max) max = r
  }
  return max
}

/**
 * Inner (min world-x) surface edge of the right-arm meshes across the world-y
 * band [y0, y1]. CylinderGeometry only carries rim vertex rows (heightSegments
 * = 1), so per-row inner edges are collected and interpolated linearly along
 * the limb axis — exact for a straight tapered segment.
 */
function armInnerX(group: THREE.Group, meshes: THREE.Mesh[], y0: number, y1: number): number {
  group.updateMatrixWorld(true)
  const v = new Vector3()
  const rows = new Map<number, { y: number; x: number }>()
  for (const mesh of meshes) {
    const pos = mesh.geometry.getAttribute('position')
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld)
      const key = Math.round(v.y * 1e4)
      const row = rows.get(key)
      if (row === undefined) rows.set(key, { y: v.y, x: v.x })
      else if (v.x < row.x) row.x = v.x
    }
  }
  const sorted = [...rows.values()].sort((a, b) => a.y - b.y)
  expect(sorted.length).toBeGreaterThanOrEqual(2)
  const lo = sorted[0]!.y
  const hi = sorted[sorted.length - 1]!.y
  const innerAt = (y: number): number => {
    const yy = Math.min(hi, Math.max(lo, y))
    for (let i = 0; i < sorted.length - 1; i++) {
      const a = sorted[i]!
      const b = sorted[i + 1]!
      if (yy >= a.y && yy <= b.y) {
        const f = b.y === a.y ? 0 : (yy - a.y) / (b.y - a.y)
        return a.x + (b.x - a.x) * f
      }
    }
    return sorted[sorted.length - 1]!.x
  }
  const samples = [Math.max(y0, lo), Math.min(y1, hi)]
  for (const row of sorted) {
    if (row.y >= y0 && row.y <= y1) samples.push(row.y)
  }
  return Math.min(...samples.map(innerAt))
}

interface AnatomyProbe {
  H: number
  minY: number
  widthX: number
  shoulderW: number
  waistW: number
  hipW: number
  waistFrontZ: number
  waistBackZ: number
  bellyZ: number
  chestFrontZ: number
  chestFrontNoBustZ: number
  headH: number
  headW: number
  armInnerWaist: number
  armInnerHip: number
  wristR: number
  ankleR: number
  torsoRotX: number
  headRotX: number
  kneeFlexL: number
  kneeFlexR: number
}

/** Build + pose an asset and probe all gate-relevant measures (stand unless said). */
function probe(assetId: string, params?: Record<string, number | string>, gait: GaitId = 'stand'): AnatomyProbe {
  const asset = buildAsset(assetId, params)
  asset.animate!({ gait, phase: 0, speed: 0, distance: 0, time: 0 })
  const group = asset.group
  const rig = personRig(group)
  const box = wholeBox(group)
  const H = box.max.y
  // Torso bands (fractions of standing total height).
  const shoulder = bandBox(group, meshesUnder(group, TORSO_RE), H * 0.72, H * 0.82)
  const waist = bandBox(group, meshesUnder(group, TORSO_RE), H * 0.5, H * 0.56)
  const hip = bandBox(group, meshesUnder(group, TORSO_RE), H * 0.38, H * 0.47)
  const chest = bandBox(group, meshesUnder(group, TORSO_RE), H * 0.7, H * 0.78)
  const chestNoBust = bandBox(group, meshesUnder(group, TORSO_RE).filter((m) => !BUST_RE.test(m.name)), H * 0.7, H * 0.78)
  const headMeshes = meshesUnder(group, HEAD_RE)
  const headBox = bandBox(group, headMeshes, -100, 100)
  // Right arm only: vertex-true inner edges at the waist and hip bands.
  const armMeshesR = meshesUnder(group, /^pArm(Upper|Lower)_R$/)
  // Wrist = bottom slice of one lower-arm mesh; ankle = bottom slice of a shin.
  const armL = meshesUnder(group, /^pArmL/)[0]!
  const shin = meshesUnder(group, /^pShin/)[0]!
  return {
    H,
    minY: box.min.y,
    widthX: box.max.x - box.min.x,
    shoulderW: shoulder.maxX - shoulder.minX,
    waistW: waist.maxX - waist.minX,
    hipW: hip.maxX - hip.minX,
    waistFrontZ: waist.maxZ,
    waistBackZ: waist.minZ,
    bellyZ: waist.maxZ - waist.minZ,
    chestFrontZ: chest.maxZ,
    chestFrontNoBustZ: chestNoBust.maxZ,
    headH: headBox.maxY - headBox.minY,
    headW: headBox.maxX - headBox.minX,
    armInnerWaist: armInnerX(group, armMeshesR, H * 0.5, H * 0.56),
    armInnerHip: armInnerX(group, armMeshesR, H * 0.38, H * 0.47),
    wristR: sliceRadius(armL, 0, 0.25),
    ankleR: sliceRadius(shin, 0, 0.25),
    torsoRotX: rig.torso.rotation.x,
    headRotX: rig.head.rotation.x,
    kneeFlexL: -rig.kneeL.rotation.x,
    kneeFlexR: -rig.kneeR.rotation.x
  }
}

describe('T1 gate 1: sexed torso slices & negative space', () => {
  const man = () => probe('person.man')
  const woman = () => probe('person.woman')

  it('man: shoulder-dominant torso (shoulderW/hipW >= 1.22, waistW/hipW >= 0.85)', () => {
    const m = man()
    expect(m.shoulderW / m.hipW).toBeGreaterThanOrEqual(1.22)
    expect(m.waistW / m.hipW).toBeGreaterThanOrEqual(0.85)
  })

  it('woman: hip-dominant torso (shoulderW/hipW <= 0.98, waistW/hipW <= 0.75)', () => {
    const w = woman()
    expect(w.shoulderW / w.hipW).toBeLessThanOrEqual(0.98)
    expect(w.waistW / w.hipW).toBeLessThanOrEqual(0.75)
  })

  it('shoulder/hip ratio separates the sexes by >= 0.24', () => {
    const m = man()
    const w = woman()
    expect(m.shoulderW / m.hipW - w.shoulderW / w.hipW).toBeGreaterThanOrEqual(0.24)
  })

  it('woman shoulders narrower & hips wider than man in absolute meters', () => {
    const m = man()
    const w = woman()
    expect(w.shoulderW).toBeLessThanOrEqual(m.shoulderW * 0.86)
    expect(w.hipW).toBeGreaterThanOrEqual(m.hipW * 1.06)
  })

  it('height-normalized woman waist <= 0.85 of man waist', () => {
    const m = man()
    const w = woman()
    expect((w.waistW * 1.78) / 1.65).toBeLessThanOrEqual(m.waistW * 0.85)
  })

  it('woman stand: visible waist negative space between arm and waist (>= 8% waistW)', () => {
    const w = woman()
    // Right-side gap: arm union box inner edge at the waist band minus torso
    // waist outer edge (torso is centered, so outer edge = waistW / 2).
    const gap = w.armInnerWaist - w.waistW / 2
    expect(gap).toBeGreaterThanOrEqual(w.waistW * 0.08)
  })

  it('woman bust protrusion beyond ribcage front exceeds man by >= 0.025m', () => {
    const m = man()
    const w = woman()
    const protW = w.chestFrontZ - w.chestFrontNoBustZ
    const protM = m.chestFrontZ - m.chestFrontNoBustZ
    expect(protW - protM).toBeGreaterThanOrEqual(0.025)
  })
})

describe('T1 gate 3: child head ratio, allometry, heightMeters, nominal locks', () => {
  it('child: totalH/headH in [5.2, 6.0] and shoulderW/headW <= 1.55 (man >= 2.05)', () => {
    const c = probe('person.child')
    expect(c.H / c.headH).toBeGreaterThanOrEqual(5.2)
    expect(c.H / c.headH).toBeLessThanOrEqual(6.0)
    expect(c.shoulderW / c.headW).toBeLessThanOrEqual(1.55)
    const m = probe('person.man')
    expect(m.shoulderW / m.headW).toBeGreaterThanOrEqual(2.05)
  })

  it('man height 1.20 vs 0.80: total ratio ~1.5 but head ratio <= 1.12 (allometric)', () => {
    const tall = probe('person.man', { height: 1.2 })
    const small = probe('person.man', { height: 0.8 })
    expect(tall.H / small.H).toBeGreaterThan(1.45)
    expect(tall.H / small.H).toBeLessThan(1.55)
    expect(tall.headH / small.headH).toBeLessThanOrEqual(1.12)
    expect(tall.H / tall.headH).toBeGreaterThanOrEqual(8.2)
    expect(small.H / small.headH).toBeLessThanOrEqual(6.9)
  })

  it('heightMeters overrides height multiplier: 1.92m final standing height', () => {
    const p = probe('person.man', { height: 0.85, heightMeters: 1.92 })
    expect(Math.abs(p.H - 1.92)).toBeLessThanOrEqual(0.025)
  })

  it('defaults: feet grounded (|minY| <= 0.002), nominal heights ±2.5cm, man width within ±5% of baseline', () => {
    for (const assetId of PEOPLE) {
      const p = probe(assetId)
      expect(Math.abs(p.minY), `${assetId} minY`).toBeLessThanOrEqual(0.002)
      expect(Math.abs(p.H - NOMINAL_H[assetId]!), `${assetId} height`).toBeLessThanOrEqual(0.025)
    }
    const man = probe('person.man')
    expect(Math.abs(man.widthX - MAN_X_BASELINE)).toBeLessThanOrEqual(MAN_X_BASELINE * 0.05)
  })
})

describe('T1 gate 4: anisotropic fat vs athletic/slim separation', () => {
  const heavy = () => probe('person.man', { bodyType: 'heavy' })
  const heavyBuild = () => probe('person.man', { build: 1.35 })
  const slim = () => probe('person.man', { bodyType: 'slim' })
  const slimBuild = () => probe('person.man', { build: 0.75 })
  const athletic = () => probe('person.man', { bodyType: 'athletic' })

  const bellyGain = (fat: AnatomyProbe, thin: AnatomyProbe): number => fat.bellyZ / thin.bellyZ - 1

  it('belly Z-thickness gain >= 55% (heavy vs slim, bodyType and numeric build)', () => {
    expect(bellyGain(heavy(), slim())).toBeGreaterThanOrEqual(0.55)
    expect(bellyGain(heavyBuild(), slimBuild())).toBeGreaterThanOrEqual(0.55)
  })

  it('belly gain is front-dominant: +Z front edge gain >= 2.0x back edge gain', () => {
    for (const [fat, thin] of [
      [heavy(), slim()],
      [heavyBuild(), slimBuild()]
    ] as [AnatomyProbe, AnatomyProbe][]) {
      const dFront = fat.waistFrontZ - thin.waistFrontZ
      const dBack = Math.abs(fat.waistBackZ - thin.waistBackZ)
      expect(dFront).toBeGreaterThan(0)
      expect(dFront).toBeGreaterThanOrEqual(2.0 * dBack)
    }
  })

  it('wrists & ankles barely grow: radius gain <= 15%', () => {
    for (const [fat, thin] of [
      [heavy(), slim()],
      [heavyBuild(), slimBuild()]
    ] as [AnatomyProbe, AnatomyProbe][]) {
      expect(fat.wristR / thin.wristR).toBeLessThanOrEqual(1.15)
      expect(fat.ankleR / thin.ankleR).toBeLessThanOrEqual(1.15)
    }
  })

  it('athletic vs heavy: shoulderW/waistW ratio gap >= 0.25', () => {
    const a = athletic()
    const h = heavy()
    expect(a.shoulderW / a.waistW - h.shoulderW / h.waistW).toBeGreaterThanOrEqual(0.25)
  })
})

describe('T1 gate 5: elderly compound posture, no-clipping, grounding', () => {
  it('elderly stand: thoracic pitch [0.15,0.26], level gaze |headWorldPitch| <= 0.08, knee flex [0.05,0.12]', () => {
    const asset = buildAsset('person.elderly')
    asset.animate!(STAND)
    const rig = personRig(asset.group)
    expect(rig.torso.rotation.x).toBeGreaterThanOrEqual(0.15)
    expect(rig.torso.rotation.x).toBeLessThanOrEqual(0.26)
    const headWorldPitch = rig.torso.rotation.x + rig.head.rotation.x
    expect(Math.abs(headWorldPitch)).toBeLessThanOrEqual(0.08)
    expect(-rig.kneeL.rotation.x).toBeGreaterThanOrEqual(0.05)
    expect(-rig.kneeL.rotation.x).toBeLessThanOrEqual(0.12)
    expect(-rig.kneeR.rotation.x).toBeGreaterThanOrEqual(0.05)
    expect(-rig.kneeR.rotation.x).toBeLessThanOrEqual(0.12)
  })

  it('elderly lie: body rests on the ground (contact gap <= 0.03m, no bridge)', () => {
    const asset = buildAsset('person.elderly')
    asset.animate!({ gait: 'lie', phase: 0, speed: 0, distance: 0, time: 0 })
    const box = wholeBox(asset.group)
    expect(box.min.y).toBeGreaterThanOrEqual(-0.01)
    expect(box.min.y).toBeLessThanOrEqual(0.03)
  })

  it('no arm-into-torso penetration at waist/hip for 4 archetypes x {slim,average,heavy,obese}', () => {
    for (const assetId of PEOPLE) {
      for (const bodyType of ['slim', 'average', 'heavy', 'obese']) {
        const p = probe(assetId, { bodyType })
        // Right-side penetration: torso outer edge (centered → half width)
        // minus the vertex-true arm inner edge at the same band.
        const penWaist = p.waistW / 2 - p.armInnerWaist
        expect(penWaist, `${assetId} ${bodyType} waist`).toBeLessThanOrEqual(0.005)
        const penHip = p.hipW / 2 - p.armInnerHip
        expect(penHip, `${assetId} ${bodyType} hip`).toBeLessThanOrEqual(0.005)
      }
    }
  })

  it('grounding: man at heights {0.8,1.0,1.2} and child: stand/crouch soles within 1cm', () => {
    const soleOf = (assetId: string, params: Record<string, number | string> | undefined, gait: GaitId): number => {
      const asset = buildAsset(assetId, params)
      asset.animate!({ gait, phase: 0, speed: 0, distance: 0, time: 0 })
      return wholeBox(asset.group).min.y
    }
    for (const h of [0.8, 1.0, 1.2]) {
      for (const gait of ['stand', 'crouch'] as GaitId[]) {
        const minY = soleOf('person.man', { height: h }, gait)
        expect(Math.abs(minY), `man h=${h} ${gait}`).toBeLessThanOrEqual(0.01)
      }
    }
    for (const gait of ['stand', 'crouch'] as GaitId[]) {
      const minY = soleOf('person.child', undefined, gait)
      expect(Math.abs(minY), `child ${gait}`).toBeLessThanOrEqual(0.01)
    }
  })

  it('sit: thigh underside matches anatomy-derived seat height, soles grounded (<=2cm float)', () => {
    for (const assetId of ['person.man', 'person.child'] as const) {
      const stand = buildAsset(assetId)
      stand.animate!(STAND)
      const sr = personRig(stand.group)
      const sHipY = sr.pelvis.getWorldPosition(new Vector3()).y
      const sKneeY = sr.kneeL.getWorldPosition(new Vector3()).y
      const shinLen = sKneeY // sole sits flush at ankle level in stand
      // One thigh only — the L/R union box would span both legs.
      const thighBox = bandBox(stand.group, meshesUnder(stand.group, /^pThigh_R$/), -100, 100)
      const thighR = (thighBox.maxX - thighBox.minX) / 2
      const asset = buildAsset(assetId)
      asset.animate!(SIT)
      const box = wholeBox(asset.group)
      const thighBoxSit = bandBox(asset.group, meshesUnder(asset.group, /^pThigh/), -100, 100)
      const expectedThighBottom = shinLen - thighR
      expect(Math.abs(thighBoxSit.minY - expectedThighBottom), `${assetId} seat`).toBeLessThanOrEqual(0.02)
      expect(Math.abs(box.min.y), `${assetId} sit sole`).toBeLessThanOrEqual(0.02)
      expect(Math.abs(box.min.y), `${assetId} sit not sunk`).toBeLessThanOrEqual(0.02)
      void sHipY
    }
  })
})
