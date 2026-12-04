/**
 * GLB custom-model tint regression — material SHAPE preservation.
 *
 * Root cause guarded here: GLTF meshes usually carry ONE material and NO
 * `geometry.groups`. three.js `WebGLRenderer.renderObject` draws array
 * materials group-by-group:
 *
 *   if (Array.isArray(material)) {
 *     const groups = geometry.groups
 *     for (let i = 0; i < groups.length; i++) { ...draw group... }
 *   } else { ...draw whole geometry... }
 *
 * So if tinting rewrites `mesh.material = [singleMat]` on a geometry with
 * `groups.length === 0`, the loop body never runs -> the whole mesh
 * vanishes from the frame (render job still reports success). Fix: preserve
 * the original shape (single stays single, array stays array).
 */
import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import { attachHumanoidRigDriver } from '../humanoidRigDriver'
import { applyStaticClayTint } from '../staticClayTint'

// ---------------------------------------------------------------------------
// Minimal humanoid rig (mirrors humanoidRigDriver.test.ts makeRig)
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

const BONE_NAMES: Record<string, string> = {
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

interface Rig {
  group: THREE.Group
  bones: Record<string, THREE.Bone>
  body: THREE.SkinnedMesh
}

function makeRig(): Rig {
  const group = new THREE.Group()
  const bones: Record<string, THREE.Bone> = {}
  const byLogical: Record<string, THREE.Bone> = {}
  for (const [logicalName, , pos] of LAYOUT) {
    const bone = new THREE.Bone()
    bone.name = BONE_NAMES[logicalName]!
    bone.position.set(pos[0], pos[1], pos[2])
    bones[logicalName] = bone
    byLogical[logicalName] = bone
  }
  for (const [logicalName, parent] of LAYOUT) {
    if (parent) byLogical[parent]!.add(byLogical[logicalName]!)
    else group.add(byLogical[logicalName]!)
  }
  const geo = new THREE.BoxGeometry(0.4, 1.6, 0.25)
  const count = geo.attributes.position!.count
  const idx = new Uint16Array(count * 4)
  const wgt = new Float32Array(count * 4).fill(1)
  geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(idx, 4))
  geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(wgt, 4))
  geo.boundingBox = new THREE.Box3(new THREE.Vector3(-0.2, -0.85, -0.125), new THREE.Vector3(0.2, 0.75, 0.125))
  const body = new THREE.SkinnedMesh(geo)
  group.add(body)
  body.add(bones['hips']!)
  body.bind(new THREE.Skeleton([bones['hips']!]))
  group.updateMatrixWorld(true)
  return { group, bones, body }
}

/** A whole-mesh geometry with NO `geometry.groups` — the GLTF normal case. */
function grouplessGeometry(): THREE.BufferGeometry {
  const geo = new THREE.BufferGeometry()
  geo.setAttribute(
    'position',
    new THREE.Float32BufferAttribute(
      [
        -0.2, -0.2, 0,
        0.2, -0.2, 0,
        0.2, 0.2, 0,
        -0.2, 0.2, 0
      ],
      3
    )
  )
  geo.setAttribute('normal', new THREE.Float32BufferAttribute([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1], 3))
  // Deliberately NO setIndex(), NO addGroup() -> groups.length === 0.
  geo.boundingBox = new THREE.Box3(new THREE.Vector3(-0.2, -0.2, 0), new THREE.Vector3(0.2, 0.2, 0))
  return geo
}

/**
 * Mirrors the draw-call count of three.js `WebGLRenderer.renderObject()`:
 *   - material ARRAY  -> one draw per `geometry.groups` entry
 *   - single MATERIAL -> one draw for the whole geometry
 * So an array material on a groupless geometry issues ZERO draws and the
 * mesh is invisible (the render job still reports success), while a single
 * material always draws the whole geometry exactly once.
 */
function drawCallsFor(material: THREE.Material | THREE.Material[], geometry: THREE.BufferGeometry): number {
  return Array.isArray(material) ? geometry.groups.length : 1
}

// ---------------------------------------------------------------------------
// 1. humanoidRigDriver kept-material tint
// ---------------------------------------------------------------------------

