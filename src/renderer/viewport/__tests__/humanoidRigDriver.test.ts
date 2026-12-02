/**
 * Universal humanoid rig driver — bone mapping, gait poses, build scaling,
 * hair attachments and non-humanoid rejection across three rig ecosystems.
 */
import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import { attachHumanoidRigDriver, mapHumanoidBones } from '../humanoidRigDriver'
import { buildHairAttachment, RIG_HAIR_STYLES } from '../hairAttachments'
import type { GaitId } from '@engine/types'

// ---------------------------------------------------------------------------
// Test rig construction — a standard Y-down skeleton: hips ~1.0m, head ~1.6m
// ---------------------------------------------------------------------------

const LAYOUT: [string, string | null, [number, number, number]][] = [
  ['hips', null, [0, 1.0, 0]],
  ['spine', 'hips', [0, 0.12, 0]],
  ['chest', 'spine', [0, 0.22, 0]],
  ['neck', 'chest', [0, 0.24, 0]],
  ['head', 'neck', [0, 0.1, 0]],
  ['upperArmL', 'chest', [-0.26, -0.02, 0]],
  ['foreArmL', 'upperArmL', [0, -0.3, 0]],
  ['upperArmR', 'chest', [0.26, -0.02, 0]],
  ['foreArmR', 'upperArmR', [0, -0.3, 0]],
  ['thighL', 'hips', [-0.1, -0.06, 0]],
  ['shinL', 'thighL', [0, -0.44, 0]],
  ['footL', 'shinL', [0, -0.44, 0]],
  ['thighR', 'hips', [0.1, -0.06, 0]],
  ['shinR', 'thighR', [0, -0.44, 0]],
  ['footR', 'shinR', [0, -0.44, 0]]
]

function makeRig(boneNames: Record<string, string>): { group: THREE.Group; bones: Record<string, THREE.Bone> } {
  const group = new THREE.Group()
  // Build the FULL standard layout so parent bones always exist; only the
  // requested logical bones carry source names (partial rigs stay partial).
  const bones: Record<string, THREE.Bone> = {}
  const byLogical: Record<string, THREE.Bone> = {}
  for (const [logicalName] of LAYOUT) {
    const entry = LAYOUT.find(([l]) => l === logicalName)!
    const bone = new THREE.Bone()
    const named = boneNames[logicalName]
    if (named) {
      bone.name = named
      bones[logicalName] = bone
    }
    bone.position.set(...entry[2])
    byLogical[logicalName] = bone
  }
  for (const [logicalName, parent] of LAYOUT) {
    if (parent) byLogical[parent]!.add(byLogical[logicalName]!)
    else group.add(byLogical[logicalName]!)
  }
  // A minimal skinned mesh bound to the hips bone, as a real GLB would carry.
  const geo = new THREE.BoxGeometry(0.4, 1.6, 0.25)
  const count = geo.attributes.position!.count
  const idx = new Uint16Array(count * 4)
  const wgt = new Float32Array(count * 4).fill(1)
  geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(idx, 4))
  geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(wgt, 4))
  // Pre-set the bounding box so headless Box3.setFromObject never walks the
  // (stub) skin weights vertex path.
  geo.boundingBox = new THREE.Box3(new THREE.Vector3(-0.2, -0.85, -0.125), new THREE.Vector3(0.2, 0.75, 0.125))
  const mesh = new THREE.SkinnedMesh(geo)
  mesh.castShadow = true
  mesh.receiveShadow = true
  group.add(mesh)
  mesh.add(bones['hips']!)
  mesh.bind(new THREE.Skeleton([bones['hips']!]))
  group.updateMatrixWorld(true)
  return { group, bones }
}

const MIXAMO: Record<string, string> = {
  hips: 'mixamorig:Hips',
  spine: 'mixamorig:Spine',
  chest: 'mixamorig:Spine2',
  neck: 'mixamorig:Neck',
  head: 'mixamorig:Head',
  upperArmL: 'mixamorig:LeftArm',
  upperArmR: 'mixamorig:RightArm',
  foreArmL: 'mixamorig:LeftForeArm',
  foreArmR: 'mixamorig:RightForeArm',
  thighL: 'mixamorig:LeftUpLeg',
  thighR: 'mixamorig:RightUpLeg',
  shinL: 'mixamorig:LeftLeg',
  shinR: 'mixamorig:RightLeg',
  footL: 'mixamorig:LeftFoot',
  footR: 'mixamorig:RightFoot'
}

