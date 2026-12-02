/**
 * Universal humanoid rig driver for imported skinned GLB humanoids.
 *
 * Watches for the model ecosystems blockout shots actually arrive in —
 * Mixamo, Mesh2Motion, Quaternius, Blender Rigify, MakeHuman, VRM/Unity
 * Humanoid — auto-maps their bone names onto 14 standard logical bones,
 * then drives the character with the SAME gait semantics as the built-in
 * procedural person in builders.ts (stand / walk / jog / run / sit /
 * crouch / lie / fall / gesture + 18 manual joint overrides).
 *
 * Extras layered on top of the raw rig:
 *   - Clean matte clay-grey material (params.keepMaterial keeps the source).
 *   - Muted clay tint from a #rrggbb params.color (same clamp as builders).
 *   - 7-step body-type / numeric build: non-uniform X/Z bone scaling on
 *     hips/spine/chest/arms/thighs — Y length untouched so the feet stay
 *     planted.
 *   - Optional heightMeters normalization (rescale + sole at y=0).
 *   - Sculptural hair attachments (hairAttachments.ts).
 *
 * Every frame: restore the captured bind pose, apply the gait pose +
 * overrides, then clamp the whole model so its lowest point rests exactly
 * on y=0 — never floating, never sinking through the floor.
 */

import * as THREE from 'three'
import type { AnimInput } from './builders'
import { buildHairAttachment } from './hairAttachments'

// ---------------------------------------------------------------------------
// Bone mapping
// ---------------------------------------------------------------------------

/** The 14 standard logical bones every supported ecosystem maps onto. */
export type HumanoidBoneName =
  | 'hips'
  | 'spine'
  | 'chest'
  | 'neck'
  | 'head'
  | 'upperArmL'
  | 'upperArmR'
  | 'foreArmL'
  | 'foreArmR'
  | 'thighL'
  | 'thighR'
  | 'shinL'
  | 'shinR'
  | 'footL'
  | 'footR'

export type HumanoidBoneMap = Partial<Record<HumanoidBoneName, THREE.Bone>>

/**
 * Normalize any ecosystem bone name to a comparable key:
 * 'mixamorig:LeftForeArm' → 'leftforearm', 'DEF-thigh.L' → 'thighl',
 * 'upperarm_l' → 'upperarml', 'pelvis' → 'pelvis'.
 */
function norm(name: string): string {
  return name
    .replace(/^mixamorig[:_]?/i, '')
    .replace(/^def[-_.]/i, '')
    .replace(/[\s._:-]/g, '')
    .toLowerCase()
}

/** Normalized-name lookup table per logical bone. L and R variants included. */
const NAME_TABLE: Record<HumanoidBoneName, string[]> = {
  hips: ['hips', 'pelvis', 'hip'],
  spine: ['spine', 'spine01', 'spine1', 'spine_01', 'spine02x', 'lowerspine', 'spine_02'],
  chest: ['chest', 'upperchest', 'spine02', 'spine2', 'spine03', 'spine3', 'ribcage', 'torso'],
  neck: ['neck', 'neck1', 'neck01'],
  head: ['head', 'head1', 'skull'],
  upperArmL: ['upperarml', 'leftupperarm', 'leftarm', 'arml', 'upperarmleft', 'shoulderl', 'leftshoulder', 'claviculel', 'claviclel'],
  upperArmR: ['upperarmr', 'rightupperarm', 'rightarm', 'armr', 'upperarmright', 'shoulderr', 'rightshoulder', 'claviculer', 'clavicler'],
  foreArmL: ['forearml', 'lowerarml', 'leftforearm', 'leftlowerarm', 'forearmleft', 'larml', 'elbowl', 'leftelbow'],
  foreArmR: ['forearmr', 'lowerarmr', 'rightforearm', 'rightlowerarm', 'forearmright', 'rarmr', 'elbowr', 'rightelbow'],
  thighL: ['thighl', 'upperlegl', 'uplegl', 'leftupleg', 'leftthigh', 'thighleft', 'femurl', 'leftfemur', 'upperlegleft'],
  thighR: ['thighr', 'upperlegr', 'uplegr', 'rightupleg', 'rightthigh', 'thighright', 'femurr', 'rightfemur', 'upperlegright'],
  shinL: ['shinl', 'calfl', 'calf_l', 'lowerlegl', 'lowlegl', 'leftlowerleg', 'leftleg', 'legl', 'shinleft', 'tibial', 'lefttibia', 'kneel', 'leftknee'],
  shinR: ['shinr', 'calfr', 'lowerlegr', 'lowlegr', 'rightlowerleg', 'rightleg', 'legr', 'shinright', 'tibiar', 'righttibia', 'kneer', 'rightknee'],
  footL: ['footl', 'leftfoot', 'footleft', 'anklel', 'leftankle'],
  footR: ['footr', 'rightfoot', 'footright', 'ankler', 'rightankle']
}

