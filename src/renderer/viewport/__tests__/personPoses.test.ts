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
