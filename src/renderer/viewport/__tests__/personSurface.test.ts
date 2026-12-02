/**
 * T3 surface gates (person-surface, after T1 anatomy): geometric hair
 * volume, strict neutral-grayscale zoning, forward face cue, muted
 * `params.color` torso tint, and hair-vs-neck/shoulder clearance.
 *
 * Coordinate note: this repo's convention is FORWARD IS -Z (builders.ts
 * header), so the nose facet rides the -Z face side and the low bun rides
 * the +Z occiput. Ticket T3's prose labels these +Z/-Z; the magnitudes are
 * as ticketed, the axes follow the repo contract (declared deviation).
 *
 * Mesh-name contract (builders.ts buildPerson): body meshes keep the T1
 * p-names; new meshes are hair pHair{Cap,Back,Bun,Skirt,Rim}, face
 * pNoseBridge / pBrowRidge, hands pHand_L / pHand_R.
 */
import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import { buildAsset } from '../builders'
import type { GaitId } from '@engine/types'

const STAND = { gait: 'stand' as GaitId, phase: 0, speed: 0, distance: 0, time: 0 }
const PEOPLE = ['person.man', 'person.woman', 'person.child', 'person.elderly'] as const

/** Palette pins (builders.ts PERSON_*); strict R===G===B sRGB values. */
const PAL = {
  skin: 0xb0b0b0,
  torso: 0x868686,
  lower: 0x666666,
  shoe: 0x4c4c4c,
  hairDark: 0x4e4e4e,
  hairSilver: 0xcacaca
} as const

const HAIR_RE = /^pHair/
const NOSE_RE = /^pNose/
const TORSO_ZONE_RE = /^p(Waist|Rib|Bust|Lumbar|ArmUpper)/

function meshesUnder(root: THREE.Object3D, re: RegExp): THREE.Mesh[] {
  const out: THREE.Mesh[] = []
  root.traverse((o) => {
    const mesh = o as THREE.Mesh
    if ((mesh.isMesh ?? false) && re.test(mesh.name)) out.push(mesh)
  })
  return out
}

function boxOf(mesh: THREE.Mesh): THREE.Box3 {
  mesh.updateWorldMatrix(true, false)
  return new THREE.Box3().setFromObject(mesh)
}

/** sRGB hex of a mesh's material base color (three stores linear internally). */
function hexOf(mesh: THREE.Mesh): number {
  return (mesh.material as THREE.MeshLambertMaterial).color.getHex(THREE.SRGBColorSpace)
}

/** sRGB channels 0–255 of a mesh's material base color. */
function chans255(mesh: THREE.Mesh): [number, number, number] {
  const c = new THREE.Color()
  ;(mesh.material as THREE.MeshLambertMaterial).color.getRGB(c, THREE.SRGBColorSpace)
  return [Math.round(c.r * 255), Math.round(c.g * 255), Math.round(c.b * 255)]
}

function luma255(hex: number): number {
  const r = (hex >> 16) & 255
  const g = (hex >> 8) & 255
  const b = hex & 255
  return 0.299 * r + 0.587 * g + 0.114 * b
}

// ---------------------------------------------------------------------------
// YZ-plane triangle rasterization (orthographic side projection)
// ---------------------------------------------------------------------------

interface Tri2D {
  ax: number
  ay: number
  bx: number
  by: number
  cx: number
  cy: number
}

function collectTrisYZ(mesh: THREE.Mesh, out: Tri2D[], filter?: (y: number, z: number) => boolean): void {
  mesh.updateWorldMatrix(true, false)
  const pos = mesh.geometry.getAttribute('position')
  const index = mesh.geometry.getIndex()
  const triCount = (index ? index.count : pos.count) / 3
  const v = new THREE.Vector3()
  const pt = (i: number): [number, number] => {
    const vi = index ? index.getX(i) : i
    v.fromBufferAttribute(pos, vi)
    v.applyMatrix4(mesh.matrixWorld)
    return [v.y, v.z]
  }
  for (let t = 0; t < triCount; t++) {
    const i0 = t * 3
    const [ay, az] = pt(i0)
    const [by, bz] = pt(i0 + 1)
    const [cy, cz] = pt(i0 + 2)
    if (filter && !(filter(ay, az) && filter(by, bz) && filter(cy, cz))) continue
    out.push({ ax: az, ay, bx: bz, by, cx: cz, cy })
  }
}

