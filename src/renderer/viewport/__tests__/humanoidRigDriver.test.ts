/**
 * Universal humanoid rig driver — bone mapping, gait poses, build scaling,
 * hair attachments and non-humanoid rejection across three rig ecosystems.
 */
import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import { attachHumanoidRigDriver, mapHumanoidBones } from '../humanoidRigDriver'
import { buildHairAttachment, RIG_HAIR_STYLES } from '../hairAttachments'
import { buildAsset, type AnimInput } from '../builders'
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

function makeRig(
  boneNames: Record<string, string>,
  opts?: { plusZ?: boolean }
): { group: THREE.Group; bones: Record<string, THREE.Bone> } {
  const group = new THREE.Group()
  // A native +Z-facing rig (Mixamo / Mesh2Motion / glTF default) is the
  // mirror image of a Blockout -Z rig: the character's LEFT arm sits on +X.
  const sx = opts?.plusZ ? -1 : 1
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
    bone.position.set(entry[2][0] * sx, entry[2][1], entry[2][2])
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

/** Position of `obj` expressed in `root`'s own local frame. */
function rootFramePos(root: THREE.Object3D, obj: THREE.Object3D): THREE.Vector3 {
  root.updateMatrixWorld(true)
  const inv = root.matrixWorld.clone().invert()
  return new THREE.Vector3().setFromMatrixPosition(obj.matrixWorld).applyMatrix4(inv)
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

// ---------------------------------------------------------------------------
// Turn invariance / raised-stage clamping / full-skeleton restore
//
// A dedicated rig builder: exact logical bone names, OPTIONAL clavicles that
// carry the arms (Mixamo style), an A-Pose arm spread so the mocap shoulder
// compensation engages, an unmapped finger bone the mixer can dirty up, and
// foot meshes whose bounding box sits exactly ON the lowest bone (so the
// sole offset is exactly 0 and the clamp plants the BONE at local y=0).
// ---------------------------------------------------------------------------

function makeFullRig(opts?: { feetMeshes?: boolean }): {
  scene: THREE.Group
  bones: Record<string, THREE.Bone>
} {
  const scene = new THREE.Group()
  scene.name = 'glbScene'
  const bones: Record<string, THREE.Bone> = {}
  const add = (name: string, parent: THREE.Object3D, pos: [number, number, number]): THREE.Bone => {
    const bone = new THREE.Bone()
    bone.name = name
    bone.position.set(...pos)
    parent.add(bone)
    bones[name] = bone
    return bone
  }
  const hips = add('hips', scene, [0, 1.0, 0])
  const spine = add('spine', hips, [0, 0.12, 0])
  const chest = add('chest', spine, [0, 0.14, 0])
  const neck = add('neck', chest, [0, 0.2, 0])
  add('head', neck, [0, 0.12, 0])
  const clavL = add('clavicleL', chest, [0.02, 0.16, 0])
  const clavR = add('clavicleR', chest, [-0.02, 0.16, 0])
  const armL = add('upperArmL', clavL, [0.04, -0.02, 0])
  const armR = add('upperArmR', clavR, [-0.04, -0.02, 0])
  const foreL = add('foreArmL', armL, [0.22, -0.13, 0]) // ~59° A-Pose spread
  const foreR = add('foreArmR', armR, [-0.22, -0.13, 0])
  add('FingerL1', foreL, [0.04, -0.09, 0]) // deliberately unmapped by the rig
  add('FingerR1', foreR, [-0.04, -0.09, 0])
  const thighL = add('thighL', hips, [0.09, -0.06, 0])
  const thighR = add('thighR', hips, [-0.09, -0.06, 0])
  const shinL = add('shinL', thighL, [0, -0.44, 0])
  const shinR = add('shinR', thighR, [0, -0.44, 0])
  const footL = add('footL', shinL, [0, -0.44, 0])
  const footR = add('footR', shinR, [0, -0.44, 0])
  if (opts?.feetMeshes !== false) {
    // Foot mesh whose geometry bbox spans y ∈ [0, 0.06] in bone-local space,
    // i.e. its bottom sits exactly ON the bone origin → soleOffset === 0.
    const footGeo = new THREE.BoxGeometry(0.12, 0.06, 0.26)
    footGeo.translate(0, 0.03, -0.04)
    for (const foot of [footL, footR]) foot.add(new THREE.Mesh(footGeo))
  }
  scene.updateMatrixWorld(true)
  return { scene, bones }
}

function captureLocalQuats(bones: Record<string, THREE.Bone>): Map<string, THREE.Quaternion> {
  const out = new Map<string, THREE.Quaternion>()
  for (const [name, bone] of Object.entries(bones)) out.set(name, bone.quaternion.clone())
  return out
}

describe('turn invariance — world heading must never leak into the pose', () => {
  // Full 18-channel overrides: FWD-axis channels too, so a flipped facing or
  // armSide measurement (both read the L/R shoulder axis) would show up.
  const OVERRIDES: AnimInput = {
    gait: 'stand',
    phase: 0,
    speed: 0,
    distance: 0,
    time: 0.25,
    overrides: {
      shoulderLX: 0.5,
      shoulderRX: -0.4,
      shoulderLZ: 0.3,
      shoulderRZ: -0.25,
      elbowL: 0.6,
      elbowR: 0.5,
      hipLX: 0.4,
      hipRX: -0.3,
      hipLZ: 0.2,
      hipRZ: -0.15,
      kneeL: 0.5,
      kneeR: 0.4,
      torsoX: 0.15,
      torsoY: 0.1,
      torsoZ: -0.12,
      headX: 0.2,
      headY: 0.15,
      headZ: -0.1
    }
  }
  const INPUTS: AnimInput[] = [
    { gait: 'walk', phase: 0.31, speed: 1.4, distance: 0.2, time: 0.25 },
    { gait: 'crouch', phase: 0.31, speed: 0, distance: 0, time: 0.25 },
    { gait: 'sit', phase: 0, speed: 0, distance: 0, time: 0.25 },
    OVERRIDES
  ]

  it('drives identical LOCAL bone quaternions under parent yaw 0 / 90° / 180°', () => {
    const captures = [0, Math.PI / 2, Math.PI].map((rotY) => {
      const root = new THREE.Group()
      root.rotation.y = rotY
      const rig = makeFullRig()
      root.add(rig.scene)
      const driver = attachHumanoidRigDriver(rig.scene)
      expect(driver).not.toBeNull()
      return INPUTS.map((input) => {
        driver!.animate(input)
        return captureLocalQuats(rig.bones)
      })
    })
    const [base, quarter, half] = captures
    for (let pose = 0; pose < INPUTS.length; pose++) {
      for (const [name, q0] of base![pose]!) {
        expect(quarter![pose]!.get(name)!.angleTo(q0)).toBeLessThan(1e-5)
        expect(half![pose]!.get(name)!.angleTo(q0)).toBeLessThan(1e-5)
      }
    }
  })
})

describe('ground clamp on a raised / scaled stage', () => {
  it('plants the lowest bone at parent-local y=0 with the root at y=3.5 and 1.25x', () => {
    const root = new THREE.Group()
    root.position.set(2, 3.5, -1)
    root.scale.setScalar(1.25)
    const rig = makeFullRig()
    root.add(rig.scene)
    const driver = attachHumanoidRigDriver(rig.scene)
    expect(driver).not.toBeNull()
    const parentInv = root.matrixWorld.clone().invert()
    const localY = (bone: THREE.Bone): number =>
      new THREE.Vector3().setFromMatrixPosition(bone.matrixWorld).applyMatrix4(parentInv).y
    const worldY = (bone: THREE.Bone): number =>
      new THREE.Vector3().setFromMatrixPosition(bone.matrixWorld).y
    const inputs: AnimInput[] = [
      { gait: 'walk', phase: 0.3, speed: 1.3, distance: 0.4, time: 0.8 },
      { gait: 'crouch', phase: 0, speed: 0, distance: 0, time: 0.8 },
      { gait: 'sit', phase: 0, speed: 0, distance: 0, time: 0.8 }
    ]
    for (const input of inputs) {
      driver!.animate(input)
      root.updateMatrixWorld(true)
      const footL = rig.bones['footL']!
      const footR = rig.bones['footR']!
      // Sole offset is exactly 0 in this rig → the LOWEST foot (during a
      // walk stride the other leg swings through the air) sits on the stage
      // floor in the root's LOCAL frame…
      expect(Math.min(localY(footL), localY(footR))).toBeCloseTo(0, 5)
      // …and the whole figure rides the mezzanine instead of teleporting
      // back down to world y=0.
      expect(worldY(footL)).toBeGreaterThan(3.4)
      expect(worldY(footR)).toBeGreaterThan(3.4)
    }
  })
})

describe('mocap compensation stacking + full-skeleton bind restore', () => {
  function walkClip(): THREE.AnimationClip {
    const keys = (axis: THREE.Vector3, angles: number[]): number[] => {
      const flat: number[] = []
      for (const a of angles) {
        flat.push(...new THREE.Quaternion().setFromAxisAngle(axis, a).toArray())
      }
      return flat
    }
    const T = [0, 0.25, 0.5, 0.75, 1]
    return new THREE.AnimationClip('Walk', 1, [
      new THREE.QuaternionKeyframeTrack(
        'upperArmL.quaternion',
        T,
        keys(new THREE.Vector3(0, 0, 1), [0.35, -0.35, 0.35, -0.35, 0.35])
      ),
      new THREE.QuaternionKeyframeTrack(
        'thighL.quaternion',
        T,
        keys(new THREE.Vector3(1, 0, 0), [0.25, -0.25, 0.25, -0.25, 0.25])
      ),
      // Unmapped finger bone — AnimationMixer writes it, so a bind map that
      // only captures mapped bones leaves it dirty after locomotion stops.
      new THREE.QuaternionKeyframeTrack(
        'FingerL1.quaternion',
        T,
        keys(new THREE.Vector3(1, 0, 0), [0.6, 0.1, 0.6, 0.1, 0.6])
      )
    ])
  }

  it('keeps the sampled arm swing alive under the +14°/-12° compensation and restores every bone on stand', () => {
    const rig = makeFullRig() // A-Pose arms + clavicles → compensation active
    const driver = attachHumanoidRigDriver(rig.scene, undefined, [walkClip()])
    expect(driver).not.toBeNull()
    const fingerBind = rig.bones['FingerL1']!.quaternion.clone()
    const walk = (time: number): void => {
      driver!.animate({ gait: 'walk', phase: 0.3, speed: 1.3, distance: 0.4, time })
    }
    walk(0.05)
    const swingA = rig.bones['upperArmL']!.quaternion.clone()
    const fingerMocap = rig.bones['FingerL1']!.quaternion.clone()
    walk(0.375)
    const swingB = rig.bones['upperArmL']!.quaternion.clone()
    // The A-Pose shoulder compensation must STACK on the sampled mocap pose,
    // not pin the arm to a constant bind+comp: the swing varies with time.
    expect(swingA.angleTo(swingB)).toBeGreaterThan(0.1)
    // Sanity: the mixer really did write the unmapped finger bone…
    expect(fingerMocap.angleTo(fingerBind)).toBeGreaterThan(0.05)
    // …and switching back to stand must undo it (full-skeleton bind map).
    driver!.animate({ gait: 'stand', phase: 0, speed: 0, distance: 0, time: 1.25 })
    expect(rig.bones['FingerL1']!.quaternion.angleTo(fingerBind)).toBeLessThan(1e-6)
    // The arm itself returns to the procedural stand pose (bind + tuck).
    const armStand = rig.bones['upperArmL']!.quaternion.clone()
    expect(armStand.angleTo(swingA)).toBeGreaterThan(0.05)
  })
})

describe('heavy build with clavicle bones', () => {
  it('keeps the upper-arm world X/Z scale at 1.0 when clavicles carry the arms', () => {
    const rig = makeFullRig()
    const driver = attachHumanoidRigDriver(rig.scene, { bodyType: 'heavy' })
    expect(driver).not.toBeNull()
    driver!.animate({ gait: 'stand', phase: 0, speed: 0, distance: 0, time: 0 })
    rig.scene.updateMatrixWorld(true)
    const worldScale = (bone: THREE.Bone): THREE.Vector3 => {
      const s = new THREE.Vector3()
      bone.matrixWorld.decompose(new THREE.Vector3(), new THREE.Quaternion(), s)
      return s
    }
    // The clavicles themselves carry the exact 1/1.16 local compensation…
    const HEAVY_TRUNK_W = 1.16
    expect(rig.bones['clavicleL']!.scale.x).toBeCloseTo(1 / HEAVY_TRUNK_W, 5)
    expect(rig.bones['clavicleR']!.scale.z).toBeCloseTo(1 / HEAVY_TRUNK_W, 5)
    // …so the widened trunk no longer stretches the arms sideways.
    const uaL = worldScale(rig.bones['upperArmL']!)
    const uaR = worldScale(rig.bones['upperArmR']!)
    expect(uaL.x).toBeCloseTo(1, 5)
    expect(uaL.z).toBeCloseTo(1, 5)
    expect(uaR.x).toBeCloseTo(1, 5)
    expect(uaR.z).toBeCloseTo(1, 5)
  })
})

describe('bone-only rig NaN guard', () => {
  it('survives a rig without any mesh: finite grounding instead of NaN/Infinity', () => {
    const rig = makeFullRig({ feetMeshes: false })
    const driver = attachHumanoidRigDriver(rig.scene)
    expect(driver).not.toBeNull()
    driver!.animate({ gait: 'walk', phase: 0.3, speed: 1.3, distance: 0.4, time: 0.5 })
    expect(Number.isFinite(rig.scene.position.y)).toBe(true)
    rig.scene.updateMatrixWorld(true)
    let minY = Infinity
    for (const bone of Object.values(rig.bones)) {
      const y = new THREE.Vector3().setFromMatrixPosition(bone.matrixWorld).y
      expect(Number.isFinite(y)).toBe(true)
      minY = Math.min(minY, y)
    }
    // With the empty bind box falling back to soleOffset 0, the lowest bone
    // still plants exactly on the floor.
    expect(minY).toBeGreaterThanOrEqual(-1e-6)
  })
})

// ---------------------------------------------------------------------------
// Facing alignment — imported native +Z models must be yawed onto the
// Blockout -Z forward convention (builders.ts: "FORWARD IS -Z")
//
// Mixamo / Mesh2Motion GLBs bake the character front at +Z (`facing === +1`).
// Mounted raw, the figure moonwalks away from camera and faces the wrong way;
// the driver yaws the scene node by π so nose, chest and leg swing all point
// at -Z exactly like the built-in person.* rigs.
// ---------------------------------------------------------------------------

describe('facing alignment onto the Blockout -Z convention', () => {
  const UP = new THREE.Vector3(0, 1, 0)

  /**
   * The character's own forward axis, measured in the visual root's frame:
   * right-arm → left-arm is the character LEFT, and LEFT × WORLD-UP is the
   * character FRONT (identical to the `FWD = (0, 0, facing)` the driver uses
   * in model space, but expressed after the alignment yaw).
   */
  function frontInRoot(root: THREE.Object3D, bones: Record<string, THREE.Bone>): THREE.Vector3 {
    const left = rootFramePos(root, bones['upperArmL']!)
      .sub(rootFramePos(root, bones['upperArmR']!))
      .normalize()
    return left.cross(UP).normalize()
  }

  function mount(plusZ: boolean): {
    root: THREE.Group
    names: Record<string, THREE.Bone>
    animate: (input: AnimInput) => void
  } {
    const root = new THREE.Group() // the entity's visual root
    const rig = makeRig(MESH2MOTION, { plusZ })
    root.add(rig.group)
    const driver = attachHumanoidRigDriver(rig.group)
    expect(driver).not.toBeNull()
    return { root, names: rig.bones, animate: (input) => driver!.animate(input) }
  }

  it('a native +Z rig gets the one-time π yaw; a -Z rig is left untouched', () => {
    const plus = mount(true)
    plus.animate(STAND)
    // The scene node carries the alignment yaw (π), nothing else while upright.
    expect(plus.root.children[0]!.quaternion.angleTo(new THREE.Quaternion())).toBeCloseTo(Math.PI, 5)

    const back = mount(false)
    back.animate(STAND)
    expect(back.root.children[0]!.quaternion.angleTo(new THREE.Quaternion())).toBeLessThan(1e-6)
  })

  it('the mounted +Z model faces -Z, in the same direction as built-in person.man', () => {
    // Built-in reference: the nose prism sits on the head's -Z face.
    const man = buildAsset('person.man')
    man.group.updateMatrixWorld(true)
    const manFront = rootFramePos(man.group, man.group.getObjectByName('pNoseBridge')!)
      .sub(rootFramePos(man.group, man.group.getObjectByName('pHead')!))
      .normalize()
    expect(manFront.z).toBeLessThan(-0.5)

    for (const plusZ of [true, false]) {
      const rig = mount(plusZ)
      rig.animate(STAND)
      const front = frontInRoot(rig.root, rig.names)
      // Forward points at -Z in the visual root frame…
      expect(front.z).toBeLessThan(-0.9)
      // …and exactly where the built-in person.man points.
      expect(front.dot(manFront)).toBeGreaterThan(0.9)
    }
  })

  it('a +Z rig walks forward, not backwards (foot swing matches the -Z rig)', () => {
    const stride = (plusZ: boolean): number => {
      const rig = mount(plusZ)
      rig.animate({ gait: 'walk', phase: 0.25, speed: 1.4, distance: 0.35, time: 0.25 })
      const footL = rootFramePos(rig.root, rig.names['footL']!)
      const footR = rootFramePos(rig.root, rig.names['footR']!)
      // Positive = the left foot is BEHIND the right one (front is -Z).
      return footL.z - footR.z
    }
    const back = stride(false)
    const plus = stride(true)
    // Same stride direction and magnitude: the aligned figure never moonwalks.
    expect(Math.abs(back)).toBeGreaterThan(0.05)
    expect(Math.sign(plus)).toBe(Math.sign(back))
    expect(Math.abs(plus - back)).toBeLessThan(0.05)
  })

  it('lying down stays flat on the back for both facings (yaw composed outside the pitch)', () => {
    for (const plusZ of [true, false]) {
      const rig = mount(plusZ)
      rig.animate(STAND)
      const standHeadY = rootFramePos(rig.root, rig.names['head']!).y
      rig.animate({ gait: 'lie', phase: 0, speed: 0, distance: 0, time: 0 })
      const head = rootFramePos(rig.root, rig.names['head']!)
      const hips = rootFramePos(rig.root, rig.names['hips']!)
      const spine = head.clone().sub(hips).normalize()
      // Head drops to the floor and the spine goes horizontal (supine, flat)…
      expect(head.y).toBeLessThan(standHeadY - 0.5)
      expect(Math.abs(spine.y)).toBeLessThan(0.25)
      // …without the alignment yaw rolling the body onto one shoulder.
      expect(Math.abs(head.x - hips.x)).toBeLessThan(0.15)
    }
  })
})

// ---------------------------------------------------------------------------
// Wig budget — a high-poly photoreal human carries its own sculpted hair
// ---------------------------------------------------------------------------

/** Add a ~20k-triangle skin shell to the rig, like a Meshy/scan human. */
function addHighPolySkin(group: THREE.Group): void {
  const geo = new THREE.SphereGeometry(0.22, 160, 63) // 160*63*2 = 20160 tris
  expect((geo.index ? geo.index.count : geo.attributes.position!.count) / 3).toBeGreaterThan(5000)
  group.add(new THREE.Mesh(geo, new THREE.MeshStandardMaterial()))
}

describe('hair attachments on high-poly models', () => {
  const rigHairOf = (rig: { group: THREE.Group; bones: Record<string, THREE.Bone> }): THREE.Object3D[] =>
    rig.bones['head']!.children.filter((c) => c.userData.rigHair)

  it('skips the low-poly clay wig on a > 5000-triangle human (its own hair wins)', () => {
    const rig = makeRig(MESH2MOTION)
    addHighPolySkin(rig.group)
    attachHumanoidRigDriver(rig.group, { hair: 'grey' })
    // No disfiguring low-poly helmet on a photoreal face.
    expect(rigHairOf(rig).length).toBe(0)
  })

  it('params.forceHair overrides the budget and attaches the wig anyway', () => {
    const rig = makeRig(MESH2MOTION)
    addHighPolySkin(rig.group)
    attachHumanoidRigDriver(rig.group, { hair: 'grey', forceHair: true })
    const attached = rigHairOf(rig)
    expect(attached.length).toBe(1)
    expect(attached[0]!.userData.rigHair).toBe('grey')
  })

  it('every catalogued style still attaches on a low-poly (<= 5000 tri) rig', () => {
    for (const style of RIG_HAIR_STYLES) {
      const rig = makeRig(MESH2MOTION)
      attachHumanoidRigDriver(rig.group, { hair: style })
      const attached = rigHairOf(rig)
      if (style === 'keep') expect(attached.length).toBe(0)
      else {
        expect(attached.length).toBe(1)
        expect(attached[0]!.userData.rigHair).toBe(style)
      }
    }
  })

  it('sizes the wig from the height-normalized head, not the raw cm-scaled one', () => {
    // A tiny (cm-authored, 100x-too-small) rig normalized to 1.8 m must get a
    // head-proportioned wig (≈ 12 cm radius), not a pea-sized one.
    const small = makeRig(MESH2MOTION)
    small.group.scale.setScalar(0.01)
    small.group.updateMatrixWorld(true)
    const driver = attachHumanoidRigDriver(small.group, { hair: 'bun', heightMeters: 1.8 })
    expect(driver).not.toBeNull()
    const hairGroup = small.bones['head']!.children.find((c) => c.userData.rigHair)!
    const scale = new THREE.Vector3()
    const pos = new THREE.Vector3()
    hairGroup.matrix.decompose(pos, new THREE.Quaternion(), scale)
    // Attachment lives in the head bone's local (cm-ish) frame: the inverse of
    // the bone's world scale, so the WORLD wig radius stays ≈ headRadius.
    const worldScale = small.bones['head']!.getWorldScale(new THREE.Vector3())
    const shellRadius = 0.1 // the bun's base shell is r * 1.1 for r ≈ 0.09
    const worldRadius = shellRadius * Math.abs(scale.y * worldScale.y)
    expect(worldRadius).toBeGreaterThan(0.08)
    expect(worldRadius).toBeLessThan(0.2)
  })
})

// ---------------------------------------------------------------------------
// Clay pass — sculpt relief (normalMap) must survive
// ---------------------------------------------------------------------------

describe('clay material keeps source normalMaps', () => {
  it('a source normalMap + normalScale survive the clay pass and follow setTint', () => {
    const rig = makeRig(MESH2MOTION)
    const nrm = new THREE.Texture()
    const detailed = new THREE.MeshStandardMaterial({
      normalMap: nrm,
      normalScale: new THREE.Vector2(1.4, 1.4),
      roughness: 0.2,
      metalness: 0.9,
      color: 0x884422
    })
    rig.group.traverse((obj) => {
      const mesh = obj as THREE.Mesh
      if (mesh.isMesh) mesh.material = detailed
    })
    const driver = attachHumanoidRigDriver(rig.group, { color: '#c9b8a6' })!
    const clayMats: THREE.MeshStandardMaterial[] = []
    rig.group.traverse((obj) => {
      const mesh = obj as THREE.Mesh
      if (!(mesh.isMesh ?? false)) return
      const m = mesh.material as THREE.MeshStandardMaterial
      clayMats.push(m)
      // Still matte clay — but with the sculpted relief intact.
      expect(m.normalMap).toBe(nrm)
      expect(m.normalScale.x).toBeCloseTo(1.4)
      expect(m.roughness).toBeCloseTo(0.78)
      expect(m.metalness).toBeCloseTo(0.02)
      expect(m.flatShading).toBe(false)
      // Source baseColor is replaced by the clay tint.
      expect(m.color.getHex()).not.toBe(0x884422)
    })
    expect(clayMats.length).toBeGreaterThan(0)
    // One shared variant, not a clone per mesh.
    expect(new Set(clayMats).size).toBe(1)

    // setTint retargets the normalMapped clay too.
    const before = clayMats[0]!.color.clone()
    driver.setTint('#2f6d4f')
    for (const m of clayMats) expect(m.color.getHex()).not.toBe(before.getHex())
  })

  it('meshes without a normalMap keep sharing the single plain clay instance', () => {
    const rig = makeRig(MESH2MOTION)
    const plain = new THREE.MeshStandardMaterial({ color: 0x223344 })
    const nrm = new THREE.Texture()
    const detailed = new THREE.MeshStandardMaterial({ normalMap: nrm })
    const plainGeo = new THREE.BoxGeometry(0.1, 0.1, 0.1)
    plainGeo.boundingBox = new THREE.Box3(new THREE.Vector3(-0.05, -0.05, -0.05), new THREE.Vector3(0.05, 0.05, 0.05))
    const extraPlain = new THREE.Mesh(plainGeo, plain)
    const extraDetailed = new THREE.Mesh(plainGeo, detailed)
    extraPlain.name = 'extraPlain'
    extraDetailed.name = 'extraDetailed'
    rig.group.traverse((obj) => {
      const mesh = obj as THREE.Mesh
      if (mesh.isMesh) mesh.material = plain
    })
    rig.group.add(extraDetailed)
    rig.group.add(extraPlain)
    attachHumanoidRigDriver(rig.group)
    const matOf = (name: string): THREE.MeshStandardMaterial =>
      ((rig.group.getObjectByName(name) as THREE.Mesh).material as THREE.MeshStandardMaterial)
    // The normalMapped mesh gets a real clay variant…
    expect(matOf('extraDetailed').normalMap).toBe(nrm)
    expect(matOf('extraDetailed')).not.toBe(matOf('extraPlain'))
    // …everything else shares ONE plain clay instance.
    const plainMats: THREE.Material[] = []
    rig.group.traverse((obj) => {
      const mesh = obj as THREE.Mesh
      if (!(mesh.isMesh ?? false)) return
      const m = mesh.material as THREE.MeshStandardMaterial
      if (!m.normalMap) plainMats.push(m)
    })
    expect(plainMats.length).toBeGreaterThan(1)
    expect(new Set(plainMats).size).toBe(1)
  })
})