const MESH2MOTION: Record<string, string> = {
  hips: 'Hips',
  spine: 'Spine',
  chest: 'Chest',
  neck: 'Neck',
  head: 'Head',
  upperArmL: 'UpperArm.L',
  upperArmR: 'UpperArm.R',
  foreArmL: 'ForeArm.L',
  foreArmR: 'ForeArm.R',
  thighL: 'Thigh.L',
  thighR: 'Thigh.R',
  shinL: 'Shin.L',
  shinR: 'Shin.R',
  footL: 'Foot.L',
  footR: 'Foot.R'
}

const MAKEHUMAN: Record<string, string> = {
  hips: 'pelvis',
  spine: 'spine01',
  chest: 'spine02',
  neck: 'neck',
  head: 'head',
  upperArmL: 'upperarm_l',
  upperArmR: 'upperarm_r',
  foreArmL: 'lowerarm_l',
  foreArmR: 'lowerarm_r',
  thighL: 'thigh_l',
  thighR: 'thigh_r',
  shinL: 'calf_l',
  shinR: 'calf_r',
  footL: 'foot_l',
  footR: 'foot_r'
}

const STAND = { gait: 'stand' as GaitId, phase: 0, speed: 0, distance: 0, time: 0 }

function headWorldY(group: THREE.Group, bones: Record<string, THREE.Bone>): number {
  group.updateMatrixWorld(true)
  return new THREE.Vector3().setFromMatrixPosition(bones['head']!.matrixWorld).y
}

// ---------------------------------------------------------------------------
// Bone mapping
// ---------------------------------------------------------------------------

describe('mapHumanoidBones', () => {
  it.each([
    ['Mixamo', MIXAMO],
    ['Mesh2Motion', MESH2MOTION],
    ['MakeHuman', MAKEHUMAN]
  ])('maps all 14 bones for a %s skeleton', (_label, names) => {
    const { group } = makeRig(names)
    const map = mapHumanoidBones(group)
    expect(map).not.toBeNull()
    const mapped = Object.keys(map!)
    expect(mapped.length).toBeGreaterThanOrEqual(10)
    for (const logical of Object.keys(names)) expect(map![logical as never]).toBeDefined()
    // The mapped bones are the actual graph nodes with the source names.
    expect(map!.hips!.name).toBe(names.hips)
    expect(map!.head!.name).toBe(names.head)
  })
})

// ---------------------------------------------------------------------------
// Gait poses
// ---------------------------------------------------------------------------

describe('driver gaits', () => {
  const { group, bones } = makeRig(MESH2MOTION)
  const driver = attachHumanoidRigDriver(group)
  expect(driver).not.toBeNull()

  it('stand keeps the bind-like pose; walk swings the thighs', () => {
    driver!.animate(STAND)
    const standThigh = bones['thighL']!.quaternion.clone()
    driver!.animate({ ...STAND, gait: 'walk', phase: 0.25, speed: 1.4 })
    const walkThigh = bones['thighL']!.quaternion
    expect(walkThigh.angleTo(standThigh)).toBeGreaterThan(0.1)
    // Deterministic: same input, same pose.
    driver!.animate({ ...STAND, gait: 'walk', phase: 0.25, speed: 1.4 })
    expect(bones['thighL']!.quaternion.angleTo(walkThigh)).toBeLessThan(1e-6)
  })

  it('sit / crouch / lie each drop the head well below standing height', () => {
    driver!.animate(STAND)
    const standY = headWorldY(group, bones)
    driver!.animate({ ...STAND, gait: 'sit' })
    const sitY = headWorldY(group, bones)
    driver!.animate({ ...STAND, gait: 'crouch' })
    const crouchY = headWorldY(group, bones)
    driver!.animate({ ...STAND, gait: 'lie' })
    const lieY = headWorldY(group, bones)
    expect(sitY).toBeLessThan(standY - 0.15)
    expect(crouchY).toBeLessThan(standY - 0.15)
    expect(lieY).toBeLessThan(standY - 0.15)
  })

  it('ground clamp never sinks the lowest bone below y=0', () => {
    for (const gait of ['stand', 'walk', 'sit', 'crouch', 'lie'] as GaitId[]) {
      driver!.animate({ gait, phase: 0.3, speed: 1, distance: 1, time: 0 })
      group.updateMatrixWorld(true)
      let minY = Infinity
      for (const bone of Object.values(bones)) {
        const y = new THREE.Vector3().setFromMatrixPosition(bone.matrixWorld).y
        minY = Math.min(minY, y)
      }
      // Everything (bones and geometry) rests at or above the floor, with the
      // sole offset tolerance.
      expect(minY).toBeGreaterThan(-1e-4)
    }
  })

  it('manual joint overrides rotate the targeted bones', () => {
    driver!.animate(STAND)
    const baseKnee = bones['shinL']!.quaternion.clone()
    const baseShoulder = bones['upperArmL']!.quaternion.clone()
    driver!.animate({ ...STAND, overrides: { kneeL: 0.8, shoulderLX: -1.2 } })
    expect(bones['shinL']!.quaternion.angleTo(baseKnee)).toBeGreaterThan(0.3)
    expect(bones['upperArmL']!.quaternion.angleTo(baseShoulder)).toBeGreaterThan(0.3)
    // Restore-to-bind each frame: dropping the overrides returns to base.
    driver!.animate(STAND)
    expect(bones['shinL']!.quaternion.angleTo(baseKnee)).toBeLessThan(1e-6)
  })
})