describe('humanoid keepMaterial + color preserves material shape', () => {
  it('single-material mesh stays ONE Material and stores baseColor', () => {
    const rig = makeRig()
    expect(Array.isArray(rig.body.material)).toBe(false)
    const before = (rig.body.material as THREE.MeshStandardMaterial).color.clone()
    attachHumanoidRigDriver(rig.group, { keepMaterial: true, color: '#c94d4d' })
    const mat = rig.body.material as THREE.MeshStandardMaterial
    expect(Array.isArray(rig.body.material)).toBe(false)
    expect(mat.userData.baseColor).toBeInstanceOf(THREE.Color)
    expect((mat.userData.baseColor as THREE.Color).equals(before)).toBe(true)
    // 50% lerp toward muted clay => no longer the untouched base color.
    expect(mat.color.equals(before)).toBe(false)
  })

  it('array (dual) material mesh stays an ARRAY; every clone stores baseColor', () => {
    const rig = makeRig()
    const red = new THREE.MeshStandardMaterial({ color: 0xff0000 })
    const blue = new THREE.MeshStandardMaterial({ color: 0x0000ff })
    rig.body.material = [red, blue]
    attachHumanoidRigDriver(rig.group, { keepMaterial: true, color: '#2a8f2a' })
    const mats = rig.body.material
    expect(Array.isArray(mats)).toBe(true)
    expect((mats as THREE.Material[]).length).toBe(2)
    for (const m of mats as THREE.MeshStandardMaterial[]) {
      expect(m.userData.baseColor).toBeInstanceOf(THREE.Color)
    }
    // Clones, not the source instances (source stays untouched).
    expect((mats as THREE.Material[])[0]).not.toBe(red)
    expect(red.color.getHexString()).toBe('ff0000')
    expect(blue.color.getHexString()).toBe('0000ff')
  })

  it('groupless GLB-style geometry remains drawable after tint', () => {
    // WHY: the renderer draws an ARRAY material only per geometry group;
    // with groups.length === 0 a material array yields zero draw calls and
    // the mesh is invisible. Asserting single-material + no groups pins the
    // only combination where the whole geometry is drawn.
    const rig = makeRig()
    const geo = grouplessGeometry()
    const mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: 0xffffff }))
    rig.group.add(mesh)
    expect(geo.groups.length).toBe(0)
    expect(Array.isArray(mesh.material)).toBe(false)
    // Before tint: single material + no groups -> whole geometry drawn once.
    expect(drawCallsFor(mesh.material as THREE.Material, geo)).toBe(1)
    attachHumanoidRigDriver(rig.group, { keepMaterial: true, color: '#c94d4d' })
    // FIXED behavior: shape preserved -> renderer takes the whole-geometry
    // branch -> mesh is drawn.
    expect(Array.isArray(mesh.material)).toBe(false)
    expect((mesh.material as THREE.MeshStandardMaterial).userData.baseColor).toBeInstanceOf(THREE.Color)
    expect(drawCallsFor(mesh.material as THREE.Material, geo)).toBe(1)
    // RED-side proof (the pre-fix bug): had the tint wrapped the single
    // material into an array, groups.length === 0 makes the loop body never
    // run -> 0 draw calls -> the whole GLB body disappears from the frame.
    expect(drawCallsFor([mesh.material as THREE.Material], geo)).toBe(0)
  })
})

// ---------------------------------------------------------------------------
// 2. SceneManager.applyStaticClayTint (static non-humanoid GLB)
// ---------------------------------------------------------------------------

function staticScene(baseColor = 0xffffff): { group: THREE.Group; mesh: THREE.Mesh } {
  const group = new THREE.Group()
  const geo = new THREE.BoxGeometry()
  const mesh = new THREE.Mesh(geo, new THREE.MeshLambertMaterial({ color: baseColor }))
  group.add(mesh)
  return { group, mesh }
}

const hexOf = (mesh: THREE.Mesh): string =>
  ((mesh.material as THREE.MeshLambertMaterial).color as THREE.Color).getHexString()

describe('applyStaticClayTint color source + material shape', () => {
  it('keeps one single material on a grouped BoxGeometry', () => {
    const { group, mesh } = staticScene()
    applyStaticClayTint(group, { paramsColor: '#c94d4d' })
    expect(Array.isArray(mesh.material)).toBe(false)
    expect(hexOf(mesh)).not.toBe('ffffff')
  })

  it('params.color wins over label.color', () => {
    const base = staticScene()
    const viaParams = staticScene()
    const viaLabel = staticScene()
    applyStaticClayTint(base.group, { paramsColor: '#c94d4d', labelColor: '#2a4dc9' })
    applyStaticClayTint(viaParams.group, { paramsColor: '#c94d4d' })
    applyStaticClayTint(viaLabel.group, { labelColor: '#2a4dc9' })
    // params result identical to params-only, and clearly different from the
    // label-only hue.
    expect(hexOf(base.mesh)).toBe(hexOf(viaParams.mesh))
    expect(hexOf(base.mesh)).not.toBe(hexOf(viaLabel.mesh))
  })

  it('uses label.color when params.color is absent', () => {
    const plain = staticScene()
    const tinted = staticScene()
    applyStaticClayTint(tinted.group, { labelColor: '#2a4dc9' })
    expect(hexOf(tinted.mesh)).not.toBe(hexOf(plain.mesh))
  })

  it('falls back to label.color when params.color is not #rrggbb', () => {
    const viaInvalidParams = staticScene()
    const viaLabel = staticScene()
    applyStaticClayTint(viaInvalidParams.group, { paramsColor: 'red', labelColor: '#2a4dc9' })
    applyStaticClayTint(viaLabel.group, { labelColor: '#2a4dc9' })
    expect(hexOf(viaInvalidParams.mesh)).toBe(hexOf(viaLabel.mesh))
  })

  it('ignores non-#rrggbb colors entirely (no tint, shape untouched)', () => {
    const { group, mesh } = staticScene()
    applyStaticClayTint(group, { paramsColor: 'red', labelColor: '#xyzxyz' })
    expect(Array.isArray(mesh.material)).toBe(false)
    expect(hexOf(mesh)).toBe('ffffff')
  })
})