function pointInTri(pu: number, pv: number, t: Tri2D): boolean {
  const d1 = (t.bx - t.ax) * (pv - t.ay) - (t.by - t.ay) * (pu - t.ax)
  const d2 = (t.cx - t.bx) * (pv - t.by) - (t.cy - t.by) * (pu - t.bx)
  const d3 = (t.ax - t.cx) * (pv - t.cy) - (t.ay - t.cy) * (pu - t.cx)
  const hasNeg = d1 < 0 || d2 < 0 || d3 < 0
  const hasPos = d1 > 0 || d2 > 0 || d3 > 0
  return !(hasNeg && hasPos)
}

/** Grid rasterization of a YZ projection; returns covered world area (m²). */
function rasterAreaYZ(tris: Tri2D[], N: number): number {
  if (tris.length === 0) return 0
  let minU = Infinity
  let maxU = -Infinity
  let minV = Infinity
  let maxV = -Infinity
  for (const t of tris) {
    minU = Math.min(minU, t.ax, t.bx, t.cx)
    maxU = Math.max(maxU, t.ax, t.bx, t.cx)
    minV = Math.min(minV, t.ay, t.by, t.cy)
    maxV = Math.max(maxV, t.ay, t.by, t.cy)
  }
  const cell = Math.max(maxU - minU, maxV - minV) / N
  if (!(cell > 0)) return 0
  const covered = new Set<number>()
  const gx = (u: number): number => Math.floor((u - minU) / cell)
  const gy = (v: number): number => Math.floor((v - minV) / cell)
  for (const t of tris) {
    const lox = Math.max(0, gx(Math.min(t.ax, t.bx, t.cx)))
    const hix = gx(Math.max(t.ax, t.bx, t.cx))
    const loy = Math.max(0, gy(Math.min(t.ay, t.by, t.cy)))
    const hiy = gy(Math.max(t.ay, t.by, t.cy))
    for (let ix = lox; ix <= hix; ix++) {
      for (let iy = loy; iy <= hiy; iy++) {
        const key = ix * 4096 + iy
        if (covered.has(key)) continue
        const pu = minU + (ix + 0.5) * cell
        const pv = minV + (iy + 0.5) * cell
        if (pointInTri(pu, pv, t)) covered.add(key)
      }
    }
  }
  return covered.size * cell * cell
}

/** World-space vertices of a mesh (flat xyz triples). */
function verticesWorld(mesh: THREE.Mesh, out: number[]): void {
  mesh.updateWorldMatrix(true, false)
  const pos = mesh.geometry.getAttribute('position')
  const v = new THREE.Vector3()
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld)
    out.push(v.x, v.y, v.z)
  }
}

// ---------------------------------------------------------------------------
// Gate 2a: back-head silhouette & hair-style switching
// ---------------------------------------------------------------------------

describe('T3 gate 2a: back-head silhouette & hair styles', () => {
  /** Head-zone (+Z occiput half, top 25% height band) side-projection area, normalized by headH². */
  function headBackArea(assetId: string): number {
    const asset = buildAsset(assetId)
    asset.animate!(STAND)
    const group = asset.group
    group.updateMatrixWorld(true)
    const box = new THREE.Box3().setFromObject(group)
    const H = box.max.y
    const headMesh = meshesUnder(group, /^pHead/)[0]!
    const hb = boxOf(headMesh)
    const headH = hb.max.y - hb.min.y
    const tris: Tri2D[] = []
    for (const m of meshesUnder(group, /^p(Hair|Head)/)) {
      collectTrisYZ(m, tris, (y, z) => z >= 0 && y >= H * 0.75 && y <= H)
    }
    return rasterAreaYZ(tris, 160) / (headH * headH)
  }

  it('woman back-of-head projection exceeds man by >= 12% (head-height normalized)', () => {
    const w = headBackArea('person.woman')
    const m = headBackArea('person.man')
    expect(w, 'woman normalized back-head area').toBeGreaterThan(0)
    expect(w / m, `woman=${w.toFixed(4)} man=${m.toFixed(4)} ratio=${(w / m).toFixed(3)}`).toBeGreaterThanOrEqual(1.12)
  })

  it('hair overrides: elderly+bun → silver bun; man+grey → silver hair; woman+bald → rim only, skin crown', () => {
    const eb = buildAsset('person.elderly', { hair: 'bun' })
    const ebBun = meshesUnder(eb.group, /^pHairBun/)
    expect(ebBun.length, 'elderly bun mesh exists').toBeGreaterThanOrEqual(1)
    expect(hexOf(ebBun[0]!), 'elderly bun is silver').toBe(PAL.hairSilver)

    const mg = buildAsset('person.man', { hair: 'grey' })
    const mgHair = meshesUnder(mg.group, HAIR_RE)
    expect(mgHair.length, 'man grey hair meshes exist').toBeGreaterThanOrEqual(1)
    for (const m of mgHair) expect(hexOf(m), `grey hair ${m.name}`).toBe(PAL.hairSilver)

    const wb = buildAsset('person.woman', { hair: 'bald' })
    expect(meshesUnder(wb.group, /^pHairBun/).length, 'bald: no bun').toBe(0)
    expect(meshesUnder(wb.group, /^pHairCap/).length, 'bald: no cap over the crown').toBe(0)
    expect(meshesUnder(wb.group, /^pHairRim/).length, 'bald: horseshoe rim present').toBeGreaterThanOrEqual(1)
    const head = meshesUnder(wb.group, /^pHead/)[0]!
    expect(hexOf(head), 'bald crown shows skin gray').toBe(PAL.skin)
  })

  it('woman bun does not raise the total height (maxY diff <= 0.002 vs bald)', () => {
    const withBun = buildAsset('person.woman')
    withBun.animate!(STAND)
    withBun.group.updateMatrixWorld(true)
    const bunTop = new THREE.Box3().setFromObject(withBun.group).max.y
    const bald = buildAsset('person.woman', { hair: 'bald' })
    bald.animate!(STAND)
    bald.group.updateMatrixWorld(true)
    const baldTop = new THREE.Box3().setFromObject(bald.group).max.y
    expect(bunTop - baldTop, `bun=${bunTop.toFixed(4)} bald=${baldTop.toFixed(4)}`).toBeLessThanOrEqual(0.002)
  })
})

