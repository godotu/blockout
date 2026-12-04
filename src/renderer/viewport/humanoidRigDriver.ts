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
 * Rotation engine — MODEL-SPACE CONJUGATION (exact for any exporter):
 * every semantic motion is expressed as a rotation `R_model` about a
 * MODEL-SPACE axis (character forward / right / up), then converted to the
 * bone's local quaternion with the strict conjugated formula
 *
 *     Q_new_local = Q_parent^-1 * R_model * Q_parent * Q_current_local
 *
 * applied parent-first. `Q_parent` is the parent's orientation relative to
 * the MODEL frame (the scene node) — never the world — so an entity root
 * heading never shears the pose, and `Q_current` is whatever the bone is
 * wearing this frame (bind pose, or the mocap sample AnimationMixer just
 * wrote, so gait/overrides stack on top of the capture). This is exact for
 * any modeling software's bone rest orientation and any cm/m skeleton
 * scaling — no per-rig axis probing, no inverted crouches, no
 * backwards-folded knees.
 *
 * Facing alignment: ecosystems like Mixamo / Mesh2Motion bake the character
 * front at +Z, but Blockout's convention (builders.ts) is FORWARD IS -Z. A
 * measured facing=+1 model gets a one-time π yaw on the scene node — bones
 * keep all their math in the model's own frame, only the root presentation
 * rotates, so the figure faces exactly where the built-in person.* faces
 * (nose, chest and leg swing all toward -Z; walking never moonwalks).
 *
 * Extras layered on top of the raw rig:
 *   - Clean matte clay material (params.keepMaterial keeps the source).
 *     Source normalMaps survive the clay pass (shared clay variants), so
 *     high-poly cloth folds / facial sculpts keep their relief.
 *   - Muted Morandi/plaster tint from a #rrggbb params.color.
 *   - Body-type / numeric build: ONE gentle X/Z widening on the trunk root
 *     (clamped [0.84, 1.24]) which the whole torso skin inherits; direct
 *     children (neck / head / upper arms) get an exact inverse-compensated
 *     scale so the head stays a perfect sphere and arm LENGTH is untouched.
 *   - Optional heightMeters normalization (rescale + sole at y=0).
 *   - Sculptural hair attachments (hairAttachments.ts), de-scaled by the
 *     head bone's WORLD scale so they stay visible on cm-scaled rigs — and
 *     skipped entirely on high-poly (>5000 tri) humans that carry their own
 *     sculpted hair, unless params.forceHair insists.
 *
 * Every frame: restore the captured bind pose, apply the gait pose +
 * overrides, then clamp the whole model so the lowest mapped BONE (not the
 * unscaled bind-pose bounding box) rests exactly on y=0.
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
  | 'clavicleL'
  | 'clavicleR'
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
  // OPTIONAL clavicle/collar bones — MUST be matched BEFORE the upper-arm
  // scan, never as an upperArm alias: on Mixamo rigs 'LeftShoulder' IS the
  // clavicle and letting it grab upperArmL would drive the whole arm off
  // the shoulder joint.
  clavicleL: ['claviclel', 'leftclavicle', 'clavicleleft', 'claviculel', 'shoulderl', 'leftshoulder', 'collarboneleft'],
  clavicleR: ['clavicler', 'rightclavicle', 'claviceright', 'claviculer', 'shoulderr', 'rightshoulder', 'collarboneright'],
  upperArmL: ['upperarml', 'leftupperarm', 'leftarm', 'arml', 'upperarmleft'],
  upperArmR: ['upperarmr', 'rightupperarm', 'rightarm', 'armr', 'upperarmright'],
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

/**
 * Hand-tuned trunk widths for the named build presets (visual coefficient
 * tuning): gentle, natural shoulder-to-chest transition — never balloon-ish.
 */
const TRUNK_WIDTH_PRESETS: Record<string, number> = {
  slim: 0.9,
  athletic: 1.08,
  heavy: 1.16,
  obese: 1.22
}

/**
 * Gentle visual widening for the trunk — clamped hard to [0.84, 1.24] so
 * even `obese` never looks like a balloon or breaks skinning weights.
 * Named presets use the tuned table above.
 */
function trunkWidthOf(buildScale: number, bodyType?: unknown): number {
  if (typeof bodyType === 'string') {
    const preset = TRUNK_WIDTH_PRESETS[bodyType.trim().toLowerCase()]
    if (preset !== undefined) return preset
  }
  return THREE.MathUtils.clamp(1 + (buildScale - 1) * 0.55, 0.84, 1.24)
}

// ---------------------------------------------------------------------------
// Muted clay tint (kept in step with builders.ts applyMutedTorsoTint)
// ---------------------------------------------------------------------------