const NORM_TABLE = new Map<string, HumanoidBoneName>()
for (const [bone, names] of Object.entries(NAME_TABLE) as [HumanoidBoneName, string[]][]) {
  for (const n of names) NORM_TABLE.set(norm(n), bone)
}

/**
 * Map any supported ecosystem's skeleton onto the 14 standard logical bones.
 * Returns null unless the skeleton looks like a valid humanoid rig
 * (hips + head + a complete pair of legs and arms — at least 8 core bones).
 */
export function mapHumanoidBones(root: THREE.Object3D): HumanoidBoneMap | null {
  const map: HumanoidBoneMap = {}
  root.traverse((obj) => {
    const bone = obj as THREE.Bone
    if (!bone.isBone) return
    const logical = NORM_TABLE.get(norm(obj.name))
    if (logical && !map[logical]) map[logical] = bone
  })
  const core: HumanoidBoneName[] = [
    'hips',
    'head',
    'thighL',
    'thighR',
    'shinL',
    'shinR',
    'upperArmL',
    'upperArmR'
  ]
  if (!core.every((b) => map[b])) return null
  return map
}

// ---------------------------------------------------------------------------
// Body type / build
// ---------------------------------------------------------------------------

const BUILD_PRESETS: Record<string, number> = {
  slim: 0.8,
  lean: 0.88,
  average: 1.0,
  athletic: 1.05,
  stocky: 1.18,
  heavy: 1.32,
  obese: 1.48
}

function resolveBuildScale(params?: Record<string, number | string | boolean>): number {
  const t = params?.bodyType ?? params?.build
  if (typeof t === 'number' && Number.isFinite(t)) return THREE.MathUtils.clamp(t, 0.7, 1.55)
  if (typeof t === 'string') {
    const preset = BUILD_PRESETS[t.trim().toLowerCase()]
    if (preset !== undefined) return preset
    const n = Number(t)
    if (Number.isFinite(n) && n > 0) return THREE.MathUtils.clamp(n, 0.7, 1.55)
  }
  return 1
}

// ---------------------------------------------------------------------------
// Muted clay tint (kept in step with builders.ts applyMutedTorsoTint)
// ---------------------------------------------------------------------------

const CLAY_BASE = 0x8a8a92
const HEX_RE = /^#[0-9a-f]{6}$/i

function mutedClay(raw: string | null | undefined): THREE.Color {
  if (!raw || !HEX_RE.test(raw.trim())) return new THREE.Color(CLAY_BASE)
  const src = new THREE.Color()
  try {
    src.set(raw.trim())
  } catch {
    return new THREE.Color(CLAY_BASE)
  }
  const hsl = { h: 0, s: 0, l: 0 }
  src.getHSL(hsl, THREE.SRGBColorSpace)
  return new THREE.Color().setHSL(
    hsl.h,
    Math.min(hsl.s, 0.28),
    THREE.MathUtils.clamp(hsl.l, 0.38, 0.6),
    THREE.SRGBColorSpace
  )
}

// ---------------------------------------------------------------------------
// Axis resolution — map semantic motions onto the rig's actual bind axes
// ---------------------------------------------------------------------------

const LOCAL_AXES = [
  new THREE.Vector3(1, 0, 0),
  new THREE.Vector3(-1, 0, 0),
  new THREE.Vector3(0, 1, 0),
  new THREE.Vector3(0, -1, 0),
  new THREE.Vector3(0, 0, 1),
  new THREE.Vector3(0, 0, -1)
]
const WORLD_X = new THREE.Vector3(1, 0, 0)
const WORLD_Y = new THREE.Vector3(0, 1, 0)

/**
 * Per-bone resolved rotation axes. For each semantic channel we recorded,
 * at attach time, which local axis best produces the intended world-space
 * motion of the child joint — so gait angles written for a standard
 * "forward is -Z, down is -Y" skeleton land correctly on any ecosystem rig.
 */