// ---------------------------------------------------------------------------
// Gate 2b: silver luma gap, pure-gray lock, zone ladder, forward face cue
// ---------------------------------------------------------------------------

describe('T3 gate 2b: silver luma, pure-gray lock, zone ladder, face cue', () => {
  it('silver-vs-dark hair sRGB luma gap >= 100', () => {
    const firstHair = (assetId: string): number => {
      const asset = buildAsset(assetId)
      asset.animate!(STAND)
      const hair = meshesUnder(asset.group, HAIR_RE)
      expect(hair.length, `${assetId} has hair`).toBeGreaterThanOrEqual(1)
      return hexOf(hair[0]!)
    }
    const silver = luma255(firstHair('person.elderly'))
    const dark = luma255(firstHair('person.man'))
    expect(silver - dark, `silver=${silver} dark=${dark}`).toBeGreaterThanOrEqual(100)
  })

  it('default people are 100% pure neutral gray (R===G===B sRGB) with the zoned palette', () => {
    for (const assetId of PEOPLE) {
      const asset = buildAsset(assetId)
      asset.animate!(STAND)
      const all = meshesUnder(asset.group, /^p/)
      expect(all.length, `${assetId} mesh count`).toBeGreaterThanOrEqual(18)
      for (const m of all) {
        const [r, g, b] = chans255(m)
        expect(r === g && g === b, `${assetId} ${m.name} #${hexOf(m).toString(16)}`).toBe(true)
      }
      const zone = (re: RegExp): number => hexOf(meshesUnder(asset.group, re)[0]!)
      expect(zone(/^pHead/), `${assetId} skin`).toBe(PAL.skin)
      expect(zone(/^pWaist/), `${assetId} torso`).toBe(PAL.torso)
      expect(zone(/^pBust/), `${assetId} bust=torso`).toBe(PAL.torso)
      expect(zone(/^pPelvis/), `${assetId} lower`).toBe(PAL.lower)
      expect(zone(/^pFoot/), `${assetId} shoe`).toBe(PAL.shoe)
    }
    // Dark floor: the large-area lower body stays >= 0x64 per sRGB channel.
    const man = buildAsset('person.man')
    man.animate!(STAND)
    for (const m of meshesUnder(man.group, /^p(Thigh|Shin|Pelvis)/)) {
      const [r, g, b] = chans255(m)
      expect(Math.min(r, g, b), `${m.name} >= 0x64`).toBeGreaterThanOrEqual(0x64)
    }
  })

  it('zone luminance ladder skin→torso→lower has adjacent gaps >= 28 sRGB steps', () => {
    const asset = buildAsset('person.man')
    asset.animate!(STAND)
    const skin = chans255(meshesUnder(asset.group, /^pHead/)[0]!)[0]!
    const torso = chans255(meshesUnder(asset.group, /^pWaist/)[0]!)[0]!
    const lower = chans255(meshesUnder(asset.group, /^pThigh_L/)[0]!)[0]!
    expect(Math.abs(skin - torso), `skin ${skin} vs torso ${torso}`).toBeGreaterThanOrEqual(28)
    expect(Math.abs(torso - lower), `torso ${torso} vs lower ${lower}`).toBeGreaterThanOrEqual(28)
  })

  it('face cue: nose protrudes beyond the head-ball front by 0.012–0.025m on the -Z face side', () => {
    for (const assetId of PEOPLE) {
      const asset = buildAsset(assetId)
      asset.animate!(STAND)
      // Measure in the canonical upright frame: the elderly compound stance
      // pitches torso/head for the stoop (T1 anatomy — untouched), which
      // would tilt the measurement frame; zero the spine for the probe only.
      const root = asset.group.children[0] as THREE.Group
      const pelvis = root.children[0] as THREE.Group
      const torso = pelvis.children.filter((o) => (o as THREE.Group).isGroup === true && o.position.x === 0)[0] as THREE.Group
      const head = torso.children.filter((o) => (o as THREE.Group).isGroup === true)[0] as THREE.Group
      torso.rotation.set(0, 0, 0)
      head.rotation.set(0, 0, 0)
      asset.group.updateMatrixWorld(true)
      const nose = meshesUnder(asset.group, NOSE_RE)
      expect(nose.length, `${assetId} nose exists`).toBe(1)
      expect(nose[0]!.position.z, `${assetId} nose on headGroup face side (-Z local)`).toBeLessThan(0)
      const ball = boxOf(meshesUnder(asset.group, /^pHead/)[0]!)
      const nb = boxOf(nose[0]!)
      const protrusion = ball.min.z - nb.min.z
      expect(protrusion, `${assetId} protrusion ${protrusion.toFixed(4)}`).toBeGreaterThanOrEqual(0.012)
      expect(protrusion, `${assetId} protrusion ${protrusion.toFixed(4)}`).toBeLessThanOrEqual(0.025)
    }
  })
})