const CLAY_BASE = 0xb8b5ae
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
  // Gentle Morandi / plaster pastel: saturation squeezed low, lightness kept
  // high — never a deep brown/green plastic block.
  return new THREE.Color().setHSL(
    hsl.h,
    Math.min(hsl.s, 0.25),
    THREE.MathUtils.clamp(hsl.l, 0.62, 0.72),
    THREE.SRGBColorSpace
  )
}

// ---------------------------------------------------------------------------
// Driver attachment
// ---------------------------------------------------------------------------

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

/**
 * Detect the model's own facing: +1 = the character's front points at +Z
 * (the glTF/Mixamo/Mesh2Motion default), -1 = front points at -Z. Derived
 * from the shoulder axis: the Left→Right arm vector IS the character's
 * right direction, and right = (-facing, 0, 0).
 */
function detectFacingSign(map: HumanoidBoneMap, invModelMat: THREE.Matrix4): number {
  const l = map.upperArmL
  const r = map.upperArmR
  if (!l || !r) return 1
  const p1 = new THREE.Vector3().setFromMatrixPosition(l.matrixWorld).applyMatrix4(invModelMat)
  const p2 = new THREE.Vector3().setFromMatrixPosition(r.matrixWorld).applyMatrix4(invModelMat)
  const d = p2.sub(p1)
  if (Math.abs(d.x) < 1e-6) return 1
  return d.x > 0 ? -1 : 1
}

/**
 * Try to attach the humanoid rig driver to an imported GLB scene graph.
 * Returns null for non-humanoid props (zero impact on static meshes).
 */