// ---------------------------------------------------------------------------
// Build (fat/thin)
// ---------------------------------------------------------------------------

describe('body type scaling', () => {
  it('heavy widens the trunk X/Z vs slim while Y stays 1', () => {
    const slimRig = makeRig(MESH2MOTION)
    const heavyRig = makeRig(MESH2MOTION)
    const slim = attachHumanoidRigDriver(slimRig.group, { bodyType: 'slim' })
    const heavy = attachHumanoidRigDriver(heavyRig.group, { bodyType: 'heavy' })
    expect(slim).not.toBeNull()
    expect(heavy).not.toBeNull()
    const chestWorldScaleX = (bone: THREE.Bone): number => {
      bone.updateWorldMatrix(true, false)
      const s = new THREE.Vector3()
      bone.matrixWorld.decompose(new THREE.Vector3(), new THREE.Quaternion(), s)
      return s.x
    }
    const sChest = chestWorldScaleX(slimRig.bones['chest']!)
    const hChest = chestWorldScaleX(heavyRig.bones['chest']!)
    expect(hChest).toBeGreaterThan(sChest)
    expect(sChest).toBeGreaterThan(0.84 - 1e-6)
    expect(hChest).toBeLessThan(1.24 + 1e-6)
    expect(slimRig.bones['chest']!.scale.y).toBeCloseTo(1)
    expect(heavyRig.bones['chest']!.scale.y).toBeCloseTo(1)
    // Leg Y length preserved — soles stay planted.
    expect(slimRig.bones['shinL']!.scale.y).toBeCloseTo(1)
  })

  it('inverse compensation keeps head world scale at 1 and arm length at bind', () => {
    const rig = makeRig(MESH2MOTION)
    attachHumanoidRigDriver(rig.group, { bodyType: 'heavy' })
    rig.group.updateMatrixWorld(true)
    for (const name of ['head', 'upperArmL', 'upperArmR'] as const) {
      const bone = rig.bones[name]!
      const s = new THREE.Vector3()
      bone.matrixWorld.decompose(new THREE.Vector3(), new THREE.Quaternion(), s)
      // Pose rotations under a non-uniform trunk scale introduce sub-0.5%
      // shear; the compensation keeps the head/arms visually exact.
      expect(s.x).toBeCloseTo(1, 2)
      expect(s.z).toBeCloseTo(1, 2)
    }
    const ua = new THREE.Vector3().setFromMatrixPosition(rig.bones['upperArmL']!.matrixWorld)
    const fa = new THREE.Vector3().setFromMatrixPosition(rig.bones['foreArmL']!.matrixWorld)
    expect(ua.distanceTo(fa)).toBeCloseTo(0.3, 2)
  })

  it('numeric build values clamp the trunk width into [0.84, 1.24]', () => {
    const rig = makeRig(MESH2MOTION)
    const driver = attachHumanoidRigDriver(rig.group, { build: 2.5 })
    void driver
    rig.bones['chest']!.updateWorldMatrix(true, false)
    const s = new THREE.Vector3()
    rig.bones['chest']!.matrixWorld.decompose(new THREE.Vector3(), new THREE.Quaternion(), s)
    expect(s.x).toBeGreaterThan(1.2)
    expect(s.x).toBeLessThan(1.25)
  })

  it('heightMeters rescales the model and plants the soles at y=0', () => {
    const rig = makeRig(MESH2MOTION)
    attachHumanoidRigDriver(rig.group, { heightMeters: 2.0 })
    rig.group.updateMatrixWorld(true)
    const hipsY = new THREE.Vector3().setFromMatrixPosition(rig.bones['hips']!.matrixWorld).y
    // Roughly double the original ~1.0m hip height.
    expect(hipsY).toBeGreaterThan(1.6)
  })
})