// ---------------------------------------------------------------------------
// Gate 2c: params.color muted torso tint & label-color inertness
// ---------------------------------------------------------------------------

describe('T3 gate 2c: params.color muted torso tint & label-color inertness', () => {
  function snapshot(group: THREE.Group): Array<[string, number]> {
    return meshesUnder(group, /^p/).map((m) => [m.name, hexOf(m)] as [string, number])
  }

  it("#ff0000 tints ONLY the torso zone, muted to S<=0.30 / L in [0.35,0.65]; all else stays gray", () => {
    const asset = buildAsset('person.man', { color: '#ff0000' })
    asset.animate!(STAND)
    asset.group.updateMatrixWorld(true)
    const hsl = { h: 0, s: 0, l: 0 }
    const torsoMeshes = meshesUnder(asset.group, TORSO_ZONE_RE)
    expect(torsoMeshes.length, 'torso zone non-empty').toBeGreaterThanOrEqual(5)
    for (const m of torsoMeshes) {
      const c = (m.material as THREE.MeshLambertMaterial).color
      c.getHSL(hsl, THREE.SRGBColorSpace)
      expect(hsl.s, `${m.name} hue applied`).toBeGreaterThan(0)
      expect(hsl.s, `${m.name} sat ${hsl.s.toFixed(3)}`).toBeLessThanOrEqual(0.3)
      expect(hsl.l, `${m.name} light ${hsl.l.toFixed(3)}`).toBeGreaterThanOrEqual(0.35)
      expect(hsl.l, `${m.name} light ${hsl.l.toFixed(3)}`).toBeLessThanOrEqual(0.65)
    }
    for (const m of meshesUnder(asset.group, /^p/)) {
      if (TORSO_ZONE_RE.test(m.name)) continue
      const [r, g, b] = chans255(m)
      expect(r === g && g === b, `${m.name} stays neutral gray`).toBe(true)
    }
  })

  it('no color / undefined / null / empty string → every material pure gray', () => {
    const cases: Array<Record<string, number | string> | undefined> = [
      undefined,
      {},
      { color: undefined as unknown as string },
      { color: '' },
      { color: null as unknown as string }
    ]
    for (const params of cases) {
      const asset = buildAsset('person.woman', params)
      for (const m of meshesUnder(asset.group, /^p/)) {
        const [r, g, b] = chans255(m)
        expect(r === g && g === b, `params=${JSON.stringify(params) ?? '∅'} ${m.name}`).toBe(true)
      }
    }
  })

  it('invalid color strings are ignored (figure stays pure gray)', () => {
    const asset = buildAsset('person.man', { color: 'not-a-color' })
    for (const m of meshesUnder(asset.group, /^p/)) {
      const [r, g, b] = chans255(m)
      expect(r === g && g === b, m.name).toBe(true)
    }
  })

  it('label.color via setTint never repaints the figure (inert for persons)', () => {
    const plain = buildAsset('person.man')
    const before = snapshot(plain.group)
    plain.setTint('#e5484d')
    expect(snapshot(plain.group)).toEqual(before)

    const tinted = buildAsset('person.man', { color: '#ff0000' })
    const beforeT = snapshot(tinted.group)
    tinted.setTint('#e5484d')
    expect(snapshot(tinted.group)).toEqual(beforeT)
  })
})