export function attachHumanoidRigDriver(
  scene: THREE.Object3D,
  params?: Record<string, number | string | boolean>,
  animations?: THREE.AnimationClip[]
): HumanoidRigDriver | null {
  const map = mapHumanoidBones(scene)
  if (!map) return null

  scene.updateWorldMatrix(true, true)
  // MODEL-FRAME STRIPPING: every rig measurement below is expressed in the
  // scene node's own coordinate frame — the same frame RIGHT/FWD/UP and the
  // conjugation formula live in — never in the world. The outer entity
  // root's heading (rotationY) would otherwise flip L/R arm detection and
  // change the pose purely because the character turned in the world. With
  // heading 0 (the classic load path) this matrix is the identity, so the
  // measured numbers are exactly what they always were.
  const invModelMat = scene.matrixWorld.clone().invert()
  // Capture the REST pose of EVERY bone under the scene — not just the 14-16
  // mapped ones. Mixamo GLBs carry 28-65 bones (fingers, toes, aux spine)
  // and AnimationMixer writes ALL of them; unmapped bones would otherwise
  // keep a dirty mocap pose forever after switching back to stand/sit.
  const bind = new Map<THREE.Bone, BindPose>()
  scene.traverse((obj) => {
    const bone = obj as THREE.Bone
    if (!bone.isBone || bind.has(bone)) return
    bind.set(bone, {
      quaternion: bone.quaternion.clone(),
      position: bone.position.clone(),
      scale: bone.scale.clone()
    })
  })

  // Facing: measured from the rig itself (falls back to the glTF default +Z).
  const facing =
    typeof params?.facingSign === 'number' && Math.abs(params.facingSign) === 1
      ? (params.facingSign as number)
      : detectFacingSign(map, invModelMat)
  const RIGHT = new THREE.Vector3(-facing, 0, 0) // character's right, model space
  const FWD = new THREE.Vector3(0, 0, facing) // character's front, model space
  const UP = new THREE.Vector3(0, 1, 0)
  // Blockout convention (builders.ts): FORWARD IS -Z. A model measured with
  // its native front at +Z (Mixamo / Mesh2Motion default) gets a one-time π
  // yaw on the scene node — all bone/conjugation math stays in the model's
  // own frame (RIGHT/FWD/UP above), only the root presentation rotates, so
  // the figure faces exactly where the built-in person.* faces (-Z).
  const alignYaw = facing > 0 ? Math.PI : 0

  // Arm-posture classification, measured straight from the bind pose: the
  // angle between the upperArm→foreArm vector and the model DOWN axis
  // (0, -1, 0). >65° is a real T-Pose (fold fully down); 10°–65° is an
  // A-Pose (NEVER fold 68° — only a gentle tuck toward the natural
  // standing carry, so A-Pose models are never raised or over-folded);
  // ≤10° already hangs down (no correction).
  const ARM_DOWN_FOLD_T = (14 * Math.PI) / 180 // T-Pose target: 14° off vertical
  const armSide = new Map<'upperArmL' | 'upperArmR', number>()
  const armFold = new Map<'upperArmL' | 'upperArmR', number>()
  let bindIsAPose = false
  {
    const angles: number[] = []
    for (const key of ['upperArmL', 'upperArmR'] as const) {
      const foreName = key === 'upperArmL' ? 'foreArmL' : 'foreArmR'
      const ua = map[key]
      const fa = map[foreName]
      if (!ua || !fa) {
        armSide.set(key, key === 'upperArmL' ? -1 : 1)
        armFold.set(key, 0)
        angles.push(0)
        continue
      }
      ua.updateWorldMatrix(true, false)
      fa.updateWorldMatrix(true, false)
      // Model-local positions: heading-invariant (see invModelMat above).
      const p1 = new THREE.Vector3().setFromMatrixPosition(ua.matrixWorld).applyMatrix4(invModelMat)
      const p2 = new THREE.Vector3().setFromMatrixPosition(fa.matrixWorld).applyMatrix4(invModelMat)
      const dx = p2.x - p1.x
      const dy = p2.y - p1.y
      armSide.set(key, dx >= 0 ? 1 : -1)
      const len = Math.hypot(dx, dy)
      const ang = len < 1e-6 ? 0 : Math.acos(THREE.MathUtils.clamp(-dy / len, -1, 1))
      angles.push(ang)
      let fold = 0
      if (ang > (65 * Math.PI) / 180) {
        // True T-Pose: fold down until the arm is ~14° off vertical.
        fold = ang - ARM_DOWN_FOLD_T
      } else if (ang > (10 * Math.PI) / 180) {
        // A-Pose: only a light tuck (≤20°) toward the natural carry — never
        // a big fixed rotation, never any raise.
        fold = Math.min((ang - (12 * Math.PI) / 180) * 0.35, (20 * Math.PI) / 180)
      }
      armFold.set(key, Math.max(0, fold))
    }
    bindIsAPose = angles.every((a) => a > (10 * Math.PI) / 180 && a <= (65 * Math.PI) / 180)
  }

  // Built-in motion-capture playback (optional 3rd argument, fully
  // backward compatible): when the caller passes AnimationClips (e.g. the
  // GLTF's own gltf.animations) we pick a walk/run clip and sample it with
  // an AnimationMixer at input.time whenever the gait asks for locomotion.
  const mocapClip =
    animations && animations.length > 0
      ? (animations.find((c) => /walk|run/i.test(c.name)) ?? animations[0])
      : null
  const mixer = mocapClip ? new THREE.AnimationMixer(scene) : null
  if (mixer && mocapClip) mixer.clipAction(mocapClip).play()

  // Base measurements from the RAW BIND-POSE geometry. Deliberately NOT
  // Box3.setFromObject(scene): on a SkinnedMesh that computes the skinned
  // vertices at the CURRENT pose (useless/overwritten once we pose the
  // bones). geometry.boundingBox transformed by the mesh's world matrix is
  // the stable bind-pose footprint (sole thickness / hair tip).
  const bindBox = new THREE.Box3()
  const corner = new THREE.Vector3()
  let bindBoxTouched = false
  scene.updateWorldMatrix(true, true)
  scene.traverse((obj) => {
    const mesh = obj as THREE.Mesh
    if (!(mesh.isMesh ?? false) || !mesh.geometry) return
    const geo = mesh.geometry as THREE.BufferGeometry
    if (geo.boundingBox == null) geo.computeBoundingBox()
    const bb = geo.boundingBox as THREE.Box3
    if (!bb) return
    for (let i = 0; i < 8; i++) {
      corner
        .set(i & 1 ? bb.max.x : bb.min.x, i & 2 ? bb.max.y : bb.min.y, i & 4 ? bb.max.z : bb.min.z)
        .applyMatrix4(mesh.matrixWorld)
      if (bindBoxTouched) bindBox.expandByPoint(corner)
      else {
        bindBox.setFromPoints([corner])
        bindBoxTouched = true
      }
    }
  })
  if (!bindBoxTouched) bindBox.setFromObject(scene)
  // NaN / ∞ guards: bone-only rigs (or degenerate geometry) can leave the
  // bind box empty and minBoneY at Infinity — fall back to a sane 1.7m
  // figure height and a zero sole offset instead of poisoning every
  // subsequent matrix with NaN/±Infinity positions.
  const bindMetricsOk =
    bindBoxTouched &&
    !bindBox.isEmpty() &&
    Number.isFinite(bindBox.min.y) &&
    Number.isFinite(bindBox.max.y)
  let minBoneY = Infinity
  for (const bone of Object.values(map) as THREE.Bone[]) {
    const y = new THREE.Vector3().setFromMatrixPosition(bone.matrixWorld).y
    if (y < minBoneY) minBoneY = y
  }
  let baseHeight = bindMetricsOk ? Math.max(0.2, bindBox.max.y - bindBox.min.y) : 1.7
  if (!Number.isFinite(baseHeight) || baseHeight < 0.2) baseHeight = 1.7
  let soleOffset = bindMetricsOk && Number.isFinite(minBoneY) ? bindBox.min.y - minBoneY : 0
  if (!Number.isFinite(soleOffset)) soleOffset = 0

  // Height normalization: rescale the whole model, clamp to [0.75, 2.30].
  let heightScale = 1
  const hm = params?.heightMeters
  if (typeof hm === 'number' && Number.isFinite(hm) && hm > 0) {
    heightScale = THREE.MathUtils.clamp(hm, 0.75, 2.3) / baseHeight
  }
  scene.scale.setScalar(heightScale)

  // Clay material pass (unless the source materials are wanted).
  const bodyColor = mutedClay(typeof params?.color === 'string' ? params.color : null)
  const clay = new THREE.MeshStandardMaterial({
    color: bodyColor,
    roughness: 0.78,
    metalness: 0.02,
    flatShading: false
  })
  // Sculpted-detail clay: a source material carrying a normalMap (high-poly
  // cloth folds / facial detail baked into the map) gets a clay variant that
  // RETAINS the map + strength — plain matte clay alone would harden the
  // sculpt. Variants are shared per source normalMap texture; meshes without
  // a normalMap keep sharing the single `clay` instance.
  const clayNormalMats: THREE.MeshStandardMaterial[] = []
  const clayVariants = new Map<THREE.Texture, THREE.MeshStandardMaterial>()
  const clayFor = (src: THREE.Material | undefined): THREE.MeshStandardMaterial => {
    const sm = src as THREE.MeshStandardMaterial
    const nrm = sm ? sm.normalMap : null
    if (!nrm) return clay
    let m = clayVariants.get(nrm)
    if (!m) {
      m = clay.clone()
      m.normalMap = nrm
      if (sm.normalScale) m.normalScale = sm.normalScale.clone()
      clayVariants.set(nrm, m)
      clayNormalMats.push(m)
    }
    return m
  }
  const clampPbr = (m: THREE.Material): THREE.Material => {
    const sm = m as THREE.MeshStandardMaterial
    if (sm.isMeshStandardMaterial) {
      // No environment map in the viewport: clamp metalness DOWN and
      // roughness UP so skin and dark fabrics stay bright and readable.
      sm.metalness = Math.min(sm.metalness ?? 0, 0.15)
      sm.roughness = Math.max(sm.roughness ?? 1, 0.45)
    }
    return m
  }
  const meshes: (THREE.Mesh | THREE.SkinnedMesh)[] = []
  if (params?.keepMaterial !== true) {
    scene.traverse((obj) => {
      const mesh = obj as THREE.Mesh
      if (!(mesh.isMesh ?? false)) return
      meshes.push(mesh as THREE.SkinnedMesh)
      // Array materials key off the FIRST entry, mirroring keepMaterial.
      const src = Array.isArray(mesh.material)
        ? (mesh.material as THREE.Material[])[0]
        : (mesh.material as THREE.Material | undefined)
      mesh.material = clayFor(src)
    })
  } else {
    const wantsTint = typeof params?.color === 'string' && HEX_RE.test(params.color.trim())
    scene.traverse((obj) => {
      const mesh = obj as THREE.Mesh
      if (!(mesh.isMesh ?? false)) return
      meshes.push(mesh as THREE.SkinnedMesh)
      if (!wantsTint) {
        if (Array.isArray(mesh.material)) mesh.material = mesh.material.map(clampPbr)
        else mesh.material = clampPbr(mesh.material as THREE.Material)
      }
    })
    if (wantsTint) {
      // Even with kept materials, a valid color still tints softly.
      const tint = mutedClay(params.color as string)
      for (const mesh of meshes) {
        // Preserve the material's original SHAPE: single -> single Material,
        // array -> array. GLTF meshes normally have ONE material and a
        // geometry with NO groups; three.js draws array materials only per
        // geometry.groups, so forcing a single material into a 1-element
        // array issues zero draws and makes the whole model disappear.
        const source = mesh.material
        const tintOne = (m: THREE.Material): THREE.Material => {
          const cm = clampPbr((m as THREE.MeshStandardMaterial).clone()) as THREE.MeshStandardMaterial
          if (cm.color) {
            cm.userData.baseColor = cm.color.clone()
            cm.color.lerp(tint, 0.5)
          }
          return cm
        }
        mesh.material = Array.isArray(source)
          ? source.map(tintOne)
          : tintOne(source as THREE.Material)
      }
    }
  }

  // --- Build (fat/thin) -----------------------------------------------------
  // ONE gentle X/Z widening `w` on the trunk ROOT; spine/chest keep their
  // bind local scale, so every trunk bone ends up with world scale w — the
  // torso skin fattens uniformly while NO length (Y) changes. Direct
  // children of the topmost trunk bone (neck / head / upper arms / clavicles)
  // get an exact inverse-compensated scale (bind / w) so their WORLD scale
  // stays exactly 1: head stays a perfect sphere, arms stay their exact
  // bind length — no 2-meter gibbon arms, no squashed skulls.
  const buildScale = resolveBuildScale(params)
  const trunkW = trunkWidthOf(buildScale, params?.bodyType ?? params?.build)
  // Clavicles count too: on Mixamo-style rigs the arms hang off the
  // clavicles, and an uncompensated clavicle would let the widened trunk
  // stretch the whole shoulder girdle (and with it the arms) sideways.
  const COMPENSATED: HumanoidBoneName[] = [
    'neck',
    'head',
    'clavicleL',
    'clavicleR',
    'upperArmL',
    'upperArmR'
  ]

  const applyBuild = (): void => {
    const trunkRoot = (map.hips ?? map.spine ?? map.chest) as THREE.Bone | undefined
    if (!trunkRoot) return
    const rootBind = bind.get(trunkRoot)!
    trunkRoot.scale.set(rootBind.scale.x * trunkW, rootBind.scale.y, rootBind.scale.z * trunkW)
    // Topmost trunk bone = the one the arms/head actually hang off.
    const trunkTop = (map.chest ?? map.spine ?? map.hips) as THREE.Bone
    // Neck/head/upperArms directly under the trunk get the exact inverse.
    for (const name of COMPENSATED) {
      const child = map[name]
      if (!child || child.parent !== trunkTop) continue
      const cb = bind.get(child)!
      child.scale.set(cb.scale.x / trunkW, cb.scale.y, cb.scale.z / trunkW)
    }
  }
  applyBuild()

  // Triangle budget across the whole model: a high-poly photoreal human
  // (>5000 tris) arrives with its own sculpted hair and face — capping it
  // with the low-poly clay wig is a disfiguring downgrade (a giant
  // "pot-lid bowl cut" over a 30k-tri Meshy face). Skip the wig unless the
  // caller insists with forceHair; low-poly rigs (test skeletons, bald base
  // meshes ≤5000 tris) keep it.
  let totalTriangles = 0
  scene.traverse((obj) => {
    const mesh = obj as THREE.Mesh
    if (!(mesh.isMesh ?? false) || !mesh.geometry) return
    const geo = mesh.geometry as THREE.BufferGeometry
    const verts = geo.index ? geo.index.count : (geo.attributes.position?.count ?? 0)
    totalTriangles += Math.max(0, Math.floor(verts / 3))
  })
  const wigAllowed = totalTriangles <= 5000 || params?.forceHair === true

  // Hair: attach to the head bone, sized from the bind skeleton's real
  // head radius (head ≈ 6.8% of the FINAL standing height — baseHeight ×
  // heightScale, so a heightMeters-normalized model gets a proportionate
  // wig, not a pea on a giant), then DE-SCALED by the head bone's current
  // WORLD scale — on a cm-scaled rig (internal 0.01 bone scale) an
  // unscaled hair group would shrink to 1mm and vanish.
  const hair = typeof params?.hair === 'string' ? params.hair : undefined
  if (hair && hair !== 'keep' && wigAllowed) {
    const head = map.head
    if (head) {
      head.updateWorldMatrix(true, false)
      const ws = head.getWorldScale(new THREE.Vector3())
      const effectiveHeight = baseHeight * heightScale
      const headRadius = Math.max(0.02, effectiveHeight * 0.068)
      const attachment = buildHairAttachment(hair, headRadius)
      if (attachment) {
        attachment.scale.set(1 / Math.max(ws.x, 1e-6), 1 / Math.max(ws.y, 1e-6), 1 / Math.max(ws.z, 1e-6))
        // Sit the hair on the head CROWN: the head bone origin sits at the
        // base of the skull/neck, so lift headRadius*1.25 along the model
        // world +Y — inverse-rotated into the head bone's local frame AND
        // divided back down by the bone's world scale (a world-meters
        // offset pasted into a cm-scaled local frame would otherwise miss
        // by the scale factor). The hair then caps the skull without
        // covering the face or chin.
        const hq = head.getWorldQuaternion(new THREE.Quaternion())
        const upLocal = new THREE.Vector3(0, headRadius * 1.25, 0).applyQuaternion(hq.invert())
        attachment.position.set(
          upLocal.x / Math.max(ws.x, 1e-6),
          upLocal.y / Math.max(ws.y, 1e-6),
          upLocal.z / Math.max(ws.z, 1e-6)
        )
        // bald / grey styles read as elderly silver grey, softly tinted.
        if (hair === 'bald' || hair === 'grey') {
          const silver = new THREE.Color(0xaeb0b5)
          attachment.traverse((obj) => {
            const mesh = obj as THREE.Mesh
            if (!(mesh.isMesh ?? false)) return
            const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material]
            for (const m of mats as THREE.MeshStandardMaterial[]) {
              if (m?.color) m.color.lerp(silver, 0.65)
            }
          })
        }
        head.add(attachment)
      }
    }
  }

  // Bones ordered parent-first so conjugation always sees the parent's
  // already-updated world quaternion.
  const depthOf = (bone: THREE.Object3D): number => {
    let d = 0
    for (let o = bone.parent; o; o = o.parent) d++
    return d
  }
  const orderedBones = (Object.values(map) as THREE.Bone[]).sort(
    (a, b) => depthOf(a) - depthOf(b)
  )

  // Pending MODEL-SPACE rotations per bone, accumulated during pose setup.
  const pending = new Map<THREE.Bone, THREE.Quaternion>()
  const tmpR = new THREE.Quaternion()
  const mrot = (name: HumanoidBoneName, axis: THREE.Vector3, angle: number): void => {
    const bone = map[name]
    if (!bone || angle === 0) return
    tmpR.setFromAxisAngle(axis, angle)
    const cur = pending.get(bone)
    if (cur) {
      cur.premultiply(tmpR) // apply the accumulated rotation first, then this
    } else {
      pending.set(bone, tmpR.clone())
    }
  }

  const mappedBones = Object.keys(map)

  const animate = (input: AnimInput): void => {
    // 1. Restore the captured bind pose (rotations, positions, scales).
    for (const [bone, b] of bind) {
      bone.quaternion.copy(b.quaternion)
      bone.position.copy(b.position)
      bone.scale.copy(b.scale)
    }
    applyBuild()
    pending.clear()

    // 2. Gait pose — model-space semantics. Absolute shin angles are derived
    //    from hip flexion: shinAbs = hipAngle - kneeFlex (knee flex ≥ 0).
    const p = input.phase
    const swing = Math.sin(p * Math.PI * 2)
    let bodyPitch = 0 // root pitch about the model RIGHT axis (lie/fall)

    // Built-in motion-capture playback: when the caller supplied clips and
    // the gait asks for locomotion, the sampled mocap replaces the
    // procedural pose entirely (overrides still stack on top).
    const mocapActive =
      mixer != null &&
      (input.gait === 'walk' || input.gait === 'jog' || input.gait === 'run')
    if (mocapActive) mixer!.setTime(input.time)

    if (!mocapActive) switch (input.gait) {
      case 'stand':
      case 'gesture': {
        if (input.gait === 'gesture') {
          // Right arm raised, hand gesturing.
          mrot('upperArmR', RIGHT, -2.3)
          mrot('foreArmR', RIGHT, -0.4 + Math.sin(input.time * 2) * 0.3)
        }
        break
      }
      case 'walk':
      case 'jog':
      case 'run': {
        // Natural biomechanical gait: modest leg swing, knees flexing only
        // during the swing-through phase, arms counter-swing gently,
        // elbows stay softly bent, chest counter-twists a touch — no
        // exaggerated back-kicks, no windmilling arms.
        const amp = input.gait === 'walk' ? 0.33 : input.gait === 'jog' ? 0.8 : 1.1
        const kneeAmp = input.gait === 'walk' ? 0.48 : input.gait === 'jog' ? 0.7 : 0.95
        const armAmp = input.gait === 'walk' ? 0.2 : input.gait === 'jog' ? 0.55 : 0.8
        const twistAmp = input.gait === 'walk' ? 0.06 : input.gait === 'jog' ? 0.1 : 0.14
        const cyc = p * Math.PI * 2
        const legAngle = swing * amp
        const kneeL = Math.max(0, Math.sin(cyc - 0.65)) * kneeAmp
        const kneeR = Math.max(0, Math.sin(cyc - 0.65 + Math.PI)) * kneeAmp
        mrot('thighL', RIGHT, legAngle)
        mrot('thighR', RIGHT, -legAngle)
        // Absolute shin angles: hip flexion minus knee flexion (≥ 0 flex).
        mrot('shinL', RIGHT, legAngle - kneeL)
        mrot('shinR', RIGHT, -legAngle - kneeR)
        // Arms counter-swing lightly; elbows keep a soft 0.08–0.24 bend.
        mrot('upperArmL', RIGHT, (-legAngle / amp) * armAmp)
        mrot('upperArmR', RIGHT, (legAngle / amp) * armAmp)
        const foreBase = input.gait === 'walk' ? 0.16 : 0.3
        const foreWave = input.gait === 'walk' ? 0.08 : 0.1
        mrot('foreArmL', RIGHT, -(foreBase + swing * foreWave))
        mrot('foreArmR', RIGHT, -(foreBase - swing * foreWave))
        // Chest gently counter-twists against the pelvis.
        mrot('chest', UP, -swing * twistAmp)
        if (input.gait === 'run') {
          mrot('spine', RIGHT, 0.09)
          mrot('chest', RIGHT, 0.09)
        }
        break
      }
      case 'crouch': {
        // Deep squat: thighs 105° forward, knees flexed so the shins come
        // back down (105° - 115° = -10° absolute, feet under the hips),
        // torso leaning forward a gentle 22° total. NEVER an inversion.
        const hip = (105 * Math.PI) / 180
        const knee = (115 * Math.PI) / 180
        mrot('thighL', RIGHT, hip)
        mrot('thighR', RIGHT, hip)
        // Knees fold BACK: -115° about the model right axis (opposite sign
        // to the thigh flexion) so the shins tuck slightly behind, feet
        // flat on the ground, weight balanced over the soles.
        mrot('shinL', RIGHT, -knee)
        mrot('shinR', RIGHT, -knee)
        mrot('spine', RIGHT, 0.13)
        mrot('chest', RIGHT, 0.25)
        // Arms naturally bent in front of the body.
        mrot('upperArmL', RIGHT, -0.35)
        mrot('upperArmR', RIGHT, -0.35)
        mrot('foreArmL', RIGHT, -0.5)
        mrot('foreArmR', RIGHT, -0.5)
        break
      }
      case 'sit': {
        // Chair sit: thighs 90° forward (horizontal), knees flexed 90° so
        // the shins hang straight down, torso upright.
        const hip = Math.PI / 2
        mrot('thighL', RIGHT, hip)
        mrot('thighR', RIGHT, hip)
        // Knees fold DOWN: shins rotate -90° (opposite sign to the thigh's
        // +90°) so they hang vertically, feet level on the floor.
        mrot('shinL', RIGHT, -Math.PI / 2)
        mrot('shinR', RIGHT, -Math.PI / 2)
        break
      }
      case 'lie': {
        // Whole-body root pitch: lie flat on the back, face up.
        bodyPitch = (Math.PI / 2) * facing
        break
      }
      case 'fall': {
        bodyPitch = -1.4 * facing
        mrot('upperArmL', RIGHT, -2.2)
        mrot('upperArmR', RIGHT, -2.2)
        mrot('thighL', RIGHT, 0.3)
        mrot('thighR', RIGHT, -0.2)
        break
      }
    }

    // Natural stance: T-Pose arms folded down against the sides (only for
    // a measured bind angle > 65°); an A-Pose bind only gets a light tuck.
    // Skipped during mocap playback — the clavicle/upper-arm compensation
    // below handles the A-Pose shoulder drop instead. Rotation is about the
    // model FORWARD axis; the sign derives from the measured arm side.
    for (const key of ['upperArmL', 'upperArmR'] as const) {
      if (mocapActive) break
      const s = armSide.get(key) ?? (key === 'upperArmL' ? -1 : 1)
      const fold = armFold.get(key) ?? 0
      if (fold > 0) mrot(key, FWD, -facing * s * fold)
      mrot(key, FWD, facing * s * 0.12) // slight outward spread
    }

    // Mocap anti-slouch compensation: Mixamo capture recorded on a T-Pose
    // rig, played back on an A-Pose model, sinks the shoulders (slumped
    // look). Lift the clavicles +14° along the model FORWARD axis and
    // counter-rotate the upper arms -12° to cancel, keeping the hands on
    // their mocap trajectory.
    if (mocapActive && bindIsAPose) {
      for (const side of ['L', 'R'] as const) {
        const key: 'upperArmL' | 'upperArmR' = side === 'L' ? 'upperArmL' : 'upperArmR'
        const s = armSide.get(key) ?? (side === 'L' ? -1 : 1)
        mrot(side === 'L' ? 'clavicleL' : 'clavicleR', FWD, facing * s * ((14 * Math.PI) / 180))
        mrot(key, FWD, -facing * s * ((12 * Math.PI) / 180))
      }
    }

    // 3. Manual joint overrides on top of the gait (18 channels, same keys
    //    as the procedural person), expressed in model space.
    const ov = input.overrides
    if (ov) {
      mrot('upperArmL', RIGHT, ov.shoulderLX ?? 0)
      mrot('upperArmR', RIGHT, ov.shoulderRX ?? 0)
      const sL = armSide.get('upperArmL') ?? -1
      const sR = armSide.get('upperArmR') ?? 1
      mrot('upperArmL', FWD, facing * sL * (ov.shoulderLZ ?? 0))
      mrot('upperArmR', FWD, facing * sR * -(ov.shoulderRZ ?? 0))
      mrot('foreArmL', RIGHT, -(ov.elbowL ?? 0))
      mrot('foreArmR', RIGHT, -(ov.elbowR ?? 0))
      mrot('thighL', RIGHT, ov.hipLX ?? 0)
      mrot('thighR', RIGHT, ov.hipRX ?? 0)
      mrot('thighL', FWD, facing * sL * (ov.hipLZ ?? 0))
      mrot('thighR', FWD, facing * sR * -(ov.hipRZ ?? 0))
      mrot('shinL', RIGHT, -(ov.kneeL ?? 0))
      mrot('shinR', RIGHT, -(ov.kneeR ?? 0))
      mrot('spine', RIGHT, ov.torsoX ?? 0)
      mrot('chest', RIGHT, (ov.torsoX ?? 0) * 0.6)
      mrot('spine', UP, ov.torsoY ?? 0)
      mrot('chest', FWD, facing * -(ov.torsoZ ?? 0))
      mrot('neck', RIGHT, ov.headX ?? 0)
      mrot('head', RIGHT, ov.headX ?? 0)
      mrot('head', UP, ov.headY ?? 0)
      mrot('head', FWD, facing * -(ov.headZ ?? 0))
    }

    // 4. Conjugated application, parent-first: for every bone with a
    //    pending model-space rotation R:
    //        Q_local = Q_parent^-1 * R * Q_parent * Q_current
    //    Q_parent is the parent's orientation relative to the MODEL frame
    //    (the scene node) — never the raw world quaternion, which would
    //    drag the outer entity root's heading (rotationY) into the
    //    conjugation and shear legs/arms sideways the moment the character
    //    turns. The scene's own quaternion is reset first so a lie/fall
    //    body pitch left over from the previous frame can't leak into the
    //    frame either. Q_current (not the bind pose) is preserved as the
    //    base pose: without mocap it IS the bind pose restored in step 1,
    //    and during mocap playback it is what AnimationMixer just sampled —
    //    so gait/override rotations and the A-Pose shoulder compensation
    //    stack ON TOP of the capture instead of wiping the sampled swing
    //    back to bind.
    const Qp = new THREE.Quaternion()
    const curQ = new THREE.Quaternion()
    const sceneWorldQInv = new THREE.Quaternion()
    const tmpV = new THREE.Vector3()
    const tmpMat = new THREE.Matrix4()
    scene.quaternion.identity()
    scene.updateWorldMatrix(true, false)
    scene.getWorldQuaternion(sceneWorldQInv).invert()
    for (const bone of orderedBones) {
      const q = pending.get(bone)
      if (!q) continue
      curQ.copy(bone.quaternion)
      const parentObj = bone.parent
      if (parentObj) {
        parentObj.updateWorldMatrix(true, false)
        parentObj.getWorldQuaternion(Qp)
        // Strip the scene node's world rotation → pure model-local parent
        // frame (exactly identity for a bone hanging off the scene root).
        Qp.premultiply(sceneWorldQInv)
        bone.quaternion.copy(Qp).invert().multiply(q).multiply(Qp).multiply(curQ)
      } else {
        bone.quaternion.copy(q).multiply(curQ)
      }
    }
    pending.clear()

    // 5. Whole-body root pitch (lie / fall) — on the MODEL ROOT node, not
    //    just the hips, so the entire figure pivots as a rigid body. The
    //    pitch is a MODEL-SPACE rotation about RIGHT; a native +Z model
    //    additionally carries the alignment yaw (composed OUTSIDE the pitch,
    //    in the parent frame) so a supine `lie` stays flat on the back with
    //    the head/foot axis flipped onto the aligned -Z front.
    const pitchQ = new THREE.Quaternion().setFromAxisAngle(RIGHT, bodyPitch)
    if (alignYaw !== 0) {
      scene.quaternion.setFromAxisAngle(UP, alignYaw).multiply(pitchQ)
    } else {
      scene.quaternion.copy(pitchQ)
    }

    // 6. Ground clamp: lowest mapped BONE Y, measured in the SCENE PARENT's
    //    local frame (Box3.setFromObject on a SkinnedMesh only sees unscaled
    //    bind-pose vertices — bones are the precise, pose-aware signal).
    //    Raw world Y would anchor the figure to the WORLD floor: with the
    //    entity root on a mezzanine (parent y=3) or scaled (parent 1.25x)
    //    the body would teleport to world y=0 or float through the stage.
    //    Reset scene.position.y first, refresh the ancestor matrices, then
    //    pull each bone back through the parent's inverse world matrix.
    scene.position.y = 0
    if (scene.parent) scene.parent.updateWorldMatrix(true, false)
    scene.updateMatrixWorld(true)
    const parentInv = scene.parent ? tmpMat.copy(scene.parent.matrixWorld).invert() : null
    let minY = Infinity
    for (const bone of Object.values(map) as THREE.Bone[]) {
      tmpV.setFromMatrixPosition(bone.matrixWorld)
      if (parentInv) tmpV.applyMatrix4(parentInv)
      if (tmpV.y < minY) minY = tmpV.y
    }
    // Breathing bob for stand/gesture (same amplitude as builders).
    const bob =
      input.gait === 'stand' || input.gait === 'gesture' ? Math.sin(input.time * 1.5) * 0.005 : 0
    scene.position.y = -(minY + soleOffset * heightScale) + bob
    scene.updateMatrixWorld(true)
  }

  // Tint: retarget the clay material (or our kept-material clones) softly.
  const setTint = (color: string | null): void => {
    const target = mutedClay(color)
    if (params?.keepMaterial !== true) {
      clay.color.copy(target)
      for (const m of clayNormalMats) m.color.copy(target)
    } else {
      for (const mesh of meshes) {
        const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material]
        for (const m of mats as THREE.MeshStandardMaterial[]) {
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