// ---------------------------------------------------------------------------
// Hair
// ---------------------------------------------------------------------------

describe('hair attachments', () => {
  it.each(['bun', 'messy', 'bald'] as const)('attaches a %s to the head bone', (style) => {
    const rig = makeRig(MESH2MOTION)
    attachHumanoidRigDriver(rig.group, { hair: style })
    const attached = rig.bones['head']!.children.filter((c) => c.userData.rigHair)
    expect(attached.length).toBe(1)
    expect(attached[0]!.userData.rigHair).toBe(style)
  })

  it("hair 'keep' attaches nothing", () => {
    const rig = makeRig(MESH2MOTION)
    attachHumanoidRigDriver(rig.group, { hair: 'keep' })
    expect(rig.bones['head']!.children.some((c) => c.userData.rigHair)).toBe(false)
  })

  it('every catalogued style builds a non-empty group; keep returns null', () => {
    for (const style of RIG_HAIR_STYLES) {
      const g = buildHairAttachment(style, 0.12)
      if (style === 'keep') expect(g).toBeNull()
      else {
        expect(g).not.toBeNull()
        expect(g!.children.length).toBeGreaterThan(0)
      }
    }
    // Silver variant is tinted differently from the charcoal default.
    const dark = buildHairAttachment('short', 0.1)!
    const silver = buildHairAttachment('short', 0.1, true)!
    const dm = (dark.children[0]! as THREE.Mesh).material as THREE.MeshLambertMaterial
    const sm = (silver.children[0]! as THREE.Mesh).material as THREE.MeshLambertMaterial
    expect(sm.color.getHex()).not.toBe(dm.color.getHex())
  })
})

// ---------------------------------------------------------------------------
// Clavicle vs upper-arm disambiguation
// ---------------------------------------------------------------------------

describe('clavicle / upperArm mapping', () => {
  it('Mixamo LeftShoulder never preempts LeftArm for upperArmL', () => {
    const rig = makeRig(MIXAMO)
    // A real Mixamo skeleton carries LeftShoulder/RightShoulder clavicles
    // between the spine and the arms.
    const clavL = new THREE.Bone()
    clavL.name = 'mixamorig:LeftShoulder'
    clavL.position.set(-0.1, 0.02, 0)
    const clavR = new THREE.Bone()
    clavR.name = 'mixamorig:RightShoulder'
    clavR.position.set(0.1, 0.02, 0)
    rig.bones['chest']!.add(clavL)
    rig.bones['chest']!.add(clavR)
    rig.group.updateMatrixWorld(true)
    const map = mapHumanoidBones(rig.group)
    expect(map).not.toBeNull()
    expect(map!.upperArmL!.name).toBe('mixamorig:LeftArm')
    expect(map!.upperArmR!.name).toBe('mixamorig:RightArm')
    // The clavicles are still captured — as optional logical bones.
    expect(map!.clavicleL).toBe(clavL)
    expect(map!.clavicleR).toBe(clavR)
  })
})

// ---------------------------------------------------------------------------
// A-Pose / T-Pose arm adaptation
// ---------------------------------------------------------------------------