interface BoneAxes {
  /** Positive angle = child swings forward (-Z). */
  swing?: THREE.Vector3
  /** Positive angle = child bends backward/+Z (knee flex, elbow fold). */
  bend?: THREE.Vector3
  /** Positive angle = child lowers/downward (arm drop from T-pose). */
  drop?: THREE.Vector3
  /** Positive angle = child moves outward (abduction), per-side resolved. */
  abduct?: THREE.Vector3
  /** Positive angle = child top leans toward +X (lateral, right). */
  lean?: THREE.Vector3
  /** Local axis closest to world Y (twist). */
  twist?: THREE.Vector3
  /** Local axis closest to world X (whole-body pitch for lie/fall). */
  pitch?: THREE.Vector3
  /** Sign flip so pitch positive = prone tip (up-direction toward -Z). */
  pitchSign?: number
}

interface BindPose {
  quaternion: THREE.Quaternion
  position: THREE.Vector3
  scale: THREE.Vector3
}

export interface HumanoidRigDriver {
  animate(input: AnimInput): void
  setTint(color: string | null): void
  mappedBones: string[]
}

function restChildDir(bone: THREE.Bone): THREE.Vector3 {
  bone.updateWorldMatrix(true, false)
  const p = new THREE.Vector3().setFromMatrixPosition(bone.matrixWorld)
  const qw = new THREE.Quaternion()
  bone.getWorldQuaternion(qw)
  // Prefer the first child bone/joint; fall back to the bone's own +Y.
  const child = bone.children.find((c) => (c as THREE.Bone).isBone) ?? bone.children[0]
  const d = new THREE.Vector3(0, 1, 0).applyQuaternion(qw)
  if (child) {
    child.updateWorldMatrix(true, false)
    const cp = new THREE.Vector3().setFromMatrixPosition(child.matrixWorld)
    if (cp.distanceToSquared(p) > 1e-8) d.copy(cp).sub(p)
  }
  return d.normalize()
}

/** Local axis whose world rotation of child-offset `d` best moves along `motion`. */
function pickSwingAxis(bone: THREE.Bone, d: THREE.Vector3, motion: THREE.Vector3): THREE.Vector3 {
  const qw = new THREE.Quaternion()
  bone.getWorldQuaternion(qw)
  let best: THREE.Vector3 = LOCAL_AXES[0]!
  let bestScore = -Infinity
  const w = new THREE.Vector3()
  const v = new THREE.Vector3()
  for (const axis of LOCAL_AXES) {
    w.copy(axis).applyQuaternion(qw)
    v.copy(w).cross(d)
    const score = v.dot(motion)
    if (score > bestScore) {
      bestScore = score
      best = axis
    }
  }
  return best
}

/** Local axis whose world direction best aligns with `target` (twist/pitch). */
function pickAlignedAxis(bone: THREE.Bone, target: THREE.Vector3): { axis: THREE.Vector3; sign: number } {
  const qw = new THREE.Quaternion()
  bone.getWorldQuaternion(qw)
  let best: THREE.Vector3 = LOCAL_AXES[0]!
  let bestScore = -Infinity
  const w = new THREE.Vector3()
  for (const axis of LOCAL_AXES) {
    w.copy(axis).applyQuaternion(qw)
    const score = w.dot(target)
    if (score > bestScore) {
      bestScore = score
      best = axis
    }
  }
  return { axis: best, sign: bestScore >= 0 ? 1 : -1 }
}

function resolveAxes(bone: THREE.Bone, side: number): BoneAxes {
  const d = restChildDir(bone)
  const forward = new THREE.Vector3(0, 0, -1)
  const backward = new THREE.Vector3(0, 0.4, 1).normalize()
  const down = new THREE.Vector3(0, -1, 0)
  const outward = new THREE.Vector3(side, 0, 0)
  const rightLean = new THREE.Vector3(1, 0, 0)
  const pitch = pickAlignedAxis(bone, WORLD_X)
  // Whole-body pitch: positive = prone tip (the spine's up-direction rotates
  // toward -Z). Verify with the up-direction as the "child" offset.
  const up = new THREE.Vector3(0, 1, 0)
  const qw = new THREE.Quaternion()
  bone.getWorldQuaternion(qw)
  const v = new THREE.Vector3().copy(pitch.axis).applyQuaternion(qw).cross(up)
  const pitchSign = v.dot(forward) >= 0 ? pitch.sign : -pitch.sign
  return {
    swing: pickSwingAxis(bone, d, forward),
    bend: pickSwingAxis(bone, d, backward),
    drop: pickSwingAxis(bone, d, down),
    abduct: pickSwingAxis(bone, d, outward),
    lean: pickSwingAxis(bone, d, rightLean),
    twist: pickAlignedAxis(bone, WORLD_Y).axis,
    pitch: pitch.axis,
    pitchSign
  }
}