// ---------------------------------------------------------------------------
// Gate 4: build-dependent side-profile area (2D grid projection)
// ---------------------------------------------------------------------------

describe('T3 gate 4: build-dependent side-profile area (YZ raster)', () => {
  function sideArea(bodyType: string): number {
    const asset = buildAsset('person.man', { height: 1, bodyType })
    asset.animate!(STAND)
    asset.group.updateMatrixWorld(true)
    const tris: Tri2D[] = []
    // Body meshes only — the constant head/hair volume would dilute the
    // build-driven signal this gate exists to pin.
    for (const m of meshesUnder(asset.group, /^p(Pelvis|Lumbar|Waist|Rib|Bust|Arm|Thigh|Shin|Foot|Neck)/)) {
      collectTrisYZ(m, tris)
    }
    return rasterAreaYZ(tris, 200)
  }

  it('heavy/average >= 1.18 and slim/average <= 0.88', () => {
    const slim = sideArea('slim')
    const avg = sideArea('average')
    const heavy = sideArea('heavy')
    expect(heavy / avg, `slim=${slim.toFixed(4)} avg=${avg.toFixed(4)} heavy=${heavy.toFixed(4)}`).toBeGreaterThanOrEqual(1.18)
    expect(slim / avg, `slim/avg=${(slim / avg).toFixed(3)}`).toBeLessThanOrEqual(0.88)
  })
})

// ---------------------------------------------------------------------------
// Gate 5: hair never intrudes into neck/shoulders/upper torso under head rotation
// ---------------------------------------------------------------------------

describe('T3 gate 5: hair clearance vs neck/shoulders/upper torso under head rotation', () => {
  const rad = (d: number): number => (d * Math.PI) / 180

  function rigHead(group: THREE.Group): THREE.Group {
    const root = group.children[0] as THREE.Group
    const pelvis = root.children[0] as THREE.Group
    const torso = pelvis.children.filter((o) => (o as THREE.Group).isGroup === true && o.position.x === 0)[0] as THREE.Group
    const head = torso.children.filter((o) => (o as THREE.Group).isGroup === true)[0] as THREE.Group
    return head
  }

  for (const hair of ['bun', 'bob'] as const) {
    it(`woman ${hair}: zero hair-sample vs body-Box3 intersections for yaw [-60..60] x pitch [-30..30] @15°`, () => {
      const asset = buildAsset('person.woman', { hair })
      asset.animate!(STAND)
      const group = asset.group
      const head = rigHead(group)
      const hairMeshes = meshesUnder(group, HAIR_RE)
      expect(hairMeshes.length, 'hair meshes present').toBeGreaterThanOrEqual(2)
      const bodyMeshes = meshesUnder(group, /^(pNeck|pArmUpper|pWaist|pRib|pBust)/)
      expect(bodyMeshes.length, 'body guard meshes present').toBeGreaterThanOrEqual(6)
      group.updateMatrixWorld(true)
      // Body boxes are static (they never rotate with the head).
      const bodyBoxes = bodyMeshes.map((m) => boxOf(m))
      const tmp = new THREE.Vector3()
      for (let yaw = -60; yaw <= 60; yaw += 15) {
        for (let pitch = -30; pitch <= 30; pitch += 15) {
          head.rotation.set(rad(pitch), rad(yaw), 0)
          group.updateMatrixWorld(true)
          const verts: number[] = []
          for (const m of hairMeshes) verticesWorld(m, verts)
          for (let i = 0; i < verts.length; i += 3) {
            tmp.set(verts[i]!, verts[i + 1]!, verts[i + 2]!)
            for (let bi = 0; bi < bodyBoxes.length; bi++) {
              expect(
                bodyBoxes[bi]!.containsPoint(tmp),
                `hair=${hair} yaw=${yaw} pitch=${pitch} vertex (${tmp.x.toFixed(3)},${tmp.y.toFixed(3)},${tmp.z.toFixed(3)}) inside ${bodyMeshes[bi]!.name}`
              ).toBe(false)
            }
          }
        }
      }
      head.rotation.set(0, 0, 0)
    })
  }
})