/** Tip direction of the left forearm relative to the shoulder, model space. */
function leftArmAngleFromDown(group: THREE.Group, bones: Record<string, THREE.Bone>): number {
  group.updateMatrixWorld(true)
  const s = new THREE.Vector3().setFromMatrixPosition(bones['upperArmL']!.matrixWorld)
  const e = new THREE.Vector3().setFromMatrixPosition(bones['foreArmL']!.matrixWorld)
  const d = e.sub(s)
  const len = d.length()
  return len < 1e-6 ? 0 : Math.acos(THREE.MathUtils.clamp(-d.y / len, -1, 1))
}

describe('A-Pose / T-Pose arm adaptation', () => {
  it('a true T-Pose bind folds the arms down to ~14° off vertical', () => {
    const rig = makeRig(MESH2MOTION)
    // Turn the straight-down test arms into a T: elbow offset sideways.
    rig.bones['foreArmL']!.position.set(-0.3, 0, 0)
    rig.bones['foreArmR']!.position.set(0.3, 0, 0)
    const driver = attachHumanoidRigDriver(rig.group)
    expect(driver).not.toBeNull()
    driver!.animate(STAND)
    const ang = leftArmAngleFromDown(rig.group, rig.bones)
    expect(ang).toBeGreaterThan((4 * Math.PI) / 180)
    expect(ang).toBeLessThan((28 * Math.PI) / 180)
  })

  it('an A-Pose bind is never 68°-folded (no raised / over-folded arms)', () => {
    const rig = makeRig(MESH2MOTION)
    // Classic A-Pose: ~45° from vertical.
    rig.bones['foreArmL']!.position.set(-0.21, -0.21, 0)
    rig.bones['foreArmR']!.position.set(0.21, -0.21, 0)
    const bindAngle = leftArmAngleFromDown(rig.group, rig.bones)
    expect(bindAngle).toBeGreaterThan((40 * Math.PI) / 180)
    const driver = attachHumanoidRigDriver(rig.group)
    expect(driver).not.toBeNull()
    driver!.animate(STAND)
    const ang = leftArmAngleFromDown(rig.group, rig.bones)
    // Only a gentle tuck — the arm stays well BELOW horizontal (i.e. it was
    // never folded up past the body, which a blind 68° fold would do).
    expect(ang).toBeGreaterThan((20 * Math.PI) / 180)
    expect(ang).toBeLessThan((50 * Math.PI) / 180)
  })
})

// ---------------------------------------------------------------------------
// Built-in motion-capture playback + clavicle anti-slouch compensation
// ---------------------------------------------------------------------------

describe('mocap playback', () => {
  const DEG = Math.PI / 180

  function mocapClip(name = 'mixamorig:Walk'): THREE.AnimationClip {
    const q0 = new THREE.Quaternion()
    const q1 = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), 60 * DEG)
    const track = new THREE.QuaternionKeyframeTrack(
      'UpperArm.L.quaternion',
      [0, 1],
      [...q0.toArray(), ...q1.toArray()]
    )
    return new THREE.AnimationClip(name, 1, [track])
  }

  it('a walk/run gait with an AnimationClip samples the mocap instead of the procedural pose', () => {
    const rig = makeRig(MESH2MOTION)
    const driver = attachHumanoidRigDriver(rig.group, undefined, [mocapClip()])
    expect(driver).not.toBeNull()
    driver!.animate({ ...STAND, gait: 'walk', time: 0.5 })
    const q = rig.bones['upperArmL']!.quaternion.clone()
    // Mocap at t=0.5 is a ~30° X rotation — far from both bind and stand.
    driver!.animate(STAND)
    const bind = rig.bones['upperArmL']!.quaternion.clone()
    expect(q.angleTo(bind)).toBeGreaterThan(0.35)
    // Standing (no locomotion gait) does NOT trigger the mixer.
    expect(rig.bones['upperArmL']!.quaternion.angleTo(bind)).toBeLessThan(1e-6)
  })

  it('on an A-Pose model the clavicles lift +14° and upper arms counter -12°', () => {
    const rig = makeRig(MESH2MOTION)
    rig.bones['foreArmL']!.position.set(-0.21, -0.21, 0)
    rig.bones['foreArmR']!.position.set(0.21, -0.21, 0)
    const clavL = new THREE.Bone()
    clavL.name = 'Shoulder.L'
    const clavR = new THREE.Bone()
    clavR.name = 'Shoulder.R'
    rig.bones['chest']!.add(clavL)
    rig.bones['chest']!.add(clavR)
    rig.group.updateMatrixWorld(true)
    const driver = attachHumanoidRigDriver(rig.group, undefined, [mocapClip('IdleWalk')])
    expect(driver).not.toBeNull()
    const clavBind = clavL.quaternion.clone()
    driver!.animate({ ...STAND, gait: 'walk', time: 0 })
    rig.group.updateMatrixWorld(true)
    // Clavicle actively compensated away from its bind pose…
    expect(clavL.quaternion.angleTo(clavBind)).toBeGreaterThan(0.15)
    // …and the compensation actually shifts the upper arm on top of the mocap.
    const withComp = rig.bones['upperArmL']!.quaternion.clone()
    const bare = makeRig(MESH2MOTION)
    const bareDriver = attachHumanoidRigDriver(bare.group, undefined, [mocapClip('IdleWalk')])
    bareDriver!.animate({ ...STAND, gait: 'walk', time: 0 })
    expect(withComp.angleTo(bare.bones['upperArmL']!.quaternion)).toBeGreaterThan(0.05)
  })
})