// ---------------------------------------------------------------------------
// Driver attachment
// ---------------------------------------------------------------------------

const BUILD_BONES: HumanoidBoneName[] = [
  'hips',
  'spine',
  'chest',
  'upperArmL',
  'upperArmR',
  'thighL',
  'thighR'
]

/**
 * Try to attach the humanoid rig driver to an imported GLB scene graph.
 * Returns null for non-humanoid props (zero impact on static meshes).
 */
export function attachHumanoidRigDriver(
  scene: THREE.Object3D,
  params?: Record<string, number | string | boolean>
): HumanoidRigDriver | null {
  const map = mapHumanoidBones(scene)
  if (!map) return null

  scene.updateWorldMatrix(true, true)
  const bind = new Map<THREE.Bone, BindPose>()
  for (const bone of Object.values(map) as THREE.Bone[]) {
    bind.set(bone, {
      quaternion: bone.quaternion.clone(),
      position: bone.position.clone(),
      scale: bone.scale.clone()
    })
  }

  // Base measurements: standing height + how far below the lowest mapped
  // bone the geometry actually reaches (sole thickness / hair tip).
  const baseBox = new THREE.Box3().setFromObject(scene)
  const baseHeight = Math.max(0.2, baseBox.max.y - baseBox.min.y)
  let minBoneY = Infinity
  for (const bone of Object.values(map) as THREE.Bone[]) {
    const y = new THREE.Vector3().setFromMatrixPosition(bone.matrixWorld).y
    if (y < minBoneY) minBoneY = y
  }
  const soleOffset = baseBox.min.y - minBoneY

  // Build (fat/thin): non-uniform X/Z on the trunk and limb roots. Y stays
  // at the bind scale so leg/arm lengths — and therefore grounding — are
  // preserved exactly.
  const buildScale = resolveBuildScale(params)

  // Height normalization: rescale the whole model, clamp to [0.75, 2.30].
  let heightScale = 1
  const hm = params?.heightMeters
  if (typeof hm === 'number' && Number.isFinite(hm) && hm > 0) {
    heightScale = THREE.MathUtils.clamp(hm, 0.75, 2.3) / baseHeight
  }
  scene.scale.setScalar(heightScale)

  // Clay-grey material pass (unless the source materials are wanted).
  const bodyColor = mutedClay(typeof params?.color === 'string' ? params.color : null)
  const clay = new THREE.MeshLambertMaterial({ color: bodyColor, flatShading: true })
  const meshes: (THREE.Mesh | THREE.SkinnedMesh)[] = []
  if (params?.keepMaterial !== true) {
    scene.traverse((obj) => {
      const mesh = obj as THREE.Mesh
      if (!(mesh.isMesh ?? false)) return
      meshes.push(mesh as THREE.SkinnedMesh)
      mesh.material = clay
    })
  } else if (typeof params?.color === 'string' && HEX_RE.test(params.color.trim())) {
    // Even with kept materials, a valid color still tints softly.
    const tint = mutedClay(params.color)
    scene.traverse((obj) => {
      const mesh = obj as THREE.Mesh
      if (!(mesh.isMesh ?? false)) return
      meshes.push(mesh as THREE.SkinnedMesh)
      const mats = Array.isArray(mesh.material) ? [...mesh.material] : [mesh.material]
      mesh.material = mats.map((m) => {
        const cm = (m as THREE.MeshLambertMaterial).clone()
        if (cm.color) {
          cm.userData.baseColor = cm.color.clone()
          cm.color.lerp(tint, 0.5)
        }
        return cm
      }) as THREE.Material | THREE.Material[]
    })
  }

  const applyBuild = (): void => {
    for (const name of BUILD_BONES) {
      const bone = map[name]
      if (!bone) continue
      const b = bind.get(bone)!
      bone.scale.set(b.scale.x * buildScale, b.scale.y, b.scale.z * buildScale)
    }
  }
  applyBuild()

  // Hair: attach to the head bone, sized from the head's bounding radius.
  const hair = typeof params?.hair === 'string' ? params.hair : undefined
  if (hair && hair !== 'keep') {
    const head = map.head
    if (head) {
      head.updateWorldMatrix(true, false)
      const headBox = new THREE.Box3().setFromObject(head)
      const size = headBox.getSize(new THREE.Vector3())
      const headRadius = Math.max(size.x, size.y, size.z) * 0.5
      const attachment = buildHairAttachment(hair, headRadius)
      if (attachment) head.add(attachment)
    }
  }

  // Resolve per-bone semantic axes against the actual bind orientation.
  const axes = new Map<THREE.Bone, BoneAxes>()
  const sideOf = (n: HumanoidBoneName) => (n.endsWith('L') ? -1 : 1)
  for (const [name, bone] of Object.entries(map) as [HumanoidBoneName, THREE.Bone][]) {
    axes.set(bone, resolveAxes(bone, sideOf(name)))
  }

  const tmpQ = new THREE.Quaternion()
  const applyRot = (
    name: HumanoidBoneName,
    channel: Exclude<keyof BoneAxes, 'pitchSign'>,
    angle: number,
    sign = 1
  ): void => {
    const bone = map[name]
    if (!bone || angle === 0) return
    const axis = axes.get(bone)![channel]
    if (!axis) return
    tmpQ.setFromAxisAngle(axis, angle * sign)
    bone.quaternion.multiply(tmpQ)
  }

  const mappedBones = Object.keys(map)

  const animate = (input: AnimInput): void => {
    // 1. Restore the captured bind pose.
    for (const [bone, b] of bind) {
      bone.quaternion.copy(b.quaternion)
      bone.position.copy(b.position)
      bone.scale.copy(b.scale)
    }
    applyBuild()

    // 2. Gait pose — same semantics as the procedural person in builders.ts.
    const p = input.phase
    const swing = Math.sin(p * Math.PI * 2)
    let bodyPitch = 0

    switch (input.gait) {
      case 'stand':
      case 'gesture': {
        if (input.gait === 'gesture') {
          applyRot('upperArmR', 'swing', -2.3)
          applyRot('foreArmR', 'bend', -0.4 + Math.sin(input.time * 2) * 0.3)
        }
        break
      }
      case 'walk':
      case 'jog':
      case 'run': {
        const amp = input.gait === 'walk' ? 0.5 : input.gait === 'jog' ? 0.8 : 1.1
        const legAngle = swing * amp
        applyRot('thighL', 'swing', legAngle)
        applyRot('thighR', 'swing', -legAngle)
        applyRot('shinL', 'bend', Math.max(0, -Math.sin(p * Math.PI * 2)) * 0.8)
        applyRot('shinR', 'bend', Math.max(0, -Math.sin(p * Math.PI * 2 + Math.PI)) * 0.8)
        applyRot('footL', 'bend', 0.15)
        applyRot('footR', 'bend', 0.15)
        applyRot('upperArmL', 'swing', -legAngle * 0.8)
        applyRot('upperArmR', 'swing', legAngle * 0.8)
        applyRot('foreArmL', 'bend', 0.3)
        applyRot('foreArmR', 'bend', 0.3)
        if (input.gait === 'run') bodyPitch = 0.15
        break
      }
      case 'crouch': {
        const hip = 1.85
        const knee = 2.05
        applyRot('thighL', 'swing', hip)
        applyRot('thighR', 'swing', hip)
        applyRot('shinL', 'bend', knee)
        applyRot('shinR', 'bend', knee)
        bodyPitch = 0.55
        applyRot('upperArmL', 'swing', 0.65)
        applyRot('upperArmR', 'swing', 0.65)
        applyRot('foreArmL', 'bend', -0.35)
        applyRot('foreArmR', 'bend', -0.35)
        break
      }
      case 'sit': {
        applyRot('thighL', 'swing', Math.PI / 2)
        applyRot('thighR', 'swing', Math.PI / 2)
        applyRot('shinL', 'bend', Math.PI / 2)
        applyRot('shinR', 'bend', Math.PI / 2)
        break
      }
      case 'lie': {
        bodyPitch = Math.PI / 2
        break
      }
      case 'fall': {
        bodyPitch = -1.4
        applyRot('upperArmL', 'swing', -2.2)
        applyRot('upperArmR', 'swing', -2.2)
        applyRot('thighL', 'swing', 0.3)
        applyRot('thighR', 'swing', -0.2)
        break
      }
    }

    // Natural stance: lower the T-pose arms toward the sides, slight spread.
    applyRot('upperArmL', 'drop', 1.2)
    applyRot('upperArmR', 'drop', 1.2)
    applyRot('upperArmL', 'abduct', 0.12)
    applyRot('upperArmR', 'abduct', 0.12)

    // Whole-body pitch (lie/fall/run lean) — applied on the hips.
    if (bodyPitch !== 0 && map.hips) {
      const hipsAxes = axes.get(map.hips)!
      const pitchAxis = hipsAxes.pitch!
      tmpQ.setFromAxisAngle(pitchAxis, bodyPitch * hipsAxes.pitchSign!)
      map.hips.quaternion.multiply(tmpQ)
    }

    // 3. Manual joint overrides on top of the gait (18 channels, same keys
    //    and signs as the procedural person).
    const ov = input.overrides
    if (ov) {
      applyRot('upperArmL', 'swing', ov.shoulderLX ?? 0)
      applyRot('upperArmR', 'swing', ov.shoulderRX ?? 0)
      applyRot('upperArmL', 'abduct', ov.shoulderLZ ?? 0)
      applyRot('upperArmR', 'abduct', -(ov.shoulderRZ ?? 0))
      applyRot('foreArmL', 'bend', -(ov.elbowL ?? 0))
      applyRot('foreArmR', 'bend', -(ov.elbowR ?? 0))
      applyRot('thighL', 'swing', ov.hipLX ?? 0)
      applyRot('thighR', 'swing', ov.hipRX ?? 0)
      applyRot('thighL', 'abduct', ov.hipLZ ?? 0)
      applyRot('thighR', 'abduct', -(ov.hipRZ ?? 0))
      applyRot('shinL', 'bend', ov.kneeL ?? 0)
      applyRot('shinR', 'bend', ov.kneeR ?? 0)
      applyRot('spine', 'swing', ov.torsoX ?? 0)
      applyRot('chest', 'swing', (ov.torsoX ?? 0) * 0.6)
      if (map.spine) {
        const a = axes.get(map.spine)!.twist!
        tmpQ.setFromAxisAngle(a, ov.torsoY ?? 0)
        map.spine.quaternion.multiply(tmpQ)
      }
      applyRot('chest', 'lean', -(ov.torsoZ ?? 0))
      applyRot('neck', 'swing', ov.headX ?? 0)
      applyRot('head', 'swing', ov.headX ?? 0)
      if (map.head) {
        const a = axes.get(map.head)!.twist!
        tmpQ.setFromAxisAngle(a, ov.headY ?? 0)
        map.head.quaternion.multiply(tmpQ)
      }
      applyRot('head', 'lean', -(ov.headZ ?? 0))
    }

    // 4. Ground clamp: compute the lowest mapped bone in model space (with
    //    our clamp offset zeroed, so it never accumulates), then lift the
    //    whole model so the measured sole plane rests exactly at y=0.
    scene.position.y = 0
    scene.updateMatrixWorld(true)
    let minY = Infinity
    for (const bone of Object.values(map) as THREE.Bone[]) {
      const y = new THREE.Vector3().setFromMatrixPosition(bone.matrixWorld).y
      if (y < minY) minY = y
    }
    // Breathing bob for stand/gesture (same amplitude as builders).
    const bob =
      input.gait === 'stand' || input.gait === 'gesture' ? Math.sin(input.time * 1.5) * 0.005 : 0
    scene.position.y = -(minY + soleOffset) + bob
    scene.updateMatrixWorld(true)
  }

  // Tint: retarget the clay material (or our kept-material clones) softly.
  const setTint = (color: string | null): void => {
    const target = mutedClay(color)
    if (params?.keepMaterial !== true) {
      clay.color.copy(target)
    } else {
      for (const mesh of meshes) {
        const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material]
        for (const m of mats as THREE.MeshLambertMaterial[]) {
          if (m.userData?.baseColor) {
            m.color.copy(m.userData.baseColor as THREE.Color).lerp(target, 0.5)
          }
        }
      }
    }
  }

  // Prime a neutral pose so the model never shows for one frame in raw T-pose.
  animate({ gait: 'stand', phase: 0, speed: 0, distance: 0, time: 0 })

  return { animate, setTint, mappedBones }
}