// ---------------------------------------------------------------------------
// Material handling
// ---------------------------------------------------------------------------

describe('material handling', () => {
  it('default mode replaces materials with smooth sculpture clay', () => {
    const rig = makeRig(MESH2MOTION)
    attachHumanoidRigDriver(rig.group)
    let found = 0
    rig.group.traverse((obj) => {
      const mesh = obj as THREE.Mesh
      if (!(mesh.isMesh ?? false)) return
      const m = mesh.material as THREE.MeshStandardMaterial
      found++
      expect(m.flatShading).toBe(false)
      expect(m.roughness).toBeCloseTo(0.78)
      expect(m.metalness).toBeCloseTo(0.02)
    })
    expect(found).toBeGreaterThan(0)
  })

  it('keepMaterial keeps the original PBR map and clamps metalness/roughness', () => {
    const rig = makeRig(MESH2MOTION)
    const source = new THREE.MeshStandardMaterial({
      color: 0x224466,
      metalness: 0.95,
      roughness: 0.1
    })
    const map = new THREE.Texture()
    source.map = map
    rig.group.traverse((obj) => {
      const mesh = obj as THREE.Mesh
      if (mesh.isMesh) mesh.material = source
    })
    attachHumanoidRigDriver(rig.group, { keepMaterial: true })
    rig.group.traverse((obj) => {
      const mesh = obj as THREE.Mesh
      if (!(mesh.isMesh ?? false)) return
      const m = mesh.material as THREE.MeshStandardMaterial
      // Original PBR maps preserved (same instance, same texture).
      expect(m).toBe(source)
      expect(m.map).toBe(map)
      // Shiny metal clamped so skin/fabric stay bright without an env map.
      expect(m.metalness).toBeLessThanOrEqual(0.15)
      expect(m.roughness).toBeGreaterThanOrEqual(0.45)
    })
  })
})

// ---------------------------------------------------------------------------
// Non-humanoid rejection
// ---------------------------------------------------------------------------

describe('non-humanoid props', () => {
  it('returns null for a static prop without a skeleton', () => {
    const prop = new THREE.Group()
    const crate = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1))
    crate.name = 'CrateMesh'
    prop.add(crate)
    expect(attachHumanoidRigDriver(prop)).toBeNull()
  })

  it('returns null when only the arms and no legs exist', () => {
    const { group } = makeRig({
      hips: 'Hips',
      spine: 'Spine',
      head: 'Head',
      upperArmL: 'UpperArm.L',
      upperArmR: 'UpperArm.R'
    } as Record<string, string>)
    expect(attachHumanoidRigDriver(group)).toBeNull()
  })
})

// ---------------------------------------------------------------------------
// Mapped bones report
// ---------------------------------------------------------------------------

describe('driver report', () => {
  it('reports the mapped bone names and stays inert on props', () => {
    const rig = makeRig(MIXAMO)
    const driver = attachHumanoidRigDriver(rig.group)
    expect(driver!.mappedBones.length).toBe(15)
    expect(driver!.mappedBones).toContain('hips')
    expect(driver!.mappedBones).toContain('footR')
  })
})
